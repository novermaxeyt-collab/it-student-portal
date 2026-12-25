import {
  COURSE_IDS,
  MAX_QUIZ_FILE_BYTES,
  MAX_QUIZ_QUESTIONS,
  MAX_SEMINAR_IMPORT_BYTES,
  MAX_SEMINAR_MEMBERS,
  MIN_SEMINAR_MEMBERS,
  SCHEMA_VERSIONS,
  SEMINAR_STATUSES,
  TOPIC_SOURCES
} from './constants.js';
import { isSoftDeleted } from './rbac.js';
import {
  cleanDisplayName,
  containsDangerousMarkup,
  levenshteinDistance,
  normalizeArabicForComparison,
  sanitizeUrl
} from './sanitize.js';
import { parseValidTimestamp } from './time.js';

/**
 * Recursively scan any imported JSON object for executable/XSS strings.
 */
export function findDangerousFields(obj, path = '') {
  const hits = [];
  if (typeof obj === 'string') {
    if (containsDangerousMarkup(obj)) hits.push(path || 'root');
    return hits;
  }
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => hits.push(...findDangerousFields(v, `${path}[${i}]`)));
  } else if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      hits.push(...findDangerousFields(v, path ? `${path}.${k}` : k));
    }
  }
  return hits;
}

/**
 * Validate a Practice Quiz JSON payload (schemaVersion: "quiz.v1").
 * Returns { ok, errors, warnings, normalizedQuiz, summary }.
 * Never performs partial saves; callers must check `result.ok`.
 */
