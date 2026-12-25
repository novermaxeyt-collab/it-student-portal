import { quizWriteOps, quizMetadata } from '../src/core/quiz-persistence.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { COURSE_IDS, SECTION_B_SCHEDULE_BASELINE } from '../src/core/constants.js';
import { assertRoleMutationAllowed, hasPermission, isSoftDeleted, ROLES } from '../src/core/rbac.js';
import { hasPdfMagicBytes, sanitizeUrl, stripPrivateContactFields, validateUploadFile } from '../src/core/sanitize.js';
import { isExplicitDevPreviewAllowed, PortalStore } from '../src/core/store.js';
import { baghdadLocalInputToISO, classifyDateRelative, getBaghdadParts, parseTimeHHMM, parseValidTimestamp } from '../src/core/time.js';
import { splitQuizPublicAndKeys, validateBackupPayload, validateQuizImport, validateSeminarImport } from '../src/core/validators.js';
import { partitionExamAnnouncements } from '../src/features/announcements-exams.js';
import { findAttachmentReferences } from '../src/features/backup-archive.js';
import { buildMathBookletHtml, renderMathSafeHtml, selectMathHomeworksForBooklet } from '../src/features/math-pdf.js';
import { gradeQuizAttempt, projectQuizForStudent } from '../src/features/quiz-engine.js';
import { resolveHomeScheduleSummary } from '../src/features/schedule-summary.js';
import { listPublicSeminars } from '../src/features/seminar-engine.js';
import { computeAutoGapTasks } from '../src/features/tasks-engine.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DELETE_FIELD_SENTINEL = Symbol('deleteField');
const SERVER_TS_SENTINEL = Symbol('serverTimestamp');

function makeFreshStore() {
  return new PortalStore({ firebaseConfig: null, storageBackend: null, allowLocalPreview: true });
}

/**
 * Rich in-memory Firestore + Auth test adapter supporting:
 * - Multiple independent `onAuthStateChanged` listeners
 * - `where(field, '==', val)` filtering on `getDocs` & `onSnapshot`
 * - `merge: true`, `deleteField()` sentinel, `serverTimestamp()` sentinel, `writeBatch()`
 * - Artificial delay hooks for `getDoc` and batch commit failure injection
 *
 * NOTE: This adapter tests PortalStore client logic & race safety ONLY.
 * It is NOT a substitute for Firebase Emulator Rules tests (see `tests/rules-emulator/`).
 */
function createMockFirebaseEnv() {
  const cloudDocs = new Map(); // "col/id" -> data
  const colListeners = new Map(); // col -> Set<{ filters, cb }>
  const docListeners = new Map(); // "col/id" -> Set<cb>
  let authUser = null;
  const authListeners = new Set();
  const capturedQueries = [];
  let failSignOut = false;
  let unsubscribedCount = 0;
  let getDocHook = null; // async (col, id) => void
  let failBatchOnCommitNumber = null; // 1-indexed batch commit failure
  let batchCommitCount = 0;
  let failActivityLogWrite = false;
  let allowManualEmit = true;

  function matchesFilters(docData, filters = []) {
    return filters.every(f => {
      if (f.op === '==') return docData?.[f.field] === f.value;
      return true;
    });
  }

  function cloneDoc(data) {
    return JSON.parse(JSON.stringify(data));
  }

  function applyDocWrite(col, id, rawData, merge = false) {
    const key = `${col}/${id}`;
    const existing = cloudDocs.has(key) ? cloneDoc(cloudDocs.get(key)) : {};
    const next = merge ? { ...existing } : {};
    for (const [k, v] of Object.entries(rawData || {})) {
      if (v === DELETE_FIELD_SENTINEL) {
        delete next[k];
      } else if (v === SERVER_TS_SENTINEL) {
        next[k] = new Date().toISOString();
      } else {
        next[k] = v;
      }
    }
    cloudDocs.set(key, next);
  }

  function emitCol(col) {
    if (!allowManualEmit) return;
    const subs = colListeners.get(col) || new Set();
    for (const sub of subs) {
      const docs = [...cloudDocs.entries()]
        .filter(([k]) => k.startsWith(col + '/') && !k.slice(col.length + 1).includes('/'))
        .map(([k, v]) => ({ id: k.slice(col.length + 1), data: () => cloneDoc(v) }))
        .filter(d => matchesFilters(d.data(), sub.filters));
      sub.cb({ docs });
    }
  }

  function emitDoc(col, id) {
    if (!allowManualEmit) return;
    const subs = docListeners.get(`${col}/${id}`) || new Set();
    const val = cloudDocs.get(`${col}/${id}`);
    const snap = { id, exists: () => Boolean(val), data: () => (val ? cloneDoc(val) : undefined) };
    for (const cb of subs) cb(snap);
  }

  function createAdapter({ isolatedAuth = false } = {}) {
    let localAuthUser = null;
    const localAuthListeners = new Set();
    const getAuthUser = () => isolatedAuth ? localAuthUser : authUser;
    const setAuthUser = (u) => { if (isolatedAuth) localAuthUser = u; else authUser = u; };
    const getAuthListeners = () => isolatedAuth ? localAuthListeners : authListeners;

    return {
      db: {},
      auth: { get currentUser() { return getAuthUser(); } },
      functions: {},
      fnMod: {
        httpsCallable: () => async () => { throw new Error('Functions not deployed in mock env'); }
      },
      dbMod: {
        doc: (_db, col, id) => ({ kind: 'doc', col, id }),
        collection: (_db, col) => ({ kind: 'col', col, filters: [] }),
        where: (field, op, value) => ({ field, op, value }),
        query: (colRef, ...filters) => {
          capturedQueries.push({ col: colRef.col, filters });
          return { kind: 'col', col: colRef.col, filters };
        },
        deleteField: () => DELETE_FIELD_SENTINEL,
        serverTimestamp: () => SERVER_TS_SENTINEL,
        getDoc: async ({ col, id }) => {
          if (getDocHook) await getDocHook(col, id);
          const val = cloudDocs.get(`${col}/${id}`);
          return { id, exists: () => Boolean(val), data: () => (val ? cloneDoc(val) : undefined) };
        },
        getDocs: async (ref) => {
          const filters = ref.filters || [];
          const docs = [...cloudDocs.entries()]
            .filter(([k]) => k.startsWith(ref.col + '/') && !k.slice(ref.col.length + 1).includes('/'))
            .map(([k, v]) => ({ id: k.slice(ref.col.length + 1), data: () => cloneDoc(v) }))
            .filter(d => matchesFilters(d.data(), filters));
          return { docs };
        },
        setDoc: async ({ col, id }, data, opts = {}) => {
          if (failActivityLogWrite && col === 'activityLog') {
            throw Object.assign(new Error('audit denied'), { code: 'permission-denied' });
          }
          applyDocWrite(col, id, data, Boolean(opts.merge));
          emitDoc(col, id);
          emitCol(col);
        },
        deleteDoc: async ({ col, id }) => {
          cloudDocs.delete(`${col}/${id}`);
          emitDoc(col, id);
          emitCol(col);
        },
        writeBatch: () => {
          const ops = [];
          return {
            set: (ref, data, opts = {}) => ops.push({ type: 'set', ref, data, merge: Boolean(opts.merge) }),
            delete: (ref) => ops.push({ type: 'delete', ref }),
            commit: async () => {
              batchCommitCount++;
              if (failBatchOnCommitNumber !== null && batchCommitCount === failBatchOnCommitNumber) {
                throw Object.assign(new Error('simulated mid-batch failure'), { code: 'permission-denied' });
              }
              const touchedCols = new Set();
              const touchedDocs = [];
              for (const op of ops) {
                if (op.type === 'delete') {
                  cloudDocs.delete(`${op.ref.col}/${op.ref.id}`);
                } else {
                  applyDocWrite(op.ref.col, op.ref.id, op.data, op.merge);
                }
                touchedCols.add(op.ref.col);
                touchedDocs.push([op.ref.col, op.ref.id]);
              }
              for (const [c, i] of touchedDocs) emitDoc(c, i);
              for (const c of touchedCols) emitCol(c);
            }
          };
        },
        onSnapshot: (ref, cb) => {
          if (ref.kind === 'doc') {
            const key = `${ref.col}/${ref.id}`;
            if (!docListeners.has(key)) docListeners.set(key, new Set());
            docListeners.get(key).add(cb);
            emitDoc(ref.col, ref.id);
            return () => { docListeners.get(key)?.delete(cb); unsubscribedCount++; };
          }
          const entry = { filters: ref.filters || [], cb };
          if (!colListeners.has(ref.col)) colListeners.set(ref.col, new Set());
          colListeners.get(ref.col).add(entry);
          emitCol(ref.col);
          return () => { colListeners.get(ref.col)?.delete(entry); unsubscribedCount++; };
        }
      },
      authMod: {
        onAuthStateChanged: (_a, cb) => {
          getAuthListeners().add(cb);
          cb(getAuthUser());
          return () => getAuthListeners().delete(cb);
        },
        signInWithEmailAndPassword: async (_a, email) => {
          const nextUser = email === 'no-role@example.com'
            ? { uid: 'uid-norole', email }
            : (email === 'assistant@example.com' ? { uid: 'uid-assistant', email } : { uid: 'uid-mohsen', email });
          setAuthUser(nextUser);
          for (const cb of [...getAuthListeners()]) cb(nextUser);
          return { user: nextUser };
        },
        signOut: async () => {
          if (failSignOut) throw Object.assign(new Error('network'), { code: 'auth/network-request-failed' });
          setAuthUser(null);
          for (const cb of [...getAuthListeners()]) await cb(null);
        }
      }
    };
  }

  return {
    cloudDocs,
    capturedQueries,
    createAdapter,
    emitCol,
    emitDoc,
    setGetDocHook: (fn) => { getDocHook = fn; },
    setFailSignOut: (v) => { failSignOut = v; },
    setFailBatchOnCommit: (n) => { failBatchOnCommitNumber = n; batchCommitCount = 0; },
    setFailActivityLogWrite: (v) => { failActivityLogWrite = v; },
    setAllowManualEmit: (v) => { allowManualEmit = v; },
    getUnsubscribedCount: () => unsubscribedCount,
    forceAuthUser: (u) => { authUser = u; },
    getColListenersCount: (col) => (colListeners.get(col)?.size || 0)
  };
}

