import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { COURSE_IDS, SECTION_B_SCHEDULE_BASELINE } from '../src/core/constants.js';
import { assertRoleMutationAllowed, hasPermission, ROLES } from '../src/core/rbac.js';
import { hasPdfMagicBytes, sanitizeUrl, stripPrivateContactFields, validateUploadFile } from '../src/core/sanitize.js';
import { PortalStore } from '../src/core/store.js';
import { baghdadLocalInputToISO, classifyDateRelative, getBaghdadParts, parseValidTimestamp } from '../src/core/time.js';
import { validateQuizImport, validateSeminarImport } from '../src/core/validators.js';
import { partitionExamAnnouncements } from '../src/features/announcements-exams.js';
import { findAttachmentReferences } from '../src/features/backup-archive.js';
import { buildMathBookletHtml, renderMathSafeHtml, selectMathHomeworksForBooklet } from '../src/features/math-pdf.js';
import { gradeQuizAttempt, projectQuizForStudent } from '../src/features/quiz-engine.js';
import { listPublicSeminars } from '../src/features/seminar-engine.js';
import { computeAutoGapTasks } from '../src/features/tasks-engine.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeFreshStore() {
  return new PortalStore({ firebaseConfig: null, storageBackend: null });
}

// ============================================================================
// 1. IDENTITY, RBAC, ANTI-ESCALATION & SECTION B ISOLATION
// ============================================================================
test('1.1 Unauthenticated visitor sees ONLY published Section B data (no drafts/admins/logs/trash)', async () => {
  const store = makeFreshStore();
  await store.login({ localAccountId: 'uid-owner-mohsen' });
  await store.saveMaterial({ subjectId: 'PF101', title: 'مسودة سرية', url: 'https://drive.google.com/file/d/abc/view', status: 'draft' });
  await store.logout();

  const pub = store.getPublicState();
  assert.equal(pub.section, 'B');
  assert.equal(pub.admins, undefined);
  assert.equal(pub.activityLog, undefined);
  assert.equal(pub.tasks, undefined);
  assert.equal(pub.trash, undefined);
  assert.ok(!pub.materials.some(m => m.title === 'مسودة سرية'), 'Draft must not leak to public state');

  await assert.rejects(
    () => store.saveAnnouncement({ title: 'اختراق', body: 'محاولة غير مصرح بها' }),
    /تسجيل الدخول/
  );
});

test('1.2 RBAC: Rep & Assistant obey granted/revoked permissions and CANNOT escalate or touch Owner', async () => {
  const store = makeFreshStore();
  // Assistant by default lacks manageQuizzes & importAndPublish & editSchedule
  await store.login({ localAccountId: 'uid-assistant-section-b' });
  assert.equal(hasPermission(store.currentAdmin, 'manageContent'), true);
  assert.equal(hasPermission(store.currentAdmin, 'editSchedule'), false);
  assert.equal(hasPermission(store.currentAdmin, 'manageAccounts'), false);
  assert.equal(hasPermission(store.currentAdmin, 'backupAndRestore'), false);

  await assert.rejects(() => store.updateAdminAccount('uid-assistant-section-b', { role: ROLES.OWNER }), /صلاحية/);
  await assert.rejects(() => store.updateAdminAccount('uid-owner-mohsen', { active: false }), /صلاحية/);
  await assert.rejects(() => store.saveScheduleSlot({ id: 'sch-5', subjectId: 'AP101', day: 2, start: '14:30', end: '16:30', timeLabel: '02:30 - 04:30 م', room: 'Lab 99' }), /صلاحية/);
  assert.throws(() => store.exportBackup(), /صلاحية/);

  // Owner revokes assistant's manageContent & disables account -> instant block
  await store.login({ localAccountId: 'uid-owner-mohsen' });
  const ownerSelfDemote = assertRoleMutationAllowed(store.currentAdmin, store.currentAdmin, { role: ROLES.REP });
  assert.equal(ownerSelfDemote.ok, false);
  await store.updateAdminAccount('uid-assistant-section-b', { active: false });
  await store.logout();

  await assert.rejects(() => store.login({ localAccountId: 'uid-assistant-section-b' }), /تعطيل/);
});

