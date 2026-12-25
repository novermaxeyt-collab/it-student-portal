import { hydrateQuizzes, quizMetadata, quizRevision, quizWriteOps } from './quiz-persistence.js';
import { COURSE_IDS, MAX_SEMINAR_MEMBERS, TRASH_RETENTION_DAYS } from './constants.js';
import {
  assertRoleMutationAllowed,
  hasPermission,
  isActiveAdmin,
  isSoftDeleted,
  permissionForCollection,
  ROLES
} from './rbac.js';
import {
  cleanDisplayName,
  sanitizeUrl,
  stripPrivateContactFields
} from './sanitize.js';
import { createInitialPortalState } from './seed-data.js';
import { getBaghdadParts } from './time.js';
import {
  findDangerousFields,
  splitQuizPublicAndKeys,
  validateQuizImport,
  validateSeminarImport,
  validateSingleSeminarGroup
} from './validators.js';
import { buildPostponedExamPatch } from '../features/announcements-exams.js';
import { buildPostponedSeminarPatch } from '../features/seminar-engine.js';
import { createBackupSnapshot, previewBackupRestore, transitionToNewSemester } from '../features/backup-archive.js';
import { gradeQuizAttempt, projectQuizForStudent } from '../features/quiz-engine.js';

const DEV_LOCAL_STORAGE_KEY = 'section_b_dev_preview_state_v1';
const DEV_SESSION_KEY = 'section_b_dev_admin_session_v1';
const LOGOUT_SIGNAL_KEY = 'section_b_admin_logout_signal_v1';
const AUTH_CHANNEL_NAME = 'section_b_admin_auth_channel';
const BATCH_CHUNK_SIZE = 400; // Safely below Firestore's 500-write batch limit
const MAX_FIRESTORE_DOC_BYTES = 900_000; // Safely below Firestore's 1 MiB document limit

const SHARED_CONTENT_KEYS = [
  'courses', 'schedule', 'semesters', 'materials', 'mathHomeworks',
  'announcements', 'examAnnouncements', 'practiceQuizzes', 'seminars'
];

const SEMINAR_ALLOWED_FIELDS = [
  'id', 'subjectId', 'semesterId', 'groupNumber', 'members', 'topic',
  'topicSource', 'turnOrder', 'scheduledDateISO', 'previousDateISO',
  'postponementReason', 'status', 'notes', 'attachments',
  'publishStatus', 'isDeleted', 'deletedAt', 'deletedBy',
  'deletedByUid', 'createdAt', 'updatedAt', 'updatedBy'
];

function pickSeminarFields(raw) {
  const out = {};
  for (const key of SEMINAR_ALLOWED_FIELDS) {
    if (key in raw && raw[key] !== undefined) out[key] = raw[key];
  }
  return out;
}

function estimateUtf8Bytes(obj) {
  try {
    return new TextEncoder().encode(JSON.stringify(obj)).length;
  } catch {
    return 0;
  }
}

function isTransientFirestoreError(err) {
  const code = String(err?.code || '');
  return ['unavailable', 'deadline-exceeded', 'aborted', 'internal', 'resource-exhausted'].includes(code);
}

/**
 * Determine whether explicit localhost Dev Preview mode is allowed.
 * Production origins (e.g. GitHub Pages) NEVER grant local mock admin sessions even with `?devPreview=1`.
 */
export function isExplicitDevPreviewAllowed(loc = (typeof window !== 'undefined' ? window.location : null)) {
  if (!loc) return false;
  const host = loc.hostname;
  const isLocal = host === 'localhost' || host === '127.0.0.1';
  const params = new URLSearchParams(loc.search || '');
  return isLocal && params.get('devPreview') === '1';
}

/**
 * Translate Firebase Auth / Firestore error codes into clear, honest Arabic messages.
 */
export function formatFirebaseErrorAr(err) {
  const code = err?.code || '';
  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
    return 'البريد الإلكتروني أو كلمة المرور غير صحيحة.';
  }
  if (code === 'auth/invalid-email') return 'صيغة البريد الإلكتروني غير صحيحة.';
  if (code === 'auth/user-disabled') return 'تم تعطيل هذا الحساب في Firebase Authentication.';
  if (code === 'auth/too-many-requests') return 'محاولات دخول متكررة. انتظر قليلاً ثم أعد المحاولة.';
  if (code === 'auth/network-request-failed') return 'تعذر الاتصال بالشبكة. تحقق من الإنترنت وحاول مجدداً.';
  if (code === 'auth/operation-not-allowed' || code === 'auth/configuration-not-found') {
    return 'مزوّد الدخول (البريد الإلكتروني وكلمة المرور) غير مفعّل بعد في Firebase Authentication. يجب تفعيله من لوحة Firebase Console.';
  }
  if (code === 'auth/unauthorized-domain') {
    return 'نطاق الاستضافة الحالي غير مضاف في Authorized domains داخل Firebase Authentication.';
  }
  if (code === 'permission-denied') {
    return 'تم رفض العملية بواسطة قواعد أمان Firestore (تحقق من صلاحية الحساب ونشر قواعد الوصول المحدّثة).';
  }
  if (code === 'failed-precondition') {
    return 'تعذر تنفيذ الاستعلام أو العملية (تحقق من إنشاء قاعدة Firestore ونشر الفهارس المركّبة من firebase/firestore.indexes.json).';
  }
  if (code === 'unavailable') {
    return 'قاعدة بيانات Firestore غير متاحة حالياً. تحقق من الاتصال أو حاول لاحقاً.';
  }
  return err?.message || 'تعذر إكمال العملية.';
}

/**
 * Unified Section B Portal Store:
 * - `firebase`: Real Firebase Auth + Firestore (separated public & admin caches, real-time onSnapshot).
 * - `unconfigured`: Production fallback when Firebase config is missing (ZERO fake sessions, ZERO writes).
 * - `local_preview`: Isolated localhost-only dev/test mode (requires `?devPreview=1` on localhost, or explicit unit-test flag).
 *
 * Stage note: Cloud Storage & Cloud Functions are NOT active on the Spark / Drive-links stage.
 */
export class PortalStore {
  constructor({
    firebaseConfig = null,
    storageBackend = null,
    initialState = null,
    allowLocalPreview = false,
    firebaseAdapter = null, // Injectable adapter for automated unit/integration tests
    functionsGradingEnabled = null
  } = {}) {
    this.firebaseConfig = firebaseConfig;
    this.firebaseAdapter = firebaseAdapter;
    this.allowLocalPreview = allowLocalPreview || isExplicitDevPreviewAllowed();
    this._functionsGradingEnabled = functionsGradingEnabled !== null
      ? Boolean(functionsGradingEnabled)
      : Boolean(firebaseConfig?.functionsGradingEnabled);

    if (firebaseConfig && !isExplicitDevPreviewAllowed()) {
      this.mode = 'firebase';
    } else if (this.allowLocalPreview) {
      this.mode = 'local_preview';
    } else {
      this.mode = 'unconfigured';
    }

    this.storageBackend = storageBackend || (typeof localStorage !== 'undefined' ? localStorage : null);
    this.firebase = null;
    this.currentAdmin = null;
    this.authChecked = this.mode !== 'firebase';
    this.authError = '';
    this.cloudStatus = {
      connected: false,
      firestoreReady: false,
      firestoreHasData: false,
      lastError: '',
      lastAuditError: ''
    };
    this.isLoggingOut = false;
    this.listeners = new Set();

    // Monotonic generation guards prevent stale async Auth / Snapshot races!
    this._authGen = 0;
    this._publicGen = 0;
    this._inFlightVerify = null; // { uid, gen, promise }

    // Separate public & admin caches so late public snapshots NEVER wipe admin drafts!
    this._publicCache = {};
    this._adminCache = {};

    this._adminUnsubscribers = [];
    this._publicUnsubscribers = [];
    this._authUnsubscribe = null;
    this._broadcastChannel = null;
    this._storageListenerBound = false;
    this.recentMutationKeys = new Set();

    this.state = initialState ? structuredClone(initialState) : this._loadInitialState();
    if (!this.state.quizKeys || typeof this.state.quizKeys !== 'object') this.state.quizKeys = {};
    this._setupCrossTabSync();
  }

