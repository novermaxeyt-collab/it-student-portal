import { COURSE_IDS, MAX_SEMINAR_MEMBERS, TRASH_RETENTION_DAYS } from './constants.js';
import { assertRoleMutationAllowed, hasPermission, isActiveAdmin, ROLES } from './rbac.js';
import { cleanDisplayName, sanitizeUrl, stripPrivateContactFields } from './sanitize.js';
import { createInitialPortalState } from './seed-data.js';
import { getBaghdadParts } from './time.js';
import {
  findDangerousFields,
  validateQuizImport,
  validateSeminarImport,
  validateSingleSeminarGroup
} from './validators.js';
import { buildPostponedExamPatch } from '../features/announcements-exams.js';
import { buildPostponedSeminarPatch } from '../features/seminar-engine.js';
import { createBackupSnapshot, previewBackupRestore, transitionToNewSemester } from '../features/backup-archive.js';
import { gradeQuizAttempt, projectQuizForStudent } from '../features/quiz-engine.js';

const LOCAL_STORAGE_KEY = 'section_b_portal_state_v1';
const LOCAL_SESSION_KEY = 'section_b_admin_session_v1';

/**
 * Unified Portal Store:
 * - Connects to Firebase (Auth, Firestore, Storage, Functions) when `window.PORTAL_FIREBASE` is provided.
 * - Falls back cleanly and transparently to Local Workspace Mode when Firebase config is null
 *   (NEVER pretends Firebase Auth/Firestore is connected when it is not!).
 * - Enforces RBAC, anti-escalation, seminar max-4, quiz validation, soft delete + 30-day trash,
 *   idempotency, and audit logging on every mutation.
 */
export class PortalStore {
  constructor({ firebaseConfig = null, storageBackend = null, initialState = null } = {}) {
    this.firebaseConfig = firebaseConfig;
    this.mode = firebaseConfig ? 'firebase' : 'local_preview';
    this.storageBackend = storageBackend || (typeof localStorage !== 'undefined' ? localStorage : null);
    this.firebase = null;
    this.currentAdmin = null;
    this.listeners = new Set();
    this.recentMutationKeys = new Set(); // idempotency guard against duplicate retry submissions
    this.state = initialState ? structuredClone(initialState) : this._loadInitialLocalState();
  }

