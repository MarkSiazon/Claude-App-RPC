// Data-shape helpers used by the dashboard's /api routes. Pure functions
// over the aggregate + state files; no HTTP concerns. Tested separately
// from the routing layer.

import { basename, dirname } from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readActiveState } from '../state.js';
import { buildVars, fillTemplate, applyIdle, framePasses, humanModel } from '../format.js';
import { readAggregate, findLiveSessions, dayKey } from '../scanner.js';
import { loadConfig as loadSharedConfig } from '../config.js';
import { DEFAULT_CONFIG } from '../default-config.js';
import { CONFIG_PATH } from '../paths.js';
import { renameSyncRetry } from '../atomic-rename.js';

function effectiveConfigPath(override) {
  return override || process.env.CLAUDE_RPC_CONFIG_PATH || CONFIG_PATH;
}

// Re-export under the historical name so any external callers (e.g. tests
// that did `import { loadConfig } from '../api.js'`) still resolve.
// Internally everything uses the shared loader so a bad config doesn't
// blank out the dashboard with `{}` — it falls back to defaults.
export function loadConfig(configPath) {
  return loadSharedConfig({ path: effectiveConfigPath(configPath) });
}

export function rangeToDays(range) {
  if (range === 'all') return Infinity;
  if (range === '1y') return 365;
  const n = parseInt(range, 10);
  // Clamp to a year-and-change. windowedAggregate loops once per day, so an
  // unclamped `?range=99999999` would spin ~100M iterations and wedge the
  // single-threaded serve process — reachable from any localhost page.
  return Number.isFinite(n) && n > 0 ? Math.min(n, 366) : 90;
}

// Filter byDay to a windowed slice; also recompute roll-ups (top files etc.)
// scoped to that window. Returns a shape similar to the aggregate but trimmed.
export function windowedAggregate(agg, range) {
  if (!agg) return null;
  const days = rangeToDays(range);
  if (!Number.isFinite(days)) return agg; // 'all' → pass through

  const today = new Date(); today.setHours(0, 0, 0, 0);
  const keepKeys = new Set();
  for (let i = 0; i < days; i++) {
    const d = new Date(today); d.setDate(d.getDate() - i);
    keepKeys.add(dayKey(d.getTime()));
  }

  const byDay = {};
  let activeMs = 0, prompts = 0, toolCalls = 0, lines = 0, linesRem = 0, cost = 0, sessions = 0;
  let inputTokens = 0, outputTokens = 0, cacheReadTokens = 0, cacheWriteTokens = 0;
  for (const [k, day] of Object.entries(agg.byDay || {})) {
    if (!keepKeys.has(k)) continue;
    byDay[k] = day;
    activeMs += day.activeMs || 0;
    prompts += day.userMessages || 0;
    toolCalls += day.toolCalls || 0;
    lines += day.linesAdded || 0;
    linesRem += day.linesRemoved || 0;
    cost += day.cost || 0;
    sessions += day.sessions || 0;
    inputTokens += day.inputTokens || 0;
    outputTokens += day.outputTokens || 0;
    cacheReadTokens += day.cacheReadTokens || 0;
    cacheWriteTokens += day.cacheWriteTokens || 0;
  }

  // Prior identical window (the `days` days immediately before this one) so the
  // range card can show a "vs prior" delta like the today card does. Finite
  // windows only — the 'all' branch returned early above. Bounded (days<=366).
  let priorActiveMs = 0;
  for (let i = days; i < days * 2; i++) {
    const d = new Date(today); d.setDate(d.getDate() - i);
    const day = (agg.byDay || {})[dayKey(d.getTime())];
    if (day) priorActiveMs += day.activeMs || 0;
  }

  return {
    range,
    byDay,
    activeMs,
    priorActiveMs,
    userMessages: prompts,
    toolCalls,
    linesAdded: lines,
    linesRemoved: linesRem,
    linesNet: lines - linesRem,
    estimatedCost: cost,
    sessions,
    inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens,
    grandTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
    // Pass-through global keys for context.
    streak: agg.streak,
    longestStreak: agg.longestStreak,
    daysSinceFirst: agg.daysSinceFirst,
    peakHour: agg.peakHour,
    bestDay: agg.bestDay,
    projects: agg.projects || {},
    toolBreakdown: agg.toolBreakdown || {},
    topEditedFiles: agg.topEditedFiles || [],
    languages: agg.languages || {},
    bashCommands: agg.bashCommands || {},
    webDomains: agg.webDomains || {},
    subagents: agg.subagents || {},
    costByModel: agg.costByModel || {},
    modelsUsed: agg.modelsUsed || {},
    mcpToolCalls: agg.mcpToolCalls || 0,
    builtinToolCalls: agg.builtinToolCalls || 0,
    byHour: agg.byHour || {},
    byWeekday: agg.byWeekday || {},
    notifications: agg.notifications || 0,
  };
}

