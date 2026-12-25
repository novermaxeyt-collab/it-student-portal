import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { onCall, HttpsError } from 'firebase-functions/v2/https';

initializeApp();
const db = getFirestore();
const auth = getAuth();

const VALID_COURSES = new Set(['PF101', 'AP101', 'MP101', 'MT101', 'HR101', 'EN101']);
const VALID_ROLES = new Set(['owner', 'rep', 'assistant']);
const VALID_SEMINAR_STATUSES = new Set(['unscheduled', 'scheduled', 'presented', 'postponed', 'cancelled']);
const VALID_TOPIC_SOURCES = new Set(['instructor_assigned', 'group_reserved']);
const PERMISSION_KEYS = [
  'manageContent',
  'manageMath',
  'manageExams',
  'manageQuizzes',
  'manageSeminars',
  'importAndPublish',
  'editSchedule',
  'manageTasks'
];

function cleanText(val, maxLen = 240) {
  return String(val ?? '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function normAr(val) {
  return cleanText(val, 120)
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/ـ/g, '');
}

function sanitizePermissions(rawPerms, fallbackPerms = {}) {
  const out = {};
  for (const key of PERMISSION_KEYS) {
    if (rawPerms && typeof rawPerms === 'object' && key in rawPerms) {
      out[key] = Boolean(rawPerms[key]);
    } else {
      out[key] = Boolean(fallbackPerms[key]);
    }
  }
  return out;
}

function sanitizeAttachments(rawList) {
  if (!Array.isArray(rawList)) return [];
  const result = [];
  for (const att of rawList.slice(0, 5)) {
    if (!att || typeof att !== 'object') continue;
    const rawUrl = String(att.url ?? '').trim();
    if (!/^https?:\/\//i.test(rawUrl)) {
      throw new HttpsError('invalid-argument', 'روابط مرفقات السمنار يجب أن تبدأ بـ https:// أو http:// فقط.');
    }
    result.push({
      id: cleanText(att.id || `att-${result.length + 1}`, 80),
      title: cleanText(att.title || 'مرفق المجموعة', 120),
      url: rawUrl.slice(0, 2048),
      source: rawUrl.includes('drive.google.com') ? 'drive' : 'link'
    });
  }
  return result;
}

async function requireCallerAdmin(req, requiredPerm = null) {
  if (!req.auth?.uid) {
    throw new HttpsError('unauthenticated', 'يجب تسجيل الدخول بحساب إداري.');
  }
  const snap = await db.doc(`admins/${req.auth.uid}`).get();
  if (!snap.exists) {
    throw new HttpsError('permission-denied', 'هذا الحساب غير مخوّل لإدارة البوابة.');
  }
  const data = snap.data();
  if (data.active !== true || !VALID_ROLES.has(data.role)) {
    throw new HttpsError('permission-denied', 'الحساب معطّل أو غير صالح.');
  }
  if (requiredPerm === 'owner_only' && data.role !== 'owner') {
    throw new HttpsError('permission-denied', 'هذه العملية محصورة بمالك البوابة (محسن).');
  }
  if (requiredPerm && requiredPerm !== 'owner_only' && data.role !== 'owner') {
    if (!data.permissions?.[requiredPerm]) {
      throw new HttpsError('permission-denied', `لا تملك صلاحية (${requiredPerm}).`);
    }
  }
  return { uid: req.auth.uid, ...data };
}

/**
 * Owner-only admin account & permission management.
 * Blocks self-escalation, allowlists permission keys, and protects Owner from demotion/deactivation.
 */
