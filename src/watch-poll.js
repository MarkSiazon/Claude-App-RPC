// Pure helpers for the daemon's file-watch + mtime-poll fallback. Kept out of
// daemon.js so they're unit-testable without booting the daemon (daemon.js
// runs side effects — mkdir, logging, the IPC connect — at import time).
//
// The daemon reacts to on-disk changes (state.json, pause.json, config.json,
// aggregate.json) two ways at once: a directory watcher (instant) and this
// mtime poll (never misses). fs.watch is reliable on macOS/Linux via
// inotify/FSEvents, but on Windows it drops events when the writer commits via
// atomic rename — which state.js, pause.js, the scanner, and the settings GUI
// all do. So on Windows the poll is effectively the primary path and runs an
// order of magnitude faster; elsewhere it's a lazy backstop.

export const WATCH_POLL_MS = 30_000;
export const WATCH_POLL_WIN_MS = 3_000;

// How often the fallback poll runs. Fast on Windows (watcher unreliable),
// lazy on macOS/Linux (watcher reliable — this is just belt-and-suspenders).
export function pollIntervalMs(platform = process.platform) {
  return platform === 'win32' ? WATCH_POLL_WIN_MS : WATCH_POLL_MS;
}

// Per-target poll decision, given the last mtime we reacted to (`prev`) and
// the file's current mtime (`cur`):
//   `undefined` — not yet observed (`prev`) or transient stat failure (`cur`)
//   `null`      — observed absent (file does not exist on disk)
//   number      — file mtimeMs
//
// Returns:
//   'seed' — first observation of an existing file (unseeded): record the
//            baseline, don't react (the file merely already existed at startup).
//   'fire' — file changed (mtime advanced), appeared after being observed absent
//            (e.g. pause.json or config.json created on Windows where fs.watch
//            drops atomic-rename events), or disappeared after being observed
//            present (e.g. pause.json removed by `claude-rpc resume`).
//   'idle' — no change, transient stat failure, or mtime went backwards.
// Both the watcher and the poll record into the same baseline, so a change
// one path already handled resolves to 'idle' for the other instead of a
// duplicate push.
export function pollDecision(prev, cur) {
  if (cur === undefined) return 'idle';
  if (prev === undefined) return cur === null ? 'idle' : 'seed';
  if (prev === null) return cur === null ? 'idle' : 'fire';
  if (cur === null) return 'fire';
  return cur > prev ? 'fire' : 'idle';
}

// Match a filename reported by fs.watch against a target basename.
// Windows filesystems are case-insensitive and ReadDirectoryChangesW can
// report differing casing across renames; POSIX stays exact.
export function filenameMatches(targetName, reportedName, platform = process.platform) {
  if (!targetName || !reportedName) return false;
  if (platform === 'win32') {
    return String(targetName).toLowerCase() === String(reportedName).toLowerCase();
  }
  return String(targetName) === String(reportedName);
}

// Normalize a directory path for cross-source matching (e.g. hook cwd vs
// transcript cwd). Converts backslashes to forward slashes, strips trailing
// slashes (preserving root), normalizes MSYS/Git-Bash `/c/...` prefixes on
// Windows, and lowercases on Windows.
export function normalizePathForMatch(p, platform = process.platform) {
  if (!p) return '';
  let s = String(p).trim().replace(/\\/g, '/');
  if (platform === 'win32') {
    const msys = /^\/([a-zA-Z])(\/.*)?$/.exec(s);
    if (msys) s = `${msys[1]}:${msys[2] || '/'}`;
    s = s.toLowerCase();
  }
  // Strip trailing slashes unless the entire path is root (`/` or `c:/`).
  while (s.length > 1 && s.endsWith('/') && !/^[a-zA-Z]:\/$/.test(s)) {
    s = s.slice(0, -1);
  }
  return s;
}

const CONNECTION_ERROR_CODES = new Set([
  'EPIPE',
  'ECONNRESET',
  'ENOENT',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ERR_STREAM_WRITE_AFTER_END',
  // Windows named-pipe teardown / half-open pipe error shapes.
  'EOF',
  'EBADF',
  'ENOTCONN',
  'ECONNABORTED',
  'EIO',
  'ESHUTDOWN',
  'ERR_SOCKET_CLOSED',
]);

// Heuristic: does this error indicate the Discord IPC transport itself is dead
// (vs. a transient/application-level failure)? Covers both POSIX unix sockets
// and Windows named pipes (`\\?\pipe\discord-ipc-*`).
export function isIpcConnectionError(e) {
  const code = (e && e.code) || '';
  if (CONNECTION_ERROR_CODES.has(code)) return true;
  const m = String((e && e.message) || '').toLowerCase();
  return /closed|reset|broken pipe|not connected|disconnect|write after end|socket|econnreset|epipe|connection|pipe/.test(m);
}