// ============================================================================
// 1. IDENTITY, RBAC, ANTI-ESCALATION & SECTION B ISOLATION
// ============================================================================
test('1.1 Unauthenticated visitor sees ONLY published Section B data (no drafts/admins/logs/trash/quizKeys)', async () => {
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
  assert.equal(pub.quizKeys, undefined);
  assert.ok(!pub.materials.some(m => m.title === 'مسودة سرية'), 'Draft must not leak to public state');

  await assert.rejects(
    () => store.saveAnnouncement({ title: 'اختراق', body: 'محاولة غير مصرح بها' }),
    /تسجيل الدخول/
  );
});

test('1.2 RBAC: Rep & Assistant obey granted/revoked permissions and CANNOT escalate or touch Owner', async () => {
  const store = makeFreshStore();
  await store.login({ localAccountId: 'uid-assistant-section-b' });
  assert.equal(hasPermission(store.currentAdmin, 'manageContent'), true);
  assert.equal(hasPermission(store.currentAdmin, 'editSchedule'), false);
  assert.equal(hasPermission(store.currentAdmin, 'manageAccounts'), false);
  assert.equal(hasPermission(store.currentAdmin, 'backupAndRestore'), false);

  await assert.rejects(() => store.updateAdminAccount('uid-assistant-section-b', { role: ROLES.OWNER }), /صلاحية/);
  await assert.rejects(() => store.updateAdminAccount('uid-owner-mohsen', { active: false }), /صلاحية/);
  await assert.rejects(() => store.saveScheduleSlot({ id: 'sch-5', subjectId: 'AP101', day: 2, start: '14:30', end: '16:30', timeLabel: '02:30 - 04:30 م', room: 'Lab 99' }), /صلاحية/);
  assert.throws(() => store.exportBackup(), /صلاحية/);

  // Assistant without importAndPublish saving a seminar group is forced to draft!
  const draftSem = await store.saveSeminarGroup({
    subjectId: 'PF101', groupNumber: 9, turnOrder: 9, members: ['طالب تجريبي'], publishStatus: 'published'
  });
  assert.equal(draftSem.publishStatus, 'draft');

  // Owner revokes assistant & disables account -> instant block
  await store.login({ localAccountId: 'uid-owner-mohsen' });
  assert.equal(assertRoleMutationAllowed(store.currentAdmin, store.currentAdmin, { role: ROLES.REP }).ok, false);
  await store.updateAdminAccount('uid-assistant-section-b', { active: false });
  await store.logout();
  await assert.rejects(() => store.login({ localAccountId: 'uid-assistant-section-b' }), /تعطيل/);
});

