/**
 * Admin Tasks Engine:
 * Combines manual admin tasks with live auto-detected content gaps.
 * Auto-detected tasks resolve automatically the moment the underlying gap is fixed!
 * NEVER claims a link check succeeded unless a real check actually ran.
 */

import { isSoftDeleted } from '../core/rbac.js';

export function computeAutoGapTasks(state) {
  const activeSemesterId = state.portalSettings?.activeSemesterId;
  const autoTasks = [];

  // 1. Math homeworks without solutions or marked incomplete
  for (const hw of (state.mathHomeworks || [])) {
    if (isSoftDeleted(hw) || hw.semesterId !== activeSemesterId || hw.status === 'archived') continue;
    const hasSteps = Array.isArray(hw.solutionSteps) && hw.solutionSteps.some(s => String(s).trim().length > 0);
    if (hw.solutionStatus !== 'complete' || !hasSteps) {
      autoTasks.push({
        id: `auto-math-sol-${hw.id}`,
        source: 'auto',
        category: 'math_solution_missing',
        title: `واجب الرياضيات #${hw.number} (${hw.title}) بحاجة إلى إكمال الحل`,
        description: 'هذا الواجب لا يحتوي خطوات حل مكتملة بعد ويظهر للطلبة كناقص.',
        subjectId: 'MT101',
        targetTab: 'math',
        targetEntityId: hw.id,
        assigneeRole: 'rep',
        priority: 'high',
        status: 'open'
      });
    }
  }

  // 2. Seminar groups missing schedule or missing topic
  for (const grp of (state.seminars || [])) {
    if (isSoftDeleted(grp) || grp.semesterId !== activeSemesterId || grp.status === 'cancelled' || grp.status === 'presented') continue;
    if (!grp.topic || !grp.topic.trim()) {
      autoTasks.push({
        id: `auto-sem-topic-${grp.id}`,
        source: 'auto',
        category: 'seminar_topic_missing',
        title: `مجموعة سمنار #${grp.groupNumber} (${grp.subjectId}) بلا موضوع محدد`,
        description: `الأعضاء: ${(grp.members || []).join('، ')}`,
        subjectId: grp.subjectId,
        targetTab: 'seminars',
        targetEntityId: grp.id,
        assigneeRole: 'rep',
        priority: 'normal',
        status: 'open'
      });
    }
    if (!grp.scheduledDateISO && grp.status !== 'presented') {
      autoTasks.push({
        id: `auto-sem-date-${grp.id}`,
        source: 'auto',
        category: 'seminar_date_missing',
        title: `مجموعة سمنار #${grp.groupNumber} (${grp.subjectId}) بلا موعد محدد`,
        description: grp.status === 'postponed' ? 'مجموعة مؤجلة بانتظار الموعد الجديد.' : 'لم يُحدد تاريخ الإلقاء بعد.',
        subjectId: grp.subjectId,
        targetTab: 'seminars',
        targetEntityId: grp.id,
        assigneeRole: 'rep',
        priority: 'normal',
        status: 'open'
      });
    }
  }

  // 3. Exam/Quiz announcements missing required topics or missing replacement date after postponement
  for (const ex of (state.examAnnouncements || [])) {
    if (isSoftDeleted(ex) || ex.semesterId !== activeSemesterId || ex.status === 'cancelled' || ex.status === 'completed') continue;
    if (!ex.topics || !ex.topics.trim()) {
      autoTasks.push({
        id: `auto-exam-topic-${ex.id}`,
        source: 'auto',
        category: 'exam_topic_missing',
        title: `إعلان «${ex.title}» (${ex.subjectId}) بلا موضوعات أو صفحات مطلوبة`,
        description: 'أضف المحاضرات أو الصفحات المطلوبة ليسهل على الطلبة المراجعة.',
        subjectId: ex.subjectId,
        targetTab: 'exams',
        targetEntityId: ex.id,
        assigneeRole: 'rep',
        priority: 'high',
        status: 'open'
      });
    }
    if (ex.status === 'postponed' && !ex.dateISO) {
      autoTasks.push({
        id: `auto-exam-postponed-${ex.id}`,
        source: 'auto',
        category: 'exam_postponed_tbd',
        title: `تحديد الموعد البديل لـ «${ex.title}» (${ex.subjectId})`,
        description: 'الإعلان مؤجل حالياً ويظهر للطلبة بعبارة «الموعد الجديد لم يُحدد بعد».',
        subjectId: ex.subjectId,
        targetTab: 'exams',
        targetEntityId: ex.id,
        assigneeRole: 'rep',
        priority: 'high',
        status: 'open'
      });
    }
  }

  // 4. Materials missing URL/attachment OR Drive links marked as blocked/unverified
  for (const mat of (state.materials || [])) {
    if (isSoftDeleted(mat) || mat.semesterId !== activeSemesterId || mat.status === 'archived') continue;
    if (!mat.url || !mat.url.trim()) {
      autoTasks.push({
        id: `auto-mat-url-${mat.id}`,
        source: 'auto',
        category: 'material_missing_attachment',
        title: `ملف «${mat.title}» (${mat.subjectId}) يفتقد إلى رابط أو مرفق`,
        description: 'أضف رابط Google Drive أو ارفع ملفاً مسموحاً.',
        subjectId: mat.subjectId,
        targetTab: 'materials',
        targetEntityId: mat.id,
        assigneeRole: 'assistant',
        priority: 'high',
        status: 'open'
      });
    } else if (mat.accessVerifiedPublic === false) {
      autoTasks.push({
        id: `auto-mat-access-${mat.id}`,
        source: 'auto',
        category: 'material_access_blocked',
        title: `رابط «${mat.title}» (${mat.subjectId}) محجوب عن وصول الطالب بدون تسجيل دخول`,
        description: 'تحقق من صلاحية مشاركة الملف في Google Drive قبل اعتماده للطلبة.',
        subjectId: mat.subjectId,
        targetTab: 'materials',
        targetEntityId: mat.id,
        assigneeRole: 'owner',
        priority: 'high',
        status: 'open'
      });
    }
  }

  // 5. Draft practice quizzes awaiting review & publish
  for (const qz of (state.practiceQuizzes || [])) {
    if (isSoftDeleted(qz) || qz.semesterId !== activeSemesterId) continue;
    if (qz.status === 'draft') {
      autoTasks.push({
        id: `auto-quiz-draft-${qz.id}`,
        source: 'auto',
        category: 'quiz_draft_pending',
        title: `اختبار تدريبي مسودة بانتظار المراجعة والنشر: «${qz.title}»`,
        description: `المادة: ${qz.subjectId} — عدد الأسئلة: ${(qz.questions || []).length}`,
        subjectId: qz.subjectId,
        targetTab: 'quizzes',
        targetEntityId: qz.id,
        assigneeRole: 'owner',
        priority: 'normal',
        status: 'open'
      });
    }
  }

  return autoTasks;
}

export function getAllAdminTasks(state) {
  const manual = (state.tasks || []).filter(t => !isSoftDeleted(t));
  const auto = computeAutoGapTasks(state);
  return { manual, auto, all: [...auto, ...manual] };
}
