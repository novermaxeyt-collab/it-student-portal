import {
  DAYS_AR,
  EXAM_STATUSES,
  EXAM_TYPES,
  MATERIAL_CATEGORIES,
  PORTAL_BUILD_META,
  PUBLISH_STATUSES,
  SEMINAR_STATUSES,
  TOPIC_SOURCES,
  TRASH_RETENTION_DAYS
} from '../core/constants.js';
import {
  hasPermission,
  isSoftDeleted,
  PERMISSION_KEYS,
  PERMISSION_LABELS_AR,
  permissionForCollection,
  ROLE_LABELS_AR,
  ROLES
} from '../core/rbac.js';
import { escapeHtml, sanitizeUrl } from '../core/sanitize.js';
import { PortalStore } from '../core/store.js';
import {
  baghdadLocalInputToISO,
  formatBaghdadDateTime,
  isoToBaghdadLocalInput
} from '../core/time.js';
import {
  validateQuizImport,
  validateSeminarImport
} from '../core/validators.js';
import { findAttachmentReferences } from '../features/backup-archive.js';
import {
  buildMathBookletHtml,
  openMathBookletPrintWindow,
  renderMathSafeHtml
} from '../features/math-pdf.js';
import { getAllAdminTasks } from '../features/tasks-engine.js';
import { icon } from './icons.js';
import { bindModalAccessibility, closeModal, openModal, showToast } from './modal.js';

const THEME_KEY = 'section_b_theme_v1';
const store = new PortalStore({ firebaseConfig: window.PORTAL_FIREBASE || null });

const ACTION_LABELS_AR = {
  migration_initialized: 'تهيئة بوابة شعبة B',
  update_course: 'تحديث مادة',
  create_material: 'إضافة ملف',
  update_material: 'تحديث ملف',
  create_math_homework: 'إضافة واجب رياضيات',
  update_math_homework: 'تحديث واجب رياضيات',
  create_announcement: 'نشر تبليغ',
  update_announcement: 'تحديث تبليغ',
  create_exam_announcement: 'إضافة موعد كوز/امتحان',
  update_exam_announcement: 'تحديث موعد كوز/امتحان',
  import_practice_quiz: 'استيراد اختبار تدريبي',
  update_practice_quiz: 'تحديث اختبار تدريبي',
  quiz_status_change: 'تغيير حالة اختبار',
  create_seminar_group: 'حفظ كروب سمنار',
  update_seminar_group: 'تحديث كروب سمنار',
  import_seminars: 'استيراد كروبات سمنار',
  copy_seminar_roster: 'نسخ كروبات ثابتة',
  update_schedule: 'تعديل الجدول',
  create_task: 'إضافة مهمة',
  update_task: 'تحديث مهمة',
  soft_delete: 'نقل لسلة المحذوفات',
  restore_from_trash: 'استعادة محذوف',
  permanent_delete: 'حذف نهائي',
  update_admin_account: 'تعديل صلاحيات حساب',
  update_settings: 'تحديث الإعدادات',
  start_new_semester: 'بدء فصل جديد',
  activate_semester: 'تفعيل فصل',
  export_backup: 'تصدير نسخة احتياطية',
  apply_backup_restore: 'استعادة نسخة احتياطية'
};

const adminUi = {
  tab: 'overview',
  mobileSidebarOpen: false,
  // Fixed Seminar Group Quick Picker state
  selectedSemCourse: 'PF101',
  selectedGroupNumber: 1,
  // Importers & PDF options
  quizImportPreview: null,
  quizImportRaw: null,
  seminarImportPreview: null,
  seminarImportRaw: null,
  seminarImportFormat: 'json',
  backupRestorePreview: null,
  backupRestoreRaw: null,
  lastRollbackSnapshot: null,
  mathModalAttachments: [],
  includeDraftsInPdf: false,
  includeArchivedInPdf: false
};
let wasLoggedIn = false;

const NAV_GROUPS = [
  {
    label: 'التشغيل اليومي',
    items: [
      { id: 'overview', label: 'نظرة عامة', ic: 'home' },
      { id: 'seminars', label: 'السمنرات والكروبات', ic: 'users', perm: 'manageSeminars' },
      { id: 'materials', label: 'المحاضرات والملفات', ic: 'file', perm: 'manageContent' },
      { id: 'math', label: 'واجبات الرياضيات', ic: 'sigma', perm: 'manageMath' },
      { id: 'exams', label: 'الكوزات والامتحانات', ic: 'calendar', perm: 'manageExams' },
      { id: 'quizzes', label: 'الاختبارات التدريبية', ic: 'clipboard', perm: 'manageQuizzes' },
      { id: 'announcements', label: 'التبليغات', ic: 'megaphone', perm: 'manageContent' },
      { id: 'courses', label: 'المواد والمدرسون', ic: 'book', perm: 'manageContent' }
    ]
  },
  {
    label: 'التنظيم والمتابعة',
    items: [
      { id: 'schedule', label: 'جدول شعبة B', ic: 'clock' },
      { id: 'tasks', label: 'مهام الإدارة', ic: 'list', perm: 'manageTasks' },
      { id: 'trash', label: 'سلة المحذوفات', ic: 'trash' },
      { id: 'activity', label: 'سجل النشاط', ic: 'eye' }
    ]
  },
  {
    label: 'صلاحيات المالك',
    items: [
      { id: 'accounts', label: 'الحسابات والصلاحيات', ic: 'key', ownerOnly: true },
      { id: 'archive', label: 'أرشيف الفصول', ic: 'archive', ownerOnly: true },
      { id: 'settings', label: 'الإعدادات', ic: 'settings', ownerOnly: true },
      { id: 'backup', label: 'النسخ الاحتياطي', ic: 'database', ownerOnly: true }
    ]
  }
];

function applyTheme(mode) {
  document.documentElement.classList.toggle('dark', mode === 'dark');
  try { localStorage.setItem(THEME_KEY, mode); } catch { /* ignore */ }
  const btn = document.getElementById('themeToggleBtn');
  if (btn) btn.innerHTML = icon(mode === 'dark' ? 'sun' : 'moon', 17);
}

function initChrome() {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.portalBuild = PORTAL_BUILD_META.version;
  }
  if (typeof window !== 'undefined') {
    window.__PORTAL_BUILD__ = { ...PORTAL_BUILD_META };
  }
  const footerMeta = document.querySelector('.site-footer .footer-meta');
  if (footerMeta) {
    footerMeta.innerHTML = `إدارة بوابة شعبة B · <span class="mono" dir="ltr">v${escapeHtml(PORTAL_BUILD_META.version)}</span>`;
  }
  const saved = (() => { try { return localStorage.getItem(THEME_KEY); } catch { return null; } })();
  applyTheme(saved || 'dark');
  document.getElementById('themeToggleBtn')?.addEventListener('click', () => {
    applyTheme(document.documentElement.classList.contains('dark') ? 'light' : 'dark');
  });
  const backBtn = document.getElementById('backToPortalBtn');
  if (backBtn) backBtn.innerHTML = `${icon('chevronRight', 15)}<span>البوابة</span>`;
  const logoutBtn = document.getElementById('adminLogoutBtn');
  if (logoutBtn) logoutBtn.innerHTML = `${icon('logout', 15)}<span>خروج</span>`;
  const menuBtn = document.getElementById('mobileSidebarToggle');
  if (menuBtn) menuBtn.innerHTML = icon('menu', 18);

  bindModalAccessibility();
}

