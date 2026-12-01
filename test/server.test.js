// Server route walker + api helpers. The dashboard's HTTP surface had
// zero direct test coverage before this. A broken windowedAggregate
// shape (the v0.4 split-server-out refactor came close) or an SSE
// handler that throws on a malformed event would be invisible.
//
// Strategy: boot the dashboard on a random high port via the child
// process so module-load side effects (PORT, opener-shellout) are
// real; hit every documented route; assert 200 + content-type +
// parseable JSON or SVG. SSE is excluded — the request never
// terminates by design.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function bootServer(port, extraEnv = {}) {
  const child = spawn(process.execPath, [join(ROOT, 'src', 'server', 'index.js')], {
    env: { ...process.env, CLAUDE_RPC_PORT: String(port), CLAUDE_RPC_NO_OPEN: '1', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    let done = false;
    const onStdout = (b) => {
      if (done) return;
      if (String(b).includes(`${port}`)) { done = true; resolve(child); }
    };
    child.stdout.on('data', onStdout);
    child.stderr.on('data', onStdout);
    child.on('error', reject);
    setTimeout(() => { if (!done) { done = true; resolve(child); } }, 1500);
  });
}

async function fetchJson(port, path) {
  const r = await fetch(`http://127.0.0.1:${port}${path}`);
  return { status: r.status, type: r.headers.get('content-type') || '', body: await r.text() };
}

test('server: every documented route returns 200 with sane content', async (t) => {
  // Pick a high port unlikely to clash with anything else.
  const PORT = 47570 + Math.floor(Math.random() * 200);
  const child = await bootServer(PORT);
  t.after(() => child.kill());
  await delay(120); // give listen() a beat

  // GET /api/state — JSON snapshot
  {
    const r = await fetchJson(PORT, '/api/state');
    assert.equal(r.status, 200);
    assert.match(r.type, /application\/json/);
    const data = JSON.parse(r.body);
    assert.ok('state' in data, '/api/state returns a state field');
    assert.ok('aggregate' in data, '/api/state returns an aggregate field');
  }

  // GET /api/aggregate — windowed roll-up
  {
    const r = await fetchJson(PORT, '/api/aggregate?range=7d');
    assert.equal(r.status, 200);
    const data = JSON.parse(r.body);
    // Either a real aggregate or null when no scan exists. Both are valid.
    if (data) assert.ok('byDay' in data || 'activeMs' in data || data === null);
  }

  // GET /api/insights — sorted line array
  {
    const r = await fetchJson(PORT, '/api/insights');
    assert.equal(r.status, 200);
    const data = JSON.parse(r.body);
    assert.ok(Array.isArray(data.insights));
  }

  // GET /api/badge.svg — SVG content
  {
    const r = await fetchJson(PORT, '/api/badge.svg?metric=hours&range=7d');
    assert.equal(r.status, 200);
    assert.match(r.type, /svg/);
    assert.match(r.body, /^<svg/);
  }

  // GET /api/card.svg — SVG content
  {
    const r = await fetchJson(PORT, '/api/card.svg?range=year');
    assert.equal(r.status, 200);
    assert.match(r.type, /svg/);
    assert.match(r.body, /^<svg/);
  }

  // GET / — main HTML page
  {
    const r = await fetchJson(PORT, '/');
    assert.equal(r.status, 200);
    assert.match(r.type, /text\/html/);
    assert.match(r.body, /<!doctype html>/i);
  }

  // GET /api/day/<key> — depends on the test machine having aggregates
  // for that day, so we expect 200 OR 404 (both are well-formed JSON).
  {
    const today = new Date();
    const k = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const r = await fetchJson(PORT, `/api/day/${k}`);
    assert.ok(r.status === 200 || r.status === 404, `expected 200 or 404, got ${r.status}`);
    JSON.parse(r.body);
  }

  // 404 path
  {
    const r = await fetchJson(PORT, '/totally-not-a-route');
    assert.equal(r.status, 404);
  }

  // Malformed percent-encoding must return 400, not crash the server.
  {
    const r = await fetchJson(PORT, '/api/project/%');
    assert.equal(r.status, 400, 'malformed /api/project/% returns 400');
    assert.deepEqual(JSON.parse(r.body), { error: 'bad request' });
  }
  {
    const r = await fetchJson(PORT, '/api/day/%');
    assert.equal(r.status, 400, 'malformed /api/day/% returns 400');
    assert.deepEqual(JSON.parse(r.body), { error: 'bad request' });
  }
  // Verify server is still alive after the bad requests.
  {
    const r = await fetchJson(PORT, '/api/state');
    assert.equal(r.status, 200, 'server still alive after malformed requests');
  }
});

