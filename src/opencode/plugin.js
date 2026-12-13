const fs = require('fs');
const path = require('path');
const config = require('../config');
const bridge = require('../bridge');
const { detectWorkspace } = require('../workspace');
const { getActivityDetail } = require('./activity');

// Everything the plugin subscribes to. `session.idle` is the public counterpart of the
// idle hook; the execution events cover failures and interrupts that do not go idle.
const EVENT_TYPES = [
  'session.created',
  'session.status',
  'session.idle',
  'session.deleted',
  'session.archived',
  'session.usage.updated',
  'session.model.selected',
  'session.moved',
  'session.execution.started',
  'session.execution.succeeded',
  'session.execution.failed',
  'session.execution.interrupted',
];

const REFRESH_THROTTLE_MS = 1000;
const MODEL_CACHE_MS = 60_000;
// A session whose OpenCode record has not changed for this long is no longer part of
// the live presence. This is event-driven: it is checked when an event arrives, and the
// daemon's orphan timer removes the bridge file if no event arrives at all.
const PRUNE_AFTER_MS = 30 * 60 * 1000;

function log(...parts) {
  try {
    bridge.ensureDir();
    fs.appendFileSync(path.join(config.BRIDGE_DIR, 'opencode-plugin.log'),
      `${new Date().toISOString()} ${parts.map((p) => (p && p.stack) || String(p)).join(' ')}\n`);
  } catch {}
}

// OpenCode reports input, output, reasoning, and cache tokens separately. A cached
// prefix is re-read on every turn, so counting cache reads makes a long session look
// like hundreds of millions of tokens. Keep only what was genuinely processed: new
// input plus cache writes, and output plus reasoning.
function tokenPair(tokens) {
  if (!tokens) return null;
  const cache = tokens.cache || {};
  const input = (tokens.input || 0) + (cache.write || 0);
  const output = (tokens.output || 0) + (tokens.reasoning || 0);
  return { in: input, out: output, total: input + output };
}

const toMs = (t) => (t ? (t < 1e12 ? t * 1000 : t) : null);

function prettyModel(id) {
  return String(id || '')
    .split(/[/:_-]+/)
    .filter(Boolean)
    .map((part) => (/^[a-z]+\d*$/i.test(part) && part.length <= 3
      ? part.toUpperCase()
      : part[0].toUpperCase() + part.slice(1)))
    .join(' ');
}

class OpenCodePresence {
  constructor(ctx, { nodePath } = {}) {
    this.ctx = ctx;
    this.nodePath = nodePath || process.env.CODE_PRESENCE_NODE || 'node';
    this.version = ctx.app?.version || null;
    this.sessions = new Map();
    this.refreshing = new Map();
    this.lastRefresh = new Map();
    this.modelCache = new Map();
    this.ignored = new Set();
    this.refreshErrors = new Map();
  }

  key(sessionID) {
    return config.bridgeKey('opencode', sessionID);
  }

  // Child sessions never own a bridge file, archived sessions are finished, and a
  // session whose OpenCode record has not changed for a while is history rather than
  // something currently open.
  isStaleInfo(info) {
    if (!info) return true;
    if (info.parentID || info.time?.archived) return true;
    const last = Math.max(
      info.time?.updated || 0,
      info.time?.idle || 0,
      info.time?.busy || 0,
      info.time?.created || 0,
    );
    return Date.now() - last > PRUNE_AFTER_MS;
  }

  async subscribe(signal) {
    try {
      for await (const event of this.ctx.event.subscribe({ types: EVENT_TYPES, signal })) {
        try {
          await this.onEvent(event);
        } catch (err) {
          log(`event ${event?.type} failed:`, err);
        }
      }
    } catch (err) {
      if (!signal.aborted) log('event subscription ended:', err);
    }
  }

  async onEvent(event) {
    const data = event?.data || {};
    const sessionID = data.sessionID;
    if (!sessionID) return;
    const type = event.type;
    const schedule = (options) => this.refresh(sessionID, options)
      .catch((err) => log(`refresh ${sessionID} failed:`, err));

    if (type === 'session.deleted' || type === 'session.archived') {
      this.cleanup(sessionID);
      return;
    }
    if (type === 'session.created') {
      this.ignored.delete(sessionID);
      schedule({ force: true });
      return;
    }
    if (type === 'session.status') {
      const status = data.status?.type;
      if (status === 'busy') {
        this.activity(sessionID, 'thinking', 'Thinking...');
      } else if (status === 'idle') {
        this.activity(sessionID, 'idle', 'Waiting for input');
        schedule();
      }
      return;
    }
    if (type === 'session.idle') {
      this.activity(sessionID, 'idle', 'Waiting for input');
      schedule({ force: true });
      return;
    }
    if (type === 'session.usage.updated') {
      const tokens = tokenPair(data.tokens);
      if (tokens) this.write(sessionID, { tokens });
      schedule();
      return;
    }
    if (type === 'session.model.selected' || type === 'session.moved') {
      schedule({ force: true });
      return;
    }
    if (type === 'session.execution.started') {
      this.activity(sessionID, 'thinking', 'Thinking...');
      schedule();
      return;
    }
    if (type.startsWith('session.execution.')) {
      this.activity(sessionID, 'idle', 'Waiting for input');
      schedule();
    }
  }