export function validateQuizImport(rawInput, { existingQuizzes = [], byteLength = null, activeSemesterId = '2026-2027-s1' } = {}) {
  const errors = [];
  const warnings = [];

  if (byteLength !== null && byteLength > MAX_QUIZ_FILE_BYTES) {
    return {
      ok: false,
      errors: [{ path: 'file', message: `حجم ملف الاختبار يتجاوز الحد المسموح (${MAX_QUIZ_FILE_BYTES / 1024} كيلوبايت).` }],
      warnings
    };
  }

  let data = rawInput;
  if (typeof rawInput === 'string') {
    if (new TextEncoder().encode(rawInput).length > MAX_QUIZ_FILE_BYTES) {
      return {
        ok: false,
        errors: [{ path: 'file', message: `حجم ملف الاختبار يتجاوز الحد المسموح (${MAX_QUIZ_FILE_BYTES / 1024} كيلوبايت).` }],
        warnings
      };
    }
    try {
      data = JSON.parse(rawInput);
    } catch (err) {
      return {
        ok: false,
        errors: [{ path: 'json', message: `صيغة JSON غير صالحة: ${err.message}` }],
        warnings
      };
    }
  }

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, errors: [{ path: 'root', message: 'يجب أن يكون جذر ملف الاختبار كائن JSON صالحاً.' }], warnings };
  }

  const dangerous = findDangerousFields(data);
  if (dangerous.length) {
    return {
      ok: false,
      errors: dangerous.map(p => ({ path: p, message: `محتوى نصي غير آمن أو شيفرة قابلة للتنفيذ مرفوضة في الحقل (${p}).` })),
      warnings
    };
  }

  if (data.schemaVersion !== SCHEMA_VERSIONS.QUIZ_IMPORT) {
    errors.push({
      path: 'schemaVersion',
      message: `إصدار المخطط غير مدعوم ("${data.schemaVersion ?? ''}"). الإصدار المطلوب: "${SCHEMA_VERSIONS.QUIZ_IMPORT}".`
    });
  }

  const quizId = cleanDisplayName(data.id);
  if (!quizId || !/^[a-zA-Z0-9_-]{3,80}$/.test(quizId)) {
    errors.push({ path: 'id', message: 'معرّف الاختبار (id) مطلوب ويجب أن يتكون من 3 إلى 80 حرفاً إنجليزياً أو رقماً أو شرطة (- أو _).' });
  }

  const subjectId = cleanDisplayName(data.subjectId).toUpperCase();
  if (!COURSE_IDS.includes(subjectId)) {
    errors.push({
      path: 'subjectId',
      message: `المادة ("${data.subjectId ?? ''}") غير معروفة ضمن مواد شعبة B المعتمدة (${COURSE_IDS.join(', ')}).`
    });
  }

  const title = cleanDisplayName(data.title);
  if (!title || title.length < 3 || title.length > 180) {
    errors.push({ path: 'title', message: 'عنوان الاختبار مطلوب (بين 3 و 180 حرفاً).' });
  }

  const answerMode = data.answerVisibility || 'after_submit';
  if (!['after_submit', 'score_only', 'immediate'].includes(answerMode)) {
    errors.push({ path: 'answerVisibility', message: 'نمط إظهار الإجابات يجب أن يكون: after_submit أو score_only أو immediate.' });
  }

  if (!Array.isArray(data.questions) || data.questions.length === 0) {
    errors.push({ path: 'questions', message: 'يجب أن يحتوي الاختبار على سؤال واحد على الأقل.' });
  } else if (data.questions.length > MAX_QUIZ_QUESTIONS) {
    errors.push({ path: 'questions', message: `عدد الأسئلة (${data.questions.length}) يتجاوز الحد الأقصى (${MAX_QUIZ_QUESTIONS}).` });
  }

  const normalizedQuestions = [];
  const seenQuestionIds = new Set();
  const seenPrompts = new Set();
  let totalPoints = 0;

  if (Array.isArray(data.questions)) {
    data.questions.forEach((q, idx) => {
      const qPath = `questions[${idx}]`;
      if (!q || typeof q !== 'object') {
        errors.push({ path: qPath, message: `السؤال رقم ${idx + 1} غير صالح.` });
        return;
      }

      const qId = cleanDisplayName(q.id);
      if (!qId) {
        errors.push({ path: `${qPath}.id`, message: `السؤال رقم ${idx + 1} يفتقد إلى معرّف ثابت (id).` });
      } else if (seenQuestionIds.has(qId)) {
        errors.push({ path: `${qPath}.id`, message: `معرّف السؤال "${qId}" مكرر في السؤال رقم ${idx + 1}.` });
      } else {
        seenQuestionIds.add(qId);
      }

      const prompt = cleanDisplayName(q.prompt);
      if (!prompt) {
        errors.push({ path: `${qPath}.prompt`, message: `نص السؤال رقم ${idx + 1} فارغ.` });
      } else {
        const normPrompt = normalizeArabicForComparison(prompt);
        if (seenPrompts.has(normPrompt)) {
          errors.push({ path: `${qPath}.prompt`, message: `نص السؤال رقم ${idx + 1} مكرر حرفياً مع سؤال سابق.` });
        }
        seenPrompts.add(normPrompt);
      }

      const type = q.type;
      if (!['single_choice', 'true_false', 'short_text'].includes(type)) {
        errors.push({ path: `${qPath}.type`, message: `نوع السؤال رقم ${idx + 1} ("${type ?? ''}") غير مدعوم. المسموح: single_choice, true_false, short_text.` });
      }

      const points = Number(q.points);
      if (!Number.isFinite(points) || points <= 0 || points > 100) {
        errors.push({ path: `${qPath}.points`, message: `درجة السؤال رقم ${idx + 1} يجب أن تكون رقماً موجباً منطقياً (بين 0.25 و 100).` });
      } else {
        totalPoints += points;
      }

      let normalizedOptions = [];
      let correctOptionId = null;
      let modelAnswer = '';

      if (type === 'single_choice' || type === 'true_false') {
        let rawOptions = q.options;
        if (type === 'true_false' && (!Array.isArray(rawOptions) || rawOptions.length === 0)) {
          rawOptions = [
            { id: 'true', text: 'صح' },
            { id: 'false', text: 'خطأ' }
          ];
        }
        if (!Array.isArray(rawOptions) || rawOptions.length < 2 || rawOptions.length > 10) {
          errors.push({ path: `${qPath}.options`, message: `السؤال رقم ${idx + 1} يحتاج إلى خيارين على الأقل.` });
        } else {
          if (type === 'true_false' && rawOptions.length !== 2) {
            errors.push({ path: `${qPath}.options`, message: `سؤال صح/خطأ رقم ${idx + 1} يجب أن يحتوي على خيارين بالضبط.` });
          }
          const optIds = new Set();
          const optTexts = new Set();
          rawOptions.forEach((opt, oi) => {
            const oId = cleanDisplayName(opt?.id);
            const oText = cleanDisplayName(opt?.text);
            if (!oId || !oText) {
              errors.push({ path: `${qPath}.options[${oi}]`, message: `الخيار ${oi + 1} في السؤال ${idx + 1} يفتقد إلى id أو text.` });
              return;
            }
            if (optIds.has(oId)) {
              errors.push({ path: `${qPath}.options[${oi}].id`, message: `معرّف الخيار "${oId}" مكرر في السؤال ${idx + 1}.` });
            }
            const normOpt = normalizeArabicForComparison(oText);
            if (optTexts.has(normOpt)) {
              errors.push({ path: `${qPath}.options[${oi}].text`, message: `نص الخيار "${oText}" مكرر في السؤال ${idx + 1}.` });
            }
            optIds.add(oId);
            optTexts.add(normOpt);
            normalizedOptions.push({ id: oId, text: oText });
          });

          correctOptionId = cleanDisplayName(q.correctOptionId);
          if (!correctOptionId || !optIds.has(correctOptionId)) {
            errors.push({
              path: `${qPath}.correctOptionId`,
              message: `الإجابة الصحيحة ("${q.correctOptionId ?? ''}") في السؤال ${idx + 1} لا تشير إلى خيار موجود.`
            });
          }
        }
      } else if (type === 'short_text') {
        modelAnswer = cleanDisplayName(q.modelAnswer || q.sampleAnswer || '');
        if (!modelAnswer) {
          warnings.push({ path: `${qPath}.modelAnswer`, message: `السؤال النصي رقم ${idx + 1} لا يحتوي إجابة نموذجية للمراجعة الذاتية.` });
        }
      }

      normalizedQuestions.push({
        id: qId,
        prompt,
        type,
        options: normalizedOptions,
        correctOptionId,
        modelAnswer,
        points: Number.isFinite(points) ? points : 1,
        explanation: cleanDisplayName(q.explanation || ''),
        reference: cleanDisplayName(q.reference || '')
      });
    });
  }

  const existingMatch = existingQuizzes.find(q => q.id === quizId && !isSoftDeleted(q)) || null;
  if (existingMatch) {
    warnings.push({
      path: 'id',
      message: `يوجد اختبار بنفس المعرّف ("${quizId}") — اختر بوضوح بين تحديث الاختبار الموجود أو إنشاء اختبار جديد بمعرّف مختلف.`
    });
  }

  if (errors.length > 0) {
    return { ok: false, errors, warnings, existingMatch };
  }

  const normalizedQuiz = {
    schemaVersion: SCHEMA_VERSIONS.QUIZ_IMPORT,
    id: quizId,
    subjectId,
    semesterId: cleanDisplayName(data.semesterId) || activeSemesterId,
    title,
    description: cleanDisplayName(data.description || ''),
    instructions: cleanDisplayName(data.instructions || 'اختر الإجابة الصحيحة لكل سؤال، ثم اضغط تسليم لعرض النتيجة التدريبية.'),
    sourceAttribution: cleanDisplayName(data.sourceAttribution || ''),
    answerVisibility: answerMode,
    hideAnswersBeforeSubmit: answerMode === 'score_only' || Boolean(data.hideAnswersBeforeSubmit),
    gradingMode: (answerMode === 'score_only' || Boolean(data.hideAnswersBeforeSubmit)) ? 'server_hidden_keys' : 'client_open_key',
    status: 'draft', // Always imported as draft for review before 1-click publish
    isDeleted: false,
    questions: normalizedQuestions,
    totalPoints: Number(totalPoints.toFixed(2))
  };

  return {
    ok: true,
    errors: [],
    warnings,
    existingMatch,
    normalizedQuiz,
    summary: {
      id: quizId,
      subjectId,
      title,
      questionCount: normalizedQuestions.length,
      totalPoints: normalizedQuiz.totalPoints,
      autoGradedCount: normalizedQuestions.filter(q => q.type !== 'short_text').length,
      selfReviewCount: normalizedQuestions.filter(q => q.type === 'short_text').length
    }
  };
}