// Live snapshot: current state + lifetime aggregate + rendered rotation frames.
// Used by GET /api/state — the SSE 'state' event tells the client to refetch.
export function snapshot() {
  const config = loadConfig();
  const live = findLiveSessions({ thresholdMs: 90_000 });
  let state = readActiveState();
  state.liveSessions = live;
  state = applyIdle(state, config);
  const aggregate = readAggregate() || {};
  const vars = buildVars(state, config, aggregate);
  const p = config.presence || {};
  const frames = (p.rotation || []).map((f) => ({
    details: fillTemplate(f.details || '', vars),
    state: fillTemplate(f.state || '', vars),
    passes: framePasses(f, vars),
    requires: f.requires || null,
  }));
  return {
    now: Date.now(),
    state,
    aggregate: {
      sessions: aggregate.sessions,
      subagentRuns: aggregate.subagentRuns,
      userMessages: aggregate.userMessages,
      toolCalls: aggregate.toolCalls,
      uniqueFiles: aggregate.uniqueFiles,
      activeMs: aggregate.activeMs,
      wallMs: aggregate.wallMs,
      inputTokens: aggregate.inputTokens,
      outputTokens: aggregate.outputTokens,
      cacheReadTokens: aggregate.cacheReadTokens,
      cacheWriteTokens: aggregate.cacheWriteTokens,
      byDay: aggregate.byDay || {},
      byHour: aggregate.byHour || {},
      byWeekday: aggregate.byWeekday || {},
      projects: aggregate.projects || {},
      toolBreakdown: aggregate.toolBreakdown || {},
      topEditedFiles: (aggregate.topEditedFiles || []).slice(0, 12).map((e) => ({ file: basename(e.path), path: e.path, count: e.count })),
      streak: aggregate.streak,
      longestStreak: aggregate.longestStreak,
      daysSinceFirst: aggregate.daysSinceFirst,
      bestDay: aggregate.bestDay,
      peakHour: aggregate.peakHour,
      linesAdded: aggregate.linesAdded || 0,
      linesRemoved: aggregate.linesRemoved || 0,
      linesNet: aggregate.linesNet || 0,
      languages: aggregate.languages || {},
      bashCommands: aggregate.bashCommands || {},
      webDomains: aggregate.webDomains || {},
      subagents: aggregate.subagents || {},
      mcpToolCalls: aggregate.mcpToolCalls || 0,
      builtinToolCalls: aggregate.builtinToolCalls || 0,
      estimatedCost: aggregate.estimatedCost || 0,
      costByModel: aggregate.costByModel || {},
      modelsUsed: aggregate.modelsUsed || {},
      notifications: aggregate.notifications || 0,
    },
    vars,
    frames,
  };
}

