#!/usr/bin/env node
const { execSync } = require('child_process');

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
  let raw = '';
  try {
    raw = await readStdin(3000);
    if (!raw) return;

    const input = JSON.parse(raw);
    const sessionId = input.session_id;
    const config = require('./config');

    // `code-presence off` skips the bridge write but still chains to the original statusline.
    if (sessionId && config.isEnabled()) {
      const bridge = require('./bridge');
      const transcript = require('./transcript');
      const key = config.bridgeKey('claude', sessionId);

      const bridgeData = {
        session_id: sessionId,
        client: 'claude',
        timestamp: Math.floor(Date.now() / 1000),
      };

      // The statusline also runs after an idle cleanup removed the bridge file. Restoring the
      // start here keeps the elapsed timer right when the next event is a render, not a hook.
      const existing = bridge.read(key) || {};
      const recorded = existing.session_start;
      const start = transcript.resolveStart(recorded, input.transcript_path);
      if (start && start !== recorded) bridgeData.session_start = start;

      // Model info
      const modelId = input.model?.id || '';
      if (input.model) {
        bridgeData.model = input.model.display_name || input.model.id || 'Claude';
        bridgeData.model_id = modelId;
        bridgeData.version = input.version;
      }

      // Token usage
      const tokensIn = input.context_window?.total_input_tokens || 0;
      const tokensOut = input.context_window?.total_output_tokens || 0;
      if (input.context_window) {
        bridgeData.tokens = {
          in: tokensIn,
          out: tokensOut,
          total: tokensIn + tokensOut,
        };
        bridgeData.context_remaining_pct = input.context_window.remaining_percentage;

        // Tokens count from the sitting's start, like the elapsed timer: the baseline
        // is the cumulative total when this sitting began. One already recorded for
        // this start stands (bridge.write merges, so omitting it keeps it); otherwise
        // a sitting born with the conversation baselines at zero and a resumed one
        // at the current total. After an idle cleanup dropped the bridge file, the
        // transcript still says which case this is, so tokens recover correctly.
        const baselineForStart = start && existing.tokens_baseline
          && (existing.session_start === start || existing.session_start === Math.floor(start / 1000));
        if (!baselineForStart) {
          const info = transcript.sittingInfo(input.transcript_path);
          if (info) {
            bridgeData.tokens_baseline = info.resumed
              ? { in: tokensIn, out: tokensOut }
              : { in: 0, out: 0 };
          }
        }
      }

      bridge.write(key, bridgeData);
      bridge.ensureDaemon(key, input.cwd || input.workspace?.current_dir); // [patch]
    }
  } catch {
    // Don't let bridge errors break the statusline
  }

  // Chain to original statusline
  try {
    const config = require('./config');
    const originalCmd = config.getOriginalStatusline();

    // Never chain to one of our own scripts - a poisoned config would recurse.
    if (originalCmd && raw && !config.isOwnedCommand(originalCmd)) {
      const output = execSync(originalCmd, {
        input: raw,
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      process.stdout.write(output);
    }
  } catch {
    // If original statusline fails, output nothing rather than crash
  }
}

main().then(() => process.exit(0));
