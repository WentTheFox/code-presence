const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const STATUSLINE = path.resolve(__dirname, '..', 'src', 'statusline.js');

// Runs the real statusline script against a sandboxed bridge/config, the way
// Claude Code invokes it on stdin. A pid file naming this test process keeps
// ensureDaemon from spawning a real daemon in the sandbox.
function runStatusline({ transcriptLines, tokensIn, tokensOut, bridgePreset = null }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'code-presence-statusline-'));
  const bridgeDir = path.join(root, 'bridge');
  const transcriptPath = path.join(root, 'transcript.jsonl');
  const event = (timestamp) => JSON.stringify({ type: 'user', timestamp });
  fs.mkdirSync(bridgeDir, { recursive: true });
  fs.writeFileSync(transcriptPath, transcriptLines.map(event).join('\n') + '\n');

  const sessionID = 'test-session';
  const key = sessionID; // Claude sessions keep their historical bridge filename
  fs.writeFileSync(path.join(bridgeDir, `daemon-${key}.pid`), String(process.pid));
  if (bridgePreset) {
    fs.writeFileSync(path.join(bridgeDir, `session-${key}.json`), JSON.stringify(bridgePreset));
  }

  const env = {
    ...process.env,
    CODE_PRESENCE_BRIDGE_DIR: bridgeDir,
    CODE_PRESENCE_CONFIG_DIR: path.join(root, 'config'),
    CODE_PRESENCE_LEGACY_BRIDGE_DIR: path.join(root, 'legacy-bridge'),
    CLAUDE_CONFIG_DIR: path.join(root, 'claude'),
    XDG_CONFIG_HOME: path.join(root, 'xdg'),
  };
  delete env.CODE_PRESENCE_DISABLE;

  const input = {
    session_id: sessionID,
    transcript_path: transcriptPath,
    cwd: root,
    model: { id: 'claude-opus-4-5', display_name: 'Opus' },
    version: 'test',
    context_window: {
      total_input_tokens: tokensIn,
      total_output_tokens: tokensOut,
      remaining_percentage: 50,
    },
  };
  execFileSync(process.execPath, [STATUSLINE], { env, encoding: 'utf8', input: JSON.stringify(input) });

  const data = JSON.parse(fs.readFileSync(path.join(bridgeDir, `session-${key}.json`), 'utf8'));
  fs.rmSync(root, { recursive: true, force: true });
  return data;
}

test('a resumed conversation baselines tokens at the reopening', () => {
  const data = runStatusline({
    transcriptLines: ['2026-12-06T17:59:21.000Z', '2026-12-13T05:57:33.000Z'],
    tokensIn: 5000,
    tokensOut: 2000,
  });
  assert.strictEqual(data.session_start, Date.parse('2026-12-13T05:57:33.000Z'));
  assert.deepStrictEqual(data.tokens_baseline, { in: 5000, out: 2000 });
  assert.deepStrictEqual(data.tokens, { in: 5000, out: 2000, total: 7000 });
});

test('a conversation born in this sitting baselines at zero', () => {
  const data = runStatusline({
    transcriptLines: ['2026-12-13T05:57:33.000Z', '2026-12-13T06:30:00.000Z'],
    tokensIn: 5000,
    tokensOut: 2000,
  });
  assert.strictEqual(data.session_start, Date.parse('2026-12-13T05:57:33.000Z'));
  assert.deepStrictEqual(data.tokens_baseline, { in: 0, out: 0 });
});

test('a baseline already recorded for this sitting is kept', () => {
  const sitting = Date.parse('2026-12-13T05:57:33.000Z');
  const data = runStatusline({
    transcriptLines: ['2026-12-06T17:59:21.000Z', '2026-12-13T05:57:33.000Z'],
    tokensIn: 9000,
    tokensOut: 4000,
    bridgePreset: {
      session_id: 'test-session',
      client: 'claude',
      session_start: sitting,
      tokens_baseline: { in: 5000, out: 2000 },
    },
  });
  assert.deepStrictEqual(data.tokens_baseline, { in: 5000, out: 2000 });
});
