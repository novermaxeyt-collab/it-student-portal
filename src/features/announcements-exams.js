import { EXAM_STATUSES, EXAM_TYPES } from '../core/constants.js';
import { isSoftDeleted } from '../core/rbac.js';
import { classifyDateRelative, parseValidTimestamp } from '../core/time.js';

/**
 * Determine the effective display bucket for an exam/quiz announcement.
 * - Cancelled => 'cancelled' (never shown as upcoming)
 * - Completed => 'past' (never shown as upcoming)
 * - Postponed without a new valid future date => 'postponed_tbd' ("الموعد الجديد لم يُحدد بعد")
 * - Postponed with a valid future date => 'upcoming' (with postponed badge & previous date)
 * - Upcoming with a past timestamp => 'past_overdue' (never displayed as upcoming!)
 * - Missing/invalid date => 'unscheduled' (never invents a fake default date!)
 */
export function resolveExamDisplayState(exam, nowInput = new Date()) {
  if (!exam) return { bucket: 'invalid', isUpcoming: false, label: 'غير صالح' };

  if (exam.status === 'cancelled') {
    return {
      bucket: 'cancelled',
      isUpcoming: false,
      label: EXAM_STATUSES.cancelled,
      dateNote: 'تم إلغاء هذا الموعد'
    };
  }

  if (exam.status === 'completed') {
    return {
      bucket: 'past',
      isUpcoming: false,
      label: EXAM_STATUSES.completed,
      dateNote: 'تم إنجاز الموعد'
    };
  }

  const rel = classifyDateRelative(exam.dateISO, nowInput);

  if (exam.status === 'postponed') {
    if (!rel.valid) {
      return {
        bucket: 'postponed_tbd',
        isUpcoming: false,
        label: EXAM_STATUSES.postponed,
        dateNote: 'الموعد الجديد لم يُحدد بعد'
      };
    }
    if (rel.isPast) {
      return {
        bucket: 'past',
        isUpcoming: false,
        label: 'انتهى الموعد المؤجل',
        dateNote: 'مرّ الموعد المسجّل'
      };
    }
    return {
      bucket: 'upcoming',
      isUpcoming: true,
      label: 'مؤجل — موعد جديد محدد',
      isToday: rel.isToday,
      msRemaining: rel.msRemaining
    };
  }

  // Default status: 'upcoming'
  if (!rel.valid) {
    return {
      bucket: 'unscheduled',
      isUpcoming: false,
      label: 'بانتظار تحديد الموعد',
      dateNote: 'الموعد غير محدد بعد'
    };
  }

  if (rel.isPast) {
    return {
      bucket: 'past',
      isUpcoming: false,
      label: 'منتهي',
      dateNote: 'انتهى وقت الموعد'
    };
  }

  return {
    bucket: 'upcoming',
    isUpcoming: true,
    label: rel.isToday ? 'اليوم' : EXAM_STATUSES.upcoming,
    isToday: rel.isToday,
    msRemaining: rel.msRemaining
  };
}

/**
 * Partition exam announcements into clean lists: upcoming, postponedTBD, pastOrEnded.
 */
export function partitionExamAnnouncements(exams, nowInput = new Date()) {
  const upcoming = [];
  const postponedTbd = [];
  const pastOrEnded = [];

  for (const exam of exams) {
    if (isSoftDeleted(exam)) continue;
    const state = resolveExamDisplayState(exam, nowInput);
    const enriched = { ...exam, _display: state };
    if (state.bucket === 'upcoming') {
      upcoming.push(enriched);
    } else if (state.bucket === 'postponed_tbd' || state.bucket === 'unscheduled') {
      postponedTbd.push(enriched);
    } else {
      pastOrEnded.push(enriched);
    }
  }

  upcoming.sort((a, b) => (parseValidTimestamp(a.dateISO) ?? Infinity) - (parseValidTimestamp(b.dateISO) ?? Infinity));
  pastOrEnded.sort((a, b) => (parseValidTimestamp(b.dateISO) ?? 0) - (parseValidTimestamp(a.dateISO) ?? 0));

  return { upcoming, postponedTbd, pastOrEnded };
}

/**
 * Postpone an exam announcement while preserving its previous date cleanly.
 */
export function buildPostponedExamPatch(existingExam, { newDateISO = null, reason = '' } = {}) {
  const prev = existingExam.dateISO || existingExam.previousDateISO || null;
  const normalizedNew = newDateISO && parseValidTimestamp(newDateISO) !== null ? newDateISO : null;
  return {
    ...existingExam,
    status: 'postponed',
    previousDateISO: prev,
    dateISO: normalizedNew,
    postponementReason: String(reason ?? '').trim()
  };
}

export function getExamTypeLabel(type) {
  return EXAM_TYPES[type] || 'موعد دراسي';
}