test('1.3 Section A isolated archive preserved & Section B has zero Section A records', () => {
  const isoA = JSON.parse(fs.readFileSync(path.join(ROOT, 'backups/section-a-isolated-archive.json'), 'utf8'));
  assert.equal(isoA.isolatedSectionA.schedule.length, 6);
  assert.ok(fs.existsSync(path.join(ROOT, 'backups/pre-migration-original/index.html')));

  const store = makeFreshStore();
  const pub = store.getPublicState();
  assert.equal(pub.courses.length, 6);
  assert.deepEqual(pub.courses.map(c => c.id), COURSE_IDS);
  assert.equal(pub.portalSettings.footerText, 'بإدارة محسن');
  // Verify Dr. Qahtan Group A seminar file was NOT imported into Section B seminars
  assert.equal(pub.seminars.length, 0);
});

test('1.4 Firestore & Storage security rules enforce core invariants', () => {
  const fsRules = fs.readFileSync(path.join(ROOT, 'firebase/firestore.rules'), 'utf8');
  const stRules = fs.readFileSync(path.join(ROOT, 'firebase/storage.rules'), 'utf8');
  assert.match(fsRules, /members\.size\(\) <= 4/);
  assert.match(fsRules, /match \/admins\/\{uid\}[\s\S]*allow create: if false/);
  assert.match(fsRules, /resource\.data\.role != 'owner'/);
  assert.match(fsRules, /match \/quizKeys\/\{quizId\}[\s\S]*allow read: if isActiveAdmin\(\)/);
  assert.match(fsRules, /resource\.data\.status == 'published'/);
  assert.match(stRules, /20 \* 1024 \* 1024/);
  assert.match(stRules, /application\/pdf/);
});

// ============================================================================
// 2. SCHEDULE INVARIANCE & BAGHDAD TIME / EXAM ANNOUNCEMENTS
// ============================================================================
test('2.1 Section B schedule matches verified baseline & Drive PDF 100% identically', () => {
  const baseline = JSON.parse(fs.readFileSync(path.join(ROOT, 'backups/section-b-schedule-baseline.json'), 'utf8'));
  const store = makeFreshStore();
  const actual = store.getPublicState().schedule;
  assert.equal(actual.length, baseline.slots.length);
  for (const exp of baseline.slots) {
    const match = actual.find(s => s.id === exp.id);
    assert.ok(match, `Missing slot ${exp.id}`);
    assert.equal(match.subjectId, exp.subjectId);
    assert.equal(match.day, exp.day);
    assert.equal(match.start, exp.start);
    assert.equal(match.end, exp.end);
    assert.equal(match.room, exp.room);
  }
  assert.equal(SECTION_B_SCHEDULE_BASELINE.length, 6);
});

test('2.2 Baghdad timezone midnight boundary, past vs upcoming, missing date, postponement & cancellation', async () => {
  // 2026-12-24T21:30:00Z is 2026-12-25 00:30:00 in Asia/Baghdad (+03:00, Friday dayIndex=5)
  const parts = getBaghdadParts(new Date('2026-12-24T21:30:00Z'));
  assert.equal(parts.dateKey, '2026-12-25');
  assert.equal(parts.timeStr, '00:30');
  assert.equal(parts.dayIndex, 5);

  const now = new Date('2026-12-24T18:00:00+03:00');
  assert.equal(classifyDateRelative('2026-12-24T15:00:00+03:00', now).isPast, true);
  assert.equal(classifyDateRelative('2026-12-24T20:00:00+03:00', now).isToday, true);
  assert.equal(classifyDateRelative('', now).state, 'missing');
  assert.equal(parseValidTimestamp('not-a-date'), null);
  assert.equal(baghdadLocalInputToISO('2027-01-10T14:30'), '2027-01-10T14:30:00+03:00');

  const store = makeFreshStore();
  await store.login({ localAccountId: 'uid-owner-mohsen' });
  const ex1 = await store.saveExamAnnouncement({
    subjectId: 'PF101', type: 'quiz', title: 'كوز 1', topics: 'الفصل الأول',
    dateISO: '2026-12-28T14:30:00+03:00', status: 'upcoming'
  });
  const exPast = await store.saveExamAnnouncement({
    subjectId: 'AP101', type: 'quiz', title: 'كوز منتهي', topics: 'الدرس 1',
    dateISO: '2026-12-10T14:30:00+03:00', status: 'upcoming'
  });
  const exCancel = await store.saveExamAnnouncement({
    subjectId: 'HR101', type: 'quiz', title: 'كوز ملغى', topics: 'الوحدة 1',
    dateISO: '2026-12-30T16:30:00+03:00', status: 'cancelled'
  });

  // Postpone ex1 without replacement date -> keeps previousDateISO & shows postponed_tbd
  await store.saveExamAnnouncement({ ...ex1, status: 'postponed', dateISO: null, postponementReason: 'تغيير القاعة' });
  const { upcoming, postponedTbd, pastOrEnded } = partitionExamAnnouncements(store.getPublicState().examAnnouncements, now);

  assert.equal(upcoming.length, 0, 'Cancelled and past exams must never appear as upcoming');
  assert.equal(postponedTbd.length, 1);
  assert.equal(postponedTbd[0].previousDateISO, '2026-12-28T14:30:00+03:00');
  assert.equal(postponedTbd[0]._display.dateNote, 'الموعد الجديد لم يُحدد بعد');
  assert.equal(pastOrEnded.length, 2);
  assert.ok(pastOrEnded.some(e => e.id === exPast.id));
  assert.ok(pastOrEnded.some(e => e.id === exCancel.id));
});

