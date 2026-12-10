// /api/* route table. Each handler reads fresh aggregate/state per request
// (cheap — these files are tiny). Returns a Map indexed by `METHOD PATH`
// — the createServer dispatch in index.js does a lookup + falls back to
// a handful of path-prefix checks (project/, day/) and the SSE / page
// endpoints.

import { readAggregate } from '../scanner.js';
import { generateInsights } from '../insights.js';
import { badgeSvg } from '../badge.js';
import { renderCard } from '../card.js';
import {
  snapshot,
  windowedAggregate,
  aggregateToCsv,
  wrappedData,
  getFramesPayload,
  previewFrames,
  saveFramesConfig,
  loadConfig,
} from './api.js';

export const JSON_HEADERS = {
  'content-type': 'application/json',
  'cache-control': 'no-store',
};

export const ROUTES = new Map();

ROUTES.set('GET /api/state', (req, res) => {
  res.writeHead(200, JSON_HEADERS);
  res.end(JSON.stringify(snapshot()));
});

ROUTES.set('GET /api/wrapped', (req, res) => {
  res.writeHead(200, JSON_HEADERS);
  res.end(JSON.stringify(wrappedData()));
});

ROUTES.set('GET /api/aggregate', (req, res, { query }) => {
  const range = query.range || '90d';
  const agg = readAggregate();
  res.writeHead(200, JSON_HEADERS);
  res.end(JSON.stringify(windowedAggregate(agg, range)));
});

ROUTES.set('GET /api/insights', (req, res, { query }) => {
  const agg = readAggregate();
  const lines = generateInsights(agg, { limit: parseInt(query.limit, 10) || 5 });
  res.writeHead(200, JSON_HEADERS);
  res.end(JSON.stringify({ insights: lines }));
});

ROUTES.set('GET /api/badge.svg', (req, res, { query }) => {
  const agg = readAggregate();
  const locale = query.locale ?? loadConfig().locale;
  const svg = badgeSvg({
    aggregate: agg,
    metric: query.metric || 'hours',
    range: query.range || '7d',
    label: query.label,
    locale,
  });
  res.writeHead(200, {
    'content-type': 'image/svg+xml; charset=utf-8',
    'cache-control': 'max-age=60, public',
  });
  res.end(svg);
});

// Data export. content-disposition: attachment makes the browser download
// rather than render. The JSON is the raw aggregate; the CSV is byDay
// flattened to daily rows (see aggregateToCsv).
ROUTES.set('GET /api/export.json', (req, res) => {
  const agg = readAggregate() || {};
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'content-disposition': 'attachment; filename="claude-rpc-aggregate.json"',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(agg, null, 2));
});

ROUTES.set('GET /api/export.csv', (req, res) => {
  const agg = readAggregate() || {};
  res.writeHead(200, {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': 'attachment; filename="claude-rpc-daily.csv"',
    'cache-control': 'no-store',
  });
  res.end(aggregateToCsv(agg));
});

// Poster-style card. `?range=year|month|week|all` (default year).
ROUTES.set('GET /api/card.svg', (req, res, { query }) => {
  const agg = readAggregate();
  const locale = query.locale ?? loadConfig().locale;
  const svg = renderCard(agg, { range: query.range || 'year', locale });
  res.writeHead(200, {
    'content-type': 'image/svg+xml; charset=utf-8',
    'cache-control': 'max-age=60, public',
  });
  res.end(svg);
});

const MAX_BODY_BYTES = 64 * 1024;

// Defense-in-depth against cross-site CSRF on mutating/POST localhost routes:
//   1. If an Origin header is present, its hostname must be loopback.
//   2. Content-Type must be application/json (non-CORS-safelisted, forcing
//      preflight on cross-origin browser requests instead of allowing text/plain).
function assertLocalJsonPost(req) {
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let host;
    try {
      host = new URL(String(origin)).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    } catch {
      throw Object.assign(new Error('forbidden origin'), { status: 403 });
    }
    if (host !== 'localhost' && host !== '127.0.0.1' && host !== '::1') {
      throw Object.assign(new Error('forbidden origin'), { status: 403 });
    }
  }
  const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (ct !== 'application/json') {
    throw Object.assign(new Error('content-type must be application/json'), { status: 415 });
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('payload too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error('invalid JSON body'), { status: 400 }));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

// Frame Editor API: read editable frames + live/sample vars + variable catalog.
ROUTES.set('GET /api/frames', (req, res) => {
  res.writeHead(200, JSON_HEADERS);
  res.end(JSON.stringify(getFramesPayload()));
});

// Pure server-side preview using the exact same fillTemplate + framePasses engine.
ROUTES.set('POST /api/frames/preview', async (req, res) => {
  try {
    assertLocalJsonPost(req);
    const body = await readJsonBody(req);
    const result = previewFrames(body.frames, { mode: body.mode });
    res.writeHead(result.ok ? 200 : 400, JSON_HEADERS);
    res.end(JSON.stringify(result));
  } catch (e) {
    res.writeHead(e.status || 400, JSON_HEADERS);
    res.end(JSON.stringify({ ok: false, error: e.message || 'bad request' }));
  }
});

// Persist validated rotation frames atomically into config.json.
ROUTES.set('POST /api/frames', async (req, res) => {
  try {
    assertLocalJsonPost(req);
    const body = await readJsonBody(req);
    const result = saveFramesConfig(body.frames);
    res.writeHead(result.ok ? 200 : 400, JSON_HEADERS);
    res.end(JSON.stringify(result));
  } catch (e) {
    res.writeHead(e.status || 400, JSON_HEADERS);
    res.end(JSON.stringify({ ok: false, error: e.message || 'bad request' }));
  }
});