  _loadInitialState() {
    if (this.mode === 'local_preview' && this.storageBackend) {
      try {
        const raw = this.storageBackend.getItem(DEV_LOCAL_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.section === 'B' && Array.isArray(parsed.courses)) {
            if (!parsed.quizKeys || typeof parsed.quizKeys !== 'object') parsed.quizKeys = {};
            return parsed;
          }
        }
      } catch { /* recover cleanly */ }
    }
    return createInitialPortalState();
  }

  _persistDevLocal() {
    if (this.mode !== 'local_preview' || !this.storageBackend) return;
    try {
      this.storageBackend.setItem(DEV_LOCAL_STORAGE_KEY, JSON.stringify(this.state));
    } catch { /* ignore quota */ }
  }

  _setupCrossTabSync() {
    if (typeof window === 'undefined') return;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        this._broadcastChannel = new BroadcastChannel(AUTH_CHANNEL_NAME);
        this._broadcastChannel.onmessage = (ev) => {
          if (ev?.data?.type === 'admin_logout') {
            this._handleRemoteLogoutSignal();
          }
        };
      } catch { /* ignore */ }
    }
    if (!this._storageListenerBound) {
      this._storageListenerBound = true;
      window.addEventListener('storage', (ev) => {
        if (ev.key === LOGOUT_SIGNAL_KEY && ev.newValue) {
          this._handleRemoteLogoutSignal();
        }
        if (this.mode === 'local_preview' && ev.key === DEV_LOCAL_STORAGE_KEY && ev.newValue) {
          try {
            const parsed = JSON.parse(ev.newValue);
            if (parsed && parsed.section === 'B') {
              this.state = parsed;
              this._notify();
            }
          } catch { /* ignore */ }
        }
      });
    }
  }

  _broadcastLogoutSignal() {
    const stamp = String(Date.now());
    if (this._broadcastChannel) {
      try { this._broadcastChannel.postMessage({ type: 'admin_logout', at: stamp }); } catch { /* ignore */ }
    }
    if (this.storageBackend) {
      try {
        this.storageBackend.setItem(LOGOUT_SIGNAL_KEY, stamp);
      } catch { /* ignore */ }
    }
  }

  _handleRemoteLogoutSignal() {
    // Invalidate any in-flight role checks or snapshots immediately
    this._authGen++;
    this._inFlightVerify = null;
    this.isLoggingOut = false;
    this._clearAdminSessionState();
    if (this.mode === 'firebase' && this.firebase?.auth?.currentUser) {
      this.firebase.authMod.signOut(this.firebase.auth).catch(() => {});
    }
    this._notify();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _notify() {
    for (const fn of this.listeners) {
      try { fn(this.state, this.currentAdmin); } catch { /* isolate listener */ }
    }
  }

  _unsubscribeAdminListeners() {
    for (const unsub of this._adminUnsubscribers) {
      try { if (typeof unsub === 'function') unsub(); } catch { /* ignore */ }
    }
    this._adminUnsubscribers = [];
  }

  _unsubscribePublicListeners() {
    for (const unsub of this._publicUnsubscribers) {
      try { if (typeof unsub === 'function') unsub(); } catch { /* ignore */ }
    }
    this._publicUnsubscribers = [];
  }

  _applyActiveCaches() {
    if (this.mode !== 'firebase') return;
    const isAdmin = Boolean(this.currentAdmin);
    for (const key of SHARED_CONTENT_KEYS) {
      if (isAdmin && key in this._adminCache) {
        this.state[key] = this._adminCache[key];
      } else if (key in this._publicCache) {
        this.state[key] = this._publicCache[key];
      }
    }
    if (isAdmin) {
      if ('tasks' in this._adminCache) this.state.tasks = this._adminCache.tasks;
      if ('trash' in this._adminCache) this.state.trash = this._adminCache.trash;
      if ('activityLog' in this._adminCache) this.state.activityLog = this._adminCache.activityLog;
      if ('admins' in this._adminCache) this.state.admins = this._adminCache.admins;
      if ('quizKeys' in this._adminCache) this.state.quizKeys = this._adminCache.quizKeys;
    }
  }

  _clearAdminSessionState() {
    this._unsubscribeAdminListeners();
    this.currentAdmin = null;
    this._adminCache = {};
    if (this.mode === 'firebase') {
      // Strictly purge private admin-only data from memory on logout
      this.state.admins = [];
      this.state.activityLog = [];
      this.state.tasks = [];
      this.state.trash = [];
      this.state.quizKeys = {};
      // Rebuild public collections from public cache (or sanitize current in-memory lists)
      for (const key of SHARED_CONTENT_KEYS) {
        if (key in this._publicCache) {
          this.state[key] = this._publicCache[key];
        } else if (key === 'materials' || key === 'mathHomeworks' || key === 'announcements' || key === 'practiceQuizzes') {
          this.state[key] = (this.state[key] || []).filter(x => !isSoftDeleted(x) && x.status === 'published');
        } else if (key === 'examAnnouncements' || key === 'seminars') {
          this.state[key] = (this.state[key] || []).filter(x => !isSoftDeleted(x) && x.publishStatus === 'published');
        }
      }
    }
    if (this.mode === 'local_preview' && this.storageBackend) {
      try { this.storageBackend.removeItem(DEV_SESSION_KEY); } catch { /* ignore */ }
    }
  }

  /**
   * Initialize store, verify Firebase Auth state BEFORE allowing admin UI render,
   * and attach real-time Firestore listeners (without eagerly initializing unused Storage!).
   */
  async init({ isAdminSurface = false } = {}) {
    this._isAdminSurface = isAdminSurface;

    if (this.mode === 'firebase') {
      try {
        if (this.firebaseAdapter) {
          this.firebase = this.firebaseAdapter;
        } else {
          const base = 'https://www.gstatic.com/firebasejs/11.10.0/';
          const [appMod, dbMod, authMod, fnMod] = await Promise.all(
            ['app', 'firestore', 'auth', 'functions'].map(n => import(`${base}firebase-${n}.js`))
          );
          const existingApps = appMod.getApps ? appMod.getApps() : [];
          const app = existingApps.length ? existingApps[0] : appMod.initializeApp(this.firebaseConfig);
          const auth = authMod.getAuth(app);
          try {
            await authMod.setPersistence(auth, authMod.browserLocalPersistence);
          } catch { /* fallback to default persistence */ }
          this.firebase = {
            appMod, dbMod, authMod, fnMod,
            db: dbMod.getFirestore(app),
            auth,
            functions: fnMod.getFunctions(app)
          };
        }

        this.cloudStatus.connected = true;

        // Subscribe to public settings + published non-deleted content
        await this._subscribePublicFirestore().catch((err) => {
          this.cloudStatus.firestoreReady = false;
          this.cloudStatus.lastError = formatFirebaseErrorAr(err);
        });

        // Wait for FIRST onAuthStateChanged resolution as single source of truth
        await new Promise((resolve) => {
          let settled = false;
          this._authUnsubscribe = this.firebase.authMod.onAuthStateChanged(this.firebase.auth, async (user) => {
            const gen = ++this._authGen;
            this._inFlightVerify = null;
            try {
              if (!user) {
                this._clearAdminSessionState();
                this.authChecked = true;
                this._notify();
              } else {
                await this._verifyAndActivateAdminSession(user, gen);
              }
            } catch (err) {
              if (gen === this._authGen) {
                this.authError = formatFirebaseErrorAr(err);
                this._clearAdminSessionState();
                this.authChecked = true;
                this._notify();
              }
            } finally {
              if (!settled) {
                settled = true;
                resolve();
              }
            }
          });
        });
      } catch (err) {
        this.cloudStatus.connected = false;
        this.cloudStatus.lastError = formatFirebaseErrorAr(err);
        this.authError = formatFirebaseErrorAr(err);
        this.authChecked = true;
        this._notify();
      }
      return this;
    }

    if (this.mode === 'local_preview' && this.storageBackend) {
      try {
        const savedAdminId = this.storageBackend.getItem(DEV_SESSION_KEY);
        if (savedAdminId) {
          const found = this.state.admins.find(a => a.id === savedAdminId && isActiveAdmin(a));
          if (found) this.currentAdmin = found;
          else this.storageBackend.removeItem(DEV_SESSION_KEY);
        }
      } catch { /* ignore */ }
    }

    this.authChecked = true;
    this._notify();
    return this;
  }

  /**
   * Race-safe, deduplicated admin verification bound to session generation `gen`.
   * If logout or account switch occurs while awaiting `getDoc`, stale result is dropped!
   */
  _verifyAndActivateAdminSession(user, gen = this._authGen) {
    if (!user || !user.uid || this.isLoggingOut) return Promise.resolve(null);
    if (this._inFlightVerify && this._inFlightVerify.uid === user.uid && this._inFlightVerify.gen === gen) {
      return this._inFlightVerify.promise;
    }

    const promise = (async () => {
      const { dbMod, authMod, db, auth } = this.firebase;
      const isStillValid = () =>
        gen === this._authGen &&
        !this.isLoggingOut &&
        auth.currentUser?.uid === user.uid;

      if (!isStillValid()) return null;

      const snap = await dbMod.getDoc(dbMod.doc(db, 'admins', user.uid));
      // CRITICAL: re-check generation & Auth identity AFTER await!
      if (!isStillValid()) return null;

      if (!snap.exists()) {
        await authMod.signOut(auth).catch(() => {});
        if (gen !== this._authGen) return null;
        this._clearAdminSessionState();
        this.authError = 'هذا الحساب غير مسجّل ضمن حسابات إدارة شعبة B (مجموعة admins).';
        this.authChecked = true;
        this._notify();
        return null;
      }

      const profile = { id: snap.id, email: user.email || '', ...snap.data() };
      if (!isActiveAdmin(profile)) {
        await authMod.signOut(auth).catch(() => {});
        if (gen !== this._authGen) return null;
        this._clearAdminSessionState();
        this.authError = 'تم تعطيل هذا الحساب الإداري من قِبل المالك (محسن).';
        this.authChecked = true;
        this._notify();
        return null;
      }

      if (!isStillValid()) return null;

      this.authError = '';
      this.currentAdmin = profile;
      this.authChecked = true;
      await this._subscribeAdminFirestore(profile, gen);
      if (!isStillValid()) {
        this._unsubscribeAdminListeners();
        return null;
      }
      this._notify();
      return profile;
    })().finally(() => {
      if (this._inFlightVerify && this._inFlightVerify.gen === gen && this._inFlightVerify.uid === user.uid) {
        this._inFlightVerify = null;
      }
    });

    this._inFlightVerify = { uid: user.uid, gen, promise };
    return promise;
  }

  /**
   * Re-verify active session immediately (used on bfcache pageshow / tab focus).
   */
  async recheckSession() {
    if (this.mode === 'firebase' && this.firebase) {
      const user = this.firebase.auth.currentUser;
      if (!user) {
        this._authGen++;
        this._inFlightVerify = null;
        this._clearAdminSessionState();
        this._notify();
        return false;
      }
      const gen = ++this._authGen;
      const profile = await this._verifyAndActivateAdminSession(user, gen).catch(() => null);
      return Boolean(profile && gen === this._authGen);
    }
    if (this.mode === 'local_preview' && this.storageBackend) {
      const savedId = this.storageBackend.getItem(DEV_SESSION_KEY);
      if (!savedId) {
        this._clearAdminSessionState();
        this._notify();
        return false;
      }
      const found = this.state.admins.find(a => a.id === savedId && isActiveAdmin(a));
      if (!found) {
        this._clearAdminSessionState();
        this._notify();
        return false;
      }
      this.currentAdmin = found;
      return true;
    }
    return false;
  }

  async _subscribePublicFirestore() {
    const { dbMod, db } = this.firebase;
    const pubGen = ++this._publicGen;
    this._unsubscribePublicListeners();

    // Real-time subscription to settings/portal (live sync of activeSemesterId, portalName, allowOpenKeyClientQuizzes)
    const settingsRef = dbMod.doc(db, 'settings', 'portal');
    let settingsSettled = false;
    await new Promise((resolve) => {
      const unsubSettings = dbMod.onSnapshot(
        settingsRef,
        (snap) => {
          if (pubGen !== this._publicGen) return;
          this.cloudStatus.firestoreReady = true;
          if (snap && snap.exists && snap.exists()) {
            this.cloudStatus.firestoreHasData = true;
            this.state.portalSettings = { ...this.state.portalSettings, ...snap.data() };
            this._notify();
          }
          if (!settingsSettled) { settingsSettled = true; resolve(); }
        },
        (err) => {
          if (pubGen !== this._publicGen) return;
          this.cloudStatus.lastError = formatFirebaseErrorAr(err);
          if (!settingsSettled) { settingsSettled = true; resolve(); }
        }
      );
      this._publicUnsubscribers.push(unsubSettings);
      // Safety fallback for test adapters that only invoke doc listener lazily
      if (!settingsSettled) {
        dbMod.getDoc(settingsRef).then((snap) => {
          if (pubGen !== this._publicGen || settingsSettled) return;
          this.cloudStatus.firestoreReady = true;
          if (snap.exists()) {
            this.cloudStatus.firestoreHasData = true;
            this.state.portalSettings = { ...this.state.portalSettings, ...snap.data() };
          }
          settingsSettled = true;
          resolve();
        }).catch((err) => {
          if (pubGen !== this._publicGen || settingsSettled) return;
          this.cloudStatus.lastError = formatFirebaseErrorAr(err);
          settingsSettled = true;
          resolve();
        });
      }
    });

    const listenPublicCollection = (colName, stateKey, filterConstraints = []) => {
      const colRef = dbMod.collection(db, colName);
      const qRef = filterConstraints.length && dbMod.query ? dbMod.query(colRef, ...filterConstraints) : colRef;
      const unsub = dbMod.onSnapshot(
        qRef,
        async (snap) => {
          if (pubGen !== this._publicGen) return;
          let docs = snap.docs
            .map(d => ({ id: d.id, ...d.data() }))
            .filter(d => !isSoftDeleted(d));
          if (stateKey === 'practiceQuizzes') {
            try { docs = await hydrateQuizzes(docs, this.firebase); }
            catch (err) { this.cloudStatus.lastError = err.message; return; }
            if (pubGen !== this._publicGen) return;
          }
          if (docs.length > 0 || this.cloudStatus.firestoreHasData) {
            if ((stateKey === 'courses' || stateKey === 'schedule' || stateKey === 'semesters') && docs.length === 0) {
              return;
            }
            this._publicCache[stateKey] = docs;
            if (docs.length > 0) this.cloudStatus.firestoreHasData = true;
            // Only write to active `this.state` if admin cache does NOT own this collection right now!
            if (!this.currentAdmin || !(stateKey in this._adminCache)) {
              this.state[stateKey] = docs;
              this._notify();
            }
          }
        },
        (err) => {
          if (pubGen !== this._publicGen) return;
          this.cloudStatus.lastError = formatFirebaseErrorAr(err);
        }
      );
      this._publicUnsubscribers.push(unsub);
    };

    const w = dbMod.where;
    listenPublicCollection('courses', 'courses');
    listenPublicCollection('schedule', 'schedule');
    listenPublicCollection('semesters', 'semesters');
    // Match firestore.rules 1:1 — explicit status/publishStatus + isDeleted == false!
    listenPublicCollection('materials', 'materials', w ? [w('status', '==', 'published'), w('isDeleted', '==', false)] : []);
    listenPublicCollection('mathHomeworks', 'mathHomeworks', w ? [w('status', '==', 'published'), w('isDeleted', '==', false)] : []);
    listenPublicCollection('announcements', 'announcements', w ? [w('status', '==', 'published'), w('isDeleted', '==', false)] : []);
    listenPublicCollection('examAnnouncements', 'examAnnouncements', w ? [w('publishStatus', '==', 'published'), w('isDeleted', '==', false)] : []);
    listenPublicCollection('practiceQuizzes', 'practiceQuizzes', w ? [w('status', '==', 'published'), w('isDeleted', '==', false), w('questionStorage', '==', 'questions_v1')] : []);
    listenPublicCollection('seminars', 'seminars', w ? [w('publishStatus', '==', 'published'), w('isDeleted', '==', false)] : []);
  }

  async _subscribeAdminFirestore(adminProfile, gen = this._authGen) {
    this._unsubscribeAdminListeners();
    if (!this.firebase || !adminProfile || gen !== this._authGen) return;
    const { dbMod, db } = this.firebase;

    const isStillActiveForGen = () =>
      gen === this._authGen &&
      !this.isLoggingOut &&
      Boolean(this.currentAdmin) &&
      this.firebase?.auth?.currentUser?.uid === adminProfile.id;

    const listenAll = (colName, stateKey, asMap = false) => {
      const unsub = dbMod.onSnapshot(
        dbMod.collection(db, colName),
        async (snap) => {
          if (!isStillActiveForGen()) return;
          if (asMap) {
            const map = {};
            for (const d of snap.docs) map[d.id] = { id: d.id, ...d.data() };
            this._adminCache[stateKey] = map;
            this.state[stateKey] = map;
            this._notify();
            return;
          }
          let docs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
          if (stateKey === 'practiceQuizzes') {
            try { docs = await hydrateQuizzes(docs, this.firebase); }
            catch (err) { this.cloudStatus.lastError = err.message; return; }
            if (!isStillActiveForGen()) return;
          }
          if ((stateKey === 'courses' || stateKey === 'schedule' || stateKey === 'semesters') && docs.length === 0) {
            return;
          }
          if (docs.length > 0 || this.cloudStatus.firestoreHasData) {
            this._adminCache[stateKey] = docs;
            this.state[stateKey] = docs;
            this._notify();
          }
        },
        (err) => {
          if (!isStillActiveForGen()) return;
          this.cloudStatus.lastError = formatFirebaseErrorAr(err);
        }
      );
      this._adminUnsubscribers.push(unsub);
    };

    listenAll('materials', 'materials');
    listenAll('mathHomeworks', 'mathHomeworks');
    listenAll('announcements', 'announcements');
    listenAll('examAnnouncements', 'examAnnouncements');
    listenAll('practiceQuizzes', 'practiceQuizzes');
    listenAll('quizKeys', 'quizKeys', true);
    listenAll('seminars', 'seminars');
    listenAll('schedule', 'schedule');
    listenAll('semesters', 'semesters');
    listenAll('courses', 'courses');
    listenAll('tasks', 'tasks');
    listenAll('trash', 'trash');
    listenAll('activityLog', 'activityLog');

    if (adminProfile.role === ROLES.OWNER) {
      listenAll('admins', 'admins');
    } else {
      const selfUnsub = dbMod.onSnapshot(
        dbMod.doc(db, 'admins', adminProfile.id),
        async (snap) => {
          if (!isStillActiveForGen()) return;
          if (!snap.exists() || !isActiveAdmin({ id: snap.id, ...snap.data() })) {
            await this.logout({ silentError: true });
          } else {
            this.currentAdmin = { id: snap.id, email: adminProfile.email, ...snap.data() };
            this._notify();
          }
        },
        () => {}
      );
      this._adminUnsubscribers.push(selfUnsub);
    }
  }

  // ===========================================================================
  // PUBLIC READ PROJECTIONS (Strictly published-only, ZERO drafts/admins/logs/keys!)
  // ===========================================================================
  getPublicState() {
    const activeSemesterId = this.state.portalSettings.activeSemesterId;
    const src = (key) => {
      if (this.mode === 'firebase' && key in this._publicCache) return this._publicCache[key];
      return this.state[key] || [];
    };
    return {
      mode: this.mode,
      cloudStatus: { ...this.cloudStatus },
      functionsGradingEnabled: this._functionsGradingEnabled,
      section: 'B',
      portalSettings: { ...this.state.portalSettings },
      semesters: src('semesters').map(s => ({ ...s })),
      courses: src('courses').slice().sort((a, b) => (a.order || 0) - (b.order || 0)),
      schedule: src('schedule').filter(s => !isSoftDeleted(s) && s.semesterId === activeSemesterId),
      allSchedules: src('schedule').filter(s => !isSoftDeleted(s)),
      materials: src('materials').filter(m => !isSoftDeleted(m) && m.status === 'published'),
      mathHomeworks: src('mathHomeworks').filter(h => !isSoftDeleted(h) && h.status === 'published'),
      announcements: src('announcements').filter(a => !isSoftDeleted(a) && a.status === 'published'),
      examAnnouncements: src('examAnnouncements').filter(e => !isSoftDeleted(e) && e.publishStatus === 'published'),
      practiceQuizzes: src('practiceQuizzes')
        .filter(q => !isSoftDeleted(q) && q.status === 'published')
        .map(projectQuizForStudent),
      seminars: src('seminars')
        .filter(g => !isSoftDeleted(g) && g.publishStatus === 'published')
        .map(stripPrivateContactFields)
    };
  }

  async getOpenQuizKeysForImmediateMode(quizId) {
    const quiz = (this.state.practiceQuizzes || []).find(q => q.id === quizId && !isSoftDeleted(q) && q.status === 'published');
    if (!quiz || quiz.answerVisibility !== 'immediate' || quiz.gradingMode === 'server_hidden_keys') return null;
    if (this.mode === 'local_preview') {
      return this.state.quizKeys?.[quizId]?.answersByQuestionId || null;
    }
    if (this.mode === 'firebase' && this.firebase) {
      if (this.state.portalSettings.allowOpenKeyClientQuizzes !== true) return null;
      const { dbMod, db } = this.firebase;
      try {
        const snap = await dbMod.getDoc(dbMod.doc(db, 'practiceQuizOpenKeys', quizId));
        return snap.exists() ? (snap.data().answersByQuestionId || null) : null;
      } catch {
        return null;
      }
    }
    return null;
  }

  async submitPracticeQuiz(quizId, answers) {
    const quiz = (this.state.practiceQuizzes || []).find(q => q.id === quizId && !isSoftDeleted(q) && q.status === 'published');
    if (!quiz) throw new Error('الاختبار التدريبي غير متاح أو غير منشور.');

    const gradingMode = quiz.gradingMode || ((quiz.hideAnswersBeforeSubmit || quiz.answerVisibility === 'score_only') ? 'server_hidden_keys' : 'client_open_key');

    if (gradingMode === 'server_hidden_keys') {
      if (this.mode === 'local_preview') {
        const keyDoc = this.state.quizKeys?.[quizId];
        if (!keyDoc?.answersByQuestionId) throw new Error('مفاتيح التصحيح غير متوفرة لهذا الاختبار.');
        return gradeQuizAttempt(quiz, answers, keyDoc.answersByQuestionId);
      }
      if (!this._functionsGradingEnabled || this.mode !== 'firebase' || !this.firebase) {
        throw new Error('نمط إخفاء الإجابات (score_only) معطّل حالياً لأنه يتطلب نشر دالة التصحيح الخلفية gradePracticeQuiz على خطة Blaze.');
      }
      try {
        const fn = this.firebase.fnMod.httpsCallable(this.firebase.functions, 'gradePracticeQuiz');
        const res = await fn({ quizId, answers });
        return res.data;
      } catch (err) {
        throw new Error(formatFirebaseErrorAr(err));
      }
    }

    // client_open_key mode
    if (this.mode === 'firebase' && this.firebase) {
      const isAdminPreview = isActiveAdmin(this.currentAdmin);
      if (this.state.portalSettings.allowOpenKeyClientQuizzes !== true && !isAdminPreview) {
        throw new Error('لم يفعّل مالك البوابة (محسن) نمط الاختبارات التدريبية مفتوحة الإجابات في الإعدادات بعد.');
      }
      const { dbMod, db } = this.firebase;
      let keyDoc = null;
      try {
        const openSnap = await dbMod.getDoc(dbMod.doc(db, 'practiceQuizOpenKeys', quizId));
        if (openSnap.exists()) keyDoc = openSnap.data();
      } catch { /* fallback below only for active admin */ }
      if (!keyDoc && isAdminPreview && this._adminCache.quizKeys?.[quizId]) {
        keyDoc = this._adminCache.quizKeys[quizId];
      }
      if (!keyDoc?.answersByQuestionId) {
        throw new Error('مفاتيح التصحيح غير متوفرة لهذا الاختبار التدريبي.');
      }
      return gradeQuizAttempt(quiz, answers, keyDoc.answersByQuestionId);
    }

    const localKeyDoc = this.state.quizKeys?.[quizId];
    if (!localKeyDoc?.answersByQuestionId) {
      throw new Error('مفاتيح التصحيح غير متوفرة لهذا الاختبار.');
    }
    return gradeQuizAttempt(quiz, answers, localKeyDoc.answersByQuestionId);
  }

  // ===========================================================================
  // AUTHENTICATION (Real Firebase Auth; isolated dev preview on localhost only)
  // ===========================================================================
  async login({ email, password, localAccountId = null } = {}) {
    this.authError = '';
    if (this.mode === 'unconfigured') {
      throw new Error('لم يتم ربط مشروع Firebase بعد. لوحة الإدارة غير مفعّلة في الإنتاج.');
    }

    if (this.mode === 'firebase' && this.firebase) {
      const { authMod, auth } = this.firebase;
      try {
        const cred = await authMod.signInWithEmailAndPassword(auth, String(email || '').trim(), String(password || ''));
        // Reuse the same generation/promise created by onAuthStateChanged if it fired concurrently!
        const targetGen = this._inFlightVerify?.uid === cred.user.uid ? this._inFlightVerify.gen : ++this._authGen;
        const profile = await this._verifyAndActivateAdminSession(cred.user, targetGen);
        if (!profile) {
          throw new Error(this.authError || 'هذا الحساب غير مخوّل لإدارة بوابة شعبة B.');
        }
        return profile;
      } catch (err) {
        throw new Error(formatFirebaseErrorAr(err));
      }
    }

    if (this.mode === 'local_preview') {
      const target = localAccountId
        ? this.state.admins.find(a => a.id === localAccountId)
        : this.state.admins.find(a => a.email.toLowerCase() === String(email || '').trim().toLowerCase());
      if (!target) throw new Error('بيانات الحساب غير موجودة ضمن وضع التطوير المحلي.');
      if (!isActiveAdmin(target)) throw new Error('تم تعطيل هذا الحساب الإداري من قِبل المالك.');
      this.currentAdmin = target;
      if (this.storageBackend) this.storageBackend.setItem(DEV_SESSION_KEY, target.id);
      this._notify();
      return target;
    }

    throw new Error('وضع المصادقة غير مدعوم.');
  }

  async sendPasswordReset(email) {
    const cleanEmail = String(email || '').trim();
    if (cleanEmail.toLowerCase().endsWith('.invalid')) throw new Error('هذا اسم دخول داخلي دون بريد وارد؛ تغيير كلمة المرور يتم عبر محسن من إدارة الحسابات في Firebase.');
    if (!cleanEmail || !cleanEmail.includes('@')) throw new Error('يرجى إدخال بريد إلكتروني صحيح.');
    if (this.mode === 'firebase' && this.firebase) {
      try {
        await this.firebase.authMod.sendPasswordResetEmail(this.firebase.auth, cleanEmail);
        return { ok: true, message: 'تم إرسال رابط استعادة كلمة المرور إلى بريدك الإلكتروني.' };
      } catch (err) {
        throw new Error(formatFirebaseErrorAr(err));
      }
    }
    throw new Error('استعادة كلمة المرور متاحة فقط عند الاتصال بـ Firebase Authentication.');
  }

  /**
   * Reliable, race-proof logout:
   * 1. Invalidates `_authGen` immediately so any in-flight getDoc/onSnapshot is dropped.
   * 2. Awaits Firebase `signOut()`; on failure throws honest error and does NOT fake success.
   * 3. Unsubscribes admin listeners & clears private admin cache only.
   * 4. Preserves student preferences (theme, local quiz self-check attempts).
   * 5. Broadcasts logout across all open browser tabs.
   */
  async logout({ silentError = false } = {}) {
    if (this.isLoggingOut) return false;
    const logoutGen = ++this._authGen;
    this._inFlightVerify = null;
    this.isLoggingOut = true;
    this._notify();

    try {
      if (this.mode === 'firebase' && this.firebase) {
        await this.firebase.authMod.signOut(this.firebase.auth);
      }
      this._clearAdminSessionState();
      this._broadcastLogoutSignal();
      this.isLoggingOut = false;
      this._notify();
      return true;
    } catch (err) {
      if (logoutGen === this._authGen) this.isLoggingOut = false;
      this._notify();
      if (!silentError) {
        throw new Error(`تعذر تسجيل الخروج من الخادم: ${formatFirebaseErrorAr(err)}`);
      }
      return false;
    }
  }

  // ===========================================================================
  // SAFE OWNER-ONLY CLOUD MIGRATION (Never automatic!)
  // ===========================================================================
  async previewCloudMigration() {
    this._requirePermission('backupAndRestore');
    if (this.mode !== 'firebase' || !this.firebase) {
      throw new Error('معاينة الترحيل السحابي تتطلب الاتصال بمشروع Firebase.');
    }
    const { dbMod, db } = this.firebase;
    const seed = createInitialPortalState();
    const collections = [
      ['semesters', seed.semesters],
      ['courses', seed.courses],
      ['schedule', seed.schedule],
      ['materials', seed.materials],
      ['mathHomeworks', seed.mathHomeworks],
      ['announcements', seed.announcements]
    ];
    const plan = [];
    for (const [col, items] of collections) {
      const snap = await dbMod.getDocs(dbMod.collection(db, col));
      const existingIds = new Set(snap.docs.map(d => d.id));
      const missingIsDeleted = snap.docs.filter(d => typeof d.data()?.isDeleted !== 'boolean').length;
      const toCreate = items.filter(it => !existingIds.has(it.id));
      plan.push({
        collection: col,
        totalSeed: items.length,
        existingCount: existingIds.size,
        toCreateCount: toCreate.length,
        conflictsSkipped: items.length - toCreate.length,
        missingIsDeletedCount: missingIsDeleted
      });
    }
    const settingsSnap = await dbMod.getDoc(dbMod.doc(db, 'settings', 'portal'));
    return {
      settingsExists: settingsSnap.exists(),
      collections: plan
    };
  }

  async applyCloudMigration() {
    const actor = this._requirePermission('backupAndRestore');
    if (this.mode !== 'firebase' || !this.firebase) {
      throw new Error('الترحيل السحابي يتطلب الاتصال بمشروع Firebase.');
    }
    const { dbMod, db } = this.firebase;
    const seed = createInitialPortalState();
    const batch = dbMod.writeBatch(db);
    let written = 0;

    const settingsRef = dbMod.doc(db, 'settings', 'portal');
    const settingsSnap = await dbMod.getDoc(settingsRef);
    if (!settingsSnap.exists()) {
      batch.set(settingsRef, seed.portalSettings);
      written++;
    }

    const pairs = [
      ['semesters', seed.semesters],
      ['courses', seed.courses],
      ['schedule', seed.schedule],
      ['materials', seed.materials],
      ['mathHomeworks', seed.mathHomeworks],
      ['announcements', seed.announcements]
    ];
    for (const [col, items] of pairs) {
      const snap = await dbMod.getDocs(dbMod.collection(db, col));
      const existingIds = new Set(snap.docs.map(d => d.id));
      for (const it of items) {
        if (!existingIds.has(it.id)) {
          batch.set(dbMod.doc(db, col, it.id), { ...it, isDeleted: false });
          written++;
        }
      }
    }
    await batch.commit();
    this.cloudStatus.firestoreHasData = true;
    await this._logActivity(actor, 'cloud_migration', 'firestore', 'section-b', `ترحيل أولي آمن إلى Firestore (${written} مستند جديد دون استبدال الموجود)`);
    this._notify();
    return { written };
  }

  /**
   * Storage upload is intentionally disabled in the current Spark / Drive-links stage.
   * Cloud Storage for Firebase requires Blaze billing since September 2024.
   */
  async uploadAttachmentFile() {
    throw new Error('رفع الملفات إلى Firebase Storage معطّل في المرحلة الحالية (يعتمد المشروع روابط Google Drive فقط، وتفعيل Storage يتطلب خطة Blaze).');
  }

  // ===========================================================================
  // INTERNAL GUARD, BATCH & AUDIT HELPERS
  // ===========================================================================
  _requirePermission(permission) {
    if (this.mode === 'unconfigured') {
      throw new Error('Firebase غير مهيأ — لا يُسمح بالكتابة.');
    }
    if (this.currentAdmin && this.state.admins.length) {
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

  async _commitBatchOpsWithRetry(ops, { maxRetries = 2 } = {}) {
    if (!ops.length || this.mode !== 'firebase' || !this.firebase) return { totalBatches: 0, completedBatches: 0 };
    const { dbMod, db } = this.firebase;
    const chunks = [];
    let current = [];
    for (let i = 0; i < ops.length;) {
      const group = [ops[i++]];
      while (group[0].group && i < ops.length && ops[i].group === group[0].group) group.push(ops[i++]);
      if (group.length > BATCH_CHUNK_SIZE) throw new Error('مجموعة الحفظ أكبر من الحد الآمن.');
      if (current.length + group.length > BATCH_CHUNK_SIZE) { chunks.push(current); current = []; }
      current.push(...group);
    }
    if (current.length) chunks.push(current);

    let completedBatches = 0;
    for (const chunk of chunks) {
      let lastErr = null;
      let committed = false;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          const batch = dbMod.writeBatch(db);
          for (const op of chunk) {
            const ref = dbMod.doc(db, op.col, op.id);
            if (op.type === 'delete') batch.delete(ref);
            else if (op.merge) batch.set(ref, op.data, { merge: true });
            else batch.set(ref, op.data);
          }
          await batch.commit();
          completedBatches++;
          committed = true;
          break;
        } catch (err) {
          lastErr = err;
          if (!isTransientFirestoreError(err) || attempt === maxRetries) break;
          await new Promise(r => setTimeout(r, 150 * (attempt + 1)));
        }
      }
      if (!committed) {
        const err = new Error(`توقفت العملية عند الدفعة ${completedBatches + 1} من ${chunks.length}: ${formatFirebaseErrorAr(lastErr)}`);
        err.completedBatches = completedBatches;
        err.totalBatches = chunks.length;
        throw err;
      }
    }
    return { totalBatches: chunks.length, completedBatches };
  }

  _logActivity(actor, action, entityType, entityId, details) {
    const entry = {
      id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      actorId: actor.id,
      actorName: cleanDisplayName(actor.displayName || '').slice(0, 80),
      actorRole: actor.role,
      action: String(action || '').slice(0, 80),
      entityType: String(entityType || '').slice(0, 60),
      entityId: String(entityId || '').slice(0, 120),
      details: cleanDisplayName(details).slice(0, 500),
      timestampISO: this._nowIso()
    };
    this.state.activityLog.unshift(entry);
    if (this.state.activityLog.length > 500) this.state.activityLog.length = 500;
    if (this.mode === 'firebase' && this.firebase) {
      const { dbMod, db } = this.firebase;
      const serverCreatedAt = typeof dbMod.serverTimestamp === 'function' ? dbMod.serverTimestamp() : entry.timestampISO;
      const remoteEntry = { ...entry, serverCreatedAt };
      return dbMod.setDoc(dbMod.doc(db, 'activityLog', entry.id), remoteEntry)
        .then(() => {
          this.cloudStatus.lastAuditError = '';
          return entry;
        })
        .catch((err) => {
          this.cloudStatus.lastAuditError = formatFirebaseErrorAr(err);
          return entry;
        });
    }
    return Promise.resolve(entry);
  }

  async _syncCollectionDoc(colName, docId, data, { merge = true } = {}) {
    if (this.mode === 'firebase' && this.firebase) {
      const { dbMod, db } = this.firebase;
      try {
        await dbMod.setDoc(dbMod.doc(db, colName, docId), data, { merge });
      } catch (err) {
        throw new Error(formatFirebaseErrorAr(err));
      }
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
    await this._syncCollectionDoc('courses', existing.id, updated);
    this.state.courses = this.state.courses.map(c => c.id === existing.id ? updated : c);
    if (this.mode === 'firebase') this._adminCache.courses = this.state.courses;
    await this._logActivity(actor, 'update_course', 'course', existing.id, `تحديث بيانات مادة ${updated.code} (${updated.nameAr})`);
    this._persistDevLocal();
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
    const prev = isEdit ? this.state.materials.find(m => m.id === payload.id) : null;
    const item = {
      id: isEdit ? payload.id : `mat-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      subjectId: payload.subjectId,
      semesterId: payload.semesterId || prev?.semesterId || this.state.portalSettings.activeSemesterId,
      title: cleanDisplayName(payload.title),
      category: payload.category || 'lecture',
      description: cleanDisplayName(payload.description || ''),
      url: cleanUrl,
      sourceType: payload.sourceType || (cleanUrl.includes('drive.google.com') ? 'drive' : 'link'),
      sourceLabel: cleanDisplayName(payload.sourceLabel || prev?.sourceLabel || 'إضافة عبر لوحة الإدارة'),
      accessVerifiedPublic: payload.accessVerifiedPublic ?? prev?.accessVerifiedPublic ?? null,
      accessCheckedAt: payload.accessCheckedAt || prev?.accessCheckedAt || null,
      orderIndex: Number(payload.orderIndex) || (this.state.materials.filter(m => m.subjectId === payload.subjectId).length + 1),
      status: ['published', 'draft', 'archived'].includes(payload.status) ? payload.status : 'published',
      isDeleted: false,
      createdAt: prev?.createdAt || now,
      updatedAt: now,
      updatedBy: actor.displayName
    };
    if (!item.title) throw new Error('عنوان الملف أو المحاضرة مطلوب.');

    await this._syncCollectionDoc('materials', item.id, item);
    if (isEdit) this.state.materials = this.state.materials.map(m => m.id === item.id ? item : m);
    else this.state.materials.push(item);
    if (this.mode === 'firebase') this._adminCache.materials = this.state.materials;
    await this._logActivity(actor, isEdit ? 'update_material' : 'create_material', 'material', item.id, `${item.subjectId}: ${item.title}`);
    this._persistDevLocal();
    this._notify();
    return item;
  }

  async saveMathHomework(payload, { idempotencyKey = null } = {}) {
    const actor = this._requirePermission('manageMath');
    if (this._checkIdempotency(idempotencyKey)) return { duplicateSkipped: true };
    if (findDangerousFields(payload).length) throw new Error('نصوص غير آمنة مرفوضة.');

    const now = this._nowIso();
    const prev = payload.id ? this.state.mathHomeworks.find(h => h.id === payload.id) : null;
    const isEdit = Boolean(prev);
    const steps = Array.isArray(payload.solutionSteps)
      ? payload.solutionSteps.map(s => String(s).trim()).filter(Boolean)
      : String(payload.solutionStepsText || '').split('\n').map(s => s.trim()).filter(Boolean);

    const incomingAttachments = payload.attachments !== undefined ? payload.attachments : (prev?.attachments || []);
    const safeAttachments = [];
    for (const att of (incomingAttachments || [])) {
      const rawUrl = String(att?.url || '').trim();
      if (!rawUrl) continue;
      if (rawUrl.startsWith('data:')) {
        const isExistingLegacy = Boolean(prev?.attachments?.some(pa => pa.url === rawUrl));
        if (this.mode === 'firebase' && !isExistingLegacy) {
          throw new Error('لا يُسمح بتضمين صور Base64 داخل مستند Firestore (حد المستند 1 MiB). أضف رابط Google Drive أو HTTPS بدلاً من ذلك.');
        }
        safeAttachments.push({
          id: att.id || `att-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          title: cleanDisplayName(att.title || 'صورة مرفقة قديمة'),
          url: rawUrl,
          type: 'image'
        });
        continue;
      }
      const cleanUrl = sanitizeUrl(rawUrl);
      if (!cleanUrl) throw new Error('رابط أحد مرفقات الواجب غير صالح أو غير آمن.');
      safeAttachments.push({
        id: att.id || `att-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        title: cleanDisplayName(att.title || 'مرفق'),
        url: cleanUrl,
        type: att.type === 'image' ? 'image' : (cleanUrl.includes('drive.google.com') ? 'drive' : (att.type || 'link'))
      });
    }

    const item = {
      id: isEdit ? prev.id : `mhw-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      subjectId: 'MT101',
      semesterId: payload.semesterId || prev?.semesterId || this.state.portalSettings.activeSemesterId,
      number: Number(payload.number) || (this.state.mathHomeworks.length + 1),
      orderIndex: Number(payload.orderIndex) || Number(payload.number) || (this.state.mathHomeworks.length + 1),
      title: cleanDisplayName(payload.title),
      topic: cleanDisplayName(payload.topic || ''),
      date: cleanDisplayName(payload.date || ''),
      questionsText: String(payload.questionsText || '').trim(),
      solutionSteps: steps,
      solutionStatus: steps.length > 0 && payload.solutionStatus !== 'incomplete' ? 'complete' : 'incomplete',
      solutionSourceNote: cleanDisplayName(payload.solutionSourceNote ?? (prev?.solutionSourceNote || '')),
      attachments: safeAttachments,
      status: ['published', 'draft', 'archived'].includes(payload.status) ? payload.status : 'draft',
      isDeleted: false,
      createdAt: prev?.createdAt || now,
      updatedAt: now,
      updatedBy: actor.displayName
    };
    if (!item.title || !item.questionsText) throw new Error('عنوان الواجب ونص الأسئلة مطلوبان.');
    if (estimateUtf8Bytes(item) > MAX_FIRESTORE_DOC_BYTES) {
      throw new Error('حجم الواجب ومرفقاته يتجاوز الحد الآمن لمستند Firestore (900 كيلوبايت). استبدل الصور المضمّنة بروابط Google Drive.');
    }

    await this._syncCollectionDoc('mathHomeworks', item.id, item);
    if (isEdit) this.state.mathHomeworks = this.state.mathHomeworks.map(h => h.id === item.id ? item : h);
    else this.state.mathHomeworks.push(item);
    if (this.mode === 'firebase') this._adminCache.mathHomeworks = this.state.mathHomeworks;
    await this._logActivity(actor, isEdit ? 'update_math_homework' : 'create_math_homework', 'math_homework', item.id, `واجب #${item.number}: ${item.title}`);
    this._persistDevLocal();
    this._notify();
    return item;
  }

  async saveAnnouncement(payload, { idempotencyKey = null } = {}) {
    const actor = this._requirePermission('manageContent');
    if (this._checkIdempotency(idempotencyKey)) return { duplicateSkipped: true };
    if (findDangerousFields(payload).length) throw new Error('نصوص غير آمنة مرفوضة.');
    const now = this._nowIso();
    const prev = payload.id ? this.state.announcements.find(a => a.id === payload.id) : null;
    const isEdit = Boolean(prev);
    const item = {
      id: isEdit ? prev.id : `ann-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      semesterId: payload.semesterId || prev?.semesterId || this.state.portalSettings.activeSemesterId,
      subjectId: COURSE_IDS.includes(payload.subjectId) ? payload.subjectId : '',
      title: cleanDisplayName(payload.title),
      body: String(payload.body || '').trim(),
      priority: ['normal', 'important', 'urgent'].includes(payload.priority) ? payload.priority : 'normal',
      pinned: Boolean(payload.pinned),
      status: ['published', 'draft', 'archived'].includes(payload.status) ? payload.status : 'published',
      isDeleted: false,
      createdAt: prev?.createdAt || now,
      updatedAt: now,
      authorName: actor.displayName
    };
    if (!item.title || !item.body) throw new Error('عنوان التبليغ ونصه مطلوبان.');
    await this._syncCollectionDoc('announcements', item.id, item);
    if (isEdit) this.state.announcements = this.state.announcements.map(a => a.id === item.id ? item : a);
    else this.state.announcements.unshift(item);
    if (this.mode === 'firebase') this._adminCache.announcements = this.state.announcements;
    await this._logActivity(actor, isEdit ? 'update_announcement' : 'create_announcement', 'announcement', item.id, item.title);
    this._persistDevLocal();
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
      semesterId: payload.semesterId || existing?.semesterId || this.state.portalSettings.activeSemesterId,
      subjectId: payload.subjectId,
      type: payload.type || 'quiz',
      title: cleanDisplayName(payload.title),
      topics: cleanDisplayName(payload.topics || ''),
      dateISO: payload.dateISO || null,
      previousDateISO: existing ? (existing.previousDateISO || null) : null,
      postponementReason: cleanDisplayName(payload.postponementReason ?? (existing?.postponementReason || '')),
      room: cleanDisplayName(payload.room || ''),
      notes: cleanDisplayName(payload.notes || ''),
      reviewLinks,
      status: ['upcoming', 'completed', 'postponed', 'cancelled'].includes(payload.status) ? payload.status : 'upcoming',
      publishStatus: ['published', 'draft', 'archived'].includes(payload.publishStatus) ? payload.publishStatus : 'published',
      isDeleted: false,
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
      updatedBy: actor.displayName
    };

    if (existing && payload.status === 'postponed' && existing.status !== 'postponed') {
      item = buildPostponedExamPatch(
        { ...item, dateISO: existing.dateISO },
        { newDateISO: payload.dateISO, reason: payload.postponementReason }
      );
    }

    if (!item.title) throw new Error('عنوان إعلان الكوز أو الامتحان مطلوب.');
    await this._syncCollectionDoc('examAnnouncements', item.id, item);
    if (existing) this.state.examAnnouncements = this.state.examAnnouncements.map(e => e.id === item.id ? item : e);
    else this.state.examAnnouncements.unshift(item);
    if (this.mode === 'firebase') this._adminCache.examAnnouncements = this.state.examAnnouncements;
    await this._logActivity(actor, existing ? 'update_exam_announcement' : 'create_exam_announcement', 'exam_announcement', item.id, `${item.subjectId}: ${item.title}`);
    this._persistDevLocal();
    this._notify();
    return item;
  }

  /**
   * Atomically persist a practice quiz with strictly separated answer keys:
   * - `practiceQuizzes/{id}`: ZERO answer keys (`correctOptionId`, `modelAnswer`, `explanation` stripped!)
   * - `quizKeys/{id}`: private admin-only answer keys
   * - `practiceQuizOpenKeys/{id}`: ONLY written if `status === 'published' && gradingMode === 'client_open_key' && allowOpenKeyClientQuizzes === true`
   */
  async savePracticeQuiz(rawQuiz, { mode = 'upsert', publishImmediately = false } = {}) {
    const actor = this._requirePermission('manageQuizzes');
    if (publishImmediately) this._requirePermission('importAndPublish');

    const validation = validateQuizImport(rawQuiz, {
      existingQuizzes: this.state.practiceQuizzes,
      activeSemesterId: this.state.portalSettings.activeSemesterId
    });
    if (!validation.ok) throw new Error(validation.errors.map(e => e.message).join(' | '));

    const isHiddenMode = validation.normalizedQuiz.answerVisibility === 'score_only' || validation.normalizedQuiz.hideAnswersBeforeSubmit;
    if (this.mode === 'firebase' && isHiddenMode && !this._functionsGradingEnabled) {
      throw new Error('نمط إخفاء الإجابات (score_only) معطّل حالياً لأنه يتطلب نشر دالة التصحيح الخلفية gradePracticeQuiz على خطة Blaze. استخدم نمط after_submit أو immediate إن كان معتمداً للتدريب مفتوح الإجابات.');
    }

    const now = this._nowIso();
    const baseQuiz = { ...validation.normalizedQuiz };
    const existing = this.state.practiceQuizzes.find(q => q.id === baseQuiz.id && !isSoftDeleted(q));
    if (mode === 'create_new' && existing) baseQuiz.id = `${baseQuiz.id}-${Date.now().toString().slice(-4)}`;

    const nextStatus = publishImmediately
      ? 'published'
      : (rawQuiz.status === 'published' && hasPermission(actor, 'importAndPublish') ? 'published' : 'draft');

    const { publicQuiz, quizKeyDoc } = splitQuizPublicAndKeys({
      ...baseQuiz,
      status: nextStatus,
      isDeleted: false,
      questionRevision: quizRevision(),
      createdAt: existing && mode !== 'create_new' ? existing.createdAt : now,
      updatedAt: now,
      updatedBy: actor.displayName
    });
    const fullKeyDoc = { ...quizKeyDoc, updatedAt: now, updatedBy: actor.displayName };
    const shouldWriteOpenKeys =
      publicQuiz.status === 'published' &&
      publicQuiz.gradingMode === 'client_open_key' &&
      this.state.portalSettings.allowOpenKeyClientQuizzes === true;

    if (this.mode === 'firebase' && this.firebase) {
      const ops = [
        ...quizWriteOps(publicQuiz),
        { type: 'set', col: 'quizKeys', id: publicQuiz.id, data: fullKeyDoc, merge: false }
      ];
      if (shouldWriteOpenKeys) {
        ops.push({ type: 'set', col: 'practiceQuizOpenKeys', id: publicQuiz.id, data: fullKeyDoc, merge: false });
      } else {
        ops.push({ type: 'delete', col: 'practiceQuizOpenKeys', id: publicQuiz.id });
      }
      await this._commitBatchOpsWithRetry(ops);
    }

    if (existing && mode !== 'create_new') {
      this.state.practiceQuizzes = this.state.practiceQuizzes.map(q => q.id === existing.id ? publicQuiz : q);
    } else {
      this.state.practiceQuizzes.unshift(publicQuiz);
    }
    this.state.quizKeys = { ...(this.state.quizKeys || {}), [publicQuiz.id]: fullKeyDoc };
    if (this.mode === 'firebase') {
      this._adminCache.practiceQuizzes = this.state.practiceQuizzes;
      this._adminCache.quizKeys = this.state.quizKeys;
    }

    await this._logActivity(actor, existing && mode !== 'create_new' ? 'update_practice_quiz' : 'import_practice_quiz', 'practice_quiz', publicQuiz.id, `${publicQuiz.subjectId}: ${publicQuiz.title} (keys separated)`);
    this._persistDevLocal();
    this._notify();
    return publicQuiz;
  }

  async setPracticeQuizStatus(quizId, status) {
    const actor = this._requirePermission(status === 'published' ? 'importAndPublish' : 'manageQuizzes');
    if (!['published', 'draft', 'archived'].includes(status)) throw new Error('حالة الاختبار غير صالحة.');
    const existing = this.state.practiceQuizzes.find(q => q.id === quizId && !isSoftDeleted(q));
    if (!existing) throw new Error('الاختبار غير موجود.');
    const keyDoc = this.state.quizKeys?.[quizId];
    if (status === 'published' && !keyDoc?.answersByQuestionId) {
      throw new Error('لا يمكن نشر الاختبار لأن مفاتيح التصحيح الخاصة (quizKeys) غير موجودة.');
    }

    const now = this._nowIso();
    const { publicQuiz } = splitQuizPublicAndKeys({
      ...existing,
      status,
      isDeleted: false,
      updatedAt: now,
      updatedBy: actor.displayName
    });
    const shouldWriteOpenKeys =
      status === 'published' &&
      publicQuiz.gradingMode === 'client_open_key' &&
      this.state.portalSettings.allowOpenKeyClientQuizzes === true;

    if (this.mode === 'firebase' && this.firebase) {
      const ops = [
        ...quizWriteOps(publicQuiz)
      ];
      if (shouldWriteOpenKeys) {
        ops.push({ type: 'set', col: 'practiceQuizOpenKeys', id: quizId, data: { ...keyDoc, updatedAt: now }, merge: false });
      } else {
        ops.push({ type: 'delete', col: 'practiceQuizOpenKeys', id: quizId });
      }
      await this._commitBatchOpsWithRetry(ops);
    }

    this.state.practiceQuizzes = this.state.practiceQuizzes.map(q => q.id === quizId ? publicQuiz : q);
    if (this.mode === 'firebase') this._adminCache.practiceQuizzes = this.state.practiceQuizzes;
    await this._logActivity(actor, 'quiz_status_change', 'practice_quiz', quizId, `تغيير حالة «${publicQuiz.title}» إلى ${status}`);
    this._persistDevLocal();
    this._notify();
    return publicQuiz;
  }

  async saveSeminarGroup(payload, { idempotencyKey = null } = {}) {
    const actor = this._requirePermission('manageSeminars');
    if (this._checkIdempotency(idempotencyKey)) return { duplicateSkipped: true };

    const now = this._nowIso();
    const subjectId = String(payload.subjectId || '').toUpperCase();
    const semesterId = payload.semesterId || this.state.portalSettings.activeSemesterId;
    const existing = payload.id ? this.state.seminars.find(g => g.id === payload.id && !isSoftDeleted(g)) : null;

    const rawMembers = Array.isArray(payload.members) ? payload.members : [];
    if (rawMembers.some(m => typeof m !== 'string')) {
      throw new Error('أسماء الأعضاء يجب أن تكون نصوصاً بسيطة فقط بدون كائنات أو بيانات اتصال متداخلة.');
    }
    const cleanMembers = rawMembers.map(cleanDisplayName).filter(Boolean);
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
        source: cleanUrl.includes('drive.google.com') ? 'drive' : 'link'
      });
    }

    const canPublish = actor.role === ROLES.OWNER;
    const desiredPublish = payload.publishStatus || existing?.publishStatus || 'published';
    const publishStatus = (desiredPublish === 'published' && !canPublish) ? 'draft' : desiredPublish;

    let candidate = pickSeminarFields({
      id: existing ? existing.id : `sem-${subjectId.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      subjectId,
      semesterId,
      groupNumber: Number(payload.groupNumber) || (this.state.seminars.filter(g => g.subjectId === subjectId && !isSoftDeleted(g)).length + 1),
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
      publishStatus,
      isDeleted: false,
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
      updatedBy: actor.displayName
    });

    if (existing && payload.status === 'postponed' && existing.status !== 'postponed') {
      candidate = pickSeminarFields(buildPostponedSeminarPatch(
        { ...candidate, scheduledDateISO: existing.scheduledDateISO, turnOrder: existing.turnOrder },
        { newDateISO: payload.scheduledDateISO, reason: payload.postponementReason }
      ));
    }

    // In Firebase mode, refresh existing groups for this course+semester before duplicate check
    let existingForCheck = this.state.seminars;
    if (this.mode === 'firebase' && this.firebase?.dbMod?.getDocs) {
      const { dbMod, db } = this.firebase;
      const qRef = dbMod.query && dbMod.where
        ? dbMod.query(
            dbMod.collection(db, 'seminars'),
            dbMod.where('subjectId', '==', subjectId),
            dbMod.where('semesterId', '==', semesterId),
            dbMod.where('isDeleted', '==', false)
          )
        : dbMod.collection(db, 'seminars');
      const snap = await dbMod.getDocs(qRef);
      existingForCheck = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    }

    const check = validateSingleSeminarGroup(candidate, { existingGroups: existingForCheck });
    if (!check.ok) throw new Error(check.errors.join(' | '));

    await this._syncCollectionDoc('seminars', candidate.id, candidate, { merge: false });
    if (existing) this.state.seminars = this.state.seminars.map(g => g.id === existing.id ? candidate : g);
    else this.state.seminars.push(candidate);
    if (this.mode === 'firebase') this._adminCache.seminars = this.state.seminars;
    await this._logActivity(actor, existing ? 'update_seminar_group' : 'create_seminar_group', 'seminar', candidate.id, `${candidate.subjectId} — كروب #${candidate.groupNumber} (${candidate.publishStatus})`);
    this._persistDevLocal();
    this._notify();
    return candidate;
  }

  async commitSeminarImport(rawInput, { format = 'json', targetSubjectId = '' } = {}) {
    const actor = this._requirePermission('manageSeminars');
    this._requirePermission('importAndPublish');

    let existingForCheck = this.state.seminars;
    if (this.mode === 'firebase' && this.firebase?.dbMod?.getDocs) {
      const { dbMod, db } = this.firebase;
      const snap = await dbMod.getDocs(dbMod.collection(db, 'seminars'));
      existingForCheck = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    }

    const validation = validateSeminarImport(rawInput, {
      format,
      targetSubjectId,
      existingGroups: existingForCheck,
      activeSemesterId: this.state.portalSettings.activeSemesterId
    });
    if (!validation.ok) throw new Error(validation.errors.map(e => e.message).join(' | '));

    const now = this._nowIso();
    const nextSeminars = [...this.state.seminars];
    const ops = [];
    for (const grp of validation.normalizedGroups) {
      const idx = nextSeminars.findIndex(x => x.id === grp.id && !isSoftDeleted(x));
      const record = pickSeminarFields({
        ...grp,
        publishStatus: actor.role === ROLES.OWNER ? 'published' : 'draft',
        isDeleted: false,
        createdAt: idx >= 0 ? nextSeminars[idx].createdAt : now,
        updatedAt: now,
        updatedBy: actor.displayName
      });
      if (idx >= 0) nextSeminars[idx] = record;
      else nextSeminars.push(record);
      ops.push({ type: 'set', col: 'seminars', id: record.id, data: record, merge: false });
    }

    if (this.mode === 'firebase' && this.firebase) {
      await this._commitBatchOpsWithRetry(ops);
    }

    this.state.seminars = nextSeminars;
    if (this.mode === 'firebase') this._adminCache.seminars = this.state.seminars;
    await this._logActivity(actor, 'import_seminars', 'seminar_batch', validation.subjectId, `استيراد سمنرات ${validation.subjectId} (${validation.summary.total} كروب)`);
    this._persistDevLocal();
    this._notify();
    return validation;
  }

  async copyFixedSeminarRoster(fromSubjectId, toSubjectId) {
    const actor = this._requirePermission('manageSeminars');
    if (!COURSE_IDS.includes(fromSubjectId) || !COURSE_IDS.includes(toSubjectId)) throw new Error('المادة غير صالحة.');
    if (fromSubjectId === toSubjectId) throw new Error('اختر مادة مختلفة.');

    const semId = this.state.portalSettings.activeSemesterId;
    const sourceGroups = this.state.seminars
      .filter(g => !isSoftDeleted(g) && g.subjectId === fromSubjectId && g.semesterId === semId)
      .sort((a, b) => (a.groupNumber || 0) - (b.groupNumber || 0));
    if (!sourceGroups.length) throw new Error('المادة المصدر لا تحتوي كروبات محفوظة بعد.');

    const canPublish = actor.role === ROLES.OWNER;
    const now = this._nowIso();
    let copied = 0;
    const created = [];
    const ops = [];
    for (const sg of sourceGroups) {
      const exists = this.state.seminars.some(g => !isSoftDeleted(g) && g.subjectId === toSubjectId && g.semesterId === semId && g.groupNumber === sg.groupNumber);
      if (exists) continue;
      const cloned = pickSeminarFields({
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
        publishStatus: canPublish ? 'published' : 'draft',
        isDeleted: false,
        createdAt: now,
        updatedAt: now,
        updatedBy: actor.displayName
      });
      ops.push({ type: 'set', col: 'seminars', id: cloned.id, data: cloned, merge: false });
      created.push(cloned);
      copied++;
    }

    if (this.mode === 'firebase' && ops.length) {
      await this._commitBatchOpsWithRetry(ops);
    }
    this.state.seminars.push(...created);
    if (this.mode === 'firebase') this._adminCache.seminars = this.state.seminars;

    await this._logActivity(actor, 'copy_seminar_roster', 'seminar_batch', toSubjectId, `نسخ ${copied} كروب ثابت من ${fromSubjectId} إلى ${toSubjectId}`);
    this._persistDevLocal();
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
      semesterId: slotPatch.semesterId || existing?.semesterId || this.state.portalSettings.activeSemesterId,
      day: Number(slotPatch.day),
      start: cleanDisplayName(slotPatch.start),
      end: cleanDisplayName(slotPatch.end),
      timeLabel: cleanDisplayName(slotPatch.timeLabel),
      room: cleanDisplayName(slotPatch.room),
      isDeleted: false,
      updatedAt: this._nowIso(),
      updatedBy: actor.displayName
    };
    await this._syncCollectionDoc('schedule', updated.id, updated);
    if (existing) this.state.schedule = this.state.schedule.map(s => s.id === existing.id ? updated : s);
    else this.state.schedule.push(updated);
    if (this.mode === 'firebase') this._adminCache.schedule = this.state.schedule;
    await this._logActivity(actor, 'update_schedule', 'schedule', updated.id, `تعديل حصة ${updated.subjectId} (${updated.room})`);
    this._persistDevLocal();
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
      isDeleted: false,
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now
    };
    if (!item.title) throw new Error('عنوان المهمة مطلوب.');
    await this._syncCollectionDoc('tasks', item.id, item);
    if (existing) this.state.tasks = this.state.tasks.map(t => t.id === item.id ? item : t);
    else this.state.tasks.unshift(item);
    if (this.mode === 'firebase') this._adminCache.tasks = this.state.tasks;
    await this._logActivity(actor, existing ? 'update_task' : 'create_task', 'task', item.id, `${item.title} (${item.status})`);
    this._persistDevLocal();
    this._notify();
    return item;
  }

  async softDeleteEntity(collectionKey, id, requiredPermission = null) {
    const perm = requiredPermission || permissionForCollection(collectionKey);
    const actor = this._requirePermission(perm);
    if (perm !== permissionForCollection(collectionKey)) {
      this._requirePermission(permissionForCollection(collectionKey));
    }
    const list = this.state[collectionKey];
    if (!Array.isArray(list)) throw new Error('مجموعة غير صالحة.');
    const item = list.find(x => x.id === id && !isSoftDeleted(x));
    if (!item) throw new Error('العنصر غير موجود.');

    const now = this._nowIso();
    const deletedRecord = { ...item, isDeleted: true, deletedAt: now, deletedBy: actor.displayName, deletedByUid: actor.id };
    const trashEntry = {
      trashId: `tr-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      collectionKey,
      entityId: id,
      title: item.title || `كروب #${item.groupNumber || id}`,
      deletedAt: now,
      deletedBy: actor.displayName,
      retentionDays: TRASH_RETENTION_DAYS,
      payload: deletedRecord
    };

    if (this.mode === 'firebase' && this.firebase) {
      const ops = [
        { type: 'set', col: collectionKey, id, data: collectionKey === 'practiceQuizzes' ? quizMetadata(deletedRecord) : deletedRecord, merge: true },
        { type: 'set', col: 'trash', id: trashEntry.trashId, data: trashEntry, merge: false }
      ];
      if (collectionKey === 'practiceQuizzes') {
        ops.push({ type: 'delete', col: 'practiceQuizOpenKeys', id });
      }
      await this._commitBatchOpsWithRetry(ops);
    }

    this.state[collectionKey] = list.filter(x => x.id !== id);
    this.state.trash.unshift(trashEntry);
    if (this.mode === 'firebase') {
      this._adminCache[collectionKey] = this.state[collectionKey];
      this._adminCache.trash = this.state.trash;
    }
    await this._logActivity(actor, 'soft_delete', collectionKey, id, `نقل إلى سلة المحذوفات: ${trashEntry.title}`);
    this._persistDevLocal();
    this._notify();
    return true;
  }

  /**
   * Restore a soft-deleted item atomically:
   * - Enforces collection-specific permission (matching firestore.rules!).
   * - Sets `isDeleted: false` AND genuinely removes `deletedAt`/`deletedBy`/`deletedByUid` via `deleteField()`.
   * - Deletes the `trash/{trashId}` doc in the SAME batch — NEVER swallows errors!
   */
  async restoreFromTrash(trashId) {
    const entry = this.state.trash.find(t => t.trashId === trashId);
    if (!entry) throw new Error('العنصر غير موجود في سلة المحذوفات.');
    const actor = this._requirePermission(permissionForCollection(entry.collectionKey));

    const restoredLocal = { ...entry.payload, isDeleted: false };
    delete restoredLocal.deletedAt;
    delete restoredLocal.deletedBy;
    delete restoredLocal.deletedByUid;

    if (this.mode === 'firebase' && this.firebase) {
      const { dbMod } = this.firebase;
      const deleteSentinel = typeof dbMod.deleteField === 'function' ? dbMod.deleteField() : null;
      const remotePatch = {
        ...(entry.collectionKey === 'practiceQuizzes' ? quizMetadata(restoredLocal) : restoredLocal),
        isDeleted: false,
        deletedAt: deleteSentinel,
        deletedBy: deleteSentinel,
        deletedByUid: deleteSentinel
      };
      const ops = [
        { type: 'set', col: entry.collectionKey, id: entry.entityId, data: remotePatch, merge: true },
        { type: 'delete', col: 'trash', id: trashId }
      ];
      if (
        entry.collectionKey === 'practiceQuizzes' &&
        restoredLocal.status === 'published' &&
        restoredLocal.gradingMode === 'client_open_key' &&
        this.state.portalSettings.allowOpenKeyClientQuizzes === true &&
        this.state.quizKeys?.[entry.entityId]
      ) {
        ops.push({ type: 'set', col: 'practiceQuizOpenKeys', id: entry.entityId, data: this.state.quizKeys[entry.entityId], merge: false });
      }
      await this._commitBatchOpsWithRetry(ops);
    }

    this.state[entry.collectionKey] = [
      restoredLocal,
      ...(this.state[entry.collectionKey] || []).filter(x => x.id !== entry.entityId)
    ];
    this.state.trash = this.state.trash.filter(t => t.trashId !== trashId);
    if (this.mode === 'firebase') {
      this._adminCache[entry.collectionKey] = this.state[entry.collectionKey];
      this._adminCache.trash = this.state.trash;
    }
    await this._logActivity(actor, 'restore_from_trash', entry.collectionKey, entry.entityId, `استعادة من سلة المحذوفات: ${entry.title}`);
    this._persistDevLocal();
    this._notify();
    return restoredLocal;
  }

  async permanentlyDeleteTrash(trashId) {
    const actor = this._requirePermission('permanentDelete');
    const entry = this.state.trash.find(t => t.trashId === trashId);
    if (!entry) throw new Error('العنصر غير موجود في سلة المحذوفات.');

    if (this.mode === 'firebase' && this.firebase) {
      const ops = [
        { type: 'delete', col: 'trash', id: trashId },
        { type: 'delete', col: entry.collectionKey, id: entry.entityId }
      ];
      if (entry.collectionKey === 'practiceQuizzes') {
        ops.push({ type: 'delete', col: 'quizKeys', id: entry.entityId });
        ops.push({ type: 'delete', col: 'practiceQuizOpenKeys', id: entry.entityId });
      }
      await this._commitBatchOpsWithRetry(ops);
    } else if (entry.collectionKey === 'practiceQuizzes' && this.state.quizKeys) {
      const nextKeys = { ...this.state.quizKeys };
      delete nextKeys[entry.entityId];
      this.state.quizKeys = nextKeys;
    }

    this.state.trash = this.state.trash.filter(t => t.trashId !== trashId);
    if (this.mode === 'firebase') this._adminCache.trash = this.state.trash;
    await this._logActivity(actor, 'permanent_delete', entry.collectionKey, entry.entityId, `حذف نهائي: ${entry.title}`);
    this._persistDevLocal();
    this._notify();
    return true;
  }

  /**
   * Update Firestore `admins/{uid}` role permissions & active flag.
   * NOTE: Setting `active: false` immediately revokes Firestore & Admin Panel access.
   * Disabling the underlying Firebase Auth user account requires Firebase Console
   * or the `manageAdminRole` Cloud Function (Blaze).
   */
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

    await this._syncCollectionDoc('admins', targetId, updated);
    this.state.admins = this.state.admins.map(a => a.id === targetId ? updated : a);
    if (this.mode === 'firebase') this._adminCache.admins = this.state.admins;
    await this._logActivity(actor, 'update_admin_account', 'admin', targetId, `تحديث صلاحيات ${updated.displayName} (active=${updated.active} — Firestore only)`);
    this._persistDevLocal();
    this._notify();
    return updated;
  }

  async updatePortalSettings(patch) {
    const actor = this._requirePermission('manageOwnershipSettings');
    if (findDangerousFields(patch).length) throw new Error('نصوص غير آمنة مرفوضة.');
    const prevAllowOpen = this.state.portalSettings.allowOpenKeyClientQuizzes === true;
    const nextAllowOpen = typeof patch.allowOpenKeyClientQuizzes === 'boolean'
      ? patch.allowOpenKeyClientQuizzes
      : prevAllowOpen;

    const updated = {
      ...this.state.portalSettings,
      portalName: cleanDisplayName(patch.portalName || this.state.portalSettings.portalName),
      shortTitle: cleanDisplayName(patch.shortTitle || this.state.portalSettings.shortTitle),
      subtitle: cleanDisplayName(patch.subtitle ?? this.state.portalSettings.subtitle),
      academicYear: cleanDisplayName(patch.academicYear || this.state.portalSettings.academicYear),
      semesterName: cleanDisplayName(patch.semesterName || this.state.portalSettings.semesterName),
      footerText: cleanDisplayName(patch.footerText || 'بإدارة محسن'),
      allowOpenKeyClientQuizzes: nextAllowOpen
    };

    if (this.mode === 'firebase' && this.firebase) {
      const ops = [{ type: 'set', col: 'settings', id: 'portal', data: updated, merge: true }];
      // Sync practiceQuizOpenKeys whenever the Owner flips allowOpenKeyClientQuizzes!
      if (prevAllowOpen !== nextAllowOpen) {
        for (const q of (this.state.practiceQuizzes || [])) {
          if (isSoftDeleted(q) || q.status !== 'published' || q.gradingMode !== 'client_open_key') continue;
          if (nextAllowOpen && this.state.quizKeys?.[q.id]) {
            ops.push({ type: 'set', col: 'practiceQuizOpenKeys', id: q.id, data: this.state.quizKeys[q.id], merge: false });
          } else if (!nextAllowOpen) {
            ops.push({ type: 'delete', col: 'practiceQuizOpenKeys', id: q.id });
          }
        }
      }
      await this._commitBatchOpsWithRetry(ops);
    }

    this.state.portalSettings = updated;
    await this._logActivity(actor, 'update_settings', 'settings', 'portal', `تحديث إعدادات البوابة (${updated.footerText}، allowOpenKeyClientQuizzes=${nextAllowOpen})`);
    this._persistDevLocal();
    this._notify();
    return updated;
  }

  async startNewSemester(options) {
    const actor = this._requirePermission('manageArchive');
    const res = transitionToNewSemester(this.state, options);
    if (!res.ok) throw new Error(res.error);

    if (this.mode === 'firebase' && this.firebase) {
      const ops = [
        ...res.nextState.semesters.map(s => ({ type: 'set', col: 'semesters', id: s.id, data: s, merge: true })),
        { type: 'set', col: 'settings', id: 'portal', data: res.nextState.portalSettings, merge: true },
        ...(res.copiedScheduleSlots || []).map(slot => ({ type: 'set', col: 'schedule', id: slot.id, data: slot, merge: false }))
      ];
      await this._commitBatchOpsWithRetry(ops);
    }

    this.state = res.nextState;
    if (this.mode === 'firebase') {
      this._adminCache.semesters = this.state.semesters;
      this._adminCache.schedule = this.state.schedule;
    }
    await this._logActivity(actor, 'start_new_semester', 'semester', options.id, `بدء فصل جديد: ${options.academicYear} — ${options.name} (scheduleCopied=${(res.copiedScheduleSlots || []).length})`);
    this._persistDevLocal();
    this._notify();
    return this.state.portalSettings.activeSemesterId;
  }

  async activateSemester(semesterId) {
    const actor = this._requirePermission('manageArchive');
    const target = this.state.semesters.find(s => s.id === semesterId);
    if (!target) throw new Error('الفصل المطلوب غير موجود.');
    const nextSemesters = this.state.semesters.map(s => ({ ...s, status: s.id === semesterId ? 'active' : 'archived' }));
    const nextSettings = {
      ...this.state.portalSettings,
      activeSemesterId: target.id,
      academicYear: target.academicYear,
      semesterName: target.name
    };
    if (this.mode === 'firebase' && this.firebase) {
      const ops = [
        ...nextSemesters.map(s => ({ type: 'set', col: 'semesters', id: s.id, data: s, merge: true })),
        { type: 'set', col: 'settings', id: 'portal', data: nextSettings, merge: true }
      ];
      await this._commitBatchOpsWithRetry(ops);
    }
    this.state.semesters = nextSemesters;
    this.state.portalSettings = nextSettings;
    if (this.mode === 'firebase') this._adminCache.semesters = this.state.semesters;
    await this._logActivity(actor, 'activate_semester', 'semester', semesterId, `تفعيل الفصل: ${target.academicYear} — ${target.name}`);
    this._persistDevLocal();
    this._notify();
    return target;
  }

  exportBackup() {
    const actor = this._requirePermission('backupAndRestore');
    const snap = createBackupSnapshot(this.state, actor.displayName);
    this._logActivity(actor, 'export_backup', 'backup', snap.schemaVersion, `تصدير نسخة احتياطية (${snap.attachmentManifest.length} مرفق، ${Object.keys(snap.data.quizKeys || {}).length} مفتاح اختبار)`);
    this._persistDevLocal();
    this._notify();
    return snap;
  }

  previewRestore(rawBackupInput) {
    this._requirePermission('backupAndRestore');
    return previewBackupRestore(rawBackupInput, this.state);
  }

  /**
   * Real Owner-only chunked cloud backup restore:
   * - Validates payload & relational integrity first.
   * - Always prepares a pre-restore rollback snapshot (saved to `backups/` if <850 KB).
   * - Always splits `practiceQuizzes` into public quiz + private `quizKeys` (so legacy backups NEVER leak keys!).
   * - Commits in 400-op batches with retries; honestly reports partial failures if interrupted.
   */
  async loadLatestRollback() {
    this._requirePermission('backupAndRestore');
    if (this.mode !== 'firebase' || !this.firebase) return null;
    const { dbMod, db } = this.firebase;
    const snap = await dbMod.getDocs(dbMod.collection(db, 'backups'));
    const latest = snap.docs.map(d => d.data()).filter(d => d.type === 'pre_restore_rollback' && d.ready)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (!latest) return null;
    const parts = await Promise.all(Array.from({ length: latest.chunkCount }, async (_, i) => {
      const chunk = await dbMod.getDoc(dbMod.doc(db, 'backupChunks', latest.id + '-' + i));
      if (!chunk.exists()) throw new Error('نسخة التراجع غير مكتملة؛ لا تبدأ استعادة جديدة.');
      return chunk.data().text;
    }));
    return JSON.parse(parts.join(''));
  }

  async applyRestore(rawBackupInput, { onRollbackReady = null } = {}) {
    const actor = this._requirePermission('backupAndRestore');
    const check = previewBackupRestore(rawBackupInput, this.state);
    if (!check.ok) throw new Error(check.errors.join(' | '));

    const rollbackSnapshot = createBackupSnapshot(this.state, actor.displayName);
    if (onRollbackReady) await onRollbackReady(rollbackSnapshot);
    const d = check.backup.data;
    const incomingQuizKeys = d.quizKeys && typeof d.quizKeys === 'object' ? { ...d.quizKeys } : {};
    const sanitizedQuizzes = [];
    const normalizedQuizKeys = {};

    for (const q of (d.practiceQuizzes || [])) {
      const { publicQuiz, quizKeyDoc } = splitQuizPublicAndKeys({
        ...q,
        isDeleted: isSoftDeleted(q)
      });
      sanitizedQuizzes.push(publicQuiz);
      const savedKey = incomingQuizKeys[q.id];
      const hasIncomingKeyMap = savedKey && savedKey.answersByQuestionId && Object.keys(savedKey.answersByQuestionId).length > 0;
      normalizedQuizKeys[q.id] = hasIncomingKeyMap ? { ...savedKey, quizId: q.id } : quizKeyDoc;
    }

    const normalizeContentList = (list) => (list || []).map(it => ({ ...it, isDeleted: isSoftDeleted(it) }));
    const nextData = {
      portalSettings: { ...this.state.portalSettings, ...d.portalSettings },
      semesters: structuredClone(d.semesters),
      courses: structuredClone(d.courses),
      schedule: normalizeContentList(structuredClone(d.schedule)),
      materials: normalizeContentList(structuredClone(d.materials)),
      mathHomeworks: normalizeContentList(structuredClone(d.mathHomeworks)),
      announcements: normalizeContentList(structuredClone(d.announcements)),
      examAnnouncements: normalizeContentList(structuredClone(d.examAnnouncements)),
      practiceQuizzes: sanitizedQuizzes,
      quizKeys: normalizedQuizKeys,
      seminars: normalizeContentList(structuredClone(d.seminars)).map(pickSeminarFields),
      tasks: normalizeContentList(structuredClone(d.tasks)),
      trash: structuredClone(d.trash || [])
    };

    let batchesCommitted = 0;
    let totalOps = 0;
    if (this.mode === 'firebase' && this.firebase) {
      const { dbMod, db } = this.firebase;
      // UTF-8 bounded chunks survive refresh and failed writes, including backups >850KB.
      const rollbackId = 'pre-restore-' + quizRevision();
      const rollbackJson = JSON.stringify(rollbackSnapshot);
      const parts = [];
      let part = '', bytes = 0;
      for (const char of rollbackJson) {
        const size = new TextEncoder().encode(char).length;
        if (bytes + size > 250_000) { parts.push(part); part = ''; bytes = 0; }
        part += char; bytes += size;
      }
      if (part) parts.push(part);
      await this._commitBatchOpsWithRetry(parts.map((text, i) => ({ type: 'set', col: 'backupChunks', id: rollbackId + '-' + i, merge: false, data: { backupId: rollbackId, index: i, text } })));
      await dbMod.setDoc(dbMod.doc(db, 'backups', rollbackId), {
        id: rollbackId, type: 'pre_restore_rollback', createdAt: this._nowIso(),
        createdBy: actor.id, chunkCount: parts.length, ready: true,
        byteSize: estimateUtf8Bytes(rollbackSnapshot)
      });
      this.lastRollbackId = rollbackId;

      const ops = [{ type: 'set', col: 'settings', id: 'portal', data: nextData.portalSettings, merge: false }];
      const arrayCollections = [
        ['semesters', 'id'],
        ['courses', 'id'],
        ['schedule', 'id'],
        ['materials', 'id'],
        ['mathHomeworks', 'id'],
        ['announcements', 'id'],
        ['examAnnouncements', 'id'],
        ['practiceQuizzes', 'id'],
        ['seminars', 'id'],
        ['tasks', 'id'],
        ['trash', 'trashId']
      ];

      for (const [col, idKey] of arrayCollections) {
        const existingSnap = await dbMod.getDocs(dbMod.collection(db, col));
        const incomingIds = new Set(nextData[col].map(item => item[idKey]));
        for (const docSnap of existingSnap.docs) {
          if (!incomingIds.has(docSnap.id)) {
            ops.push({ type: 'delete', col, id: docSnap.id });
          }
        }
        for (const item of nextData[col]) {
          if (col === 'practiceQuizzes') ops.push(...quizWriteOps({ ...item, questionRevision: quizRevision() }));
          else ops.push({ type: 'set', col, id: item[idKey], data: item, merge: false });
        }
      }

      // Sync quizKeys & practiceQuizOpenKeys cleanly
      const existingKeysSnap = await dbMod.getDocs(dbMod.collection(db, 'quizKeys'));
      for (const docSnap of existingKeysSnap.docs) {
        if (!normalizedQuizKeys[docSnap.id]) ops.push({ type: 'delete', col: 'quizKeys', id: docSnap.id });
      }
      for (const [qid, kdoc] of Object.entries(normalizedQuizKeys)) {
        ops.push({ type: 'set', col: 'quizKeys', id: qid, data: kdoc, merge: false });
      }

      const existingOpenSnap = await dbMod.getDocs(dbMod.collection(db, 'practiceQuizOpenKeys'));
      const desiredOpenIds = new Set();
      if (nextData.portalSettings.allowOpenKeyClientQuizzes === true) {
        for (const pq of sanitizedQuizzes) {
          if (!isSoftDeleted(pq) && pq.status === 'published' && pq.gradingMode === 'client_open_key' && normalizedQuizKeys[pq.id]) {
            desiredOpenIds.add(pq.id);
            ops.push({ type: 'set', col: 'practiceQuizOpenKeys', id: pq.id, data: normalizedQuizKeys[pq.id], merge: false });
          }
        }
      }
      for (const docSnap of existingOpenSnap.docs) {
        if (!desiredOpenIds.has(docSnap.id)) ops.push({ type: 'delete', col: 'practiceQuizOpenKeys', id: docSnap.id });
      }

      totalOps = ops.length;
      let res;
      try { res = await this._commitBatchOpsWithRetry(ops); }
      catch (err) { err.rollbackId = rollbackId; err.rollbackSnapshot = rollbackSnapshot; throw err; }
      batchesCommitted = res.completedBatches;
    }

    this.state = {
      ...this.state,
      section: 'B',
      ...nextData
    };
    if (this.mode === 'firebase') {
      for (const key of Object.keys(nextData)) {
        if (key !== 'portalSettings') this._adminCache[key] = this.state[key];
      }
    }

    await this._logActivity(actor, 'apply_backup_restore', 'backup', check.backup.exportedAt, `استعادة من نسخة احتياطية (${totalOps} عملية / ${batchesCommitted || 1} دفعة)`);
    this._persistDevLocal();
    this._notify();
    return {
      ...check.summary,
      rollbackSnapshot,
      totalOps,
      batchesCommitted,
      isMultiBatch: batchesCommitted > 1
    };
  }
}
