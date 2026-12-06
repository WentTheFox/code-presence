const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

let DatabaseSync;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  // Node without node:sqlite: the reader simply stays unavailable.
}

const usage = require('../src/opencode/usage');

function makeDb(dir, table, columns) {
  const file = path.join(dir, 'opencode.db');
  const db = new DatabaseSync(file);
  db.exec(`create table ${table} (${columns.join(', ')})`);
  return { file, db };
}

test('reads tokens and model from OpenCode session_v2', { skip: !DatabaseSync }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'code-presence-usage-'));
  const columns = [
    'id text primary key', 'tokens_input integer', 'tokens_output integer',
    'tokens_reasoning integer', 'tokens_cache_read integer', 'tokens_cache_write integer',
    'model text', 'time_archived integer', 'directory text',
  ];
  const { file, db } = makeDb(dir, 'session_v2', columns);
  db.prepare('insert into session_v2 values (?,?,?,?,?,?,?,?,?)')
    .run('ses_ok', 100, 20, 5, 900, 2, JSON.stringify({ id: 'deepseek-v4.1-flash', providerID: 'opencode-go' }), null, 'D:\\git\\demo');
  db.prepare('insert into session_v2 values (?,?,?,?,?,?,?,?,?)')
    .run('ses_old', 1, 1, 0, 0, 0, null, 123, null);
  db.close();

  process.env.CODE_PRESENCE_OPENCODE_DB = file;
  usage.reset();
  try {
    const got = usage.readUsage('ses_ok');
    assert.deepStrictEqual(got.tokens, { in: 102, out: 25, total: 127 });
    assert.strictEqual(got.model, 'Deepseek V4.1 Flash');
    assert.strictEqual(got.modelId, 'deepseek-v4.1-flash');
    assert.strictEqual(got.modelProvider, 'opencode-go');
    assert.strictEqual(got.directory, 'D:\\git\\demo');
    assert.strictEqual(usage.readUsage('ses_old'), null);
    assert.strictEqual(usage.readUsage('missing'), null);
  } finally {
    delete process.env.CODE_PRESENCE_OPENCODE_DB;
    usage.reset();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('falls back to the v1 session table and tolerates a missing database', { skip: !DatabaseSync }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'code-presence-usage-v1-'));
  const columns = ['id text primary key', 'tokens_input integer', 'tokens_output integer', 'model text'];
  const { file, db } = makeDb(dir, 'session', columns);
  db.prepare('insert into session values (?,?,?,?)')
    .run('ses_v1', 7, 3, JSON.stringify({ id: 'gpt-5', providerID: 'openai' }));
  db.close();

  process.env.CODE_PRESENCE_OPENCODE_DB = file;
  usage.reset();
  try {
    const got = usage.readUsage('ses_v1');
    assert.deepStrictEqual(got.tokens, { in: 7, out: 3, total: 10 });
    assert.strictEqual(got.model, 'GPT 5');

    process.env.CODE_PRESENCE_OPENCODE_DB = path.join(dir, 'missing.db');
    usage.reset();
    assert.strictEqual(usage.readUsage('ses_v1'), null);
  } finally {
    delete process.env.CODE_PRESENCE_OPENCODE_DB;
    usage.reset();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
