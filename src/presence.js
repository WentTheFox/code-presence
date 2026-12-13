// Pure combining/rendering of session summaries, local and from other machines.
const config = require('./config');

function formatTokens(n) {
  if (n == null) return '0';
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'k';
  return String(n);
}

function clientOf(session) {
  return session && session.client === 'opencode' ? 'opencode' : 'claude';
}

function clientLabel(client) {
  return Object.prototype.hasOwnProperty.call(config.CLIENT_LABELS, client)
    ? config.CLIENT_LABELS[client]
    : config.CLIENT_LABELS.claude;
}

function modelFamily(session) {
  const provided = String(session?.modelFamily || '').toLowerCase();
  if (Object.prototype.hasOwnProperty.call(config.IMAGE_KEYS.models, provided)) return provided;

  const haystack = `${session?.model_provider || ''} ${session?.model_id || ''} ${session?.model || ''}`.toLowerCase();
  if (/anthropic|claude/.test(haystack)) return 'anthropic';
  if (/openai|gpt|o[1345]\b/.test(haystack)) return 'openai';
  if (/google|gemini|gemma/.test(haystack)) return 'google';
  if (/deepseek/.test(haystack)) return 'deepseek';
  if (/meta|llama/.test(haystack)) return 'meta';
  if (/mistral|codestral/.test(haystack)) return 'mistral';
  if (/ollama|qwen|local/.test(haystack)) return 'ollama';
  if (/xai|grok/.test(haystack)) return 'xai';
  return 'other';
}

function modelImageKey(session) {
  const family = modelFamily(session);
  return Object.prototype.hasOwnProperty.call(config.IMAGE_KEYS.models, family)
    ? config.IMAGE_KEYS.models[family]
    : config.IMAGE_KEYS.models.other;
}

function activityToImageKey(status) {
  return Object.prototype.hasOwnProperty.call(config.IMAGE_KEYS.status, status)
    ? config.IMAGE_KEYS.status[status]
    : config.IMAGE_KEYS.status.idle;
}

function activityToSmallText(session) {
  if (session.detail) return session.detail;
  switch (session.status) {
    case 'coding': return 'Working...';
    case 'thinking': return 'Thinking...';
    case 'idle': return 'Waiting for input';
    default: return clientLabel(clientOf(session));
  }
}

const toMs = (t) => (t < 1e12 ? t * 1000 : t);

// Tokens counted from the same point as the elapsed timer: bridge `tokens` are the
// client's cumulative total for the whole conversation, and `tokens_baseline` is
// that total at the start of the current sitting, so the sitting's own tokens are
// the difference. No baseline (first sitting, older reporters) counts from zero.
function sittingTokens(session) {
  const baseline = session?.tokens_baseline || {};
  return {
    in: Math.max(0, (session?.tokens?.in || 0) - (baseline.in || 0)),
    out: Math.max(0, (session?.tokens?.out || 0) - (baseline.out || 0)),
  };
}

// The only fields that are rendered, and the only ones ever sent to a server.
// A hidden project (visible = false) also drops the activity detail, which can name files.
function summarize(session, { visible, repoUrl } = {}) {
  const project = (visible && session.workspace?.project) || null;
  const tokens = sittingTokens(session);
  return {
    client: clientOf(session),
    project,
    repoUrl: (project && repoUrl) || null,
    model: session.model || null,
    modelFamily: modelFamily(session),
    version: session.version || null,
    tokensIn: tokens.in,
    tokensOut: tokens.out,
    start: session.session_start ? toMs(session.session_start) : null,
    updated: session.activity?.updated_at || session.timestamp || 0,
    status: session.activity?.status || null,
    detail: (project && session.activity?.detail) || null,
  };
}

// machines: one array of summaries per machine. Order does not affect the result, so
// every machine renders the same presence.
// imageMode: 'client' (default) puts Claude/OpenCode on the large image and status on
// the small image; 'model' puts the model provider on the large image instead.
function buildPresence(machines, { imageMode = 'client' } = {}) {
  const active = machines.filter((m) => m.length > 0);
  const sessions = active.flat();
  if (sessions.length === 0) return null;

  const primary = [...sessions].sort((a, b) =>
    (b.updated - a.updated) || String(a.project).localeCompare(String(b.project)))[0];
  const count = sessions.length;
  const tokensIn = sessions.reduce((n, s) => n + s.tokensIn, 0);
  const tokensOut = sessions.reduce((n, s) => n + s.tokensOut, 0);
  const starts = sessions.map((s) => s.start).filter(Boolean);

  const counts = [];
  if (count > 1) counts.push(`${count} sessions`);
  if (active.length > 1) counts.push(`${active.length} machines`);

  const clientCounts = new Map();
  for (const session of sessions) {
    const client = clientOf(session);
    clientCounts.set(client, (clientCounts.get(client) || 0) + 1);
  }
  const clientSummary = [...clientCounts]
    .map(([client, n]) => `${n} ${clientLabel(client)}`)
    .join(', ');

  // Details line: git project name (never the branch), unless hidden by the blocklist
  const primaryClient = clientOf(primary);
  const base = primary.project ? `Working on ${primary.project}` : `Using ${clientLabel(primaryClient)}`;
  const details = counts.length ? `${base} [${counts.join(', ')}]` : base;
  const state = `${formatTokens(tokensIn + tokensOut)} tokens | ${primary.model || clientLabel(primaryClient)}`;

  const largeImageKey = imageMode === 'model'
    ? modelImageKey(primary)
    : config.clientImageKey(primaryClient);
  const largeImageText = imageMode === 'model'
    ? `${primary.model || clientLabel(primaryClient)} | ${clientLabel(primaryClient)}`
    : `${clientLabel(primaryClient)}${primary.version ? ` v${primary.version}` : ''}`;

  const presence = {
    details: details.slice(0, 128),
    state: state.slice(0, 128),
    largeImageKey,
    largeImageText: (count > 1
      ? `${count} sessions | ${clientSummary} | ${formatTokens(tokensIn)} in / ${formatTokens(tokensOut)} out`
      : largeImageText).slice(0, 128),
    smallImageKey: activityToImageKey(primary.status),
    smallImageText: activityToSmallText(primary).slice(0, 128),
  };

  // Discord rejects an empty buttons array, so only set it when there is a public repo
  if (primary.repoUrl) presence.buttons = [{ label: 'View Repository', url: primary.repoUrl }];
  if (starts.length) presence.startTimestamp = new Date(Math.min(...starts));

  return presence;
}

module.exports = {
  formatTokens,
  clientOf,
  clientLabel,
  modelFamily,
  summarize,
  sittingTokens,
  buildPresence,
};