/**
 * Split a validated quiz payload into:
 *  - publicQuiz: safe for Firestore `practiceQuizzes/{id}` (ZERO answer keys inside questions!)
 *  - quizKeyDoc: private for Firestore `quizKeys/{id}` (and `practiceQuizOpenKeys/{id}` only when opted in)
 */
export function splitQuizPublicAndKeys(normalizedQuiz) {
  const isHidden = normalizedQuiz.answerVisibility === 'score_only' || Boolean(normalizedQuiz.hideAnswersBeforeSubmit);
  const gradingMode = isHidden ? 'server_hidden_keys' : 'client_open_key';
  const answersByQuestionId = {};
  const publicQuestions = (normalizedQuiz.questions || []).map(q => {
    answersByQuestionId[q.id] = {
      correctOptionId: q.correctOptionId ?? null,
      modelAnswer: q.modelAnswer ?? '',
      explanation: q.explanation ?? ''
    };
    return {
      id: q.id,
      prompt: q.prompt,
      type: q.type,
      options: Array.isArray(q.options) ? q.options.map(o => ({ id: o.id, text: o.text })) : [],
      points: Number(q.points) || 1,
      reference: q.reference || ''
    };
  });

  const { answersByQuestionId: _a, answerKeys: _b, ...baseQuiz } = normalizedQuiz;
  const publicQuiz = {
    ...baseQuiz,
    gradingMode,
    keysSeparated: true,
    isDeleted: Boolean(normalizedQuiz.isDeleted),
    questions: publicQuestions
  };

  const quizKeyDoc = {
    quizId: normalizedQuiz.id,
    subjectId: normalizedQuiz.subjectId,
    semesterId: normalizedQuiz.semesterId,
    answerVisibility: normalizedQuiz.answerVisibility,
    gradingMode,
    isDeleted: Boolean(normalizedQuiz.isDeleted),
    answersByQuestionId
  };

  return { publicQuiz, quizKeyDoc };
}