// ============================================================================
// 3. MATH NOTEBOOK, PDF BOOKLET & UPLOAD SECURITY
// ============================================================================
test('3.1 Math PDF booklet renders RTL, TOC, math, escapes XSS, and excludes drafts/archived by default', async () => {
  const store = makeFreshStore();
  await store.login({ localAccountId: 'uid-owner-mohsen' });
  await store.saveMathHomework({
    number: 3, orderIndex: 3, title: 'مسودة سرية لا تظهر بالـ PDF',
    questionsText: 'حل $x^2 - 9 = 0$', solutionSteps: [], status: 'draft'
  });

  const safeRendered = renderMathSafeHtml('اختبار <script>alert(1)</script> معادلة $a+b$');
  assert.ok(!safeRendered.includes('<script>'), 'XSS script tag must be escaped');
  assert.ok(safeRendered.includes('&lt;script&gt;'));

  const defaultSelected = selectMathHomeworksForBooklet(store.state.mathHomeworks, {
    semesterId: store.state.portalSettings.activeSemesterId
  });
  assert.ok(!defaultSelected.some(h => h.status === 'draft'), 'Drafts must be excluded by default');

  const html = buildMathBookletHtml(store.state.mathHomeworks, { portalSettings: store.state.portalSettings });
  assert.match(html, /dir="rtl"/);
  assert.match(html, /فهرس الواجبات/);
  assert.match(html, /counter\(page\)/);
  assert.match(html, /بإدارة محسن/);
  assert.ok(!html.includes('مسودة سرية لا تظهر بالـ PDF'));
});

test('3.2 Upload file validation, PDF magic bytes & shared attachment reference guard', async () => {
  assert.equal(validateUploadFile({ name: 'lec.pdf', size: 1024, type: 'application/pdf' }).ok, true);
  assert.equal(validateUploadFile({ name: 'hack.html', size: 100, type: 'text/html' }).ok, false);
  assert.equal(validateUploadFile({ name: 'payload.js', size: 100, type: 'application/javascript' }).ok, false);
  assert.equal(validateUploadFile({ name: 'icon.svg', size: 100, type: 'image/svg+xml' }).ok, false);
  assert.equal(validateUploadFile({ name: 'huge.pdf', size: 25 * 1024 * 1024, type: 'application/pdf' }).ok, false);
  assert.equal(await hasPdfMagicBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])), true);
  assert.equal(await hasPdfMagicBytes(new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c])), false);
  assert.equal(sanitizeUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeUrl('https://drive.google.com/file/d/123/view'), 'https://drive.google.com/file/d/123/view');

  const store = makeFreshStore();
  const sharedUrl = store.state.materials[0].url;
  await store.login({ localAccountId: 'uid-owner-mohsen' });
  const copy = await store.saveMaterial({ subjectId: 'PF101', title: 'مرجع مكرر', url: sharedUrl, status: 'published' });
  const refs = findAttachmentReferences(store.state, sharedUrl, copy.id);
  assert.equal(refs.length, 1);
});

