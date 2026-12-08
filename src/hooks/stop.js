#!/usr/bin/env node

function readStdin(timeoutMs) {
  return new Promise((resolve) => {
    let data = '';
    const timer = setTimeout(() => resolve(data), timeoutMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', () => { clearTimeout(timer); resolve(data); });
    process.stdin.on('error', () => { clearTimeout(timer); resolve(data); });
    process.stdin.resume();
  });
}

async function main() {
  try {
    const raw = await readStdin(3000);
    if (!raw) return;

    const input = JSON.parse(raw);
    const sessionId = input.session_id;
    if (!sessionId) return;

    const config = require('../config');
    if (!config.isEnabled()) return;
    const bridge = require('../bridge');
    const transcript = require('../transcript');
    const key = config.bridgeKey('claude', sessionId);

    // The daemon drops the bridge file after a long idle period, so recover the real start
    // from the transcript instead of restarting the timer when the turn ends.
    const start = transcript.resolveStart(bridge.read(key)?.session_start, input.transcript_path);

    const data = {
      session_id: sessionId,
      client: 'claude',
      timestamp: Math.floor(Date.now() / 1000),
      activity: {
        status: 'idle',
        detail: 'Waiting for input',
        tool: null,
        updated_at: Math.floor(Date.now() / 1000),
      },
    };
    if (start) data.session_start = start;

    bridge.write(key, data);
    bridge.ensureDaemon(key, input.cwd); // [patch]
  } catch {
    // Never break Claude Code
  }
}

main().then(() => process.exit(0));