/**
 * Parse a simple RFC-4180 compatible UTF-8 CSV (handles BOM and quoted fields).
 */
export function parseCsvRows(csvText) {
  const clean = String(csvText ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field);
        field = '';
      } else if (ch === '\r' && next === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
        i++;
      } else if (ch === '\n' || ch === '\r') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter(r => r.some(cell => String(cell).trim() !== ''));
}

/**
 * Convert CSV seminar table into the canonical seminars.v1 payload structure before validation.
 * Supported columns: subjectId, groupId, groupNumber, member1, member2, member3, member4, member5(rejected!),
 * topic, topicSource, turnOrder, scheduledDateISO, status, attachmentUrl, attachmentTitle, notes
 */
export function csvToSeminarsPayload(csvText, { expectedSubjectId = '', activeSemesterId = '2026-2027-s1' } = {}) {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) {
    return { ok: false, errors: [{ row: 1, message: 'ملف CSV فارغ أو لا يحتوي صفوف بيانات بعد الترويسة.' }] };
  }
  const headers = rows[0].map(h => cleanDisplayName(h));
  const groups = [];
  for (let r = 1; r < rows.length; r++) {
    const cols = rows[r];
    const rec = {};
    headers.forEach((h, idx) => { rec[h] = cols[idx] ?? ''; });

    const members = [];
    for (let m = 1; m <= 6; m++) {
      const val = cleanDisplayName(rec[`member${m}`] || rec[`عضو${m}`] || '');
      if (val) members.push(val);
    }
    if (!members.length && rec.members) {
      String(rec.members).split(/[;|؛]/).map(cleanDisplayName).filter(Boolean).forEach(x => members.push(x));
    }

    const attachments = [];
    const attUrl = cleanDisplayName(rec.attachmentUrl || '');
    if (attUrl) {
      attachments.push({
        id: `att-csv-${r}`,
        title: cleanDisplayName(rec.attachmentTitle || 'مرفق المجموعة'),
        url: attUrl,
        source: attUrl.includes('drive.google.com') ? 'drive' : 'link'
      });
    }

    groups.push({
      _rowNumber: r + 1,
      id: cleanDisplayName(rec.id || rec.groupId || ''),
      subjectId: cleanDisplayName(rec.subjectId || expectedSubjectId).toUpperCase(),
      groupNumber: Number(rec.groupNumber || r),
      members,
      topic: cleanDisplayName(rec.topic || ''),
      topicSource: cleanDisplayName(rec.topicSource || 'instructor_assigned'),
      turnOrder: rec.turnOrder !== '' && rec.turnOrder !== undefined ? Number(rec.turnOrder) : Number(rec.groupNumber || r),
      scheduledDateISO: cleanDisplayName(rec.scheduledDateISO || '') || null,
      status: cleanDisplayName(rec.status || (rec.scheduledDateISO ? 'scheduled' : 'unscheduled')),
      notes: cleanDisplayName(rec.notes || ''),
      attachments
    });
  }

  return {
    ok: true,
    payload: {
      schemaVersion: SCHEMA_VERSIONS.SEMINARS_IMPORT,
      subjectId: expectedSubjectId ? expectedSubjectId.toUpperCase() : (groups[0]?.subjectId || ''),
      semesterId: activeSemesterId,
      groups
    }
  };
}

/**
 * Validate Seminar Groups import (JSON v1 or converted CSV) against strict rules:
 * - 1..4 members max (5th strictly rejected)
 * - No course mixing
 * - Duplicate student detection within same group or across active groups of same course & semester
 * - Similar-name warning (Levenshtein <= 2) without auto-merging
 * - Safe URL validation & zero private contact fields
 * - Preview of additions vs updates (idempotent re-import by id or subjectId+semesterId+groupNumber)
 */
