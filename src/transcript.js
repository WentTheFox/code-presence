// Claude Code appends every event of a conversation to one JSONL transcript. Its first
// timestamp is when the conversation began, so unlike a clock reading taken by whichever
// hook last ran it survives compaction, resume and idle periods. Reading it keeps the
// Discord elapsed timer stable instead of restarting it on every auto-compaction.
//
// One exception: a conversation reopened after a long idle (see RESUME_GAP_MS) is a new
// sitting. The timer then counts from the first entry after the gap, not from a start
// days ago - otherwise a resumed session pins the elapsed time at its creation age.
const fs = require('fs');
const config = require('./config');

const CHUNK_BYTES = 64 * 1024;
const MAX_CHUNKS = 8;

const toMs = (t) => (t < 1e12 ? t * 1000 : t);

function lineTimestamp(line) {
  if (!line.includes('"timestamp"')) return null;
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  const ms = Date.parse(entry.timestamp);
  return Number.isFinite(ms) ? ms : null;
}

function readChunks(fd, offset, length, onChunk) {
  const buffer = Buffer.alloc(CHUNK_BYTES);
  let position = offset;
  let remaining = length;
  while (remaining > 0) {
    const read = fs.readSync(fd, buffer, 0, Math.min(CHUNK_BYTES, remaining), position);
    if (read <= 0) break;
    position += read;
    remaining -= read;
    if (onChunk(buffer.toString('utf8', 0, read)) === false) break;
  }
}

// The first timestamp the transcript holds: usually in the first chunk, but a session can
// open with large attachments, so scan a few chunks before giving up.
function firstTimestamp(transcriptPath) {
  let fd = null;
  let earliest = null;
  try {
    fd = fs.openSync(transcriptPath, 'r');
    readChunks(fd, 0, CHUNK_BYTES * MAX_CHUNKS, (text) => {
      for (const line of text.split('\n')) {
        const ms = lineTimestamp(line);
        if (ms !== null && (earliest === null || ms < earliest)) earliest = ms;
      }
      // A chunk can end mid-line; that fragment simply fails to parse and is skipped.
      return earliest === null;
    });
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }
  return earliest;
}

// The last complete timestamp in the tail chunk. A partial line at either end of the
// tail simply fails to parse and is skipped.
function lastTimestamp(transcriptPath) {
  let fd = null;
  let latest = null;
  try {
    fd = fs.openSync(transcriptPath, 'r');
    const size = fs.fstatSync(fd).size;
    if (size === 0) return null;
    const offset = Math.max(0, size - CHUNK_BYTES);
    readChunks(fd, offset, size - offset, (text) => {
      for (const line of text.split('\n')) {
        const ms = lineTimestamp(line);
        if (ms !== null && (latest === null || ms > latest)) latest = ms;
      }
    });
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }
  return latest;
}

// First timestamp after the last idle gap longer than RESUME_GAP_MS, or `first` when
// there is no such gap. Only reached when the whole transcript spans more than the gap,
// so a continuous session lasting days still counts from its real start.
function sittingTimestamp(transcriptPath, first) {
  let fd = null;
  let pending = '';
  let previous = null;
  let sitting = null;
  const visit = (line) => {
    const ms = lineTimestamp(line);
    if (ms === null) return;
    if (previous !== null && ms - previous > config.RESUME_GAP_MS) sitting = ms;
    previous = ms;
  };
  try {
    fd = fs.openSync(transcriptPath, 'r');
    const size = fs.fstatSync(fd).size;
    readChunks(fd, 0, size, (text) => {
      const lines = (pending + text).split('\n');
      pending = lines.pop();
      lines.forEach(visit);
    });
    if (pending) visit(pending);
  } catch {
    return first;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }
  return sitting ?? first;
}

// Start of the current sitting: the conversation's first timestamp, unless it was
// reopened after a long idle, in which case the first entry after that gap.
// `resumed` says whether this sitting began after such a gap, which is how the
// statusline knows to baseline token counts at the reopening (see statusline.js).
function sittingInfo(transcriptPath) {
  if (!transcriptPath) return null;
  const first = firstTimestamp(transcriptPath);
  if (first === null) return null;
  const last = lastTimestamp(transcriptPath);
  const start = last === null || last - first <= config.RESUME_GAP_MS
    ? first
    : sittingTimestamp(transcriptPath, first);
  return { start, first, resumed: start > first };
}

function sessionStart(transcriptPath) {
  return sittingInfo(transcriptPath)?.start ?? null;
}

// A recent recorded start is trusted without a transcript read. An older one is
// revalidated: it may be a genuine long sitting, but it may also be a bridge file
// still echoing the conversation's creation time from before sitting starts were
// recorded, which the transcript's own gap logic now corrects.
function resolveStart(recorded, transcriptPath) {
  if (!recorded) return sessionStart(transcriptPath);
  const recordedMs = toMs(recorded);
  if (Date.now() - recordedMs <= config.RESUME_GAP_MS) return recordedMs;
  return sessionStart(transcriptPath) ?? recordedMs;
}

module.exports = { sessionStart, resolveStart, sittingInfo };
