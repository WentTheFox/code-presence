const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sessionStart, resolveStart } = require('../src/transcript');

function transcript(lines) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'code-presence-transcript-'));
  const file = path.join(dir, 'session.jsonl');
  fs.writeFileSync(file, lines.join('\n') + '\n');
  return file;
}

const event = (timestamp, extra = {}) =>
  JSON.stringify({ type: 'user', message: { role: 'user', content: 'hi' }, timestamp, ...extra });

test('the first timestamp is the session start, not the latest one', () => {
  const file = transcript([
    JSON.stringify({ type: 'mode', mode: 'normal' }),
    event('2026-12-07T17:02:34.929Z'),
    event('2026-12-08T03:25:18.695Z'),
  ]);
  assert.strictEqual(sessionStart(file), Date.parse('2026-12-07T17:02:34.929Z'));
});

test('auto-compaction does not move the start', () => {
  const file = transcript([
    event('2026-12-08T01:02:00.000Z'),
    JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: '2026-12-08T03:20:38.000Z' }),
    event('2026-12-08T03:20:39.000Z'),
  ]);
  assert.strictEqual(sessionStart(file), Date.parse('2026-12-08T01:02:00.000Z'));
});

test('malformed lines and lines without a timestamp are skipped', () => {
  const file = transcript([
    '{"type":"mode","mode":"normal"}',
    '{"broken": ',
    event('2026-12-07T20:00:00.000Z'),
    JSON.stringify({ type: 'attachment' }),
    event('not a date'),
  ]);
  assert.strictEqual(sessionStart(file), Date.parse('2026-12-07T20:00:00.000Z'));
});

test('a missing or unreadable transcript yields null', () => {
  assert.strictEqual(sessionStart(null), null);
  assert.strictEqual(sessionStart(''), null);
  assert.strictEqual(sessionStart(path.join(os.tmpdir(), 'code-presence-missing.jsonl')), null);
  assert.strictEqual(sessionStart(transcript([JSON.stringify({ type: 'mode' })])), null);
});

test('a recorded start wins and is normalised to milliseconds', () => {
  const file = transcript([event('2026-12-07T17:02:34.929Z')]);
  assert.strictEqual(resolveStart(1_800_000_000_000, file), 1_800_000_000_000);
  assert.strictEqual(resolveStart(1_800_000_000, file), 1_800_000_000_000);
  assert.strictEqual(resolveStart(null, file), Date.parse('2026-12-07T17:02:34.929Z'));
  assert.strictEqual(resolveStart(undefined, null), null);
});
