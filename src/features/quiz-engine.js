import { getBaghdadParts } from '../core/time.js';

const LOCAL_ATTEMPTS_KEY = 'section_b_practice_quiz_attempts_v1';

/**
 * Always strip any answer-key fields from a student-facing quiz projection (defense-in-depth).
 * Note: True security requires keys NEVER to be written to public `practiceQuizzes` docs in the first place.
 */
export function projectQuizForStudent(quiz) {
  if (!quiz) return null;
  return {
    ...quiz,
    questions: (quiz.questions || []).map(q => {
      const { correctOptionId, modelAnswer, explanation, ...safeQuestion } = q;
      return safeQuestion;
    })
  };
}

/**
 * Grade a practice quiz submission against separated answer keys (`answersByQuestionId`).
 * - NEVER silently falls back to 0 or missing public keys when `answersByQuestionId` is absent/incomplete.
 * - single_choice & true_false: auto-graded accurately against `key.correctOptionId`.
 * - short_text: marked as 'self_review' with `key.modelAnswer` shown (never claims infallible auto-grading!).
 * - Respects quiz.answerVisibility ('after_submit', 'score_only', 'immediate').
 */
export function gradeQuizAttempt(publicQuiz, userAnswers = {}, answersByQuestionId = null) {
  const questions = publicQuiz?.questions || [];
  let earnedPoints = 0;
  let autoGradablePoints = 0;
  let totalPoints = 0;
  let answeredCount = 0;
  let correctCount = 0;
  let incorrectCount = 0;
  let selfReviewCount = 0;
  const unansweredIds = [];

  const showAnswers = publicQuiz.answerVisibility !== 'score_only';
  const hasSeparateKeys = answersByQuestionId && typeof answersByQuestionId === 'object';

  const breakdown = questions.map(q => {
    const pts = Number(q.points) || 1;
    totalPoints += pts;
    const rawAns = userAnswers[q.id];
    const hasAnswer = rawAns !== undefined && rawAns !== null && String(rawAns).trim() !== '';
    if (hasAnswer) answeredCount++;
    else unansweredIds.push(q.id);

    const key = hasSeparateKeys ? answersByQuestionId[q.id] : null;
    if (hasSeparateKeys && !key) {
      throw new Error(`مفاتيح التصحيح غير مكتملة للسؤال (${q.id}).`);
    }
    const sourceKey = hasSeparateKeys ? key : q;

    if (q.type === 'short_text') {
      selfReviewCount++;
      return {
        questionId: q.id,
        type: q.type,
        points: pts,
        userAnswer: hasAnswer ? String(rawAns).trim() : '',
        status: hasAnswer ? 'self_review' : 'unanswered',
        modelAnswer: showAnswers ? (sourceKey.modelAnswer || '') : null,
        explanation: showAnswers ? (sourceKey.explanation || '') : null,
        reference: q.reference || ''
      };
    }

    if (sourceKey.correctOptionId === undefined || sourceKey.correctOptionId === null || sourceKey.correctOptionId === '') {
      throw new Error(`مفتاح الإجابة الصحيحة مفقود للسؤال (${q.id}).`);
    }

    autoGradablePoints += pts;
    const isCorrect = hasAnswer && String(rawAns) === String(sourceKey.correctOptionId);
    if (isCorrect) {
      earnedPoints += pts;
      correctCount++;
    } else if (hasAnswer) {
      incorrectCount++;
    }

    return {
      questionId: q.id,
      type: q.type,
      points: pts,
      earnedPoints: isCorrect ? pts : 0,
      userAnswer: hasAnswer ? String(rawAns) : null,
      status: !hasAnswer ? 'unanswered' : (isCorrect ? 'correct' : 'incorrect'),
      correctOptionId: showAnswers ? sourceKey.correctOptionId : null,
      explanation: showAnswers ? (sourceKey.explanation || '') : null,
      reference: q.reference || ''
    };
  });

  const percentage = autoGradablePoints > 0 ? Math.round((earnedPoints / autoGradablePoints) * 100) : 0;

  return {
    quizId: publicQuiz.id,
    subjectId: publicQuiz.subjectId,
    submittedAt: getBaghdadParts(new Date())?.isoBaghdad || new Date().toISOString(),
    answerVisibility: publicQuiz.answerVisibility,
    gradingMode: publicQuiz.gradingMode || (publicQuiz.answerVisibility === 'score_only' ? 'server_hidden_keys' : 'client_open_key'),
    earnedPoints: Number(earnedPoints.toFixed(2)),
    autoGradablePoints: Number(autoGradablePoints.toFixed(2)),
    totalPoints: Number(totalPoints.toFixed(2)),
    percentage,
    answeredCount,
    totalQuestions: questions.length,
    unansweredIds,
    correctCount,
    incorrectCount,
    selfReviewCount,
    isOfficialGrade: false,
    disclaimer: 'نتيجة تدريبية شخصية محفوظة على جهازك فقط، وليست درجة رسمية أو إثبات هوية طالب.',
    breakdown
  };
}

export function loadLocalQuizAttempts() {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(LOCAL_ATTEMPTS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function saveLocalQuizAttempt(result) {
  try {
    if (typeof localStorage === 'undefined' || !result?.quizId) return;
    const all = loadLocalQuizAttempts();
    all[result.quizId] = {
      earnedPoints: result.earnedPoints,
      autoGradablePoints: result.autoGradablePoints,
      percentage: result.percentage,
      submittedAt: result.submittedAt,
      attemptsCount: (all[result.quizId]?.attemptsCount || 0) + 1
    };
    localStorage.setItem(LOCAL_ATTEMPTS_KEY, JSON.stringify(all));
  } catch {
    // Ignore storage quota errors cleanly
  }
}