export const manageAdminRole = onCall(async (req) => {
  const actor = await requireCallerAdmin(req, 'owner_only');
  const { targetUid, email, password, displayName, role, active, permissions } = req.data || {};

  if (!['rep', 'assistant'].includes(role) && !(targetUid === actor.uid && role === 'owner')) {
    throw new HttpsError('invalid-argument', 'الأدوار المسموح تعيينها: rep أو assistant فقط.');
  }

  let uid = targetUid;
  if (!uid) {
    if (!email || !password || String(password).length < 12) {
      throw new HttpsError('invalid-argument', 'إنشاء حساب جديد يتطلب بريداً صحيحاً وكلمة مرور من 12 حرفاً على الأقل.');
    }
    const created = await auth.createUser({ email, password, displayName: cleanText(displayName || role, 80) });
    uid = created.uid;
  }

  const targetRef = db.doc(`admins/${uid}`);
  const existing = await targetRef.get();
  if (existing.exists && existing.data().role === 'owner' && (role !== 'owner' || active === false)) {
    throw new HttpsError('failed-precondition', 'لا يمكن تخفيض دور المالك أو تعطيل حسابه.');
  }

  const isTargetOwner = existing.exists && existing.data().role === 'owner';
  const nextProfile = {
    displayName: cleanText(displayName || existing.data()?.displayName || '', 80),
    email: cleanText(email || existing.data()?.email || '', 160),
    role: isTargetOwner ? 'owner' : role,
    active: isTargetOwner ? true : Boolean(active),
    permissions: sanitizePermissions(permissions, existing.data()?.permissions || {}),
    updatedAt: FieldValue.serverTimestamp(),
    updatedBy: actor.uid
  };

  await targetRef.set(nextProfile, { merge: true });
  await auth.updateUser(uid, { disabled: !nextProfile.active });
  await db.collection('activityLog').add({
    actorId: actor.uid,
    actorName: cleanText(actor.displayName || 'محسن', 80),
    actorRole: actor.role,
    action: 'manage_admin_role',
    entityType: 'admin',
    entityId: uid,
    details: `role=${nextProfile.role}, active=${nextProfile.active}`,
    timestampISO: new Date().toISOString(),
    serverCreatedAt: FieldValue.serverTimestamp()
  });

  return { ok: true, uid, profile: nextProfile };
});

/**
 * Trusted transactional server-side seminar batch import:
 * - Enforces explicit field allowlist (NO unsafe `...g` spread!).
 * - Rejects non-string members, nested objects, emails, and phone numbers.
 * - Checks duplicate students across BOTH incoming payload AND existing Firestore groups atomically.
 * - Enforces strict 1..4 members cap and `importAndPublish` permission.
 */
