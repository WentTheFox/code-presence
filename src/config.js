const path = require('path');
const os = require('os');
const fs = require('fs');

const APP_NAME = 'code-presence';

// The shared application with Claude, OpenCode, and model assets. The old Claude-only
// application is still recognised so an existing install can fall back while upgrading.
const DEFAULT_CLIENT_ID = '1578522738950406244';
const LEGACY_CLIENT_ID = '1484378196735426561';
const DISCORD_CLIENT_ID = process.env.CODE_PRESENCE_CLIENT_ID
  || process.env.CLAUDE_PRESENCE_CLIENT_ID
  || DEFAULT_CLIENT_ID;
const USING_LEGACY_APP = DISCORD_CLIENT_ID === LEGACY_CLIENT_ID;

// Internal, not user-facing: the old bridge directory is cleaned up by setup so daemons
// left over from an earlier install cannot keep overwriting the new presence.
// The env override keeps integration tests away from the live bridge directory.
const BRIDGE_DIR = process.env.CODE_PRESENCE_BRIDGE_DIR || path.join(os.tmpdir(), APP_NAME);
const LEGACY_BRIDGE_DIR = process.env.CODE_PRESENCE_LEGACY_BRIDGE_DIR || path.join(os.tmpdir(), 'claude-presence');

const CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const SETTINGS_PATH = path.join(CLAUDE_CONFIG_DIR, 'settings.json');

const XDG_CONFIG_HOME = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
const CONFIG_DIR = process.env.CODE_PRESENCE_CONFIG_DIR || path.join(XDG_CONFIG_HOME, APP_NAME);
const PRESENCE_CONFIG_PATH = path.join(CONFIG_DIR, `${APP_NAME}.json`);
const BLOCKLIST_PATH = path.join(CONFIG_DIR, 'blocklist');

// Read-only fallbacks for people upgrading from claude-presence.
const LEGACY_PRESENCE_CONFIG_PATH = path.join(CLAUDE_CONFIG_DIR, 'claude-presence.json');
const LEGACY_BLOCKLIST_PATH = path.join(CLAUDE_CONFIG_DIR, 'claude-presence-blocklist');

const OPENCODE_CONFIG_DIR = process.env.OPENCODE_CONFIG_DIR || path.join(XDG_CONFIG_HOME, 'opencode');
const OPENCODE_PLUGINS_DIR = path.join(OPENCODE_CONFIG_DIR, 'plugins');
const OPENCODE_PLUGIN_DIR = path.join(OPENCODE_PLUGINS_DIR, APP_NAME);
const OPENCODE_PLUGIN_PATH = path.join(OPENCODE_PLUGIN_DIR, 'index.js');

const CLIENT_LABELS = {
  claude: 'Claude Code',
  opencode: 'OpenCode',
};

// Discord asset keys. Names must match the Rich Presence art assets uploaded to the
// Discord application exactly; see docs/discord-assets.md.
const IMAGE_KEYS = {
  clients: {
    claude: 'claude-logo',
    opencode: 'opencode-logo',
  },
  status: {
    coding: 'status-coding',
    thinking: 'status-thinking',
    idle: 'status-idle',
  },
  models: {
    anthropic: 'model-anthropic',
    openai: 'model-openai',
    google: 'model-google',
    deepseek: 'model-deepseek',
    meta: 'model-meta',
    mistral: 'model-mistral',
    ollama: 'model-ollama',
    xai: 'model-xai',
    other: 'model-other',
  },
  // Retained for older call sites and custom statusline wrappers.
  large: 'claude-logo',
  coding: 'status-coding',
  thinking: 'status-thinking',
  idle: 'status-idle',
};

const PACKAGE_ROOT = path.resolve(__dirname, '..');

// Scripts this package installs into Claude Code settings.json.
const OWNED_SCRIPTS = [
  'session-start.js',
  'post-tool-use.js',
  'stop.js',
  'session-end.js',
  'statusline.js',
];

function toPosixLower(value) {
  return String(value).replace(/\\/g, '/').toLowerCase();
}

// True for a hook or statusline command this package installed - either this install or
// an earlier one at a different path. Deliberately narrow: a user hook that merely
// mentions code-presence (their own code-presence-extras/mylog.js) is not ours to
// rewrite or remove.
function isOwnedCommand(command) {
  if (typeof command !== 'string') return false;
  const normalized = toPosixLower(command);
  if (normalized.includes(toPosixLower(PACKAGE_ROOT))) return true;
  if (!normalized.includes('claude-presence') && !normalized.includes('code-presence')) return false;
  return OWNED_SCRIPTS.some((script) => normalized.includes('/' + script));
}

const RECONNECT_INTERVAL_MS = 15_000;
const ORPHAN_TIMEOUT_MS = 600_000;
const WATCH_INTERVAL_MS = 1500;
const STDIN_TIMEOUT_MS = 3000;
const SYNC_INTERVAL_MS = 15_000;
// Resuming a session after this long idle counts as a new sitting for the elapsed
// timer. Compaction, breaks and overnight keep counting from the original start,
// but a conversation reopened days later does not pin the timer at its creation age.
const RESUME_GAP_MS = 24 * 60 * 60 * 1000;

