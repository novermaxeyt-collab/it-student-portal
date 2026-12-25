import { BAGHDAD_TZ } from '../core/constants.js';
import { isSoftDeleted } from '../core/rbac.js';
import { getBaghdadParts, parseTimeHHMM } from '../core/time.js';

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatArabicDateOnly(baghdadNoonDate) {
  try {
    return new Intl.DateTimeFormat('ar-IQ', {
      timeZone: BAGHDAD_TZ,
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      numberingSystem: 'latn'
    }).format(baghdadNoonDate);
  } catch {
    return new Intl.DateTimeFormat('ar-IQ', {
      timeZone: BAGHDAD_TZ,
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    }).format(baghdadNoonDate);
  }
}

/**
 * Purely data-driven Baghdad schedule summary for the Home page.
 * - NEVER hardcodes Thursday, Tuesday, or 18:30.
 * - Uses Asia/Baghdad civil dates independent of visitor OS timezone.
 * - Before the last class ends today (`nowMinutes < lastEndMin`), keeps showing today.
 * - At/after the end of the last class today (`nowMinutes >= lastEndMin`), immediately
 *   advances to the nearest upcoming day that has active classes (skipping empty days
 *   and honoring optional `excludedDates` on slots if present).
 * - Strictly bounded loop (offset 0..7) prevents infinite loops on empty/excluded schedules.
 */
export function resolveHomeScheduleSummary(scheduleSlots, { semesterId = null, nowInput = new Date() } = {}) {
  const nowDate = nowInput instanceof Date ? nowInput : new Date(nowInput);
  const nowParts = getBaghdadParts(nowDate);
  if (!nowParts) {
    return {
      kind: 'invalid_time',
      isToday: false,
      offsetDays: null,
      dayIndex: null,
      dayNameAr: '',
      dateKey: null,
      dateLabelAr: '',
      heading: 'ملخص الجدول الدراسي',
      lastClassEndMin: null,
      slots: [],
      nextTransitionMs: null,
      message: 'تعذر قراءة الوقت الحالي لحساب الجدول.'
    };
  }

  const validSlots = [];
  for (const slot of (Array.isArray(scheduleSlots) ? scheduleSlots : [])) {
    if (!slot || typeof slot !== 'object') continue;
    if (isSoftDeleted(slot)) continue;
    if (slot.status === 'cancelled' || slot.cancelled === true) continue;
    if (semesterId && slot.semesterId && slot.semesterId !== semesterId) continue;

    const day = Number(slot.day);
    if (!Number.isInteger(day) || day < 0 || day > 6) continue;
    const startMin = parseTimeHHMM(slot.start);
    const endMin = parseTimeHHMM(slot.end);
    if (startMin === null || endMin === null || endMin <= startMin) continue;

    validSlots.push({
      slot,
      day,
      startMin,
      endMin
    });
  }

  if (validSlots.length === 0) {
    return {
      kind: 'empty',
      isToday: false,
      offsetDays: null,
      dayIndex: null,
      dayNameAr: '',
      dateKey: null,
      dateLabelAr: '',
      heading: 'ملخص الجدول الدراسي',
      lastClassEndMin: null,
      slots: [],
      nextTransitionMs: null,
      message: 'لا توجد حصص مجدولة في الجدول الدراسي الحالي.'
    };
  }

  const nowMinutes = nowParts.hour * 60 + nowParts.minute;
  const nextMidnightRef = getBaghdadParts(new Date(Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day + 1, 12, 0, 0)));
  const nextMidnightMs = nextMidnightRef ? Date.parse(`${nextMidnightRef.dateKey}T00:00:00+03:00`) : null;

  for (let offset = 0; offset <= 7; offset++) {
    const noonUtc = new Date(Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day + offset, 12, 0, 0));
    const dayParts = getBaghdadParts(noonUtc);
    if (!dayParts) continue;

    const dayEntries = validSlots
      .filter(entry => {
        if (entry.day !== dayParts.dayIndex) return false;
        const excluded = entry.slot.excludedDates;
        if (Array.isArray(excluded) && excluded.includes(dayParts.dateKey)) return false;
        return true;
      })
      .sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);

    if (dayEntries.length === 0) continue;

    const lastEndMin = Math.max(...dayEntries.map(e => e.endMin));
    const cleanSlots = dayEntries.map(e => e.slot);
    const dateLabelAr = formatArabicDateOnly(noonUtc);

    if (offset === 0) {
      if (nowMinutes < lastEndMin) {
        const endHour = Math.floor(lastEndMin / 60);
        const endMin = lastEndMin % 60;
        const transitionIso = `${dayParts.dateKey}T${pad2(endHour)}:${pad2(endMin)}:00+03:00`;
        const transitionTs = Date.parse(transitionIso);
        const nextTransitionMs = Number.isFinite(transitionTs)
          ? Math.max(1000, transitionTs - nowDate.getTime())
          : 60000;

        return {
          kind: 'today',
          isToday: true,
          offsetDays: 0,
          dayIndex: dayParts.dayIndex,
          dayNameAr: dayParts.dayNameAr,
          dateKey: dayParts.dateKey,
          dateLabelAr,
          heading: `محاضرات اليوم — ${dayParts.dayNameAr}`,
          lastClassEndMin: lastEndMin,
          slots: cleanSlots,
          nextTransitionMs
        };
      }
      // Last class today has already ended -> move immediately to next study day
      continue;
    }

    const nextTransitionMs = Number.isFinite(nextMidnightMs)
      ? Math.max(1000, nextMidnightMs - nowDate.getTime())
      : 60000;

    return {
      kind: 'upcoming',
      isToday: false,
      offsetDays: offset,
      dayIndex: dayParts.dayIndex,
      dayNameAr: dayParts.dayNameAr,
      dateKey: dayParts.dateKey,
      dateLabelAr,
      heading: `المحاضرات القادمة — ${dayParts.dayNameAr}`,
      lastClassEndMin: lastEndMin,
      slots: cleanSlots,
      nextTransitionMs
    };
  }

  return {
    kind: 'empty',
    isToday: false,
    offsetDays: null,
    dayIndex: null,
    dayNameAr: '',
    dateKey: null,
    dateLabelAr: '',
    heading: 'ملخص الجدول الدراسي',
    lastClassEndMin: null,
    slots: [],
    nextTransitionMs: null,
    message: 'لا توجد حصص قادمة مجدولة خلال الأسبوع القادم.'
  };
}
