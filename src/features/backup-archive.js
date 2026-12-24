import { PORTAL_SECTION, SCHEMA_VERSIONS } from '../core/constants.js';
import { getBaghdadParts } from '../core/time.js';
import { validateBackupPayload } from '../core/validators.js';

/**
 * Collect every external/Storage attachment reference across the portal so backup
 * clearly documents what stays as Drive links and what needs separate Storage file backup.
 */
export function buildAttachmentManifest(state) {
  const manifest = [];
  for (const m of (state.materials || [])) {
    if (!m.url) continue;
    manifest.push({
      entityType: 'material',
      entityId: m.id,
      subjectId: m.subjectId,
      title: m.title,
      url: m.url,
      storageType: m.sourceType || (m.url.includes('drive.google.com') ? 'drive' : 'storage'),
      requiresSeparateBinaryBackup: m.sourceType === 'storage'
    });
  }
  for (const hw of (state.mathHomeworks || [])) {
    for (const att of (hw.attachments || [])) {
      manifest.push({
        entityType: 'math_homework',
        entityId: hw.id,
        subjectId: 'MT101',
        title: att.title || hw.title,
        url: att.url,
        storageType: att.type || 'drive',
        requiresSeparateBinaryBackup: att.type === 'storage' || String(att.url || '').startsWith('data:image/')
      });
    }
  }
  for (const s of (state.seminars || [])) {
    for (const att of (s.attachments || [])) {
      manifest.push({
        entityType: 'seminar',
        entityId: s.id,
        subjectId: s.subjectId,
        title: att.title || `مجموعة #${s.groupNumber}`,
        url: att.url,
        storageType: att.source || 'drive',
        requiresSeparateBinaryBackup: att.source === 'storage'
      });
    }
  }
  return manifest;
}

/**
 * Export a versioned, verifiable JSON backup snapshot of Section B portal.
 * Strips any secrets; never exports passwords or auth tokens.
 */
export function createBackupSnapshot(state, actorName = 'محسن') {
  const now = getBaghdadParts(new Date())?.isoBaghdad || new Date().toISOString();
  const safeAdmins = (state.admins || []).map(a => ({
    id: a.id,
    displayName: a.displayName,
    email: a.email,
    role: a.role,
    active: a.active,
    permissions: a.permissions,
    createdAt: a.createdAt
  }));

  return {
    schemaVersion: SCHEMA_VERSIONS.PORTAL_BACKUP,
    section: PORTAL_SECTION,
    exportedAt: now,
    exportedBy: actorName,
    attachmentManifest: buildAttachmentManifest(state),
    data: {
      portalSettings: state.portalSettings,
      semesters: state.semesters || [],
      courses: state.courses || [],
      schedule: state.schedule || [],
      materials: state.materials || [],
      mathHomeworks: state.mathHomeworks || [],
      announcements: state.announcements || [],
      examAnnouncements: state.examAnnouncements || [],
      practiceQuizzes: state.practiceQuizzes || [],
      seminars: state.seminars || [],
      tasks: state.tasks || [],
      admins: safeAdmins,
      trash: state.trash || []
    }
  };
}

/**
 * Preview restoring a validated backup compared against the current state,
 * so newer data is NEVER overwritten without an explicit side-by-side comparison.
 */