export function validateSeminarImport(rawInput, {
  format = 'json',
  targetSubjectId = '',
  existingGroups = [],
  activeSemesterId = '2026-2027-s1',
  byteLength = null
} = {}) {
  const errors = [];
  const warnings = [];

  if (byteLength !== null && byteLength > MAX_SEMINAR_IMPORT_BYTES) {
    return {
      ok: false,
      errors: [{ row: 0, message: `حجم ملف الاستيراد يتجاوز الحد المسموح (${MAX_SEMINAR_IMPORT_BYTES / 1024} كيلوبايت).` }],
      warnings
    };
  }

  let data = rawInput;
  if (format === 'csv' && typeof rawInput === 'string') {
    if (new TextEncoder().encode(rawInput).length > MAX_SEMINAR_IMPORT_BYTES) {
      return { ok: false, errors: [{ row: 0, message: 'حجم ملف CSV يتجاوز الحد المسموح.' }], warnings };
    }
    const conv = csvToSeminarsPayload(rawInput, { expectedSubjectId: targetSubjectId, activeSemesterId });
    if (!conv.ok) return { ok: false, errors: conv.errors, warnings };
    data = conv.payload;
  } else if (typeof rawInput === 'string') {
    if (new TextEncoder().encode(rawInput).length > MAX_SEMINAR_IMPORT_BYTES) {
      return { ok: false, errors: [{ row: 0, message: 'حجم ملف JSON يتجاوز الحد المسموح.' }], warnings };
    }
    try {
      data = JSON.parse(rawInput);
    } catch (err) {
      return { ok: false, errors: [{ row: 0, message: `صيغة JSON غير صالحة: ${err.message}` }], warnings };
    }
  }

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, errors: [{ row: 0, message: 'ملف السمنرات غير صالح.' }], warnings };
  }

  const dangerous = findDangerousFields(data);
  if (dangerous.length) {
    return {
      ok: false,
      errors: dangerous.map(p => ({ row: 0, path: p, message: `محتوى غير آمن مرفوض في (${p}).` })),
      warnings
    };
  }

  if (data.schemaVersion !== SCHEMA_VERSIONS.SEMINARS_IMPORT) {
    errors.push({ row: 0, path: 'schemaVersion', message: `إصدار المخطط غير مدعوم. المطلوب: "${SCHEMA_VERSIONS.SEMINARS_IMPORT}".` });
  }

  const declaredSubject = cleanDisplayName(targetSubjectId || data.subjectId).toUpperCase();
  if (!COURSE_IDS.includes(declaredSubject)) {
    errors.push({ row: 0, path: 'subjectId', message: `المادة المستهدفة ("${declaredSubject}") غير معروفة ضمن مواد شعبة B.` });
  }

  const semesterId = cleanDisplayName(data.semesterId) || activeSemesterId;
  if (!Array.isArray(data.groups) || data.groups.length === 0) {
    errors.push({ row: 0, path: 'groups', message: 'الملف لا يحتوي أي مجموعات سمنار.' });
    return { ok: false, errors, warnings };
  }

  const seenGroupIds = new Set();
  const seenGroupNumbers = new Set();
  const activeMembersInCourse = new Map(); // normalizedName -> { displayName, groupRef }
  const normalizedGroups = [];
  const additions = [];
  const updates = [];

  // Map existing groups for the same course & semester to detect updates & duplicates
  const existingSameCourse = existingGroups.filter(g => !isSoftDeleted(g) && g.subjectId === declaredSubject && g.semesterId === semesterId);

  // Build map of students in existing groups that are NOT being replaced by this import
  const incomingKeys = new Set(data.groups.map((g, i) => cleanDisplayName(g.id) || `${declaredSubject}:${semesterId}:G${Number(g.groupNumber || i + 1)}`));
  for (const eg of existingSameCourse) {
    if (eg.status === 'cancelled') continue;
    const keyById = eg.id;
    const keyByNum = `${eg.subjectId}:${eg.semesterId}:G${eg.groupNumber}`;
    if (incomingKeys.has(keyById) || incomingKeys.has(keyByNum)) continue;
    for (const member of (eg.members || [])) {
      const norm = normalizeArabicForComparison(member);
      if (norm) activeMembersInCourse.set(norm, { displayName: member, groupRef: `المجموعة الموجودة #${eg.groupNumber}` });
    }
  }

  data.groups.forEach((g, idx) => {
    const rowNum = g._rowNumber || idx + 1;
    const rowSubject = cleanDisplayName(g.subjectId || declaredSubject).toUpperCase();
    if (rowSubject !== declaredSubject) {
      errors.push({
        row: rowNum,
        message: `السطر/المجموعة ${rowNum}: خلط مواد غير مسموح (المتوقع ${declaredSubject}، وُجد ${rowSubject}).`
      });
    }

    const groupNumber = Number(g.groupNumber);
    if (!Number.isInteger(groupNumber) || groupNumber < 1 || groupNumber > 200) {
      errors.push({ row: rowNum, message: `المجموعة ${rowNum}: رقم المجموعة يجب أن يكون عدداً صحيحاً موجباً.` });
    } else if (seenGroupNumbers.has(groupNumber)) {
      errors.push({ row: rowNum, message: `المجموعة ${rowNum}: رقم المجموعة (${groupNumber}) مكرر داخل نفس الملف.` });
    } else {
      seenGroupNumbers.add(groupNumber);
    }

    const stableId = cleanDisplayName(g.id) || `sem-${declaredSubject.toLowerCase()}-${semesterId}-g${groupNumber}`;
    if (seenGroupIds.has(stableId)) {
      errors.push({ row: rowNum, message: `المجموعة ${rowNum}: المعرّف (${stableId}) مكرر داخل الملف.` });
    } else {
      seenGroupIds.add(stableId);
    }

    // Strict 1..4 string-only members check (reject nested objects/arrays & contact PII)
    const rawMembers = Array.isArray(g.members) ? g.members : [];
    const nonStringMember = rawMembers.find(m => typeof m !== 'string');
    if (nonStringMember !== undefined) {
      errors.push({ row: rowNum, message: `المجموعة #${groupNumber || rowNum}: يُشترط أن تكون أسماء الأعضاء نصوصاً بسيطة فقط (مرفوض تمرير كائنات أو بيانات اتصال متداخلة).` });
    }
    const members = rawMembers.filter(m => typeof m === 'string').map(cleanDisplayName).filter(Boolean);
    if (members.length < MIN_SEMINAR_MEMBERS) {
      errors.push({ row: rowNum, message: `المجموعة #${groupNumber || rowNum}: يجب أن تضم طالباً واحداً على الأقل.` });
    } else if (members.length > MAX_SEMINAR_MEMBERS) {
      errors.push({
        row: rowNum,
        message: `المجموعة #${groupNumber || rowNum}: تحتوي ${members.length} طلاب، والحد الأقصى المسموح هو ${MAX_SEMINAR_MEMBERS} طلاب فقط (ممنوع إضافة خامس).`
      });
    }

    // Duplicate student within same group OR across active groups of same course & semester
    const seenInGroup = new Set();
    const status = Object.keys(SEMINAR_STATUSES).includes(g.status) ? g.status : (g.scheduledDateISO ? 'scheduled' : 'unscheduled');
    members.forEach((mName) => {
      // Reject private PII leaked into member names (emails / Iraqi phone numbers)
      if (/@/.test(mName) || /07\d{8,9}/.test(mName) || /\+964\d{9,10}/.test(mName)) {
        errors.push({ row: rowNum, message: `المجموعة #${groupNumber || rowNum}: يُمنع إدراج إيميلات أو أرقام هواتف في أسماء العرض (${mName}).` });
      }
      const norm = normalizeArabicForComparison(mName);
      if (seenInGroup.has(norm)) {
        errors.push({ row: rowNum, message: `المجموعة #${groupNumber || rowNum}: تكرار اسم الطالب «${mName}» داخل نفس المجموعة.` });
      } else {
        seenInGroup.add(norm);
      }

      if (status !== 'cancelled') {
        if (activeMembersInCourse.has(norm)) {
          const prev = activeMembersInCourse.get(norm);
          errors.push({
            row: rowNum,
            message: `الطالب «${mName}» مكرر في مجموعتين نشطتين لنفس المادة (${declaredSubject}): ${prev.groupRef} والمجموعة #${groupNumber}.`
          });
        } else {
          // Check similar names (Levenshtein 1..2) -> warning only, NEVER auto-merge!
          for (const [existingNorm, info] of activeMembersInCourse.entries()) {
            if (existingNorm !== norm && Math.abs(existingNorm.length - norm.length) <= 2) {
              const dist = levenshteinDistance(existingNorm, norm);
              if (dist > 0 && dist <= 2 && existingNorm.length >= 5) {
                warnings.push({
                  row: rowNum,
                  message: `تنبيه تشابه أسماء (للمراجعة فقط دون دمج تلقائي): «${mName}» في المجموعة #${groupNumber} يشبه «${info.displayName}» في ${info.groupRef}.`
                });
              }
            }
          }
          activeMembersInCourse.set(norm, { displayName: mName, groupRef: `المجموعة #${groupNumber}` });
        }
      }
    });

    const topicSource = Object.keys(TOPIC_SOURCES).includes(g.topicSource) ? g.topicSource : 'instructor_assigned';
    const turnOrder = Number.isInteger(Number(g.turnOrder)) && Number(g.turnOrder) > 0 ? Number(g.turnOrder) : groupNumber;

    let scheduledDateISO = null;
    if (g.scheduledDateISO) {
      const ts = parseValidTimestamp(g.scheduledDateISO);
      if (ts === null) {
        errors.push({ row: rowNum, message: `المجموعة #${groupNumber || rowNum}: صيغة التاريخ (${g.scheduledDateISO}) غير صالحة.` });
      } else {
        scheduledDateISO = g.scheduledDateISO;
      }
    }

    const attachments = [];
    if (Array.isArray(g.attachments)) {
      g.attachments.forEach((att, ai) => {
        const cleanUrl = sanitizeUrl(att?.url);
        if (!cleanUrl) {
          errors.push({ row: rowNum, message: `المجموعة #${groupNumber || rowNum}: رابط المرفق رقم ${ai + 1} غير صالح أو غير آمن.` });
        } else {
          attachments.push({
            id: cleanDisplayName(att.id) || `att-${stableId}-${ai + 1}`,
            title: cleanDisplayName(att.title) || 'مرفق المجموعة',
            url: cleanUrl,
            source: att.source === 'storage' ? 'storage' : (cleanUrl.includes('drive.google.com') ? 'drive' : 'link')
          });
        }
      });
    }

    const existingMatch = existingSameCourse.find(eg => eg.id === stableId || eg.groupNumber === groupNumber) || null;
    const normalized = {
      id: existingMatch ? existingMatch.id : stableId,
      subjectId: declaredSubject,
      semesterId,
      groupNumber,
      members,
      topic: cleanDisplayName(g.topic || ''),
      topicSource,
      turnOrder,
      scheduledDateISO,
      previousDateISO: existingMatch ? existingMatch.previousDateISO || null : null,
      postponementReason: existingMatch ? existingMatch.postponementReason || '' : '',
      status,
      notes: cleanDisplayName(g.notes || ''),
      attachments,
      publishStatus: 'published',
      isDeleted: false
    };

    normalizedGroups.push(normalized);
    if (existingMatch) updates.push({ before: existingMatch, after: normalized });
    else additions.push(normalized);
  });

  if (errors.length > 0) {
    return { ok: false, errors, warnings, additions: [], updates: [] };
  }

  return {
    ok: true,
    errors: [],
    warnings,
    subjectId: declaredSubject,
    semesterId,
    normalizedGroups,
    additions,
    updates,
    summary: {
      total: normalizedGroups.length,
      additionsCount: additions.length,
      updatesCount: updates.length,
      warningsCount: warnings.length
    }
  };
}