  _loadInitialLocalState() {
    if (this.storageBackend) {
      try {
        const raw = this.storageBackend.getItem(LOCAL_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.section === 'B' && Array.isArray(parsed.courses)) {
            return parsed;
          }
        }
      } catch {
        // Corrupted local cache -> recover cleanly from grounded seed
      }
    }
    return createInitialPortalState();
  }

  _persistLocal() {
    if (this.mode !== 'local_preview' || !this.storageBackend) return;
    try {
      this.storageBackend.setItem(LOCAL_STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // Ignore quota errors gracefully
    }
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _notify() {
    for (const fn of this.listeners) {
      try { fn(this.state, this.currentAdmin); } catch { /* listener error isolated */ }
    }
  }

  async init() {
    if (this.firebaseConfig && typeof window !== 'undefined') {
      try {
        const base = 'https://www.gstatic.com/firebasejs/11.10.0/';
        const [appMod, dbMod, authMod, storageMod, fnMod] = await Promise.all(
          ['app', 'firestore', 'auth', 'storage', 'functions'].map(n => import(`${base}firebase-${n}.js`))
        );
        const app = appMod.initializeApp(this.firebaseConfig);
        this.firebase = {
          appMod, dbMod, authMod, storageMod, fnMod,
          db: dbMod.getFirestore(app),
          auth: authMod.getAuth(app),
          storage: storageMod.getStorage(app),
          functions: fnMod.getFunctions(app)
        };
        await this._loadFromFirestorePublic();
        authMod.onAuthStateChanged(this.firebase.auth, async (user) => {
          if (!user) {
            this.currentAdmin = null;
            this._notify();
            return;
          }
          const snap = await dbMod.getDoc(dbMod.doc(this.firebase.db, 'admins', user.uid));
          if (snap.exists() && isActiveAdmin({ id: snap.id, ...snap.data() })) {
            this.currentAdmin = { id: snap.id, ...snap.data() };
            await this._loadAdminCollectionsFromFirestore();
          } else {
            await authMod.signOut(this.firebase.auth);
            this.currentAdmin = null;
          }
          this._notify();
        });
      } catch (err) {
        this.firebaseInitError = err.message || 'تعذر الاتصال بخدمات Firebase.';
        throw err;
      }
    } else if (this.storageBackend) {
      try {
        const savedAdminId = this.storageBackend.getItem(LOCAL_SESSION_KEY);
        if (savedAdminId) {
          const found = this.state.admins.find(a => a.id === savedAdminId && isActiveAdmin(a));
          if (found) this.currentAdmin = found;
        }
      } catch { /* ignore */ }
    }
    this._notify();
    return this;
  }

  async _loadFromFirestorePublic() {
    const { dbMod, db } = this.firebase;
    const settingsSnap = await dbMod.getDoc(dbMod.doc(db, 'settings', 'portal'));
    if (settingsSnap.exists()) {
      this.state.portalSettings = { ...this.state.portalSettings, ...settingsSnap.data() };
    }
    const loadCol = async (colName) => {
      const snaps = await dbMod.getDocs(dbMod.collection(db, colName));
      return snaps.docs.map(d => ({ id: d.id, ...d.data() }));
    };
    const [courses, schedule, materials, mathHomeworks, announcements, examAnnouncements, practiceQuizzes, seminars, semesters] = await Promise.all([
      loadCol('courses'), loadCol('schedule'), loadCol('materials'), loadCol('mathHomeworks'),
      loadCol('announcements'), loadCol('examAnnouncements'), loadCol('practiceQuizzes'),
      loadCol('seminars'), loadCol('semesters')
    ]);
    if (courses.length) this.state.courses = courses;
    if (schedule.length) this.state.schedule = schedule;
    this.state.materials = materials;
    this.state.mathHomeworks = mathHomeworks;
    this.state.announcements = announcements;
    this.state.examAnnouncements = examAnnouncements;
    this.state.practiceQuizzes = practiceQuizzes;
    this.state.seminars = seminars;
    if (semesters.length) this.state.semesters = semesters;
  }

  async _loadAdminCollectionsFromFirestore() {
    if (!this.firebase || !this.currentAdmin) return;
    const { dbMod, db } = this.firebase;
    const loadCol = async (colName) => (await dbMod.getDocs(dbMod.collection(db, colName))).docs.map(d => ({ id: d.id, ...d.data() }));
    const [tasks, trash, activityLog] = await Promise.all([loadCol('tasks'), loadCol('trash'), loadCol('activityLog')]);
    this.state.tasks = tasks;
    this.state.trash = trash;
    this.state.activityLog = activityLog;
    if (this.currentAdmin.role === ROLES.OWNER) {
      this.state.admins = await loadCol('admins');
    }
  }

  // ===========================================================================
  // PUBLIC READ PROJECTIONS (Strictly published-only, ZERO drafts/admins/logs!)
  // ===========================================================================
  getPublicState() {
    const activeSemesterId = this.state.portalSettings.activeSemesterId;
    return {
      mode: this.mode,
      section: 'B',
      portalSettings: { ...this.state.portalSettings },
      semesters: (this.state.semesters || []).map(s => ({ ...s })),
      courses: (this.state.courses || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0)),
      schedule: (this.state.schedule || []).filter(s => !s.deletedAt && s.semesterId === activeSemesterId),
      allSchedules: (this.state.schedule || []).filter(s => !s.deletedAt),
      materials: (this.state.materials || []).filter(m => !m.deletedAt && m.status === 'published'),
      mathHomeworks: (this.state.mathHomeworks || []).filter(h => !h.deletedAt && h.status === 'published'),
      announcements: (this.state.announcements || []).filter(a => !a.deletedAt && a.status === 'published'),
      examAnnouncements: (this.state.examAnnouncements || []).filter(e => !e.deletedAt && e.status !== 'draft' && e.publishStatus !== 'draft'),
      practiceQuizzes: (this.state.practiceQuizzes || [])
        .filter(q => !q.deletedAt && q.status === 'published')
        .map(projectQuizForStudent),
      seminars: (this.state.seminars || [])
        .filter(g => !g.deletedAt && g.publishStatus !== 'draft')
        .map(stripPrivateContactFields)
      // Explicitly NO admins, NO drafts, NO activityLog, NO tasks, NO trash!
    };
  }

  /**
   * Grade a practice quiz via backend Cloud Function when Firebase is active & answers are hidden,
   * or locally against the store's quiz definition in Local Preview Mode.
   */
  async submitPracticeQuiz(quizId, answers) {
    const quiz = (this.state.practiceQuizzes || []).find(q => q.id === quizId && !q.deletedAt && q.status === 'published');
    if (!quiz) throw new Error('الاختبار التدريبي غير متاح أو غير منشور.');
    if (this.mode === 'firebase' && this.firebase && (quiz.hideAnswersBeforeSubmit || quiz.answerVisibility === 'score_only')) {
      const fn = this.firebase.fnMod.httpsCallable(this.firebase.functions, 'gradePracticeQuiz');
      const res = await fn({ quizId, answers });
      return res.data;
    }
    return gradeQuizAttempt(quiz, answers);
  }

  // ===========================================================================
  // AUTHENTICATION (Admin-only — Students NEVER have accounts)
  // ===========================================================================
  async login({ email, password, localAccountId = null } = {}) {
    if (this.mode === 'firebase' && this.firebase) {
      const { authMod, dbMod, auth, db } = this.firebase;
      const cred = await authMod.signInWithEmailAndPassword(auth, email, password);
      const snap = await dbMod.getDoc(dbMod.doc(db, 'admins', cred.user.uid));
      if (!snap.exists()) {
        await authMod.signOut(auth);
        throw new Error('هذا الحساب لا يملك صلاحية إدارة بوابة شعبة B.');
      }
      const profile = { id: snap.id, ...snap.data() };
      if (!isActiveAdmin(profile)) {
        await authMod.signOut(auth);
        throw new Error('تم تعطيل هذا الحساب الإداري من قِبل المالك.');
      }
      this.currentAdmin = profile;
      await this._loadAdminCollectionsFromFirestore();
      this._notify();
      return profile;
    }

    // Local Preview Mode login (strictly for local review when Firebase is not yet configured)
    const target = localAccountId
      ? this.state.admins.find(a => a.id === localAccountId)
      : this.state.admins.find(a => a.email.toLowerCase() === String(email || '').trim().toLowerCase());
    if (!target) throw new Error('بيانات الحساب غير موجودة ضمن حسابات الإدارة المحلية.');
    if (!isActiveAdmin(target)) throw new Error('تم تعطيل هذا الحساب الإداري من قِبل المالك.');
    this.currentAdmin = target;
    if (this.storageBackend) this.storageBackend.setItem(LOCAL_SESSION_KEY, target.id);
    this._notify();
    return target;
  }

  async sendPasswordReset(email) {
    const cleanEmail = String(email || '').trim();
    if (!cleanEmail || !cleanEmail.includes('@')) throw new Error('يرجى إدخال بريد إلكتروني صحيح.');
    if (this.mode === 'firebase' && this.firebase) {
      await this.firebase.authMod.sendPasswordResetEmail(this.firebase.auth, cleanEmail);
      return { ok: true, message: 'تم إرسال رابط استعادة كلمة المرور إلى بريدك الإلكتروني.' };
    }
    return {
      ok: false,
      message: 'استعادة كلمة المرور تتطلب تفعيل Firebase Authentication. في وضع المعاينة المحلي لا توجد كلمات مرور مخزّنة.'
    };
  }

  async logout() {
    if (this.mode === 'firebase' && this.firebase) {
      await this.firebase.authMod.signOut(this.firebase.auth);
    }
    this.currentAdmin = null;
    if (this.storageBackend) this.storageBackend.removeItem(LOCAL_SESSION_KEY);
    this._notify();
  }

  // ===========================================================================
  // INTERNAL GUARD & AUDIT HELPERS
  // ===========================================================================
  _requirePermission(permission) {
    // Re-verify active status from current admins list (handles instant account deactivation!)
    if (this.currentAdmin) {
      const fresh = this.state.admins.find(a => a.id === this.currentAdmin.id);
      if (fresh) this.currentAdmin = fresh;
    }
    if (!isActiveAdmin(this.currentAdmin)) {
      throw new Error('انتهت الجلسة أو تم تعطيل الحساب. يرجى تسجيل الدخول بحساب إداري فعّال.');
    }
    if (!hasPermission(this.currentAdmin, permission)) {
      throw new Error('لا تملك صلاحية تنفيذ هذه العملية. تواصل مع محسن (مالك البوابة).');
    }
    return this.currentAdmin;
  }

  _nowIso() {
    return getBaghdadParts(new Date())?.isoBaghdad || new Date().toISOString();
  }

  _checkIdempotency(idempotencyKey) {
    if (!idempotencyKey) return false;
    if (this.recentMutationKeys.has(idempotencyKey)) return true;
    this.recentMutationKeys.add(idempotencyKey);
    if (this.recentMutationKeys.size > 200) {
      const first = this.recentMutationKeys.values().next().value;
      this.recentMutationKeys.delete(first);
    }
    return false;
  }

  _logActivity(actor, action, entityType, entityId, details) {
    const entry = {
      id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      actorId: actor.id,
      actorName: actor.displayName,
      actorRole: actor.role,
      action,
      entityType,
      entityId: String(entityId || ''),
      details: cleanDisplayName(details),
      timestampISO: this._nowIso()
    };
    this.state.activityLog.unshift(entry);
    if (this.state.activityLog.length > 500) this.state.activityLog.length = 500;
    if (this.mode === 'firebase' && this.firebase) {
      const { dbMod, db } = this.firebase;
      dbMod.setDoc(dbMod.doc(db, 'activityLog', entry.id), entry).catch(() => {});
    }
    return entry;
  }

  async _syncCollectionDoc(colName, docId, data) {
    if (this.mode === 'firebase' && this.firebase) {
      const { dbMod, db } = this.firebase;
      await dbMod.setDoc(dbMod.doc(db, colName, docId), data, { merge: true });
    }
  }

  // ===========================================================================
  // ADMIN MUTATIONS (All RBAC-guarded, validated, audited)
  // ===========================================================================
  async saveCourse(coursePatch) {
    const actor = this._requirePermission('manageContent');
    const existing = this.state.courses.find(c => c.id === coursePatch.id);
    if (!existing) throw new Error('لا يمكن تغيير معرّف مادة غير موجودة لحماية العلاقات.');
    if (findDangerousFields(coursePatch).length) throw new Error('نصوص غير آمنة مرفوضة.');
    const safeUrl = coursePatch.driveFolderUrl ? sanitizeUrl(coursePatch.driveFolderUrl) : existing.driveFolderUrl;
    if (coursePatch.driveFolderUrl && !safeUrl) throw new Error('رابط مجلد Drive غير صالح.');

    // Protect immutable ID so existing files, quizzes, seminars never break
    const updated = {
      ...existing,
      nameAr: cleanDisplayName(coursePatch.nameAr || existing.nameAr),
      nameEn: cleanDisplayName(coursePatch.nameEn || existing.nameEn),
      instructor: cleanDisplayName(coursePatch.instructor || existing.instructor),
      description: cleanDisplayName(coursePatch.description ?? existing.description),
      driveFolderUrl: safeUrl,
      order: Number(coursePatch.order) || existing.order,
      sourceNotes: cleanDisplayName(coursePatch.sourceNotes ?? existing.sourceNotes),
      updatedAt: this._nowIso(),
      updatedBy: actor.displayName
    };
    this.state.courses = this.state.courses.map(c => c.id === existing.id ? updated : c);
    this._logActivity(actor, 'update_course', 'course', existing.id, `تحديث بيانات مادة ${updated.code} (${updated.nameAr})`);
    await this._syncCollectionDoc('courses', existing.id, updated);
    this._persistLocal();
    this._notify();
    return updated;
  }

  async saveMaterial(payload, { idempotencyKey = null } = {}) {
    const actor = this._requirePermission('manageContent');
    if (this._checkIdempotency(idempotencyKey)) return { duplicateSkipped: true };
    if (!COURSE_IDS.includes(payload.subjectId)) throw new Error('المادة المختارة غير صالحة.');
    if (findDangerousFields(payload).length) throw new Error('محتوى غير آمن مرفوض.');
    const cleanUrl = payload.url ? sanitizeUrl(payload.url) : '';
    if (payload.url && !cleanUrl) throw new Error('الرابط المدخل غير صالح أو غير آمن.');

    const now = this._nowIso();
    const isEdit = Boolean(payload.id && this.state.materials.some(m => m.id === payload.id));
    const item = {
      id: isEdit ? payload.id : `mat-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      subjectId: payload.subjectId,
      semesterId: payload.semesterId || this.state.portalSettings.activeSemesterId,
      title: cleanDisplayName(payload.title),
      category: payload.category || 'lecture',
      description: cleanDisplayName(payload.description || ''),
      url: cleanUrl,
      sourceType: payload.sourceType || (cleanUrl.includes('drive.google.com') ? 'drive' : 'link'),
      sourceLabel: cleanDisplayName(payload.sourceLabel || 'إضافة عبر لوحة الإدارة'),
      accessVerifiedPublic: payload.accessVerifiedPublic ?? null, // null = not checked yet (honest!)
      accessCheckedAt: payload.accessCheckedAt || null,
      orderIndex: Number(payload.orderIndex) || (this.state.materials.filter(m => m.subjectId === payload.subjectId).length + 1),
      status: payload.status || 'published',
      createdAt: isEdit ? (payload.createdAt || now) : now,
      updatedAt: now,
      updatedBy: actor.displayName
    };
    if (!item.title) throw new Error('عنوان الملف أو المحاضرة مطلوب.');

    if (isEdit) {
      this.state.materials = this.state.materials.map(m => m.id === item.id ? item : m);
    } else {
      this.state.materials.push(item);
    }
    this._logActivity(actor, isEdit ? 'update_material' : 'create_material', 'material', item.id, `${item.subjectId}: ${item.title}`);
    await this._syncCollectionDoc('materials', item.id, item);
    this._persistLocal();
    this._notify();
    return item;
  }

  async saveMathHomework(payload, { idempotencyKey = null } = {}) {
    const actor = this._requirePermission('manageMath');
    if (this._checkIdempotency(idempotencyKey)) return { duplicateSkipped: true };
    if (findDangerousFields(payload).length) throw new Error('نصوص غير آمنة مرفوضة.');

    const now = this._nowIso();
    const isEdit = Boolean(payload.id && this.state.mathHomeworks.some(h => h.id === payload.id));
    const steps = Array.isArray(payload.solutionSteps)
      ? payload.solutionSteps.map(s => String(s).trim()).filter(Boolean)
      : String(payload.solutionStepsText || '').split('\n').map(s => s.trim()).filter(Boolean);

    const safeAttachments = [];
    for (const att of (payload.attachments || [])) {
      const isDataImg = String(att.url || '').startsWith('data:image/');
      const cleanUrl = isDataImg ? att.url : sanitizeUrl(att.url);
      if (cleanUrl) {
        safeAttachments.push({
          id: att.id || `att-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          title: cleanDisplayName(att.title || 'مرفق'),
          url: cleanUrl,
          type: isDataImg ? 'image' : (att.type || 'drive')
        });
      }
    }

    const item = {
      id: isEdit ? payload.id : `mhw-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      subjectId: 'MT101',
      semesterId: payload.semesterId || this.state.portalSettings.activeSemesterId,
      number: Number(payload.number) || (this.state.mathHomeworks.length + 1),
      orderIndex: Number(payload.orderIndex) || Number(payload.number) || (this.state.mathHomeworks.length + 1),
      title: cleanDisplayName(payload.title),
      topic: cleanDisplayName(payload.topic || ''),
      date: cleanDisplayName(payload.date || ''),
      questionsText: String(payload.questionsText || '').trim(),
      solutionSteps: steps,
      solutionStatus: steps.length > 0 && payload.solutionStatus !== 'incomplete' ? 'complete' : 'incomplete',
      solutionSourceNote: cleanDisplayName(payload.solutionSourceNote || ''),
      attachments: safeAttachments,
      status: payload.status || 'draft',
      createdAt: isEdit ? (payload.createdAt || now) : now,
      updatedAt: now,
      updatedBy: actor.displayName
    };
    if (!item.title || !item.questionsText) throw new Error('عنوان الواجب ونص الأسئلة مطلوبان.');

    if (isEdit) {
      this.state.mathHomeworks = this.state.mathHomeworks.map(h => h.id === item.id ? item : h);
    } else {
      this.state.mathHomeworks.push(item);
    }
    this._logActivity(actor, isEdit ? 'update_math_homework' : 'create_math_homework', 'math_homework', item.id, `واجب #${item.number}: ${item.title}`);
    await this._syncCollectionDoc('mathHomeworks', item.id, item);
    this._persistLocal();
    this._notify();
    return item;
  }

  async saveAnnouncement(payload, { idempotencyKey = null } = {}) {
    const actor = this._requirePermission('manageContent');
    if (this._checkIdempotency(idempotencyKey)) return { duplicateSkipped: true };
    if (findDangerousFields(payload).length) throw new Error('نصوص غير آمنة مرفوضة.');
    const now = this._nowIso();
    const isEdit = Boolean(payload.id && this.state.announcements.some(a => a.id === payload.id));
    const item = {
      id: isEdit ? payload.id : `ann-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      semesterId: payload.semesterId || this.state.portalSettings.activeSemesterId,
      subjectId: COURSE_IDS.includes(payload.subjectId) ? payload.subjectId : '',
      title: cleanDisplayName(payload.title),
      body: String(payload.body || '').trim(),
      priority: ['normal', 'important', 'urgent'].includes(payload.priority) ? payload.priority : 'normal',
      pinned: Boolean(payload.pinned),
      status: ['published', 'draft', 'archived'].includes(payload.status) ? payload.status : 'published',
      createdAt: isEdit ? (payload.createdAt || now) : now,
      updatedAt: now,
      authorName: actor.displayName
    };
    if (!item.title || !item.body) throw new Error('عنوان التبليغ ونصه مطلوبان.');
    if (isEdit) this.state.announcements = this.state.announcements.map(a => a.id === item.id ? item : a);
    else this.state.announcements.unshift(item);
    this._logActivity(actor, isEdit ? 'update_announcement' : 'create_announcement', 'announcement', item.id, item.title);
    await this._syncCollectionDoc('announcements', item.id, item);
    this._persistLocal();
    this._notify();
    return item;
  }

  async saveExamAnnouncement(payload, { idempotencyKey = null } = {}) {
    const actor = this._requirePermission('manageExams');
    if (this._checkIdempotency(idempotencyKey)) return { duplicateSkipped: true };
    if (!COURSE_IDS.includes(payload.subjectId)) throw new Error('المادة المختارة غير صالحة.');
    if (findDangerousFields(payload).length) throw new Error('نصوص غير آمنة مرفوضة.');

    const now = this._nowIso();
    const existing = payload.id ? this.state.examAnnouncements.find(e => e.id === payload.id) : null;

    const reviewLinks = [];
    for (const rl of (payload.reviewLinks || [])) {
      const cleanUrl = sanitizeUrl(rl.url);
      if (cleanUrl) reviewLinks.push({ title: cleanDisplayName(rl.title || 'رابط مراجعة'), url: cleanUrl });
    }

    let item = {
      id: existing ? existing.id : `exam-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      semesterId: payload.semesterId || this.state.portalSettings.activeSemesterId,
      subjectId: payload.subjectId,
      type: payload.type || 'quiz',
      title: cleanDisplayName(payload.title),
      topics: cleanDisplayName(payload.topics || ''),
      dateISO: payload.dateISO || null, // Never invents a fake default date!
      previousDateISO: existing ? (existing.previousDateISO || null) : null,
      postponementReason: cleanDisplayName(payload.postponementReason ?? (existing?.postponementReason || '')),
      room: cleanDisplayName(payload.room || ''),
      notes: cleanDisplayName(payload.notes || ''),
      reviewLinks,
      status: ['upcoming', 'completed', 'postponed', 'cancelled'].includes(payload.status) ? payload.status : 'upcoming',
      publishStatus: payload.publishStatus || 'published',
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
      updatedBy: actor.displayName
    };

    // If transitioning to postponed, preserve previous date automatically!
    if (existing && payload.status === 'postponed' && existing.status !== 'postponed') {
      item = buildPostponedExamPatch(
        { ...item, dateISO: existing.dateISO },
        { newDateISO: payload.dateISO, reason: payload.postponementReason }
      );
    }

    if (!item.title) throw new Error('عنوان إعلان الكوز أو الامتحان مطلوب.');
    if (existing) this.state.examAnnouncements = this.state.examAnnouncements.map(e => e.id === item.id ? item : e);
    else this.state.examAnnouncements.unshift(item);
    this._logActivity(actor, existing ? 'update_exam_announcement' : 'create_exam_announcement', 'exam_announcement', item.id, `${item.subjectId}: ${item.title} (${item.status})`);
    await this._syncCollectionDoc('examAnnouncements', item.id, item);
    this._persistLocal();
    this._notify();
    return item;
  }

  async savePracticeQuiz(rawQuiz, { mode = 'upsert', publishImmediately = false } = {}) {
    const actor = this._requirePermission('manageQuizzes');
    if (publishImmediately) this._requirePermission('importAndPublish');

    const validation = validateQuizImport(rawQuiz, {
      existingQuizzes: this.state.practiceQuizzes,
      activeSemesterId: this.state.portalSettings.activeSemesterId
    });
    if (!validation.ok) {
      throw new Error(validation.errors.map(e => e.message).join(' | '));
    }

    const now = this._nowIso();
    const quiz = { ...validation.normalizedQuiz };
    const existing = this.state.practiceQuizzes.find(q => q.id === quiz.id && !q.deletedAt);

    if (mode === 'create_new' && existing) {
      quiz.id = `${quiz.id}-${Date.now().toString().slice(-4)}`;
    }

    const record = {
      ...quiz,
      status: publishImmediately ? 'published' : (rawQuiz.status === 'published' && hasPermission(actor, 'importAndPublish') ? 'published' : 'draft'),
      createdAt: existing && mode !== 'create_new' ? existing.createdAt : now,
      updatedAt: now,
      updatedBy: actor.displayName
    };

    if (existing && mode !== 'create_new') {
      this.state.practiceQuizzes = this.state.practiceQuizzes.map(q => q.id === existing.id ? record : q);
    } else {
      this.state.practiceQuizzes.unshift(record);
    }

    this._logActivity(actor, existing && mode !== 'create_new' ? 'update_practice_quiz' : 'import_practice_quiz', 'practice_quiz', record.id, `${record.subjectId}: ${record.title} (${record.questions.length} سؤال — ${record.status})`);
    await this._syncCollectionDoc('practiceQuizzes', record.id, record);
    this._persistLocal();
    this._notify();
    return record;
  }

  async setPracticeQuizStatus(quizId, status) {
    const actor = this._requirePermission(status === 'published' ? 'importAndPublish' : 'manageQuizzes');
    const existing = this.state.practiceQuizzes.find(q => q.id === quizId && !q.deletedAt);
    if (!existing) throw new Error('الاختبار غير موجود.');
    const updated = { ...existing, status, updatedAt: this._nowIso(), updatedBy: actor.displayName };
    this.state.practiceQuizzes = this.state.practiceQuizzes.map(q => q.id === quizId ? updated : q);
    this._logActivity(actor, 'quiz_status_change', 'practice_quiz', quizId, `تغيير حالة «${updated.title}» إلى ${status}`);
    await this._syncCollectionDoc('practiceQuizzes', quizId, updated);
    this._persistLocal();
    this._notify();
    return updated;
  }

  async saveSeminarGroup(payload, { idempotencyKey = null } = {}) {
    const actor = this._requirePermission('manageSeminars');
    if (this._checkIdempotency(idempotencyKey)) return { duplicateSkipped: true };

    const now = this._nowIso();
    const existing = payload.id ? this.state.seminars.find(g => g.id === payload.id && !g.deletedAt) : null;

    const cleanMembers = (payload.members || []).map(cleanDisplayName).filter(Boolean);
    if (cleanMembers.length > MAX_SEMINAR_MEMBERS) {
      throw new Error(`الحد الأقصى لأعضاء المجموعة هو ${MAX_SEMINAR_MEMBERS} طلاب فقط.`);
    }

    const safeAttachments = [];
    for (const att of (payload.attachments || [])) {
      const cleanUrl = sanitizeUrl(att.url);
      if (!cleanUrl) throw new Error('رابط مرفق المجموعة غير صالح.');
      safeAttachments.push({
        id: att.id || `att-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        title: cleanDisplayName(att.title || 'مرفق المجموعة'),
        url: cleanUrl,
        source: att.source === 'storage' ? 'storage' : (cleanUrl.includes('drive.google.com') ? 'drive' : 'link')
      });
    }

    let candidate = {
      id: existing ? existing.id : `sem-${String(payload.subjectId || '').toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      subjectId: String(payload.subjectId || '').toUpperCase(),
      semesterId: payload.semesterId || this.state.portalSettings.activeSemesterId,
      groupNumber: Number(payload.groupNumber) || (this.state.seminars.filter(g => g.subjectId === payload.subjectId && !g.deletedAt).length + 1),
      members: cleanMembers,
      topic: cleanDisplayName(payload.topic || ''),
      topicSource: payload.topicSource === 'group_reserved' ? 'group_reserved' : 'instructor_assigned',
      turnOrder: Number(payload.turnOrder) || Number(payload.groupNumber) || 1,
      scheduledDateISO: payload.scheduledDateISO || null,
      previousDateISO: existing ? (existing.previousDateISO || null) : null,
      postponementReason: cleanDisplayName(payload.postponementReason ?? (existing?.postponementReason || '')),
      status: payload.status || (payload.scheduledDateISO ? 'scheduled' : 'unscheduled'),
      notes: cleanDisplayName(payload.notes || ''),
      attachments: safeAttachments,
      publishStatus: payload.publishStatus || 'published',
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
      updatedBy: actor.displayName
    };

    if (existing && payload.status === 'postponed' && existing.status !== 'postponed') {
      candidate = buildPostponedSeminarPatch(
        { ...candidate, scheduledDateISO: existing.scheduledDateISO, turnOrder: existing.turnOrder },
        { newDateISO: payload.scheduledDateISO, reason: payload.postponementReason }
      );
    }

    const check = validateSingleSeminarGroup(candidate, { existingGroups: this.state.seminars });
    if (!check.ok) throw new Error(check.errors.join(' | '));

    if (existing) {
      this.state.seminars = this.state.seminars.map(g => g.id === existing.id ? candidate : g);
    } else {
      this.state.seminars.push(candidate);
    }
    this._logActivity(actor, existing ? 'update_seminar_group' : 'create_seminar_group', 'seminar', candidate.id, `${candidate.subjectId} — مجموعة #${candidate.groupNumber} (${candidate.members.length} طلاب)`);
    await this._syncCollectionDoc('seminars', candidate.id, candidate);
    this._persistLocal();
    this._notify();
    return candidate;
  }

  /**
   * Atomic batch import of seminar groups (JSON or CSV) after strict validation.
   * Zero partial writes on error; idempotent re-import by ID / groupNumber.
   */
  async commitSeminarImport(rawInput, { format = 'json', targetSubjectId = '' } = {}) {
    const actor = this._requirePermission('manageSeminars');
    this._requirePermission('importAndPublish');

    const validation = validateSeminarImport(rawInput, {
      format,
      targetSubjectId,
      existingGroups: this.state.seminars,
      activeSemesterId: this.state.portalSettings.activeSemesterId
    });
    if (!validation.ok) {
      throw new Error(validation.errors.map(e => e.message).join(' | '));
    }

    const now = this._nowIso();
    // Atomic copy-on-write over seminars array
    const nextSeminars = [...this.state.seminars];
    for (const grp of validation.normalizedGroups) {
      const idx = nextSeminars.findIndex(x => x.id === grp.id && !x.deletedAt);
      const record = {
        ...grp,
        createdAt: idx >= 0 ? nextSeminars[idx].createdAt : now,
        updatedAt: now,
        updatedBy: actor.displayName
      };
      if (idx >= 0) nextSeminars[idx] = record;
      else nextSeminars.push(record);
    }

    if (this.mode === 'firebase' && this.firebase) {
      const { dbMod, db } = this.firebase;
      const batch = dbMod.writeBatch(db);
      for (const grp of validation.normalizedGroups) {
        const rec = nextSeminars.find(x => x.id === grp.id);
        batch.set(dbMod.doc(db, 'seminars', rec.id), rec, { merge: true });
      }
      await batch.commit();
    }

    this.state.seminars = nextSeminars;
    this._logActivity(
      actor,
      'import_seminars',
      'seminar_batch',
      validation.subjectId,
      `استيراد سمنرات ${validation.subjectId}: إضافة ${validation.summary.additionsCount}، تحديث ${validation.summary.updatesCount}`
    );
    this._persistLocal();
    this._notify();
    return validation;
  }

  /**
   * Copy fixed group numbers & members (1..4) from one course to another in the active semester
   * while keeping topics, dates, statuses, and attachments 100% independent per course.
   */
  async copyFixedSeminarRoster(fromSubjectId, toSubjectId) {
    const actor = this._requirePermission('manageSeminars');
    if (!COURSE_IDS.includes(fromSubjectId) || !COURSE_IDS.includes(toSubjectId)) {
      throw new Error('المادة المختارة غير صالحة.');
    }
    if (fromSubjectId === toSubjectId) {
      throw new Error('اختر مادة مختلفة لنسخ الكروبات منها.');
    }
    const semId = this.state.portalSettings.activeSemesterId;
    const sourceGroups = this.state.seminars
      .filter(g => !g.deletedAt && g.subjectId === fromSubjectId && g.semesterId === semId)
      .sort((a, b) => (a.groupNumber || 0) - (b.groupNumber || 0));
    if (!sourceGroups.length) {
      throw new Error('المادة المصدر لا تحتوي كروبات محفوظة بعد.');
    }

    const now = this._nowIso();
    let copied = 0;
    for (const sg of sourceGroups) {
      const exists = this.state.seminars.some(g =>
        !g.deletedAt && g.subjectId === toSubjectId && g.semesterId === semId && g.groupNumber === sg.groupNumber
      );
      if (exists) continue;
      const cloned = {
        id: `sem-${toSubjectId.toLowerCase()}-${semId}-g${sg.groupNumber}`,
        subjectId: toSubjectId,
        semesterId: semId,
        groupNumber: sg.groupNumber,
        members: [...sg.members],
        topic: '',
        topicSource: 'instructor_assigned',
        turnOrder: sg.groupNumber,
        scheduledDateISO: null,
        previousDateISO: null,
        postponementReason: '',
        status: 'unscheduled',
        notes: '',
        attachments: [],
        publishStatus: 'published',
        createdAt: now,
        updatedAt: now,
        updatedBy: actor.displayName
      };
      this.state.seminars.push(cloned);
      await this._syncCollectionDoc('seminars', cloned.id, cloned);
      copied++;
    }

    this._logActivity(actor, 'copy_seminar_roster', 'seminar_batch', toSubjectId, `نسخ ${copied} كروب ثابت من ${fromSubjectId} إلى ${toSubjectId}`);
    this._persistLocal();
    this._notify();
    return { copied };
  }

  async saveScheduleSlot(slotPatch) {
    const actor = this._requirePermission('editSchedule');
    if (!COURSE_IDS.includes(slotPatch.subjectId)) throw new Error('المادة غير صالحة.');
    const existing = this.state.schedule.find(s => s.id === slotPatch.id);
    const updated = {
      id: existing ? existing.id : `sch-b-${Date.now()}`,
      subjectId: slotPatch.subjectId,
      semesterId: slotPatch.semesterId || this.state.portalSettings.activeSemesterId,
      day: Number(slotPatch.day),
      start: cleanDisplayName(slotPatch.start),
      end: cleanDisplayName(slotPatch.end),
      timeLabel: cleanDisplayName(slotPatch.timeLabel),
      room: cleanDisplayName(slotPatch.room),
      updatedAt: this._nowIso(),
      updatedBy: actor.displayName
    };
    if (existing) this.state.schedule = this.state.schedule.map(s => s.id === existing.id ? updated : s);
    else this.state.schedule.push(updated);
    this._logActivity(actor, 'update_schedule', 'schedule', updated.id, `تعديل حصة ${updated.subjectId} (${updated.room})`);
    await this._syncCollectionDoc('schedule', updated.id, updated);
    this._persistLocal();
    this._notify();
    return updated;
  }

  async saveManualTask(payload) {
    const actor = this._requirePermission('manageTasks');
    const now = this._nowIso();
    const existing = payload.id ? this.state.tasks.find(t => t.id === payload.id) : null;
    const item = {
      id: existing ? existing.id : `task-${Date.now()}`,
      title: cleanDisplayName(payload.title),
      description: cleanDisplayName(payload.description || ''),
      subjectId: COURSE_IDS.includes(payload.subjectId) ? payload.subjectId : '',
      assigneeRole: [ROLES.OWNER, ROLES.REP, ROLES.ASSISTANT].includes(payload.assigneeRole) ? payload.assigneeRole : ROLES.REP,
      priority: ['low', 'normal', 'high'].includes(payload.priority) ? payload.priority : 'normal',
      dueDate: payload.dueDate || null,
      status: ['open', 'in_progress', 'done'].includes(payload.status) ? payload.status : 'open',
      source: 'manual',
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now
    };
    if (!item.title) throw new Error('عنوان المهمة مطلوب.');
    if (existing) this.state.tasks = this.state.tasks.map(t => t.id === existing.id ? item : t);
    else this.state.tasks.unshift(item);
    this._logActivity(actor, existing ? 'update_task' : 'create_task', 'task', item.id, `${item.title} (${item.status})`);
    await this._syncCollectionDoc('tasks', item.id, item);
    this._persistLocal();
    this._notify();
    return item;
  }

  // ===========================================================================
  // SOFT DELETE + 30-DAY RECOVERY + OWNER-ONLY PERMANENT DELETE
  // ===========================================================================
  async softDeleteEntity(collectionKey, id, requiredPermission) {
    const actor = this._requirePermission(requiredPermission);
    const list = this.state[collectionKey];
    if (!Array.isArray(list)) throw new Error('مجموعة غير صالحة.');
    const item = list.find(x => x.id === id && !x.deletedAt);
    if (!item) throw new Error('العنصر غير موجود.');

    const now = this._nowIso();
    const deletedRecord = { ...item, deletedAt: now, deletedBy: actor.displayName };
    this.state[collectionKey] = list.filter(x => x.id !== id);
    const trashEntry = {
      trashId: `tr-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      collectionKey,
      entityId: id,
      title: item.title || `مجموعة #${item.groupNumber || id}`,
      deletedAt: now,
      deletedBy: actor.displayName,
      retentionDays: TRASH_RETENTION_DAYS,
      payload: deletedRecord
    };
    this.state.trash.unshift(trashEntry);
    await this._syncCollectionDoc(collectionKey, id, deletedRecord);
    await this._syncCollectionDoc('trash', trashEntry.trashId, trashEntry);
    this._logActivity(actor, 'soft_delete', collectionKey, id, `نقل إلى سلة المحذوفات: ${item.title || id}`);
    this._persistLocal();
    this._notify();
    return true;
  }

  async restoreFromTrash(trashId) {
    const actor = this._requirePermission('manageContent');
    const entry = this.state.trash.find(t => t.trashId === trashId);
    if (!entry) throw new Error('العنصر غير موجود في سلة المحذوفات.');
    const restored = { ...entry.payload };
    delete restored.deletedAt;
    delete restored.deletedBy;
    this.state[entry.collectionKey].unshift(restored);
    this.state.trash = this.state.trash.filter(t => t.trashId !== trashId);
    this._logActivity(actor, 'restore_from_trash', entry.collectionKey, entry.entityId, `استعادة من سلة المحذوفات: ${entry.title}`);
    this._persistLocal();
    this._notify();
    return restored;
  }

  async permanentlyDeleteTrash(trashId) {
    const actor = this._requirePermission('permanentDelete');
    const entry = this.state.trash.find(t => t.trashId === trashId);
    if (!entry) throw new Error('العنصر غير موجود في سلة المحذوفات.');
    this.state.trash = this.state.trash.filter(t => t.trashId !== trashId);
    this._logActivity(actor, 'permanent_delete', entry.collectionKey, entry.entityId, `حذف نهائي بواسطة المالك: ${entry.title}`);
    this._persistLocal();
    this._notify();
    return true;
  }

  // ===========================================================================
  // OWNER-ONLY OPERATIONS (Accounts, Settings, Archive, Backup/Restore)
  // ===========================================================================
  async updateAdminAccount(targetId, patch) {
    const actor = this._requirePermission('manageAccounts');
    const target = this.state.admins.find(a => a.id === targetId);
    if (!target) throw new Error('الحساب المستهدف غير موجود.');
    const check = assertRoleMutationAllowed(actor, target, patch);
    if (!check.ok) throw new Error(check.error);

    const updated = {
      ...target,
      displayName: cleanDisplayName(patch.displayName || target.displayName),
      role: patch.role || target.role,
      active: typeof patch.active === 'boolean' ? patch.active : target.active,
      permissions: patch.permissions ? { ...target.permissions, ...patch.permissions } : target.permissions,
      updatedAt: this._nowIso()
    };

    if (this.mode === 'firebase' && this.firebase) {
      try {
        const fn = this.firebase.fnMod.httpsCallable(this.firebase.functions, 'manageAdminRole');
        await fn({ targetUid: targetId, ...updated });
      } catch {
        // Fallback for Spark plan without Cloud Functions: Firestore Rules still enforce Owner-only non-owner updates!
        await this._syncCollectionDoc('admins', targetId, updated);
      }
    }

    this.state.admins = this.state.admins.map(a => a.id === targetId ? updated : a);
    this._logActivity(actor, 'update_admin_account', 'admin', targetId, `تحديث صلاحيات/حالة ${updated.displayName} (${updated.role}, active=${updated.active})`);
    this._persistLocal();
    this._notify();
    return updated;
  }

  async updatePortalSettings(patch) {
    const actor = this._requirePermission('manageOwnershipSettings');
    if (findDangerousFields(patch).length) throw new Error('نصوص غير آمنة مرفوضة.');
    const updated = {
      ...this.state.portalSettings,
      portalName: cleanDisplayName(patch.portalName || this.state.portalSettings.portalName),
      shortTitle: cleanDisplayName(patch.shortTitle || this.state.portalSettings.shortTitle),
      subtitle: cleanDisplayName(patch.subtitle ?? this.state.portalSettings.subtitle),
      academicYear: cleanDisplayName(patch.academicYear || this.state.portalSettings.academicYear),
      semesterName: cleanDisplayName(patch.semesterName || this.state.portalSettings.semesterName),
      footerText: cleanDisplayName(patch.footerText || 'بإدارة محسن')
    };
    this.state.portalSettings = updated;
    this._logActivity(actor, 'update_settings', 'settings', 'portal', `تحديث إعدادات البوابة (التذييل: ${updated.footerText})`);
    await this._syncCollectionDoc('settings', 'portal', updated);
    this._persistLocal();
    this._notify();
    return updated;
  }

  async startNewSemester(options) {
    const actor = this._requirePermission('manageArchive');
    const res = transitionToNewSemester(this.state, options);
    if (!res.ok) throw new Error(res.error);
    this.state = res.nextState;
    this._logActivity(actor, 'start_new_semester', 'semester', options.id, `بدء فصل جديد: ${options.academicYear} — ${options.name}`);
    this._persistLocal();
    this._notify();
    return this.state.portalSettings.activeSemesterId;
  }

  async activateSemester(semesterId) {
    const actor = this._requirePermission('manageArchive');
    const target = this.state.semesters.find(s => s.id === semesterId);
    if (!target) throw new Error('الفصل المطلوب غير موجود.');
    this.state.semesters = this.state.semesters.map(s => ({
      ...s,
      status: s.id === semesterId ? 'active' : 'archived'
    }));
    this.state.portalSettings.activeSemesterId = target.id;
    this.state.portalSettings.academicYear = target.academicYear;
    this.state.portalSettings.semesterName = target.name;
    this._logActivity(actor, 'activate_semester', 'semester', semesterId, `تفعيل الفصل: ${target.academicYear} — ${target.name}`);
    this._persistLocal();
    this._notify();
    return target;
  }

  exportBackup() {
    const actor = this._requirePermission('backupAndRestore');
    const snap = createBackupSnapshot(this.state, actor.displayName);
    this._logActivity(actor, 'export_backup', 'backup', snap.schemaVersion, `تصدير نسخة احتياطية (${snap.attachmentManifest.length} مرفق مرجعي)`);
    this._persistLocal();
    this._notify();
    return snap;
  }

  previewRestore(rawBackupInput) {
    this._requirePermission('backupAndRestore');
    return previewBackupRestore(rawBackupInput, this.state);
  }

  async applyRestore(rawBackupInput) {
    const actor = this._requirePermission('backupAndRestore');
    const check = previewBackupRestore(rawBackupInput, this.state);
    if (!check.ok) throw new Error(check.errors.join(' | '));
    const d = check.backup.data;
    this.state = {
      ...this.state,
      section: 'B',
      portalSettings: { ...d.portalSettings },
      semesters: structuredClone(d.semesters),
      courses: structuredClone(d.courses),
      schedule: structuredClone(d.schedule),
      materials: structuredClone(d.materials),
      mathHomeworks: structuredClone(d.mathHomeworks),
      announcements: structuredClone(d.announcements),
      examAnnouncements: structuredClone(d.examAnnouncements),
      practiceQuizzes: structuredClone(d.practiceQuizzes),
      seminars: structuredClone(d.seminars),
      tasks: structuredClone(d.tasks),
      trash: structuredClone(d.trash || [])
    };
    this._logActivity(actor, 'apply_backup_restore', 'backup', check.backup.exportedAt, 'استعادة بيانات البوابة من نسخة احتياطية موثّقة');
    this._persistLocal();
    this._notify();
    return check.summary;
  }
}