  onPrompt(event) {
    try {
      const sessionID = event?.sessionID;
      if (!sessionID) return;
      this.activity(sessionID, 'thinking', 'Thinking...');
      this.refresh(sessionID).catch((err) => log('prompt refresh failed:', err));
    } catch (err) {
      log('prompt hook failed:', err);
    }
  }

  onTool(event) {
    try {
      const sessionID = event?.sessionID;
      if (!sessionID) return;
      const tool = event.tool;
      this.activity(sessionID, 'coding', getActivityDetail(tool, event.input), tool);
      this.refresh(sessionID).catch((err) => log('tool refresh failed:', err));
    } catch (err) {
      log('tool hook failed:', err);
    }
  }

  // A quick synchronous write so Discord updates during a tool call; the async refresh
  // fills in project, model, and token details once.
  activity(sessionID, status, detail, tool = null) {
    if (this.ignored.has(sessionID) || !config.isEnabled()) return;
    const known = this.sessions.get(sessionID) || {};
    const now = Math.floor(Date.now() / 1000);
    const data = {
      session_id: sessionID,
      client: 'opencode',
      session_start: known.start || Date.now(),
      timestamp: now,
      version: this.version,
      activity: { status, detail, tool, updated_at: now },
    };
    if (known.workspace) data.workspace = known.workspace;
    if (known.model) {
      data.model = known.model;
      data.model_id = known.modelId;
      data.model_provider = known.modelProvider;
    }
    if (known.baseline) data.tokens_baseline = known.baseline;
    bridge.write(this.key(sessionID), data);
    bridge.ensureDaemon(this.key(sessionID), known.cwd, { nodePath: this.nodePath });
  }

  write(sessionID, partial) {
    if (this.ignored.has(sessionID) || !config.isEnabled()) return;
    bridge.write(this.key(sessionID), {
      session_id: sessionID,
      client: 'opencode',
      version: this.version,
      ...partial,
    });
    bridge.ensureDaemon(this.key(sessionID), this.sessions.get(sessionID)?.cwd, { nodePath: this.nodePath });
  }

  refresh(sessionID, { force = false } = {}) {
    if (this.ignored.has(sessionID)) return Promise.resolve();
    const running = this.refreshing.get(sessionID);
    if (running) return running;
    if (!force && Date.now() - (this.lastRefresh.get(sessionID) || 0) < REFRESH_THROTTLE_MS) {
      return Promise.resolve();
    }
    const promise = this.doRefresh(sessionID)
      .catch((err) => log(`refresh ${sessionID} failed:`, err))
      .finally(() => this.refreshing.delete(sessionID));
    this.refreshing.set(sessionID, promise);
    return promise;
  }

  // When the current sitting started. A session created long ago but reopened now
  // counts from the reopening, not its creation; a fresh bridge file records when
  // this sitting began (activity() writes it before the first refresh, and an
  // earlier plugin instance before a reload). A lingering file from a dead daemon
  // is stale by its timestamp and must not resurrect the old start.
  sittingStart(sessionID, created) {
    const now = Date.now();
    if (now - created <= config.RESUME_GAP_MS) return created;
    const recorded = bridge.read(this.key(sessionID));
    const recordedStart = toMs(recorded?.session_start);
    const recordedAt = toMs(recorded?.timestamp) || toMs(recorded?.activity?.updated_at);
    // `recordedStart > created`: a bridge file still echoing the creation time (written
    // by an older plugin version) is not a recorded sitting.
    if (recordedStart > created && recordedAt && now - recordedAt <= config.RESUME_GAP_MS) return recordedStart;
    return now;
  }

  // Cumulative tokens at the sitting's start, so the daemon can subtract them and
  // count tokens from the same point as the elapsed timer. A sitting that begins
  // at creation baselines at zero; a reopened one at the cumulative total seen by
  // this first refresh (the prompt hook refreshes before the turn runs, so this
  // is the pre-turn total). A baseline recorded by an earlier instance is kept.
  sittingBaseline(sessionID, createdAt, start, tokens) {
    if (!tokens) return null;
    if (createdAt && start === createdAt) return { in: 0, out: 0 };
    const recorded = bridge.read(this.key(sessionID));
    if (recorded?.tokens_baseline && toMs(recorded.session_start) === start) {
      return { in: recorded.tokens_baseline.in || 0, out: recorded.tokens_baseline.out || 0 };
    }
    return { in: tokens.in || 0, out: tokens.out || 0 };
  }

  // session.get can fail while OpenCode reloads plugins, and OpenCode 2.4.4 fails here
  // for every session (fixed in 2.4.5). Log the first failure per session and message
  // so it stays diagnosable without flooding the log on every tool call.
  noteRefreshFailure(sessionID, err) {
    const message = String((err && err.message) || err);
    if (this.refreshErrors.get(sessionID) === message) return;
    this.refreshErrors.set(sessionID, message);
    log(`refresh ${sessionID}: session.get failed:`, message);
  }