export const importSeminarsValidated = onCall(async (req) => {
  const actor = await requireCallerAdmin(req, 'manageSeminars');
  if (actor.role !== 'owner' && actor.permissions?.importAndPublish !== true) {
    throw new HttpsError('permission-denied', 'لا تملك صلاحية الاستيراد والنشر.');
  }

  const { subjectId, semesterId, groups } = req.data || {};
  const cleanSemId = cleanText(semesterId, 80);
  if (!VALID_COURSES.has(subjectId) || !cleanSemId || !Array.isArray(groups) || groups.length === 0 || groups.length > 200) {
    throw new HttpsError('invalid-argument', 'بيانات الاستيراد غير مكتملة أو المادة غير صالحة.');
  }

  // Validate incoming groups strictly before entering transaction
  const normalizedIncoming = [];
  const incomingIds = new Set();
  const incomingNumbers = new Set();

  for (const g of groups) {
    if (!g || typeof g !== 'object') {
      throw new HttpsError('invalid-argument', 'إحدى المجموعات في الملف غير صالحة.');
    }
    if (g.subjectId !== subjectId) {
      throw new HttpsError('invalid-argument', 'يُمنع خلط مجموعات مادة بأخرى.');
    }
    const groupNumber = Number(g.groupNumber);
    if (!Number.isInteger(groupNumber) || groupNumber < 1 || groupNumber > 200) {
      throw new HttpsError('invalid-argument', 'رقم المجموعة يجب أن يكون عدداً صحيحاً بين 1 و 200.');
    }
    if (incomingNumbers.has(groupNumber)) {
      throw new HttpsError('invalid-argument', `رقم المجموعة (${groupNumber}) مكرر داخل نفس الطلب.`);
    }
    incomingNumbers.add(groupNumber);

    const id = cleanText(g.id || `sem-${subjectId.toLowerCase()}-${cleanSemId}-g${groupNumber}`, 100);
    if (!/^[a-zA-Z0-9_-]{3,100}$/.test(id)) {
      throw new HttpsError('invalid-argument', `معرّف المجموعة غير صالح (${id}).`);
    }
    if (incomingIds.has(id)) {
      throw new HttpsError('invalid-argument', `معرّف المجموعة (${id}) مكرر داخل الطلب.`);
    }
    incomingIds.add(id);

    if (!Array.isArray(g.members) || g.members.length < 1 || g.members.length > 4) {
      throw new HttpsError('invalid-argument', `المجموعة #${groupNumber} تخالف شرط العدد (1 إلى 4 طلاب كحد أقصى).`);
    }

    const members = [];
    const seenInGroup = new Set();
    for (const rawMember of g.members) {
      if (typeof rawMember !== 'string') {
        throw new HttpsError('invalid-argument', `المجموعة #${groupNumber}: أسماء الأعضاء يجب أن تكون نصوصاً بسيطة فقط.`);
      }
      const m = cleanText(rawMember, 100);
      if (!m || /@/.test(m) || /07\d{8,9}/.test(m) || /\+964\d{9,10}/.test(m)) {
        throw new HttpsError('invalid-argument', `المجموعة #${groupNumber}: اسم عضو غير صالح أو يحتوي بيانات اتصال خاصة.`);
      }
      const nm = normAr(m);
      if (seenInGroup.has(nm)) {
        throw new HttpsError('invalid-argument', `المجموعة #${groupNumber}: تكرار اسم الطالب «${m}» داخل نفس المجموعة.`);
      }
      seenInGroup.add(nm);
      members.push(m);
    }

    const turnOrder = Number.isInteger(Number(g.turnOrder)) && Number(g.turnOrder) >= 1 && Number(g.turnOrder) <= 200
      ? Number(g.turnOrder)
      : groupNumber;
    const status = VALID_SEMINAR_STATUSES.has(g.status) ? g.status : (g.scheduledDateISO ? 'scheduled' : 'unscheduled');
    const topicSource = VALID_TOPIC_SOURCES.has(g.topicSource) ? g.topicSource : 'instructor_assigned';

    normalizedIncoming.push({
      id,
      subjectId,
      semesterId: cleanSemId,
      groupNumber,
      members,
      topic: cleanText(g.topic || '', 240),
      topicSource,
      turnOrder,
      scheduledDateISO: g.scheduledDateISO ? cleanText(g.scheduledDateISO, 40) : null,
      previousDateISO: g.previousDateISO ? cleanText(g.previousDateISO, 40) : null,
      postponementReason: cleanText(g.postponementReason || '', 240),
      status,
      notes: cleanText(g.notes || '', 400),
      attachments: sanitizeAttachments(g.attachments),
      publishStatus: 'published',
      isDeleted: false
    });
  }

  const nowIso = new Date().toISOString();
  await db.runTransaction(async (tx) => {
    const existingQuery = db.collection('seminars')
      .where('subjectId', '==', subjectId)
      .where('semesterId', '==', cleanSemId)
      .where('isDeleted', '==', false);
    const existingSnap = await tx.get(existingQuery);

    const activeMembers = new Map();
    const existingById = new Map();
    for (const docSnap of existingSnap.docs) {
      const data = docSnap.data();
      existingById.set(docSnap.id, data);
      if (data.status === 'cancelled') continue;
      if (incomingIds.has(docSnap.id) || incomingNumbers.has(Number(data.groupNumber))) continue;
      for (const m of (data.members || [])) {
        if (typeof m === 'string') activeMembers.set(normAr(m), `#${data.groupNumber}`);
      }
    }

    for (const item of normalizedIncoming) {
      if (item.status !== 'cancelled') {
        for (const m of item.members) {
          const nm = normAr(m);
          if (activeMembers.has(nm)) {
            throw new HttpsError('already-exists', `الطالب «${m}» مكرر في مجموعة نشطة أخرى (${activeMembers.get(nm)}) لنفس المادة والفصل.`);
          }
          activeMembers.set(nm, `#${item.groupNumber}`);
        }
      }
      const prev = existingById.get(item.id);
      const ref = db.doc(`seminars/${item.id}`);
      tx.set(ref, {
        ...item,
        createdAt: prev?.createdAt || nowIso,
        updatedAt: nowIso,
        updatedBy: cleanText(actor.displayName || actor.uid, 80)
      });
    }

    const logRef = db.collection('activityLog').doc();
    tx.set(logRef, {
      id: logRef.id,
      actorId: actor.uid,
      actorName: cleanText(actor.displayName || actor.uid, 80),
      actorRole: actor.role,
      action: 'import_seminars',
      entityType: 'seminar_batch',
      entityId: subjectId,
      details: `استيراد موثوق لسمنرات ${subjectId} (${normalizedIncoming.length} كروب)`,
      timestampISO: nowIso,
      serverCreatedAt: FieldValue.serverTimestamp()
    });
  });

  return { ok: true, count: normalizedIncoming.length };
});

/**
 * Server-side Practice Quiz grading using strictly private `quizKeys/{quizId}`.
 * - Rejects draft, archived, or soft-deleted quizzes.
 * - NEVER falls back to public question fields when keys are missing!
 */