test('1.3 Section A isolated archive preserved, Section B has zero Section A records, and relative asset paths hold', () => {
  const isoA = JSON.parse(fs.readFileSync(path.join(ROOT, 'backups/section-a-isolated-archive.json'), 'utf8'));
  assert.equal(isoA.isolatedSectionA.schedule.length, 6);
  assert.ok(fs.existsSync(path.join(ROOT, 'backups/section-b-schedule-baseline.json')));

  const store = makeFreshStore();
  const pub = store.getPublicState();
  assert.equal(pub.courses.length, 6);
  assert.deepEqual(pub.courses.map(c => c.id), COURSE_IDS);
  assert.equal(pub.portalSettings.footerText, 'بإدارة محسن');
  assert.equal(pub.seminars.length, 0);

  // Verify GitHub Pages subpath safety (zero leading '/' on local href/src in HTML)
  for (const htmlFile of ['index.html', 'admin.html']) {
    const content = fs.readFileSync(path.join(ROOT, htmlFile), 'utf8');
    assert.ok(!/(href|src)="\/[^/]/i.test(content), `${htmlFile} must not use root-absolute local paths`);
  }

  // Regression guard: prevent <input name="id"> DOM shadowing `form.id` in admin-app.js submit handler
  const adminSrc = fs.readFileSync(path.join(ROOT, 'src/ui/admin-app.js'), 'utf8');
  assert.ok(!/form\.id\s*===/.test(adminSrc), 'admin-app.js must use form.getAttribute("id") instead of form.id to avoid <input name="id"> shadowing');
  assert.match(adminSrc, /form\?\.getAttribute\?\.\('id'\)/);
});

test('1.4 Static check on Firestore/Storage rules & Cloud Functions remediation invariants (NOT emulator proof!)', () => {
  const fsRules = fs.readFileSync(path.join(ROOT, 'firebase/firestore.rules'), 'utf8');
  const stRules = fs.readFileSync(path.join(ROOT, 'firebase/storage.rules'), 'utf8');
  const fnSrc = fs.readFileSync(path.join(ROOT, 'firebase/functions/index.js'), 'utf8');

  // Invalid JS-style DocumentSnapshot .exists() MUST be gone from rules!
  assert.ok(!fsRules.includes('adminDoc().exists()'), 'Invalid adminDoc().exists() must never exist');
  assert.match(fsRules, /exists\(adminPath\(\)\)/);
  assert.match(fsRules, /resource\.data\.isDeleted == false/);
  assert.match(fsRules, /validPublicQuestion/);
  assert.match(fsRules, /request\.resource\.data\.actorId == request\.auth\.uid/);
  assert.match(fsRules, /request\.resource\.data\.serverCreatedAt == request\.time/);
  assert.match(stRules, /canWriteCategory\(category\)/);

  // Functions hardening: no fallback to public question, no unsafe `...g` spread, transaction used, isDeleted checked!
  assert.ok(!fnSrc.includes('keys[q.id] || q'), 'gradePracticeQuiz must not fall back to public question keys');
  assert.ok(!fnSrc.includes('...g,'), 'importSeminarsValidated must not spread untrusted object ...g');
  assert.match(fnSrc, /runTransaction/);
  assert.match(fnSrc, /quiz\.isDeleted === true/);
});

// ============================================================================
// 2. SCHEDULE INVARIANCE & BAGHDAD TIME / EXAM ANNOUNCEMENTS
// ============================================================================
test('2.1 Section B schedule matches verified baseline 100% identically', () => {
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

  await store.saveExamAnnouncement({ ...ex1, status: 'postponed', dateISO: null, postponementReason: 'تغيير القاعة' });
  const { upcoming, postponedTbd, pastOrEnded } = partitionExamAnnouncements(store.getPublicState().examAnnouncements, now);

  assert.equal(upcoming.length, 0);
  assert.equal(postponedTbd.length, 1);
  assert.equal(postponedTbd[0].previousDateISO, '2026-12-28T14:30:00+03:00');
  assert.equal(postponedTbd[0]._display.dateNote, 'الموعد الجديد لم يُحدد بعد');
  assert.equal(pastOrEnded.length, 2);
  assert.ok(pastOrEnded.some(e => e.id === exPast.id));
  assert.ok(pastOrEnded.some(e => e.id === exCancel.id));
});

// ============================================================================
// 3. MATH NOTEBOOK, ATTACHMENTS PRESERVATION & UPLOAD ISOLATION
// ============================================================================
test('3.1 Math PDF booklet renders RTL, TOC, math, escapes XSS, and excludes drafts/archived by default', async () => {
  const store = makeFreshStore();
  await store.login({ localAccountId: 'uid-owner-mohsen' });
  await store.saveMathHomework({
    number: 3, orderIndex: 3, title: 'مسودة سرية لا تظهر بالـ PDF',
    questionsText: 'حل $x^2 - 9 = 0$', solutionSteps: [], status: 'draft'
  });

  const safeRendered = renderMathSafeHtml('اختبار <script>alert(1)</script> معادلة $a+b$');
  assert.ok(!safeRendered.includes('<script>'));
  assert.ok(safeRendered.includes('&lt;script&gt;'));

  const defaultSelected = selectMathHomeworksForBooklet(store.state.mathHomeworks, {
    semesterId: store.state.portalSettings.activeSemesterId
  });
  assert.ok(!defaultSelected.some(h => h.status === 'draft'));

  const html = buildMathBookletHtml(store.state.mathHomeworks, { portalSettings: store.state.portalSettings });
  assert.match(html, /dir="rtl"/);
  assert.match(html, /فهرس الواجبات/);
  assert.match(html, /بإدارة محسن/);
  assert.ok(!html.includes('مسودة سرية لا تظهر بالـ PDF'));
});

test('3.2 Math homework edit preserves existing attachments, rejects new Base64 in Firebase mode, rejects >900KB, and disables Storage upload', async () => {
  const env = createMockFirebaseEnv();
  env.cloudDocs.set('admins/uid-mohsen', {
    displayName: 'محسن', email: 'mohsen@example.com', role: 'owner', active: true, permissions: {}
  });
  const store = new PortalStore({ firebaseConfig: { projectId: 'it-student-portal-bcfc5' }, firebaseAdapter: env.createAdapter() });
  await store.init({ isAdminSurface: true });
  await store.login({ email: 'mohsen@example.com', password: 'Password123!' });

  const hw = await store.saveMathHomework({
    number: 5, orderIndex: 5, title: 'واجب مع مرفق', questionsText: 'س1: أوجد $x$',
    attachments: [{ title: 'ملف السبورة', url: 'https://drive.google.com/file/d/board123/view', type: 'drive' }],
    status: 'published'
  });
  assert.equal(hw.attachments.length, 1);

  // Editing text WITHOUT passing attachments MUST preserve existing attachments!
  const edited = await store.saveMathHomework({
    id: hw.id, number: 5, orderIndex: 5, title: 'واجب بعد تعديل النص', questionsText: 'س1: أوجد $x+1$', status: 'published'
  });
  assert.equal(edited.attachments.length, 1);
  assert.equal(edited.attachments[0].url, 'https://drive.google.com/file/d/board123/view');

  // New Base64 data URL MUST be rejected in Firebase mode!
  await assert.rejects(() => store.saveMathHomework({
    number: 6, title: 'واجب بصورة ضخمة', questionsText: 'س',
    attachments: [{ title: 'صورة', url: 'data:image/png;base64,AAAA', type: 'image' }]
  }), /Base64/);

  // >900KB text payload MUST be rejected before Firestore write!
  await assert.rejects(() => store.saveMathHomework({
    number: 7, title: 'واجب عملاق', questionsText: 'x'.repeat(920_000)
  }), /900/);

  // Disabled Firebase Storage upload helper throws honest Blaze message
  await assert.rejects(() => store.uploadAttachmentFile(), /Blaze|Storage/);

  // Standard sanitize checks
  assert.equal(validateUploadFile({ name: 'lec.pdf', size: 1024, type: 'application/pdf' }).ok, true);
  assert.equal(validateUploadFile({ name: 'hack.html', size: 100, type: 'text/html' }).ok, false);
  assert.equal(await hasPdfMagicBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])), true);
  assert.equal(sanitizeUrl('javascript:alert(1)'), null);
  const refs = findAttachmentReferences(store.state, 'https://drive.google.com/file/d/board123/view', 'other-id');
  assert.equal(refs.length, 1);
});

