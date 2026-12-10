// Localized number and date formatting with safe fallback when `locale` is
// null, empty, or an invalid BCP-47 tag.

import { test } from 'node:test';
import assert from 'node:assert/strict';

const { resolveLocale, formatNumber, formatDate, fmtNum, fmtHours, localDateStamp } =
  await import('../src/fmt.js');
const { buildVars } = await import('../src/format.js');
const { badgeSvg } = await import('../src/badge.js');
const { renderCard, cardSvg } = await import('../src/card.js');
const { dayKey } = await import('../src/scanner.js');

test('resolveLocale accepts valid BCP-47 tags and rejects invalid/empty inputs', () => {
  assert.equal(resolveLocale(null), null);
  assert.equal(resolveLocale(undefined), null);
  assert.equal(resolveLocale(''), null);
  assert.equal(resolveLocale('   '), null);
  assert.equal(resolveLocale(42), null);
  assert.equal(resolveLocale('not_a_locale!!!'), null);
  assert.equal(resolveLocale('123'), null);
  assert.equal(resolveLocale('en-US'), 'en-US');
  assert.equal(resolveLocale(' de-de '), 'de-DE');
});

test('formatNumber falls back cleanly when locale is null/empty/invalid and formats via Intl otherwise', () => {
  assert.equal(formatNumber(12345, null), '12345');
  assert.equal(formatNumber(12345, ''), '12345');
  assert.equal(formatNumber(12345, 'invalid!!!'), '12345');
  assert.equal(formatNumber(NaN, 'en-US'), '0');

  assert.equal(formatNumber(12345, 'en-US'), new Intl.NumberFormat('en-US').format(12345));
  assert.equal(formatNumber(12345, 'de-DE'), new Intl.NumberFormat('de-DE').format(12345));
  assert.equal(formatNumber(1500, null, { notation: 'compact' }), '1.5k');
});

