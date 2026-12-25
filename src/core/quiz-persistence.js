// Each public question has its own bounded, allowlisted rules evaluation.
// Answers remain in quizKeys; this module never writes them to question documents.
export const QUIZ_QUESTION_STORAGE = 'questions_v1';

export function quizRevision() {
  return globalThis.crypto?.randomUUID?.() || `r-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function quizMetadata(quiz) {
  const { questions = [], ...metadata } = quiz;
  return {
    ...metadata,
    questionStorage: QUIZ_QUESTION_STORAGE,
    questionCount: questions.length,
    questionRevision: metadata.questionRevision || quizRevision()
  };
}

export function quizWriteOps(quiz) {
  const metadata = quizMetadata(quiz);
  const questionOps = (quiz.questions || []).map((q, index) => ({
    group: `quiz-${quiz.id}`, type: 'set', col: `practiceQuizzes/${quiz.id}/questions`, id: String(index).padStart(3, '0'), merge: false,
    data: {
      id: q.id, prompt: q.prompt, type: q.type,
      options: (q.options || []).map(o => ({ id: o.id, text: o.text })),
      points: q.points, reference: q.reference || '', orderIndex: index,
      revision: metadata.questionRevision
    }
  }));
  return [{ group: `quiz-${quiz.id}`, type: 'set', col: 'practiceQuizzes', id: quiz.id, data: metadata, merge: false }, ...questionOps];
}

export async function hydrateQuizzes(docs, { dbMod, db }) {
  return Promise.all(docs.map(async quiz => {
    if (quiz.questionStorage !== QUIZ_QUESTION_STORAGE) return { ...quiz, questions: [] };
    const questionRef = dbMod.collection(db, `practiceQuizzes/${quiz.id}/questions`);
    const snap = await dbMod.getDocs(dbMod.query(questionRef, dbMod.where('revision', '==', quiz.questionRevision)));
    const questions = snap.docs.map(d => d.data()).sort((a, b) => a.orderIndex - b.orderIndex);
    if (questions.length !== quiz.questionCount) throw new Error('أسئلة الاختبار غير مكتملة؛ أعد المحاولة بعد اكتمال الحفظ.');
    return { ...quiz, questions: questions.map(({ revision, orderIndex, ...q }) => q) };
  }));
}
