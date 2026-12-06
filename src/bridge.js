const fs = require('fs');
const path = require('path');
const config = require('./config');

function ensureDir() {
  fs.mkdirSync(config.BRIDGE_DIR, { recursive: true, mode: 0o700 });
}

function write(key, partialData) {
  ensureDir();
  const filePath = config.bridgePath(key);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;

  let existing = {};
  try {
    existing = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    // File doesn't exist or is corrupted - start fresh
  }

  // Deep merge activity object, shallow merge everything else
  const merged = { ...existing, ...partialData };
  if (existing.activity && partialData.activity) {
    merged.activity = { ...existing.activity, ...partialData.activity };
  }

  const serialized = JSON.stringify(merged, null, 2);
  try {
    fs.writeFileSync(tmpPath, serialized, { mode: 0o600 });
    try {
      fs.renameSync(tmpPath, filePath);
    } catch {
      // Windows can refuse to replace a file another process briefly has open (EPERM).
      // Writing in place still records the update; readers already tolerate a partial
      // file by starting from an empty object.
      fs.writeFileSync(filePath, serialized, { mode: 0o600 });
      try { fs.unlinkSync(tmpPath); } catch {}
    }
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }
}

function read(key) {
  try {
    return JSON.parse(fs.readFileSync(config.bridgePath(key), 'utf8'));
  } catch {
    return null;
  }
}

function remove(key) {
  try { fs.unlinkSync(config.bridgePath(key)); } catch {}
  try { fs.unlinkSync(config.bridgePath(key) + '.tmp'); } catch {}
  // Clean up unique temp files left by a crash or a concurrent writer.
  try {
    const prefix = `session-${key}.json.`;
    for (const file of fs.readdirSync(config.BRIDGE_DIR)) {
      if (file.startsWith(prefix) && file.endsWith('.tmp')) {
        try { fs.unlinkSync(path.join(config.BRIDGE_DIR, file)); } catch {}
      }
    }
  } catch {}
  try { fs.unlinkSync(config.pidPath(key)); } catch {}
}

function writePid(key, pid) {
  ensureDir();
  fs.writeFileSync(config.pidPath(key), String(pid), { mode: 0o600 });
}

function readPid(key) {
  try {
    return parseInt(fs.readFileSync(config.pidPath(key), 'utf8').trim(), 10);
  } catch {
    return null;
  }
}

// `_key` is the bridge filename key, which can differ from session_id (OpenCode uses a
// prefixed key). It is never sent to Discord or the combining server.
function readAllSessions() {
  const sessions = [];
  try {
    const files = fs.readdirSync(config.BRIDGE_DIR);
    for (const file of files) {
      if (file.startsWith('session-') && file.endsWith('.json')) {
        try {
          const data = JSON.parse(fs.readFileSync(path.join(config.BRIDGE_DIR, file), 'utf8'));
          if (data) {
            data._key = file.slice('session-'.length, -'.json'.length);
            sessions.push(data);
          }
        } catch {}
      }
    }
  } catch {}
  return sessions;
}

function keyOf(session) {
  return session?._key || session?.bridge_key || session?.session_id;
}

function isAlive(pid) {
  if (!pid || Number.isNaN(pid)) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function killDaemon(key) {
  const pid = readPid(key);
  if (!pid) return false;
  try {
    process.kill(pid, 'SIGTERM');
    return true;
  } catch {
    // Process already dead - that's fine
    return false;
  }
}

// Respawn the daemon if it is not running. It used to start only on SessionStart, so a
// crash or Discord restart killed presence for the rest of the session.
// nodePath is baked into the generated OpenCode plugin, whose host process is Bun rather
// than Node, so process.execPath would point at the wrong binary there.
function ensureDaemon(key, cwd, options = {}) {
  try {
    const data = read(key) || {};
    if (!data.workspace && cwd) {
      write(key, {
        session_id: data.session_id || key,
        client: data.client || 'claude',
        session_start: data.session_start || Date.now(),
        workspace: { project: path.basename(cwd), branch: null, dir: cwd },
      });
    }
    if (isAlive(readPid(key))) return;
    const { spawn } = require('child_process');
    const child = spawn(options.nodePath || process.execPath, [path.join(__dirname, 'daemon.js'), key], {
      detached: true, stdio: 'ignore', windowsHide: true,
    });
    writePid(key, child.pid);
    child.unref();
  } catch {}
}

module.exports = {
  ensureDir,
  write,
  read,
  readAllSessions,
  remove,
  writePid,
  readPid,
  keyOf,
  isAlive,
  killDaemon,
  ensureDaemon,
};
