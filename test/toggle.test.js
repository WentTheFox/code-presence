const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const CLI = path.resolve(__dirname, '..', 'bin', 'cli.js');

// Everything is redirected so the test never touches a real install, bridge or Discord.
function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'code-presence-toggle-'));
  const env = {
    ...process.env,
    CODE_PRESENCE_BRIDGE_DIR: path.join(root, 'bridge'),
    CODE_PRESENCE_CONFIG_DIR: path.join(root, 'config'),
    CODE_PRESENCE_LEGACY_BRIDGE_DIR: path.join(root, 'legacy-bridge'),
    CLAUDE_CONFIG_DIR: path.join(root, 'claude'),
    XDG_CONFIG_HOME: path.join(root, 'xdg'),
  };
  delete env.CODE_PRESENCE_DISABLE;
  return {
    env,
    dir: (name) => path.join(root, name),
    run: (...args) => execFileSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' }),
  };
}

const presenceConfig = (box) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(box.dir('config'), 'code-presence.json'), 'utf8'));
  } catch {
    return {};
  }
};

test('off sets the flag and on clears it again', () => {
  const box = sandbox();

  assert.match(box.run('off'), /Rich presence disabled/);
  assert.strictEqual(presenceConfig(box).enabled, false);
  assert.match(box.run('status'), /Rich presence: disabled/);

  assert.match(box.run('on'), /Rich presence enabled/);
  assert.strictEqual(presenceConfig(box).enabled, undefined);
  assert.match(box.run('status'), /Rich presence: enabled/);
});

test('off drops the bridge files so they stop counting as sessions', () => {
  const box = sandbox();
  const bridgeDir = box.dir('bridge');
  fs.mkdirSync(bridgeDir, { recursive: true });
  fs.writeFileSync(path.join(bridgeDir, 'session-abc.json'), '{"session_id":"abc"}');

  box.run('off');
  assert.deepStrictEqual(fs.readdirSync(bridgeDir).filter((f) => f.startsWith('session-')), []);
});

test('off stops a running daemon, which is what clears the activity in Discord', async () => {
  const box = sandbox();
  const bridgeDir = box.dir('bridge');
  fs.mkdirSync(bridgeDir, { recursive: true });

  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const exited = new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 5000);
    child.once('exit', () => { clearTimeout(timer); resolve(true); });
  });
  try {
    fs.writeFileSync(path.join(bridgeDir, 'daemon-abc.pid'), String(child.pid));
    fs.writeFileSync(path.join(bridgeDir, 'session-abc.json'), '{"session_id":"abc"}');

    assert.match(box.run('off'), /Stopped 1 running daemon/);
    assert.strictEqual(await exited, true);
  } finally {
    if (child.exitCode === null) child.kill();
  }
});

test('CODE_PRESENCE_DISABLE=1 silences a single session without changing the config', () => {
  const box = sandbox();
  const out = execFileSync(process.execPath, [CLI, 'status'], {
    env: { ...box.env, CODE_PRESENCE_DISABLE: '1' },
    encoding: 'utf8',
  });
  assert.match(out, /Rich presence: disabled/);
  assert.strictEqual(presenceConfig(box).enabled, undefined);
});