// ============================================================================
// 4. INTERACTIVE PRACTICE QUIZZES & JSON IMPORTER
// ============================================================================
test('4.1 Bundled quiz template and example pass validator 100%', () => {
  const tpl = fs.readFileSync(path.join(ROOT, 'templates/quiz-template.v1.json'), 'utf8');
  const ex = fs.readFileSync(path.join(ROOT, 'templates/quiz-example.v1.json'), 'utf8');
  assert.equal(validateQuizImport(tpl).ok, true);
  const resEx = validateQuizImport(ex);
  assert.equal(resEx.ok, true);
  assert.equal(resEx.summary.subjectId, 'MT101');
  assert.equal(resEx.summary.questionCount, 4);
  assert.equal(resEx.summary.totalPoints, 8);
});

test('4.2 Quiz validator rejects bad version, unknown course, missing answer, XSS, duplicates & oversize with ZERO partial save', async () => {
  const badCases = [
    { schemaVersion: 'quiz.v99', id: 'q-bad1', subjectId: 'MT101', title: 'اختبار', questions: [] },
    { schemaVersion: 'quiz.v1', id: 'q-bad2', subjectId: 'CS999', title: 'اختبار', questions: [{ id: 'q1', type: 'true_false', prompt: 'سؤال', correctOptionId: 'true', points: 1 }] },
    { schemaVersion: 'quiz.v1', id: 'q-bad3', subjectId: 'PF101', title: 'اختبار', questions: [{ id: 'q1', type: 'single_choice', prompt: 'سؤال', options: [{ id: 'a', text: '1' }, { id: 'b', text: '2' }], correctOptionId: 'z', points: 2 }] },
    { schemaVersion: 'quiz.v1', id: 'q-bad4', subjectId: 'PF101', title: 'اختبار', questions: [{ id: 'q1', type: 'true_false', prompt: '<script>evil()</script>', correctOptionId: 'true', points: 1 }] },
    { schemaVersion: 'quiz.v1', id: 'q-bad5', subjectId: 'PF101', title: 'اختبار', questions: [{ id: 'q1', type: 'true_false', prompt: 'س', correctOptionId: 'true', points: -5 }] }
  ];
  for (const c of badCases) {
    assert.equal(validateQuizImport(c).ok, false);
  }
  assert.equal(validateQuizImport('{}', { byteLength: 600 * 1024 }).ok, false);

  const store = makeFreshStore();
  await store.login({ localAccountId: 'uid-owner-mohsen' });
  await assert.rejects(() => store.savePracticeQuiz(badCases[2]));
  assert.equal(store.state.practiceQuizzes.length, 0, 'No partial quiz saved on validation error');
});

test('4.3 Quiz import -> draft -> publish -> re-upload upsert (no duplicate) -> student grading & score_only hiding', async () => {
  const exText = fs.readFileSync(path.join(ROOT, 'templates/quiz-example.v1.json'), 'utf8');
  const store = makeFreshStore();
  await store.login({ localAccountId: 'uid-owner-mohsen' });

  const imported = await store.savePracticeQuiz(exText, { mode: 'upsert' });
  assert.equal(imported.status, 'draft');
  assert.equal(store.getPublicState().practiceQuizzes.length, 0, 'Draft quiz hidden from students');

  // Re-upload same quiz with upsert -> updates in place, no duplicate!
  await store.savePracticeQuiz(exText, { mode: 'upsert' });
  assert.equal(store.state.practiceQuizzes.length, 1);

  await store.setPracticeQuizStatus(imported.id, 'published');
  assert.equal(store.getPublicState().practiceQuizzes.length, 1);

  const result = await store.submitPracticeQuiz(imported.id, { 'mt-q1': 'opt2', 'mt-q2': 'false', 'mt-q4': 'نص مراجعة' });
  assert.equal(result.earnedPoints, 2);
  assert.equal(result.autoGradablePoints, 6);
  assert.equal(result.correctCount, 1);
  assert.equal(result.incorrectCount, 1);
  assert.equal(result.unansweredIds.length, 1);
  assert.equal(result.selfReviewCount, 1);
  assert.equal(result.isOfficialGrade, false);

  // score_only quiz hides answer keys from student projection & breakdown
  const hiddenPayload = JSON.parse(exText);
  hiddenPayload.id = 'mt101-hidden-01';
  hiddenPayload.answerVisibility = 'score_only';
  const hiddenQuiz = await store.savePracticeQuiz(hiddenPayload, { publishImmediately: true });
  const projected = projectQuizForStudent(hiddenQuiz);
  assert.equal(projected.questions[0].correctOptionId, undefined, 'Answer keys must not be downloaded before submit');
  const hiddenGrade = gradeQuizAttempt(hiddenQuiz, { 'mt-q1': 'opt2' });
  assert.equal(hiddenGrade.breakdown[0].correctOptionId, null);
});

