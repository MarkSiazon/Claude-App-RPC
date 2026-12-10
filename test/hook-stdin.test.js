// Grok's hook runner writes one JSON line and leaves stdin open until the
// hook process exits. Reading stdin until EOF therefore never returns, and
// the runner reports "timed out after 5000ms". These spawn the real CLI.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const hook = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'hook.js');
const stateFile = join(tmpdir(), 'claude-rpc', 'state-hook-stdin-open.json');

after(() => {
  try {
    rmSync(stateFile, { force: true });
  } catch {
    /* ignore */
  }
});

function runHook(payload, { closeStdin }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [hook, 'PreToolUse'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
    });
    child.stdin.write(payload);
    if (closeStdin) child.stdin.end();
    const timer = setTimeout(() => {
      child.kill();
      resolve({ killed: true, out });
    }, 2000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ killed: false, code, out });
    });
  });
}

const line =
  JSON.stringify({
    hook_event_name: 'PreToolUse',
    tool_name: 'Read',
    tool_input: { file_path: 'README.md' },
    session_id: 'hook-stdin-open',
  }) + '\n';

test('PreToolUse returns without waiting for stdin to close', async () => {
  const result = await runHook(line, { closeStdin: false });
  assert.equal(result.killed, false);
  assert.equal(result.code, 0);
  assert.equal(result.out, '{"continue":true}');
  const state = JSON.parse(
    readFileSync(join(tmpdir(), 'claude-rpc', 'state-hook-stdin-open.json'), 'utf8'),
  );
  assert.equal(state.currentTool, 'Read');
  assert.ok(state.tools >= 1);
});

test('PreToolUse still accepts a payload followed by EOF', async () => {
  const result = await runHook(line, { closeStdin: true });
  assert.equal(result.killed, false);
  assert.equal(result.code, 0);
  assert.equal(result.out, '{"continue":true}');
});