export const gradePracticeQuiz = onCall(async (req) => {
  const { quizId, answers } = req.data || {};
  if (!quizId || typeof quizId !== 'string' || !answers || typeof answers !== 'object' || Array.isArray(answers)) {
    throw new HttpsError('invalid-argument', 'معرّف الاختبار والإجابات مطلوبان.');
  }

  const [quizSnap, keySnap] = await Promise.all([
    db.doc(`practiceQuizzes/${quizId}`).get(),
    db.doc(`quizKeys/${quizId}`).get()
  ]);

  if (!quizSnap.exists) {
    throw new HttpsError('not-found', 'الاختبار التدريبي غير متاح.');
  }
  const quiz = quizSnap.data();
  if (quiz.questionStorage === 'questions_v1') {
    const questions = await db.collection(`practiceQuizzes/${quizId}/questions`)
      .where('revision', '==', quiz.questionRevision).get();
    quiz.questions = questions.docs.map(d => d.data()).sort((a, b) => a.orderIndex - b.orderIndex);
    if (quiz.questions.length !== quiz.questionCount) throw new HttpsError('failed-precondition', 'أسئلة الاختبار غير مكتملة.');
  }
  if (quiz.status !== 'published' || quiz.isDeleted === true || Boolean(quiz.deletedAt)) {
    throw new HttpsError('not-found', 'الاختبار التدريبي غير منشور أو تم حذفه/أرشفته.');
  }

  if (!keySnap.exists || !keySnap.data()?.answersByQuestionId || typeof keySnap.data().answersByQuestionId !== 'object') {
    throw new HttpsError('failed-precondition', 'مفاتيح التصحيح الخاصة غير متوفرة لهذا الاختبار.');
  }

  const keys = keySnap.data().answersByQuestionId;
  const showAnswers = quiz.answerVisibility !== 'score_only';

  let earnedPoints = 0;
  let autoGradablePoints = 0;
  let totalPoints = 0;
  let correctCount = 0;
  let incorrectCount = 0;
  let selfReviewCount = 0;
  const unansweredIds = [];

  const breakdown = (quiz.questions || []).map(q => {
    const pts = Number(q.points) || 1;
    totalPoints += pts;
    const key = keys[q.id];
    if (!key || typeof key !== 'object') {
      throw new HttpsError('failed-precondition', `مفتاح التصحيح مفقود للسؤال (${q.id}).`);
    }

    const rawAns = answers[q.id];
    const hasAns = rawAns !== undefined && rawAns !== null && String(rawAns).trim() !== '';
    if (!hasAns) unansweredIds.push(q.id);

    if (q.type === 'short_text') {
      selfReviewCount++;
      return {
        questionId: q.id,
        type: q.type,
        points: pts,
        userAnswer: hasAns ? String(rawAns).trim() : '',
        status: hasAns ? 'self_review' : 'unanswered',
        modelAnswer: showAnswers ? (key.modelAnswer || '') : null,
        explanation: showAnswers ? (key.explanation || '') : null
      };
    }

    if (key.correctOptionId === undefined || key.correctOptionId === null || key.correctOptionId === '') {
      throw new HttpsError('failed-precondition', `الإجابة الصحيحة غير معرّفة للسؤال (${q.id}).`);
    }

    autoGradablePoints += pts;
    const isCorrect = hasAns && String(rawAns) === String(key.correctOptionId);
    if (isCorrect) { earnedPoints += pts; correctCount++; }
    else if (hasAns) { incorrectCount++; }

    return {
      questionId: q.id,
      type: q.type,
      points: pts,
      earnedPoints: isCorrect ? pts : 0,
      userAnswer: hasAns ? String(rawAns) : null,
      status: !hasAns ? 'unanswered' : (isCorrect ? 'correct' : 'incorrect'),
      correctOptionId: showAnswers ? key.correctOptionId : null,
      explanation: showAnswers ? (key.explanation || '') : null
    };
  });

  return {
    quizId,
    subjectId: quiz.subjectId,
    submittedAt: new Date().toISOString(),
    answerVisibility: quiz.answerVisibility,
    gradingMode: quiz.gradingMode || 'server_hidden_keys',
    earnedPoints,
    autoGradablePoints,
    totalPoints,
    percentage: autoGradablePoints > 0 ? Math.round((earnedPoints / autoGradablePoints) * 100) : 0,
    correctCount,
    incorrectCount,
    selfReviewCount,
    unansweredIds,
    isOfficialGrade: false,
    disclaimer: 'نتيجة تدريبية شخصية وليست درجة رسمية.',
    breakdown
  };
});
