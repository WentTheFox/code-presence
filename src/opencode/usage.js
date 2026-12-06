// Read-only view of OpenCode's local session usage. The plugin normally gets this from
// OpenCode's plugin API, but that API can fail (2.4.4 throws for every call, and 2.4.5's
// service mode can fail while a turn is running), leaving the presence without tokens or
// a model. The database is the same source the API uses, so read it directly instead.
const os = require('os');
const path = require('path');
const { prettyModel } = require('./plugin');

let db = null;
let stmt = null;
let unreadable = false;

function dbPath() {
  if (process.env.CODE_PRESENCE_OPENCODE_DB) return process.env.CODE_PRESENCE_OPENCODE_DB;
  const data = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(data, 'opencode', 'opencode.db');
}

function reset() {
  try { db?.close(); } catch {}
  db = null;
  stmt = null;
  unreadable = false;
}

function open() {
  if (db) return true;
  if (unreadable) return false;
  try {
    const { DatabaseSync } = require('node:sqlite');
    const handle = new DatabaseSync(dbPath(), { readOnly: true });
    const tables = handle.prepare("select name from sqlite_master where type='table'").all().map((t) => t.name);
    const table = tables.includes('session_v2') ? 'session_v2' : (tables.includes('session') ? 'session' : null);
    if (!table) {
      try { handle.close(); } catch {}
      unreadable = true;
      return false;
    }
    const columns = handle.prepare(`pragma table_info(${table})`).all().map((c) => c.name);
    const column = (name) => (columns.includes(name) ? name : `null as ${name}`);
    const select = [
      column('tokens_input'), column('tokens_output'), column('tokens_reasoning'),
      column('tokens_cache_read'), column('tokens_cache_write'),
      column('model'), column('time_archived'), column('directory'),
    ].join(', ');
    stmt = handle.prepare(`select ${select} from ${table} where id = ?`);
    db = handle;
    return true;
  } catch {
    // OpenCode may not be installed, the database may be locked, or node:sqlite may be
    // unavailable on this Node version. Leave the presence to the bridge until it can
    // be read; retry on the next render rather than latching the failure.
    try { db?.close(); } catch {}
    db = null;
    stmt = null;
    return false;
  }
}

// Tokens as the presence counts them: new input (plus cache writes) and output (plus
// reasoning). Cache reads are a re-read of the same prefix every turn and are excluded.
function readUsage(sessionID) {
  if (!sessionID || !open()) return null;
  try {
    const row = stmt.get(String(sessionID));
    if (!row || row.time_archived) return null;
    const input = (row.tokens_input || 0) + (row.tokens_cache_write || 0);
    const output = (row.tokens_output || 0) + (row.tokens_reasoning || 0);
    let modelId = null;
    let modelProvider = null;
    if (row.model) {
      try {
        const parsed = JSON.parse(row.model);
        modelId = parsed.id || null;
        modelProvider = parsed.providerID || null;
      } catch {
        modelId = String(row.model);
      }
    }
    return {
      tokens: { in: input, out: output, total: input + output },
      model: modelId ? prettyModel(modelId) : null,
      modelId,
      modelProvider,
      directory: row.directory || null,
    };
  } catch {
    // A closed/recreated database invalidates the cached handle; reopen next time.
    reset();
    return null;
  }
}

module.exports = { readUsage, dbPath, reset };