function downloadJsonFile(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ============================================================================
// LOGIN SCREEN (Crisp High Contrast, Concise Copy)
// ============================================================================
function renderLoginScreen() {
  if (!store.authChecked) {
    return `<div class="container" style="max-width:460px; padding-block:48px;"><p role="status" class="empty-state">جارٍ التحقق من حالة الجلسة…</p></div>`;
  }

  const mode = store.mode;
  const authErrHtml = store.authError
    ? `<div class="callout callout-danger" role="alert">${icon('alert', 16)}<span>${escapeHtml(store.authError)}</span></div>`
    : '';

  if (mode === 'unconfigured') {
    return `
      <div class="container" style="max-width:500px; padding-block:32px;">
        <section class="card card-pad stack">
          <div class="row-between">
            <span class="badge badge-warn">${icon('alert', 14)} الإدارة غير مفعّلة بعد</span>
          </div>
          <h1 style="margin:0; font-size:1.2rem;">لم يتم ربط مشروع Firebase</h1>
          <p class="field-hint" style="margin:0;">لا يمكن تسجيل دخول الإدارة أو حفظ بيانات مشتركة قبل إضافة إعدادات تطبيق الويب (<code>firebaseConfig</code>) في ملف <code>config.js</code> وتفعيل Firebase Authentication.</p>
          <a href="index.html" class="btn btn-sm">العودة إلى بوابة الطلبة</a>
        </section>
      </div>
    `;
  }

  const isFirebase = mode === 'firebase';
  return `
    <div class="container" style="max-width:460px; padding-block:28px;">
      <section class="card card-pad stack">
        <div class="row-between">
          <span class="badge badge-accent">${icon('shield', 14)} دخول الإدارة</span>
          <span class="badge mono">${isFirebase ? escapeHtml(store.firebaseConfig?.projectId || 'Firebase') : 'معاينة تطوير محلية'} · v${escapeHtml(PORTAL_BUILD_META.version)}</span>
        </div>
        <div>
          <h1 style="margin:0; font-size:1.22rem;">تسجيل دخول إدارة شعبة B</h1>
          <p class="field-hint" style="margin:4px 0 0;">محصور بحسابات الإدارة الثلاثة فقط: محسن (المالك)، ممثل الشعبة، ومساعد الممثل.</p>
        </div>

        ${authErrHtml}

        ${isFirebase ? `
          <form id="firebaseLoginForm" class="stack-sm">
            <div class="field">
              <label for="loginEmail" class="field-label">البريد الإلكتروني</label>
              <input id="loginEmail" name="email" type="email" class="input" required autocomplete="username" dir="ltr" placeholder="name@example.com" />
            </div>
            <div class="field">
              <label for="loginPassword" class="field-label">كلمة المرور</label>
              <input id="loginPassword" name="password" type="password" class="input" required autocomplete="current-password" dir="ltr" />
            </div>
            <button type="submit" id="firebaseLoginSubmitBtn" class="btn btn-primary">تسجيل الدخول</button>
            <button type="button" id="resetPasswordBtn" class="btn btn-ghost btn-sm">نسيت كلمة المرور؟ إرسال رابط استعادة</button>
          </form>
        ` : `
          <div class="callout callout-warn">
            ${icon('alert', 16)}
            <span>وضع التطوير المحلي (<code>?devPreview=1</code>) — معزول تماماً عن الإنتاج ولا يظهر للزوار على GitHub Pages.</span>
          </div>
          <div class="stack-sm">
            ${store.state.admins.map(adm => `
              <button type="button" data-local-login="${escapeHtml(adm.id)}" class="account-login-card">
                <div style="min-width:0;">
                  <div class="row-wrap" style="gap:6px;">
                    <strong style="font-size:0.95rem; color:var(--ink);">${escapeHtml(adm.displayName)}</strong>
                    <span class="badge badge-accent">${escapeHtml(ROLE_LABELS_AR[adm.role] || adm.role)}</span>
                  </div>
                  <div class="field-hint mono ltr-inline" style="margin-top:3px;">${escapeHtml(adm.email)}</div>
                </div>
                <span class="badge ${adm.active ? 'badge-ok' : 'badge-danger'}">${adm.active ? 'دخول' : 'معطّل'}</span>
              </button>
            `).join('')}
          </div>
        `}
      </section>
    </div>
  `;
}

// ============================================================================
// FIXED SEMINAR GROUPS QUICK SCHEDULER & FULL OPTIONS PANEL
// ============================================================================
function renderSeminarsTab(st, admin) {
  const semId = st.portalSettings.activeSemesterId;
  const courseId = adminUi.selectedSemCourse;
  const courseGroups = st.seminars
    .filter(g => !g.deletedAt && g.semesterId === semId && g.subjectId === courseId)
    .sort((a, b) => (a.groupNumber || 0) - (b.groupNumber || 0));

  const maxExistingNum = courseGroups.reduce((m, g) => Math.max(m, Number(g.groupNumber) || 0), 0);
  const slotCount = Math.max(8, maxExistingNum + 1);
  const slotNumbers = Array.from({ length: slotCount }, (_, i) => i + 1);

  const selNum = adminUi.selectedGroupNumber;
  const activeGroup = courseGroups.find(g => Number(g.groupNumber) === selNum) || null;
  const otherCoursesWithGroups = st.courses.filter(c =>
    c.id !== courseId && st.seminars.some(g => !g.deletedAt && g.semesterId === semId && g.subjectId === c.id)
  );

  const prev = adminUi.seminarImportPreview;
  const canImport = hasPermission(admin, 'importAndPublish');

  return `
    <div class="stack-lg">
      <div class="row-between">
        <div>
          <h1 style="margin:0; font-size:1.25rem;">السمنرات والكروبات الثابتة</h1>
        <p class="field-hint">فحص تكرار الأسماء مبدئي؛ النشر والتعديلات المنشورة تحتاج اعتماد محسن بعد مراجعة كشف المادة والفصل. يحفظ الممثل والمساعد مسودات للمراجعة.</p>
          <div class="field-hint">اختر المادة ثم رقم الكروب لتحديد موعد التقديم أو تعديل الأعضاء والموضوع والحالة.</div>
        </div>
      </div>

      <!-- Step 1: Course Pills -->
      <div class="pill-scroll">
        ${st.courses.map(c => {
          const cnt = st.seminars.filter(g => !g.deletedAt && g.semesterId === semId && g.subjectId === c.id).length;
          return `<button type="button" class="pill-btn ${courseId === c.id ? 'active' : ''}" data-pick-sem-course="${escapeHtml(c.id)}">
            <span>${escapeHtml(c.nameAr)}</span>
            <span class="mono" style="opacity:0.75;">(${cnt})</span>
          </button>`;
        }).join('')}
      </div>

      <!-- Step 2: Fixed Group Number Picker Grid -->
      <section class="card card-pad stack-sm">
        <div class="row-between">
          <strong style="font-size:0.92rem;">اختر رقم الكروب (${escapeHtml(courseId)})</strong>
          ${otherCoursesWithGroups.length ? `
            <div class="row-wrap">
              <select id="copyRosterFromSelect" class="select" style="width:auto; min-height:36px; padding:4px 10px; font-size:0.8rem;" aria-label="نسخ الكروبات من مادة">
                ${otherCoursesWithGroups.map(c => `<option value="${escapeHtml(c.id)}">نسخ الكروبات الثابتة من ${escapeHtml(c.nameAr)}</option>`).join('')}
              </select>
              <button type="button" class="btn btn-sm" id="copyRosterBtn">نسخ</button>
            </div>
          ` : ''}
        </div>

        <div class="group-picker-grid">
          ${slotNumbers.map(num => {
            const grp = courseGroups.find(g => Number(g.groupNumber) === num);
            const isSel = num === selNum;
            const dotColor = !grp ? 'var(--ink-muted)' : (grp.status === 'presented' ? 'var(--ok)' : (grp.status === 'scheduled' ? 'var(--accent)' : (grp.status === 'postponed' ? 'var(--warn)' : 'var(--ink-muted)')));
            return `
              <button type="button" data-pick-group-num="${num}" class="group-slot-btn ${isSel ? 'active' : ''} ${!grp ? 'empty-slot' : ''}">
                <span class="mono" style="font-weight:600; font-size:0.92rem;">كروب ${num}</span>
                <span style="font-size:0.7rem; display:inline-flex; align-items:center; gap:4px;">
                  <span class="course-dot" style="width:6px; height:6px; background:${dotColor};"></span>
                  ${grp ? `${grp.members.length} طلاب` : 'فارغ'}
                </span>
              </button>
            `;
          }).join('')}
        </div>
      </section>

      <!-- Step 3: Full Inline Control Panel for Selected Group Number -->
      <section class="card card-pad stack">
        <div class="row-between">
          <div class="row-wrap">
            <span class="badge badge-accent mono">${escapeHtml(courseId)} · كروب #${selNum}</span>
            ${activeGroup
              ? `<span class="badge badge-ok">كروب محفوظ وثابت</span>`
              : `<span class="badge">كروب جديد — احفظ الأسماء مرة واحدة ليبقى ثابتاً</span>`}
          </div>
          ${activeGroup ? `
            <div class="row-wrap">
              <button type="button" class="btn btn-sm" data-postpone-sem="${escapeHtml(activeGroup.id)}">تأجيل الموعد</button>
              <button type="button" class="btn btn-sm btn-danger" data-del-sem="${escapeHtml(activeGroup.id)}">حذف الكروب</button>
            </div>
          ` : ''}
        </div>

        <form id="inlineSeminarForm" class="stack-sm" novalidate>
          <input type="hidden" name="id" value="${escapeHtml(activeGroup?.id || '')}" />
          <input type="hidden" name="subjectId" value="${escapeHtml(courseId)}" />
          <input type="hidden" name="groupNumber" value="${selNum}" />

          <!-- Presentation Schedule & Status (Primary Action!) -->
          <div class="grid grid-3">
            <div class="field">
              <label class="field-label">موعد التقديم (توقيت بغداد)</label>
              <input name="datetime" type="datetime-local" class="input" dir="ltr" value="${escapeHtml(isoToBaghdadLocalInput(activeGroup?.scheduledDateISO))}" />
            </div>
            <div class="field">
              <label class="field-label">حالة الإلقاء</label>
              <select name="status" class="select">
                ${Object.entries(SEMINAR_STATUSES).map(([k, v]) => `<option value="${k}" ${(activeGroup?.status || 'unscheduled') === k ? 'selected' : ''}>${escapeHtml(v)}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label class="field-label">ترتيب الدور</label>
              <input name="turnOrder" type="number" min="1" class="input" required value="${escapeHtml(activeGroup?.turnOrder || selNum)}" />
            </div>
          </div>

          <!-- Topic & Source -->
          <div class="grid grid-2">
            <div class="field">
              <label class="field-label">موضوع السمنار</label>
              <input name="topic" class="input" value="${escapeHtml(activeGroup?.topic || '')}" placeholder="موضوع الكروب…" />
            </div>
            <div class="field">
              <label class="field-label">اختيار الموضوع</label>
              <select name="topicSource" class="select">
                <option value="instructor_assigned" ${activeGroup?.topicSource !== 'group_reserved' ? 'selected' : ''}>محدد من المدرس</option>
                <option value="group_reserved" ${activeGroup?.topicSource === 'group_reserved' ? 'selected' : ''}>محجوز باختيار المجموعة</option>
              </select>
            </div>
          </div>

          <!-- Fixed Members (1 to 4 strictly) -->
          <div class="grid grid-2">
            ${[0, 1, 2, 3].map(i => `
              <div class="field">
                <label class="field-label">الطالب ${i + 1} ${i === 0 ? '(مطلوب)' : '(اختياري — الحد 4)'}</label>
                <input name="member${i + 1}" class="input" ${i === 0 ? 'required' : ''} value="${escapeHtml(activeGroup?.members?.[i] || '')}" placeholder="اسم الطالب للعرض فقط" />
              </div>
            `).join('')}
          </div>

          <!-- Attachment & Notes -->
          <div class="grid grid-2">
            <div class="field">
              <label class="field-label">رابط ملف العرض أو التقرير (Drive)</label>
              <input name="attUrl" type="url" dir="ltr" class="input" value="${escapeHtml(activeGroup?.attachments?.[0]?.url || '')}" placeholder="https://drive.google.com/..." />
            </div>
            <div class="field">
              <label class="field-label">عنوان المرفق / ملاحظات</label>
              <input name="notes" class="input" value="${escapeHtml(activeGroup?.notes || '')}" placeholder="ملاحظة اختيارية…" />
            </div>
          </div>

          ${activeGroup?.previousDateISO ? `<div class="field-hint">الموعد السابق قبل التأجيل: ${escapeHtml(formatBaghdadDateTime(activeGroup.previousDateISO))} ${activeGroup.postponementReason ? `(${escapeHtml(activeGroup.postponementReason)})` : ''}</div>` : ''}

          <div class="row-wrap" style="padding-top:6px;">
            ${admin.role === ROLES.OWNER ? `<label class="field-label">اعتماد النشر بعد مراجعة كشف المادة والفصل
              <select name="publishStatus" class="select"><option value="draft" ${activeGroup?.publishStatus !== 'published' ? 'selected' : ''}>مسودة للمراجعة</option><option value="published" ${activeGroup?.publishStatus === 'published' ? 'selected' : ''}>اعتمدت الأسماء والنشر</option></select>
            </label>` : '<span class="field-hint">يحفظ التعديل كمسودة بانتظار اعتماد محسن.</span>'}
            <button type="button" id="saveInlineSeminarBtn" class="btn btn-primary">${icon('check', 16)}<span>حفظ بيانات وموعد كروب #${selNum}</span></button>
          </div>
        </form>
      </section>

      <!-- Saved Groups Table for Quick Overview -->
      ${courseGroups.length ? `
        <section class="stack-sm">
          <strong style="font-size:0.92rem;">ملخص كروبات ${escapeHtml(courseId)} (${courseGroups.length})</strong>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>الكروب</th><th>الأعضاء</th><th>الموضوع</th><th>الموعد</th><th>الحالة</th></tr></thead>
              <tbody>
                ${courseGroups.map(g => `
                  <tr style="cursor:pointer;" data-pick-group-num="${g.groupNumber}">
                    <td class="mono"><strong>#${g.groupNumber}</strong> (دور ${g.turnOrder})</td>
                    <td>${escapeHtml(g.members.join('، '))}</td>
                    <td>${escapeHtml(g.topic || '—')}</td>
                    <td class="mono">${escapeHtml(g.scheduledDateISO ? formatBaghdadDateTime(g.scheduledDateISO, { includeWeekday: false }) : 'غير محدد')}</td>
                    <td><span class="badge">${escapeHtml(SEMINAR_STATUSES[g.status] || g.status)}</span></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </section>
      ` : ''}

      <!-- Bulk Import (Collapsible to Keep Screen Clean) -->
      <details class="card card-pad" ${prev ? 'open' : ''}>
        <summary style="cursor:pointer; font-weight:600; font-size:0.92rem;">استيراد الكروبات دفعة واحدة (JSON / CSV)</summary>
        <div class="stack-sm" style="margin-top:12px;">
          <div class="row-wrap">
            <a href="templates/seminars-template.v1.json" download class="btn btn-sm">${icon('download', 14)}<span>قالب JSON</span></a>
            <a href="templates/seminars-example.v1.json" download class="btn btn-sm">${icon('download', 14)}<span>مثال JSON</span></a>
            <a href="templates/seminars-template.v1.csv" download class="btn btn-sm">${icon('download', 14)}<span>قالب CSV</span></a>
          </div>
          <div class="field">
            <label for="semImportFileInput" class="field-label">ملف الاستيراد لمادة ${escapeHtml(courseId)}</label>
            <input id="semImportFileInput" type="file" accept=".json,.csv,application/json,text/csv" class="input" />
          </div>
          ${prev ? `
            <div class="stack-sm" style="padding:12px; border-radius:var(--radius-sm); background:var(--surface-2);">
              ${prev.ok ? `
                <div class="callout callout-ok"><span>جاهز لمادة <strong>${escapeHtml(prev.subjectId)}</strong>: إضافة ${prev.summary.additionsCount} · تحديث ${prev.summary.updatesCount}</span></div>
                ${prev.warnings.map(w => `<div class="callout callout-warn"><span>${escapeHtml(w.message)}</span></div>`).join('')}
                <div class="row-wrap">
                  ${canImport ? `<button type="button" class="btn btn-primary btn-sm" id="commitSeminarImportBtn">اعتماد الاستيراد (${prev.summary.total})</button>` : '<span class="badge">لا تملك صلاحية الاستيراد</span>'}
                  <button type="button" class="btn btn-ghost btn-sm" id="cancelSeminarImportBtn">إلغاء</button>
                </div>
              ` : `
                <div class="callout callout-danger"><div><strong>أخطاء في الملف:</strong><ul style="margin:4px 0 0; padding-right:16px;">${prev.errors.map(e => `<li>${escapeHtml(e.message)}</li>`).join('')}</ul></div></div>
              `}
            </div>
          ` : ''}
        </div>
      </details>
    </div>
  `;
}

// ============================================================================
// OVERVIEW & OTHER ADMIN TABS (Clean, Concise Arabic Copy)
// ============================================================================
function renderOverviewTab(st, admin) {
  const semId = st.portalSettings.activeSemesterId;
  const tasks = getAllAdminTasks(st);
  const drafts = st.materials.filter(m => !m.deletedAt && m.semesterId === semId && m.status === 'draft').length
    + st.mathHomeworks.filter(h => !h.deletedAt && h.semesterId === semId && h.status === 'draft').length
    + st.practiceQuizzes.filter(q => !q.deletedAt && q.semesterId === semId && q.status === 'draft').length;

  return `
    <div class="stack">
      <div class="row-between">
        <div>
          <h1 style="margin:0; font-size:1.25rem;">نظرة عامة</h1>
          <div class="field-hint">${escapeHtml(st.portalSettings.academicYear)} · ${escapeHtml(st.portalSettings.semesterName)}</div>
        </div>
        <span class="badge badge-accent">${escapeHtml(admin.displayName)}</span>
      </div>

      <div class="grid grid-3">
        <div class="card card-pad">
          <div class="field-hint">نواقص مفتوحة</div>
          <div class="mono" style="font-size:1.5rem; font-weight:600; color:var(--warn); margin-top:2px;">${tasks.auto.length}</div>
        </div>
        <div class="card card-pad">
          <div class="field-hint">مسودات للنشر</div>
          <div class="mono" style="font-size:1.5rem; font-weight:600; margin-top:2px;">${drafts}</div>
        </div>
        <div class="card card-pad">
          <div class="field-hint">كروبات السمنرات</div>
          <div class="mono" style="font-size:1.5rem; font-weight:600; color:var(--accent); margin-top:2px;">${st.seminars.filter(s => !s.deletedAt && s.semesterId === semId).length}</div>
        </div>
      </div>

      <div class="grid grid-2">
        <section class="card card-pad stack-sm">
          <div class="panel-head">
            <h2 class="panel-title">${icon('alert', 16)} نواقص تحتاج متابعة</h2>
            <button type="button" class="btn btn-sm btn-ghost" data-admin-tab="tasks">الكل</button>
          </div>
          ${tasks.auto.length ? tasks.auto.slice(0, 5).map(t => `
            <div class="list-row" style="background:var(--surface-2);">
              <span style="font-size:0.86rem;" class="wrap-anywhere">${escapeHtml(t.title)}</span>
              <button type="button" class="btn btn-sm" data-admin-tab="${escapeHtml(t.targetTab)}">معالجة</button>
            </div>
          `).join('') : '<div class="callout callout-ok">لا توجد نواقص حالياً.</div>'}
        </section>

        <section class="card card-pad stack-sm">
          <div class="panel-head">
            <h2 class="panel-title">${icon('eye', 16)} آخر التحديثات</h2>
            <button type="button" class="btn btn-sm btn-ghost" data-admin-tab="activity">السجل</button>
          </div>
          ${st.activityLog.slice(0, 5).map(l => `
            <div style="padding:10px 12px; border-radius:var(--radius-sm); background:var(--surface-2); border:1px solid var(--border);">
              <div class="row-between">
                <strong style="font-size:0.85rem;">${escapeHtml(l.actorName)} · <span style="color:var(--accent);">${escapeHtml(ACTION_LABELS_AR[l.action] || l.action)}</span></strong>
                <span class="mono field-hint" style="font-size:0.72rem;">${escapeHtml(formatBaghdadDateTime(l.timestampISO, { includeWeekday: false }))}</span>
              </div>
              <div class="field-hint wrap-anywhere" style="margin-top:2px;">${escapeHtml(l.details)}</div>
            </div>
          `).join('')}
        </section>
      </div>
    </div>
  `;
}

function renderCoursesTab(st) {
  return `
    <div class="stack">
      <h1 style="margin:0; font-size:1.25rem;">المواد والمدرسون</h1>
      <div class="grid grid-2">
        ${st.courses.slice().sort((a, b) => (a.order || 0) - (b.order || 0)).map(c => `
          <article class="card card-pad stack-sm">
            <div class="row-between">
              <span class="badge mono">${escapeHtml(c.code)}</span>
              <button type="button" class="btn btn-sm" data-edit-course="${escapeHtml(c.id)}">تعديل</button>
            </div>
            <div>
              <strong>${escapeHtml(c.nameAr)}</strong>
              <div class="field-hint">${escapeHtml(c.instructor)}</div>
            </div>
            ${c.sourceNotes ? `<div class="field-hint">${escapeHtml(c.sourceNotes)}</div>` : ''}
          </article>
        `).join('')}
      </div>
    </div>
  `;
}

function renderMaterialsTab(st) {
  const semId = st.portalSettings.activeSemesterId;
  const rows = st.materials.filter(m => !m.deletedAt && m.semesterId === semId).sort((a, b) => a.subjectId.localeCompare(b.subjectId) || (a.orderIndex || 0) - (b.orderIndex || 0));
  return `
    <div class="stack">
      <div class="row-between">
        <h1 style="margin:0; font-size:1.25rem;">المحاضرات والملفات (${rows.length})</h1>
        <button type="button" class="btn btn-primary btn-sm" id="addMaterialBtn">${icon('plus', 15)}<span>إضافة ملف</span></button>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>المادة</th><th>العنوان</th><th>التصنيف</th><th>الحالة</th><th>إجراء</th></tr></thead>
          <tbody>
            ${rows.map(m => `
              <tr>
                <td class="mono">${escapeHtml(m.subjectId)}</td>
                <td><strong>${escapeHtml(m.title)}</strong></td>
                <td><span class="badge">${escapeHtml(MATERIAL_CATEGORIES[m.category] || m.category)}</span></td>
                <td><span class="badge ${m.status === 'published' ? 'badge-ok' : 'badge-warn'}">${escapeHtml(PUBLISH_STATUSES[m.status] || m.status)}</span></td>
                <td><div class="row-wrap"><button type="button" class="btn btn-sm" data-edit-mat="${escapeHtml(m.id)}">تعديل</button><button type="button" class="btn btn-sm btn-danger" data-del-mat="${escapeHtml(m.id)}">حذف</button></div></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderMathTab(st) {
  const semId = st.portalSettings.activeSemesterId;
  const hws = st.mathHomeworks.filter(h => !isSoftDeleted(h) && h.semesterId === semId).sort((a, b) => (a.orderIndex || a.number) - (b.orderIndex || b.number));
  return `
    <div class="stack">
      <div class="row-between">
        <h1 style="margin:0; font-size:1.25rem;">واجبات الرياضيات (${hws.length})</h1>
        <div class="row-wrap">
          <button type="button" class="btn btn-sm" id="adminExportMathPdfBtn">${icon('printer', 15)}<span>معاينة للطباعة / PDF</span></button>
          <button type="button" class="btn btn-primary btn-sm" id="addMathHwBtn">${icon('plus', 15)}<span>واجب جديد</span></button>
        </div>
      </div>
      <div class="field-hint">التصدير يفتح نسخة HTML جاهزة للطباعة عبر حوار المتصفح («حفظ بتنسيق PDF»). المرفقات تعتمد روابط Google Drive / HTTPS فقط (لا صور Base64 داخل Firestore).</div>
      <div class="row-wrap field-hint">
        <label class="row-wrap" style="cursor:pointer;"><input type="checkbox" id="pdfIncludeDraftsChk" ${adminUi.includeDraftsInPdf ? 'checked' : ''} /><span>تضمين المسودات في الطباعة</span></label>
        <label class="row-wrap" style="cursor:pointer;"><input type="checkbox" id="pdfIncludeArchivedChk" ${adminUi.includeArchivedInPdf ? 'checked' : ''} /><span>تضمين المؤرشف</span></label>
      </div>
      <div class="stack-sm">
        ${hws.map(hw => `
          <article class="card card-pad stack-sm">
            <div class="row-between">
              <div class="row-wrap">
                <span class="badge badge-accent mono">واجب #${escapeHtml(hw.number)}</span>
                <span class="badge ${hw.solutionStatus === 'complete' ? 'badge-ok' : 'badge-warn'}">${hw.solutionStatus === 'complete' ? 'محلول' : 'الحل ناقص'}</span>
                <span class="badge">${escapeHtml(PUBLISH_STATUSES[hw.status] || hw.status)}</span>
                ${(hw.attachments || []).length ? `<span class="badge mono">${hw.attachments.length} مرفق</span>` : ''}
              </div>
              <div class="row-wrap">
                <button type="button" class="btn btn-sm" data-export-one-hw="${escapeHtml(hw.id)}">طباعة / PDF</button>
                <button type="button" class="btn btn-sm" data-edit-hw="${escapeHtml(hw.id)}">تعديل</button>
                <button type="button" class="btn btn-sm btn-danger" data-del-hw="${escapeHtml(hw.id)}">حذف</button>
              </div>
            </div>
            <strong>${escapeHtml(hw.title)}</strong>
            <div class="math-q-box">${renderMathSafeHtml(hw.questionsText)}</div>
          </article>
        `).join('')}
      </div>
    </div>
  `;
}

function renderAnnouncementsTab(st) {
  const semId = st.portalSettings.activeSemesterId;
  const rows = st.announcements.filter(a => !a.deletedAt && a.semesterId === semId);
  return `
    <div class="stack">
      <div class="row-between">
        <h1 style="margin:0; font-size:1.25rem;">التبليغات (${rows.length})</h1>
        <button type="button" class="btn btn-primary btn-sm" id="addAnnouncementBtn">${icon('plus', 15)}<span>تبليغ جديد</span></button>
      </div>
      ${rows.map(a => `
        <article class="card card-pad row-between">
          <div>
            <div class="row-wrap">${a.pinned ? '<span class="badge badge-accent">مثبت</span>' : ''}<span class="badge">${escapeHtml(a.subjectId || 'عام')}</span></div>
            <strong style="display:block; margin-top:4px;">${escapeHtml(a.title)}</strong>
          </div>
          <div class="row-wrap">
            <button type="button" class="btn btn-sm" data-edit-ann="${escapeHtml(a.id)}">تعديل</button>
            <button type="button" class="btn btn-sm btn-danger" data-del-ann="${escapeHtml(a.id)}">حذف</button>
          </div>
        </article>
      `).join('')}
    </div>
  `;
}

function renderExamsTab(st) {
  const semId = st.portalSettings.activeSemesterId;
  const rows = st.examAnnouncements.filter(e => !e.deletedAt && e.semesterId === semId);
  return `
    <div class="stack">
      <div class="row-between">
        <h1 style="margin:0; font-size:1.25rem;">الكوزات والامتحانات (${rows.length})</h1>
        <button type="button" class="btn btn-primary btn-sm" id="addExamBtn">${icon('plus', 15)}<span>موعد جديد</span></button>
      </div>
      ${rows.length ? rows.map(ex => `
        <article class="card card-pad row-between">
          <div>
            <div class="row-wrap"><span class="badge mono">${escapeHtml(ex.subjectId)}</span><span class="badge">${escapeHtml(EXAM_TYPES[ex.type] || ex.type)}</span><span class="badge">${escapeHtml(EXAM_STATUSES[ex.status] || ex.status)}</span></div>
            <strong style="display:block; margin-top:4px;">${escapeHtml(ex.title)}</strong>
            <div class="field-hint">${escapeHtml(ex.dateISO ? formatBaghdadDateTime(ex.dateISO) : 'الموعد الجديد لم يُحدد بعد')}</div>
          </div>
          <div class="row-wrap">
            <button type="button" class="btn btn-sm" data-postpone-exam="${escapeHtml(ex.id)}">تأجيل</button>
            <button type="button" class="btn btn-sm" data-edit-exam="${escapeHtml(ex.id)}">تعديل</button>
            <button type="button" class="btn btn-sm btn-danger" data-del-exam="${escapeHtml(ex.id)}">حذف</button>
          </div>
        </article>
      `).join('') : '<div class="empty-state"><h3>لا توجد مواعيد مسجلة بعد</h3></div>'}
    </div>
  `;
}

function renderQuizzesTab(st, admin) {
  const semId = st.portalSettings.activeSemesterId;
  const rows = st.practiceQuizzes.filter(q => !isSoftDeleted(q) && q.semesterId === semId);
  const canPublish = hasPermission(admin, 'importAndPublish');
  const prev = adminUi.quizImportPreview;
  const allowOpenKey = st.portalSettings.allowOpenKeyClientQuizzes === true;
  return `
    <div class="stack">
      <div class="row-between">
        <h1 style="margin:0; font-size:1.25rem;">الاختبارات التدريبية (${rows.length})</h1>
        <button type="button" class="btn btn-primary btn-sm" id="addManualQuizBtn">${icon('plus', 15)}<span>اختبار يدوي</span></button>
      </div>

      <div class="callout callout-warn">
        ${icon('alert', 16)}
        <div>
          <strong>ملاحظة الأمان في المرحلة الحالية (Spark):</strong>
          مفاتيح الإجابات مفصولة دائماً عن <code>practiceQuizzes</code> وتُحفظ في <code>quizKeys</code>.
          نمط إخفاء الإجابات قبل التسليم (<code>score_only</code>) <strong>معطّل حالياً</strong> لأنه يتطلب دالة خلفية (<code>gradePracticeQuiz</code>) على خطة Blaze.
          نمط التدريب مفتوح الإجابات (<code>after_submit / immediate</code>): <strong>${allowOpenKey ? 'مفعّل حالياً بموافقة المالك' : 'غير مفعّل بعد — يمكن للمالك تفعيله من الإعدادات'}</strong> (للتدريب الشخصي فقط وليس امتحاناً رسمياً محمياً).
        </div>
      </div>

      <section class="card card-pad stack-sm">
        <div class="row-between">
          <strong style="font-size:0.92rem;">استيراد اختبار من JSON (<code>quiz.v1</code>)</strong>
          <div class="row-wrap">
            <a href="templates/quiz-template.v1.json" download class="btn btn-sm">قالب</a>
            <a href="templates/quiz-example.v1.json" download class="btn btn-sm">مثال</a>
            <a href="templates/quiz-authoring-guide.md" target="_blank" class="btn btn-sm">الدليل</a>
          </div>
        </div>
        <input id="quizImportFileInput" type="file" accept=".json,application/json" class="input" />
        ${prev ? `
          <div class="stack-sm" style="padding:12px; border-radius:var(--radius-sm); background:var(--surface-2);">
            ${prev.ok ? `
              <div class="callout callout-ok"><span>صالح: <strong>${escapeHtml(prev.summary.subjectId)}</strong> · ${prev.summary.questionCount} سؤال · ${prev.summary.totalPoints} درجة</span></div>
              ${prev.normalizedQuiz.gradingMode === 'server_hidden_keys' ? '<div class="callout callout-danger"><span>تنبيه: هذا الملف يعتمد نمط score_only المعطّل حالياً في وضع Firebase على خطة Spark.</span></div>' : ''}
              <div class="row-wrap">
                <button type="button" class="btn btn-primary btn-sm" data-commit-quiz-import="upsert">${prev.existingMatch ? 'تحديث الموجود كمسودة' : 'حفظ كمسودة'}</button>
                ${prev.existingMatch ? '<button type="button" class="btn btn-sm" data-commit-quiz-import="create_new">إنشاء جديد</button>' : ''}
                <button type="button" class="btn btn-ghost btn-sm" id="cancelQuizImportBtn">إلغاء</button>
              </div>
            ` : `<div class="callout callout-danger"><div>${prev.errors.map(e => `<div><code>${escapeHtml(e.path)}</code>: ${escapeHtml(e.message)}</div>`).join('')}</div></div>`}
          </div>
        ` : ''}
      </section>

      ${rows.length ? rows.map(q => `
        <article class="card card-pad row-between">
          <div>
            <div class="row-wrap">
              <span class="badge mono">${escapeHtml(q.subjectId)}</span>
              <span class="badge ${q.status === 'published' ? 'badge-ok' : 'badge-warn'}">${escapeHtml(PUBLISH_STATUSES[q.status] || q.status)}</span>
              <span class="badge mono">${(q.questions || []).length} سؤال</span>
              <span class="badge">${q.gradingMode === 'server_hidden_keys' ? 'يتطلب دالة خلفية (Blaze)' : 'تدريب مفتوح الإجابات'}</span>
            </div>
            <strong style="display:block; margin-top:4px;">${escapeHtml(q.title)}</strong>
          </div>
          <div class="row-wrap">
            ${q.status === 'published'
              ? `<a href="index.html#quiz/${escapeHtml(q.id)}" target="_blank" class="btn btn-sm">معاينة</a><button type="button" class="btn btn-sm" data-quiz-status="${escapeHtml(q.id)}" data-next-status="draft">إخفاء</button>`
              : (canPublish ? `<button type="button" class="btn btn-primary btn-sm" data-quiz-status="${escapeHtml(q.id)}" data-next-status="published">نشر</button>` : '')}
            <button type="button" class="btn btn-sm btn-danger" data-del-quiz="${escapeHtml(q.id)}">حذف</button>
          </div>
        </article>
      `).join('') : '<div class="empty-state"><h3>لا توجد اختبارات بعد</h3></div>'}
    </div>
  `;
}

function renderScheduleTab(st, admin) {
  const semId = st.portalSettings.activeSemesterId;
  const slots = st.schedule.filter(s => s.semesterId === semId).sort((a, b) => a.day - b.day || a.start.localeCompare(b.start));
  const canEdit = hasPermission(admin, 'editSchedule');
  return `
    <div class="stack">
      <h1 style="margin:0; font-size:1.25rem;">جدول شعبة B</h1>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>اليوم</th><th>الوقت</th><th>المادة</th><th>القاعة</th><th>إجراء</th></tr></thead>
          <tbody>
            ${slots.map(s => {
              const c = st.courses.find(x => x.id === s.subjectId);
              return `<tr><td><strong>${DAYS_AR[s.day]}</strong></td><td class="mono">${escapeHtml(s.timeLabel)}</td><td>${escapeHtml(c?.nameAr || s.subjectId)}</td><td class="mono">${escapeHtml(s.room)}</td><td>${canEdit ? `<button type="button" class="btn btn-sm" data-edit-slot="${escapeHtml(s.id)}">تعديل</button>` : '<span class="badge">ثابت</span>'}</td></tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderTasksTab(st) {
  const { auto, manual } = getAllAdminTasks(st);
  return `
    <div class="stack">
      <div class="row-between">
        <h1 style="margin:0; font-size:1.25rem;">مهام الإدارة</h1>
        <button type="button" class="btn btn-primary btn-sm" id="addManualTaskBtn">${icon('plus', 15)}<span>مهمة جديدة</span></button>
      </div>
      ${auto.map(t => `<div class="list-row"><div><span class="badge badge-warn">تلقائي</span> <strong>${escapeHtml(t.title)}</strong></div><button type="button" class="btn btn-sm" data-admin-tab="${escapeHtml(t.targetTab)}">إصلاح</button></div>`).join('')}
      ${manual.map(t => `<div class="list-row"><div><span class="badge ${t.status === 'done' ? 'badge-ok' : 'badge-accent'}">${t.status === 'done' ? 'مكتملة' : 'مفتوحة'}</span> <strong>${escapeHtml(t.title)}</strong></div><div class="row-wrap"><button type="button" class="btn btn-sm" data-toggle-task-done="${escapeHtml(t.id)}">${t.status === 'done' ? 'فتح' : 'إغلاق'}</button><button type="button" class="btn btn-sm btn-danger" data-del-task="${escapeHtml(t.id)}">حذف</button></div></div>`).join('')}
    </div>
  `;
}

function renderTrashTab(st, admin) {
  const isOwner = admin.role === ROLES.OWNER;
  return `
    <div class="stack">
      <h1 style="margin:0; font-size:1.25rem;">سلة المحذوفات (${st.trash.length})</h1>
      <div class="field-hint">تُحفظ المحذوفات لمدة ${TRASH_RETENTION_DAYS} يوماً. الاستعادة تتطلب نفس صلاحية القسم، والحذف النهائي حصري للمالك (محسن).</div>
      ${st.trash.length ? st.trash.map(item => {
        const canRestore = hasPermission(admin, permissionForCollection(item.collectionKey));
        return `
          <div class="list-row">
            <div><strong>${escapeHtml(item.title)}</strong><div class="field-hint">${escapeHtml(item.collectionKey)} · ${escapeHtml(item.deletedBy)}</div></div>
            <div class="row-wrap">
              ${canRestore ? `<button type="button" class="btn btn-sm btn-primary" data-restore-trash="${escapeHtml(item.trashId)}">استعادة</button>` : '<span class="badge">بلا صلاحية استعادة</span>'}
              ${isOwner ? `<button type="button" class="btn btn-sm btn-danger" data-purge-trash="${escapeHtml(item.trashId)}">حذف نهائي</button>` : ''}
            </div>
          </div>
        `;
      }).join('') : '<div class="empty-state"><h3>السلة فارغة</h3></div>'}
    </div>
  `;
}

function renderActivityTab(st) {
  const auditErr = store.cloudStatus?.lastAuditError;
  return `
    <div class="stack">
      <h1 style="margin:0; font-size:1.25rem;">سجل النشاط</h1>
      ${auditErr ? `<div class="callout callout-danger" role="alert">${icon('alert', 16)}<span>آخر خطأ في حفظ سجل النشاط السحابي: ${escapeHtml(auditErr)}</span></div>` : ''}
      <div class="field-hint">تُثبّت هوية المنفذ (<code>actorId</code>) والدور وتوقيت الخادم (<code>serverCreatedAt</code>) عبر قواعد Firestore. هذا السجل مخصص للعمليات الصادرة عن البوابة ولا يعادل تدقيقاً خارجياً شاملاً.</div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>الوقت</th><th>المنفذ</th><th>العملية</th><th>التفاصيل</th></tr></thead>
          <tbody>
            ${st.activityLog.slice(0, 100).map(l => `
              <tr>
                <td class="mono" style="white-space:nowrap;">${escapeHtml(formatBaghdadDateTime(l.timestampISO, { includeWeekday: false }))}</td>
                <td><strong>${escapeHtml(l.actorName)}</strong></td>
                <td><span class="badge">${escapeHtml(ACTION_LABELS_AR[l.action] || l.action)}</span></td>
                <td class="wrap-anywhere">${escapeHtml(l.details)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderArchiveTab(st) {
  return `
    <div class="stack">
      <div class="row-between">
        <h1 style="margin:0; font-size:1.25rem;">أرشيف الفصول</h1>
        <button type="button" class="btn btn-primary btn-sm" id="startNewSemesterBtn">${icon('plus', 15)}<span>فصل جديد</span></button>
      </div>
      ${st.semesters.map(sem => `
        <div class="list-row">
          <div><strong>${escapeHtml(sem.academicYear)} — ${escapeHtml(sem.name)}</strong> <span class="badge ${sem.status === 'active' ? 'badge-ok' : ''}">${sem.status === 'active' ? 'نشط' : 'مؤرشف'}</span></div>
          ${sem.status !== 'active' ? `<button type="button" class="btn btn-sm" data-activate-semester="${escapeHtml(sem.id)}">تفعيل</button>` : ''}
        </div>
      `).join('')}
    </div>
  `;
}

function renderAccountsTab(st) {
  return `
    <div class="stack">
      <h1 style="margin:0; font-size:1.25rem;">الحسابات والصلاحيات</h1>
      <div class="callout callout-warn">
        ${icon('alert', 16)}
        <span>تبديل «تعطيل/تفعيل» هنا يسحب أو يمنح صلاحية الإدارة داخل Firestore (<code>admins/{uid}.active</code>) فوراً ويمنع الكتابة بالقواعد، لكنه <strong>لا يعطّل حساب Firebase Authentication نفسه</strong>. لتعطيل حساب الدخول نفسه يلزم استخدام Firebase Console ← Authentication أو نشر دالة <code>manageAdminRole</code> (خطة Blaze).</span>
      </div>
      ${st.admins.map(adm => {
        const isOwnerRow = adm.role === ROLES.OWNER;
        return `
          <article class="card card-pad stack-sm">
            <div class="row-between">
              <div>
                <div class="row-wrap"><strong>${escapeHtml(adm.displayName)}</strong><span class="badge badge-accent">${escapeHtml(ROLE_LABELS_AR[adm.role])}</span><span class="badge ${adm.active ? 'badge-ok' : 'badge-danger'}">${adm.active ? 'صلاحية مفعّلة' : 'صلاحية مسحوبة'}</span></div>
                <div class="field-hint mono ltr-inline">${escapeHtml(adm.email)}</div>
              </div>
              ${isOwnerRow ? '<span class="badge badge-ok">المالك</span>' : `<button type="button" class="btn btn-sm ${adm.active ? 'btn-danger' : 'btn-primary'}" data-toggle-admin-active="${escapeHtml(adm.id)}">${adm.active ? 'سحب الصلاحية' : 'إعادة الصلاحية'}</button>`}
            </div>
            ${!isOwnerRow ? `<div class="grid grid-2" style="padding-top:8px; border-top:1px solid var(--border);">${PERMISSION_KEYS.map(pk => `<label class="row-wrap" style="font-size:0.84rem; cursor:pointer;"><input type="checkbox" data-perm-admin="${escapeHtml(adm.id)}" data-perm-key="${escapeHtml(pk)}" ${adm.permissions?.[pk] ? 'checked' : ''} /><span>${escapeHtml(PERMISSION_LABELS_AR[pk])}</span></label>`).join('')}</div>` : ''}
          </article>
        `;
      }).join('')}
    </div>
  `;
}

function renderSettingsTab(st) {
  const s = st.portalSettings;
  return `
    <div class="stack" style="max-width:600px;">
      <h1 style="margin:0; font-size:1.25rem;">إعدادات البوابة</h1>
      <form id="portalSettingsForm" class="card card-pad stack-sm">
        <div class="field"><label class="field-label">اسم البوابة</label><input name="portalName" class="input" required value="${escapeHtml(s.portalName)}" /></div>
        <div class="grid grid-2">
          <div class="field"><label class="field-label">العنوان المختصر</label><input name="shortTitle" class="input" required value="${escapeHtml(s.shortTitle)}" /></div>
          <div class="field"><label class="field-label">التذييل</label><input name="footerText" class="input" required value="${escapeHtml(s.footerText)}" /></div>
        </div>
        <div class="grid grid-2">
          <div class="field"><label class="field-label">السنة الدراسية</label><input name="academicYear" class="input" required value="${escapeHtml(s.academicYear)}" /></div>
          <div class="field"><label class="field-label">الفصل</label><input name="semesterName" class="input" required value="${escapeHtml(s.semesterName)}" /></div>
        </div>
        <label class="row-wrap card card-pad" style="background:var(--surface-2); cursor:pointer; align-items:flex-start;">
          <input type="checkbox" name="allowOpenKeyClientQuizzes" ${s.allowOpenKeyClientQuizzes === true ? 'checked' : ''} style="margin-top:4px;" />
          <div>
            <strong style="font-size:0.88rem; display:block;">تفعيل الاختبارات التدريبية مفتوحة الإجابات (Spark)</strong>
            <span class="field-hint">عند التفعيل تُنسخ مفاتيح التصحيح للنمطين after_submit وimmediate إلى practiceQuizOpenKeys القابلة للقراءة من الطلبة (للتدريب الشخصي فقط، وليست امتحاناً محمياً). تبقى معطّلة افتراضياً حتى موافقة المالك.</span>
          </div>
        </label>
        <button type="submit" class="btn btn-primary">حفظ الإعدادات</button>
      </form>
    </div>
  `;
}

function renderBackupTab() {
  const prev = adminUi.backupRestorePreview;
  const mig = adminUi.cloudMigrationPreview;
  const rollback = adminUi.lastRollbackSnapshot;
  return `
    <div class="stack-lg">
      <div class="row-between">
        <h1 style="margin:0; font-size:1.25rem;">النسخ الاحتياطي والترحيل السحابي</h1>
        <button type="button" class="btn btn-sm" id="recoverRollbackBtn">تنزيل آخر نسخة تراجع سحابية</button>
        <button type="button" class="btn btn-primary btn-sm" id="exportBackupBtn">${icon('download', 15)}<span>تصدير نسخة JSON</span></button>
      </div>

      ${rollback ? `
        <div class="callout callout-ok row-between">
          <span>تم الاحتفاظ بنسخة تراجع لما قبل آخر استعادة.</span>
          <button type="button" class="btn btn-sm" id="downloadRollbackBtn">${icon('download', 14)}<span>تنزيل نسخة التراجع</span></button>
        </div>
      ` : ''}

      ${store.mode === 'firebase' ? `
        <section class="card card-pad stack-sm">
          <div class="row-between">
            <div>
              <strong>ترحيل البيانات الأولية لشعبة B إلى Firestore (بإذن المالك فقط)</strong>
              <div class="field-hint">يرحّل بيانات التأسيس الأولية فقط (لا يرفع localStorage ولا يستبدل المستندات الموجودة).</div>
            </div>
            <button type="button" class="btn btn-sm" id="previewCloudMigrationBtn">معاينة الترحيل</button>
          </div>
          ${mig ? `
            <div class="table-wrap"><table class="data-table"><thead><tr><th>المجموعة</th><th>موجود بالسحابة</th><th>سيُنشأ جديداً</th><th>تعارضات تُتخطى</th><th>بلا حقل isDeleted</th></tr></thead><tbody>${mig.collections.map(c => `<tr><td class="mono">${escapeHtml(c.collection)}</td><td class="mono">${c.existingCount}</td><td class="mono">${c.toCreateCount}</td><td class="mono">${c.conflictsSkipped}</td><td class="mono">${c.missingIsDeletedCount || 0}</td></tr>`).join('')}</tbody></table></div>
            <div class="row-wrap"><button type="button" class="btn btn-primary btn-sm" id="applyCloudMigrationBtn">اعتماد الترحيل الآمن الآن</button><button type="button" class="btn btn-ghost btn-sm" id="cancelCloudMigrationBtn">إلغاء</button></div>
          ` : ''}
        </section>
      ` : ''}

      <section class="card card-pad stack-sm">
        <label class="field-label" for="restoreBackupInput">فحص واستعادة نسخة احتياطية</label>
        <div class="field-hint">ملف JSON يحفظ البيانات وروابط الملفات (Google Drive/HTTPS) فقط، ولا ينسخ الملفات الثنائية الخارجية.</div>
        <input id="restoreBackupInput" type="file" accept=".json,application/json" class="input" />
        ${prev ? (prev.ok ? `
          <div class="callout callout-ok"><span>النسخة صالحة (${escapeHtml(prev.summary.exportedAt)}) — إجمالي العمليات: ${prev.totalOperations} (${prev.batchCount} دفعة${prev.isMultiBatch ? '، غير ذرّية عبر دفعات متعددة' : ''}).</span></div>
          <div class="table-wrap"><table class="data-table"><thead><tr><th>القسم</th><th>الحالي</th><th>بالنسخة</th><th>إضافة</th><th>تحديث</th><th>حذف</th></tr></thead><tbody>${prev.diff.map(d => `<tr><td>${escapeHtml(d.label)}</td><td class="mono">${d.current}</td><td class="mono">${d.incoming}</td><td class="mono">${d.toAdd}</td><td class="mono">${d.toUpdate}</td><td class="mono">${d.toDelete}</td></tr>`).join('')}</tbody></table></div>
          <div class="row-wrap"><button type="button" class="btn btn-danger btn-sm" id="confirmApplyRestoreBtn">تأكيد الاستعادة${store.mode === 'firebase' ? ' السحابية' : ''}</button><button type="button" class="btn btn-ghost btn-sm" id="cancelRestoreBtn">إلغاء</button></div>
        ` : `<div class="callout callout-danger"><span>${escapeHtml((prev.errors || []).join(' | '))}</span></div>`) : ''}
      </section>
    </div>
  `;
}

// ============================================================================
// MAIN ADMIN RENDER
// ============================================================================
function setMobileDrawerOpen(nextOpen) {
  adminUi.mobileSidebarOpen = Boolean(nextOpen);
  document.body.classList.toggle('drawer-open', adminUi.mobileSidebarOpen);
  const toggleBtn = document.getElementById('mobileSidebarToggle');
  if (toggleBtn) toggleBtn.setAttribute('aria-expanded', String(adminUi.mobileSidebarOpen));
  renderAdminApp();
  if (adminUi.mobileSidebarOpen) {
    document.getElementById('closeMobileDrawerBtn')?.focus();
  } else {
    toggleBtn?.focus();
  }
}

function resetAdminUiAfterLogout({ replaceHistory = true } = {}) {
  closeModal();
  adminUi.mobileSidebarOpen = false;
  document.body.classList.remove('drawer-open');
  adminUi.tab = 'overview';
  adminUi.quizImportPreview = null;
  adminUi.quizImportRaw = null;
  adminUi.seminarImportPreview = null;
  adminUi.seminarImportRaw = null;
  adminUi.backupRestorePreview = null;
  adminUi.backupRestoreRaw = null;
  adminUi.cloudMigrationPreview = null;
  adminUi.lastRollbackSnapshot = null;
  adminUi.mathModalAttachments = [];

  if (replaceHistory) {
    try {
      const targetUrl = location.search ? `admin.html${location.search}#login` : 'admin.html#login';
      history.replaceState(null, '', targetUrl);
    } catch { /* ignore */ }
  }
}

async function performLogout() {
  const headerBtn = document.getElementById('adminLogoutBtn');
  const drawerBtn = document.getElementById('drawerLogoutBtn');
  if (headerBtn) { headerBtn.disabled = true; headerBtn.innerHTML = `${icon('logout', 15)}<span>جارٍ الخروج…</span>`; }
  if (drawerBtn) { drawerBtn.disabled = true; drawerBtn.innerHTML = `${icon('logout', 16)}<span>جارٍ تسجيل الخروج…</span>`; }

  try {
    await store.logout();
    resetAdminUiAfterLogout({ replaceHistory: true });
    renderAdminApp();
    showToast('تم تسجيل الخروج بنجاح.');
  } catch (err) {
    if (headerBtn) { headerBtn.disabled = false; headerBtn.innerHTML = `${icon('logout', 15)}<span>خروج</span>`; }
    if (drawerBtn) { drawerBtn.disabled = false; drawerBtn.innerHTML = `${icon('logout', 16)}<span>تسجيل الخروج</span>`; }
    showToast(err.message || 'تعذر تسجيل الخروج. تحقق من اتصالك وأعد المحاولة.', 'error');
  }
}

function renderAdminApp() {
  const root = document.getElementById('adminRoot');
  const logoutBtn = document.getElementById('adminLogoutBtn');
  const menuBtn = document.getElementById('mobileSidebarToggle');
  const backBtn = document.getElementById('backToPortalBtn');
  const themeBtn = document.getElementById('themeToggleBtn');
  const footerCredit = document.getElementById('adminFooterCredit');
  if (footerCredit) footerCredit.textContent = store.state.portalSettings.footerText || 'بإدارة محسن';

  const admin = store.authChecked ? store.currentAdmin : null;
  if (!admin) {
    document.body.classList.remove('drawer-open');
    adminUi.mobileSidebarOpen = false;
    if (logoutBtn) logoutBtn.hidden = true;
    if (menuBtn) menuBtn.hidden = true;
    // On logged-out header, show Portal & Theme buttons normally on mobile too
    if (backBtn) backBtn.classList.remove('desktop-only-action');
    if (themeBtn) themeBtn.classList.remove('desktop-only-action');
    root.innerHTML = renderLoginScreen();
    return;
  }

  // Logged-in mobile header stays ultra-clean (320px-safe): Menu + Logo/Title + Logout in Row 1;
  // Secondary actions (Portal link & Theme toggle) move into the mobile drawer footer while staying in top bar on desktop!
  if (logoutBtn) {
    logoutBtn.hidden = false;
    logoutBtn.disabled = Boolean(store.isLoggingOut);
    logoutBtn.innerHTML = `${icon('logout', 15)}<span>${store.isLoggingOut ? 'جارٍ…' : 'خروج'}</span>`;
  }
  if (menuBtn) {
    menuBtn.hidden = false;
    menuBtn.setAttribute('aria-expanded', String(adminUi.mobileSidebarOpen));
  }
  if (backBtn) backBtn.classList.add('desktop-only-action');
  if (themeBtn) themeBtn.classList.add('desktop-only-action');

  const isOwner = admin.role === ROLES.OWNER;
  const st = store.state;
  const tasksCount = getAllAdminTasks(st).auto.length;

  const sidebarHtml = NAV_GROUPS.map(grp => {
    const visible = grp.items.filter(it => (!it.ownerOnly || isOwner) && (!it.perm || hasPermission(admin, it.perm)));
    if (!visible.length) return '';
    return `
      <div class="sidebar-group-label">${escapeHtml(grp.label)}</div>
      ${visible.map(it => `
        <button type="button" class="sidebar-btn" data-admin-tab="${escapeHtml(it.id)}" ${adminUi.tab === it.id ? 'aria-current="page"' : ''}>
          <span class="sidebar-btn-left">${icon(it.ic, 16)}<span>${escapeHtml(it.label)}</span></span>
          ${it.id === 'tasks' && tasksCount ? `<span class="badge badge-warn mono">${tasksCount}</span>` : ''}
          ${it.id === 'trash' && st.trash.length ? `<span class="badge mono">${st.trash.length}</span>` : ''}
        </button>
      `).join('')}
    `;
  }).join('');

  let tabContent = '';
  switch (adminUi.tab) {
    case 'overview': tabContent = renderOverviewTab(st, admin); break;
    case 'courses': tabContent = renderCoursesTab(st); break;
    case 'materials': tabContent = renderMaterialsTab(st); break;
    case 'math': tabContent = renderMathTab(st); break;
    case 'announcements': tabContent = renderAnnouncementsTab(st); break;
    case 'exams': tabContent = renderExamsTab(st); break;
    case 'quizzes': tabContent = renderQuizzesTab(st, admin); break;
    case 'seminars': tabContent = renderSeminarsTab(st, admin); break;
    case 'schedule': tabContent = renderScheduleTab(st, admin); break;
    case 'tasks': tabContent = renderTasksTab(st); break;
    case 'trash': tabContent = renderTrashTab(st, admin); break;
    case 'activity': tabContent = renderActivityTab(st); break;
    case 'archive': tabContent = isOwner ? renderArchiveTab(st) : ''; break;
    case 'accounts': tabContent = isOwner ? renderAccountsTab(st) : ''; break;
    case 'settings': tabContent = isOwner ? renderSettingsTab(st) : ''; break;
    case 'backup': tabContent = isOwner ? renderBackupTab() : ''; break;
    default: tabContent = renderOverviewTab(st, admin);
  }

  root.innerHTML = `
    <div id="adminDrawerBackdrop" class="admin-drawer-backdrop ${adminUi.mobileSidebarOpen ? 'open' : ''}" aria-hidden="true"></div>
    <div class="admin-shell">
      <aside id="adminSidebarDrawer" class="admin-sidebar ${adminUi.mobileSidebarOpen ? 'open-mobile' : ''}" aria-label="أقسام الإدارة" ${adminUi.mobileSidebarOpen ? 'role="dialog" aria-modal="true"' : ''}>
        <div class="drawer-mobile-head">
          <div>
            <strong style="font-size:0.95rem; display:block;">أقسام الإدارة</strong>
            <span class="field-hint">${escapeHtml(admin.displayName)} · ${escapeHtml(ROLE_LABELS_AR[admin.role])}</span>
          </div>
          <button type="button" id="closeMobileDrawerBtn" class="btn btn-icon btn-sm" aria-label="إغلاق القائمة">${icon('x', 17)}</button>
        </div>
        <div class="drawer-scroll-body">
          ${sidebarHtml}
        </div>
        <div class="drawer-mobile-foot">
          <div class="row-between" style="gap:8px;">
            <a href="index.html" class="btn btn-sm" style="flex:1;">${icon('chevronRight', 15)}<span>بوابة الطلبة</span></a>
            <button type="button" id="drawerThemeBtn" class="btn btn-sm" aria-label="تبديل المظهر">${icon(document.documentElement.classList.contains('dark') ? 'sun' : 'moon', 15)}<span>المظهر</span></button>
          </div>
          <button type="button" id="drawerLogoutBtn" class="btn btn-sm btn-danger" style="width:100%;" ${store.isLoggingOut ? 'disabled' : ''}>
            ${icon('logout', 16)}<span>${store.isLoggingOut ? 'جارٍ تسجيل الخروج…' : 'تسجيل الخروج'}</span>
          </button>
        </div>
      </aside>
      <main id="adminMain" class="admin-content" tabindex="-1">${tabContent}</main>
    </div>
  `;
}

// ============================================================================
// MODALS FOR QUICK CRUD
// ============================================================================
function openCourseModal(id) {
  const c = store.state.courses.find(x => x.id === id);
  if (!c) return;
  openModal({
    title: `تعديل ${c.code}`,
    bodyHtml: `<form id="courseForm" class="stack-sm">
      <input type="hidden" name="id" value="${escapeHtml(c.id)}" />
      <div class="grid grid-2">
        <div class="field"><label class="field-label">الاسم العربي</label><input name="nameAr" class="input" required value="${escapeHtml(c.nameAr)}" /></div>
        <div class="field"><label class="field-label">التدريسي</label><input name="instructor" class="input" required value="${escapeHtml(c.instructor)}" /></div>
      </div>
      <div class="field"><label class="field-label">رابط مجلد Drive</label><input name="driveFolderUrl" type="url" dir="ltr" class="input" value="${escapeHtml(c.driveFolderUrl)}" /></div>
      <div class="field"><label class="field-label">ملاحظة</label><textarea name="sourceNotes" class="textarea">${escapeHtml(c.sourceNotes || '')}</textarea></div>
      <button type="submit" class="btn btn-primary">حفظ</button>
    </form>`
  });
}

function openMaterialModal(id = null) {
  const m = id ? store.state.materials.find(x => x.id === id) : null;
  openModal({
    title: m ? 'تعديل ملف' : 'إضافة محاضرة / ملف',
    bodyHtml: `<form id="materialForm" class="stack-sm">
      <input type="hidden" name="id" value="${escapeHtml(m?.id || '')}" />
      <div class="grid grid-2">
        <div class="field"><label class="field-label">المادة</label><select name="subjectId" class="select">${store.state.courses.map(c => `<option value="${c.id}" ${m?.subjectId === c.id ? 'selected' : ''}>${escapeHtml(c.nameAr)}</option>`).join('')}</select></div>
        <div class="field"><label class="field-label">التصنيف</label><select name="category" class="select">${Object.entries(MATERIAL_CATEGORIES).map(([k, v]) => `<option value="${k}" ${m?.category === k ? 'selected' : ''}>${escapeHtml(v)}</option>`).join('')}</select></div>
      </div>
      <div class="field"><label class="field-label">العنوان</label><input name="title" class="input" required value="${escapeHtml(m?.title || '')}" /></div>
      <div class="field"><label class="field-label">رابط Drive</label><input name="url" type="url" dir="ltr" class="input" value="${escapeHtml(m?.url || '')}" /></div>
      <div class="grid grid-2">
        <div class="field"><label class="field-label">الحالة</label><select name="status" class="select"><option value="published" ${m?.status === 'published' ? 'selected' : ''}>منشور</option><option value="draft" ${m?.status === 'draft' ? 'selected' : ''}>مسودة</option><option value="archived" ${m?.status === 'archived' ? 'selected' : ''}>مؤرشف</option></select></div>
        <div class="field"><label class="field-label">الترتيب</label><input name="orderIndex" type="number" min="1" class="input" value="${escapeHtml(m?.orderIndex || 1)}" /></div>
      </div>
      <button type="submit" class="btn btn-primary">حفظ</button>
    </form>`
  });
}

function renderMathAttachmentsList() {
  const container = document.getElementById('mathAttachmentsList');
  if (!container) return;
  const list = adminUi.mathModalAttachments || [];
  if (!list.length) {
    container.innerHTML = '<div class="field-hint">لا توجد مرفقات حالياً.</div>';
    return;
  }
  container.innerHTML = list.map((att, idx) => {
    const isLegacyData = String(att.url || '').startsWith('data:');
    return `
      <div class="list-row" style="padding:8px 10px; background:var(--surface-2);">
        <div style="min-width:0;">
          <strong style="font-size:0.84rem;" class="wrap-anywhere">${escapeHtml(att.title || 'مرفق')}</strong>
          <div class="row-wrap" style="margin-top:2px;">
            <span class="badge">${isLegacyData ? 'صورة مضمّنة قديمة' : (att.type === 'image' ? 'رابط صورة' : 'رابط Drive / HTTPS')}</span>
            ${isLegacyData ? '<span class="badge badge-warn">يُفضّل استبدالها برابط Drive</span>' : ''}
          </div>
        </div>
        <button type="button" class="btn btn-sm btn-danger" data-remove-math-att="${idx}">إزالة</button>
      </div>
    `;
  }).join('');
}

function openMathModal(id = null) {
  const hw = id ? store.state.mathHomeworks.find(x => x.id === id) : null;
  adminUi.mathModalAttachments = Array.isArray(hw?.attachments) ? hw.attachments.map(a => ({ ...a })) : [];
  const n = store.state.mathHomeworks.filter(h => !isSoftDeleted(h)).length + 1;
  openModal({
    wide: true,
    title: hw ? `تعديل واجب #${hw.number}` : 'إضافة واجب رياضيات',
    bodyHtml: `<form id="mathHwForm" class="stack-sm">
      <input type="hidden" name="id" value="${escapeHtml(hw?.id || '')}" />
      <div class="grid grid-3">
        <div class="field"><label class="field-label">الرقم</label><input name="number" type="number" min="1" class="input" required value="${escapeHtml(hw?.number || n)}" /></div>
        <div class="field"><label class="field-label">الترتيب</label><input name="orderIndex" type="number" min="1" class="input" required value="${escapeHtml(hw?.orderIndex || n)}" /></div>
        <div class="field"><label class="field-label">التاريخ</label><input name="date" type="date" class="input" value="${escapeHtml(hw?.date || '')}" /></div>
      </div>
      <div class="field"><label class="field-label">العنوان</label><input name="title" class="input" required value="${escapeHtml(hw?.title || '')}" /></div>
      <div class="field"><label class="field-label">الأسئلة (يدعم LaTeX بين $...$)</label><textarea name="questionsText" class="textarea" required>${escapeHtml(hw?.questionsText || '')}</textarea></div>
      <div class="field"><label class="field-label">خطوات الحل (كل خطوة بسطر)</label><textarea name="solutionStepsText" class="textarea">${escapeHtml((hw?.solutionSteps || []).join('\n'))}</textarea></div>
      <div class="grid grid-2">
        <div class="field"><label class="field-label">حالة الحل</label><select name="solutionStatus" class="select"><option value="complete" ${hw?.solutionStatus === 'complete' ? 'selected' : ''}>محلول</option><option value="incomplete" ${hw?.solutionStatus !== 'complete' ? 'selected' : ''}>ناقص</option></select></div>
        <div class="field"><label class="field-label">النشر</label><select name="status" class="select"><option value="published" ${hw?.status === 'published' ? 'selected' : ''}>منشور</option><option value="draft" ${!hw || hw.status === 'draft' ? 'selected' : ''}>مسودة</option></select></div>
      </div>
      <div class="stack-sm" style="padding:12px; border:1px solid var(--border); border-radius:var(--radius-sm);">
        <strong style="font-size:0.86rem;">المرفقات الحالية (تُحفظ تلقائياً عند تعديل النص ما لم تُزلها)</strong>
        <div id="mathAttachmentsList" class="stack-sm"></div>
        <div class="grid grid-3" style="padding-top:8px; border-top:1px solid var(--border);">
          <div class="field"><label class="field-label">عنوان المرفق الجديد</label><input id="mathNewAttTitle" class="input" placeholder="مثال: صورة السبورة" /></div>
          <div class="field"><label class="field-label">رابط Drive / HTTPS</label><input id="mathNewAttUrl" type="url" dir="ltr" class="input" placeholder="https://drive.google.com/..." /></div>
          <div class="field"><label class="field-label">النوع</label><select id="mathNewAttType" class="select"><option value="drive">رابط Drive</option><option value="image">رابط صورة</option><option value="link">رابط مرجعي</option></select></div>
        </div>
        <div><button type="button" id="addMathAttBtn" class="btn btn-sm">${icon('plus', 14)}<span>إضافة المرفق للقائمة</span></button></div>
      </div>
      <button type="submit" class="btn btn-primary">حفظ</button>
    </form>`
  });
  renderMathAttachmentsList();
}

function openAnnouncementModal(id = null) {
  const a = id ? store.state.announcements.find(x => x.id === id) : null;
  openModal({
    title: a ? 'تعديل تبليغ' : 'تبليغ جديد',
    bodyHtml: `<form id="announcementForm" class="stack-sm">
      <input type="hidden" name="id" value="${escapeHtml(a?.id || '')}" />
      <div class="field"><label class="field-label">العنوان</label><input name="title" class="input" required value="${escapeHtml(a?.title || '')}" /></div>
      <div class="field"><label class="field-label">النص</label><textarea name="body" class="textarea" required>${escapeHtml(a?.body || '')}</textarea></div>
      <div class="grid grid-2">
        <div class="field"><label class="field-label">المادة</label><select name="subjectId" class="select"><option value="">عام</option>${store.state.courses.map(c => `<option value="${c.id}" ${a?.subjectId === c.id ? 'selected' : ''}>${escapeHtml(c.nameAr)}</option>`).join('')}</select></div>
        <div class="field"><label class="field-label">الحالة</label><select name="status" class="select"><option value="published">منشور</option><option value="draft" ${a?.status === 'draft' ? 'selected' : ''}>مسودة</option></select></div>
      </div>
      <label class="row-wrap" style="font-size:0.86rem;"><input type="checkbox" name="pinned" ${a?.pinned ? 'checked' : ''} /><span>تثبيت في الأعلى</span></label>
      <button type="submit" class="btn btn-primary">حفظ</button>
    </form>`
  });
}

function openExamModal(id = null, postponeOnly = false) {
  const ex = id ? store.state.examAnnouncements.find(x => x.id === id) : null;
  if (postponeOnly && ex) {
    openModal({
      title: `تأجيل: ${ex.title}`,
      bodyHtml: `<form id="postponeExamForm" class="stack-sm">
        <input type="hidden" name="id" value="${escapeHtml(ex.id)}" />
        <div class="field"><label class="field-label">الموعد الجديد (اتركه فارغاً إن لم يُحدد بعد)</label><input name="newDatetime" type="datetime-local" class="input" dir="ltr" /></div>
        <div class="field"><label class="field-label">السبب</label><input name="reason" class="input" value="${escapeHtml(ex.postponementReason || '')}" /></div>
        <button type="submit" class="btn btn-primary">تأكيد التأجيل</button>
      </form>`
    });
    return;
  }
  openModal({
    title: ex ? 'تعديل موعد' : 'موعد كوز / امتحان جديد',
    bodyHtml: `<form id="examForm" class="stack-sm">
      <input type="hidden" name="id" value="${escapeHtml(ex?.id || '')}" />
      <div class="grid grid-2">
        <div class="field"><label class="field-label">المادة</label><select name="subjectId" class="select">${store.state.courses.map(c => `<option value="${c.id}" ${ex?.subjectId === c.id ? 'selected' : ''}>${escapeHtml(c.nameAr)}</option>`).join('')}</select></div>
        <div class="field"><label class="field-label">النوع</label><select name="type" class="select">${Object.entries(EXAM_TYPES).map(([k, v]) => `<option value="${k}" ${ex?.type === k ? 'selected' : ''}>${escapeHtml(v)}</option>`).join('')}</select></div>
      </div>
      <div class="field"><label class="field-label">العنوان</label><input name="title" class="input" required value="${escapeHtml(ex?.title || '')}" /></div>
      <div class="field"><label class="field-label">المادة المطلوبة</label><textarea name="topics" class="textarea">${escapeHtml(ex?.topics || '')}</textarea></div>
      <div class="grid grid-2">
        <div class="field"><label class="field-label">الموعد (بغداد)</label><input name="datetime" type="datetime-local" class="input" dir="ltr" value="${escapeHtml(isoToBaghdadLocalInput(ex?.dateISO))}" /></div>
        <div class="field"><label class="field-label">القاعة</label><input name="room" class="input" dir="ltr" value="${escapeHtml(ex?.room || '')}" /></div>
      </div>
      <div class="field"><label class="field-label">الحالة</label><select name="status" class="select">${Object.entries(EXAM_STATUSES).map(([k, v]) => `<option value="${k}" ${ex?.status === k ? 'selected' : ''}>${escapeHtml(v)}</option>`).join('')}</select></div>
      <button type="submit" class="btn btn-primary">حفظ</button>
    </form>`
  });
}

function openPostponeSeminarModal(id) {
  const g = store.state.seminars.find(x => x.id === id);
  if (!g) return;
  openModal({
    title: `تأجيل كروب #${g.groupNumber} (${g.subjectId})`,
    bodyHtml: `<form id="postponeSeminarForm" class="stack-sm">
      <input type="hidden" name="id" value="${escapeHtml(g.id)}" />
      <div class="field"><label class="field-label">الموعد الجديد (اتركه فارغاً إن لم يُحدد بعد)</label><input name="newDatetime" type="datetime-local" class="input" dir="ltr" /></div>
      <div class="field"><label class="field-label">سبب التأجيل</label><input name="reason" class="input" value="${escapeHtml(g.postponementReason || '')}" /></div>
      <button type="submit" class="btn btn-primary">تأكيد التأجيل</button>
    </form>`
  });
}

function openManualQuizModal() {
  openModal({
    wide: true,
    title: 'إنشاء اختبار تدريبي (مسودة)',
    bodyHtml: `<form id="manualQuizForm" class="stack-sm">
      <div class="grid grid-2">
        <div class="field"><label class="field-label">معرّف إنجليزي</label><input name="id" class="input" dir="ltr" required placeholder="pf101-q1" /></div>
        <div class="field"><label class="field-label">المادة</label><select name="subjectId" class="select">${store.state.courses.map(c => `<option value="${c.id}">${escapeHtml(c.nameAr)}</option>`).join('')}</select></div>
      </div>
      <div class="field"><label class="field-label">العنوان</label><input name="title" class="input" required /></div>
      <div class="field"><label class="field-label">نص السؤال الأول</label><input name="q1Prompt" class="input" required /></div>
      <div class="grid grid-2"><input name="q1OptA" class="input" required placeholder="خيار أ" /><input name="q1OptB" class="input" required placeholder="خيار ب" /></div>
      <div class="grid grid-2">
        <div class="field"><label class="field-label">الإجابة الصحيحة</label><select name="q1Correct" class="select"><option value="a">أ</option><option value="b">ب</option></select></div>
        <div class="field"><label class="field-label">الدرجة</label><input name="q1Points" type="number" min="1" value="2" class="input" /></div>
      </div>
      <button type="submit" class="btn btn-primary">حفظ كمسودة</button>
    </form>`
  });
}

// ============================================================================
// EVENTS
// ============================================================================
document.addEventListener('click', async (e) => {
  if (e.target.closest('#mobileSidebarToggle')) {
    setMobileDrawerOpen(!adminUi.mobileSidebarOpen);
    return;
  }
  if (e.target.closest('#closeMobileDrawerBtn') || e.target.id === 'adminDrawerBackdrop') {
    setMobileDrawerOpen(false);
    return;
  }
  if (e.target.closest('#drawerThemeBtn')) {
    applyTheme(document.documentElement.classList.contains('dark') ? 'light' : 'dark');
    renderAdminApp();
    return;
  }
  if (e.target.closest('#adminLogoutBtn') || e.target.closest('#drawerLogoutBtn')) {
    await performLogout();
    return;
  }
  if (e.target.closest('#previewCloudMigrationBtn')) {
    try {
      adminUi.cloudMigrationPreview = await store.previewCloudMigration();
      renderAdminApp();
    } catch (err) { showToast(err.message, 'error'); }
    return;
  }
  if (e.target.closest('#applyCloudMigrationBtn')) {
    if (confirm('تأكيد تنفيذ الترحيل الأولي الآمن إلى Firestore؟ (لن تُستبدل البيانات الموجودة).')) {
      try {
        const res = await store.applyCloudMigration();
        adminUi.cloudMigrationPreview = null;
        showToast(`تم ترحيل ${res.written} مستند إلى Firestore بنجاح.`);
      } catch (err) { showToast(err.message, 'error'); }
    }
    return;
  }
  if (e.target.closest('#cancelCloudMigrationBtn')) {
    adminUi.cloudMigrationPreview = null;
    renderAdminApp();
    return;
  }

  const localLogin = e.target.closest('[data-local-login]');
  if (localLogin) {
    try { await store.login({ localAccountId: localLogin.dataset.localLogin }); showToast(`مرحباً ${store.currentAdmin.displayName}`); }
    catch (err) { showToast(err.message, 'error'); }
    return;
  }
  if (e.target.closest('#resetPasswordBtn')) {
    try { const res = await store.sendPasswordReset(document.getElementById('loginEmail')?.value || ''); showToast(res.message, res.ok ? 'ok' : 'warn'); }
    catch (err) { showToast(err.message, 'error'); }
    return;
  }

  const tabBtn = e.target.closest('[data-admin-tab]');
  if (tabBtn) {
    adminUi.tab = tabBtn.dataset.adminTab;
    adminUi.mobileSidebarOpen = false;
    document.body.classList.remove('drawer-open');
    renderAdminApp();
    return;
  }

  // Fixed Seminar Group Quick Picker events
  const pickSemCourse = e.target.closest('[data-pick-sem-course]');
  if (pickSemCourse) {
    adminUi.selectedSemCourse = pickSemCourse.dataset.pickSemCourse;
    adminUi.selectedGroupNumber = 1;
    adminUi.seminarImportPreview = null;
    renderAdminApp();
    return;
  }
  const pickGrp = e.target.closest('[data-pick-group-num]');
  if (pickGrp) {
    adminUi.selectedGroupNumber = Number(pickGrp.dataset.pickGroupNum);
    renderAdminApp();
    return;
  }
  if (e.target.closest('#copyRosterBtn')) {
    const fromSubj = document.getElementById('copyRosterFromSelect')?.value;
    if (fromSubj) {
      try {
        const res = await store.copyFixedSeminarRoster(fromSubj, adminUi.selectedSemCourse);
        showToast(`تم نسخ ${res.copied} كروب ثابت إلى ${adminUi.selectedSemCourse}.`);
      } catch (err) { showToast(err.message, 'error'); }
    }
    return;
  }

  if (e.target.closest('#saveInlineSeminarBtn')) {
    const form = document.getElementById('inlineSeminarForm');
    if (form) await handleInlineSeminarSave(form);
    return;
  }
  const postSem = e.target.closest('[data-postpone-sem]');
  if (postSem) { openPostponeSeminarModal(postSem.dataset.postponeSem); return; }
  const delSem = e.target.closest('[data-del-sem]');
  if (delSem) {
    if (confirm('نقل الكروب إلى سلة المحذوفات؟')) {
      try { await store.softDeleteEntity('seminars', delSem.dataset.delSem, 'manageSeminars'); showToast('تم نقل الكروب للسلة.'); }
      catch (err) { showToast(err.message, 'error'); }
    }
    return;
  }
  if (e.target.closest('#commitSeminarImportBtn') && adminUi.seminarImportRaw) {
    try {
      const res = await store.commitSeminarImport(adminUi.seminarImportRaw, { format: adminUi.seminarImportFormat, targetSubjectId: adminUi.selectedSemCourse });
      adminUi.seminarImportPreview = null; adminUi.seminarImportRaw = null;
      showToast(`تم استيراد ${res.summary.total} كروب.`);
    } catch (err) { showToast(err.message, 'error'); }
    return;
  }
  if (e.target.closest('#cancelSeminarImportBtn')) { adminUi.seminarImportPreview = null; adminUi.seminarImportRaw = null; renderAdminApp(); return; }

  // Other CRUD buttons
  const editCourse = e.target.closest('[data-edit-course]');
  if (editCourse) { openCourseModal(editCourse.dataset.editCourse); return; }
  if (e.target.closest('#addMaterialBtn')) { openMaterialModal(null); return; }
  const editMat = e.target.closest('[data-edit-mat]');
  if (editMat) { openMaterialModal(editMat.dataset.editMat); return; }
  const delMat = e.target.closest('[data-del-mat]');
  if (delMat) {
    const m = store.state.materials.find(x => x.id === delMat.dataset.delMat);
    const refs = m?.url ? findAttachmentReferences(store.state, m.url, m.id) : [];
    if (confirm(`حذف «${m?.title || ''}»؟${refs.length ? ` (الرابط مستخدم بـ ${refs.length} عنصر آخر)` : ''}`)) {
      try { await store.softDeleteEntity('materials', m.id, 'manageContent'); showToast('تم الحذف.'); } catch (err) { showToast(err.message, 'error'); }
    }
    return;
  }
  if (e.target.closest('#addMathHwBtn')) { openMathModal(null); return; }
  const editHw = e.target.closest('[data-edit-hw]');
  if (editHw) { openMathModal(editHw.dataset.editHw); return; }
  const delHw = e.target.closest('[data-del-hw]');
  if (delHw && confirm('حذف الواجب؟')) {
    try { await store.softDeleteEntity('mathHomeworks', delHw.dataset.delHw, 'manageMath'); showToast('تم الحذف.'); } catch (err) { showToast(err.message, 'error'); }
    return;
  }
  if (e.target.closest('#adminExportMathPdfBtn')) {
    openMathBookletPrintWindow(buildMathBookletHtml(store.state.mathHomeworks, { portalSettings: store.state.portalSettings, includeDrafts: adminUi.includeDraftsInPdf, includeArchived: adminUi.includeArchivedInPdf }));
    return;
  }
  const oneHw = e.target.closest('[data-export-one-hw]');
  if (oneHw) {
    openMathBookletPrintWindow(buildMathBookletHtml(store.state.mathHomeworks, { portalSettings: store.state.portalSettings, includeDrafts: true, includeArchived: true, onlyHomeworkId: oneHw.dataset.exportOneHw }));
    return;
  }
  if (e.target.closest('#addAnnouncementBtn')) { openAnnouncementModal(null); return; }
  const editAnn = e.target.closest('[data-edit-ann]');
  if (editAnn) { openAnnouncementModal(editAnn.dataset.editAnn); return; }
  const delAnn = e.target.closest('[data-del-ann]');
  if (delAnn && confirm('حذف التبليغ؟')) {
    try { await store.softDeleteEntity('announcements', delAnn.dataset.delAnn, 'manageContent'); showToast('تم الحذف.'); } catch (err) { showToast(err.message, 'error'); }
    return;
  }
  if (e.target.closest('#addExamBtn')) { openExamModal(null, false); return; }
  const editExam = e.target.closest('[data-edit-exam]');
  if (editExam) { openExamModal(editExam.dataset.editExam, false); return; }
  const postExam = e.target.closest('[data-postpone-exam]');
  if (postExam) { openExamModal(postExam.dataset.postponeExam, true); return; }
  const delExam = e.target.closest('[data-del-exam]');
  if (delExam && confirm('حذف الموعد؟')) {
    try { await store.softDeleteEntity('examAnnouncements', delExam.dataset.delExam, 'manageExams'); showToast('تم الحذف.'); } catch (err) { showToast(err.message, 'error'); }
    return;
  }
  if (e.target.closest('#addManualQuizBtn')) { openManualQuizModal(); return; }
  const commitQuiz = e.target.closest('[data-commit-quiz-import]');
  if (commitQuiz && adminUi.quizImportRaw) {
    try {
      await store.savePracticeQuiz(adminUi.quizImportRaw, { mode: commitQuiz.dataset.commitQuizImport });
      adminUi.quizImportPreview = null; adminUi.quizImportRaw = null;
      showToast('تم حفظ الاختبار كمسودة.');
    } catch (err) { showToast(err.message, 'error'); }
    return;
  }
  if (e.target.closest('#cancelQuizImportBtn')) { adminUi.quizImportPreview = null; adminUi.quizImportRaw = null; renderAdminApp(); return; }
  const qSt = e.target.closest('[data-quiz-status]');
  if (qSt) { try { await store.setPracticeQuizStatus(qSt.dataset.quizStatus, qSt.dataset.nextStatus); showToast('تم التحديث.'); } catch (err) { showToast(err.message, 'error'); } return; }
  const delQuiz = e.target.closest('[data-del-quiz]');
  if (delQuiz && confirm('حذف الاختبار؟')) { try { await store.softDeleteEntity('practiceQuizzes', delQuiz.dataset.delQuiz, 'manageQuizzes'); showToast('تم الحذف.'); } catch (err) { showToast(err.message, 'error'); } return; }

  const editSlot = e.target.closest('[data-edit-slot]');
  if (editSlot) {
    const s = store.state.schedule.find(x => x.id === editSlot.dataset.editSlot);
    if (s) openModal({
      title: `تعديل حصة ${s.subjectId}`,
      bodyHtml: `<form id="scheduleSlotForm" class="stack-sm">
        <input type="hidden" name="id" value="${escapeHtml(s.id)}" /><input type="hidden" name="subjectId" value="${escapeHtml(s.subjectId)}" />
        <div class="grid grid-2"><div class="field"><label class="field-label">اليوم</label><select name="day" class="select">${DAYS_AR.map((d, i) => `<option value="${i}" ${s.day === i ? 'selected' : ''}>${d}</option>`).join('')}</select></div><div class="field"><label class="field-label">القاعة</label><input name="room" class="input" dir="ltr" required value="${escapeHtml(s.room)}" /></div></div>
        <div class="grid grid-3"><div class="field"><label class="field-label">البداية</label><input name="start" class="input" dir="ltr" required value="${escapeHtml(s.start)}" /></div><div class="field"><label class="field-label">النهاية</label><input name="end" class="input" dir="ltr" required value="${escapeHtml(s.end)}" /></div><div class="field"><label class="field-label">الوقت</label><input name="timeLabel" class="input" required value="${escapeHtml(s.timeLabel)}" /></div></div>
        <button type="submit" class="btn btn-primary">حفظ</button>
      </form>`
    });
    return;
  }

  if (e.target.closest('#addManualTaskBtn')) {
    openModal({
      title: 'مهمة جديدة',
      bodyHtml: `<form id="manualTaskForm" class="stack-sm">
        <div class="field"><label class="field-label">العنوان</label><input name="title" class="input" required /></div>
        <div class="field"><label class="field-label">المسؤول</label><select name="assigneeRole" class="select"><option value="owner">محسن</option><option value="rep" selected>الممثل</option><option value="assistant">المساعد</option></select></div>
        <button type="submit" class="btn btn-primary">حفظ</button>
      </form>`
    });
    return;
  }
  const togTask = e.target.closest('[data-toggle-task-done]');
  if (togTask) {
    const t = store.state.tasks.find(x => x.id === togTask.dataset.toggleTaskDone);
    if (t) { try { await store.saveManualTask({ ...t, status: t.status === 'done' ? 'open' : 'done' }); } catch (err) { showToast(err.message, 'error'); } }
    return;
  }
  const delTask = e.target.closest('[data-del-task]');
  if (delTask) { try { await store.softDeleteEntity('tasks', delTask.dataset.delTask, 'manageTasks'); } catch (err) { showToast(err.message, 'error'); } return; }
  const restoreTr = e.target.closest('[data-restore-trash]');
  if (restoreTr) { try { await store.restoreFromTrash(restoreTr.dataset.restoreTrash); showToast('تمت الاستعادة.'); } catch (err) { showToast(err.message, 'error'); } return; }
  const purgeTr = e.target.closest('[data-purge-trash]');
  if (purgeTr && confirm('حذف نهائي لا يمكن التراجع عنه؟')) { try { await store.permanentlyDeleteTrash(purgeTr.dataset.purgeTrash); showToast('تم الحذف النهائي.'); } catch (err) { showToast(err.message, 'error'); } return; }

  if (e.target.closest('#startNewSemesterBtn')) {
    openModal({
      title: 'بدء فصل دراسي جديد',
      bodyHtml: `<form id="newSemesterForm" class="stack-sm">
        <div class="field"><label class="field-label">معرّف الفصل</label><input name="id" class="input" dir="ltr" required placeholder="2026-2027-s2" /></div>
        <div class="grid grid-2"><div class="field"><label class="field-label">السنة</label><input name="academicYear" class="input" required value="2026 / 2027" /></div><div class="field"><label class="field-label">الفصل</label><input name="name" class="input" required value="الفصل الثاني" /></div></div>
        <label class="row-wrap"><input type="checkbox" name="copySchedule" /><span>نسخ الجدول الحالي</span></label>
        <button type="submit" class="btn btn-primary">تفعيل</button>
      </form>`
    });
    return;
  }
  const actSem = e.target.closest('[data-activate-semester]');
  if (actSem) { try { await store.activateSemester(actSem.dataset.activateSemester); showToast('تم التفعيل.'); } catch (err) { showToast(err.message, 'error'); } return; }

  const togAdm = e.target.closest('[data-toggle-admin-active]');
  if (togAdm) {
    const t = store.state.admins.find(a => a.id === togAdm.dataset.toggleAdminActive);
    if (t) { try { await store.updateAdminAccount(t.id, { active: !t.active }); showToast('تم التحديث.'); } catch (err) { showToast(err.message, 'error'); } }
    return;
  }
  if (e.target.closest('#exportBackupBtn')) {
    try { const snap = store.exportBackup(); downloadJsonFile(snap, `section-b-backup-${snap.exportedAt.slice(0, 10)}.json`); showToast('تم التصدير.'); }
    catch (err) { showToast(err.message, 'error'); }
    return;
  }
  if (e.target.closest('#addMathAttBtn')) {
    const titleEl = document.getElementById('mathNewAttTitle');
    const urlEl = document.getElementById('mathNewAttUrl');
    const typeEl = document.getElementById('mathNewAttType');
    const cleanUrl = sanitizeUrl(urlEl?.value || '');
    if (!cleanUrl) { showToast('يرجى إدخال رابط https:// أو http:// صالح.', 'error'); return; }
    adminUi.mathModalAttachments.push({
      id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      title: (titleEl?.value || '').trim() || 'مرفق الواجب',
      url: cleanUrl,
      type: typeEl?.value || (cleanUrl.includes('drive.google.com') ? 'drive' : 'link')
    });
    if (titleEl) titleEl.value = '';
    if (urlEl) urlEl.value = '';
    renderMathAttachmentsList();
    return;
  }
  const rmMathAtt = e.target.closest('[data-remove-math-att]');
  if (rmMathAtt) {
    const idx = Number(rmMathAtt.dataset.removeMathAtt);
    if (Number.isInteger(idx) && idx >= 0) {
      adminUi.mathModalAttachments.splice(idx, 1);
      renderMathAttachmentsList();
    }
    return;
  }
  if (e.target.closest('#recoverRollbackBtn')) {
    try { const snapshot = await store.loadLatestRollback();
      if (!snapshot) throw new Error('لا توجد نسخة تراجع سحابية مكتملة.');
      adminUi.lastRollbackSnapshot = snapshot;
      downloadJsonFile(snapshot, 'section-b-recovered-rollback-' + Date.now() + '.json');
      showToast('تم تنزيل نسخة التراجع؛ يمكن معاينتها واستعادتها من نفس الشاشة.');
    } catch (err) { showToast(err.message, 'error'); }
    return;
  }
  if (e.target.closest('#downloadRollbackBtn') && adminUi.lastRollbackSnapshot) {
    downloadJsonFile(adminUi.lastRollbackSnapshot, `section-b-rollback-${Date.now()}.json`);
    return;
  }
  if (e.target.closest('#confirmApplyRestoreBtn') && adminUi.backupRestoreRaw && confirm('تأكيد الاستعادة؟')) {
    try {
      const res = await store.applyRestore(adminUi.backupRestoreRaw, { onRollbackReady: async snapshot => {
        adminUi.lastRollbackSnapshot = snapshot;
        downloadJsonFile(snapshot, 'section-b-pre-restore-' + Date.now() + '.json');
      } });
      adminUi.lastRollbackSnapshot = res.rollbackSnapshot || null;
      adminUi.backupRestorePreview = null;
      adminUi.backupRestoreRaw = null;
      showToast(res.batchesCommitted ? `تمت الاستعادة السحابية (${res.totalOps} عملية / ${res.batchesCommitted} دفعة).` : 'تمت الاستعادة بنجاح.');
    } catch (err) { if (err.rollbackSnapshot) adminUi.lastRollbackSnapshot = err.rollbackSnapshot; renderAdminApp(); showToast(err.message + (err.completedBatches ? ' — طُبّقت دفعات جزئياً؛ نزّل نسخة التراجع وأعد معاينتها قبل المحاولة.' : ''), 'error'); }
    return;
  }
  if (e.target.closest('#cancelRestoreBtn')) { adminUi.backupRestorePreview = null; adminUi.backupRestoreRaw = null; renderAdminApp(); }
});

document.addEventListener('change', async (e) => {
  if (e.target.id === 'pdfIncludeDraftsChk') { adminUi.includeDraftsInPdf = e.target.checked; return; }
  if (e.target.id === 'pdfIncludeArchivedChk') { adminUi.includeArchivedInPdf = e.target.checked; return; }
  if (e.target.dataset.permAdmin && e.target.dataset.permKey) {
    try { await store.updateAdminAccount(e.target.dataset.permAdmin, { permissions: { [e.target.dataset.permKey]: e.target.checked } }); showToast('تم التحديث.'); }
    catch (err) { e.target.checked = !e.target.checked; showToast(err.message, 'error'); }
    return;
  }
  if (e.target.id === 'quizImportFileInput') {
    const file = e.target.files?.[0]; if (!file) return;
    const text = await file.text();
    adminUi.quizImportRaw = text;
    adminUi.quizImportPreview = validateQuizImport(text, { existingQuizzes: store.state.practiceQuizzes, byteLength: file.size, activeSemesterId: store.state.portalSettings.activeSemesterId });
    renderAdminApp();
    return;
  }
  if (e.target.id === 'semImportFileInput') {
    const file = e.target.files?.[0]; if (!file) return;
    const format = file.name.toLowerCase().endsWith('.csv') ? 'csv' : 'json';
    const text = await file.text();
    adminUi.seminarImportFormat = format;
    adminUi.seminarImportRaw = text;
    adminUi.seminarImportPreview = validateSeminarImport(text, { format, targetSubjectId: adminUi.selectedSemCourse, existingGroups: store.state.seminars, activeSemesterId: store.state.portalSettings.activeSemesterId, byteLength: file.size });
    renderAdminApp();
    return;
  }
  if (e.target.id === 'restoreBackupInput') {
    const file = e.target.files?.[0]; if (!file) return;
    const text = await file.text();
    adminUi.backupRestoreRaw = text;
    try { adminUi.backupRestorePreview = store.previewRestore(text); } catch (err) { adminUi.backupRestorePreview = { ok: false, errors: [err.message] }; }
    renderAdminApp();
  }
});

async function handleInlineSeminarSave(form) {
  const fd = new FormData(form);
  const v = Object.fromEntries(fd.entries());
  const members = [v.member1, v.member2, v.member3, v.member4].map(x => String(x || '').trim()).filter(Boolean);
  if (!members.length) {
    showToast('يرجى إدخال اسم طالب واحد على الأقل في الكروب.', 'error');
    return;
  }
  const scheduledDateISO = v.datetime ? baghdadLocalInputToISO(v.datetime) : null;
  const status = (scheduledDateISO && v.status === 'unscheduled') ? 'scheduled' : (v.status || 'unscheduled');
  const attachments = v.attUrl ? [{ title: 'ملف العرض / التقرير', url: v.attUrl }] : [];
  try {
    const saved = await store.saveSeminarGroup({
      id: v.id || '',
      subjectId: v.subjectId || adminUi.selectedSemCourse,
      groupNumber: Number(v.groupNumber) || adminUi.selectedGroupNumber,
      turnOrder: Number(v.turnOrder) || Number(v.groupNumber) || adminUi.selectedGroupNumber,
      topic: v.topic || '',
      topicSource: v.topicSource || 'instructor_assigned',
      notes: v.notes || '',
      members,
      scheduledDateISO,
      status,
      publishStatus: v.publishStatus || 'draft',
      attachments
    });
    showToast(saved.publishStatus === 'draft'
      ? `تم حفظ كروب #${saved.groupNumber} كمسودة بانتظار اعتماد النشر.`
      : `تم حفظ كروب #${saved.groupNumber} بنجاح.`);
  } catch (err) {
    showToast(err.message || 'تعذر حفظ الكروب.', 'error');
  }
}

document.addEventListener('submit', async (e) => {
  const form = e.target;
  const formId = form?.getAttribute?.('id') || '';
  e.preventDefault();
  if (formId === 'inlineSeminarForm') {
    await handleInlineSeminarSave(form);
    return;
  }
  const fd = new FormData(form);
  const v = Object.fromEntries(fd.entries());
  try {
    if (formId === 'firebaseLoginForm') { await store.login({ email: v.email, password: v.password }); showToast('تم تسجيل الدخول.'); }
    else if (formId === 'postponeSeminarForm') {
      const g = store.state.seminars.find(x => x.id === v.id);
      await store.saveSeminarGroup({ ...g, status: 'postponed', scheduledDateISO: v.newDatetime ? baghdadLocalInputToISO(v.newDatetime) : null, postponementReason: v.reason });
      closeModal(); showToast('تم التأجيل.');
    }
    else if (formId === 'courseForm') { await store.saveCourse(v); closeModal(); showToast('تم الحفظ.'); }
    else if (formId === 'materialForm') { await store.saveMaterial(v); closeModal(); showToast('تم الحفظ.'); }
    else if (formId === 'mathHwForm') {
      const nextAtts = [...(adminUi.mathModalAttachments || [])];
      const pendingUrl = document.getElementById('mathNewAttUrl')?.value?.trim() || '';
      if (pendingUrl) {
        const cleanPending = sanitizeUrl(pendingUrl);
        if (!cleanPending) throw new Error('رابط المرفق الجديد غير صالح.');
        nextAtts.push({
          id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          title: (document.getElementById('mathNewAttTitle')?.value || '').trim() || 'مرفق الواجب',
          url: cleanPending,
          type: document.getElementById('mathNewAttType')?.value || (cleanPending.includes('drive.google.com') ? 'drive' : 'link')
        });
      }
      await store.saveMathHomework({ ...v, attachments: nextAtts });
      adminUi.mathModalAttachments = [];
      closeModal();
      showToast('تم حفظ الواجب مع الحفاظ على المرفقات المعتمدة.');
    }
    else if (formId === 'announcementForm') { await store.saveAnnouncement({ ...v, pinned: fd.get('pinned') === 'on' }); closeModal(); showToast('تم الحفظ.'); }
    else if (formId === 'examForm') { await store.saveExamAnnouncement({ ...v, dateISO: v.datetime ? baghdadLocalInputToISO(v.datetime) : null }); closeModal(); showToast('تم الحفظ.'); }
    else if (formId === 'postponeExamForm') {
      const ex = store.state.examAnnouncements.find(x => x.id === v.id);
      await store.saveExamAnnouncement({ ...ex, status: 'postponed', dateISO: v.newDatetime ? baghdadLocalInputToISO(v.newDatetime) : null, postponementReason: v.reason });
      closeModal(); showToast('تم التأجيل.');
    }
    else if (formId === 'manualQuizForm') {
      await store.savePracticeQuiz({
        schemaVersion: 'quiz.v1', id: v.id, subjectId: v.subjectId, title: v.title, answerVisibility: 'after_submit',
        questions: [{ id: 'q1', type: 'single_choice', prompt: v.q1Prompt, options: [{ id: 'a', text: v.q1OptA }, { id: 'b', text: v.q1OptB }], correctOptionId: v.q1Correct, points: Number(v.q1Points) || 2 }]
      });
      closeModal(); showToast('تم إنشاء الاختبار كمسودة.');
    }
    else if (formId === 'scheduleSlotForm') { await store.saveScheduleSlot(v); closeModal(); showToast('تم تعديل الجدول.'); }
    else if (formId === 'manualTaskForm') { await store.saveManualTask(v); closeModal(); showToast('تمت الإضافة.'); }
    else if (formId === 'newSemesterForm') { await store.startNewSemester({ ...v, copySchedule: fd.get('copySchedule') === 'on' }); closeModal(); showToast('تم تفعيل الفصل الجديد.'); }
    else if (formId === 'portalSettingsForm') { await store.updatePortalSettings({ ...v, allowOpenKeyClientQuizzes: fd.get('allowOpenKeyClientQuizzes') === 'on' }); showToast('تم حفظ الإعدادات.'); }
  } catch (err) { showToast(err.message || 'تعذر الحفظ.', 'error'); }
});

// Keyboard Escape + Focus Trap inside Mobile Drawer
document.addEventListener('keydown', (e) => {
  if (!adminUi.mobileSidebarOpen) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    setMobileDrawerOpen(false);
    return;
  }
  if (e.key === 'Tab') {
    const drawer = document.getElementById('adminSidebarDrawer');
    if (!drawer) return;
    const focusables = [...drawer.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])')];
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }
});

// Defeat bfcache restoration after logout / back navigation
window.addEventListener('pageshow', (e) => {
  if (e.persisted || !store.currentAdmin) {
    store.recheckSession().then(() => renderAdminApp());
  }
});

initChrome();
store.subscribe(() => {
  const isNowLoggedIn = Boolean(store.authChecked && store.currentAdmin);
  if (wasLoggedIn && !isNowLoggedIn) {
    resetAdminUiAfterLogout({ replaceHistory: true });
  }
  wasLoggedIn = isNowLoggedIn;
  renderAdminApp();
});
store.init({ isAdminSurface: true }).then(() => {
  wasLoggedIn = Boolean(store.authChecked && store.currentAdmin);
  renderAdminApp();
}).catch(err => {
  document.getElementById('adminRoot').innerHTML = `<div class="container" style="padding-block:32px;"><div class="callout callout-danger">${escapeHtml(err.message)}</div></div>`;
});