// Curated payload for the animated /wrapped year-in-review page. One flat
// object the client turns into story slides — all the headline lifetime stats.
const WRAPPED_WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export function wrappedData() {
  const agg = readAggregate() || {};
  const fresh = (agg.inputTokens || 0) + (agg.outputTokens || 0);
  const cache = (agg.cacheReadTokens || 0) + (agg.cacheWriteTokens || 0);
  const tokens = fresh + cache;
  const langs = Object.entries(agg.languages || {}).sort((a, b) => (b[1].edits || 0) - (a[1].edits || 0));
  const top = (agg.topEditedFiles || [])[0] || null;
  let peakWd = null;
  for (const [k, v] of Object.entries(agg.byWeekday || {})) {
    if (!peakWd || (v.activeMs || 0) > peakWd.ms) peakWd = { day: Number(k), ms: v.activeMs || 0 };
  }
  return {
    generatedAt: Date.now(),
    activeMs: agg.activeMs || 0,
    sessions: agg.sessions || 0,
    prompts: agg.userMessages || 0,
    toolCalls: agg.toolCalls || 0,
    tokens, freshTokens: fresh, cacheTokens: cache,
    cachePct: tokens > 0 ? Math.round((cache / tokens) * 100) : 0,
    streak: agg.streak || 0,
    longestStreak: agg.longestStreak || 0,
    daysSinceFirst: agg.daysSinceFirst || 0,
    topLanguage: langs[0] ? { name: langs[0][0], edits: langs[0][1].edits || 0 } : null,
    languages: langs.slice(0, 5).map(([name, v]) => ({ name, edits: v.edits || 0 })),
    hotspot: top ? { name: basename(String(top.path || '')), count: top.count, daysSinceLastEdit: top.daysSinceLastEdit } : null,
    peakHour: (Number.isInteger(agg.peakHour?.hour) && agg.peakHour.hour >= 0 && agg.peakHour.hour <= 23) ? agg.peakHour.hour : null,
    peakWeekday: peakWd ? { name: WRAPPED_WEEKDAYS[peakWd.day], hours: peakWd.ms / 3_600_000 } : null,
    modelSplit: (agg.modelSplit || []).slice(0, 4).map((m) => ({ model: humanModel(m.model) || m.model, costPct: m.costPct || 0, tokenPct: m.tokenPct || 0 })),
    linesAdded: agg.linesAdded || 0,
    linesNet: agg.linesNet ?? ((agg.linesAdded || 0) - (agg.linesRemoved || 0)),
    cost: agg.estimatedCost || 0,
    bestDay: agg.bestDay ? { date: agg.bestDay.day, hours: (agg.bestDay.activeMs || 0) / 3_600_000 } : null,
    uniqueFiles: agg.uniqueFiles || 0,
    subagentRuns: agg.subagentRuns || 0,
    notifications: agg.notifications || 0,
  };
}

export function projectDrilldown(name) {
  const agg = readAggregate() || {};
  const projects = agg.projects || {};
  const project = projects[name];
  if (!project) return null;
  return {
    name,
    ...project,
    files: (agg.topEditedFiles || []).slice(0, 25),
    tools: agg.toolBreakdown || {},
  };
}

export function dayDetail(dayKeyStr) {
  const agg = readAggregate() || {};
  const day = (agg.byDay || {})[dayKeyStr];
  if (!day) return null;
  return { day: dayKeyStr, ...day };
}

// Flatten the aggregate's byDay map into a daily-rows CSV for spreadsheet /
// pandas analysis. One row per day, sorted ascending. Date keys are
// YYYY-MM-DD and all other columns are numeric, so nothing needs quoting.
export const CSV_COLUMNS = [
  'date', 'activeMs', 'activeHours', 'sessions', 'userMessages', 'toolCalls',
  'linesAdded', 'linesRemoved', 'cost', 'inputTokens', 'outputTokens',
  'cacheReadTokens', 'cacheWriteTokens', 'notifications',
];

