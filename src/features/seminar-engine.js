import { isSoftDeleted } from '../core/rbac.js';
import { cleanDisplayName, normalizeArabicForComparison, stripPrivateContactFields } from '../core/sanitize.js';
import { classifyDateRelative, parseValidTimestamp } from '../core/time.js';

/**
 * Return public-safe seminar groups for a course (or all courses) sorted by turnOrder.
 * Guarantees NO private contact info leaks and attachments stay strictly scoped to each group.
 */
export function listPublicSeminars(seminars, { subjectId = '', semesterId = '', searchStudent = '' } = {}) {
  const queryNorm = normalizeArabicForComparison(searchStudent);

  return (seminars || [])
    .filter(g => {
      if (isSoftDeleted(g)) return false;
      if (g.publishStatus && g.publishStatus !== 'published') return false;
      if (semesterId && g.semesterId !== semesterId) return false;
      if (subjectId && g.subjectId !== subjectId) return false;
      if (queryNorm) {
        const matchMember = (g.members || []).some(m => normalizeArabicForComparison(m).includes(queryNorm));
        const matchTopic = normalizeArabicForComparison(g.topic || '').includes(queryNorm);
        const matchNum = String(g.groupNumber || '') === cleanDisplayName(searchStudent);
        if (!matchMember && !matchTopic && !matchNum) return false;
      }
      return true;
    })
    .map(g => stripPrivateContactFields({
      ...g,
      attachments: Array.isArray(g.attachments) ? g.attachments.map(a => ({ ...a })) : []
    }))
    .sort((a, b) => (Number(a.turnOrder) || Number(a.groupNumber) || 0) - (Number(b.turnOrder) || Number(b.groupNumber) || 0));
}

/**
 * Identify the next upcoming scheduled seminar group for highlighting in a course view.
 * Note: Passing date alone NEVER automatically changes a group's status to 'presented' ("تم الإلقاء").
 */
export function findNextUpcomingSeminar(groups, nowInput = new Date()) {
  const candidates = (groups || [])
    .filter(g => !isSoftDeleted(g) && ['scheduled', 'postponed'].includes(g.status) && g.scheduledDateISO)
    .filter(g => classifyDateRelative(g.scheduledDateISO, nowInput).isUpcoming)
    .sort((a, b) => (parseValidTimestamp(a.scheduledDateISO) ?? Infinity) - (parseValidTimestamp(b.scheduledDateISO) ?? Infinity));

  return candidates[0] || null;
}

/**
 * Postpone a single seminar group WITHOUT silently re-ordering turnOrder of any group!
 * Records previousDateISO, optional newDateISO, and reason.
 */
export function buildPostponedSeminarPatch(group, { newDateISO = null, reason = '' } = {}) {
  const prev = group.scheduledDateISO || group.previousDateISO || null;
  const validNew = newDateISO && parseValidTimestamp(newDateISO) !== null ? newDateISO : null;
  return {
    ...group,
    status: 'postponed',
    previousDateISO: prev,
    scheduledDateISO: validNew,
    postponementReason: cleanDisplayName(reason),
    // Explicitly preserve original turnOrder!
    turnOrder: group.turnOrder
  };
}