/**
 * Validate a single Seminar Group create/edit payload (used by UI editor AND trusted store/backend).
 */
export function validateSingleSeminarGroup(group, { existingGroups = [] } = {}) {
  const errors = [];
  if (!COURSE_IDS.includes(group.subjectId)) {
    errors.push('المادة المختارة غير صالحة.');
  }
  const rawMembers = Array.isArray(group.members) ? group.members : [];
  if (rawMembers.some(m => typeof m !== 'string')) {
    errors.push('يُشترط أن تكون أسماء الأعضاء نصوصاً بسيطة فقط بدون كائنات متداخلة.');
  }
  const members = rawMembers.filter(m => typeof m === 'string').map(cleanDisplayName).filter(Boolean);
  if (members.length < MIN_SEMINAR_MEMBERS) {
    errors.push('يجب إضافة طالب واحد على الأقل في المجموعة.');
  }
  if (members.length > MAX_SEMINAR_MEMBERS) {
    errors.push(`لا يمكن إضافة أكثر من ${MAX_SEMINAR_MEMBERS} طلاب في المجموعة الواحدة.`);
  }
  const seen = new Set();
  for (const m of members) {
    if (/@/.test(m) || /07\d{8,9}/.test(m) || /\+964\d{9,10}/.test(m)) {
      errors.push(`يُمنع إدراج بريد إلكتروني أو رقم هاتف ضمن اسم الطالب (${m}).`);
    }
    const norm = normalizeArabicForComparison(m);
    if (seen.has(norm)) errors.push(`الطالب «${m}» مكرر داخل نفس المجموعة.`);
    seen.add(norm);

    if (group.status !== 'cancelled') {
      const clash = existingGroups.find(eg =>
        !isSoftDeleted(eg) &&
        eg.id !== group.id &&
        eg.subjectId === group.subjectId &&
        eg.semesterId === group.semesterId &&
        eg.status !== 'cancelled' &&
        (eg.members || []).some(em => normalizeArabicForComparison(em) === norm)
      );
      if (clash) {
        errors.push(`الطالب «${m}» مسجّل مسبقاً في المجموعة #${clash.groupNumber} لنفس المادة والفصل.`);
      }
    }
  }
  if (group.scheduledDateISO && parseValidTimestamp(group.scheduledDateISO) === null) {
    errors.push('صيغة تاريخ السمنار غير صالحة.');
  }
  if (findDangerousFields(group).length > 0) {
    errors.push('يحتوي النموذج على نصوص غير آمنة.');
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Validate a Portal Backup JSON file before applying restore.
 */
export function validateBackupPayload(rawInput) {
  const errors = [];
  let data = rawInput;
  if (typeof rawInput === 'string') {
    try {
      data = JSON.parse(rawInput);
    } catch (err) {
      return { ok: false, errors: [`ملف النسخة الاحتياطية ليس JSON صالحاً: ${err.message}`] };
    }
  }
  if (!data || typeof data !== 'object') {
    return { ok: false, errors: ['بنية النسخة الاحتياطية غير صالحة.'] };
  }
  if (data.schemaVersion !== SCHEMA_VERSIONS.PORTAL_BACKUP) {
    errors.push(`إصدار النسخة الاحتياطية غير متوافق (${data.schemaVersion ?? 'غير محدد'}). المطلوب: ${SCHEMA_VERSIONS.PORTAL_BACKUP}.`);
  }
  if (data.section && data.section !== 'B') {
    errors.push('النسخة الاحتياطية لا تخص شعبة B.');
  }
  const requiredArrays = ['courses', 'schedule', 'materials', 'mathHomeworks', 'announcements', 'examAnnouncements', 'practiceQuizzes', 'seminars', 'tasks', 'semesters'];
  for (const key of requiredArrays) {
    if (!Array.isArray(data.data?.[key])) {
      errors.push(`الحقل المطلوب (data.${key}) مفقود أو غير صالح.`);
    }
  }
  if (findDangerousFields(data).length > 0) {
    errors.push('تم رفض النسخة الاحتياطية لاحتوائها على شيفرة أو نصوص ضارة.');
  }
  // Check seminar 4-member invariant, string-only members & zero PII in backup
  if (Array.isArray(data.data?.seminars)) {
    for (const g of data.data.seminars) {
      if (!Array.isArray(g.members) || g.members.length < MIN_SEMINAR_MEMBERS || g.members.length > MAX_SEMINAR_MEMBERS) {
        errors.push(`المجموعة #${g.groupNumber} داخل النسخة الاحتياطية تخالف شرط العدد (1 إلى ${MAX_SEMINAR_MEMBERS}).`);
      } else if (g.members.some(m => typeof m !== 'string' || /@/.test(m) || /07\d{8,9}/.test(m) || /\+964\d{9,10}/.test(m))) {
        errors.push(`المجموعة #${g.groupNumber} داخل النسخة الاحتياطية تحتوي عضواً غير صالح أو بيانات اتصال خاصة.`);
      }
    }
  }
  // Check semester & course relational integrity
  const semIds = new Set((data.data?.semesters || []).map(s => s?.id).filter(Boolean));
  if (!data.data?.portalSettings?.activeSemesterId || !semIds.has(data.data.portalSettings.activeSemesterId)) {
    errors.push('الفصل النشط في إعدادات النسخة الاحتياطية (activeSemesterId) غير موجود ضمن data.semesters.');
  }
  const courseIds = new Set((data.data?.courses || []).map(c => c?.id).filter(Boolean));
  for (const cid of COURSE_IDS) {
    if (!courseIds.has(cid)) {
      errors.push(`المادة الأساسية (${cid}) مفقودة من data.courses في النسخة الاحتياطية.`);
    }
  }
  for (const col of ['materials', 'examAnnouncements', 'practiceQuizzes', 'seminars', 'schedule']) {
    for (const item of (data.data?.[col] || [])) {
      if (item?.subjectId && !COURSE_IDS.includes(item.subjectId)) {
        errors.push(`عنصر في (${col}) يشير لمادة غير معروفة (${item.subjectId}).`);
      }
      if (item?.semesterId && !semIds.has(item.semesterId)) {
        errors.push(`عنصر في (${col}) يشير لفصل غير موجود (${item.semesterId}).`);
      }
    }
  }
  for (const hw of (data.data?.mathHomeworks || [])) {
    if (hw?.subjectId && hw.subjectId !== 'MT101') {
      errors.push(`واجب رياضيات في النسخة الاحتياطية يشير لمادة غير MT101 (${hw.subjectId}).`);
    }
    if (hw?.semesterId && !semIds.has(hw.semesterId)) {
      errors.push(`واجب رياضيات يشير لفصل غير موجود (${hw.semesterId}).`);
    }
  }
  if (data.data?.quizKeys !== undefined && (typeof data.data.quizKeys !== 'object' || Array.isArray(data.data.quizKeys) || data.data.quizKeys === null)) {
    errors.push('الحقل (data.quizKeys) يجب أن يكون كائناً صالحاً.');
  }
  if (errors.length > 0) return { ok: false, errors };

  const counts = {};
  for (const key of requiredArrays) counts[key] = data.data[key].length;
  return {
    ok: true,
    errors: [],
    backup: data,
    summary: {
      exportedAt: data.exportedAt || 'غير محدد',
      exportedBy: data.exportedBy || 'غير محدد',
      counts,
      attachmentManifestCount: Array.isArray(data.attachmentManifest) ? data.attachmentManifest.length : 0
    }
  };
}