export function aggregateToCsv(agg) {
  const byDay = (agg && agg.byDay) || {};
  const rows = [CSV_COLUMNS.join(',')];
  for (const date of Object.keys(byDay).sort()) {
    const d = byDay[date] || {};
    const activeMs = d.activeMs || 0;
    rows.push([
      date,
      activeMs,
      (activeMs / 3_600_000).toFixed(3),
      d.sessions || 0,
      d.userMessages || 0,
      d.toolCalls || 0,
      d.linesAdded || 0,
      d.linesRemoved || 0,
      (d.cost || 0).toFixed(4),
      d.inputTokens || 0,
      d.outputTokens || 0,
      d.cacheReadTokens || 0,
      d.cacheWriteTokens || 0,
      d.notifications || 0,
    ].join(','));
  }
  return rows.join('\n') + '\n';
}

// ── Frame Editor & Live Preview helpers ──────────────────────────────────────

const MAX_FRAMES = 50;
const MAX_TEMPLATE_LEN = 256;
const VAR_KEY_RE = /^[A-Za-z0-9_]{1,64}$/;

// Realistic sample state + aggregate so the Frame Editor's Live Preview renders
// meaningful Discord cards even on a fresh install or when Claude Code is idle.
export function buildSampleVars(config = loadConfig()) {
  const now = Date.now();
  const todayStr = dayKey(now);
  const sampleState = {
    status: 'working',
    model: 'claude-sonnet-4-6',
    cwd: '/workspace/claude-rpc',
    currentTool: 'Edit',
    currentFile: '/workspace/claude-rpc/src/daemon.js',
    sessionStart: now - 42 * 60_000,
    lastActivity: now - 5_000,
    messages: 18,
    tools: 64,
    filesOpened: ['src/daemon.js', 'src/watch-poll.js', 'test/watch-poll.test.js'],
    filesEdited: ['src/daemon.js', 'src/watch-poll.js'],
    filesRead: ['src/discord-ipc.js'],
    tokens: { input: 24500, output: 14200, cacheRead: 185000, cacheWrite: 12000 },
    toolBreakdown: { Edit: 24, Read: 28, Bash: 12 },
    usage: { sessionPct: 28, weeklyPct: 41, fetchedAt: now },
  };
  const sampleAggregate = {
    activeMs: 142 * 3_600_000,
    wallMs: 180 * 3_600_000,
    sessions: 84,
    userMessages: 1420,
    toolCalls: 6840,
    uniqueFiles: 312,
    inputTokens: 1_850_000,
    outputTokens: 920_000,
    cacheReadTokens: 24_500_000,
    cacheWriteTokens: 1_240_000,
    linesAdded: 18420,
    linesRemoved: 6310,
    linesNet: 12110,
    streak: 14,
    longestStreak: 29,
    daysSinceFirst: 68,
    estimatedCost: 48.25,
    peakHour: { hour: 21, activeMs: 18 * 3_600_000 },
    bestDay: { day: todayStr, activeMs: 6.4 * 3_600_000 },
    topEditedFiles: [{ path: '/workspace/claude-rpc/src/daemon.js', count: 47 }],
    languages: {
      JavaScript: { edits: 410, files: 42 },
      TypeScript: { edits: 195, files: 18 },
      CSS: { edits: 88, files: 7 },
    },
    toolBreakdown: { Read: 2400, Edit: 1900, Bash: 1120 },
    projects: {
      'claude-rpc': { activeMs: 64 * 3_600_000, sessions: 38, userMessages: 610, toolCalls: 2900 },
    },
    byDay: {
      [todayStr]: {
        activeMs: 2.6 * 3_600_000,
        sessions: 3,
        userMessages: 42,
        toolCalls: 165,
        linesAdded: 480,
        linesRemoved: 120,
        inputTokens: 82000,
        outputTokens: 41000,
        cacheReadTokens: 920000,
        cacheWriteTokens: 54000,
        cost: 2.15,
      },
    },
  };
  return buildVars(sampleState, config, sampleAggregate);
}