// ============================================================================
// 4. INTERACTIVE PRACTICE QUIZZES — KEY SEPARATION & SPARK/BLAZE HONESTY
// ============================================================================
test('4.1 Bundled quiz template/example pass validator and splitQuizPublicAndKeys strips all secret keys', () => {
  const tpl = fs.readFileSync(path.join(ROOT, 'templates/quiz-template.v1.json'), 'utf8');
  const ex = fs.readFileSync(path.join(ROOT, 'templates/quiz-example.v1.json'), 'utf8');
  assert.equal(validateQuizImport(tpl).ok, true);
  const resEx = validateQuizImport(ex);
  assert.equal(resEx.ok, true);

  const { publicQuiz, quizKeyDoc } = splitQuizPublicAndKeys(resEx.normalizedQuiz);
  assert.equal(publicQuiz.keysSeparated, true);
  assert.equal(publicQuiz.gradingMode, 'client_open_key');
  for (const q of publicQuiz.questions) {
    assert.equal('correctOptionId' in q, false, 'Public quiz question MUST NOT contain correctOptionId');
    assert.equal('modelAnswer' in q, false, 'Public quiz question MUST NOT contain modelAnswer');
    assert.equal('explanation' in q, false, 'Public quiz question MUST NOT contain explanation');
  }
  assert.equal(quizKeyDoc.answersByQuestionId['mt-q1'].correctOptionId, 'opt2');
  assert.ok(quizKeyDoc.answersByQuestionId['mt-q4'].modelAnswer.length > 0);
});

test('4.2 Quiz validator rejects bad files with zero partial save; missing keys fail grading honestly', async () => {
  const badCases = [
    { schemaVersion: 'quiz.v99', id: 'q-bad1', subjectId: 'MT101', title: 'اختبار', questions: [] },
    { schemaVersion: 'quiz.v1', id: 'q-bad2', subjectId: 'CS999', title: 'اختبار', questions: [{ id: 'q1', type: 'true_false', prompt: 'سؤال', correctOptionId: 'true', points: 1 }] },
    { schemaVersion: 'quiz.v1', id: 'q-bad3', subjectId: 'PF101', title: 'اختبار', questions: [{ id: 'q1', type: 'single_choice', prompt: 'سؤال', options: [{ id: 'a', text: '1' }, { id: 'b', text: '2' }], correctOptionId: 'z', points: 2 }] },
    { schemaVersion: 'quiz.v1', id: 'q-bad4', subjectId: 'PF101', title: 'اختبار', questions: [{ id: 'q1', type: 'true_false', prompt: '<script>evil()</script>', correctOptionId: 'true', points: 1 }] }
  ];
  for (const c of badCases) assert.equal(validateQuizImport(c).ok, false);
  assert.equal(validateQuizImport('{}', { byteLength: 600 * 1024 }).ok, false);

  const store = makeFreshStore();
  await store.login({ localAccountId: 'uid-owner-mohsen' });
  await assert.rejects(() => store.savePracticeQuiz(badCases[2]));
  assert.equal(store.state.practiceQuizzes.length, 0);

  // Grading a stripped quiz WITHOUT answer keys must throw (never silently score 0!)
  assert.throws(() => gradeQuizAttempt({
    id: 'x', subjectId: 'MT101', answerVisibility: 'after_submit',
    questions: [{ id: 'q1', type: 'true_false', points: 2 }]
  }, { q1: 'true' }, {}), /غير مكتملة/);
});

test('4.3 Firebase quiz key separation: score_only rejected on Spark; practiceQuizzes has ZERO keys; open keys obey Owner flag', async () => {
  const exText = fs.readFileSync(path.join(ROOT, 'templates/quiz-example.v1.json'), 'utf8');
  const env = createMockFirebaseEnv();
  env.cloudDocs.set('admins/uid-mohsen', {
    displayName: 'محسن', email: 'mohsen@example.com', role: 'owner', active: true, permissions: {}
  });
  env.cloudDocs.set('settings/portal', {
    portalName: 'بوابة شعبة B', activeSemesterId: '2026-2027-s1', allowOpenKeyClientQuizzes: false
  });

  const adminStore = new PortalStore({
    firebaseConfig: { projectId: 'it-student-portal-bcfc5' },
    firebaseAdapter: env.createAdapter(),
    functionsGradingEnabled: false
  });
  const studentStore = new PortalStore({
    firebaseConfig: { projectId: 'it-student-portal-bcfc5' },
    firebaseAdapter: env.createAdapter({ isolatedAuth: true }),
    functionsGradingEnabled: false
  });
  await adminStore.init({ isAdminSurface: true });
  await studentStore.init({ isAdminSurface: false });
  await adminStore.login({ email: 'mohsen@example.com', password: 'Password123!' });

  // score_only MUST be blocked when Cloud Functions grading is not enabled!
  const hiddenPayload = JSON.parse(exText);
  hiddenPayload.id = 'mt101-hidden-01';
  hiddenPayload.answerVisibility = 'score_only';
  await assert.rejects(() => adminStore.savePracticeQuiz(hiddenPayload, { publishImmediately: true }), /Blaze|gradePracticeQuiz/);

  // Publish normal open-key quiz while allowOpenKeyClientQuizzes === false
  const pubQuiz = await adminStore.savePracticeQuiz(exText, { publishImmediately: true });
  const rawCloudQuiz = env.cloudDocs.get(`practiceQuizzes/${pubQuiz.id}`);
  assert.ok(rawCloudQuiz, 'Public quiz doc must exist');
  assert.equal('questions' in rawCloudQuiz, false, 'Firestore public quiz MUST NOT contain correctOptionId');
  assert.equal('modelAnswer' in env.cloudDocs.get(`practiceQuizzes/${pubQuiz.id}/questions/003`), false, 'Firestore public quiz MUST NOT contain modelAnswer');
  assert.ok(env.cloudDocs.has(`quizKeys/${pubQuiz.id}`), 'Private quizKeys doc MUST be written');
  assert.equal(env.cloudDocs.has(`practiceQuizOpenKeys/${pubQuiz.id}`), false, 'Open keys MUST NOT be published before Owner opts in');

  await new Promise(resolve => setImmediate(resolve));
  // Student cannot submit client_open_key quiz while Owner flag is false
  await assert.rejects(() => studentStore.submitPracticeQuiz(pubQuiz.id, { 'mt-q1': 'opt2' }), /لم يفعّل مالك البوابة/);

  // Owner opts in -> practiceQuizOpenKeys is synced atomically -> student grades cleanly!
  await adminStore.updatePortalSettings({ allowOpenKeyClientQuizzes: true });
  assert.ok(env.cloudDocs.has(`practiceQuizOpenKeys/${pubQuiz.id}`), 'Open keys synced when Owner opts in');
  const res = await studentStore.submitPracticeQuiz(pubQuiz.id, { 'mt-q1': 'opt2', 'mt-q2': 'false', 'mt-q4': 'إجابة' });
  assert.equal(res.earnedPoints, 2);
  assert.equal(res.autoGradablePoints, 6);
  assert.equal(res.isOfficialGrade, false);

  // Unpublishing removes practiceQuizOpenKeys immediately!
  await adminStore.setPracticeQuizStatus(pubQuiz.id, 'draft');
  assert.equal(env.cloudDocs.has(`practiceQuizOpenKeys/${pubQuiz.id}`), false, 'Unpublishing must delete open keys doc');
  assert.equal(projectQuizForStudent(pubQuiz).questions[0].correctOptionId, undefined);
});