// ============================================================================
// 5. SEMINARS & JSON/CSV IMPORTER (STRICT 1..4 LIMIT)
// ============================================================================
test('5.1 Bundled seminar JSON & CSV templates pass validator 100%', () => {
  const jTpl = fs.readFileSync(path.join(ROOT, 'templates/seminars-template.v1.json'), 'utf8');
  const jEx = fs.readFileSync(path.join(ROOT, 'templates/seminars-example.v1.json'), 'utf8');
  const cTpl = fs.readFileSync(path.join(ROOT, 'templates/seminars-template.v1.csv'), 'utf8');
  assert.equal(validateSeminarImport(jTpl, { format: 'json', targetSubjectId: 'PF101' }).ok, true);
  assert.equal(validateSeminarImport(jEx, { format: 'json', targetSubjectId: 'PF101' }).ok, true);
  assert.equal(validateSeminarImport(cTpl, { format: 'csv', targetSubjectId: 'PF101' }).ok, true);
});

test('5.2 Strict max-4 member cap, cross-course allowed, same-course duplicate blocked, similar-name warning, postponement keeps turnOrder', async () => {
  const store = makeFreshStore();
  await store.login({ localAccountId: 'uid-owner-mohsen' });

  // 5th member MUST be rejected!
  await assert.rejects(() => store.saveSeminarGroup({
    subjectId: 'PF101', groupNumber: 1, turnOrder: 1,
    members: ['أحمد علي', 'سجاد حسن', 'مصطفى كريم', 'علي حسين', 'زيد طارق']
  }), /4/);

  // 4 members in PF101 succeeds
  const g1 = await store.saveSeminarGroup({
    subjectId: 'PF101', groupNumber: 1, turnOrder: 1, topic: 'الخوارزميات',
    members: ['أحمد علي حسن', 'سجاد حسن كريم', 'مصطفى كريم جاسم', 'علي حسين مهدي'],
    scheduledDateISO: '2027-01-07T14:30:00+03:00',
    attachments: [{ title: 'عرض المجموعة 1', url: 'https://drive.google.com/file/d/g1/view' }]
  });
  assert.equal(g1.members.length, 4);

  // Same student in DIFFERENT course (AP101) is ALLOWED!
  const gAp = await store.saveSeminarGroup({
    subjectId: 'AP101', groupNumber: 1, turnOrder: 1, topic: 'Word 2016',
    members: ['أحمد علي حسن', 'نور الهدى سالم']
  });
  assert.equal(gAp.subjectId, 'AP101');

  // Same student in SECOND active group of SAME course (PF101) is BLOCKED!
  await assert.rejects(() => store.saveSeminarGroup({
    subjectId: 'PF101', groupNumber: 2, turnOrder: 2,
    members: ['أحمد علي حسن', 'حيدر علاء']
  }), /مسجّل مسبقاً/);

  // Similar name in JSON import generates warning WITHOUT auto-merging, and course mixing is rejected
  const simCheck = validateSeminarImport({
    schemaVersion: 'seminars.v1',
    subjectId: 'PF101',
    groups: [{
      id: 'sem-pf-2', subjectId: 'PF101', groupNumber: 2, turnOrder: 2,
      members: ['أحمد علي حسين'] // 1-letter difference from 'أحمد علي حسن'
    }]
  }, { targetSubjectId: 'PF101', existingGroups: store.state.seminars });
  assert.equal(simCheck.ok, true);
  assert.ok(simCheck.warnings.some(w => w.message.includes('تشابه أسماء')));

  const mixCheck = validateSeminarImport({
    schemaVersion: 'seminars.v1', subjectId: 'PF101',
    groups: [{ id: 'x', subjectId: 'MT101', groupNumber: 1, members: ['طالب'] }]
  }, { targetSubjectId: 'PF101' });
  assert.equal(mixCheck.ok, false);

  // Postponing g1 keeps turnOrder = 1 and does not leak attachments to gAp
  const postponed = await store.saveSeminarGroup({ ...g1, status: 'postponed', scheduledDateISO: null, postponementReason: 'عطلة' });
  assert.equal(postponed.turnOrder, 1);
  assert.equal(postponed.previousDateISO, '2027-01-07T14:30:00+03:00');
  const found = listPublicSeminars(store.state.seminars, { searchStudent: 'سجاد حسن' });
  assert.equal(found.length, 1);
  assert.equal(found[0].id, g1.id);
  assert.equal(listPublicSeminars(store.state.seminars, { subjectId: 'AP101' })[0].attachments.length, 0);
  assert.equal(stripPrivateContactFields({ members: ['س'], phone: '07701234567' }).phone, undefined);

  // Copy fixed seminar roster from PF101 to HR101 keeps topics/dates/attachments independent!
  const copied = await store.copyFixedSeminarRoster('PF101', 'HR101');
  assert.equal(copied.copied, 1);
  const hrGroup = store.state.seminars.find(g => g.subjectId === 'HR101' && g.groupNumber === 1);
  assert.ok(hrGroup);
  assert.deepEqual(hrGroup.members, g1.members);
  assert.equal(hrGroup.topic, '');
  assert.equal(hrGroup.scheduledDateISO, null);
  assert.equal(hrGroup.attachments.length, 0);
});