// Validate and normalize a rotation frames array before previewing or saving.
export function validateFrames(frames) {
  if (!Array.isArray(frames)) {
    return { ok: false, error: 'frames must be an array' };
  }
  if (frames.length === 0) {
    return { ok: false, error: 'at least one frame is required' };
  }
  if (frames.length > MAX_FRAMES) {
    return { ok: false, error: `too many frames (max ${MAX_FRAMES})` };
  }
  const normalized = [];
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (!f || typeof f !== 'object' || Array.isArray(f)) {
      return { ok: false, error: `frame #${i + 1} must be an object` };
    }
    const details = typeof f.details === 'string' ? f.details.trim() : '';
    const state = typeof f.state === 'string' ? f.state.trim() : '';
    if (details.length > MAX_TEMPLATE_LEN || state.length > MAX_TEMPLATE_LEN) {
      return { ok: false, error: `frame #${i + 1} exceeds ${MAX_TEMPLATE_LEN} characters` };
    }
    const enabled = f.enabled !== false;
    if (enabled && !details && !state) {
      return { ok: false, error: `frame #${i + 1} needs details or state text` };
    }
    let requires = [];
    if (typeof f.requires === 'string') {
      requires = f.requires.split(',').map((s) => s.trim()).filter(Boolean);
    } else if (Array.isArray(f.requires)) {
      requires = f.requires.map((s) => String(s || '').trim()).filter(Boolean);
    }
    for (const k of requires) {
      if (!VAR_KEY_RE.test(k)) {
        return { ok: false, error: `frame #${i + 1} has invalid requires variable "${k}"` };
      }
    }
    const out = { details, state };
    if (requires.length) out.requires = requires;
    if (!enabled) out.enabled = false;
    normalized.push(out);
  }
  return { ok: true, frames: normalized };
}

export function previewFrames(rawFrames, { mode = 'live', configPath } = {}) {
  const checked = validateFrames(rawFrames);
  if (!checked.ok) return checked;
  const config = loadConfig(configPath);
  const vars = mode === 'sample' ? buildSampleVars(config) : snapshot().vars;
  const rendered = checked.frames.map((f) => ({
    raw: f,
    details: fillTemplate(f.details || '', vars).slice(0, 128),
    state: fillTemplate(f.state || '', vars).slice(0, 128),
    passes: framePasses(f, vars),
    enabled: f.enabled !== false,
    requires: f.requires || [],
  }));
  return { ok: true, mode: mode === 'sample' ? 'sample' : 'live', frames: rendered };
}

export function getFramesPayload({ configPath } = {}) {
  const config = loadConfig(configPath);
  const snap = snapshot();
  const sampleVars = buildSampleVars(config);
  const rotation = Array.isArray(config.presence?.rotation) ? config.presence.rotation : [];
  const frames = rotation.map((f) => ({
    details: f.details || '',
    state: f.state || '',
    requires: Array.isArray(f.requires) ? f.requires : (f.requires ? [f.requires] : []),
    enabled: f.enabled !== false,
  }));
  const defaultFrames = (DEFAULT_CONFIG.presence?.rotation || []).map((f) => ({
    details: f.details || '',
    state: f.state || '',
    requires: Array.isArray(f.requires) ? f.requires : (f.requires ? [f.requires] : []),
    enabled: f.enabled !== false,
  }));
  return {
    frames,
    defaultFrames,
    liveVars: snap.vars || {},
    sampleVars,
    varKeys: Object.keys(sampleVars).sort(),
  };
}

export function saveFramesConfig(rawFrames, { configPath } = {}) {
  const checked = validateFrames(rawFrames);
  if (!checked.ok) return checked;
  const target = effectiveConfigPath(configPath);
  let existing = {};
  if (existsSync(target)) {
    try {
      const parsed = JSON.parse(readFileSync(target, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) existing = parsed;
    } catch {
      existing = {};
    }
  }
  const next = {
    ...existing,
    presence: {
      ...(existing.presence && typeof existing.presence === 'object' && !Array.isArray(existing.presence)
        ? existing.presence
        : {}),
      rotation: checked.frames,
    },
  };
  const dir = dirname(target);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmp = `${target}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
  renameSyncRetry(tmp, target);
  return { ok: true, frames: checked.frames };
}