// Direct unit test of the data-shape helpers, separate from the HTTP
// surface — lets a regression in windowedAggregate shape surface
// without booting the server.
test('windowedAggregate trims to range and recomputes roll-ups', async () => {
  const { windowedAggregate, rangeToDays } = await import('../src/server/api.js');

  const today = new Date(); today.setHours(0, 0, 0, 0);
  const ago = (n) => {
    const d = new Date(today); d.setDate(d.getDate() - n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  const agg = {
    byDay: {
      [ago(0)]:  { activeMs: 3600_000, userMessages: 1, cost: 0.1 },
      [ago(5)]:  { activeMs: 7200_000, userMessages: 2, cost: 0.2 },
      [ago(9)]:  { activeMs: 1800_000 }, // in the prior 7d window (days 7-13)
      [ago(40)]: { activeMs: 5400_000, userMessages: 3, cost: 0.3 },
    },
    streak: 1,
  };
  const win = windowedAggregate(agg, '7d');
  assert.ok(Object.keys(win.byDay).length === 2, 'days outside 7d window dropped');
  assert.equal(win.activeMs, 3600_000 + 7200_000);
  assert.equal(win.userMessages, 3);
  assert.ok(win.estimatedCost > 0);
  assert.equal(win.priorActiveMs, 1800_000, 'prior identical window summed for the range delta');
});

test('rangeToDays parses range tokens', async () => {
  const { rangeToDays } = await import('../src/server/api.js');
  assert.equal(rangeToDays('7d'), 7);
  assert.equal(rangeToDays('30d'), 30);
  assert.equal(rangeToDays('1y'), 365);
  assert.equal(rangeToDays('all'), Infinity);
  assert.equal(rangeToDays(undefined), 90, 'default 90d window');
  assert.ok(rangeToDays('99999999') <= 366, 'huge ranges clamp so windowedAggregate cannot spin');
});

test('buildHtml interpolates port', async () => {
  const { buildHtml } = await import('../src/server/page.js');
  const html = buildHtml({ port: 12345 });
  assert.match(html, /^<!doctype html>/i);
  assert.ok(html.includes('12345'), 'port appears in the footer');
});

test('aggregateToCsv flattens byDay into sorted daily rows', async () => {
  const { aggregateToCsv, CSV_COLUMNS } = await import('../src/server/api.js');
  const csv = aggregateToCsv({
    byDay: {
      '2026-01-02': { activeMs: 3_600_000, sessions: 1, userMessages: 5, cost: 0.5 },
      '2026-01-01': { activeMs: 7_200_000, sessions: 2, linesAdded: 100 },
    },
  });
  const lines = csv.trim().split('\n');
  assert.equal(lines[0], CSV_COLUMNS.join(','), 'header row matches column list');
  assert.ok(lines[1].startsWith('2026-01-01,'), 'rows sorted ascending by date');
  assert.ok(lines[2].startsWith('2026-01-02,'));
  assert.match(lines[1], /,2\.000,/, '7.2M ms → 2.000 activeHours');
});

test('aggregateToCsv handles empty / missing byDay', async () => {
  const { aggregateToCsv, CSV_COLUMNS } = await import('../src/server/api.js');
  assert.equal(aggregateToCsv({}).trim(), CSV_COLUMNS.join(','), 'header only when empty');
  assert.equal(aggregateToCsv(null).trim(), CSV_COLUMNS.join(','), 'null-safe');
});

test('validateFrames enforces schema, length, requires identifiers, and enabled toggle', async () => {
  const { validateFrames } = await import('../src/server/api.js');
  assert.equal(validateFrames(null).ok, false);
  assert.equal(validateFrames([]).ok, false);
  assert.equal(validateFrames([{ details: '', state: '' }]).ok, false);
  assert.equal(validateFrames([{ details: 'ok', state: '', requires: ['bad var!'] }]).ok, false);

  const ok = validateFrames([
    { details: ' Working in {project} ', state: '{modelPretty}', requires: 'project, modelPretty' },
    { details: 'Disabled frame', state: '', enabled: false },
  ]);
  assert.equal(ok.ok, true);
  assert.equal(ok.frames.length, 2);
  assert.equal(ok.frames[0].details, 'Working in {project}');
  assert.deepEqual(ok.frames[0].requires, ['project', 'modelPretty']);
  assert.equal('enabled' in ok.frames[0], false);
  assert.equal(ok.frames[1].enabled, false);
});

test('previewFrames renders realistic sample vars and honors enabled:false', async () => {
  const { previewFrames } = await import('../src/server/api.js');
  const res = previewFrames(
    [
      { details: 'Working in {project}', state: '{modelPretty} · {streak}d streak', requires: ['project'] },
      { details: 'Off frame', state: '{project}', enabled: false },
    ],
    { mode: 'sample' },
  );
  assert.equal(res.ok, true);
  assert.equal(res.mode, 'sample');
  assert.equal(res.frames[0].passes, true);
  assert.match(res.frames[0].details, /Working in claude-rpc/i);
  assert.match(res.frames[0].state, /14d streak/);
  assert.equal(res.frames[1].passes, false);
  assert.equal(res.frames[1].enabled, false);
});

test('saveFramesConfig persists rotation atomically without clobbering sibling config keys', async (t) => {
  const { saveFramesConfig } = await import('../src/server/api.js');
  const dir = mkdtempSync(join(tmpdir(), 'crpc-frames-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfgPath = join(dir, 'config.json');
  writeFileSync(cfgPath, JSON.stringify({ clientId: 'custom-id', presence: { githubButton: false } }, null, 2));

  const saved = saveFramesConfig(
    [{ details: 'Building {project}', state: '{todayHours} today', requires: ['project'] }],
    { configPath: cfgPath },
  );
  assert.equal(saved.ok, true);
  const onDisk = JSON.parse(readFileSync(cfgPath, 'utf8'));
  assert.equal(onDisk.clientId, 'custom-id', 'sibling top-level keys preserved');
  assert.equal(onDisk.presence.githubButton, false, 'sibling presence keys preserved');
  assert.equal(onDisk.presence.rotation.length, 1);
  assert.equal(onDisk.presence.rotation[0].details, 'Building {project}');
});

test('server: /api/frames GET, /api/frames/preview POST, and /api/frames POST work end-to-end', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'crpc-srv-frames-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfgPath = join(dir, 'config.json');
  writeFileSync(cfgPath, JSON.stringify({ clientId: 'test-client' }, null, 2));

  const PORT = 47800 + Math.floor(Math.random() * 150);
  const child = await bootServer(PORT, { CLAUDE_RPC_CONFIG_PATH: cfgPath });
  t.after(() => child.kill());
  await delay(150);

  // GET /api/frames
  const getRes = await fetchJson(PORT, '/api/frames');
  assert.equal(getRes.status, 200);
  const payload = JSON.parse(getRes.body);
  assert.ok(Array.isArray(payload.frames));
  assert.ok(Array.isArray(payload.varKeys) && payload.varKeys.length > 50);
  assert.ok(payload.sampleVars && payload.sampleVars.project);

  // POST /api/frames/preview
  const prevRes = await fetch(`http://127.0.0.1:${PORT}/api/frames/preview`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      mode: 'sample',
      frames: [{ details: 'Hello {project}', state: '{modelPretty}' }],
    }),
  });
  assert.equal(prevRes.status, 200);
  const prevData = await prevRes.json();
  assert.equal(prevData.ok, true);
  assert.match(prevData.frames[0].details, /Hello claude-rpc/i);

  // POST /api/frames (invalid payload → 400)
  const badRes = await fetch(`http://127.0.0.1:${PORT}/api/frames`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ frames: [] }),
  });
  assert.equal(badRes.status, 400);

  // CSRF defense: non-loopback Origin → 403 (both /api/frames and /api/frames/preview)
  const csrfOrigin = await fetch(`http://127.0.0.1:${PORT}/api/frames`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ frames: [{ details: 'Pwned', state: '' }] }),
  });
  assert.equal(csrfOrigin.status, 403);
  const csrfPreviewOrigin = await fetch(`http://127.0.0.1:${PORT}/api/frames/preview`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ frames: [{ details: 'Pwned', state: '' }] }),
  });
  assert.equal(csrfPreviewOrigin.status, 403);

  // CSRF defense: CORS-safelisted text/plain Content-Type → 415
  const csrfTextPlain = await fetch(`http://127.0.0.1:${PORT}/api/frames`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: JSON.stringify({ frames: [{ details: 'Pwned', state: '' }] }),
  });
  assert.equal(csrfTextPlain.status, 415);
  const csrfPreviewTextPlain = await fetch(`http://127.0.0.1:${PORT}/api/frames/preview`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: JSON.stringify({ frames: [{ details: 'Pwned', state: '' }] }),
  });
  assert.equal(csrfPreviewTextPlain.status, 415);

  // Verify rejected CSRF requests did NOT touch config.json
  const untouched = JSON.parse(readFileSync(cfgPath, 'utf8'));
  assert.equal('presence' in untouched, false, 'rejected CSRF requests must not write config.json');

  // POST /api/frames (valid loopback Origin + application/json → 200 and persisted to isolated cfgPath)
  const saveRes = await fetch(`http://127.0.0.1:${PORT}/api/frames`, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8', origin: `http://127.0.0.1:${PORT}` },
    body: JSON.stringify({
      frames: [{ details: 'Saved {project}', state: '{streak}d', requires: ['project'] }],
    }),
  });
  assert.equal(saveRes.status, 200);
  const onDisk = JSON.parse(readFileSync(cfgPath, 'utf8'));
  assert.equal(onDisk.clientId, 'test-client');
  assert.equal(onDisk.presence.rotation[0].details, 'Saved {project}');
});
