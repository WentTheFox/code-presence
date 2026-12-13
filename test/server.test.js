require('./isolate');
const test = require('node:test');
const assert = require('node:assert');
const { createServer } = require('../src/server');
const { exchange } = require('../src/sync');
const { summarize, buildPresence } = require('../src/presence');
const config = require('../src/config');

const TOKEN = 'test-token-0123456789';
const none = { same: [], others: [] };
const session = (project, updated) => summarize({
  workspace: { project, dir: `/home/me/${project}`, branch: 'secret-branch' },
  tokens: { in: 1000, out: 500 },
  session_start: 1_800_000_000_000,
  activity: { status: 'coding', detail: `Editing ${project}.js`, updated_at: updated },
}, { visible: true });

async function withServer(options, run) {
  const server = createServer({ token: TOKEN, ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    await run((machine, token = TOKEN, instance = '') => ({ url, token, machine, instance }));
  } finally {
    server.close();
  }
}

test('machines see each other, not themselves, and leave on an empty update', () =>
  withServer({}, async (as) => {
    assert.deepStrictEqual(await exchange([session('a', 1)], as('one')), none);
    assert.deepStrictEqual(await exchange([session('b', 2)], as('two')), { same: [], others: [[session('a', 1)]] });
    await exchange([], as('one'));
    assert.deepStrictEqual(await exchange([session('b', 2)], as('two')), none);
  }));

test('systems sharing a machine are combined, not overwritten or counted twice', () =>
  withServer({}, async (as) => {
    await exchange([session('a', 1)], as('pc', TOKEN, 'windows'));
    assert.deepStrictEqual(await exchange([session('b', 2)], as('pc', TOKEN, 'wsl')),
      { same: [session('a', 1)], others: [] });
    const seen = await exchange([session('c', 3)], as('laptop'));
    assert.strictEqual(seen.others.length, 1);
    assert.strictEqual(seen.others[0].length, 2);
  }));

test('silent machines expire', () => {
  let time = 0;
  return withServer({ ttlMs: 100, now: () => time }, async (as) => {
    await exchange([session('a', 1)], as('one'));
    time = 101;
    assert.deepStrictEqual(await exchange([session('b', 2)], as('two')), none);
  });
});

test('wrong token stores nothing', () =>
  withServer({}, async (as) => {
    await exchange([session('a', 1)], as('one', 'wrong'));
    assert.deepStrictEqual(await exchange([session('b', 2)], as('two')), none);
  }));

test('unconfigured or unreachable server falls back to nothing', async () => {
  assert.deepStrictEqual(await exchange([session('a', 1)], null), none);
  assert.deepStrictEqual(await exchange([session('a', 1)], { url: 'http://127.0.0.1:1', token: TOKEN, machine: 'x' }), none);
});

test('hidden projects leak neither name, detail, repo nor path', () => {
  const hidden = summarize(
    { workspace: { project: 'secret', dir: '/secret' }, activity: { detail: 'Editing secret.js' } },
    { visible: false, repoUrl: 'https://github.com/x/secret' },
  );
  assert.ok(!JSON.stringify(hidden).includes('secret'));
  assert.ok(!JSON.stringify(session('a', 1)).match(/secret-branch|\/home/));
});

test('combined presence counts machines and is order independent', () => {
  const one = [session('a', 1), session('b', 3)];
  const two = [session('c', 2)];
  const presence = buildPresence([one, two]);
  assert.strictEqual(presence.details, 'Working on b [3 sessions, 2 machines]');
  assert.strictEqual(presence.state, '4.5k tokens | Claude Code');
  assert.deepStrictEqual(buildPresence([two, one]), presence);
  assert.strictEqual(buildPresence([one, []]).details, 'Working on b [2 sessions]');
  assert.strictEqual(buildPresence([[]]), null);
});

test('tokens count from the sitting start, clamped at zero', () => {
  const resumed = summarize({
    client: 'opencode',
    workspace: { project: 'app', dir: '/home/me/app' },
    activity: { status: 'coding', updated_at: 10 },
    tokens: { in: 5000, out: 2000 },
    tokens_baseline: { in: 3000, out: 1000 },
    session_start: 1_800_000_000_000,
  }, { visible: true });
  assert.strictEqual(resumed.tokensIn, 2000);
  assert.strictEqual(resumed.tokensOut, 1000);
  assert.strictEqual(buildPresence([[resumed]]).state, '3.0k tokens | OpenCode');

  const clamped = summarize({
    workspace: { project: 'app', dir: '/home/me/app' },
    tokens: { in: 10, out: 5 },
    tokens_baseline: { in: 9999, out: 9999 },
  }, { visible: true });
  assert.strictEqual(clamped.tokensIn, 0);
  assert.strictEqual(clamped.tokensOut, 0);
});

test('Claude and OpenCode sessions share one presence and one count', () => {
  const claude = summarize({
    client: 'claude',
    workspace: { project: 'app', dir: '/home/me/app' },
    activity: { status: 'coding', detail: 'Editing app.js', updated_at: 10 },
    tokens: { in: 1000, out: 500 },
    session_start: 1_800_000_000_000,
  }, { visible: true });
  const opencode = summarize({
    client: 'opencode',
    workspace: { project: 'app', dir: '/home/me/app' },
    model: 'DeepSeek V4.1 Flash',
    model_id: 'deepseek-v4.1-flash',
    model_provider: 'opencode',
    activity: { status: 'thinking', detail: 'Thinking...', updated_at: 20 },
    tokens: { in: 2000, out: 1000 },
    session_start: 1_800_000_000_000,
  }, { visible: true });

  const presence = buildPresence([[claude, opencode]]);
  assert.strictEqual(presence.details, 'Working on app [2 sessions]');
  assert.strictEqual(presence.state, '4.5k tokens | DeepSeek V4.1 Flash');
  assert.strictEqual(presence.smallImageKey, 'status-thinking');
  assert.match(presence.largeImageText, /2 sessions \| 1 Claude Code, 1 OpenCode/);
  assert.strictEqual(
    presence.largeImageKey,
    config.USING_LEGACY_APP ? 'claude-logo' : 'opencode-logo',
  );

  const modelPresence = buildPresence([[claude, opencode]], { imageMode: 'model' });
  assert.strictEqual(modelPresence.largeImageKey, 'model-deepseek');
});

test('hidden OpenCode project identifies the client without leaking the name', () => {
  const hidden = summarize({
    client: 'opencode',
    workspace: { project: 'secret', dir: '/secret' },
    model: 'GPT-5',
    activity: { status: 'idle', detail: 'Editing secret.js', updated_at: 1 },
  }, { visible: false });

  const presence = buildPresence([[hidden]]);
  assert.strictEqual(presence.details, 'Using OpenCode');
  assert.strictEqual(presence.smallImageText, 'Waiting for input');
  assert.ok(!JSON.stringify(presence).includes('secret'));
});

test('older clients are treated as Claude Code by the server', () =>
  withServer({}, async (as) => {
    const legacy = {
      project: 'old',
      model: 'Opus 5',
      tokensIn: 10,
      tokensOut: 5,
      updated: 1,
      status: 'coding',
      detail: 'Editing old.js',
    };
    await exchange([legacy], as('one'));
    const seen = await exchange([session('b', 2)], as('two'));
    assert.strictEqual(seen.others[0][0].client, 'claude');
    assert.strictEqual(seen.others[0][0].modelFamily, 'other');
  }));

test('the server keeps client identity so machines count both together', () =>
  withServer({}, async (as) => {
    const claude = summarize({
      client: 'claude',
      workspace: { project: 'app', dir: '/home/me/app' },
      activity: { status: 'coding', updated_at: 1 },
    }, { visible: true });
    const opencode = summarize({
      client: 'opencode',
      workspace: { project: 'app', dir: '/home/me/app' },
      model: 'DeepSeek V4',
      model_id: 'deepseek-v4',
      activity: { status: 'idle', updated_at: 2 },
    }, { visible: true });

    await exchange([claude], as('one'));
    const seenByTwo = await exchange([opencode], as('two'));
    assert.strictEqual(seenByTwo.others[0][0].client, 'claude');
    assert.strictEqual(seenByTwo.same.length, 0);

    const seenByOne = await exchange([claude], as('one'));
    assert.strictEqual(seenByOne.others[0][0].client, 'opencode');

    const presence = buildPresence([[claude], seenByOne.others[0]]);
    assert.strictEqual(presence.details, 'Working on app [2 sessions, 2 machines]');
  }));
