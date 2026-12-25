import { BAGHDAD_TZ, DAYS_AR } from './constants.js';

/**
 * Return structured current Baghdad date/time parts cleanly across midnight boundaries.
 */
export function getBaghdadParts(nowInput = new Date()) {
  const date = nowInput instanceof Date ? nowInput : new Date(nowInput);
  if (!Number.isFinite(date.getTime())) return null;

  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: BAGHDAD_TZ,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
  const map = {};
  for (const part of fmt.formatToParts(date)) {
    map[part.type] = part.value;
  }
  const dayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const hourStr = map.hour === '24' ? '00' : map.hour;
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(hourStr),
    minute: Number(map.minute),
    second: Number(map.second),
    dayIndex: dayMap[map.weekday] ?? 0,
    dayNameAr: DAYS_AR[dayMap[map.weekday] ?? 0],
    dateKey: `${map.year}-${map.month}-${map.day}`,
    timeStr: `${hourStr}:${map.minute}`,
    isoBaghdad: `${map.year}-${map.month}-${map.day}T${hourStr}:${map.minute}:${map.second}+03:00`
  };
}

/**
 * Strictly parse a 24-hour HH:MM string into total minutes since midnight (0..1439).
 * Returns null for invalid or malformed values.
 */
export function parseTimeHHMM(timeStr) {
  if (typeof timeStr !== 'string') return null;
  const m = timeStr.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return null;
  }
  return h * 60 + min;
}

/**
 * Parse a date string strictly. Returns timestamp (ms) or null if missing/invalid.
 * Never invents a default date when missing!
 */
export function parseValidTimestamp(isoString) {
  if (!isoString || typeof isoString !== 'string') return null;
  const trimmed = isoString.trim();
  if (!trimmed) return null;
  const ts = Date.parse(trimmed);
  return Number.isFinite(ts) ? ts : null;
}

/**
 * Convert a datetime-local value (YYYY-MM-DDTHH:mm) assumed in Baghdad time to ISO with +03:00.
 */
export function baghdadLocalInputToISO(localStr) {
  const s = String(localStr ?? '').trim();
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(s)) return null;
  const withSec = s.length === 16 ? `${s}:00` : s;
  const iso = `${withSec}+03:00`;
  return parseValidTimestamp(iso) !== null ? iso : null;
}

/**
 * Convert an ISO timestamp to YYYY-MM-DDTHH:mm formatted in Asia/Baghdad for <input type="datetime-local">.
 */
export function isoToBaghdadLocalInput(isoString) {
  const ts = parseValidTimestamp(isoString);
  if (ts === null) return '';
  const p = getBaghdadParts(new Date(ts));
  return `${p.dateKey}T${p.timeStr}`;
}

/**
 * Format an ISO timestamp in readable Arabic (Baghdad timezone).
 */
export function formatBaghdadDateTime(isoString, { includeTime = true, includeWeekday = true } = {}) {
  const ts = parseValidTimestamp(isoString);
  if (ts === null) return 'غير محدد';
  const opts = {
    timeZone: BAGHDAD_TZ,
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  };
  if (includeWeekday) opts.weekday = 'long';
  if (includeTime) {
    opts.hour = '2-digit';
    opts.minute = '2-digit';
  }
  return new Intl.DateTimeFormat('ar-IQ', opts).format(new Date(ts));
}

/**
 * Classify a date relative to Baghdad "now" without misclassifying past events as upcoming.
 */
export function classifyDateRelative(isoString, nowInput = new Date()) {
  const ts = parseValidTimestamp(isoString);
  if (ts === null) return { valid: false, state: 'missing', isToday: false, isPast: false, isUpcoming: false };
  const nowDate = nowInput instanceof Date ? nowInput : new Date(nowInput);
  const nowTs = nowDate.getTime();
  const targetParts = getBaghdadParts(new Date(ts));
  const nowParts = getBaghdadParts(nowDate);
  const isToday = targetParts.dateKey === nowParts.dateKey;
  const isPast = ts <= nowTs;
  return {
    valid: true,
    state: isPast ? 'past' : (isToday ? 'today' : 'upcoming'),
    isToday,
    isPast,
    isUpcoming: !isPast,
    msRemaining: Math.max(0, ts - nowTs)
  };
}

/**
 * Compute countdown breakdown (days, hours, minutes) relative to now.
 */
export function computeCountdown(isoString, nowInput = new Date()) {
  const ts = parseValidTimestamp(isoString);
  if (ts === null) return { valid: false, past: false, days: 0, hours: 0, mins: 0 };
  const nowTs = (nowInput instanceof Date ? nowInput : new Date(nowInput)).getTime();
  const diff = ts - nowTs;
  if (diff <= 0) return { valid: true, past: true, days: 0, hours: 0, mins: 0 };
  const days = Math.floor(diff / 86400000);
  const hours = Math.floor((diff % 86400000) / 3600000);
  const mins = Math.floor((diff % 3600000) / 60000);
  return { valid: true, past: false, days, hours, mins };
}
