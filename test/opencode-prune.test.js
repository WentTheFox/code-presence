require('./isolate');
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Keep this test away from the live bridge directory.
const bridgeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'code-presence-prune-'));
process.env.CODE_PRESENCE_BRIDGE_DIR = bridgeDir;
process.env.CODE_PRESENCE_LEGACY_BRIDGE_DIR = path.join(bridgeDir, 'legacy');

const config = require('../src/config');
const bridge = require('../src/bridge');
const { OpenCodePresence } = require('../src/opencode/plugin');

test('pruneStale removes old sessions and keeps recent ones', async () => {
  const staleID = `test-stale-${crypto.randomUUID()}`;
  const recentID = `test-recent-${crypto.randomUUID()}`;
  const staleKey = config.bridgeKey('opencode', staleID);
  const recentKey = config.bridgeKey('opencode', recentID);
  const now = Date.now();

  try {
    bridge.write(staleKey, {
      session_id: staleID,
      client: 'opencode',
      workspace: { project: 'stale', dir: os.tmpdir() },
      activity: { status: 'idle', updated_at: 1 },
    });
    bridge.write(recentKey, {
      session_id: recentID,
      client: 'opencode',
      workspace: { project: 'recent', dir: os.tmpdir() },
      activity: { status: 'idle', updated_at: 1 },
    });

    const ctx = {
      app: { version: 'test' },
      session: {
        get: async ({ sessionID }) => ({
          id: sessionID,
          location: { directory: os.tmpdir() },
          time: {
            created: sessionID === recentID ? now : now - 31 * 60 * 1000,
            updated: sessionID === recentID ? now : now - 31 * 60 * 1000,
          },
        }),
      },
    };

    const presence = new OpenCodePresence(ctx, {});
    await presence.pruneStale();

    assert.strictEqual(bridge.read(staleKey), null);
    assert.ok(bridge.read(recentKey));
  } finally {
    bridge.remove(staleKey);
    bridge.remove(recentKey);
    fs.rmSync(bridgeDir, { recursive: true, force: true });
  }
});
