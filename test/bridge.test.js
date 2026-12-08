require('./isolate');
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
const bridge = require('../src/bridge');

test('Claude keeps its session id, OpenCode gets a safe prefix', () => {
  assert.strictEqual(config.bridgeKey('claude', 'abc-123'), 'abc-123');
  assert.strictEqual(config.bridgeKey('opencode', 'ses_abc/123'), 'opencode-ses_abc_123');
});

test('readAllSessions exposes the bridge key, not just session_id', () => {
  const id = `test-${crypto.randomUUID()}`;
  const key = config.bridgeKey('opencode', id);
  try {
    bridge.write(key, { session_id: id, client: 'opencode', activity: { status: 'idle' } });
    const own = bridge.readAllSessions().find((s) => s._key === key);
    assert.ok(own);
    assert.strictEqual(bridge.keyOf(own), key);
    assert.strictEqual(bridge.keyOf({ session_id: 'legacy' }), 'legacy');
    const temps = fs.readdirSync(config.BRIDGE_DIR)
      .filter((f) => f.startsWith(`session-${key}.json.`) && f.endsWith('.tmp'));
    assert.deepStrictEqual(temps, []);
  } finally {
    bridge.remove(key);
  }
  assert.strictEqual(bridge.read(key), null);
});

test('a failed atomic rename still records the update', () => {
  const id = `test-rename-${crypto.randomUUID()}`;
  const key = config.bridgeKey('opencode', id);
  const originalRename = fs.renameSync;
  try {
    bridge.write(key, { session_id: id, client: 'opencode', activity: { status: 'idle' } });
    // Windows refuses the rename when another writer briefly holds the target open.
    fs.renameSync = () => {
      const err = new Error('EPERM: operation not permitted');
      err.code = 'EPERM';
      throw err;
    };
    bridge.write(key, { activity: { status: 'coding' } });
    assert.strictEqual(bridge.read(key).activity.status, 'coding');
  } finally {
    fs.renameSync = originalRename;
    bridge.remove(key);
  }
});

test('a daemon on one session does not delete another session', () => {
  // keyOf is what the daemon uses to decide which bridge file belongs to it.
  const a = { _key: 'a', session_id: 'a' };
  const b = { _key: 'opencode-b', session_id: 'b' };
  assert.strictEqual(bridge.keyOf(a), 'a');
  assert.strictEqual(bridge.keyOf(b), 'opencode-b');
  assert.notStrictEqual(bridge.keyOf(a), bridge.keyOf(b));
});