// ============================================================================
// 5. SEMINARS & JSON/CSV IMPORTER (STRICT 1..4, STRING-ONLY, ZERO PII)
// ============================================================================
test('5.1 Bundled seminar JSON & CSV templates pass validator; nested object members & phone/email PII rejected', () => {
  const jTpl = fs.readFileSync(path.join(ROOT, 'templates/seminars-template.v1.json'), 'utf8');
  const jEx = fs.readFileSync(path.join(ROOT, 'templates/seminars-example.v1.json'), 'utf8');
  const cTpl = fs.readFileSync(path.join(ROOT, 'templates/seminars-template.v1.csv'), 'utf8');
  assert.equal(validateSeminarImport(jTpl, { format: 'json', targetSubjectId: 'PF101' }).ok, true);
  assert.equal(validateSeminarImport(jEx, { format: 'json', targetSubjectId: 'PF101' }).ok, true);
  assert.equal(validateSeminarImport(cTpl, { format: 'csv', targetSubjectId: 'PF101' }).ok, true);

  // Reject nested member object carrying phone PII
  const nestedPii = validateSeminarImport({
    schemaVersion: 'seminars.v1',
    subjectId: 'PF101',
    groups: [{ id: 'g-pii', subjectId: 'PF101', groupNumber: 1, members: [{ name: 'أحمد', phone: '07701234567' }] }]
  }, { targetSubjectId: 'PF101' });
  assert.equal(nestedPii.ok, false);

  const phoneStr = validateSeminarImport({
    schemaVersion: 'seminars.v1',
    subjectId: 'PF101',
    groups: [{ id: 'g-ph', subjectId: 'PF101', groupNumber: 1, members: ['أحمد +9647701234567'] }]
  }, { targetSubjectId: 'PF101' });
  assert.equal(phoneStr.ok, false);
});

test('5.2 Strict max-4 member cap, cross-course allowed, same-course duplicate blocked, postponement keeps turnOrder', async () => {
  const store = makeFreshStore();
  await store.login({ localAccountId: 'uid-owner-mohsen' });

  await assert.rejects(() => store.saveSeminarGroup({
    subjectId: 'PF101', groupNumber: 1, turnOrder: 1,
    members: ['أحمد علي', 'سجاد حسن', 'مصطفى كريم', 'علي حسين', 'زيد طارق']
  }), /4/);

  const g1 = await store.saveSeminarGroup({
    subjectId: 'PF101', groupNumber: 1, turnOrder: 1, topic: 'الخوارزميات',
    members: ['أحمد علي حسن', 'سجاد حسن كريم', 'مصطفى كريم جاسم', 'علي حسين مهدي'],
    scheduledDateISO: '2027-01-07T14:30:00+03:00',
    attachments: [{ title: 'عرض المجموعة 1', url: 'https://drive.google.com/file/d/g1/view' }]
  });
  assert.equal(g1.members.length, 4);
  assert.equal(g1.isDeleted, false);

  const gAp = await store.saveSeminarGroup({
    subjectId: 'AP101', groupNumber: 1, turnOrder: 1, topic: 'Word 2016',
    members: ['أحمد علي حسن', 'نور الهدى سالم']
  });
  assert.equal(gAp.subjectId, 'AP101');

  await assert.rejects(() => store.saveSeminarGroup({
    subjectId: 'PF101', groupNumber: 2, turnOrder: 2,
    members: ['أحمد علي حسن', 'حيدر علاء']
  }), /مسجّل مسبقاً/);

  const postponed = await store.saveSeminarGroup({ ...g1, status: 'postponed', scheduledDateISO: null, postponementReason: 'عطلة' });
  assert.equal(postponed.turnOrder, 1);
  assert.equal(postponed.previousDateISO, '2027-01-07T14:30:00+03:00');
  assert.equal(listPublicSeminars(store.state.seminars, { searchStudent: 'سجاد حسن' }).length, 1);
  assert.equal(stripPrivateContactFields({ members: ['س'], phone: '07701234567' }).phone, undefined);
});

// ============================================================================
// 6. AUTO TASKS, SOFT DELETE/RESTORE (deleteField), SCHEDULE COPY & CLOUD RESTORE
// ============================================================================
test('6.1 Auto gap tasks close automatically once fixed; validateBackupPayload checks relational integrity', async () => {
  const store = makeFreshStore();
  await store.login({ localAccountId: 'uid-owner-mohsen' });

  assert.ok(computeAutoGapTasks(store.state).some(t => t.id === 'auto-math-sol-mhw-2'));
  const hw2 = store.state.mathHomeworks.find(h => h.id === 'mhw-2');
  await store.saveMathHomework({ ...hw2, solutionSteps: ['الخطوة 1: 3x <= 12', 'الخطوة 2: x <= 4'], solutionStatus: 'complete' });
  assert.ok(!computeAutoGapTasks(store.state).some(t => t.id === 'auto-math-sol-mhw-2'));

  const backup = store.exportBackup();
  assert.equal(validateBackupPayload(backup).ok, true);

  // Corrupt semester reference in backup MUST fail validation
  const badBackup = structuredClone(backup);
  badBackup.data.portalSettings.activeSemesterId = 'non-existent-sem';
  assert.equal(validateBackupPayload(badBackup).ok, false);
});

