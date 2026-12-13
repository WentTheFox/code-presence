#!/usr/bin/env node

const command = process.argv[2];
const args = process.argv.slice(3);

function printHelp() {
  console.log(`
${require('../package.json').name} - Discord Rich Presence for Claude Code and OpenCode

Usage:
  code-presence <command>

Commands:
  setup       Install hooks/plugin for Claude Code and OpenCode
  uninstall   Remove hooks/plugin and restore original settings
  status      Show current presence status
  off         Hide rich presence until "on" (e.g. while testing another RPC app)
  on          Show rich presence again

Setup options:
  --claude-only    Only install Claude Code hooks
  --opencode-only  Only install the OpenCode plugin
  --all            Install for both clients
  --no-claude      Skip Claude Code
  --no-opencode    Skip OpenCode

Options:
  --help, -h  Show this help message
  --version   Show version

Examples:
  code-presence setup               # Install for detected clients
  code-presence setup --all         # Install for both
  code-presence off                 # Hide presence (e.g. testing another RPC app)
  code-presence on                  # Show presence again
  code-presence uninstall           # Remove completely
  code-presence status              # Check if it's working
`);
}

function setupOptions() {
  const options = {};
  if (args.includes('--claude-only')) return { claude: true, opencode: false };
  if (args.includes('--opencode-only')) return { claude: false, opencode: true };
  if (args.includes('--all')) return { claude: true, opencode: true };
  if (args.includes('--no-claude')) options.claude = false;
  if (args.includes('--no-opencode')) options.opencode = false;
  return options;
}

function showStatus() {
  const fs = require('fs');
  const path = require('path');
  const config = require('../src/config');
  const opencode = require('../src/opencode/install');
  const { clientLabel, sittingTokens } = require('../src/presence');
  const { readUsage } = require('../src/opencode/usage');

  console.log(`${config.APP_NAME} status\n`);

  console.log(`  Rich presence: ${config.isEnabled() ? 'enabled' : 'disabled'}`);

  // Claude Code settings.json
  let settings = {};
  try {
    settings = JSON.parse(fs.readFileSync(config.SETTINGS_PATH, 'utf8'));
  } catch {}

  const hookEvents = ['SessionStart', 'PostToolUse', 'Stop', 'SessionEnd'];
  let installedHooks = 0;
  for (const event of hookEvents) {
    const hooks = settings.hooks?.[event] || [];
    const hasPresence = hooks.some((e) => e.hooks?.some((h) => config.isOwnedCommand(h.command)));
    if (hasPresence) installedHooks++;
  }
  const statuslineInstalled = config.isOwnedCommand(settings.statusLine?.command);
  console.log(`  Claude Code hooks: ${installedHooks}/${hookEvents.length} installed`);
  console.log(`  Claude Code statusline: ${statuslineInstalled ? 'installed' : 'not installed'}`);

  const opencodeInstalled = opencode.isInstalled();
  const opencodeCurrent = opencodeInstalled && opencode.isCurrent();
  console.log(`  OpenCode plugin: ${opencodeInstalled ? (opencodeCurrent ? 'installed' : 'installed (stale - re-run setup)') : 'not installed'}`);
  if (opencodeInstalled) console.log(`    ${opencode.pluginFile()}`);

  // Check Client ID
  console.log(`\n  Discord Client ID: ${config.DISCORD_CLIENT_ID === 'YOUR_CLIENT_ID' ? 'NOT SET' : config.DISCORD_CLIENT_ID}`);

  // Check for active sessions
  try {
    const files = fs.readdirSync(config.BRIDGE_DIR);
    const sessions = files.filter((f) => f.startsWith('session-') && f.endsWith('.json'));
    const daemons = files.filter((f) => f.startsWith('daemon-') && f.endsWith('.pid'));

    console.log(`\n  Active sessions: ${sessions.length}`);
    console.log(`  Running daemons: ${daemons.length}`);

    let totalTokensIn = 0, totalTokensOut = 0;

    for (const sessionFile of sessions) {
      try {
        const data = JSON.parse(fs.readFileSync(path.join(config.BRIDGE_DIR, sessionFile), 'utf8'));
        const project = data.workspace?.project || 'unknown';
        const status = data.activity?.status || 'unknown';

        // OpenCode's plugin API can fail to deliver usage; its local database still has it.
        let tokens = data.tokens;
        let model = data.model;
        if (data.client === 'opencode') {
          const usage = readUsage(data.session_id);
          if (usage) {
            tokens = tokens || usage.tokens;
            model = model || usage.model;
          }
        }

        console.log(`\n  [${clientLabel(data.client)}] ${project} | ${model || 'unknown'} | ${status}`);
        if (tokens) {
          const sitting = sittingTokens({ ...data, tokens });
          console.log(`    Tokens: ${sitting.in} in / ${sitting.out} out`);
          totalTokensIn += sitting.in;
          totalTokensOut += sitting.out;
        }
      } catch {}
    }

    if (sessions.length > 1) {
      console.log(`\n  --- Totals across ${sessions.length} sessions ---`);
      console.log(`  Tokens: ${totalTokensIn} in / ${totalTokensOut} out (${totalTokensIn + totalTokensOut} total)`);
    }
  } catch {
    console.log('\n  No active sessions.');
  }

  // Check original statusline
  const originalCmd = config.getOriginalStatusline();
  if (originalCmd) {
    console.log(`\n  Original Claude Code statusline saved: yes`);
  }
}

switch (command) {
  case 'setup':
    require('../src/cli/setup').run(setupOptions());
    break;
  case 'uninstall':
    require('../src/cli/uninstall').run();
    break;
  case 'status':
    showStatus();
    break;
  case 'off':
    require('../src/cli/toggle').run(false);
    break;
  case 'on':
    require('../src/cli/toggle').run(true);
    break;
  case '--version':
    console.log(require('../package.json').version);
    break;
  case '--help':
  case '-h':
  case undefined:
    printHelp();
    break;
  default:
    console.error(`Unknown command: ${command}`);
    printHelp();
    process.exit(1);
}
