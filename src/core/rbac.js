/**
 * Role-Based Access Control (RBAC) for Section B Portal Administration.
 * Exactly 3 roles exist:
 *  - owner      (محسن — المالك)
 *  - rep        (ممثل الشعبة)
 *  - assistant  (مساعد الممثل)
 *
 * Students have NO accounts and NO write permissions.
 */

export const ROLES = {
  OWNER: 'owner',
  REP: 'rep',
  ASSISTANT: 'assistant'
};

export const ROLE_LABELS_AR = {
  owner: 'محسن — مالك البوابة',
  rep: 'ممثل شعبة B',
  assistant: 'مساعد الممثل'
};

export const PERMISSION_KEYS = [
  'manageContent',       // المحاضرات والملفات والتبليغات
  'manageMath',          // دفتر واجبات الرياضيات
  'manageExams',         // إعلانات الكوزات والامتحانات
  'manageQuizzes',       // الاختبارات التدريبية
  'manageSeminars',      // السمنرات والمجموعات
  'importAndPublish',    // الاستيراد من ملفات والنشر المباشر
  'editSchedule',        // تعديل جدول شعبة B بعد اعتماد تغيير
  'manageTasks'          // مهام الإدارة
];

export const PERMISSION_LABELS_AR = {
  manageContent: 'إدارة المحاضرات والتبليغات والمواد',
  manageMath: 'إدارة دفتر واجبات الرياضيات',
  manageExams: 'إدارة إعلانات الكوزات والامتحانات',
  manageQuizzes: 'إدارة الاختبارات التدريبية',
  manageSeminars: 'إدارة السمنرات والمجموعات',
  importAndPublish: 'الاستيراد من ملف والنشر المباشر',
  editSchedule: 'تعديل جدول شعبة B (عند اعتماد تغيير)',
  manageTasks: 'إدارة مهام الإدارة'
};

export const COLLECTION_PERMISSION_MAP = {
  materials: 'manageContent',
  announcements: 'manageContent',
  mathHomeworks: 'manageMath',
  examAnnouncements: 'manageExams',
  practiceQuizzes: 'manageQuizzes',
  seminars: 'manageSeminars',
  tasks: 'manageTasks'
};

export function permissionForCollection(collectionKey) {
  return COLLECTION_PERMISSION_MAP[collectionKey] || 'manageContent';
}

export function isSoftDeleted(record) {
  return Boolean(record && (record.isDeleted === true || Boolean(record.deletedAt)));
}

export const OWNER_ONLY_ACTIONS = [
  'manageAccounts',
  'changeRoles',
  'manageOwnershipSettings',
  'backupAndRestore',
  'permanentDelete',
  'manageArchive'
];

export function defaultPermissionsForRole(role) {
  if (role === ROLES.OWNER) {
    return Object.fromEntries(PERMISSION_KEYS.map(k => [k, true]));
  }
  if (role === ROLES.REP) {
    return {
      manageContent: true,
      manageMath: true,
      manageExams: true,
      manageQuizzes: true,
      manageSeminars: true,
      importAndPublish: true,
      editSchedule: false,
      manageTasks: true
    };
  }
  if (role === ROLES.ASSISTANT) {
    return {
      manageContent: true,
      manageMath: true,
      manageExams: true,
      manageQuizzes: false,
      manageSeminars: true,
      importAndPublish: false,
      editSchedule: false,
      manageTasks: true
    };
  }
  return Object.fromEntries(PERMISSION_KEYS.map(k => [k, false]));
}

export function isActiveAdmin(account) {
  return Boolean(
    account &&
    account.active === true &&
    [ROLES.OWNER, ROLES.REP, ROLES.ASSISTANT].includes(account.role)
  );
}

/**
 * Check whether an account is permitted to perform a specific capability/action.
 */
export function hasPermission(account, action) {
  if (!isActiveAdmin(account)) return false;
  if (account.role === ROLES.OWNER) return true;
  if (OWNER_ONLY_ACTIONS.includes(action)) return false;
  if (PERMISSION_KEYS.includes(action)) {
    return Boolean(account.permissions && account.permissions[action] === true);
  }
  return false;
}

/**
 * Guard against privilege escalation or tampering with the Owner account.
 */
export function assertRoleMutationAllowed(actor, targetAccount, nextPatch = {}) {
  if (!isActiveAdmin(actor)) {
    return { ok: false, error: 'يجب تسجيل الدخول بحساب إداري فعّال.' };
  }
  if (actor.role !== ROLES.OWNER) {
    return { ok: false, error: 'تعديل الحسابات أو الصلاحيات حصري لمالك البوابة (محسن).' };
  }
  if (targetAccount && targetAccount.role === ROLES.OWNER) {
    if (nextPatch.role && nextPatch.role !== ROLES.OWNER) {
      return { ok: false, error: 'لا يمكن تغيير دور حساب المالك أو تخفيضه.' };
    }
    if (nextPatch.active === false) {
      return { ok: false, error: 'لا يمكن تعطيل حساب المالك الأساسي.' };
    }
  }
  if (nextPatch.role === ROLES.OWNER && (!targetAccount || targetAccount.role !== ROLES.OWNER)) {
    return { ok: false, error: 'لا يمكن ترقية حساب آخر إلى دور المالك من الواجهة؛ صلاحية المالك حصرية.' };
  }
  return { ok: true };
}
