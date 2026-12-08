const fs = require('fs');
const config = require('../config');
const bridge = require('../bridge');
const { stopDaemons } = require('./cleanup');

function sessionKeys() {
  try {
    return fs.readdirSync(config.BRIDGE_DIR)
      .filter((file) => file.startsWith('session-') && file.endsWith('.json'))
      .map((file) => file.slice('session-'.length, -'.json'.length));
  } catch {
    return [];
  }
}

// `off` stops the daemons before removing their files: disconnecting is what clears the
// activity we set in Discord, which is the point of pausing while another app shows its own.
function run(enabled) {
  config.setEnabled(enabled);

  if (enabled) {
    console.log('Rich presence enabled.');
    console.log('  The next Claude Code or OpenCode event shows it again.');
    return;
  }

  const killed = stopDaemons(config.BRIDGE_DIR);
  for (const key of sessionKeys()) bridge.remove(key);

  console.log('Rich presence disabled.');
  if (killed > 0) console.log(`  Stopped ${killed} running daemon(s).`);
  console.log('  Run `code-presence on` to restore it.');
}

module.exports = { run };