export function previewBackupRestore(rawInput, currentState) {
  const validation = validateBackupPayload(rawInput);
  if (!validation.ok) return validation;

  const incoming = validation.backup.data;
  const diff = [
    { key: 'materials', label: 'المحاضرات والملفات', current: (currentState.materials || []).length, incoming: incoming.materials.length },
    { key: 'mathHomeworks', label: 'واجبات الرياضيات', current: (currentState.mathHomeworks || []).length, incoming: incoming.mathHomeworks.length },
    { key: 'announcements', label: 'التبليغات', current: (currentState.announcements || []).length, incoming: incoming.announcements.length },
    { key: 'examAnnouncements', label: 'إعلانات الكوزات والامتحانات', current: (currentState.examAnnouncements || []).length, incoming: incoming.examAnnouncements.length },
    { key: 'practiceQuizzes', label: 'الاختبارات التدريبية', current: (currentState.practiceQuizzes || []).length, incoming: incoming.practiceQuizzes.length },
    { key: 'seminars', label: 'مجموعات السمنرات', current: (currentState.seminars || []).length, incoming: incoming.seminars.length },
    { key: 'semesters', label: 'الفصول الدراسية', current: (currentState.semesters || []).length, incoming: incoming.semesters.length },
    { key: 'schedule', label: 'حصص الجدول', current: (currentState.schedule || []).length, incoming: incoming.schedule.length }
  ];

  const storageFilesNeeded = (validation.backup.attachmentManifest || []).filter(a => a.requiresSeparateBinaryBackup);

  return {
    ok: true,
    backup: validation.backup,
    summary: validation.summary,
    diff,
    storageFilesNeeded
  };
}

/**
 * Create a new semester cleanly without mixing previous semester's schedule or content.
 * Optionally carries over the verified Section B schedule structure to the new semester only if explicitly requested.
 */
export function transitionToNewSemester(state, { id, academicYear, name, copySchedule = false }) {
  const cleanId = String(id || '').trim();
  if (!cleanId) return { ok: false, error: 'معرّف الفصل الجديد مطلوب.' };
  if ((state.semesters || []).some(s => s.id === cleanId)) {
    return { ok: false, error: 'يوجد فصل مسجّل بنفس المعرّف مسبقاً.' };
  }
  const nowIso = getBaghdadParts(new Date())?.isoBaghdad || new Date().toISOString();
  const prevSemesterId = state.portalSettings.activeSemesterId;

  const nextSemesters = (state.semesters || []).map(s =>
    s.id === prevSemesterId ? { ...s, status: 'archived', archivedAt: nowIso } : s
  );
  nextSemesters.unshift({
    id: cleanId,
    academicYear: String(academicYear || '').trim(),
    name: String(name || '').trim(),
    status: 'active',
    createdAt: nowIso,
    archivedAt: null
  });

  const nextSchedule = [...(state.schedule || [])];
  if (copySchedule) {
    const prevSlots = (state.schedule || []).filter(s => s.semesterId === prevSemesterId);
    prevSlots.forEach((slot, idx) => {
      nextSchedule.push({
        ...slot,
        id: `${slot.id}-${cleanId}-${idx + 1}`,
        semesterId: cleanId
      });
    });
  }

  return {
    ok: true,
    nextState: {
      ...state,
      semesters: nextSemesters,
      schedule: nextSchedule,
      portalSettings: {
        ...state.portalSettings,
        activeSemesterId: cleanId,
        academicYear: String(academicYear || state.portalSettings.academicYear).trim(),
        semesterName: String(name || state.portalSettings.semesterName).trim()
      }
    }
  };
}

/**
 * Check if an attachment URL is still referenced by another published record before deleting a file.
 */
export function findAttachmentReferences(state, url, excludeEntityId = null) {
  const target = String(url || '').trim();
  if (!target) return [];
  const refs = [];

  for (const m of (state.materials || [])) {
    if (!m.deletedAt && m.status === 'published' && m.id !== excludeEntityId && m.url === target) {
      refs.push({ entityType: 'material', id: m.id, title: m.title });
    }
  }
  for (const hw of (state.mathHomeworks || [])) {
    if (!hw.deletedAt && hw.status === 'published' && hw.id !== excludeEntityId) {
      if ((hw.attachments || []).some(a => a.url === target)) {
        refs.push({ entityType: 'math_homework', id: hw.id, title: hw.title });
      }
    }
  }
  for (const s of (state.seminars || [])) {
    if (!s.deletedAt && s.publishStatus === 'published' && s.id !== excludeEntityId) {
      if ((s.attachments || []).some(a => a.url === target)) {
        refs.push({ entityType: 'seminar', id: s.id, title: `مجموعة #${s.groupNumber} (${s.subjectId})` });
      }
    }
  }
  return refs;
}
