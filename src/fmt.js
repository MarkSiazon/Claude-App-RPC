// Canonical number/duration formatters shared across the card, badge, profile,
// insights and the live presence engine (format.js re-exports these). Single
// source of truth so tier-boundary rounding behaves identically everywhere —
// the copies had drifted (sub-1000 rounding, a missing Billion tier).
//
// NOTE: worker/src/badge.js keeps a byte-for-byte copy of fmtNum — the worker
// deploys dependency-free and can't import across the package boundary. Keep
// the two in sync; test/format.test.js pins fmtNum's tier behavior.

// Validate a BCP-47 locale tag, returning its canonical tag or `null` when
// unset / empty / invalid so callers fall back cleanly to default formatting.
export function resolveLocale(locale) {
  if (typeof locale !== 'string') return null;
  const trimmed = locale.trim();
  if (!trimmed) return null;
  try {
    const [canon] = Intl.getCanonicalLocales(trimmed);
    if (!canon) return null;
    new Intl.NumberFormat(canon);
    return canon;
  } catch {
    return null;
  }
}

// Locale-aware number formatter backed by Intl.NumberFormat. Falls back to
// plain string (or compact fmtNum when options.notation === 'compact') if
// `locale` is null, empty, or invalid.
export function formatNumber(value, locale = null, options = undefined) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  const loc = resolveLocale(locale);
  if (!loc) {
    if (options?.notation === 'compact') return fmtNum(num);
    return String(num);
  }
  try {
    return new Intl.NumberFormat(loc, options).format(num);
  } catch {
    if (options?.notation === 'compact') return fmtNum(num);
    return String(num);
  }
}

// Locale-aware date formatter backed by Intl.DateTimeFormat. Falls back to
// ISO-style localDateStamp ("YYYY-MM-DD") when `locale` is null/empty/invalid.
export function formatDate(date, locale = null, options = undefined) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  const loc = resolveLocale(locale);
  if (!loc) return localDateStamp(d);
  const fmtOpts =
    options && typeof options === 'object' && Object.keys(options).length > 0
      ? options
      : { year: 'numeric', month: 'short', day: 'numeric' };
  try {
    return new Intl.DateTimeFormat(loc, fmtOpts).format(d);
  } catch {
    return localDateStamp(d);
  }
}

// Compact integer: 999 → "999", 1_500 → "1.5k", 1_500_000 → "1.50M", up to "B".
// The unit is chosen from the ROUNDED value, so 999_999 → "1.00M" (not the old
// "1000.0k") and 999_999_999 → "1.00B". When a valid BCP-47 `locale` is given,
// delegates to Intl.NumberFormat with compact notation for ≥1000.
export function fmtNum(n, locale = null) {
  const loc = resolveLocale(locale);
  if (loc) {
    if (!n) return formatNumber(0, loc);
    const v = Math.abs(n);
    if (v < 1000) return formatNumber(Math.round(n), loc);
    return formatNumber(n, loc, { notation: 'compact', maximumFractionDigits: v >= 1e6 ? 2 : 1 });
  }
  if (!n) return '0';
  const neg = n < 0 ? '-' : '';
  const v = Math.abs(n);
  if (v < 1000) return neg + Math.round(v);
  for (const [suf, div, prec] of [['k', 1e3, 1], ['M', 1e6, 2], ['B', 1e9, 2]]) {
    const s = (v / div).toFixed(prec);
    if (Number(s) < 1000) return neg + s + suf;
  }
  return neg + (v / 1e9).toFixed(2) + 'B'; // ≥ ~1e12 stays in the B tier
}

// Duration from ms: <60m → "42m", <10h → "2.5h", else "12h". Rounds to whole
// minutes first so 59.7m → "1.0h" (not the old "60m").
export function fmtHours(ms, locale = null) {
  const loc = resolveLocale(locale);
  if (!ms || ms < 0) return loc ? `${formatNumber(0, loc)}h` : '0h';
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return loc ? `${formatNumber(mins, loc)}m` : `${mins}m`;
  const hours = mins / 60;
  if (loc) {
    return hours < 10
      ? `${formatNumber(Number(hours.toFixed(1)), loc, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}h`
      : `${formatNumber(Math.round(hours), loc)}h`;
  }
  return hours < 10 ? `${hours.toFixed(1)}h` : `${Math.round(hours)}h`;
}

// Local calendar date "YYYY-MM-DD" — the same day the scanner's byDay buckets
// key on. Card/calendar/profile stamps used toISOString(), which is UTC and
// labels the data with the wrong day for any non-UTC user near midnight.
export function localDateStamp(d = new Date(), locale = null) {
  const loc = resolveLocale(locale);
  if (loc) return formatDate(d, loc);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