test('formatDate falls back to YYYY-MM-DD when locale is unset/invalid and formats via Intl otherwise', () => {
  const sample = new Date(2026, 4, 22, 14, 30, 0);
  assert.equal(formatDate(sample, null), '2026-05-22');
  assert.equal(formatDate(sample, ''), '2026-05-22');
  assert.equal(formatDate(sample, 'not_valid!!!'), '2026-05-22');
  assert.equal(formatDate('not-a-date', 'en-US'), '');

  const expectedDe = new Intl.DateTimeFormat('de-DE', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(sample);
  assert.equal(formatDate(sample, 'de-DE'), expectedDe);

  const expectedWeekdayFr = new Intl.DateTimeFormat('fr-FR', { weekday: 'long' }).format(sample);
  assert.equal(formatDate(sample, 'fr-FR', { weekday: 'long' }), expectedWeekdayFr);
});

test('fmtNum / fmtHours / localDateStamp preserve exact legacy output when locale is unset', () => {
  assert.equal(fmtNum(1500), '1.5k');
  assert.equal(fmtNum(1500, null), '1.5k');
  assert.equal(fmtNum(1500, 'bad_locale!'), '1.5k');
  assert.equal(fmtHours(2.5 * 3_600_000, null), '2.5h');
  assert.equal(localDateStamp(new Date(2026, 4, 22), null), '2026-05-22');

  // Localized variants
  assert.equal(fmtHours(2.5 * 3_600_000, 'de-DE'), '2,5h');
  assert.equal(
    fmtNum(1_500_000, 'de-DE'),
    new Intl.NumberFormat('de-DE', { notation: 'compact', maximumFractionDigits: 2 }).format(
      1_500_000,
    ),
  );
});

test('buildVars preserves exact defaults when locale is null and localizes when locale is set', () => {
  const today = dayKey(Date.now());
  const state = {
    status: 'working',
    cwd: '/tmp/proj',
    model: 'claude-opus-4-7',
    tokens: { input: 1000, output: 500, cacheRead: 0, cacheWrite: 0 },
    messages: 3,
    tools: 2,
    filesEdited: [],
    filesRead: [],
    filesOpened: [],
  };
  const agg = {
    activeMs: 2.5 * 3_600_000,
    inputTokens: 1_000_000,
    outputTokens: 500_000,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    bestDay: {
      day: '2026-05-22',
      activeMs: 2.5 * 3_600_000,
      userMessages: 10,
      inputTokens: 1500,
      outputTokens: 0,
    },
    byDay: {
      [today]: { activeMs: 2.5 * 3_600_000, userMessages: 5, cost: 12.5 },
    },
  };

  const defVars = buildVars(state, { locale: null }, agg);
  const badVars = buildVars(state, { locale: 'bad_tag!' }, agg);
  assert.equal(defVars.allHours, '2.5h');
  assert.equal(defVars.tokensLabel, '1.5k tokens');
  assert.equal(defVars.bestDayDate, '2026-05-22');
  assert.equal(defVars.todayCostFmt, '$12.50');
  assert.equal(badVars.allHours, defVars.allHours);
  assert.equal(badVars.bestDayDate, defVars.bestDayDate);

  const deVars = buildVars(state, { locale: 'de-DE' }, agg);
  assert.equal(deVars.allHours, '2,5h');
  assert.equal(
    deVars.bestDayDate,
    new Intl.DateTimeFormat('de-DE', { year: 'numeric', month: 'short', day: 'numeric' }).format(
      new Date(2026, 4, 22),
    ),
  );
  assert.equal(
    deVars.todayCostFmt,
    new Intl.NumberFormat('de-DE', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(12.5),
  );
});

test('badgeSvg honors optional locale without changing default SVG output', () => {
  const agg = {
    streak: 1234,
    byDay: {
      [dayKey(Date.now())]: { activeMs: 2.5 * 3_600_000, linesAdded: 1500, cost: 12.5 },
    },
  };

  const defStreak = badgeSvg({ aggregate: agg, metric: 'streak' });
  const nullStreak = badgeSvg({ aggregate: agg, metric: 'streak', locale: null });
  const badStreak = badgeSvg({ aggregate: agg, metric: 'streak', locale: 'invalid!' });
  assert.equal(defStreak, nullStreak);
  assert.equal(defStreak, badStreak);
  assert.ok(defStreak.includes('1234 days'));

  const deStreak = badgeSvg({ aggregate: agg, metric: 'streak', locale: 'de-DE' });
  assert.ok(deStreak.includes('1.234 days'));

  const deHours = badgeSvg({ aggregate: agg, metric: 'hours', range: 'today', locale: 'de-DE' });
  assert.ok(deHours.includes('2,5h'));
});

test('renderCard and cardSvg honor optional locale while keeping default output unchanged', () => {
  const now = new Date(2026, 4, 22, 12, 0, 0);
  const agg = {
    activeMs: 2.5 * 3_600_000,
    sessions: 1234,
    streak: 1000,
    longestStreak: 1500,
    byDay: {
      [dayKey(Date.now())]: {
        activeMs: 2.5 * 3_600_000,
        userMessages: 1234,
        linesAdded: 1500,
        cost: 12.5,
        sessions: 1234,
      },
    },
    byWeekday: { 1: { activeMs: 2.5 * 3_600_000 } },
  };

  const defCard = renderCard(agg, { range: 'year', generatedAt: now });
  const nullCard = cardSvg({ aggregate: agg, range: 'year', generatedAt: now, locale: null });
  const badCard = renderCard(agg, { range: 'year', generatedAt: now, locale: 'invalid!!!' });
  assert.equal(defCard, nullCard);
  assert.equal(defCard, badCard);
  assert.ok(defCard.includes('ending 2026-05-22'));
  assert.ok(defCard.includes('2.5h'));

  const deCard = cardSvg({ aggregate: agg, range: 'year', generatedAt: now, locale: 'de-DE' });
  const expectedDate = new Intl.DateTimeFormat('de-DE', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(now);
  assert.ok(deCard.includes(`ending ${expectedDate}`), 'card subtitle date localized');
  assert.ok(deCard.includes('2,5h'), 'card hours localized');
  assert.ok(deCard.includes('streak 1.000 (best 1.500)'), 'card streak numbers localized');
});
