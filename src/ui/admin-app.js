import {
  DAYS_AR,
  EXAM_STATUSES,
  EXAM_TYPES,
  MATERIAL_CATEGORIES,
  MAX_SEMINAR_MEMBERS,
  PUBLISH_STATUSES,
  SEMINAR_STATUSES,
  TOPIC_SOURCES,
  TRASH_RETENTION_DAYS
} from '../core/constants.js';
import {
  hasPermission,
  PERMISSION_KEYS,
  PERMISSION_LABELS_AR,
  ROLE_LABELS_AR,
  ROLES
} from '../core/rbac.js';
import { escapeHtml, validateUploadFile } from '../core/sanitize.js';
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

const adminUi = {
  tab: 'overview',
  mobileSidebarOpen: false,
  quizImportPreview: null,
  quizImportRaw: null,
  seminarImportPreview: null,
  seminarImportRaw: null,
  seminarImportFormat: 'json',
  seminarImportSubject: 'PF101',
  backupRestorePreview: null,
  backupRestoreRaw: null,
  includeDraftsInPdf: false,
  includeArchivedInPdf: false
};

const NAV_GROUPS = [
  {
    label: 'التشغيل اليومي',
    items: [
      { id: 'overview', label: 'نظرة عامة', ic: 'home' },
      { id: 'courses', label: 'المواد والمدرسون', ic: 'book', perm: 'manageContent' },
      { id: 'materials', label: 'المحاضرات والملفات', ic: 'file', perm: 'manageContent' },
      { id: 'math', label: 'واجبات الرياضيات', ic: 'sigma', perm: 'manageMath' },
      { id: 'announcements', label: 'التبليغات', ic: 'megaphone', perm: 'manageContent' },
      { id: 'exams', label: 'الكوزات والامتحانات', ic: 'calendar', perm: 'manageExams' },
      { id: 'quizzes', label: 'الاختبارات التدريبية', ic: 'clipboard', perm: 'manageQuizzes' },
      { id: 'seminars', label: 'السمنرات والمجموعات', ic: 'users', perm: 'manageSeminars' }
    ]
  },
  {
    label: 'التنظيم والمتابعة',
    items: [
      { id: 'schedule', label: 'الجدول الدراسي (B)', ic: 'clock' },
      { id: 'tasks', label: 'مهام الإدارة', ic: 'list', perm: 'manageTasks' },
      { id: 'trash', label: 'سلة المحذوفات', ic: 'trash' },
      { id: 'activity', label: 'سجل النشاط', ic: 'eye' }
    ]
  },
  {
    label: 'صلاحيات المالك (محسن)',
    items: [
      { id: 'archive', label: 'أرشيف الفصول', ic: 'archive', ownerOnly: true },
      { id: 'accounts', label: 'الحسابات والصلاحيات', ic: 'key', ownerOnly: true },
      { id: 'settings', label: 'إعدادات البوابة', ic: 'settings', ownerOnly: true },
      { id: 'backup', label: 'النسخ الاحتياطي والاستعادة', ic: 'database', ownerOnly: true }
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
  const saved = (() => { try { return localStorage.getItem(THEME_KEY); } catch { return null; } })();
  applyTheme(saved || 'light');
  document.getElementById('themeToggleBtn')?.addEventListener('click', () => {
    applyTheme(document.documentElement.classList.contains('dark') ? 'light' : 'dark');
  });
  const backBtn = document.getElementById('backToPortalBtn');
  if (backBtn) backBtn.innerHTML = `${icon('chevronRight', 15)}<span>بوابة الطلبة</span>`;
  const logoutBtn = document.getElementById('adminLogoutBtn');
  if (logoutBtn) logoutBtn.innerHTML = `${icon('logout', 15)}<span>تسجيل الخروج</span>`;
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
// LOGIN VIEW (Admin-Only — No Student Registration!)
// ============================================================================
function renderLoginScreen() {
  const isFirebase = store.mode === 'firebase';
  return `
    <div class="container" style="max-width:540px; padding-block:36px;">
      <section class="card card-pad stack">
        <div class="row-wrap">
          <span class="badge badge-accent">${icon('shield', 14)} دخول الإدارة فقط</span>
          <span class="badge">${isFirebase ? 'متصل بـ Firebase Auth' : 'وضع المعاينة المحلي (Firebase غير مهيأ بعد)'}</span>
        </div>
        <div>
          <h1 style="margin:0; font-size:1.3rem;">تسجيل دخول إدارة شعبة B</h1>
          <p class="field-hint" style="margin:6px 0 0;">هذه اللوحة محصورة بحسابات الإدارة الثلاثة فقط (محسن — المالك، ممثل الشعبة، ومساعد الممثل). الطلبة يتصفحون البوابة مباشرة دون حسابات.</p>
        </div>

        ${isFirebase ? `
          <form id="firebaseLoginForm" class="stack-sm">
            <div class="field">
              <label for="loginEmail" class="field-label">البريد الإلكتروني الإداري</label>
              <input id="loginEmail" name="email" type="email" class="input" required autocomplete="username" dir="ltr" />
            </div>
            <div class="field">
              <label for="loginPassword" class="field-label">كلمة المرور</label>
              <input id="loginPassword" name="password" type="password" class="input" required autocomplete="current-password" dir="ltr" />
            </div>
            <button type="submit" class="btn btn-primary">تسجيل الدخول</button>
            <button type="button" id="resetPasswordBtn" class="btn btn-ghost btn-sm">نسيت كلمة المرور؟ إرسال رابط استعادة</button>
          </form>
        ` : `
          <div class="callout callout-warn">
            ${icon('alert', 17)}
            <div>
              <strong>تنبيه صريح حول بيئة التشغيل:</strong> ملف <code>config.js</code> لا يحتوي حالياً إعدادات مشروع Firebase. يمكنك اختبار جميع وظائف اللوحة وصلاحيات الأدوار الثلاثة في <strong>وضع المعاينة المحلي</strong> أدناه (تُحفظ التغييرات في متصفحك فقط ولا تدّعي الربط السحابي قبل تفعيل Firebase).
            </div>
          </div>

          <div class="stack-sm">
            <div class="field-label">اختر حساباً إدارياً لتجربة الصلاحيات:</div>
            ${store.state.admins.map(adm => `
              <button type="button" data-local-login="${escapeHtml(adm.id)}" class="card card-pad row-between" style="cursor:pointer; text-align:right; width:100%; background:var(--surface-2);">
                <div>
                  <div style="font-weight:600;">${escapeHtml(adm.displayName)} — <span class="badge badge-accent">${escapeHtml(ROLE_LABELS_AR[adm.role] || adm.role)}</span></div>
                  <div class="field-hint mono ltr-inline">${escapeHtml(adm.email)}</div>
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
// 15 ADMIN SECTIONS RENDERERS
// ============================================================================
function renderOverviewTab(st, admin) {
  const activeSem = st.portalSettings.activeSemesterId;
  const tasks = getAllAdminTasks(st);
  const draftMats = st.materials.filter(m => !m.deletedAt && m.semesterId === activeSem && m.status === 'draft').length;
  const draftMath = st.mathHomeworks.filter(h => !h.deletedAt && h.semesterId === activeSem && h.status === 'draft').length;
  const draftQuizzes = st.practiceQuizzes.filter(q => !q.deletedAt && q.semesterId === activeSem && q.status === 'draft').length;
  const upcomingExams = st.examAnnouncements.filter(e => !e.deletedAt && e.semesterId === activeSem && ['upcoming', 'postponed'].includes(e.status));

  return `
    <div class="stack-lg">
      <div class="row-between">
        <div>
          <h1 style="margin:0; font-size:1.3rem;">نظرة عامة — إدارة شعبة B</h1>
          <p class="field-hint" style="margin:4px 0 0;">الفصل النشط: ${escapeHtml(st.portalSettings.academicYear)} — ${escapeHtml(st.portalSettings.semesterName)} · إحصاءات حقيقية من البيانات فقط (بلا أرقام زوار مختلقة).</p>
        </div>
        <span class="badge badge-accent">${escapeHtml(admin.displayName)} · ${escapeHtml(ROLE_LABELS_AR[admin.role])}</span>
      </div>

      ${store.mode === 'local_preview' ? `
        <div class="callout callout-warn">
          ${icon('alert', 16)}
          <span>وضع المعاينة المحلي نشط (Firebase غير مربوط في <code>config.js</code>). راجع ملف <code>docs/FIREBASE_SETUP.md</code> لربط الإنتاج.</span>
        </div>
      ` : ''}

      <div class="grid grid-3">
        <div class="card card-pad">
          <div class="field-hint">نواقص ومهام تلقائية مفتوحة</div>
          <div class="mono" style="font-size:1.6rem; font-weight:600; color:var(--warn); margin-top:4px;">${tasks.auto.length}</div>
          <div class="field-hint">+ ${tasks.manual.filter(t => t.status !== 'done').length} مهام يدوية مفتوحة</div>
        </div>
        <div class="card card-pad">
          <div class="field-hint">المسودات بانتظار المراجعة والنشر</div>
          <div class="mono" style="font-size:1.6rem; font-weight:600; margin-top:4px;">${draftMats + draftMath + draftQuizzes}</div>
          <div class="field-hint">ملفات: ${draftMats} · رياضيات: ${draftMath} · اختبارات: ${draftQuizzes}</div>
        </div>
        <div class="card card-pad">
          <div class="field-hint">المحتوى المنشور في الفصل النشط</div>
          <div class="mono" style="font-size:1.6rem; font-weight:600; color:var(--accent); margin-top:4px;">${st.materials.filter(m => m.semesterId === activeSem && m.status === 'published').length}</div>
          <div class="field-hint">واجبات رياضيات: ${st.mathHomeworks.filter(h => h.semesterId === activeSem).length} · سمنرات: ${st.seminars.filter(s => s.semesterId === activeSem).length}</div>
        </div>
      </div>

      <div class="grid grid-2">
        <section class="card card-pad stack-sm">
          <div class="panel-head">
            <h2 class="panel-title">${icon('alert', 17)} أبرز نواقص المحتوى التلقائية</h2>
            <button type="button" class="btn btn-sm btn-ghost" data-admin-tab="tasks">كل المهام</button>
          </div>
          ${tasks.auto.length ? tasks.auto.slice(0, 6).map(t => `
            <div class="row-between" style="padding:10px 12px; border-radius:var(--radius-sm); background:var(--surface-2); border:1px solid var(--border);">
              <div>
                <div style="font-size:0.88rem; font-weight:500;">${escapeHtml(t.title)}</div>
                <div class="field-hint">${escapeHtml(t.description)}</div>
              </div>
              <button type="button" class="btn btn-sm" data-admin-tab="${escapeHtml(t.targetTab)}">معالجة</button>
            </div>
          `).join('') : '<div class="callout callout-ok">لا توجد نواقص محتوى مفتوحة حالياً.</div>'}
        </section>

        <section class="card card-pad stack-sm">
          <div class="panel-head">
            <h2 class="panel-title">${icon('eye', 17)} آخر التحديثات الإدارية</h2>
            <button type="button" class="btn btn-sm btn-ghost" data-admin-tab="activity">سجل النشاط</button>
          </div>
          ${st.activityLog.slice(0, 6).map(l => `
            <div style="padding:10px 12px; border-radius:var(--radius-sm); background:var(--surface-2); border:1px solid var(--border);">
              <div class="row-between">
                <strong style="font-size:0.85rem;">${escapeHtml(l.actorName)} · <span style="color:var(--accent);">${escapeHtml(l.action)}</span></strong>
                <span class="mono field-hint" style="font-size:0.74rem;">${escapeHtml(formatBaghdadDateTime(l.timestampISO, { includeWeekday: false }))}</span>
              </div>
              <div class="field-hint wrap-anywhere">${escapeHtml(l.details)}</div>
            </div>
          `).join('')}
        </section>
      </div>

      ${upcomingExams.length ? `
        <section class="card card-pad stack-sm">
          <h2 class="panel-title">${icon('calendar', 17)} المواعيد القريبة (${upcomingExams.length})</h2>
          ${upcomingExams.slice(0, 4).map(e => `<div class="row-between"><span><strong>${escapeHtml(e.title)}</strong> (${escapeHtml(e.subjectId)})</span><span class="badge">${escapeHtml(e.dateISO ? formatBaghdadDateTime(e.dateISO) : 'الموعد الجديد لم يُحدد بعد')}</span></div>`).join('')}
        </section>
      ` : ''}
    </div>
  `;
}

function renderCoursesTab(st) {
  return `
    <div class="stack">
      <div>
        <h1 style="margin:0; font-size:1.3rem;">المواد والمدرسون (${st.courses.length})</h1>
        <p class="field-hint" style="margin:4px 0 0;">تعديل وصف المادة واسم المدرس والروابط والترتيب مع حماية المعرّفات الثابتة (<code>PF101..EN101</code>) لعدم كسر الملفات والاختبارات والسمنرات المرتبطة.</p>
      </div>
      <div class="grid grid-2">
        ${st.courses.slice().sort((a, b) => (a.order || 0) - (b.order || 0)).map(c => `
          <article class="card card-pad stack-sm">
            <div class="row-between">
              <span class="badge mono" style="border-color:${escapeHtml(c.accent)}40; background:${escapeHtml(c.accentSoft)}; color:var(--ink);">${escapeHtml(c.code)} · ترتيب ${escapeHtml(c.order)}</span>
              <button type="button" class="btn btn-sm" data-edit-course="${escapeHtml(c.id)}">${icon('edit', 14)}<span>تعديل</span></button>
            </div>
            <div>
              <h2 style="margin:0; font-size:1rem;">${escapeHtml(c.nameAr)} <span class="field-hint ltr-inline">(${escapeHtml(c.nameEn)})</span></h2>
              <div class="field-hint">التدريسي: <strong>${escapeHtml(c.instructor)}</strong></div>
              <p style="margin:6px 0 0; font-size:0.85rem; color:var(--ink-secondary);">${escapeHtml(c.description)}</p>
            </div>
            ${c.sourceNotes ? `<div class="callout">${icon('alert', 15)}<span>${escapeHtml(c.sourceNotes)}</span></div>` : ''}
            <a href="${escapeHtml(c.driveFolderUrl)}" target="_blank" rel="noopener noreferrer" class="field-hint mono" style="color:var(--accent);">${escapeHtml(c.driveFolderUrl)}</a>
          </article>
        `).join('')}
      </div>
    </div>
  `;
}

function renderMaterialsTab(st) {
  const activeSem = st.portalSettings.activeSemesterId;
  const rows = st.materials.filter(m => !m.deletedAt && m.semesterId === activeSem).sort((a, b) => a.subjectId.localeCompare(b.subjectId) || (a.orderIndex || 0) - (b.orderIndex || 0));

  return `
    <div class="stack">
      <div class="row-between">
        <div>
          <h1 style="margin:0; font-size:1.3rem;">المحاضرات والملفات (${rows.length})</h1>
          <p class="field-hint" style="margin:4px 0 0;">إدارة روابط Google Drive والمرفقات، التصنيف، الترتيب، حالة النشر، وملاحظات وصول الطلبة (الروابط يدوية ولا تدّعي مزامنة Drive تلقائية).</p>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="addMaterialBtn">${icon('plus', 15)}<span>إضافة محاضرة / ملف</span></button>
      </div>

      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>المادة</th>
              <th>العنوان والمصدر</th>
              <th>التصنيف</th>
              <th>الحالة</th>
              <th>وصول الطالب (Drive)</th>
              <th>إجراءات</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map(m => `
              <tr>
                <td class="mono">${escapeHtml(m.subjectId)}</td>
                <td>
                  <strong>${escapeHtml(m.title)}</strong>
                  <div class="field-hint">${escapeHtml(m.sourceLabel || '')}</div>
                </td>
                <td><span class="badge">${escapeHtml(MATERIAL_CATEGORIES[m.category] || m.category)}</span></td>
                <td><span class="badge ${m.status === 'published' ? 'badge-ok' : 'badge-warn'}">${escapeHtml(PUBLISH_STATUSES[m.status] || m.status)}</span></td>
                <td>
                  ${m.accessVerifiedPublic === true ? '<span class="badge badge-ok">متاح بدون تسجيل دخول</span>'
                    : (m.accessVerifiedPublic === false ? '<span class="badge badge-danger">محجوب — يحتاج مراجعة</span>' : '<span class="badge">لم يُفحص بعد</span>')}
                </td>
                <td>
                  <div class="row-wrap">
                    <button type="button" class="btn btn-sm" data-edit-mat="${escapeHtml(m.id)}">تعديل</button>
                    <button type="button" class="btn btn-sm btn-danger" data-del-mat="${escapeHtml(m.id)}">حذف</button>
                  </div>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderMathTab(st) {
  const activeSem = st.portalSettings.activeSemesterId;
  const hws = st.mathHomeworks.filter(h => !h.deletedAt && h.semesterId === activeSem).sort((a, b) => (a.orderIndex || a.number) - (b.orderIndex || b.number));

  return `
    <div class="stack">
      <div class="row-between">
        <div>
          <h1 style="margin:0; font-size:1.3rem;">دفتر واجبات الرياضيات 1 — MT101 (${hws.length})</h1>
          <p class="field-hint" style="margin:4px 0 0;">إدارة الأسئلة والحلول بخطوات واضحة مع دعم معادلات LaTeX وصور السبورة وتصدير الدفتر المجمّع (PDF عربي بفهرس وترقيم صفحات).</p>
        </div>
        <div class="row-wrap">
          <button type="button" class="btn btn-sm" id="adminExportMathPdfBtn">${icon('printer', 15)}<span>معاينة وتصدير PDF المجمّع</span></button>
          <button type="button" class="btn btn-primary btn-sm" id="addMathHwBtn">${icon('plus', 15)}<span>إضافة واجب رياضيات</span></button>
        </div>
      </div>

      <div class="card card-pad row-wrap">
        <label class="row-wrap" style="font-size:0.84rem; cursor:pointer;">
          <input type="checkbox" id="pdfIncludeDraftsChk" ${adminUi.includeDraftsInPdf ? 'checked' : ''} />
          <span>تضمين المسودات في ملف PDF (تُستبعد افتراضياً)</span>
        </label>
        <label class="row-wrap" style="font-size:0.84rem; cursor:pointer;">
          <input type="checkbox" id="pdfIncludeArchivedChk" ${adminUi.includeArchivedInPdf ? 'checked' : ''} />
          <span>تضمين المؤرشف في ملف PDF (يُستبعد افتراضياً)</span>
        </label>
      </div>

      <div class="stack-sm">
        ${hws.map(hw => `
          <article class="card card-pad stack-sm">
            <div class="row-between">
              <div class="row-wrap">
                <span class="badge badge-accent mono">واجب #${escapeHtml(hw.number)} (ترتيب ${escapeHtml(hw.orderIndex)})</span>
                <span class="badge ${hw.status === 'published' ? 'badge-ok' : 'badge-warn'}">${escapeHtml(PUBLISH_STATUSES[hw.status] || hw.status)}</span>
                <span class="badge ${hw.solutionStatus === 'complete' ? 'badge-ok' : 'badge-warn'}">${hw.solutionStatus === 'complete' ? 'الحل مكتمل' : 'الحل ناقص'}</span>
                <span class="mono field-hint">${escapeHtml(hw.date || 'بلا تاريخ')}</span>
              </div>
              <div class="row-wrap">
                <button type="button" class="btn btn-sm" data-export-one-hw="${escapeHtml(hw.id)}">PDF فردي</button>
                <button type="button" class="btn btn-sm" data-edit-hw="${escapeHtml(hw.id)}">تعديل</button>
                <button type="button" class="btn btn-sm btn-danger" data-del-hw="${escapeHtml(hw.id)}">حذف</button>
              </div>
            </div>
            <h2 style="margin:0; font-size:1rem;">${escapeHtml(hw.title)}</h2>
            <div class="math-q-box">${renderMathSafeHtml(hw.questionsText)}</div>
            <div class="field-hint">عدد خطوات الحل: <strong class="mono">${(hw.solutionSteps || []).length}</strong> · المرفقات: <strong class="mono">${(hw.attachments || []).length}</strong></div>
          </article>
        `).join('')}
      </div>
    </div>
  `;
}

function renderAnnouncementsTab(st) {
  const activeSem = st.portalSettings.activeSemesterId;
  const rows = st.announcements.filter(a => !a.deletedAt && a.semesterId === activeSem);

  return `
    <div class="stack">
      <div class="row-between">
        <div>
          <h1 style="margin:0; font-size:1.3rem;">التبليغات (${rows.length})</h1>
          <p class="field-hint" style="margin:4px 0 0;">نشر تبليغات لشعبة B عامة أو مرتبطة بإحدى المواد الست، مع التثبيت والأرشفة.</p>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="addAnnouncementBtn">${icon('plus', 15)}<span>تبليغ جديد</span></button>
      </div>
      <div class="stack-sm">
        ${rows.map(a => `
          <article class="card card-pad row-between">
            <div class="stack-sm" style="gap:4px;">
              <div class="row-wrap">
                ${a.pinned ? '<span class="badge badge-accent">مثبت</span>' : ''}
                <span class="badge">${escapeHtml(a.subjectId || 'عام — شعبة B')}</span>
                <span class="badge ${a.status === 'published' ? 'badge-ok' : 'badge-warn'}">${escapeHtml(PUBLISH_STATUSES[a.status] || a.status)}</span>
              </div>
              <strong>${escapeHtml(a.title)}</strong>
              <p class="field-hint" style="margin:0;">${escapeHtml(a.body)}</p>
            </div>
            <div class="row-wrap">
              <button type="button" class="btn btn-sm" data-edit-ann="${escapeHtml(a.id)}">تعديل</button>
              <button type="button" class="btn btn-sm btn-danger" data-del-ann="${escapeHtml(a.id)}">حذف</button>
            </div>
          </article>
        `).join('')}
      </div>
    </div>
  `;
}

function renderExamsTab(st) {
  const activeSem = st.portalSettings.activeSemesterId;
  const rows = st.examAnnouncements.filter(e => !e.deletedAt && e.semesterId === activeSem);

  return `
    <div class="stack">
      <div class="row-between">
        <div>
          <h1 style="margin:0; font-size:1.3rem;">إعلانات الكوزات والامتحانات (${rows.length})</h1>
          <p class="field-hint" style="margin:4px 0 0;">إعلانات المواعيد الرسمية بتوقيت بغداد مع دعم التأجيل (بحفظ الموعد السابق) والإلغاء وروابط المراجعة.</p>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="addExamBtn">${icon('plus', 15)}<span>إضافة إعلان موعد</span></button>
      </div>
      ${rows.length ? `
        <div class="stack-sm">
          ${rows.map(ex => `
            <article class="card card-pad row-between">
              <div class="stack-sm" style="gap:4px;">
                <div class="row-wrap">
                  <span class="badge mono">${escapeHtml(ex.subjectId)}</span>
                  <span class="badge">${escapeHtml(EXAM_TYPES[ex.type] || ex.type)}</span>
                  <span class="badge ${ex.status === 'cancelled' ? 'badge-danger' : (ex.status === 'postponed' ? 'badge-warn' : 'badge-accent')}">${escapeHtml(EXAM_STATUSES[ex.status] || ex.status)}</span>
                </div>
                <strong>${escapeHtml(ex.title)}</strong>
                <div class="field-hint">
                  الموعد: ${escapeHtml(ex.dateISO ? formatBaghdadDateTime(ex.dateISO) : (ex.status === 'postponed' ? 'الموعد الجديد لم يُحدد بعد' : 'غير محدد'))}
                  ${ex.previousDateISO ? ` · السابق: ${escapeHtml(formatBaghdadDateTime(ex.previousDateISO))}` : ''}
                </div>
              </div>
              <div class="row-wrap">
                <button type="button" class="btn btn-sm" data-postpone-exam="${escapeHtml(ex.id)}">تأجيل</button>
                <button type="button" class="btn btn-sm" data-edit-exam="${escapeHtml(ex.id)}">تعديل</button>
                <button type="button" class="btn btn-sm btn-danger" data-del-exam="${escapeHtml(ex.id)}">حذف</button>
              </div>
            </article>
          `).join('')}
        </div>
      ` : '<div class="empty-state"><h3>لا توجد إعلانات كوزات أو امتحانات مسجلة بعد</h3><p>أضف أول موعد كوز أو امتحان لشعبة B من الزر أعلاه.</p></div>'}
    </div>
  `;
}

function renderQuizzesTab(st, admin) {
  const activeSem = st.portalSettings.activeSemesterId;
  const rows = st.practiceQuizzes.filter(q => !q.deletedAt && q.semesterId === activeSem);
  const canPublish = hasPermission(admin, 'importAndPublish');
  const prev = adminUi.quizImportPreview;

  return `
    <div class="stack-lg">
      <div class="row-between">
        <div>
          <h1 style="margin:0; font-size:1.3rem;">الاختبارات التدريبية والاستيراد من JSON (${rows.length})</h1>
          <p class="field-hint" style="margin:4px 0 0;">ارفع ملف JSON جاهز (<code>quiz.v1</code>) لمعاينته وإنشائه كمسودة ثم نشره بضغطة، أو أنشئ اختباراً يدوياً.</p>
        </div>
        <div class="row-wrap">
          <button type="button" class="btn btn-primary btn-sm" id="addManualQuizBtn">${icon('plus', 15)}<span>محرّر اختبار يدوي</span></button>
        </div>
      </div>

      <!-- Downloadable Templates & Authoring Guide -->
      <section class="card card-pad stack-sm">
        <div class="row-between">
          <h2 class="panel-title">${icon('upload', 17)} استيراد اختبار من ملف JSON (<code>quiz.v1</code>)</h2>
          <div class="row-wrap">
            <a href="templates/quiz-template.v1.json" download class="btn btn-sm">${icon('download', 14)}<span>قالب فارغ</span></a>
            <a href="templates/quiz-example.v1.json" download class="btn btn-sm">${icon('download', 14)}<span>مثال جاهز</span></a>
            <a href="templates/quiz-authoring-guide.md" target="_blank" class="btn btn-sm">${icon('book', 14)}<span>تعليمات الإعداد للمساعد</span></a>
          </div>
        </div>
        <div class="field">
          <label for="quizImportFileInput" class="field-label">اختر ملف JSON (الحد الأقصى 512 كيلوبايت و 150 سؤالاً — يُرفض JS/HTML تلقائياً)</label>
          <input id="quizImportFileInput" type="file" accept=".json,application/json" class="input" />
        </div>

        ${prev ? `
          <div class="card card-pad stack-sm" style="background:var(--surface-2);">
            ${prev.ok ? `
              <div class="callout callout-ok">${icon('check', 16)}<span>الملف صالح تماماً! المادة: <strong>${escapeHtml(prev.summary.subjectId)}</strong> · عدد الأسئلة: <strong class="mono">${prev.summary.questionCount}</strong> · مجموع الدرجات: <strong class="mono">${prev.summary.totalPoints}</strong></span></div>
              ${prev.warnings.map(w => `<div class="callout callout-warn">${icon('alert', 15)}<span>${escapeHtml(w.message)}</span></div>`).join('')}
              <div class="row-wrap">
                ${prev.existingMatch ? `
                  <button type="button" class="btn btn-primary btn-sm" data-commit-quiz-import="upsert">تحديث الاختبار الموجود (${escapeHtml(prev.summary.id)}) كمسودة</button>
                  <button type="button" class="btn btn-sm" data-commit-quiz-import="create_new">إنشاء اختبار جديد بمعرّف مستقل</button>
                ` : `
                  <button type="button" class="btn btn-primary btn-sm" data-commit-quiz-import="upsert">حفظ كمسودة جاهزة للمراجعة</button>
                `}
                <button type="button" class="btn btn-ghost btn-sm" id="cancelQuizImportBtn">إلغاء المعاينة</button>
              </div>
            ` : `
              <div class="callout callout-danger">
                ${icon('alert', 17)}
                <div>
                  <strong>فشل التحقق — لم يتم حفظ أي بيانات جزئية:</strong>
                  <ul style="margin:6px 0 0; padding-right:18px;">
                    ${prev.errors.map(e => `<li><code>${escapeHtml(e.path)}</code>: ${escapeHtml(e.message)}</li>`).join('')}
                  </ul>
                </div>
              </div>
            `}
          </div>
        ` : ''}
      </section>

      <!-- Existing Practice Quizzes List -->
      <section class="stack-sm">
        <h2 class="panel-title">قائمة الاختبارات التدريبية (${rows.length})</h2>
        ${rows.length ? rows.map(q => `
          <article class="card card-pad row-between">
            <div class="stack-sm" style="gap:4px;">
              <div class="row-wrap">
                <span class="badge mono">${escapeHtml(q.subjectId)}</span>
                <span class="badge mono">${escapeHtml(q.id)}</span>
                <span class="badge ${q.status === 'published' ? 'badge-ok' : 'badge-warn'}">${escapeHtml(PUBLISH_STATUSES[q.status] || q.status)}</span>
                <span class="badge">${(q.questions || []).length} سؤال · ${escapeHtml(q.totalPoints)} درجة</span>
              </div>
              <strong>${escapeHtml(q.title)}</strong>
              <div class="field-hint">نمط الإجابات: <code>${escapeHtml(q.answerVisibility)}</code></div>
            </div>
            <div class="row-wrap">
              ${q.status === 'published'
                ? `<a href="index.html#quiz/${escapeHtml(q.id)}" target="_blank" class="btn btn-sm">معاينة كطالب</a>
                   <button type="button" class="btn btn-sm" data-quiz-status="${escapeHtml(q.id)}" data-next-status="draft">إرجاع لمسودة</button>`
                : (canPublish ? `<button type="button" class="btn btn-primary btn-sm" data-quiz-status="${escapeHtml(q.id)}" data-next-status="published">نشر للطلبة</button>` : '<span class="badge">بانتظار صلاحية النشر</span>')}
              <button type="button" class="btn btn-sm btn-danger" data-del-quiz="${escapeHtml(q.id)}">حذف</button>
            </div>
          </article>
        `).join('') : '<div class="empty-state"><h3>لا توجد اختبارات تدريبية بعد</h3><p>جرّب رفع ملف <code>templates/quiz-example.v1.json</code> أعلاه أو أنشئ اختباراً يدوياً.</p></div>'}
      </section>
    </div>
  `;
}

function renderSeminarsTab(st, admin) {
  const activeSem = st.portalSettings.activeSemesterId;
  const rows = st.seminars.filter(g => !g.deletedAt && g.semesterId === activeSem).sort((a, b) => a.subjectId.localeCompare(b.subjectId) || (a.turnOrder - b.turnOrder));
  const prev = adminUi.seminarImportPreview;
  const canImport = hasPermission(admin, 'importAndPublish');

  return `
    <div class="stack-lg">
      <div class="row-between">
        <div>
          <h1 style="margin:0; font-size:1.3rem;">السمنرات والمجموعات (${rows.length})</h1>
          <p class="field-hint" style="margin:4px 0 0;">حد أقصى صارم 4 طلاب في المجموعة، مجموعات مستقلة لكل مادة، منع تكرار الطالب في نفس المادة، واستيراد جماعي بـ JSON أو CSV.</p>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="addSeminarGroupBtn">${icon('plus', 15)}<span>إضافة مجموعة سمنار</span></button>
      </div>

      <!-- Bulk Import Card -->
      <section class="card card-pad stack-sm">
        <div class="row-between">
          <h2 class="panel-title">${icon('upload', 17)} استيراد مجموعات السمنرات دفعة واحدة (JSON / CSV)</h2>
          <div class="row-wrap">
            <a href="templates/seminars-template.v1.json" download class="btn btn-sm">${icon('download', 14)}<span>قالب JSON</span></a>
            <a href="templates/seminars-example.v1.json" download class="btn btn-sm">${icon('download', 14)}<span>مثال JSON</span></a>
            <a href="templates/seminars-template.v1.csv" download class="btn btn-sm">${icon('download', 14)}<span>قالب CSV</span></a>
          </div>
        </div>
        <div class="grid grid-2">
          <div class="field">
            <label for="semImportSubjectSelect" class="field-label">المادة المستهدفة للاستيراد (لمنع خلط المواد)</label>
            <select id="semImportSubjectSelect" class="select">
              ${st.courses.map(c => `<option value="${escapeHtml(c.id)}" ${adminUi.seminarImportSubject === c.id ? 'selected' : ''}>${escapeHtml(c.code)} — ${escapeHtml(c.nameAr)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="semImportFileInput" class="field-label">ملف الاستيراد (JSON أو CSV بترميز UTF-8)</label>
            <input id="semImportFileInput" type="file" accept=".json,.csv,application/json,text/csv" class="input" />
          </div>
        </div>

        ${prev ? `
          <div class="card card-pad stack-sm" style="background:var(--surface-2);">
            ${prev.ok ? `
              <div class="callout callout-ok">${icon('check', 16)}<span>المعاينة ناجحة لمادة <strong>${escapeHtml(prev.subjectId)}</strong>: سيُضاف <strong class="mono">${prev.summary.additionsCount}</strong> مجموعة جديدة، وسيُحدّث <strong class="mono">${prev.summary.updatesCount}</strong> مجموعة موجودة (دون تكرار).</span></div>
              ${prev.warnings.map(w => `<div class="callout callout-warn">${icon('alert', 15)}<span>${escapeHtml(w.message)}</span></div>`).join('')}
              <div class="row-wrap">
                ${canImport
                  ? `<button type="button" class="btn btn-primary btn-sm" id="commitSeminarImportBtn">اعتماد وحفظ جميع المجموعات (${prev.summary.total})</button>`
                  : '<span class="badge badge-warn">لا تملك صلاحية الاستيراد والنشر</span>'}
                <button type="button" class="btn btn-ghost btn-sm" id="cancelSeminarImportBtn">إلغاء المعاينة</button>
              </div>
            ` : `
              <div class="callout callout-danger">
                ${icon('alert', 17)}
                <div>
                  <strong>تم رفض الملف — لم تتغير أي بيانات حالية:</strong>
                  <ul style="margin:6px 0 0; padding-right:18px;">
                    ${prev.errors.map(e => `<li>${escapeHtml(e.message)}</li>`).join('')}
                  </ul>
                </div>
              </div>
            `}
          </div>
        ` : ''}
      </section>

      <!-- Existing Seminar Groups -->
      ${rows.length ? `
        <div class="stack-sm">
          ${rows.map(g => `
            <article class="card card-pad row-between">
              <div class="stack-sm" style="gap:4px;">
                <div class="row-wrap">
                  <span class="badge mono">${escapeHtml(g.subjectId)}</span>
                  <span class="badge badge-accent mono">مجموعة #${escapeHtml(g.groupNumber)} · الدور ${escapeHtml(g.turnOrder)}</span>
                  <span class="badge">${escapeHtml(SEMINAR_STATUSES[g.status] || g.status)}</span>
                  <span class="badge">${escapeHtml(TOPIC_SOURCES[g.topicSource] || g.topicSource)}</span>
                </div>
                <strong>${escapeHtml(g.topic || 'الموضوع غير محدد')}</strong>
                <div class="field-hint">الأعضاء (${g.members.length}/4): ${escapeHtml(g.members.join('، '))}</div>
                <div class="field-hint">الموعد: ${escapeHtml(g.scheduledDateISO ? formatBaghdadDateTime(g.scheduledDateISO) : 'غير محدد')} · المرفقات: ${(g.attachments || []).length}</div>
              </div>
              <div class="row-wrap">
                <button type="button" class="btn btn-sm" data-postpone-sem="${escapeHtml(g.id)}">تأجيل</button>
                <button type="button" class="btn btn-sm" data-edit-sem="${escapeHtml(g.id)}">تعديل</button>
                <button type="button" class="btn btn-sm btn-danger" data-del-sem="${escapeHtml(g.id)}">حذف</button>
              </div>
            </article>
          `).join('')}
        </div>
      ` : '<div class="empty-state"><h3>لا توجد مجموعات سمنار لشعبة B بعد</h3><p>مجلد د. قحطان يحتوي ملف شعبة A فقط ولم يُستورد هنا. أضف مجموعات شعبة B يدوياً أو عبر الاستيراد أعلاه.</p></div>'}
    </div>
  `;
}

function renderScheduleTab(st, admin) {
  const activeSem = st.portalSettings.activeSemesterId;
  const slots = st.schedule.filter(s => s.semesterId === activeSem).sort((a, b) => a.day - b.day || a.start.localeCompare(b.start));
  const canEdit = hasPermission(admin, 'editSchedule');

  return `
    <div class="stack">
      <div class="row-between">
        <div>
          <h1 style="margin:0; font-size:1.3rem;">جدول شعبة B (${slots.length} محاضرات)</h1>
          <p class="field-hint" style="margin:4px 0 0;">تم التحقق من تطابق الجدول بالكامل مع ملف <code>الجدول.pdf</code> والنسخة الأصلية للموقع. التعديل مقيّد بصلاحية <code>editSchedule</code> فقط عند اعتماد تغيير رسمي.</p>
        </div>
      </div>

      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>اليوم</th><th>الوقت</th><th>المادة</th><th>القاعة</th><th>إجراء</th></tr>
          </thead>
          <tbody>
            ${slots.map(s => {
              const c = st.courses.find(x => x.id === s.subjectId);
              return `
                <tr>
                  <td><strong>${DAYS_AR[s.day]}</strong></td>
                  <td class="mono">${escapeHtml(s.timeLabel)}</td>
                  <td><span class="mono">${escapeHtml(s.subjectId)}</span> — ${escapeHtml(c?.nameAr || '')}</td>
                  <td class="mono">${escapeHtml(s.room)}</td>
                  <td>${canEdit ? `<button type="button" class="btn btn-sm" data-edit-slot="${escapeHtml(s.id)}">تعديل مخوّل</button>` : '<span class="badge">قراءة فقط</span>'}</td>
                </tr>
              `;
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
    <div class="stack-lg">
      <div class="row-between">
        <div>
          <h1 style="margin:0; font-size:1.3rem;">مهام الإدارة (${auto.length + manual.filter(t => t.status !== 'done').length} مفتوحة)</h1>
          <p class="field-hint" style="margin:4px 0 0;">تجمع بين المهام اليدوية والمهام التلقائية لنواقص المحتوى (تُغلق تلقائياً فور معالجة النقص). لا تُعرض مؤشرات فحص روابط ناجحة ما لم يُنفّذ فحص فعلي.</p>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="addManualTaskBtn">${icon('plus', 15)}<span>إضافة مهمة يدوية</span></button>
      </div>

      <section class="stack-sm">
        <h2 class="panel-title">مهام تلقائية مكتشفة من البيانات (${auto.length})</h2>
        ${auto.length ? auto.map(t => `
          <div class="card card-pad row-between">
            <div>
              <div class="row-wrap"><span class="badge badge-warn">تلقائي</span><span class="badge mono">${escapeHtml(t.subjectId || 'عام')}</span></div>
              <strong style="display:block; margin-top:4px;">${escapeHtml(t.title)}</strong>
              <div class="field-hint">${escapeHtml(t.description)}</div>
            </div>
            <button type="button" class="btn btn-sm" data-admin-tab="${escapeHtml(t.targetTab)}">انتقال للإصلاح</button>
          </div>
        `).join('') : '<div class="callout callout-ok">لا توجد نواقص محتوى مكتشفة حالياً.</div>'}
      </section>

      <section class="stack-sm">
        <h2 class="panel-title">المهام اليدوية (${manual.length})</h2>
        ${manual.map(t => `
          <div class="card card-pad row-between">
            <div>
              <div class="row-wrap">
                <span class="badge ${t.status === 'done' ? 'badge-ok' : 'badge-accent'}">${t.status === 'done' ? 'مكتملة' : (t.status === 'in_progress' ? 'قيد التنفيذ' : 'مفتوحة')}</span>
                <span class="badge">${escapeHtml(ROLE_LABELS_AR[t.assigneeRole] || t.assigneeRole)}</span>
                <span class="badge">الأولوية: ${escapeHtml(t.priority)}</span>
              </div>
              <strong style="display:block; margin-top:4px; ${t.status === 'done' ? 'text-decoration:line-through; color:var(--ink-muted);' : ''}">${escapeHtml(t.title)}</strong>
              <div class="field-hint">${escapeHtml(t.description)}</div>
            </div>
            <div class="row-wrap">
              <button type="button" class="btn btn-sm" data-toggle-task-done="${escapeHtml(t.id)}">${t.status === 'done' ? 'إعادة فتح' : 'إغلاق كمكتملة'}</button>
              <button type="button" class="btn btn-sm btn-danger" data-del-task="${escapeHtml(t.id)}">حذف</button>
            </div>
          </div>
        `).join('')}
      </section>
    </div>
  `;
}

function renderTrashTab(st, admin) {
  const isOwner = admin.role === ROLES.OWNER;
  return `
    <div class="stack">
      <div>
        <h1 style="margin:0; font-size:1.3rem;">سلة المحذوفات (${st.trash.length})</h1>
        <p class="field-hint" style="margin:4px 0 0;">العناصر المحذوفة تبقى قابلة للاستعادة لمدة ${TRASH_RETENTION_DAYS} يوماً. الحذف النهائي محصور بمالك البوابة (محسن) فقط.</p>
      </div>
      ${st.trash.length ? st.trash.map(item => `
        <div class="card card-pad row-between">
          <div>
            <strong>${escapeHtml(item.title)}</strong>
            <div class="field-hint">النوع: <code>${escapeHtml(item.collectionKey)}</code> · حُذف بواسطة ${escapeHtml(item.deletedBy)} بتاريخ ${escapeHtml(formatBaghdadDateTime(item.deletedAt))}</div>
          </div>
          <div class="row-wrap">
            <button type="button" class="btn btn-sm btn-primary" data-restore-trash="${escapeHtml(item.trashId)}">استعادة</button>
            ${isOwner ? `<button type="button" class="btn btn-sm btn-danger" data-purge-trash="${escapeHtml(item.trashId)}">حذف نهائي</button>` : ''}
          </div>
        </div>
      `).join('') : '<div class="empty-state"><h3>سلة المحذوفات فارغة</h3></div>'}
    </div>
  `;
}

function renderActivityTab(st) {
  return `
    <div class="stack">
      <div>
        <h1 style="margin:0; font-size:1.3rem;">سجل النشاط الإداري (${st.activityLog.length})</h1>
        <p class="field-hint" style="margin:4px 0 0;">يسجّل الحساب المنفذ والعملية والعنصر والوقت بتوقيت بغداد دون أي كلمات مرور أو أسرار.</p>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>الوقت (بغداد)</th><th>الحساب المنفذ</th><th>العملية</th><th>العنصر</th><th>التفاصيل</th></tr></thead>
          <tbody>
            ${st.activityLog.slice(0, 120).map(l => `
              <tr>
                <td class="mono" style="white-space:nowrap;">${escapeHtml(formatBaghdadDateTime(l.timestampISO, { includeWeekday: false }))}</td>
                <td><strong>${escapeHtml(l.actorName)}</strong> <span class="field-hint">(${escapeHtml(l.actorRole)})</span></td>
                <td><code>${escapeHtml(l.action)}</code></td>
                <td class="mono">${escapeHtml(l.entityType)}:${escapeHtml(l.entityId)}</td>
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
    <div class="stack-lg">
      <div class="row-between">
        <div>
          <h1 style="margin:0; font-size:1.3rem;">أرشيف الفصول الدراسية (${st.semesters.length})</h1>
          <p class="field-hint" style="margin:4px 0 0;">يفصل المحتوى النشط عن الفصول السابقة دون حذف دائم تلقائي، ودون خلط جداول الفصول.</p>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="startNewSemesterBtn">${icon('plus', 15)}<span>بدء فصل دراسي جديد</span></button>
      </div>
      <div class="stack-sm">
        ${st.semesters.map(sem => `
          <div class="card card-pad row-between">
            <div>
              <div class="row-wrap">
                <strong>${escapeHtml(sem.academicYear)} — ${escapeHtml(sem.name)}</strong>
                <span class="badge mono">${escapeHtml(sem.id)}</span>
                <span class="badge ${sem.status === 'active' ? 'badge-ok' : ''}">${sem.status === 'active' ? 'الفصل النشط' : 'مؤرشف'}</span>
              </div>
              <div class="field-hint">ملفات: ${st.materials.filter(m => m.semesterId === sem.id).length} · واجبات رياضيات: ${st.mathHomeworks.filter(h => h.semesterId === sem.id).length} · سمنرات: ${st.seminars.filter(s => s.semesterId === sem.id).length}</div>
            </div>
            ${sem.status !== 'active' ? `<button type="button" class="btn btn-sm" data-activate-semester="${escapeHtml(sem.id)}">استعادة كفصل نشط</button>` : '<span class="badge badge-accent">نشط حالياً</span>'}
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

function renderAccountsTab(st) {
  return `
    <div class="stack-lg">
      <div>
        <h1 style="margin:0; font-size:1.3rem;">الحسابات والصلاحيات (حصري لمحسن — المالك)</h1>
        <p class="field-hint" style="margin:4px 0 0;">إدارة حسابات الممثل والمساعد وتفعيلها أو تعطيلها وتحديد صلاحياتها بدقة. لا يستطيع أي ممثل ترقية نفسه أو تعديل حساب المالك.</p>
      </div>
      <div class="stack">
        ${st.admins.map(adm => {
          const isOwnerRow = adm.role === ROLES.OWNER;
          return `
            <article class="card card-pad stack-sm">
              <div class="row-between">
                <div>
                  <div class="row-wrap">
                    <strong>${escapeHtml(adm.displayName)}</strong>
                    <span class="badge badge-accent">${escapeHtml(ROLE_LABELS_AR[adm.role])}</span>
                    <span class="badge ${adm.active ? 'badge-ok' : 'badge-danger'}">${adm.active ? 'مفعّل' : 'معطّل'}</span>
                  </div>
                  <div class="field-hint mono ltr-inline">${escapeHtml(adm.email)}</div>
                </div>
                ${isOwnerRow ? '<span class="badge badge-ok">محمي — صلاحيات المالك الكاملة</span>' : `
                  <button type="button" class="btn btn-sm ${adm.active ? 'btn-danger' : 'btn-primary'}" data-toggle-admin-active="${escapeHtml(adm.id)}">
                    ${adm.active ? 'تعطيل الحساب فوراً' : 'إعادة تفعيل الحساب'}
                  </button>
                `}
              </div>

              ${!isOwnerRow ? `
                <div class="grid grid-2" style="padding-top:10px; border-top:1px solid var(--border);">
                  ${PERMISSION_KEYS.map(pk => `
                    <label class="row-wrap" style="font-size:0.84rem; cursor:pointer;">
                      <input type="checkbox" data-perm-admin="${escapeHtml(adm.id)}" data-perm-key="${escapeHtml(pk)}" ${adm.permissions?.[pk] ? 'checked' : ''} />
                      <span>${escapeHtml(PERMISSION_LABELS_AR[pk])}</span>
                    </label>
                  `).join('')}
                </div>
              ` : ''}
            </article>
          `;
        }).join('')}
      </div>
    </div>
  `;
}

function renderSettingsTab(st) {
  const s = st.portalSettings;
  return `
    <div class="stack" style="max-width:680px;">
      <div>
        <h1 style="margin:0; font-size:1.3rem;">إعدادات بوابة شعبة B</h1>
        <p class="field-hint" style="margin:4px 0 0;">القيمة الافتراضية للتذييل هي «بإدارة محسن» وتظهر بخط واضح في نهاية كل صفحة.</p>
      </div>
      <form id="portalSettingsForm" class="card card-pad stack">
        <div class="field">
          <label for="setPortalName" class="field-label">اسم البوابة الكامل</label>
          <input id="setPortalName" name="portalName" class="input" required value="${escapeHtml(s.portalName)}" />
        </div>
        <div class="grid grid-2">
          <div class="field">
            <label for="setShortTitle" class="field-label">العنوان المختصر في الرأس</label>
            <input id="setShortTitle" name="shortTitle" class="input" required value="${escapeHtml(s.shortTitle)}" />
          </div>
          <div class="field">
            <label for="setFooterText" class="field-label">عبارة التذييل</label>
            <input id="setFooterText" name="footerText" class="input" required value="${escapeHtml(s.footerText)}" />
          </div>
        </div>
        <div class="grid grid-2">
          <div class="field">
            <label for="setAcademicYear" class="field-label">السنة الدراسية الحالية</label>
            <input id="setAcademicYear" name="academicYear" class="input" required value="${escapeHtml(s.academicYear)}" />
          </div>
          <div class="field">
            <label for="setSemesterName" class="field-label">الفصل الحالي</label>
            <input id="setSemesterName" name="semesterName" class="input" required value="${escapeHtml(s.semesterName)}" />
          </div>
        </div>
        <div class="field">
          <label for="setSubtitle" class="field-label">الوصف التعريفي للرئيسية</label>
          <textarea id="setSubtitle" name="subtitle" class="textarea">${escapeHtml(s.subtitle)}</textarea>
        </div>
        <button type="submit" class="btn btn-primary">حفظ الإعدادات</button>
      </form>
    </div>
  `;
}

function renderBackupTab() {
  const prev = adminUi.backupRestorePreview;
  return `
    <div class="stack-lg">
      <div>
        <h1 style="margin:0; font-size:1.3rem;">النسخ الاحتياطية والاستعادة (حصري للمالك)</h1>
        <p class="field-hint" style="margin:4px 0 0;">تصدير نسخة JSON موثّقة بالإصدار <code>portal-backup.v1</code> تشمل بياناً كاملاً لمراجع المرفقات (روابط Drive وما يتطلب نسخة ملفات منفصلة)، مع معاينة قبل أي استعادة.</p>
      </div>

      <section class="card card-pad row-between">
        <div>
          <strong>تصدير نسخة احتياطية كاملة لشعبة B</strong>
          <div class="field-hint">تتضمن المواد، الجدول، الملفات، دفتر الرياضيات، التبليغات، الامتحانات، الاختبارات، السمنرات، المهام، والفصول.</div>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="exportBackupBtn">${icon('download', 15)}<span>تصدير النسخة (JSON)</span></button>
      </section>

      <section class="card card-pad stack">
        <div class="field">
          <label for="restoreBackupInput" class="field-label">التحقق من ملف نسخة احتياطية قبل الاستعادة</label>
          <input id="restoreBackupInput" type="file" accept=".json,application/json" class="input" />
        </div>

        ${prev ? (prev.ok ? `
          <div class="callout callout-ok">${icon('check', 16)}<span>النسخة الاحتياطية صالحة (تاريخ التصدير: ${escapeHtml(prev.summary.exportedAt)} · بواسطة ${escapeHtml(prev.summary.exportedBy)}). راجع المقارنة قبل التطبيق:</span></div>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>القسم</th><th>العدد الحالي</th><th>في النسخة الاحتياطية</th></tr></thead>
              <tbody>
                ${prev.diff.map(d => `<tr><td>${escapeHtml(d.label)}</td><td class="mono">${d.current}</td><td class="mono">${d.incoming}</td></tr>`).join('')}
              </tbody>
            </table>
          </div>
          ${prev.storageFilesNeeded.length ? `<div class="callout callout-warn">${icon('alert', 16)}<span>تحتوي هذه النسخة على ${prev.storageFilesNeeded.length} مرفق مخزّن (غير روابط Drive) يتطلب التأكد من وجود نسخة ملفاته الثنائية.</span></div>` : ''}
          <div class="row-wrap">
            <button type="button" class="btn btn-danger btn-sm" id="confirmApplyRestoreBtn">تأكيد تطبيق الاستعادة الآن</button>
            <button type="button" class="btn btn-ghost btn-sm" id="cancelRestoreBtn">إلغاء</button>
          </div>
        ` : `
          <div class="callout callout-danger">
            ${icon('alert', 17)}
            <div><strong>تم رفض النسخة الاحتياطية:</strong> ${escapeHtml((prev.errors || []).join(' | '))}</div>
          </div>
        `) : ''}
      </section>
    </div>
  `;
}

// ============================================================================
// MAIN ADMIN RENDER
// ============================================================================
function renderAdminApp() {
  const root = document.getElementById('adminRoot');
  const logoutBtn = document.getElementById('adminLogoutBtn');
  const menuBtn = document.getElementById('mobileSidebarToggle');
  const footerCredit = document.getElementById('adminFooterCredit');
  if (footerCredit) footerCredit.textContent = store.state.portalSettings.footerText || 'بإدارة محسن';

  const admin = store.currentAdmin;
  if (!admin) {
    if (logoutBtn) logoutBtn.hidden = true;
    if (menuBtn) menuBtn.style.display = 'none';
    root.innerHTML = renderLoginScreen();
    return;
  }

  if (logoutBtn) logoutBtn.hidden = false;
  if (menuBtn) menuBtn.style.display = window.innerWidth < 1024 ? 'inline-flex' : 'none';

  const isOwner = admin.role === ROLES.OWNER;
  const st = store.state;
  const tasksCount = getAllAdminTasks(st).auto.length;

  const sidebarHtml = NAV_GROUPS.map(grp => {
    const visibleItems = grp.items.filter(it => {
      if (it.ownerOnly && !isOwner) return false;
      if (it.perm && !hasPermission(admin, it.perm)) return false;
      return true;
    });
    if (!visibleItems.length) return '';
    return `
      <div class="sidebar-group-label">${escapeHtml(grp.label)}</div>
      ${visibleItems.map(it => `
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
    case 'archive': tabContent = isOwner ? renderArchiveTab(st) : '<div class="callout callout-danger">هذا القسم حصري للمالك.</div>'; break;
    case 'accounts': tabContent = isOwner ? renderAccountsTab(st) : '<div class="callout callout-danger">هذا القسم حصري للمالك.</div>'; break;
    case 'settings': tabContent = isOwner ? renderSettingsTab(st) : '<div class="callout callout-danger">هذا القسم حصري للمالك.</div>'; break;
    case 'backup': tabContent = isOwner ? renderBackupTab() : '<div class="callout callout-danger">هذا القسم حصري للمالك.</div>'; break;
    default: tabContent = renderOverviewTab(st, admin);
  }

  root.innerHTML = `
    <div class="admin-shell">
      <aside class="admin-sidebar ${adminUi.mobileSidebarOpen ? 'open-mobile' : ''}" aria-label="أقسام لوحة الإدارة">
        ${sidebarHtml}
      </aside>
      <main id="adminMain" class="admin-content" tabindex="-1">
        ${tabContent}
      </main>
    </div>
  `;
}

// ============================================================================
// EDITOR MODALS (CRUD Forms with Validation & Confirmation)
// ============================================================================
function openCourseModal(courseId) {
  const c = store.state.courses.find(x => x.id === courseId);
  if (!c) return;
  openModal({
    title: `تعديل مادة ${c.code}`,
    bodyHtml: `
      <form id="courseForm" class="stack-sm">
        <input type="hidden" name="id" value="${escapeHtml(c.id)}" />
        <div class="grid grid-2">
          <div class="field"><label class="field-label">الاسم العربي</label><input name="nameAr" class="input" required value="${escapeHtml(c.nameAr)}" /></div>
          <div class="field"><label class="field-label">الاسم الإنجليزي</label><input name="nameEn" class="input" required dir="ltr" value="${escapeHtml(c.nameEn)}" /></div>
        </div>
        <div class="grid grid-2">
          <div class="field"><label class="field-label">المدرّس</label><input name="instructor" class="input" required value="${escapeHtml(c.instructor)}" /></div>
          <div class="field"><label class="field-label">ترتيب العرض</label><input name="order" type="number" min="1" max="20" class="input" value="${escapeHtml(c.order)}" /></div>
        </div>
        <div class="field"><label class="field-label">رابط مجلد Google Drive</label><input name="driveFolderUrl" type="url" dir="ltr" class="input" value="${escapeHtml(c.driveFolderUrl)}" /></div>
        <div class="field"><label class="field-label">وصف المادة</label><textarea name="description" class="textarea">${escapeHtml(c.description)}</textarea></div>
        <div class="field"><label class="field-label">ملاحظات المصدر</label><textarea name="sourceNotes" class="textarea">${escapeHtml(c.sourceNotes || '')}</textarea></div>
        <button type="submit" class="btn btn-primary">حفظ التعديلات</button>
      </form>
    `
  });
}

function openMaterialModal(matId = null) {
  const m = matId ? store.state.materials.find(x => x.id === matId) : null;
  openModal({
    title: m ? 'تعديل محاضرة / ملف' : 'إضافة محاضرة / ملف جديد',
    bodyHtml: `
      <form id="materialForm" class="stack-sm">
        <input type="hidden" name="id" value="${escapeHtml(m?.id || '')}" />
        <div class="grid grid-2">
          <div class="field"><label class="field-label">المادة</label>
            <select name="subjectId" class="select" required>
              ${store.state.courses.map(c => `<option value="${escapeHtml(c.id)}" ${m?.subjectId === c.id ? 'selected' : ''}>${escapeHtml(c.code)} — ${escapeHtml(c.nameAr)}</option>`).join('')}
            </select>
          </div>
          <div class="field"><label class="field-label">التصنيف</label>
            <select name="category" class="select">
              ${Object.entries(MATERIAL_CATEGORIES).map(([k, v]) => `<option value="${k}" ${m?.category === k ? 'selected' : ''}>${escapeHtml(v)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="field"><label class="field-label">العنوان</label><input name="title" class="input" required value="${escapeHtml(m?.title || '')}" /></div>
        <div class="field"><label class="field-label">رابط Google Drive أو المرفق (https://)</label><input name="url" type="url" dir="ltr" class="input" value="${escapeHtml(m?.url || '')}" /></div>
        <div class="grid grid-2">
          <div class="field"><label class="field-label">مصدر الملف</label><input name="sourceLabel" class="input" value="${escapeHtml(m?.sourceLabel || 'مجلد المادة — Google Drive')}" /></div>
          <div class="field"><label class="field-label">حالة النشر</label>
            <select name="status" class="select">
              <option value="published" ${m?.status === 'published' ? 'selected' : ''}>منشور للطلبة</option>
              <option value="draft" ${m?.status === 'draft' ? 'selected' : ''}>مسودة</option>
              <option value="archived" ${m?.status === 'archived' ? 'selected' : ''}>مؤرشف</option>
            </select>
          </div>
        </div>
        <div class="grid grid-2">
          <div class="field"><label class="field-label">الترتيب</label><input name="orderIndex" type="number" min="1" class="input" value="${escapeHtml(m?.orderIndex || 1)}" /></div>
          <div class="field"><label class="field-label">حالة وصول الطالب (Drive)</label>
            <select name="accessVerifiedPublic" class="select">
              <option value="unknown" ${m?.accessVerifiedPublic === null || m?.accessVerifiedPublic === undefined ? 'selected' : ''}>لم يُفحص بعد</option>
              <option value="true" ${m?.accessVerifiedPublic === true ? 'selected' : ''}>تم التحقق: متاح بدون تسجيل دخول</option>
              <option value="false" ${m?.accessVerifiedPublic === false ? 'selected' : ''}>محجوب (يتطلب تعديل مشاركة Drive)</option>
            </select>
          </div>
        </div>
        <div class="field"><label class="field-label">وصف مختصر</label><textarea name="description" class="textarea">${escapeHtml(m?.description || '')}</textarea></div>
        <button type="submit" class="btn btn-primary">حفظ الملف</button>
      </form>
    `
  });
}

function openMathHomeworkModal(hwId = null) {
  const hw = hwId ? store.state.mathHomeworks.find(x => x.id === hwId) : null;
  const nextNum = store.state.mathHomeworks.filter(h => !h.deletedAt).length + 1;
  openModal({
    wide: true,
    title: hw ? `تعديل واجب الرياضيات #${hw.number}` : 'إضافة واجب رياضيات جديد (MT101)',
    bodyHtml: `
      <form id="mathHwForm" class="stack-sm">
        <input type="hidden" name="id" value="${escapeHtml(hw?.id || '')}" />
        <div class="grid grid-3">
          <div class="field"><label class="field-label">رقم الواجب</label><input name="number" type="number" min="1" class="input" required value="${escapeHtml(hw?.number || nextNum)}" /></div>
          <div class="field"><label class="field-label">الترتيب في الدفتر</label><input name="orderIndex" type="number" min="1" class="input" required value="${escapeHtml(hw?.orderIndex || nextNum)}" /></div>
          <div class="field"><label class="field-label">التاريخ</label><input name="date" type="date" class="input" value="${escapeHtml(hw?.date || '')}" /></div>
        </div>
        <div class="grid grid-2">
          <div class="field"><label class="field-label">عنوان الواجب</label><input name="title" class="input" required value="${escapeHtml(hw?.title || '')}" /></div>
          <div class="field"><label class="field-label">المحاضرة أو الموضوع المرتبط</label><input name="topic" class="input" value="${escapeHtml(hw?.topic || '')}" /></div>
        </div>
        <div class="field">
          <label class="field-label">نص الأسئلة (يدعم معادلات LaTeX مثل $x^2 - 4 = 0$)</label>
          <textarea name="questionsText" class="textarea" required>${escapeHtml(hw?.questionsText || '')}</textarea>
        </div>
        <div class="field">
          <label class="field-label">خطوات الحل (كل خطوة في سطر مستقل — اتركها فارغة إذا كان الحل ناقصاً)</label>
          <textarea name="solutionStepsText" class="textarea">${escapeHtml((hw?.solutionSteps || []).join('\n'))}</textarea>
        </div>
        <div class="grid grid-2">
          <div class="field"><label class="field-label">حالة الحل</label>
            <select name="solutionStatus" class="select">
              <option value="complete" ${hw?.solutionStatus === 'complete' ? 'selected' : ''}>مكتمل وموثّق</option>
              <option value="incomplete" ${hw?.solutionStatus !== 'complete' ? 'selected' : ''}>ناقص / قيد التوثيق</option>
            </select>
          </div>
          <div class="field"><label class="field-label">حالة النشر</label>
            <select name="status" class="select">
              <option value="published" ${hw?.status === 'published' ? 'selected' : ''}>منشور في الدفتر</option>
              <option value="draft" ${!hw || hw.status === 'draft' ? 'selected' : ''}>مسودة (تُستبعد من PDF)</option>
              <option value="archived" ${hw?.status === 'archived' ? 'selected' : ''}>مؤرشف</option>
            </select>
          </div>
        </div>
        <div class="field"><label class="field-label">رابط مرفق إضافي (Drive أو صورة — اختياري)</label><input name="attachmentUrl" type="url" dir="ltr" class="input" value="${escapeHtml(hw?.attachments?.[0]?.url || '')}" /></div>
        <div class="field"><label class="field-label">رفع صورة سبورة / كتابة (PNG/JPG/WebP حتى 2 ميغابايت)</label><input id="mathImageUpload" type="file" accept="image/png,image/jpeg,image/webp" class="input" /></div>
        <div class="field"><label class="field-label">ملاحظة مصدر الحل</label><input name="solutionSourceNote" class="input" value="${escapeHtml(hw?.solutionSourceNote || '')}" /></div>
        <button type="submit" class="btn btn-primary">حفظ الواجب</button>
      </form>
    `
  });
}

function openAnnouncementModal(annId = null) {
  const a = annId ? store.state.announcements.find(x => x.id === annId) : null;
  openModal({
    title: a ? 'تعديل تبليغ' : 'إضافة تبليغ جديد لشعبة B',
    bodyHtml: `
      <form id="announcementForm" class="stack-sm">
        <input type="hidden" name="id" value="${escapeHtml(a?.id || '')}" />
        <div class="field"><label class="field-label">العنوان</label><input name="title" class="input" required value="${escapeHtml(a?.title || '')}" /></div>
        <div class="field"><label class="field-label">نص التبليغ</label><textarea name="body" class="textarea" required>${escapeHtml(a?.body || '')}</textarea></div>
        <div class="grid grid-3">
          <div class="field"><label class="field-label">المادة (اختياري)</label>
            <select name="subjectId" class="select">
              <option value="">عام لشعبة B</option>
              ${store.state.courses.map(c => `<option value="${escapeHtml(c.id)}" ${a?.subjectId === c.id ? 'selected' : ''}>${escapeHtml(c.code)} — ${escapeHtml(c.nameAr)}</option>`).join('')}
            </select>
          </div>
          <div class="field"><label class="field-label">الأولوية</label>
            <select name="priority" class="select">
              <option value="normal" ${a?.priority === 'normal' ? 'selected' : ''}>عادي</option>
              <option value="important" ${a?.priority === 'important' ? 'selected' : ''}>مهم</option>
              <option value="urgent" ${a?.priority === 'urgent' ? 'selected' : ''}>عاجل</option>
            </select>
          </div>
          <div class="field"><label class="field-label">الحالة</label>
            <select name="status" class="select">
              <option value="published" ${!a || a.status === 'published' ? 'selected' : ''}>منشور</option>
              <option value="draft" ${a?.status === 'draft' ? 'selected' : ''}>مسودة</option>
              <option value="archived" ${a?.status === 'archived' ? 'selected' : ''}>مؤرشف</option>
            </select>
          </div>
        </div>
        <label class="row-wrap" style="font-size:0.86rem;"><input type="checkbox" name="pinned" ${a?.pinned ? 'checked' : ''} /><span>تثبيت التبليغ في أعلى الرئيسية</span></label>
        <button type="submit" class="btn btn-primary">حفظ التبليغ</button>
      </form>
    `
  });
}

function openExamModal(examId = null, postponeOnly = false) {
  const ex = examId ? store.state.examAnnouncements.find(x => x.id === examId) : null;
  if (postponeOnly && ex) {
    openModal({
      title: `تأجيل موعد: ${ex.title}`,
      bodyHtml: `
        <form id="postponeExamForm" class="stack-sm">
          <input type="hidden" name="id" value="${escapeHtml(ex.id)}" />
          <div class="callout"><span>الموعد السابق الذي سيُحفظ للطلبة: <strong>${escapeHtml(ex.dateISO ? formatBaghdadDateTime(ex.dateISO) : 'غير محدد')}</strong></span></div>
          <div class="field">
            <label class="field-label">الموعد الجديد بتوقيت بغداد (اتركه فارغاً لتظهر عبارة «الموعد الجديد لم يُحدد بعد»)</label>
            <input name="newDatetime" type="datetime-local" class="input" dir="ltr" />
          </div>
          <div class="field"><label class="field-label">سبب التأجيل (اختياري)</label><input name="reason" class="input" value="${escapeHtml(ex.postponementReason || '')}" /></div>
          <button type="submit" class="btn btn-primary">تأكيد التأجيل</button>
        </form>
      `
    });
    return;
  }

  openModal({
    title: ex ? 'تعديل إعلان موعد' : 'إضافة إعلان كوز أو امتحان فعلي',
    bodyHtml: `
      <form id="examForm" class="stack-sm">
        <input type="hidden" name="id" value="${escapeHtml(ex?.id || '')}" />
        <div class="grid grid-2">
          <div class="field"><label class="field-label">المادة</label>
            <select name="subjectId" class="select" required>
              ${store.state.courses.map(c => `<option value="${escapeHtml(c.id)}" ${ex?.subjectId === c.id ? 'selected' : ''}>${escapeHtml(c.code)} — ${escapeHtml(c.nameAr)}</option>`).join('')}
            </select>
          </div>
          <div class="field"><label class="field-label">نوع الموعد</label>
            <select name="type" class="select">
              ${Object.entries(EXAM_TYPES).map(([k, v]) => `<option value="${k}" ${ex?.type === k ? 'selected' : ''}>${escapeHtml(v)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="field"><label class="field-label">العنوان</label><input name="title" class="input" required value="${escapeHtml(ex?.title || '')}" /></div>
        <div class="field"><label class="field-label">الموضوع أو المحاضرات والصفحات المطلوبة</label><textarea name="topics" class="textarea">${escapeHtml(ex?.topics || '')}</textarea></div>
        <div class="grid grid-2">
          <div class="field"><label class="field-label">التاريخ والوقت (بتوقيت بغداد)</label><input name="datetime" type="datetime-local" class="input" dir="ltr" value="${escapeHtml(isoToBaghdadLocalInput(ex?.dateISO))}" /></div>
          <div class="field"><label class="field-label">القاعة (اختياري)</label><input name="room" class="input" dir="ltr" value="${escapeHtml(ex?.room || '')}" /></div>
        </div>
        <div class="grid grid-2">
          <div class="field"><label class="field-label">حالة الموعد</label>
            <select name="status" class="select">
              ${Object.entries(EXAM_STATUSES).map(([k, v]) => `<option value="${k}" ${ex?.status === k ? 'selected' : ''}>${escapeHtml(v)}</option>`).join('')}
            </select>
          </div>
          <div class="field"><label class="field-label">رابط مراجعة (اختياري)</label><input name="reviewUrl" type="url" dir="ltr" class="input" value="${escapeHtml(ex?.reviewLinks?.[0]?.url || '')}" /></div>
        </div>
        <div class="field"><label class="field-label">ملاحظات إضافية</label><textarea name="notes" class="textarea">${escapeHtml(ex?.notes || '')}</textarea></div>
        <button type="submit" class="btn btn-primary">حفظ الإعلان</button>
      </form>
    `
  });
}

function openSeminarModal(semId = null, postponeOnly = false) {
  const g = semId ? store.state.seminars.find(x => x.id === semId) : null;
  if (postponeOnly && g) {
    openModal({
      title: `تأجيل سمنار مجموعة #${g.groupNumber} (${g.subjectId})`,
      bodyHtml: `
        <form id="postponeSeminarForm" class="stack-sm">
          <input type="hidden" name="id" value="${escapeHtml(g.id)}" />
          <div class="callout"><span>سيُحفظ الموعد السابق مع إبقاء ترتيب الدور (<strong>${escapeHtml(g.turnOrder)}</strong>) ثابتاً دون إعادة ترتيب سرية لبقية الكروبات.</span></div>
          <div class="field"><label class="field-label">الموعد الجديد (بغداد — اتركه فارغاً إن لم يُحدد بعد)</label><input name="newDatetime" type="datetime-local" class="input" dir="ltr" /></div>
          <div class="field"><label class="field-label">سبب التأجيل</label><input name="reason" class="input" value="${escapeHtml(g.postponementReason || '')}" /></div>
          <button type="submit" class="btn btn-primary">تأكيد التأجيل</button>
        </form>
      `
    });
    return;
  }

  openModal({
    wide: true,
    title: g ? `تعديل مجموعة سمنار #${g.groupNumber}` : 'إضافة مجموعة سمنار جديدة (1 إلى 4 طلاب فقط)',
    bodyHtml: `
      <form id="seminarGroupForm" class="stack-sm">
        <input type="hidden" name="id" value="${escapeHtml(g?.id || '')}" />
        <div class="grid grid-3">
          <div class="field"><label class="field-label">المادة</label>
            <select name="subjectId" class="select" required>
              ${store.state.courses.map(c => `<option value="${escapeHtml(c.id)}" ${g?.subjectId === c.id ? 'selected' : ''}>${escapeHtml(c.code)} — ${escapeHtml(c.nameAr)}</option>`).join('')}
            </select>
          </div>
          <div class="field"><label class="field-label">رقم المجموعة</label><input name="groupNumber" type="number" min="1" class="input" required value="${escapeHtml(g?.groupNumber || 1)}" /></div>
          <div class="field"><label class="field-label">ترتيب الدور (مستقل عن الموعد)</label><input name="turnOrder" type="number" min="1" class="input" required value="${escapeHtml(g?.turnOrder || 1)}" /></div>
        </div>
        <div class="grid grid-2">
          ${[0, 1, 2, 3].map(i => `
            <div class="field">
              <label class="field-label">اسم الطالب ${i + 1} ${i === 0 ? '(مطلوب)' : '(اختياري — الحد الأقصى 4)'}</label>
              <input name="member${i + 1}" class="input" ${i === 0 ? 'required' : ''} value="${escapeHtml(g?.members?.[i] || '')}" placeholder="الاسم للعرض فقط (بدون هاتف أو إيميل)" />
            </div>
          `).join('')}
        </div>
        <div class="grid grid-2">
          <div class="field"><label class="field-label">موضوع السمنار</label><input name="topic" class="input" value="${escapeHtml(g?.topic || '')}" /></div>
          <div class="field"><label class="field-label">طريقة اختيار الموضوع</label>
            <select name="topicSource" class="select">
              <option value="instructor_assigned" ${g?.topicSource !== 'group_reserved' ? 'selected' : ''}>محدد من المدرس</option>
              <option value="group_reserved" ${g?.topicSource === 'group_reserved' ? 'selected' : ''}>محجوز باختيار المجموعة (مسجّل إدارياً)</option>
            </select>
          </div>
        </div>
        <div class="grid grid-2">
          <div class="field"><label class="field-label">التاريخ والوقت (بغداد — اختياري)</label><input name="datetime" type="datetime-local" class="input" dir="ltr" value="${escapeHtml(isoToBaghdadLocalInput(g?.scheduledDateISO))}" /></div>
          <div class="field"><label class="field-label">الحالة</label>
            <select name="status" class="select">
              ${Object.entries(SEMINAR_STATUSES).map(([k, v]) => `<option value="${k}" ${g?.status === k ? 'selected' : ''}>${escapeHtml(v)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="grid grid-2">
          <div class="field"><label class="field-label">عنوان مرفق العرض/التقرير</label><input name="attTitle" class="input" value="${escapeHtml(g?.attachments?.[0]?.title || '')}" /></div>
          <div class="field"><label class="field-label">رابط مرفق Drive أو ملف المجموعة</label><input name="attUrl" type="url" dir="ltr" class="input" value="${escapeHtml(g?.attachments?.[0]?.url || '')}" /></div>
        </div>
        <div class="field"><label class="field-label">ملاحظات</label><textarea name="notes" class="textarea">${escapeHtml(g?.notes || '')}</textarea></div>
        <button type="submit" class="btn btn-primary">حفظ المجموعة</button>
      </form>
    `
  });
}

function openManualQuizModal() {
  openModal({
    wide: true,
    title: 'إنشاء اختبار تدريبي يدوياً (مسودة)',
    bodyHtml: `
      <form id="manualQuizForm" class="stack-sm">
        <div class="grid grid-2">
          <div class="field"><label class="field-label">معرّف ثابت (English ID)</label><input name="id" class="input" dir="ltr" required placeholder="pf101-practice-01" /></div>
          <div class="field"><label class="field-label">المادة</label>
            <select name="subjectId" class="select" required>
              ${store.state.courses.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.code)} — ${escapeHtml(c.nameAr)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="field"><label class="field-label">عنوان الاختبار</label><input name="title" class="input" required /></div>
        <div class="grid grid-2">
          <div class="field"><label class="field-label">نمط إظهار الإجابات</label>
            <select name="answerVisibility" class="select">
              <option value="after_submit">بعد التسليم (النتيجة + الإجابات والتفسير)</option>
              <option value="immediate">تحقق فوري أثناء الحل</option>
              <option value="score_only">الدرجة فقط (إخفاء مفاتيح الإجابات)</option>
            </select>
          </div>
          <div class="field"><label class="field-label">المصدر (اختياري)</label><input name="sourceAttribution" class="input" placeholder="مثال: المحاضرة الأولى" /></div>
        </div>
        <div class="card card-pad stack-sm" style="background:var(--surface-2);">
          <strong style="font-size:0.9rem;">السؤال الأول (اختيار من متعدد)</strong>
          <div class="field"><label class="field-label">نص السؤال</label><input name="q1Prompt" class="input" required /></div>
          <div class="grid grid-2">
            <input name="q1OptA" class="input" required placeholder="الخيار أ" />
            <input name="q1OptB" class="input" required placeholder="الخيار ب" />
            <input name="q1OptC" class="input" placeholder="الخيار ج (اختياري)" />
            <input name="q1OptD" class="input" placeholder="الخيار د (اختياري)" />
          </div>
          <div class="grid grid-2">
            <div class="field"><label class="field-label">الإجابة الصحيحة</label>
              <select name="q1Correct" class="select"><option value="a">الخيار أ</option><option value="b">الخيار ب</option><option value="c">الخيار ج</option><option value="d">الخيار د</option></select>
            </div>
            <div class="field"><label class="field-label">الدرجة</label><input name="q1Points" type="number" min="1" value="2" class="input" /></div>
          </div>
          <div class="field"><label class="field-label">التفسير</label><input name="q1Exp" class="input" /></div>
        </div>
        <button type="submit" class="btn btn-primary">حفظ الاختبار كمسودة</button>
      </form>
    `
  });
}

// ============================================================================
// EVENTS & DELEGATION
// ============================================================================
document.addEventListener('click', async (e) => {
  if (e.target.closest('#mobileSidebarToggle')) {
    adminUi.mobileSidebarOpen = !adminUi.mobileSidebarOpen;
    renderAdminApp();
    return;
  }

  const localLogin = e.target.closest('[data-local-login]');
  if (localLogin) {
    try {
      await store.login({ localAccountId: localLogin.dataset.localLogin });
      showToast(`تم تسجيل الدخول: ${store.currentAdmin.displayName}`);
    } catch (err) {
      showToast(err.message, 'error');
    }
    return;
  }

  if (e.target.closest('#resetPasswordBtn')) {
    const email = document.getElementById('loginEmail')?.value || '';
    try {
      const res = await store.sendPasswordReset(email);
      showToast(res.message, res.ok ? 'ok' : 'warn');
    } catch (err) {
      showToast(err.message, 'error');
    }
    return;
  }

  if (e.target.closest('#adminLogoutBtn')) {
    await store.logout();
    showToast('تم تسجيل الخروج من لوحة الإدارة.');
    return;
  }

  const tabBtn = e.target.closest('[data-admin-tab]');
  if (tabBtn) {
    adminUi.tab = tabBtn.dataset.adminTab;
    adminUi.mobileSidebarOpen = false;
    renderAdminApp();
    return;
  }

  // Open CRUD modals
  const editCourse = e.target.closest('[data-edit-course]');
  if (editCourse) { openCourseModal(editCourse.dataset.editCourse); return; }

  if (e.target.closest('#addMaterialBtn')) { openMaterialModal(null); return; }
  const editMat = e.target.closest('[data-edit-mat]');
  if (editMat) { openMaterialModal(editMat.dataset.editMat); return; }
  const delMat = e.target.closest('[data-del-mat]');
  if (delMat) {
    const m = store.state.materials.find(x => x.id === delMat.dataset.delMat);
    const refs = m?.url ? findAttachmentReferences(store.state, m.url, m.id) : [];
    const warnMsg = refs.length ? `\nتنبيه: نفس الرابط مستخدم أيضاً في ${refs.length} عنصر منشور آخر (سيبقى المرجع هناك سالماً).` : '';
    if (confirm(`نقل الملف «${m?.title || ''}» إلى سلة المحذوفات؟${warnMsg}`)) {
      try { await store.softDeleteEntity('materials', m.id, 'manageContent'); showToast('تم نقل الملف إلى سلة المحذوفات.'); }
      catch (err) { showToast(err.message, 'error'); }
    }
    return;
  }

  if (e.target.closest('#addMathHwBtn')) { openMathHomeworkModal(null); return; }
  const editHw = e.target.closest('[data-edit-hw]');
  if (editHw) { openMathHomeworkModal(editHw.dataset.editHw); return; }
  const delHw = e.target.closest('[data-del-hw]');
  if (delHw) {
    if (confirm('نقل واجب الرياضيات إلى سلة المحذوفات؟')) {
      try { await store.softDeleteEntity('mathHomeworks', delHw.dataset.delHw, 'manageMath'); showToast('تم نقل الواجب إلى سلة المحذوفات.'); }
      catch (err) { showToast(err.message, 'error'); }
    }
    return;
  }
  if (e.target.closest('#adminExportMathPdfBtn')) {
    const html = buildMathBookletHtml(store.state.mathHomeworks, {
      portalSettings: store.state.portalSettings,
      includeDrafts: adminUi.includeDraftsInPdf,
      includeArchived: adminUi.includeArchivedInPdf
    });
    openMathBookletPrintWindow(html);
    return;
  }
  const expOneHw = e.target.closest('[data-export-one-hw]');
  if (expOneHw) {
    const html = buildMathBookletHtml(store.state.mathHomeworks, {
      portalSettings: store.state.portalSettings,
      includeDrafts: true,
      includeArchived: true,
      onlyHomeworkId: expOneHw.dataset.exportOneHw
    });
    openMathBookletPrintWindow(html);
    return;
  }

  if (e.target.closest('#addAnnouncementBtn')) { openAnnouncementModal(null); return; }
  const editAnn = e.target.closest('[data-edit-ann]');
  if (editAnn) { openAnnouncementModal(editAnn.dataset.editAnn); return; }
  const delAnn = e.target.closest('[data-del-ann]');
  if (delAnn) {
    if (confirm('نقل التبليغ إلى سلة المحذوفات؟')) {
      try { await store.softDeleteEntity('announcements', delAnn.dataset.delAnn, 'manageContent'); showToast('تم حذف التبليغ.'); }
      catch (err) { showToast(err.message, 'error'); }
    }
    return;
  }

  if (e.target.closest('#addExamBtn')) { openExamModal(null, false); return; }
  const editExam = e.target.closest('[data-edit-exam]');
  if (editExam) { openExamModal(editExam.dataset.editExam, false); return; }
  const postExam = e.target.closest('[data-postpone-exam]');
  if (postExam) { openExamModal(postExam.dataset.postponeExam, true); return; }
  const delExam = e.target.closest('[data-del-exam]');
  if (delExam) {
    if (confirm('نقل إعلان الموعد إلى سلة المحذوفات؟')) {
      try { await store.softDeleteEntity('examAnnouncements', delExam.dataset.delExam, 'manageExams'); showToast('تم نقل الإعلان إلى سلة المحذوفات.'); }
      catch (err) { showToast(err.message, 'error'); }
    }
    return;
  }

  // Quizzes
  if (e.target.closest('#addManualQuizBtn')) { openManualQuizModal(); return; }
  const commitQuiz = e.target.closest('[data-commit-quiz-import]');
  if (commitQuiz && adminUi.quizImportRaw) {
    try {
      const saved = await store.savePracticeQuiz(adminUi.quizImportRaw, { mode: commitQuiz.dataset.commitQuizImport, publishImmediately: false });
      adminUi.quizImportPreview = null;
      adminUi.quizImportRaw = null;
      showToast(`تم استيراد الاختبار «${saved.title}» كمسودة جاهزة للنشر.`);
    } catch (err) {
      showToast(err.message, 'error');
    }
    return;
  }
  if (e.target.closest('#cancelQuizImportBtn')) {
    adminUi.quizImportPreview = null;
    adminUi.quizImportRaw = null;
    renderAdminApp();
    return;
  }
  const qStatus = e.target.closest('[data-quiz-status]');
  if (qStatus) {
    try {
      await store.setPracticeQuizStatus(qStatus.dataset.quizStatus, qStatus.dataset.nextStatus);
      showToast('تم تحديث حالة نشر الاختبار.');
    } catch (err) { showToast(err.message, 'error'); }
    return;
  }
  const delQuiz = e.target.closest('[data-del-quiz]');
  if (delQuiz) {
    if (confirm('نقل الاختبار التدريبي إلى سلة المحذوفات؟')) {
      try { await store.softDeleteEntity('practiceQuizzes', delQuiz.dataset.delQuiz, 'manageQuizzes'); showToast('تم نقل الاختبار إلى سلة المحذوفات.'); }
      catch (err) { showToast(err.message, 'error'); }
    }
    return;
  }

  // Seminars
  if (e.target.closest('#addSeminarGroupBtn')) { openSeminarModal(null, false); return; }
  const editSem = e.target.closest('[data-edit-sem]');
  if (editSem) { openSeminarModal(editSem.dataset.editSem, false); return; }
  const postSem = e.target.closest('[data-postpone-sem]');
  if (postSem) { openSeminarModal(postSem.dataset.postponeSem, true); return; }
  const delSem = e.target.closest('[data-del-sem]');
  if (delSem) {
    if (confirm('نقل مجموعة السمنار إلى سلة المحذوفات؟')) {
      try { await store.softDeleteEntity('seminars', delSem.dataset.delSem, 'manageSeminars'); showToast('تم نقل المجموعة إلى سلة المحذوفات.'); }
      catch (err) { showToast(err.message, 'error'); }
    }
    return;
  }
  if (e.target.closest('#commitSeminarImportBtn') && adminUi.seminarImportRaw) {
    try {
      const res = await store.commitSeminarImport(adminUi.seminarImportRaw, {
        format: adminUi.seminarImportFormat,
        targetSubjectId: adminUi.seminarImportSubject
      });
      adminUi.seminarImportPreview = null;
      adminUi.seminarImportRaw = null;
      showToast(`تم استيراد ${res.summary.total} مجموعة سمنار لمادة ${res.subjectId}.`);
    } catch (err) { showToast(err.message, 'error'); }
    return;
  }
  if (e.target.closest('#cancelSeminarImportBtn')) {
    adminUi.seminarImportPreview = null;
    adminUi.seminarImportRaw = null;
    renderAdminApp();
    return;
  }

  // Schedule authorized edit
  const editSlot = e.target.closest('[data-edit-slot]');
  if (editSlot) {
    const s = store.state.schedule.find(x => x.id === editSlot.dataset.editSlot);
    if (s) {
      openModal({
        title: `تعديل حصة في جدول شعبة B (${s.subjectId})`,
        bodyHtml: `
          <form id="scheduleSlotForm" class="stack-sm">
            <input type="hidden" name="id" value="${escapeHtml(s.id)}" />
            <input type="hidden" name="subjectId" value="${escapeHtml(s.subjectId)}" />
            <div class="grid grid-2">
              <div class="field"><label class="field-label">اليوم</label>
                <select name="day" class="select">${DAYS_AR.map((d, i) => `<option value="${i}" ${s.day === i ? 'selected' : ''}>${d}</option>`).join('')}</select>
              </div>
              <div class="field"><label class="field-label">القاعة</label><input name="room" class="input" dir="ltr" required value="${escapeHtml(s.room)}" /></div>
            </div>
            <div class="grid grid-3">
              <div class="field"><label class="field-label">البداية</label><input name="start" class="input" dir="ltr" required value="${escapeHtml(s.start)}" /></div>
              <div class="field"><label class="field-label">النهاية</label><input name="end" class="input" dir="ltr" required value="${escapeHtml(s.end)}" /></div>
              <div class="field"><label class="field-label">نص الوقت</label><input name="timeLabel" class="input" required value="${escapeHtml(s.timeLabel)}" /></div>
            </div>
            <button type="submit" class="btn btn-primary">حفظ التعديل المعتمد</button>
          </form>
        `
      });
    }
    return;
  }

  // Tasks
  if (e.target.closest('#addManualTaskBtn')) {
    openModal({
      title: 'إضافة مهمة إدارية يدوية',
      bodyHtml: `
        <form id="manualTaskForm" class="stack-sm">
          <div class="field"><label class="field-label">عنوان المهمة</label><input name="title" class="input" required /></div>
          <div class="field"><label class="field-label">التفاصيل</label><textarea name="description" class="textarea"></textarea></div>
          <div class="grid grid-3">
            <div class="field"><label class="field-label">المسؤول</label>
              <select name="assigneeRole" class="select"><option value="owner">محسن (المالك)</option><option value="rep" selected>ممثل الشعبة</option><option value="assistant">مساعد الممثل</option></select>
            </div>
            <div class="field"><label class="field-label">الأولوية</label>
              <select name="priority" class="select"><option value="normal">عادية</option><option value="high">عالية</option><option value="low">منخفضة</option></select>
            </div>
            <div class="field"><label class="field-label">المادة</label>
              <select name="subjectId" class="select"><option value="">عام</option>${store.state.courses.map(c => `<option value="${c.id}">${c.code}</option>`).join('')}</select>
            </div>
          </div>
          <button type="submit" class="btn btn-primary">حفظ المهمة</button>
        </form>
      `
    });
    return;
  }
  const toggleTask = e.target.closest('[data-toggle-task-done]');
  if (toggleTask) {
    const t = store.state.tasks.find(x => x.id === toggleTask.dataset.toggleTaskDone);
    if (t) {
      try {
        await store.saveManualTask({ ...t, status: t.status === 'done' ? 'open' : 'done' });
        showToast('تم تحديث حالة المهمة.');
      } catch (err) { showToast(err.message, 'error'); }
    }
    return;
  }
  const delTask = e.target.closest('[data-del-task]');
  if (delTask) {
    try { await store.softDeleteEntity('tasks', delTask.dataset.delTask, 'manageTasks'); showToast('تم نقل المهمة إلى سلة المحذوفات.'); }
    catch (err) { showToast(err.message, 'error'); }
    return;
  }

  // Trash
  const restoreTr = e.target.closest('[data-restore-trash]');
  if (restoreTr) {
    try { await store.restoreFromTrash(restoreTr.dataset.restoreTrash); showToast('تمت الاستعادة بنجاح.'); }
    catch (err) { showToast(err.message, 'error'); }
    return;
  }
  const purgeTr = e.target.closest('[data-purge-trash]');
  if (purgeTr) {
    if (confirm('تحذير: الحذف النهائي لا يمكن التراجع عنه. هل تريد المتابعة؟')) {
      try { await store.permanentlyDeleteTrash(purgeTr.dataset.purgeTrash); showToast('تم الحذف النهائي.'); }
      catch (err) { showToast(err.message, 'error'); }
    }
    return;
  }

  // Archive
  if (e.target.closest('#startNewSemesterBtn')) {
    openModal({
      title: 'بدء فصل دراسي جديد وأرشفة الفصل الحالي',
      bodyHtml: `
        <form id="newSemesterForm" class="stack-sm">
          <div class="callout"><span>سيُؤرشف الفصل الحالي دون حذف أي ملف أو واجب، ولن تختلط بيانات الجدول أو السمنرات بالفصل الجديد.</span></div>
          <div class="field"><label class="field-label">معرّف الفصل (مثال: 2026-2027-s2)</label><input name="id" class="input" dir="ltr" required placeholder="2026-2027-s2" /></div>
          <div class="grid grid-2">
            <div class="field"><label class="field-label">السنة الدراسية</label><input name="academicYear" class="input" required value="2026 / 2027" /></div>
            <div class="field"><label class="field-label">اسم الفصل</label><input name="name" class="input" required value="الفصل الثاني" /></div>
          </div>
          <label class="row-wrap" style="font-size:0.86rem;"><input type="checkbox" name="copySchedule" /><span>نسخ هيكل جدول الفصل السابق كبداية للفصل الجديد</span></label>
          <button type="submit" class="btn btn-primary">تفعيل الفصل الجديد</button>
        </form>
      `
    });
    return;
  }
  const actSem = e.target.closest('[data-activate-semester]');
  if (actSem) {
    try { await store.activateSemester(actSem.dataset.activateSemester); showToast('تم تفعيل الفصل المحدد.'); }
    catch (err) { showToast(err.message, 'error'); }
    return;
  }

  // Accounts
  const togAdm = e.target.closest('[data-toggle-admin-active]');
  if (togAdm) {
    const target = store.state.admins.find(a => a.id === togAdm.dataset.toggleAdminActive);
    if (target) {
      try {
        await store.updateAdminAccount(target.id, { active: !target.active });
        showToast(`تم ${target.active ? 'تعطيل' : 'تفعيل'} حساب ${target.displayName}.`);
      } catch (err) { showToast(err.message, 'error'); }
    }
    return;
  }

  // Backup
  if (e.target.closest('#exportBackupBtn')) {
    try {
      const snap = store.exportBackup();
      downloadJsonFile(snap, `section-b-portal-backup-${snap.exportedAt.slice(0, 10)}.json`);
      showToast('تم تصدير النسخة الاحتياطية بنجاح.');
    } catch (err) { showToast(err.message, 'error'); }
    return;
  }
  if (e.target.closest('#confirmApplyRestoreBtn') && adminUi.backupRestoreRaw) {
    if (confirm('هل أنت متأكد من استبدال البيانات الحالية بالنسخة الاحتياطية التي عاينتها؟')) {
      try {
        await store.applyRestore(adminUi.backupRestoreRaw);
        adminUi.backupRestorePreview = null;
        adminUi.backupRestoreRaw = null;
        showToast('تمت استعادة النسخة الاحتياطية بنجاح.');
      } catch (err) { showToast(err.message, 'error'); }
    }
    return;
  }
  if (e.target.closest('#cancelRestoreBtn')) {
    adminUi.backupRestorePreview = null;
    adminUi.backupRestoreRaw = null;
    renderAdminApp();
    return;
  }
});

// Change events (checkboxes, file inputs, selects)
document.addEventListener('change', async (e) => {
  if (e.target.id === 'pdfIncludeDraftsChk') { adminUi.includeDraftsInPdf = e.target.checked; return; }
  if (e.target.id === 'pdfIncludeArchivedChk') { adminUi.includeArchivedInPdf = e.target.checked; return; }
  if (e.target.id === 'semImportSubjectSelect') { adminUi.seminarImportSubject = e.target.value; return; }

  // Granular permission toggle
  if (e.target.dataset.permAdmin && e.target.dataset.permKey) {
    const aid = e.target.dataset.permAdmin;
    const key = e.target.dataset.permKey;
    try {
      await store.updateAdminAccount(aid, { permissions: { [key]: e.target.checked } });
      showToast('تم تحديث الصلاحية.');
    } catch (err) {
      e.target.checked = !e.target.checked;
      showToast(err.message, 'error');
    }
    return;
  }

  // Quiz JSON file import preview
  if (e.target.id === 'quizImportFileInput') {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.json')) {
      adminUi.quizImportPreview = { ok: false, errors: [{ path: 'file', message: 'يُقبل ملف JSON فقط (تُرفض الملفات التنفيذية و HTML/JS).' }] };
      adminUi.quizImportRaw = null;
      renderAdminApp();
      return;
    }
    const text = await file.text();
    adminUi.quizImportRaw = text;
    adminUi.quizImportPreview = validateQuizImport(text, {
      existingQuizzes: store.state.practiceQuizzes,
      byteLength: file.size,
      activeSemesterId: store.state.portalSettings.activeSemesterId
    });
    renderAdminApp();
    return;
  }

  // Seminar JSON/CSV import preview
  if (e.target.id === 'semImportFileInput') {
    const file = e.target.files?.[0];
    if (!file) return;
    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.json') && !lower.endsWith('.csv')) {
      adminUi.seminarImportPreview = { ok: false, errors: [{ row: 0, message: 'يُقبل ملف JSON أو CSV فقط.' }] };
      adminUi.seminarImportRaw = null;
      renderAdminApp();
      return;
    }
    const format = lower.endsWith('.csv') ? 'csv' : 'json';
    const text = await file.text();
    adminUi.seminarImportFormat = format;
    adminUi.seminarImportRaw = text;
    adminUi.seminarImportPreview = validateSeminarImport(text, {
      format,
      targetSubjectId: adminUi.seminarImportSubject,
      existingGroups: store.state.seminars,
      activeSemesterId: store.state.portalSettings.activeSemesterId,
      byteLength: file.size
    });
    renderAdminApp();
    return;
  }

  // Backup restore preview
  if (e.target.id === 'restoreBackupInput') {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    adminUi.backupRestoreRaw = text;
    try {
      adminUi.backupRestorePreview = store.previewRestore(text);
    } catch (err) {
      adminUi.backupRestorePreview = { ok: false, errors: [err.message] };
    }
    renderAdminApp();
    return;
  }
});

// Form submissions
document.addEventListener('submit', async (e) => {
  const form = e.target;
  e.preventDefault();
  const fd = new FormData(form);
  const v = Object.fromEntries(fd.entries());

  try {
    if (form.id === 'firebaseLoginForm') {
      await store.login({ email: v.email, password: v.password });
      showToast('تم تسجيل الدخول بنجاح.');
    } else if (form.id === 'courseForm') {
      await store.saveCourse(v);
      closeModal();
      showToast('تم تحديث بيانات المادة.');
    } else if (form.id === 'materialForm') {
      const access = v.accessVerifiedPublic === 'true' ? true : (v.accessVerifiedPublic === 'false' ? false : null);
      await store.saveMaterial({ ...v, accessVerifiedPublic: access });
      closeModal();
      showToast('تم حفظ المحاضرة / الملف.');
    } else if (form.id === 'mathHwForm') {
      const attachments = [];
      if (v.attachmentUrl) attachments.push({ title: 'مرجع مرفق', url: v.attachmentUrl, type: 'drive' });
      const imgFile = document.getElementById('mathImageUpload')?.files?.[0];
      if (imgFile) {
        const check = validateUploadFile(imgFile, { maxBytes: 2 * 1024 * 1024, allowedMimes: ['image/png', 'image/jpeg', 'image/webp'] });
        if (!check.ok) throw new Error(check.error);
        const dataUrl = await new Promise((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(fr.result);
          fr.onerror = () => reject(new Error('تعذر قراءة الصورة.'));
          fr.readAsDataURL(imgFile);
        });
        attachments.push({ title: imgFile.name, url: dataUrl, type: 'image' });
      }
      await store.saveMathHomework({ ...v, attachments });
      closeModal();
      showToast('تم حفظ واجب الرياضيات.');
    } else if (form.id === 'announcementForm') {
      await store.saveAnnouncement({ ...v, pinned: fd.get('pinned') === 'on' });
      closeModal();
      showToast('تم حفظ التبليغ.');
    } else if (form.id === 'examForm') {
      const dateISO = v.datetime ? baghdadLocalInputToISO(v.datetime) : null;
      const reviewLinks = v.reviewUrl ? [{ title: 'ملف مراجعة', url: v.reviewUrl }] : [];
      await store.saveExamAnnouncement({ ...v, dateISO, reviewLinks });
      closeModal();
      showToast('تم حفظ إعلان الموعد.');
    } else if (form.id === 'postponeExamForm') {
      const ex = store.state.examAnnouncements.find(x => x.id === v.id);
      const newDateISO = v.newDatetime ? baghdadLocalInputToISO(v.newDatetime) : null;
      await store.saveExamAnnouncement({ ...ex, status: 'postponed', dateISO: newDateISO, postponementReason: v.reason });
      closeModal();
      showToast('تم تسجيل تأجيل الموعد مع حفظ الموعد السابق.');
    } else if (form.id === 'seminarGroupForm') {
      const members = [v.member1, v.member2, v.member3, v.member4].map(x => String(x || '').trim()).filter(Boolean);
      const scheduledDateISO = v.datetime ? baghdadLocalInputToISO(v.datetime) : null;
      const attachments = v.attUrl ? [{ title: v.attTitle || 'مرفق المجموعة', url: v.attUrl }] : [];
      await store.saveSeminarGroup({ ...v, members, scheduledDateISO, attachments });
      closeModal();
      showToast('تم حفظ مجموعة السمنار.');
    } else if (form.id === 'postponeSeminarForm') {
      const g = store.state.seminars.find(x => x.id === v.id);
      const newDateISO = v.newDatetime ? baghdadLocalInputToISO(v.newDatetime) : null;
      await store.saveSeminarGroup({ ...g, status: 'postponed', scheduledDateISO: newDateISO, postponementReason: v.reason });
      closeModal();
      showToast('تم تأجيل موعد المجموعة مع الحفاظ على ترتيب الدور.');
    } else if (form.id === 'manualQuizForm') {
      const opts = [
        { id: 'a', text: v.q1OptA },
        { id: 'b', text: v.q1OptB },
        ...(v.q1OptC ? [{ id: 'c', text: v.q1OptC }] : []),
        ...(v.q1OptD ? [{ id: 'd', text: v.q1OptD }] : [])
      ];
      await store.savePracticeQuiz({
        schemaVersion: 'quiz.v1',
        id: v.id,
        subjectId: v.subjectId,
        title: v.title,
        answerVisibility: v.answerVisibility,
        sourceAttribution: v.sourceAttribution,
        questions: [{
          id: 'q1',
          type: 'single_choice',
          prompt: v.q1Prompt,
          options: opts,
          correctOptionId: v.q1Correct,
          points: Number(v.q1Points) || 2,
          explanation: v.q1Exp
        }]
      });
      closeModal();
      showToast('تم إنشاء الاختبار التدريبي كمسودة.');
    } else if (form.id === 'scheduleSlotForm') {
      await store.saveScheduleSlot(v);
      closeModal();
      showToast('تم حفظ تعديل الجدول المعتمد.');
    } else if (form.id === 'manualTaskForm') {
      await store.saveManualTask(v);
      closeModal();
      showToast('تمت إضافة المهمة.');
    } else if (form.id === 'newSemesterForm') {
      await store.startNewSemester({
        id: v.id,
        academicYear: v.academicYear,
        name: v.name,
        copySchedule: fd.get('copySchedule') === 'on'
      });
      closeModal();
      showToast('تم الانتقال إلى الفصل الجديد وأرشفة الفصل السابق بنجاح.');
    } else if (form.id === 'portalSettingsForm') {
      await store.updatePortalSettings(v);
      showToast('تم حفظ إعدادات البوابة.');
    }
  } catch (err) {
    showToast(err.message || 'تعذر تنفيذ العملية.', 'error');
  }
});

// Boot Admin App
initChrome();
store.subscribe(() => renderAdminApp());
store.init().then(() => renderAdminApp()).catch(err => {
  document.getElementById('adminRoot').innerHTML = `<div class="container" style="padding-block:40px;"><div class="callout callout-danger">${icon('alert', 18)}<span>${escapeHtml(err.message)}</span></div></div>`;
});