function sanitizeSessionId(sessionId) {
  return String(sessionId).replace(/[^A-Za-z0-9_.-]/g, '_');
}

// Claude sessions keep their historical filename; OpenCode gets a prefix so the two
// ID spaces can never collide in the shared bridge directory.
function bridgeKey(client, sessionId) {
  const id = sanitizeSessionId(sessionId);
  return client === 'claude' ? id : `${client}-${id}`;
}

function bridgePath(key) {
  return path.join(BRIDGE_DIR, `session-${key}.json`);
}

function pidPath(key) {
  return path.join(BRIDGE_DIR, `daemon-${key}.pid`);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function mergePresenceConfig(legacy = {}, current = {}) {
  const legacyServer = legacy.server && typeof legacy.server === 'object' ? legacy.server : {};
  const currentServer = current.server && typeof current.server === 'object' ? current.server : {};
  return {
    ...legacy,
    ...current,
    server: { ...legacyServer, ...currentServer },
  };
}

function getPresenceConfig() {
  const legacy = readJson(LEGACY_PRESENCE_CONFIG_PATH) || {};
  const current = readJson(PRESENCE_CONFIG_PATH) || {};
  return mergePresenceConfig(legacy, current);
}

// User-owned list of path globs (one per line, '#' comments) whose project name is never
// shown. Lives in the code-presence config dir, outside any repo, and is never written or
// deleted by setup/uninstall. A legacy claude-presence list is read until one is created.
function getBlocklist() {
  for (const file of [BLOCKLIST_PATH, LEGACY_BLOCKLIST_PATH]) {
    try {
      return fs.readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#'));
    } catch {}
  }
  return [];
}

function savePresenceConfig(presenceConfig) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(PRESENCE_CONFIG_PATH, JSON.stringify(presenceConfig, null, 2), { mode: 0o600 });
}

function getOriginalStatusline() {
  const presenceConfig = getPresenceConfig();
  return presenceConfig.originalStatusline || null;
}

// 'client' shows Claude/OpenCode as the large image; 'model' shows the model provider.
// The status icon is always the small image.
function getImageMode() {
  if (process.env.CODE_PRESENCE_IMAGES === 'model') return 'model';
  const presenceConfig = getPresenceConfig();
  return presenceConfig.images === 'model' ? 'model' : 'client';
}

// Rich presence can be switched off while another app owns Discord (for example while
// testing a second RPC app), without uninstalling: `code-presence off` sets the flag and
// `code-presence on` clears it. The env var keeps a single session silent instead.
function isEnabled() {
  if (process.env.CODE_PRESENCE_DISABLE === '1') return false;
  return getPresenceConfig().enabled !== false;
}

// Writes only the current config file, so legacy keys stay where they are.
function setEnabled(enabled) {
  const current = readJson(PRESENCE_CONFIG_PATH) || {};
  if (enabled) {
    delete current.enabled;
  } else {
    current.enabled = false;
  }
  savePresenceConfig(current);
}

// On the legacy Claude-only application, the OpenCode asset does not exist yet, so fall
// back to the Claude logo instead of sending an unknown image key.
function clientImageKey(client) {
  if (client === 'opencode' && USING_LEGACY_APP) return IMAGE_KEYS.clients.claude;
  return Object.prototype.hasOwnProperty.call(IMAGE_KEYS.clients, client)
    ? IMAGE_KEYS.clients[client]
    : IMAGE_KEYS.clients.claude;
}

module.exports = {
  APP_NAME,
  DISCORD_CLIENT_ID,
  LEGACY_CLIENT_ID,
  USING_LEGACY_APP,
  BRIDGE_DIR,
  LEGACY_BRIDGE_DIR,
  CLAUDE_CONFIG_DIR,
  SETTINGS_PATH,
  CONFIG_DIR,
  PRESENCE_CONFIG_PATH,
  BLOCKLIST_PATH,
  LEGACY_PRESENCE_CONFIG_PATH,
  LEGACY_BLOCKLIST_PATH,
  OPENCODE_CONFIG_DIR,
  OPENCODE_PLUGINS_DIR,
  OPENCODE_PLUGIN_DIR,
  OPENCODE_PLUGIN_PATH,
  CLIENT_LABELS,
  IMAGE_KEYS,
  PACKAGE_ROOT,
  isOwnedCommand,
  RECONNECT_INTERVAL_MS,
  ORPHAN_TIMEOUT_MS,
  WATCH_INTERVAL_MS,
  STDIN_TIMEOUT_MS,
  SYNC_INTERVAL_MS,
  RESUME_GAP_MS,
  sanitizeSessionId,
  bridgeKey,
  bridgePath,
  pidPath,
  getPresenceConfig,
  mergePresenceConfig,
  getBlocklist,
  savePresenceConfig,
  getOriginalStatusline,
  getImageMode,
  isEnabled,
  setEnabled,
  clientImageKey,
};
