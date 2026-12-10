// Smarter idle transitions: configurable idleGraceSec / staleGraceSec,
// per-frame `idle` variants with `minIdleSec`, and idleDuration / idleMinutes vars.

import { test } from 'node:test';
import assert from 'node:assert/strict';

const { applyIdle, buildVars } = await import('../src/format.js');
const { resolveFrameVariant } = await import('../src/presence.js');

function baseState(over = {}) {
  return {
    sessionId: 'smarter-idle-test',
    status: 'working',
    cwd: '/tmp/proj',
    currentTool: 'Edit',
    currentFile: '/tmp/proj/app.js',
    filesOpened: ['/tmp/proj/app.js'],
    filesEdited: ['/tmp/proj/app.js'],
    filesRead: [],
    claudeClosed: false,
    liveSessions: [{ cwd: '/tmp/proj', mtime: Date.now() - 120_000 }],
    lastActivity: Date.now() - 90_000,
    tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 },
    ...over,
  };
}

test('applyIdle: idleGraceSec holds active status + tool context before entering idle', () => {
  const now = Date.now();
  const duringGrace = baseState({
    lastActivity: now - 80_000,
    liveSessions: [{ cwd: '/tmp/proj', mtime: now - 80_000 }],
  });
  const held = applyIdle(duringGrace, { idleThresholdSec: 60, idleGraceSec: 45, staleSessionMin: 5 });
  assert.equal(held.status, 'working');
  assert.equal(held.currentTool, 'Edit');
  assert.equal(held.inIdleGrace, true);
  assert.ok(held.idleGraceRemainingSec >= 1 && held.idleGraceRemainingSec <= 26);

  const pastGrace = baseState({
    lastActivity: now - 115_000,
    liveSessions: [{ cwd: '/tmp/proj', mtime: now - 115_000 }],
  });
  const enteredIdle = applyIdle(pastGrace, { idleThresholdSec: 60, idleGraceSec: 45, staleSessionMin: 5 });
  assert.equal(enteredIdle.status, 'idle');
  assert.equal(enteredIdle.currentTool, null);
  assert.equal(enteredIdle.inIdleGrace, undefined);
});

test('applyIdle: idleGraceSec 0 preserves immediate idle transition', () => {
  const now = Date.now();
  const pastIdle = baseState({
    lastActivity: now - 80_000,
    liveSessions: [{ cwd: '/tmp/proj', mtime: now - 80_000 }],
  });
  const enteredIdle = applyIdle(pastIdle, { idleThresholdSec: 60, idleGraceSec: 0, staleSessionMin: 5 });
  assert.equal(enteredIdle.status, 'idle');
});

test('applyIdle: staleGraceSec holds idle through quiet transcript grace window before clearing', () => {
  const now = Date.now();
  const idleDuringGrace = baseState({
    status: 'idle',
    lastActivity: now - 100_000,
    liveSessions: [],
  });
  const heldIdle = applyIdle(idleDuringGrace, {
    idleThresholdSec: 60,
    idleGraceSec: 0,
    staleSessionMin: 5,
    staleGraceSec: 90,
  });
  assert.equal(heldIdle.status, 'idle');

  const idlePastGrace = baseState({
    status: 'idle',
    lastActivity: now - 160_000,
    liveSessions: [],
  });
  const cleared = applyIdle(idlePastGrace, {
    idleThresholdSec: 60,
    idleGraceSec: 0,
    staleSessionMin: 5,
    staleGraceSec: 90,
  });
  assert.equal(cleared.status, 'stale');
});

test('resolveFrameVariant: applies frame.idle overrides for idle and desktopIdle after minIdleSec', () => {
  const now = 1_000_000;
  const frame = {
    details: 'Working in {project}',
    state: '{messages} prompts',
    largeImageText: 'Base tooltip',
    idle: {
      minIdleSec: 120,
      details: 'Away from {project}',
      state: 'Idle for {idleDuration}',
    },
  };

  assert.equal(resolveFrameVariant(frame, { status: 'working', lastActivity: now - 300_000 }, now).details, 'Working in {project}');
  assert.equal(resolveFrameVariant(frame, { status: 'idle', lastActivity: now - 60_000 }, now).details, 'Working in {project}');

  const variantIdle = resolveFrameVariant(frame, { status: 'idle', lastActivity: now - 180_000 }, now);
  assert.equal(variantIdle.details, 'Away from {project}');
  assert.equal(variantIdle.state, 'Idle for {idleDuration}');
  assert.equal(variantIdle.largeImageText, 'Base tooltip');
  assert.equal('idle' in variantIdle, false);
  assert.equal('minIdleSec' in variantIdle, false);

  const variantDesktop = resolveFrameVariant(frame, { status: 'desktopIdle', lastActivity: now - 180_000 }, now);
  assert.equal(variantDesktop.details, 'Away from {project}');
});

test('buildVars: exposes idleDuration, idleMinutes, and inIdleGrace', () => {
  const now = Date.now();
  const idleVars = buildVars(baseState({ status: 'idle', lastActivity: now - 125_000 }), { appName: 'Claude Code' }, {});
  assert.equal(idleVars.idleDuration, '2m 5s');
  assert.equal(idleVars.idleMinutes, 2);
  assert.equal(idleVars.inIdleGrace, 0);

  const graceVars = buildVars(baseState({ status: 'working', inIdleGrace: true, lastActivity: now - 70_000 }), { appName: 'Claude Code' }, {});
  assert.equal(graceVars.idleDuration, '');
  assert.equal(graceVars.idleMinutes, 0);
  assert.equal(graceVars.inIdleGrace, 1);
});