test('6.2 Firebase public queries include isDeleted==false; soft-delete & restore genuinely remove deletedAt via deleteField(); unauthorized restore rejected', async () => {
  const env = createMockFirebaseEnv();
  env.cloudDocs.set('admins/uid-mohsen', {
    displayName: 'محسن', email: 'mohsen@example.com', role: 'owner', active: true, permissions: {}
  });
  env.cloudDocs.set('admins/uid-assistant', {
    displayName: 'مساعد', email: 'assistant@example.com', role: 'assistant', active: true,
    permissions: { manageContent: true, manageMath: false, manageExams: false, manageQuizzes: false, manageSeminars: false, importAndPublish: false, editSchedule: false, manageTasks: false }
  });
  env.cloudDocs.set('settings/portal', { activeSemesterId: '2026-2027-s1', portalName: 'بوابة شعبة B' });

  const ownerStore = new PortalStore({ firebaseConfig: { projectId: 'it-student-portal-bcfc5' }, firebaseAdapter: env.createAdapter() });
  await ownerStore.init({ isAdminSurface: true });

  // Verify ALL 6 public content queries match firestore.rules with `isDeleted == false`!
  for (const col of ['materials', 'mathHomeworks', 'announcements', 'practiceQuizzes']) {
    const q = env.capturedQueries.find(x => x.col === col);
    assert.ok(q, `Expected query for ${col}`);
    assert.ok(q.filters.some(f => f.field === 'status' && f.value === 'published'), `${col} must filter status==published`);
    assert.ok(q.filters.some(f => f.field === 'isDeleted' && f.value === false), `${col} must filter isDeleted==false`);
  }
  for (const col of ['examAnnouncements', 'seminars']) {
    const q = env.capturedQueries.find(x => x.col === col);
    assert.ok(q, `Expected query for ${col}`);
    assert.ok(q.filters.some(f => f.field === 'publishStatus' && f.value === 'published'), `${col} must filter publishStatus==published`);
    assert.ok(q.filters.some(f => f.field === 'isDeleted' && f.value === false), `${col} must filter isDeleted==false`);
  }

  await ownerStore.login({ email: 'mohsen@example.com', password: 'Password123!' });
  const hw = await ownerStore.saveMathHomework({ number: 1, title: 'واجب 1', questionsText: 'س', status: 'published' });
  await ownerStore.softDeleteEntity('mathHomeworks', hw.id, 'manageMath');
  assert.equal(env.cloudDocs.get(`mathHomeworks/${hw.id}`).isDeleted, true);
  assert.ok(env.cloudDocs.get(`mathHomeworks/${hw.id}`).deletedAt);
  const trashId = ownerStore.state.trash[0].trashId;

  // Restore as Owner -> `isDeleted: false`, `deletedAt` genuinely REMOVED, trash doc deleted!
  await ownerStore.restoreFromTrash(trashId);
  const restoredDoc = env.cloudDocs.get(`mathHomeworks/${hw.id}`);
  assert.equal(restoredDoc.isDeleted, false);
  assert.equal('deletedAt' in restoredDoc, false, 'deletedAt MUST be removed via deleteField()');
  assert.equal('deletedBy' in restoredDoc, false);
  assert.equal(env.cloudDocs.has(`trash/${trashId}`), false, 'Trash doc must be deleted atomically');

  // Unauthorized assistant (lacks manageMath) MUST be rejected when restoring mathHomeworks!
  await ownerStore.softDeleteEntity('mathHomeworks', hw.id, 'manageMath');
  const trashId2 = ownerStore.state.trash[0].trashId;
  await ownerStore.logout();

  await ownerStore.login({ email: 'assistant@example.com', password: 'Password123!' });
  await assert.rejects(() => ownerStore.restoreFromTrash(trashId2), /صلاحية/);
  assert.equal(env.cloudDocs.has(`trash/${trashId2}`), true, 'Trash doc must stay intact on denied restore');
  assert.equal(isSoftDeleted(env.cloudDocs.get(`mathHomeworks/${hw.id}`)), true);
});

test('6.3 Live settings sync, startNewSemester(copySchedule) persisted to Firestore, and real cloud backup restore verified by fresh client', async () => {
  const env = createMockFirebaseEnv();
  env.cloudDocs.set('admins/uid-mohsen', {
    displayName: 'محسن', email: 'mohsen@example.com', role: 'owner', active: true, permissions: {}
  });
  env.cloudDocs.set('settings/portal', {
    portalName: 'بوابة شعبة B', shortTitle: 'بوابة شعبة B', footerText: 'بإدارة محسن',
    activeSemesterId: '2026-2027-s1', academicYear: '2026 / 2027', semesterName: 'الفصل الأول', allowOpenKeyClientQuizzes: false
  });

  const adminStore = new PortalStore({ firebaseConfig: { projectId: 'it-student-portal-bcfc5' }, firebaseAdapter: env.createAdapter() });
  const studentStore = new PortalStore({ firebaseConfig: { projectId: 'it-student-portal-bcfc5' }, firebaseAdapter: env.createAdapter({ isolatedAuth: true }) });
  await adminStore.init({ isAdminSurface: true });
  await studentStore.init({ isAdminSurface: false });
  await adminStore.login({ email: 'mohsen@example.com', password: 'Password123!' });

  // Migrate initial seed to Firestore
  await adminStore.applyCloudMigration();
  assert.equal(studentStore.getPublicState().schedule.length, 6);

  // Live settings sync (no refresh required!)
  await adminStore.updatePortalSettings({ portalName: 'بوابة B المحدّثة' });
  assert.equal(studentStore.getPublicState().portalSettings.portalName, 'بوابة B المحدّثة');

  // Snapshot backup BEFORE semester transition (also inject a legacy quiz with embedded key to prove restore strips it!)
  const backup = adminStore.exportBackup();
  backup.data.practiceQuizzes = [{
    schemaVersion: 'quiz.v1', id: 'legacy-q1', subjectId: 'PF101', semesterId: '2026-2027-s1',
    title: 'اختبار قديم بمفتاح مدمج', answerVisibility: 'after_submit', status: 'published',
    questions: [{ id: 'q1', type: 'true_false', prompt: 'سؤال؟', options: [{ id: 'true', text: 'صح' }, { id: 'false', text: 'خطأ' }], correctOptionId: 'true', explanation: 'شرح قديم', points: 1 }]
  }];

  // Start new semester with copySchedule: true -> MUST persist 6 copied schedule slots with deterministic IDs!
  await adminStore.startNewSemester({ id: '2026-2027-s2', academicYear: '2026 / 2027', name: 'الفصل الثاني', copySchedule: true });
  assert.equal(env.cloudDocs.has('schedule/sch-5__2026-2027-s2'), true);
  assert.equal(studentStore.getPublicState().portalSettings.activeSemesterId, '2026-2027-s2');
  assert.equal(studentStore.getPublicState().schedule.length, 6);
  // Original 6 slots untouched!
  assert.equal(env.cloudDocs.get('schedule/sch-5').semesterId, '2026-2027-s1');

  // Cloud backup restore writes to Firestore & strips legacy quiz key from practiceQuizzes!
  const restoreRes = await adminStore.applyRestore(JSON.stringify(backup));
  assert.ok(restoreRes.batchesCommitted >= 1);
  assert.ok(restoreRes.rollbackSnapshot);
  assert.equal('correctOptionId' in env.cloudDocs.get('practiceQuizzes/legacy-q1/questions/000'), false);
  assert.equal(env.cloudDocs.get('quizKeys/legacy-q1').answersByQuestionId.q1.correctOptionId, 'true');

  // Independent fresh client after "refresh" sees restored semester!
  const freshClient = new PortalStore({ firebaseConfig: { projectId: 'it-student-portal-bcfc5' }, firebaseAdapter: env.createAdapter({ isolatedAuth: true }) });
  await freshClient.init({ isAdminSurface: false });
  assert.equal(freshClient.getPublicState().portalSettings.activeSemesterId, '2026-2027-s1');
  assert.equal(freshClient.getPublicState().schedule.length, 6);

  // Mid-batch failure reports honest partial failure (never fakes success)
  env.setFailBatchOnCommit(1);
  await assert.rejects(() => adminStore.applyRestore(JSON.stringify(backup)), /توقفت العملية عند الدفعة/);
});

