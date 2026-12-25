import { PORTAL_SECTION, SCHEMA_VERSIONS } from '../core/constants.js';
import { isSoftDeleted } from '../core/rbac.js';
import { getBaghdadParts } from '../core/time.js';
import { validateBackupPayload } from '../core/validators.js';

/**
 * Collect every external/Drive/Storage attachment reference across the portal so backup
 * clearly documents what stays as Drive links and what needs separate binary backup.
 */
export function buildAttachmentManifest(state) {
  const manifest = [];
  for (const m of (state.materials || [])) {
    if (!m.url || isSoftDeleted(m)) continue;
    manifest.push({
      entityType: 'material',
      entityId: m.id,
      subjectId: m.subjectId,
      title: m.title,
      url: m.url,
      storageType: m.sourceType || (m.url.includes('drive.google.com') ? 'drive' : 'link'),
      requiresSeparateBinaryBackup: m.sourceType === 'storage'
    });
  }
  for (const hw of (state.mathHomeworks || [])) {
    if (isSoftDeleted(hw)) continue;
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
    if (isSoftDeleted(s)) continue;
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
 * Includes separated `quizKeys` so restored quizzes retain grading keys without leaking into public docs.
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

  const snapshot = {
    schemaVersion: SCHEMA_VERSIONS.PORTAL_BACKUP,
    section: PORTAL_SECTION,
    exportedAt: now,
    exportedBy: actorName,
    binaryFilesDisclaimer: 'ملف JSON يحفظ البيانات وروابط الملفات (Google Drive/HTTPS) فقط، ولا ينسخ الملفات الثنائية الخارجية أو مرفقات Storage.',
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
      quizKeys: structuredClone(state.quizKeys || {}),
      seminars: state.seminars || [],
      tasks: state.tasks || [],
      admins: safeAdmins,
      trash: state.trash || []
    }
  };
  return structuredClone(snapshot);
}

function computeCollectionDiff(currentList = [], incomingList = [], idField = 'id') {
  const curMap = new Map(currentList.map(item => [item?.[idField], item]));
  const incMap = new Map(incomingList.map(item => [item?.[idField], item]));
  let toAdd = 0;
  let toUpdate = 0;
  let toDelete = 0;
  for (const [id, inc] of incMap.entries()) {
    if (!curMap.has(id)) toAdd++;
    else if (JSON.stringify(curMap.get(id)) !== JSON.stringify(inc)) toUpdate++;
  }
  for (const id of curMap.keys()) {
    if (!incMap.has(id)) toDelete++;
  }
  return {
    current: currentList.length,
    incoming: incomingList.length,
    toAdd,
    toUpdate,
    toDelete
  };
}

/**
 * Preview restoring a validated backup compared against the current state with real ID-based diffs
 * (toAdd / toUpdate / toDelete) and batch-count disclosure.
 */
export function previewBackupRestore(rawInput, currentState) {
  const validation = validateBackupPayload(rawInput);
  if (!validation.ok) return validation;

  const incoming = validation.backup.data;
  const specs = [
    ['materials', 'المحاضرات والملفات', 'id'],
    ['mathHomeworks', 'واجبات الرياضيات', 'id'],
    ['announcements', 'التبليغات', 'id'],
    ['examAnnouncements', 'إعلانات الكوزات والامتحانات', 'id'],
    ['practiceQuizzes', 'الاختبارات التدريبية', 'id'],
    ['seminars', 'مجموعات السمنرات', 'id'],
    ['semesters', 'الفصول الدراسية', 'id'],
    ['schedule', 'حصص الجدول', 'id'],
    ['courses', 'المواد الدراسية', 'id'],
    ['tasks', 'مهام الإدارة', 'id'],
    ['trash', 'سلة المحذوفات', 'trashId']
  ];

  let totalOperations = 1; // settings/portal
  const diff = specs.map(([key, label, idField]) => {
    const d = computeCollectionDiff(currentState[key] || [], incoming[key] || [], idField);
    totalOperations += d.toAdd + d.toUpdate + d.toDelete;
    return { key, label, ...d };
  });

  const incomingKeysCount = incoming.quizKeys && typeof incoming.quizKeys === 'object'
    ? Object.keys(incoming.quizKeys).length
    : 0;
  totalOperations += incomingKeysCount;

  const batchCount = Math.max(1, Math.ceil(totalOperations / 400));
  const storageFilesNeeded = (validation.backup.attachmentManifest || []).filter(a => a.requiresSeparateBinaryBackup);

  return {
    ok: true,
    backup: validation.backup,
    summary: validation.summary,
    diff,
    totalOperations,
    batchCount,
    isMultiBatch: batchCount > 1,
    storageFilesNeeded,
    binaryFilesDisclaimer: validation.backup.binaryFilesDisclaimer || 'ملف JSON يحفظ البيانات والروابط فقط ولا ينسخ الملفات الثنائية الخارجية.'
  };
}

/**
 * Create a new semester cleanly without mixing previous semester's schedule or content.
 * Optionally carries over the verified Section B schedule structure using deterministic IDs
 * (idempotent across retries, never mutating Section B's 6 original slots).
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

  const copiedScheduleSlots = [];
  const nextSchedule = [...(state.schedule || [])];
  if (copySchedule) {
    const prevSlots = (state.schedule || []).filter(s => !isSoftDeleted(s) && s.semesterId === prevSemesterId);
    for (const slot of prevSlots) {
      const clonedId = `${slot.id}__${cleanId}`;
      const cloned = {
        ...slot,
        id: clonedId,
        semesterId: cleanId,
        isDeleted: false
      };
      if (!nextSchedule.some(s => s.id === clonedId)) {
        nextSchedule.push(cloned);
      }
      copiedScheduleSlots.push(cloned);
    }
  }

  return {
    ok: true,
    copiedScheduleSlots,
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
    if (!isSoftDeleted(m) && m.status === 'published' && m.id !== excludeEntityId && m.url === target) {
      refs.push({ entityType: 'material', id: m.id, title: m.title });
    }
  }
  for (const hw of (state.mathHomeworks || [])) {
    if (!isSoftDeleted(hw) && hw.status === 'published' && hw.id !== excludeEntityId) {
      if ((hw.attachments || []).some(a => a.url === target)) {
        refs.push({ entityType: 'math_homework', id: hw.id, title: hw.title });
      }
    }
  }
  for (const s of (state.seminars || [])) {
    if (!isSoftDeleted(s) && s.publishStatus === 'published' && s.id !== excludeEntityId) {
      if ((s.attachments || []).some(a => a.url === target)) {
        refs.push({ entityType: 'seminar', id: s.id, title: `مجموعة #${s.groupNumber} (${s.subjectId})` });
      }
    }
  }
  return refs;
}
