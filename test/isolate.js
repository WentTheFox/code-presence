// Tests must not read the developer's live config or bridge directory: a real
// `code-presence off`, a configured server or a running session would change the result.
// Each test file runs in its own process, so pointing the environment at a fresh temp
// tree here is enough - require this before anything from `src/`.
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'code-presence-test-'));

process.env.CODE_PRESENCE_BRIDGE_DIR = path.join(root, 'bridge');
process.env.CODE_PRESENCE_CONFIG_DIR = path.join(root, 'config');
process.env.CODE_PRESENCE_LEGACY_BRIDGE_DIR = path.join(root, 'legacy-bridge');
process.env.CLAUDE_CONFIG_DIR = path.join(root, 'claude');
process.env.OPENCODE_CONFIG_DIR = path.join(root, 'opencode');
process.env.XDG_CONFIG_HOME = path.join(root, 'xdg');
delete process.env.CODE_PRESENCE_DISABLE;
delete process.env.CODE_PRESENCE_IMAGES;

module.exports = { root };