// ============================================================================
// 7. AUTH RACE SAFETY, DUAL CACHES, AUDIT LOG INTEGRITY & PRODUCTION ISOLATION
// ============================================================================
test('6.4 Large rollback is durable before partial restore and recoverable after refresh', async () => {
  const env = createMockFirebaseEnv();
  env.cloudDocs.set('admins/uid-mohsen', { displayName: 'محسن', role: 'owner', active: true, permissions: {} });
  env.cloudDocs.set('settings/portal', { activeSemesterId: '2026-2027-s1' });
  for (let i = 0; i < 450; i++) env.cloudDocs.set(`announcements/ann-large-${i}`, {
    id: `ann-large-${i}`, title: `تبليغ ${i}`, body: 'ن'.repeat(1600),
    semesterId: '2026-2027-s1', status: 'published', isDeleted: false
  });
  const store = new PortalStore({ firebaseConfig: { projectId: 'test-only' }, firebaseAdapter: env.createAdapter() });
  await store.init({ isAdminSurface: true });
  await store.login({ email: 'mohsen@example.com', password: 'not-a-real-password' });
  const incoming = store.exportBackup();
  for (const a of incoming.data.announcements) a.title += ' تحديث';
  let delivered = null;
  env.setFailBatchOnCommit(3); // rollback chunk batch, first data batch, then fail second data batch
  await assert.rejects(() => store.applyRestore(JSON.stringify(incoming), {
    onRollbackReady: snapshot => { delivered = snapshot; }
  }), err => Boolean(err.completedBatches === 1 && err.rollbackId && err.rollbackSnapshot));
  assert.ok(new TextEncoder().encode(JSON.stringify(delivered)).length > 850_000);
  const fresh = new PortalStore({ firebaseConfig: { projectId: 'test-only' }, firebaseAdapter: env.createAdapter() });
  await fresh.init({ isAdminSurface: true });
  const recovered = await fresh.loadLatestRollback();
  assert.equal(recovered.data.announcements.length, 450);
  assert.equal(recovered.data.announcements[0].title.endsWith('تحديث'), false);
  assert.equal(recovered.data.announcements[0].body, 'ن'.repeat(1600));
});

test('7.1 Unconfigured production mode refuses mock sessions and writes', async () => {
  const prodUnconfigured = new PortalStore({ firebaseConfig: null, allowLocalPreview: false });
  assert.equal(prodUnconfigured.mode, 'unconfigured');
  await assert.rejects(() => prodUnconfigured.login({ localAccountId: 'uid-owner-mohsen' }), /Firebase/);
  await assert.rejects(() => prodUnconfigured.saveAnnouncement({ title: 'x', body: 'y' }), /Firebase/);
});

test('7.2 Auth generation race safety: delayed role getDoc after logout CANNOT restore admin; late public snapshot CANNOT wipe admin drafts; audit errors surfaced', async () => {
  const env = createMockFirebaseEnv();
  env.cloudDocs.set('admins/uid-mohsen', {
    displayName: 'محسن', email: 'mohsen@example.com', role: 'owner', active: true, permissions: {}
  });
  env.cloudDocs.set('settings/portal', { activeSemesterId: '2026-2027-s1', portalName: 'بوابة شعبة B' });

  const store = new PortalStore({ firebaseConfig: { projectId: 'it-student-portal-bcfc5' }, firebaseAdapter: env.createAdapter() });
  await store.init({ isAdminSurface: true });

  // Inject delayed getDoc(admins/uid-mohsen) and logout BEFORE it resolves!
  let releaseRoleDoc;
  env.setGetDocHook(async (col, id) => {
    if (col === 'admins' && id === 'uid-mohsen') {
      await new Promise(res => { releaseRoleDoc = res; });
    }
  });

  env.forceAuthUser({ uid: 'uid-mohsen', email: 'mohsen@example.com' });
  const verifyPromise = store._verifyAndActivateAdminSession({ uid: 'uid-mohsen', email: 'mohsen@example.com' }, ++store._authGen);
  await new Promise(r => setTimeout(r, 10));
  assert.ok(releaseRoleDoc, 'getDoc must be in flight');

  // Logout happens while getDoc is still pending!
  await store.logout();
  assert.equal(store.currentAdmin, null);

  // Now delayed getDoc finally resolves -> generation guard MUST drop it!
  releaseRoleDoc();
  await verifyPromise;
  assert.equal(store.currentAdmin, null, 'Stale getDoc completing after logout MUST NOT restore currentAdmin');
  assert.equal(env.getColListenersCount('admins'), 0, 'Stale getDoc MUST NOT attach admin listeners');

  // Now clear hook, login cleanly, save a DRAFT material, and force a late public snapshot!
  env.setGetDocHook(null);
  await store.login({ email: 'mohsen@example.com', password: 'Password123!' });
  await store.saveMaterial({ subjectId: 'PF101', title: 'مسودة محمية', url: 'https://drive.google.com/file/d/x/view', status: 'draft' });
  env.emitCol('materials'); // triggers public listener (published-only)
  assert.ok(store.state.materials.some(m => m.title === 'مسودة محمية'), 'Late public snapshot MUST NOT wipe admin drafts!');

  // Audit log binds actorId, actorRole & serverCreatedAt, and surfaces failures honestly
  const latestLog = [...env.cloudDocs.values()].find(v => v.action === 'create_material');
  assert.equal(latestLog.actorId, 'uid-mohsen');
  assert.equal(latestLog.actorRole, 'owner');
  assert.ok(latestLog.serverCreatedAt, 'Audit log must include serverCreatedAt');

  env.setFailActivityLogWrite(true);
  await store.saveAnnouncement({ title: 'اختبار فشل التدقيق', body: 'نص', status: 'published' });
  assert.ok(store.cloudStatus.lastAuditError.length > 0, 'Audit log write failures must be recorded honestly');

  // Logout failure stays honest; successful logout purges memory & listeners
  env.setFailSignOut(true);
  await assert.rejects(() => store.logout(), /تعذر تسجيل الخروج/);
  assert.notEqual(store.currentAdmin, null);

  env.setFailSignOut(false);
  const unsubsBefore = env.getUnsubscribedCount();
  await store.logout();
  assert.equal(store.currentAdmin, null);
  assert.equal(store.state.admins.length, 0);
  assert.equal(store.state.activityLog.length, 0);
  assert.deepEqual(store.state.quizKeys, {});
  assert.ok(env.getUnsubscribedCount() > unsubsBefore);
});