// ============================================================================
// 6. AUTO TASKS, SOFT DELETE, ARCHIVE & BACKUP/RESTORE
// ============================================================================
test('6.1 Auto gap tasks close automatically once resolved; soft delete & restore; semester isolation & backup roundtrip', async () => {
  const store = makeFreshStore();
  await store.login({ localAccountId: 'uid-owner-mohsen' });

  // Initially mhw-2 has incomplete solution -> auto gap task exists
  const gapsBefore = computeAutoGapTasks(store.state);
  assert.ok(gapsBefore.some(t => t.id === 'auto-math-sol-mhw-2'));

  // Complete solution of mhw-2 -> auto gap task disappears!
  const hw2 = store.state.mathHomeworks.find(h => h.id === 'mhw-2');
  await store.saveMathHomework({ ...hw2, solutionSteps: ['الخطوة 1: 3x <= 12', 'الخطوة 2: x <= 4'], solutionStatus: 'complete' });
  const gapsAfter = computeAutoGapTasks(store.state);
  assert.ok(!gapsAfter.some(t => t.id === 'auto-math-sol-mhw-2'), 'Gap task must close once fixed');

  // Backup export -> mutate -> restore preview & apply
  const backup = store.exportBackup();
  assert.equal(backup.schemaVersion, 'portal-backup.v1');
  assert.ok(backup.attachmentManifest.length > 0);

  // Soft delete an announcement and verify trash + restore
  const annId = store.state.announcements[0].id;
  await store.softDeleteEntity('announcements', annId, 'manageContent');
  assert.equal(store.state.trash.length, 1);
  await store.restoreFromTrash(store.state.trash[0].trashId);
  assert.equal(store.state.trash.length, 0);

  // Semester transition isolates previous semester content cleanly
  await store.startNewSemester({ id: '2026-2027-s2', academicYear: '2026 / 2027', name: 'الفصل الثاني', copySchedule: false });
  assert.equal(store.getPublicState().schedule.length, 0, 'New semester without copied schedule must not mix old schedule');

  // Restore backup brings back original semester & schedule cleanly
  const preview = store.previewRestore(JSON.stringify(backup));
  assert.equal(preview.ok, true);
  await store.applyRestore(JSON.stringify(backup));
  assert.equal(store.state.portalSettings.activeSemesterId, '2026-2027-s1');
  assert.equal(store.getPublicState().schedule.length, 6);
});