  async doRefresh(sessionID) {
    if (!config.isEnabled()) return;
    let info;
    try {
      info = await this.ctx.session.get({ sessionID });
    } catch (err) {
      // A plugin reload can leave a context where session.get is unavailable. Activity
      // writes and the daemon's orphan timer still keep the presence correct.
      this.noteRefreshFailure(sessionID, err);
      return;
    }
    if (!info || this.ignored.has(sessionID)) return;
    this.refreshErrors.delete(sessionID);

    if (this.isStaleInfo(info)) {
      this.cleanup(sessionID);
      return;
    }

    this.lastRefresh.set(sessionID, Date.now());
    const cwd = info.location?.directory || info.directory;
    const previous = this.sessions.get(sessionID) || {};
    const workspace = previous.workspace && previous.cwd === cwd
      ? previous.workspace
      : detectWorkspace(cwd);
    const model = await this.resolveModel(info.model, cwd);
    if (this.ignored.has(sessionID)) return;
    const createdAt = info.time?.created || null;
    const created = createdAt || previous.start || Date.now();
    const start = previous.start || this.sittingStart(sessionID, created);
    const tokens = tokenPair(info.tokens);
    const baseline = previous.baseline || this.sittingBaseline(sessionID, createdAt, start, tokens);

    const record = {
      cwd,
      workspace,
      start,
      baseline,
      model: model.model,
      modelId: model.modelId,
      modelProvider: model.modelProvider,
    };
    this.sessions.set(sessionID, record);

    const data = {
      session_id: sessionID,
      client: 'opencode',
      session_start: start,
      timestamp: Math.floor(Date.now() / 1000),
      workspace,
      version: this.version,
    };
    if (model.model) {
      data.model = model.model;
      data.model_id = model.modelId;
      data.model_provider = model.modelProvider;
    }
    if (tokens) data.tokens = tokens;
    if (baseline) data.tokens_baseline = baseline;

    if (this.ignored.has(sessionID) || !config.isEnabled()) return;
    bridge.write(this.key(sessionID), data);
    bridge.ensureDaemon(this.key(sessionID), cwd, { nodePath: this.nodePath });
  }

  async resolveModel(ref, cwd) {
    if (!ref) return {};
    const cacheKey = cwd || '';
    let cache = this.modelCache.get(cacheKey);
    if (!cache || Date.now() - cache.at > MODEL_CACHE_MS) {
      try {
        const out = await this.ctx.model.list(cwd ? { location: { directory: cwd } } : undefined);
        cache = { at: Date.now(), data: Array.isArray(out?.data) ? out.data : [] };
      } catch {
        cache = { at: Date.now(), data: [] };
      }
      this.modelCache.set(cacheKey, cache);
    }
    const match = cache.data.find((m) =>
      m.providerID === ref.providerID && (m.id === ref.id || m.modelID === ref.id));
    return {
      model: match?.name || prettyModel(ref.id),
      modelId: ref.id,
      modelProvider: ref.providerID,
    };
  }

  // Sweep bridge files left by earlier plugin runs. This runs once when the plugin
  // loads, so old tabs from before this fix disappear immediately.
  async pruneStale() {
    let removed = 0;
    for (const session of bridge.readAllSessions()) {
      if (session.client !== 'opencode') continue;
      const sessionID = session.session_id;
      if (!sessionID) continue;
      try {
        const info = await this.ctx.session.get({ sessionID });
        if (info && this.isStaleInfo(info)) {
          this.cleanup(sessionID);
          removed++;
        }
      } catch (err) {
        // A plugin instance is scoped to one location, so session.get can fail for a
        // session owned by another location. Leave those to their own instance or to
        // the daemon's orphan timer instead of treating the error as deletion.
        log(`prune: could not read ${sessionID}:`, err);
      }
    }
    return removed;
  }

  cleanup(sessionID) {
    this.ignored.add(sessionID);
    this.sessions.delete(sessionID);
    this.lastRefresh.delete(sessionID);
    const key = this.key(sessionID);
    bridge.killDaemon(key);
    bridge.remove(key);
  }
}

function createPlugin({ nodePath } = {}) {
  return {
    id: config.APP_NAME,
    async setup(ctx) {
      const presence = new OpenCodePresence(ctx, { nodePath });
      const controller = new AbortController();
      log('plugin loaded', ctx.app?.version || '');
      void presence.subscribe(controller.signal);

      try {
        await ctx.session.hook('prompt', (event) => presence.onPrompt(event));
      } catch (err) {
        log('could not register prompt hook:', err);
      }
      try {
        await ctx.tool.hook('execute.before', (event) => presence.onTool(event));
      } catch (err) {
        log('could not register tool hook:', err);
      }

      return () => {
        controller.abort();
      };
    },
  };
}

module.exports = {
  createPlugin,
  OpenCodePresence,
  tokenPair,
  prettyModel,
  EVENT_TYPES,
  PRUNE_AFTER_MS,
};
