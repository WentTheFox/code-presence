// Claude Code appends every event of a conversation to one JSONL transcript. Its first
// timestamp is when the conversation began, so unlike a clock reading taken by whichever
// hook last ran it survives compaction, resume and idle periods. Reading it keeps the
// Discord elapsed timer stable instead of restarting it on every auto-compaction.
const fs = require('fs');

const CHUNK_BYTES = 64 * 1024;
const MAX_CHUNKS = 8;

const toMs = (t) => (t < 1e12 ? t * 1000 : t);

// The first timestamp the transcript holds: usually in the first chunk, but a session can
// open with large attachments, so scan a few chunks before giving up.
function sessionStart(transcriptPath) {
  if (!transcriptPath) return null;

  let fd = null;
  let offset = 0;
  let earliest = null;
  try {
    fd = fs.openSync(transcriptPath, 'r');
    const buffer = Buffer.alloc(CHUNK_BYTES);
    for (let chunk = 0; chunk < MAX_CHUNKS && earliest === null; chunk++) {
      const read = fs.readSync(fd, buffer, 0, CHUNK_BYTES, offset);
      if (read <= 0) break;
      offset += read;
      // A chunk can end mid-line; that fragment simply fails to parse and is skipped.
      for (const line of buffer.toString('utf8', 0, read).split('\n')) {
        if (!line.includes('"timestamp"')) continue;
        let entry;
        try {
          entry = JSON.parse(line);
        } catch {
          continue;
        }
        const ms = Date.parse(entry.timestamp);
        if (Number.isFinite(ms) && (earliest === null || ms < earliest)) earliest = ms;
      }
    }
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }
  return earliest;
}

// Once the bridge file has a start, trust it and skip the transcript read.
function resolveStart(recorded, transcriptPath) {
  if (recorded) return toMs(recorded);
  return sessionStart(transcriptPath);
}

module.exports = { sessionStart, resolveStart };
