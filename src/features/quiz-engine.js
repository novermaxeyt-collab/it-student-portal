import { getBaghdadParts } from '../core/time.js';

const LOCAL_ATTEMPTS_KEY = 'section_b_practice_quiz_attempts_v1';

/**
 * Strip answer keys from a quiz payload when `hideAnswersBeforeSubmit` is true,
 * ensuring answer keys are not exposed in student-facing client objects before submission.
 */
export function projectQuizForStudent(quiz) {
  if (!quiz) return null;
  const hideKeys = Boolean(quiz.hideAnswersBeforeSubmit || quiz.answerVisibility === 'score_only');
  return {
    ...quiz,
    questions: (quiz.questions || []).map(q => {
      if (hideKeys) {
        const { correctOptionId, modelAnswer, explanation, ...safeQuestion } = q;
        return safeQuestion;
      }
      return { ...q };
    })
  };
}

/**
 * Grade a practice quiz submission.
 * - single_choice & true_false: auto-graded accurately against correctOptionId.
 * - short_text: marked as 'self_review' with modelAnswer shown (never claims infallible auto-grading!).
 * - Respects quiz.answerVisibility ('after_submit', 'score_only', 'immediate').
 */
export function gradeQuizAttempt(fullQuiz, userAnswers = {}) {
  const questions = fullQuiz.questions || [];
  let earnedPoints = 0;
  let autoGradablePoints = 0;
  let totalPoints = 0;
  let answeredCount = 0;
  let correctCount = 0;
  let incorrectCount = 0;
  let selfReviewCount = 0;
  const unansweredIds = [];

  const showAnswers = fullQuiz.answerVisibility !== 'score_only';

  const breakdown = questions.map(q => {
    const pts = Number(q.points) || 1;
    totalPoints += pts;
    const rawAns = userAnswers[q.id];
    const hasAnswer = rawAns !== undefined && rawAns !== null && String(rawAns).trim() !== '';
    if (hasAnswer) answeredCount++;
    else unansweredIds.push(q.id);

    if (q.type === 'short_text') {
      selfReviewCount++;
      return {
        questionId: q.id,
        type: q.type,
        points: pts,
        userAnswer: hasAnswer ? String(rawAns).trim() : '',
        status: hasAnswer ? 'self_review' : 'unanswered',
        modelAnswer: showAnswers ? (q.modelAnswer || '') : null,
        explanation: showAnswers ? (q.explanation || '') : null,
        reference: q.reference || ''
      };
    }

    autoGradablePoints += pts;
    const isCorrect = hasAnswer && String(rawAns) === String(q.correctOptionId);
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
      correctOptionId: showAnswers ? q.correctOptionId : null,
      explanation: showAnswers ? (q.explanation || '') : null,
      reference: q.reference || ''
    };
  });

  const percentage = autoGradablePoints > 0 ? Math.round((earnedPoints / autoGradablePoints) * 100) : 0;

  return {
    quizId: fullQuiz.id,
    subjectId: fullQuiz.subjectId,
    submittedAt: getBaghdadParts(new Date())?.isoBaghdad || new Date().toISOString(),
    answerVisibility: fullQuiz.answerVisibility,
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
