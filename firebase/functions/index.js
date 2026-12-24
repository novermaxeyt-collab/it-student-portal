import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { onCall, HttpsError } from 'firebase-functions/v2/https';

initializeApp();
const db = getFirestore();
const auth = getAuth();

const VALID_COURSES = new Set(['PF101', 'AP101', 'MP101', 'MT101', 'HR101', 'EN101']);
const VALID_ROLES = new Set(['owner', 'rep', 'assistant']);

async function requireCallerAdmin(req, requiredPerm = null) {
  if (!req.auth?.uid) {
    throw new HttpsError('unauthenticated', 'يجب تسجيل الدخول بحساب إداري.');
  }
  const snap = await db.doc(`admins/${req.auth.uid}`).get();
  if (!snap.exists) {
    throw new HttpsError('permission-denied', 'هذا الحساب غير مخوّل لإدارة البوابة.');
  }
  const data = snap.data();
  if (!data.active || !VALID_ROLES.has(data.role)) {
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
 * Blocks self-escalation and protects Owner from demotion/deactivation.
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
    const created = await auth.createUser({ email, password, displayName: displayName || role });
    uid = created.uid;
  }

  const targetRef = db.doc(`admins/${uid}`);
  const existing = await targetRef.get();
  if (existing.exists && existing.data().role === 'owner' && (role !== 'owner' || active === false)) {
    throw new HttpsError('failed-precondition', 'لا يمكن تخفيض دور المالك أو تعطيل حسابه.');
  }

  const nextProfile = {
    displayName: String(displayName || existing.data()?.displayName || '').trim(),
    email: String(email || existing.data()?.email || '').trim(),
    role: existing.exists && existing.data().role === 'owner' ? 'owner' : role,
    active: existing.exists && existing.data().role === 'owner' ? true : Boolean(active),
    permissions: permissions || existing.data()?.permissions || {},
    updatedAt: FieldValue.serverTimestamp(),
    updatedBy: actor.uid
  };

  await targetRef.set(nextProfile, { merge: true });
  await auth.updateUser(uid, { disabled: !nextProfile.active });
  await db.collection('activityLog').add({
    actorId: actor.uid,
    actorName: actor.displayName || 'محسن',
    actorRole: actor.role,
    action: 'manage_admin_role',
    entityType: 'admin',
    entityId: uid,
    details: `role=${nextProfile.role}, active=${nextProfile.active}`,
    timestampISO: new Date().toISOString()
  });

  return { ok: true, uid, profile: nextProfile };
});

/**
 * Trusted server-side seminar batch import enforcing 1..4 members max and atomic writes.
 */
export const importSeminarsValidated = onCall(async (req) => {
  const actor = await requireCallerAdmin(req, 'manageSeminars');
  if (actor.role !== 'owner' && !actor.permissions?.importAndPublish) {
    throw new HttpsError('permission-denied', 'لا تملك صلاحية الاستيراد والنشر.');
  }

  const { subjectId, semesterId, groups } = req.data || {};
  if (!VALID_COURSES.has(subjectId) || !semesterId || !Array.isArray(groups) || groups.length === 0) {
    throw new HttpsError('invalid-argument', 'بيانات الاستيراد غير مكتملة أو المادة غير صالحة.');
  }

  const batch = db.batch();
  const seenMembers = new Set();
  for (const g of groups) {
    if (g.subjectId !== subjectId) {
      throw new HttpsError('invalid-argument', 'يُمنع خلط مجموعات مادة بأخرى.');
    }
    if (!Array.isArray(g.members) || g.members.length < 1 || g.members.length > 4) {
      throw new HttpsError('invalid-argument', `المجموعة #${g.groupNumber} تخالف شرط العدد (1 إلى 4 طلاب كحد أقصى).`);
    }
    for (const m of g.members) {
      const norm = String(m || '').trim().toLowerCase();
      if (!norm || /@/.test(norm)) {
        throw new HttpsError('invalid-argument', 'اسم عضو غير صالح أو يحتوي بريداً إلكترونياً.');
      }
      if (g.status !== 'cancelled' && seenMembers.has(norm)) {
        throw new HttpsError('already-exists', `تكرار اسم الطالب «${m}» ضمن نفس المادة والفصل.`);
      }
      if (g.status !== 'cancelled') seenMembers.add(norm);
    }
    const ref = db.doc(`seminars/${g.id}`);
    batch.set(ref, {
      ...g,
      semesterId,
      publishStatus: 'published',
      updatedAt: new Date().toISOString(),
      updatedBy: actor.displayName || actor.uid
    }, { merge: true });
  }

  await batch.commit();
  return { ok: true, count: groups.length };
});

/**
 * Server-side Practice Quiz grading so answer keys stored in `quizKeys/{quizId}`
 * are never exposed to student clients before submission when `hideAnswersBeforeSubmit` is true.
 */
export const gradePracticeQuiz = onCall(async (req) => {
  const { quizId, answers } = req.data || {};
  if (!quizId || typeof answers !== 'object') {
    throw new HttpsError('invalid-argument', 'معرّف الاختبار والإجابات مطلوبان.');
  }

  const [quizSnap, keySnap] = await Promise.all([
    db.doc(`practiceQuizzes/${quizId}`).get(),
    db.doc(`quizKeys/${quizId}`).get()
  ]);

  if (!quizSnap.exists || quizSnap.data().status !== 'published') {
    throw new HttpsError('not-found', 'الاختبار التدريبي غير متاح.');
  }

  const quiz = quizSnap.data();
  const keys = keySnap.exists ? keySnap.data().answersByQuestionId || {} : {};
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
    const key = keys[q.id] || q;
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
