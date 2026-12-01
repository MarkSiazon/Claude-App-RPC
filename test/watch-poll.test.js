// Unit coverage for the daemon's mtime-poll fallback logic (src/watch-poll.js).
// The daemon itself can't be imported under test (it boots on import), so the
// poll's decision rule and platform-aware cadence live in this pure module.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  pollDecision,
  pollIntervalMs,
  filenameMatches,
  normalizePathForMatch,
  isIpcConnectionError,
  WATCH_POLL_MS,
  WATCH_POLL_WIN_MS,
} from '../src/watch-poll.js';

test('pollIntervalMs: Windows polls fast, others lazily', () => {
  assert.equal(pollIntervalMs('win32'), WATCH_POLL_WIN_MS);
  assert.equal(pollIntervalMs('darwin'), WATCH_POLL_MS);
  assert.equal(pollIntervalMs('linux'), WATCH_POLL_MS);
  // Windows must be the faster cadence — that's the whole point of the split.
  assert.ok(WATCH_POLL_WIN_MS < WATCH_POLL_MS);
});

test('pollDecision: first observation only seeds the baseline', () => {
  assert.equal(pollDecision(undefined, 1000), 'seed');
});

test('pollDecision: advanced mtime fires (watcher missed the event)', () => {
  assert.equal(pollDecision(1000, 2000), 'fire');
});

test('pollDecision: unchanged mtime is idle (watcher already handled it)', () => {
  assert.equal(pollDecision(1000, 1000), 'idle');
});

test('pollDecision: a backwards mtime does not fire', () => {
  // File replaced with an older copy (restore/clock skew). Atomic writers
  // only ever move mtime forward, so this is never a real change to react to.
  assert.equal(pollDecision(2000, 1000), 'idle');
});

test('pollDecision: absent / stat-failed file is idle even before a baseline', () => {
  assert.equal(pollDecision(undefined, undefined), 'idle');
  assert.equal(pollDecision(1000, undefined), 'idle');
});

test('pollDecision: detects file creation and deletion when absence is tracked as null', () => {
  assert.equal(pollDecision(undefined, null), 'idle');
  assert.equal(pollDecision(null, null), 'idle');
  // File did not exist at startup (e.g. pause.json / config.json) and later appeared via atomic rename on Windows.
  assert.equal(pollDecision(null, 2000), 'fire');
  // File existed and was removed (e.g. pause.json deleted by `claude-rpc resume`).
  assert.equal(pollDecision(2000, null), 'fire');
});

test('filenameMatches: case-insensitive on win32, exact on POSIX', () => {
  assert.equal(filenameMatches('config.json', 'CONFIG.JSON', 'win32'), true);
  assert.equal(filenameMatches('pause.json', 'Pause.Json', 'win32'), true);
  assert.equal(filenameMatches('config.json', 'CONFIG.JSON', 'linux'), false);
  assert.equal(filenameMatches('config.json', 'config.json', 'darwin'), true);
  assert.equal(filenameMatches('config.json', '', 'win32'), false);
});

test('normalizePathForMatch: reconciles Windows backslashes, trailing slashes, casing, and MSYS paths', () => {
  assert.equal(
    normalizePathForMatch('C:\\Users\\Mark\\Repo\\', 'win32'),
    normalizePathForMatch('c:/users/mark/repo', 'win32'),
  );
  assert.equal(
    normalizePathForMatch('/c/Users/Mark/Repo/', 'win32'),
    'c:/users/mark/repo',
  );
  assert.equal(normalizePathForMatch('C:\\', 'win32'), 'c:/');
  assert.equal(normalizePathForMatch('/Users/Mark/Repo/', 'darwin'), '/Users/Mark/Repo');
  assert.equal(normalizePathForMatch('/', 'linux'), '/');
});

test('isIpcConnectionError: recognizes Windows named-pipe teardown codes and rejects app errors', () => {
  for (const code of ['EPIPE', 'ECONNRESET', 'EOF', 'EBADF', 'ENOTCONN', 'ECONNABORTED', 'ERR_SOCKET_CLOSED', 'ETIMEDOUT']) {
    const err = new Error('pipe failure');
    err.code = code;
    assert.equal(isIpcConnectionError(err), true, `expected ${code} to be treated as connection error`);
  }
  assert.equal(isIpcConnectionError(new Error('Named pipe closed unexpectedly')), true);
  const appErr = new Error('Invalid activity payload');
  appErr.code = 4000;
  assert.equal(isIpcConnectionError(appErr), false);
});