// ============================================================================
// 8. DYNAMIC BAGHDAD SCHEDULE SUMMARY & PRODUCTION BUILD/DEVPREVIEW GUARDS
// ============================================================================
test('8.1 Dynamic Baghdad schedule summary handles all 11 fixed-time, rollover, TZ, empty, and custom schedule cases', () => {
  const bSlots = SECTION_B_SCHEDULE_BASELINE.map(s => ({ ...s, semesterId: '2026-2027-s1', isDeleted: false }));

  // 1. Thursday 2026-12-24 18:29 Baghdad -> still Thursday today
  const thu1829 = resolveHomeScheduleSummary(bSlots, { semesterId: '2026-2027-s1', nowInput: '2026-12-24T18:29:00+03:00' });
  assert.equal(thu1829.kind, 'today');
  assert.equal(thu1829.isToday, true);
  assert.equal(thu1829.dateKey, '2026-12-24');
  assert.equal(thu1829.heading, 'محاضرات اليوم — الخميس');
  assert.equal(thu1829.slots.length, 2);

  // 2. Thursday 2026-12-24 18:30 Baghdad -> immediately advances to Tuesday 2026-12-29
  const thu1830 = resolveHomeScheduleSummary(bSlots, { semesterId: '2026-2027-s1', nowInput: '2026-12-24T18:30:00+03:00' });
  assert.equal(thu1830.kind, 'upcoming');
  assert.equal(thu1830.isToday, false);
  assert.equal(thu1830.dateKey, '2026-12-29');
  assert.equal(thu1830.offsetDays, 5);
  assert.equal(thu1830.heading, 'المحاضرات القادمة — الثلاثاء');
  assert.equal(thu1830.slots.length, 2);

  // 3. Before first class on Tuesday 2026-12-29 09:00 -> Tuesday today
  const tueMorning = resolveHomeScheduleSummary(bSlots, { semesterId: '2026-2027-s1', nowInput: '2026-12-29T09:00:00+03:00' });
  assert.equal(tueMorning.kind, 'today');
  assert.equal(tueMorning.heading, 'محاضرات اليوم — الثلاثاء');
  assert.equal(tueMorning.dateKey, '2026-12-29');

  // 4. Between two classes on Tuesday 2026-12-29 16:30 -> still Tuesday today
  const tueBetween = resolveHomeScheduleSummary(bSlots, { semesterId: '2026-2027-s1', nowInput: '2026-12-29T16:30:00+03:00' });
  assert.equal(tueBetween.kind, 'today');
  assert.equal(tueBetween.heading, 'محاضرات اليوم — الثلاثاء');

  // 5. Non-study day Friday 2026-12-25 12:00 -> next Tuesday 2026-12-29
  const friNoon = resolveHomeScheduleSummary(bSlots, { semesterId: '2026-2027-s1', nowInput: '2026-12-25T12:00:00+03:00' });
  assert.equal(friNoon.kind, 'upcoming');
  assert.equal(friNoon.dateKey, '2026-12-29');
  assert.equal(friNoon.heading, 'المحاضرات القادمة — الثلاثاء');

  // 6. Start of new week Sunday 2026-12-27 08:00 -> next Tuesday 2026-12-29
  const sunMorning = resolveHomeScheduleSummary(bSlots, { semesterId: '2026-2027-s1', nowInput: '2026-12-27T08:00:00+03:00' });
  assert.equal(sunMorning.kind, 'upcoming');
  assert.equal(sunMorning.dateKey, '2026-12-29');
  assert.equal(sunMorning.heading, 'المحاضرات القادمة — الثلاثاء');

  // 7. Month rollover Thursday 2026-04-30 18:30 -> Tuesday 2026-05-05
  const monthRoll = resolveHomeScheduleSummary(bSlots, { semesterId: '2026-2027-s1', nowInput: '2026-04-30T18:30:00+03:00' });
  assert.equal(monthRoll.kind, 'upcoming');
  assert.equal(monthRoll.dateKey, '2026-05-05');

  // 8. Year rollover Thursday 2026-12-31 18:30 -> Tuesday 2027-01-05
  const yearRoll = resolveHomeScheduleSummary(bSlots, { semesterId: '2026-2027-s1', nowInput: '2026-12-31T18:30:00+03:00' });
  assert.equal(yearRoll.kind, 'upcoming');
  assert.equal(yearRoll.dateKey, '2027-01-05');

  // 9. Device-timezone independence (UTC / -05:00 / +09:00 instants map to Baghdad 18:29 vs 18:30)
  assert.equal(resolveHomeScheduleSummary(bSlots, { nowInput: '2026-12-24T15:29:00Z' }).kind, 'today');
  assert.equal(resolveHomeScheduleSummary(bSlots, { nowInput: '2026-12-24T15:30:00Z' }).kind, 'upcoming');
  assert.equal(resolveHomeScheduleSummary(bSlots, { nowInput: '2026-12-24T10:29:00-05:00' }).kind, 'today');
  assert.equal(resolveHomeScheduleSummary(bSlots, { nowInput: '2026-12-25T00:30:00+09:00' }).kind, 'upcoming');

  // 10. Empty schedule, malformed slots & invalid timestamp handled cleanly without crashing/looping
  assert.equal(resolveHomeScheduleSummary([], { nowInput: '2026-12-24T12:00:00+03:00' }).kind, 'empty');
  assert.equal(resolveHomeScheduleSummary([{ day: 9, start: '99:99', end: '10:00' }], { nowInput: '2026-12-24T12:00:00+03:00' }).kind, 'empty');
  assert.equal(resolveHomeScheduleSummary(bSlots, { nowInput: 'invalid-date' }).kind, 'invalid_time');
  assert.equal(parseTimeHHMM('18:30'), 1110);
  assert.equal(parseTimeHHMM('25:00'), null);

  // 11. Custom modified schedule (Sunday 10:00-12:00) + excludedDates proves zero hardcoded days/times!
  const customSlots = [{ id: 'c1', subjectId: 'PF101', day: 0, start: '10:00', end: '12:00', timeLabel: '10:00 - 12:00 ص', room: 'Lab 1', semesterId: '2026-2027-s1', isDeleted: false }];
  assert.equal(resolveHomeScheduleSummary(customSlots, { nowInput: '2026-12-27T11:59:00+03:00' }).kind, 'today');
  const nextSun = resolveHomeScheduleSummary(customSlots, { nowInput: '2026-12-27T12:00:00+03:00' });
  assert.equal(nextSun.kind, 'upcoming');
  assert.equal(nextSun.dateKey, '2027-01-03');
  assert.equal(nextSun.offsetDays, 7);

  // Excluded date skips 2026-12-29 and jumps to next week's Wednesday 2026-12-30
  const withExcluded = bSlots.map(s => s.day === 2 ? { ...s, excludedDates: ['2026-12-29'] } : s);
  const skipTue = resolveHomeScheduleSummary(withExcluded, { nowInput: '2026-12-24T18:30:00+03:00' });
  assert.equal(skipTue.dateKey, '2026-12-30');
  assert.equal(skipTue.heading, 'المحاضرات القادمة — الأربعاء');
});

test('8.2 Production devPreview isolation, build marker metadata, and Home ordering invariant', () => {
  assert.equal(isExplicitDevPreviewAllowed({ hostname: 'novermaxeyt-collab.github.io', search: '?devPreview=1' }), false);
  assert.equal(isExplicitDevPreviewAllowed({ hostname: 'example.com', search: '?devPreview=1' }), false);
  assert.equal(isExplicitDevPreviewAllowed({ hostname: 'localhost', search: '' }), false);
  assert.equal(isExplicitDevPreviewAllowed({ hostname: 'localhost', search: '?devPreview=1' }), true);
  assert.equal(isExplicitDevPreviewAllowed({ hostname: '127.0.0.1', search: '?devPreview=1' }), true);

  for (const htmlFile of ['index.html', 'admin.html']) {
    const html = fs.readFileSync(path.join(ROOT, htmlFile), 'utf8');
    assert.match(html, /<meta name="portal-build" content="2026\.12\.24-b3"/);
  }

  // Verify approved home section order in student-app.js source
  const studentSrc = fs.readFileSync(path.join(ROOT, 'src/ui/student-app.js'), 'utf8');
  const iAnn = studentSrc.indexOf('id="homeAnnouncementsSection"');
  const iExam = studentSrc.indexOf('id="homeExamsSection"');
  const iCourses = studentSrc.indexOf('id="homeCoursesSection"');
  const iSched = studentSrc.indexOf('id="homeScheduleSummarySection"');
  assert.ok(iAnn > 0 && iAnn < iExam && iExam < iCourses && iCourses < iSched, 'Home sections must follow: Announcements -> Exams -> Courses -> Schedule Summary');
});
