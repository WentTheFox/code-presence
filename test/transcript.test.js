const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sessionStart, resolveStart, sittingInfo } = require('../src/transcript');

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

test('reopening after more than a day idle starts a new sitting', () => {
  const file = transcript([
    event('2026-12-06T17:59:21.000Z'),
    event('2026-12-06T20:00:00.000Z'),
    event('2026-12-13T05:57:33.000Z'),
    event('2026-12-13T06:30:00.000Z'),
  ]);
  assert.strictEqual(sessionStart(file), Date.parse('2026-12-13T05:57:33.000Z'));
});

test('an overnight gap keeps the original start', () => {
  const file = transcript([
    event('2026-12-06T17:59:21.000Z'),
    event('2026-12-07T08:00:00.000Z'),
    event('2026-12-07T09:00:00.000Z'),
  ]);
  assert.strictEqual(sessionStart(file), Date.parse('2026-12-06T17:59:21.000Z'));
});

test('a continuous session spanning days keeps the original start', () => {
  const start = Date.parse('2026-12-06T17:59:21.000Z');
  const lines = [];
  for (let hours = 0; hours <= 72; hours += 12) {
    lines.push(event(new Date(start + hours * 3600_000).toISOString()));
  }
  assert.strictEqual(sessionStart(transcript(lines)), start);
});

test('an old recorded start echoing creation is corrected to the current sitting', () => {
  const created = Date.parse('2026-12-06T17:59:21.000Z');
  const file = transcript([
    event('2026-12-06T17:59:21.000Z'),
    event('2026-12-06T20:00:00.000Z'),
    event('2026-12-13T05:57:33.000Z'),
  ]);
  assert.strictEqual(resolveStart(created, file), Date.parse('2026-12-13T05:57:33.000Z'));

  // A genuine continuous long sitting revalidates to the same start.
  const continuous = transcript([
    event('2026-12-06T17:59:21.000Z'),
    event('2026-12-07T08:00:00.000Z'),
    event('2026-12-08T08:00:00.000Z'),
    event('2026-12-09T08:00:00.000Z'),
  ]);
  assert.strictEqual(resolveStart(created, continuous), created);
});

test('sittingInfo reports whether the sitting resumed after a long gap', () => {
  const resumed = transcript([
    event('2026-12-06T17:59:21.000Z'),
    event('2026-12-13T05:57:33.000Z'),
  ]);
  assert.deepStrictEqual(sittingInfo(resumed), {
    start: Date.parse('2026-12-13T05:57:33.000Z'),
    first: Date.parse('2026-12-06T17:59:21.000Z'),
    resumed: true,
  });

  const continuous = transcript([
    event('2026-12-06T17:59:21.000Z'),
    event('2026-12-07T08:00:00.000Z'),
  ]);
  assert.deepStrictEqual(sittingInfo(continuous), {
    start: Date.parse('2026-12-06T17:59:21.000Z'),
    first: Date.parse('2026-12-06T17:59:21.000Z'),
    resumed: false,
  });
  assert.strictEqual(sittingInfo(null), null);
});

test('a recorded start wins and is normalised to milliseconds', () => {
  const file = transcript([event('2026-12-07T17:02:34.929Z')]);
  assert.strictEqual(resolveStart(1_800_000_000_000, file), 1_800_000_000_000);
  assert.strictEqual(resolveStart(1_800_000_000, file), 1_800_000_000_000);
  assert.strictEqual(resolveStart(null, file), Date.parse('2026-12-07T17:02:34.929Z'));
  assert.strictEqual(resolveStart(undefined, null), null);
});
