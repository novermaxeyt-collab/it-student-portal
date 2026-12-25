import {
  DAYS_AR,
  EXAM_STATUSES,
  MATERIAL_CATEGORIES,
  PORTAL_BUILD_META,
  SEMINAR_STATUSES,
  TOPIC_SOURCES
} from '../core/constants.js';
import { escapeHtml } from '../core/sanitize.js';
import { PortalStore } from '../core/store.js';
import {
  computeCountdown,
  formatBaghdadDateTime,
  getBaghdadParts
} from '../core/time.js';
import {
  getExamTypeLabel,
  partitionExamAnnouncements
} from '../features/announcements-exams.js';
import {
  buildMathBookletHtml,
  openMathBookletPrintWindow,
  renderMathSafeHtml,
  selectMathHomeworksForBooklet
} from '../features/math-pdf.js';
import {
  loadLocalQuizAttempts,
  saveLocalQuizAttempt
} from '../features/quiz-engine.js';
import { resolveHomeScheduleSummary } from '../features/schedule-summary.js';
import {
  findNextUpcomingSeminar,
  listPublicSeminars
} from '../features/seminar-engine.js';
import { icon } from './icons.js';
import { bindModalAccessibility, showToast } from './modal.js';

const THEME_KEY = 'section_b_theme_v1';
const store = new PortalStore({ firebaseConfig: window.PORTAL_FIREBASE || null });

const uiState = {
  searchQuery: '',
  courseSubTab: 'lectures',
  mathRevealed: new Set(),
  examsTab: 'announcements',
  examCourseFilter: '',
  seminarCourseFilter: '',
  seminarSearch: '',
  archiveSemesterId: '',
  activeQuizId: null,
  quizAnswers: {},
  quizCurrentIndex: 0,
  quizResult: null,
  quizImmediateChecked: new Set(),
  quizImmediateKeys: null,
  quizImmediateKeysForId: null
};

let lastHomeScheduleSignature = '';
let scheduleTransitionTimerId = null;

function registerBuildMeta() {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.portalBuild = PORTAL_BUILD_META.version;
  }
  if (typeof window !== 'undefined') {
    window.__PORTAL_BUILD__ = { ...PORTAL_BUILD_META };
  }
}

function applyTheme(mode) {
  document.documentElement.classList.toggle('dark', mode === 'dark');
  try { localStorage.setItem(THEME_KEY, mode); } catch { /* ignore */ }
  const btn = document.getElementById('themeToggleBtn');
  if (btn) {
    btn.innerHTML = icon(mode === 'dark' ? 'sun' : 'moon', 17);
    btn.setAttribute('aria-label', mode === 'dark' ? 'الوضع الفاتح' : 'الوضع الداكن');
  }
}

function initStaticChrome() {
  const navSpecs = [
    ['home', 'home', 'الرئيسية'],
    ['courses', 'book', 'المواد'],
    ['schedule', 'calendar', 'الجدول'],
    ['exams', 'clipboard', 'الكوزات'],
    ['seminars', 'users', 'السمنرات'],
    ['archive', 'archive', 'الأرشيف']
  ];
  for (const [key, ic, label] of navSpecs) {
    const desk = document.getElementById(`nav-${key}`);
    if (desk) desk.innerHTML = `${icon(ic, 16)}<span>${label}</span>`;
    const mob = document.getElementById(`mob-${key}`);
    if (mob) mob.innerHTML = `${icon(ic, 18)}<span>${label}</span>`;
  }
  const adminLink = document.getElementById('adminPortalLink');
  if (adminLink) adminLink.innerHTML = `${icon('shield', 15)}<span>الإدارة</span>`;

  const savedTheme = (() => { try { return localStorage.getItem(THEME_KEY); } catch { return null; } })();
  applyTheme(savedTheme || 'dark');

  document.getElementById('themeToggleBtn')?.addEventListener('click', () => {
    applyTheme(document.documentElement.classList.contains('dark') ? 'light' : 'dark');
  });

  bindModalAccessibility();
}

function updateClock() {
  const el = document.getElementById('baghdadClockChip');
  if (!el) return;
  const parts = getBaghdadParts(new Date());
  if (parts) el.textContent = `${parts.dayNameAr} · ${parts.timeStr}`;
}

function parseRoute() {
  const raw = decodeURIComponent((location.hash || '#home').replace(/^#\/?/, '')).trim();
  const parts = raw.split('/').filter(Boolean);
  const head = parts[0] || 'home';
  if (head === 'course' && parts[1]) return { view: 'course', courseId: parts[1].toUpperCase(), tab: parts[2] || null };
  if (head === 'quiz' && parts[1]) return { view: 'quiz', quizId: parts[1] };
  if (['home', 'courses', 'schedule', 'exams', 'seminars', 'archive'].includes(head)) return { view: head };
  return { view: 'home' };
}

function highlightActiveNav(route) {
  const navKey = route.view === 'course' ? 'courses' : (route.view === 'quiz' ? 'exams' : route.view);
  document.querySelectorAll('[data-route]').forEach(link => {
    if (link.dataset.route === navKey) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}

function courseById(pub, id) {
  return pub.courses.find(c => c.id === id) || null;
}

function courseChip(course) {
  if (!course) return '<span class="badge">عام</span>';
  return `<span class="badge" style="border-color:${escapeHtml(course.accent)}50; background:${escapeHtml(course.accentSoft)}; color:var(--ink);">
    <span class="course-dot" style="background:${escapeHtml(course.accent)};"></span>
    <span>${escapeHtml(course.nameAr)}</span>
  </span>`;
}

function examStatusBadge(exam) {
  if (exam.status === 'cancelled') return `<span class="badge badge-danger">${EXAM_STATUSES.cancelled}</span>`;
  if (exam.status === 'postponed') return `<span class="badge badge-warn">${EXAM_STATUSES.postponed}</span>`;
  if (exam.status === 'completed') return `<span class="badge badge-ok">${EXAM_STATUSES.completed}</span>`;
  if (exam._display?.bucket === 'past') return '<span class="badge">منتهي</span>';
  if (exam._display?.isToday) return '<span class="badge badge-accent">اليوم</span>';
  return `<span class="badge badge-accent">${EXAM_STATUSES.upcoming}</span>`;
}

function seminarStatusBadge(status) {
  if (status === 'presented') return `<span class="badge badge-ok">${SEMINAR_STATUSES.presented}</span>`;
  if (status === 'scheduled') return `<span class="badge badge-accent">${SEMINAR_STATUSES.scheduled}</span>`;
  if (status === 'postponed') return `<span class="badge badge-warn">${SEMINAR_STATUSES.postponed}</span>`;
  if (status === 'cancelled') return `<span class="badge badge-danger">${SEMINAR_STATUSES.cancelled}</span>`;
  return `<span class="badge">${SEMINAR_STATUSES.unscheduled}</span>`;
}

// Compact scannable material row (replaces verbose multi-line card)
function renderMaterialRow(mat) {
  const catLabel = MATERIAL_CATEGORIES[mat.category] || 'ملف';
  return `
    <div class="list-row">
      <div style="min-width:0; flex:1;">
        <div style="font-weight:500; font-size:0.92rem;" class="wrap-anywhere">${escapeHtml(mat.title)}</div>
        <div class="row-wrap" style="margin-top:4px; gap:6px;">
          <span class="badge">${escapeHtml(catLabel)}</span>
          ${mat.accessVerifiedPublic === false ? '<span class="badge badge-danger">يحتاج صلاحية</span>' : ''}
        </div>
      </div>
      ${mat.url ? `
        <a href="${escapeHtml(mat.url)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-primary" style="flex-shrink:0;">
          ${icon('external', 14)}<span>فتح</span>
        </a>
      ` : '<span class="badge">بلا رابط</span>'}
    </div>
  `;
}

function renderExamCard(ex, pub) {
  const course = courseById(pub, ex.subjectId);
  const hasDate = Boolean(ex.dateISO);
  const dateText = hasDate
    ? formatBaghdadDateTime(ex.dateISO)
    : (ex.status === 'postponed' ? 'الموعد الجديد لم يُحدد بعد' : 'غير محدد');

  return `
    <article class="card card-pad stack-sm">
      <div class="row-between">
        <div class="row-wrap">
          ${courseChip(course)}
          <span class="badge">${escapeHtml(getExamTypeLabel(ex.type))}</span>
          ${examStatusBadge(ex)}
        </div>
        ${ex.room ? `<span class="badge mono">${escapeHtml(ex.room)}</span>` : ''}
      </div>
      <h3 style="margin:0; font-size:0.98rem;" class="wrap-anywhere">${escapeHtml(ex.title)}</h3>
      ${ex.topics ? `<div class="field-hint wrap-anywhere"><strong>المطلوب:</strong> ${escapeHtml(ex.topics)}</div>` : ''}
      <div class="row-between field-hint" style="padding:8px 10px; border-radius:var(--radius-sm); background:var(--surface-2);">
        <span>${icon('clock', 14)} ${escapeHtml(dateText)}</span>
        ${ex.status === 'postponed' && ex.previousDateISO ? `<span style="text-decoration:line-through;">${escapeHtml(formatBaghdadDateTime(ex.previousDateISO, { includeWeekday: false }))}</span>` : ''}
      </div>
      ${ex.postponementReason ? `<div class="field-hint">السبب: ${escapeHtml(ex.postponementReason)}</div>` : ''}
      ${(ex.reviewLinks || []).length ? `
        <div class="row-wrap">${ex.reviewLinks.map(rl => `<a href="${escapeHtml(rl.url)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">${icon('external', 13)}<span>${escapeHtml(rl.title)}</span></a>`).join('')}</div>
      ` : ''}
    </article>
  `;
}

function renderSeminarCard(grp, pub, isNext = false) {
  const course = courseById(pub, grp.subjectId);
  const dateDisplay = grp.scheduledDateISO
    ? formatBaghdadDateTime(grp.scheduledDateISO)
    : (grp.status === 'postponed' ? 'الموعد الجديد لم يُحدد بعد' : 'غير مجدول');

  return `
    <article class="card card-pad stack-sm" ${isNext ? 'style="border-color:var(--accent);"' : ''}>
      <div class="row-between">
        <div class="row-wrap">
          <span class="badge badge-accent mono">كروب #${escapeHtml(grp.groupNumber)}</span>
          <span class="badge mono">الدور ${escapeHtml(grp.turnOrder)}</span>
          ${course ? courseChip(course) : ''}
          ${isNext ? '<span class="badge badge-ok">القادم</span>' : ''}
        </div>
        ${seminarStatusBadge(grp.status)}
      </div>

      <div style="font-weight:600; font-size:0.95rem;" class="wrap-anywhere">
        ${grp.topic ? escapeHtml(grp.topic) : '<span class="field-hint">الموضوع غير محدد بعد</span>'}
      </div>

      <div class="row-wrap">
        ${(grp.members || []).map(name => `<span class="badge">${escapeHtml(name)}</span>`).join('')}
      </div>

      <div class="row-between field-hint" style="padding-top:8px; border-top:1px solid var(--border);">
        <span>${icon('calendar', 14)} ${escapeHtml(dateDisplay)}</span>
        <span>${escapeHtml(TOPIC_SOURCES[grp.topicSource] || '')}</span>
      </div>
      ${grp.postponementReason ? `<div class="field-hint">سبب التأجيل: ${escapeHtml(grp.postponementReason)}</div>` : ''}
      ${(grp.attachments || []).length ? `
        <div class="row-wrap">
          ${grp.attachments.map(att => `<a href="${escapeHtml(att.url)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">${icon('file', 14)}<span>${escapeHtml(att.title || 'ملف السمنار')}</span></a>`).join('')}
        </div>
      ` : ''}
    </article>
  `;
}

// ============================================================================
// HOME VIEW — Approved Order:
//   1. Announcements (التبليغات)
//   2. Upcoming Quizzes & Exams (الكوزات والامتحانات القادمة)
//   3. Courses Navigation Cards (بطاقات المواد — بدون قائمة ملفات المحاضرات)
//   4. Dynamic Baghdad Schedule Summary (ملخص الجدول الدراسي — آخر قسم قبل التذييل)
// ============================================================================
function renderScheduleSummaryInner(pub, summary) {
  if (summary.kind === 'empty' || summary.kind === 'invalid_time') {
    return `
      <div class="panel-head">
        <h2 class="panel-title">${icon('calendar', 17)} ${escapeHtml(summary.heading)}</h2>
        <a href="#schedule" class="btn btn-sm btn-ghost">الجدول الكامل</a>
      </div>
      <p class="field-hint" style="margin:0;">${escapeHtml(summary.message)}</p>
    `;
  }

  return `
    <div class="row-between">
      <div class="row-wrap">
        <h2 class="panel-title">${icon('calendar', 17)} ${escapeHtml(summary.heading)}</h2>
        <span class="badge ${summary.isToday ? 'badge-accent' : ''}">${escapeHtml(summary.dateLabelAr)}</span>
      </div>
      <a href="#schedule" class="btn btn-sm btn-ghost">الجدول الكامل</a>
    </div>
    <div class="grid grid-2">
      ${summary.slots.map(s => {
        const c = courseById(pub, s.subjectId);
        return `<a href="#course/${escapeHtml(s.subjectId)}" class="list-row" style="background:var(--surface-2);">
          <div>
            <strong>${escapeHtml(c?.nameAr || s.subjectId)}</strong>
            <div class="field-hint">${escapeHtml(c?.instructor || '')}</div>
          </div>
          <div style="text-align:left;">
            <div class="mono" style="font-size:0.82rem; font-weight:600;">${escapeHtml(s.timeLabel)}</div>
            <span class="badge mono">${escapeHtml(s.room)}</span>
          </div>
        </a>`;
      }).join('')}
    </div>
  `;
}

function scheduleSignature(summary) {
  const slotIds = (summary.slots || []).map(s => `${s.id}:${s.start}-${s.end}`).join(',');
  return `${summary.kind}|${summary.dateKey || ''}|${slotIds}`;
}

function renderHomeView(pub) {
  const semId = pub.portalSettings.activeSemesterId;
  const activeAnns = pub.announcements
    .filter(a => a.semesterId === semId)
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
  const activeExams = pub.examAnnouncements.filter(e => e.semesterId === semId);
  const { upcoming: upcomingExams, postponedTbd } = partitionExamAnnouncements(activeExams);
  const nearestExam = upcomingExams[0] || null;
  const activeMathHws = selectMathHomeworksForBooklet(pub.mathHomeworks, { semesterId: semId });
  const activeQuizzes = pub.practiceQuizzes.filter(q => q.semesterId === semId);
  const activeSeminars = listPublicSeminars(pub.seminars, { semesterId: semId });

  const scheduleSummary = resolveHomeScheduleSummary(pub.schedule, { semesterId: semId, nowInput: new Date() });
  lastHomeScheduleSignature = scheduleSignature(scheduleSummary);

  // Quick Search Results (shown only while searching >= 2 chars)
  const q = uiState.searchQuery.trim().toLowerCase();
  let searchResultsHtml = '';
  if (q.length >= 2) {
    const mats = pub.materials.filter(m => m.semesterId === semId && `${m.title} ${m.subjectId}`.toLowerCase().includes(q));
    const hws = activeMathHws.filter(h => `${h.title} ${h.topic}`.toLowerCase().includes(q));
    const sems = listPublicSeminars(pub.seminars, { semesterId: semId, searchStudent: uiState.searchQuery });
    const qzs = activeQuizzes.filter(x => `${x.title} ${x.subjectId}`.toLowerCase().includes(q));
    const total = mats.length + hws.length + sems.length + qzs.length;

    searchResultsHtml = `
      <section class="card card-pad stack-sm">
        <div class="row-between">
          <strong style="font-size:0.92rem;">نتائج البحث (${total})</strong>
          <button type="button" class="btn btn-sm btn-ghost" id="clearHomeSearchBtn">مسح</button>
        </div>
        ${total === 0 ? '<p class="field-hint" style="margin:0;">لا توجد نتائج مطابقة.</p>' : `
          <div class="stack-sm">
            ${mats.slice(0, 4).map(m => `<a href="#course/${escapeHtml(m.subjectId)}/lectures" class="list-row"><span class="wrap-anywhere">${escapeHtml(m.title)}</span><span class="badge mono">${escapeHtml(m.subjectId)}</span></a>`).join('')}
            ${hws.slice(0, 3).map(h => `<a href="#course/MT101/homework" class="list-row"><span>واجب #${escapeHtml(h.number)}: ${escapeHtml(h.title)}</span><span class="badge badge-accent">رياضيات</span></a>`).join('')}
            ${qzs.slice(0, 3).map(x => `<a href="#quiz/${escapeHtml(x.id)}" class="list-row"><span>${escapeHtml(x.title)}</span><span class="badge badge-ok">اختبار</span></a>`).join('')}
            ${sems.slice(0, 4).map(g => `<a href="#seminars" class="list-row"><span>كروب #${escapeHtml(g.groupNumber)} (${escapeHtml(g.subjectId)}) — ${escapeHtml((g.members || []).join('، '))}</span><span class="badge">سمنار</span></a>`).join('')}
          </div>
        `}
      </section>
    `;
  }

  const nearestCountdownHtml = nearestExam && nearestExam.dateISO ? (() => {
    const cd = computeCountdown(nearestExam.dateISO);
    return `
      <div class="countdown-cells" id="homeNearestCountdown" style="max-width:260px;">
        <div class="countdown-cell"><div class="countdown-num">${cd.days}</div><div class="countdown-lbl">يوم</div></div>
        <div class="countdown-cell"><div class="countdown-num">${cd.hours}</div><div class="countdown-lbl">ساعة</div></div>
        <div class="countdown-cell"><div class="countdown-num">${cd.mins}</div><div class="countdown-lbl">دقيقة</div></div>
      </div>
    `;
  })() : '';

  const homeExamsList = [...upcomingExams, ...postponedTbd];

  return `
    <div class="stack-lg">
      <!-- Compact Header & Search -->
      <section class="stack-sm">
        <div class="row-between">
          <div>
            <h1 style="margin:0; font-size:1.3rem;">بوابة شعبة B</h1>
            <div class="field-hint">${escapeHtml(pub.portalSettings.academicYear)} · ${escapeHtml(pub.portalSettings.semesterName)}</div>
          </div>
          <div class="row-wrap">
            <a href="#course/MT101/homework" class="btn btn-sm btn-primary">${icon('sigma', 15)}<span>دفتر الرياضيات</span></a>
            <a href="${escapeHtml(pub.portalSettings.driveRootUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">${icon('external', 14)}<span>Drive</span></a>
          </div>
        </div>
        <div class="search-wrap">
          ${icon('search', 17)}
          <input id="homeQuickSearch" type="search" class="input" aria-label="بحث سريع" placeholder="ابحث عن ملزمة، واجب رياضيات، اختبار، أو اسم طالب…" value="${escapeHtml(uiState.searchQuery)}" />
        </div>
      </section>

      ${searchResultsHtml}

      <!-- 1. Announcements FIRST -->
      <section id="homeAnnouncementsSection" class="card card-pad stack-sm">
        <div class="panel-head">
          <h2 class="panel-title">${icon('megaphone', 17)} التبليغات</h2>
          ${activeAnns.length ? `<span class="badge mono">${activeAnns.length}</span>` : ''}
        </div>
        ${activeAnns.length ? activeAnns.slice(0, 4).map(a => {
          const course = a.subjectId ? courseById(pub, a.subjectId) : null;
          return `
            <article style="padding:11px 13px; border-radius:var(--radius-sm); background:var(--surface-2); border:1px solid var(--border);">
              <div class="row-between" style="margin-bottom:4px;">
                <strong style="font-size:0.94rem;" class="wrap-anywhere">${escapeHtml(a.title)}</strong>
                <div class="row-wrap" style="gap:6px;">
                  ${course ? courseChip(course) : ''}
                  ${a.pinned ? '<span class="badge badge-accent">مثبت</span>' : ''}
                </div>
              </div>
              <p class="field-hint wrap-anywhere" style="margin:0;">${escapeHtml(a.body)}</p>
            </article>
          `;
        }).join('') : '<p class="field-hint" style="margin:0;">لا توجد تبليغات منشورة حالياً.</p>'}
      </section>

      <!-- 2. Upcoming Quizzes & Exams SECOND -->
      <section id="homeExamsSection" class="stack-sm">
        <div class="panel-head">
          <h2 class="panel-title">${icon('clipboard', 17)} الكوزات والامتحانات القادمة</h2>
          <a href="#exams" class="btn btn-sm btn-ghost">كل الكوزات</a>
        </div>
        ${nearestCountdownHtml}
        ${homeExamsList.length
          ? `<div class="grid grid-2">${homeExamsList.slice(0, 4).map(ex => renderExamCard(ex, pub)).join('')}</div>`
          : `<div class="card card-pad"><p class="field-hint" style="margin:0;">لا توجد مواعيد كوزات أو امتحانات قادمة مسجلة حالياً.</p></div>`}
      </section>

      <!-- 3. Courses Navigation Cards (NO lectures/materials file list on Home!) -->
      <section id="homeCoursesSection" class="stack-sm">
        <div class="panel-head">
          <h2 class="panel-title">${icon('book', 17)} المواد الدراسية</h2>
          <a href="#courses" class="btn btn-sm btn-ghost">عرض الكل</a>
        </div>
        <div class="grid grid-3">
          ${pub.courses.map(c => renderCourseCard(c, pub)).join('')}
        </div>
        <div class="grid grid-3">
          <a href="#course/MT101/homework" class="list-row" style="background:var(--surface-2);">
            <span>دفتر واجبات الرياضيات 1</span>
            <span class="badge badge-accent mono">${activeMathHws.length} واجب</span>
          </a>
          <a href="#exams" class="list-row" style="background:var(--surface-2);">
            <span>الاختبارات التدريبية</span>
            <span class="badge mono">${activeQuizzes.length} اختبار</span>
          </a>
          <a href="#seminars" class="list-row" style="background:var(--surface-2);">
            <span>السمنرات وكروبات الشعبة</span>
            <span class="badge mono">${activeSeminars.length} كروب</span>
          </a>
        </div>
      </section>

      <!-- 4. Dynamic Baghdad Schedule Summary LAST (Right Before Footer!) -->
      <section id="homeScheduleSummarySection" class="card card-pad stack-sm" data-schedule-kind="${escapeHtml(scheduleSummary.kind)}" data-schedule-date-key="${escapeHtml(scheduleSummary.dateKey || '')}" style="${scheduleSummary.isToday ? 'border-color:color-mix(in srgb, var(--accent) 42%, var(--border));' : ''}">
        ${renderScheduleSummaryInner(pub, scheduleSummary)}
      </section>
    </div>
  `;
}

function renderCourseCard(course, pub) {
  const semId = pub.portalSettings.activeSemesterId;
  const matCount = pub.materials.filter(m => m.subjectId === course.id && m.semesterId === semId).length;
  const slot = pub.schedule.find(s => s.subjectId === course.id);

  return `
    <a href="#course/${escapeHtml(course.id)}" class="course-card" style="border-top:3px solid ${escapeHtml(course.accent)};">
      <div class="stack-sm" style="gap:6px;">
        <div class="row-between">
          <span class="badge mono">${escapeHtml(course.code)}</span>
          ${slot ? `<span class="field-hint mono">${DAYS_AR[slot.day]} · ${escapeHtml(slot.room)}</span>` : ''}
        </div>
        <div>
          <div style="font-size:1rem; font-weight:600;">${escapeHtml(course.nameAr)}</div>
          <div class="field-hint">${escapeHtml(course.instructor)}</div>
        </div>
      </div>
      <div class="row-between field-hint" style="padding-top:8px; border-top:1px solid var(--border);">
        <span>${matCount} ملف</span>
        <span style="color:var(--accent);">فتح المادة ←</span>
      </div>
    </a>
  `;
}

// ============================================================================
// COURSES & COURSE DETAIL
// ============================================================================
function renderCoursesView(pub) {
  return `
    <div class="stack">
      <div class="row-between">
        <h1 style="margin:0; font-size:1.3rem;">المواد الدراسية — شعبة B</h1>
        <a href="${escapeHtml(pub.portalSettings.driveRootUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">${icon('external', 14)}<span>Drive</span></a>
      </div>
      <div class="grid grid-3">${pub.courses.map(c => renderCourseCard(c, pub)).join('')}</div>
    </div>
  `;
}

function renderCourseDetailView(pub, courseId, routeTab) {
  const course = courseById(pub, courseId);
  if (!course) return `<div class="empty-state"><h3>المادة غير موجودة</h3><a href="#courses" class="btn btn-sm" style="margin-top:10px;">العودة</a></div>`;

  const semId = pub.portalSettings.activeSemesterId;
  const validTabs = ['lectures', 'summaries', 'homework', 'exams', 'quizzes', 'seminars'];
  const tab = validTabs.includes(routeTab) ? routeTab : (validTabs.includes(uiState.courseSubTab) ? uiState.courseSubTab : 'lectures');
  uiState.courseSubTab = tab;

  const slots = pub.schedule.filter(s => s.subjectId === course.id);
  const allMats = pub.materials.filter(m => m.subjectId === course.id && m.semesterId === semId).sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0));
  const lectures = allMats.filter(m => ['lecture', 'lab', 'book', 'reference'].includes(m.category));
  const summaries = allMats.filter(m => m.category === 'summary');
  const mathHws = course.id === 'MT101' ? selectMathHomeworksForBooklet(pub.mathHomeworks, { semesterId: semId }) : [];
  const courseExams = pub.examAnnouncements.filter(e => e.subjectId === course.id && e.semesterId === semId);
  const { upcoming, postponedTbd, pastOrEnded } = partitionExamAnnouncements(courseExams);
  const courseQuizzes = pub.practiceQuizzes.filter(q => q.subjectId === course.id && q.semesterId === semId);
  const courseSeminars = listPublicSeminars(pub.seminars, { subjectId: course.id, semesterId: semId });
  const nextSem = findNextUpcomingSeminar(courseSeminars);
  const attempts = loadLocalQuizAttempts();

  const tabMeta = [
    ['lectures', `المحاضرات (${lectures.length})`],
    ['summaries', `الملخصات (${summaries.length})`],
    ['homework', course.id === 'MT101' ? `دفتر الواجبات (${mathHws.length})` : 'الواجبات'],
    ['exams', `الكوزات (${courseExams.length})`],
    ['quizzes', `الاختبارات (${courseQuizzes.length})`],
    ['seminars', `السمنرات (${courseSeminars.length})`]
  ];

  let body = '';
  if (tab === 'lectures') {
    body = lectures.length
      ? `<div class="stack-sm">${lectures.map(renderMaterialRow).join('')}</div>`
      : '<div class="empty-state"><h3>لا توجد محاضرات بعد</h3></div>';
  } else if (tab === 'summaries') {
    body = summaries.length
      ? `<div class="stack-sm">${summaries.map(renderMaterialRow).join('')}</div>`
      : '<div class="empty-state"><h3>لا توجد ملخصات بعد</h3></div>';
  } else if (tab === 'homework') {
    if (course.id === 'MT101') {
      body = `
        <div class="stack">
          <div class="row-between">
            <strong style="font-size:0.95rem;">دفتر واجبات الرياضيات 1</strong>
            <button type="button" class="btn btn-primary btn-sm" id="exportAllMathPdfBtn">${icon('printer', 15)}<span>طباعة / حفظ الدفتر PDF</span></button>
          </div>
          ${mathHws.length ? mathHws.map(hw => {
            const rev = uiState.mathRevealed.has(hw.id);
            const steps = (hw.solutionSteps || []).filter(s => String(s).trim());
            const imgAtts = (hw.attachments || []).filter(a => a.type === 'image' || String(a.url || '').startsWith('data:image/'));
            return `
              <article class="card card-pad stack-sm">
                <div class="row-between">
                  <div class="row-wrap">
                    <span class="badge badge-accent mono">واجب #${escapeHtml(hw.number)}</span>
                    <span class="badge ${hw.solutionStatus === 'complete' ? 'badge-ok' : 'badge-warn'}">${hw.solutionStatus === 'complete' ? 'محلول' : 'الحل ناقص'}</span>
                    ${hw.date ? `<span class="field-hint mono">${escapeHtml(hw.date)}</span>` : ''}
                  </div>
                  <button type="button" class="btn btn-sm" data-export-single-hw="${escapeHtml(hw.id)}">${icon('download', 14)}<span>طباعة / PDF</span></button>
                </div>
                <strong style="font-size:0.98rem;">${escapeHtml(hw.title)}</strong>
                <div class="math-q-box wrap-anywhere">${renderMathSafeHtml(hw.questionsText)}</div>
                <div>
                  <button type="button" class="btn btn-sm" data-toggle-solution="${escapeHtml(hw.id)}" aria-expanded="${rev}">
                    ${icon(rev ? 'eyeOff' : 'eye', 15)}<span>${rev ? 'إخفاء الحل' : 'إظهار الحل'}</span>
                  </button>
                </div>
                ${rev ? `
                  <div class="math-sol-box stack-sm">
                    ${steps.length
                      ? `<ol style="margin:0; padding-right:18px;" class="stack-sm">${steps.map(s => `<li class="wrap-anywhere">${renderMathSafeHtml(s)}</li>`).join('')}</ol>`
                      : '<div class="field-hint">الحل قيد التوثيق من دفتر المحاضرة.</div>'}
                  </div>
                ` : ''}
                ${imgAtts.length ? `<div class="grid grid-2">${imgAtts.map(i => `<img src="${escapeHtml(i.url)}" alt="${escapeHtml(i.title || 'صورة')}" loading="lazy" style="width:100%; max-height:240px; object-fit:contain; border-radius:8px; border:1px solid var(--border);" />`).join('')}</div>` : ''}
              </article>
            `;
          }).join('') : '<div class="empty-state"><h3>لا توجد واجبات بعد</h3></div>'}
        </div>
      `;
    } else {
      body = '<div class="empty-state"><h3>لا توجد واجبات لهذه المادة حالياً</h3></div>';
    }
  } else if (tab === 'exams') {
    const ordered = [...upcoming, ...postponedTbd, ...pastOrEnded];
    body = ordered.length ? `<div class="grid grid-2">${ordered.map(e => renderExamCard(e, pub)).join('')}</div>` : '<div class="empty-state"><h3>لا توجد مواعيد كوزات بعد</h3></div>';
  } else if (tab === 'quizzes') {
    body = courseQuizzes.length ? `<div class="grid grid-2">${courseQuizzes.map(q => renderQuizCard(q, pub, attempts[q.id])).join('')}</div>` : '<div class="empty-state"><h3>لا توجد اختبارات تدريبية بعد</h3></div>';
  } else if (tab === 'seminars') {
    body = courseSeminars.length ? `<div class="grid grid-2">${courseSeminars.map(g => renderSeminarCard(g, pub, nextSem?.id === g.id)).join('')}</div>` : '<div class="empty-state"><h3>لا توجد كروبات سمنار لهذه المادة بعد</h3></div>';
  }

  return `
    <div class="stack">
      <section class="card card-pad stack-sm" style="border-top:3px solid ${escapeHtml(course.accent)};">
        <div class="row-between">
          <div>
            <div class="row-wrap" style="margin-bottom:4px;">
              <span class="badge mono">${escapeHtml(course.code)}</span>
              <span class="badge">${escapeHtml(course.instructor)}</span>
              ${slots.map(s => `<span class="badge mono">${DAYS_AR[s.day]} · ${escapeHtml(s.timeLabel)} · ${escapeHtml(s.room)}</span>`).join('')}
            </div>
            <h1 style="margin:0; font-size:1.25rem;">${escapeHtml(course.nameAr)}</h1>
          </div>
          <a href="${escapeHtml(course.driveFolderUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">${icon('external', 14)}<span>مجلد Drive</span></a>
        </div>
      </section>

      <div class="pill-scroll" role="tablist" aria-label="أقسام المادة">
        ${tabMeta.map(([k, lbl]) => `<a href="#course/${escapeHtml(course.id)}/${k}" role="tab" aria-selected="${tab === k}" class="pill-btn">${escapeHtml(lbl)}</a>`).join('')}
      </div>

      <section>${body}</section>
    </div>
  `;
}

// ============================================================================
// SCHEDULE VIEW (#schedule)
// ============================================================================
function renderScheduleView(pub) {
  const nowParts = getBaghdadParts(new Date());
  const todayIdx = nowParts?.dayIndex ?? -1;
  const days = [...new Set([2, 3, 4, ...pub.schedule.map(s => s.day)])].sort((a, b) => a - b);

  return `
    <div class="stack">
      <div class="row-between">
        <div>
          <h1 style="margin:0; font-size:1.3rem;">جدول شعبة B</h1>
          <div class="field-hint">${escapeHtml(pub.portalSettings.academicYear)} · ${escapeHtml(pub.portalSettings.semesterName)}</div>
        </div>
        <a href="${escapeHtml(pub.portalSettings.schedulePdfUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">${icon('external', 14)}<span>الجدول PDF</span></a>
      </div>

      ${days.map(day => {
        const slots = pub.schedule.filter(s => s.day === day).sort((a, b) => a.start.localeCompare(b.start));
        const isToday = day === todayIdx;
        return `
          <section class="card" ${isToday ? 'style="border-color:var(--accent);"' : ''}>
            <div class="row-between" style="padding:10px 14px; background:var(--surface-2); border-bottom:1px solid var(--border); border-radius:var(--radius-md) var(--radius-md) 0 0;">
              <div class="row-wrap"><strong style="font-size:0.95rem;">${DAYS_AR[day]}</strong>${isToday ? '<span class="badge badge-accent">اليوم</span>' : ''}</div>
              <span class="field-hint mono">${slots.length} محاضرة</span>
            </div>
            <div class="grid grid-2 card-pad">
              ${slots.map(s => {
                const c = courseById(pub, s.subjectId);
                return `<a href="#course/${escapeHtml(s.subjectId)}" class="list-row" style="background:var(--surface-2);">
                  <div>
                    <div style="font-weight:600;">${escapeHtml(c?.nameAr || s.subjectId)}</div>
                    <div class="field-hint">${escapeHtml(c?.instructor || '')}</div>
                  </div>
                  <div style="text-align:left;">
                    <div class="mono" style="font-size:0.82rem; font-weight:600;">${escapeHtml(s.timeLabel)}</div>
                    <span class="badge mono">${escapeHtml(s.room)}</span>
                  </div>
                </a>`;
              }).join('')}
            </div>
          </section>
        `;
      }).join('')}
    </div>
  `;
}

// ============================================================================
// EXAMS & PRACTICE QUIZZES (#exams & #quiz/<id>)
// ============================================================================
function renderQuizCard(quiz, pub, lastAttempt) {
  const c = courseById(pub, quiz.subjectId);
  return `
    <article class="card card-pad stack-sm">
      <div class="row-between">
        ${courseChip(c)}
        <span class="badge mono">${(quiz.questions || []).length} سؤال · ${escapeHtml(quiz.totalPoints)} درجة</span>
      </div>
      <h3 style="margin:0; font-size:0.98rem;" class="wrap-anywhere">${escapeHtml(quiz.title)}</h3>
      ${lastAttempt ? `<div class="badge badge-accent">آخر نتيجة: ${escapeHtml(lastAttempt.earnedPoints)}/${escapeHtml(lastAttempt.autoGradablePoints)} (${escapeHtml(lastAttempt.percentage)}%)</div>` : ''}
      <div class="row-between" style="padding-top:8px; border-top:1px solid var(--border);">
        <span class="field-hint">اختبار تدريبي</span>
        <a href="#quiz/${escapeHtml(quiz.id)}" class="btn btn-sm btn-primary">بدء الاختبار</a>
      </div>
    </article>
  `;
}

function renderExamsView(pub) {
  const semId = pub.portalSettings.activeSemesterId;
  const cf = uiState.examCourseFilter;
  const exams = pub.examAnnouncements.filter(e => e.semesterId === semId && (!cf || e.subjectId === cf));
  const { upcoming, postponedTbd, pastOrEnded } = partitionExamAnnouncements(exams);
  const quizzes = pub.practiceQuizzes.filter(q => q.semesterId === semId && (!cf || q.subjectId === cf));
  const attempts = loadLocalQuizAttempts();

  return `
    <div class="stack">
      <div class="row-between">
        <h1 style="margin:0; font-size:1.3rem;">الكوزات والامتحانات</h1>
        <select id="examCourseFilterSelect" class="select" style="width:auto; min-width:170px;" aria-label="تصفية المادة">
          <option value="">كل المواد</option>
          ${pub.courses.map(c => `<option value="${escapeHtml(c.id)}" ${cf === c.id ? 'selected' : ''}>${escapeHtml(c.nameAr)}</option>`).join('')}
        </select>
      </div>

      <div class="pill-scroll" role="tablist">
        <button type="button" role="tab" aria-selected="${uiState.examsTab === 'announcements'}" class="pill-btn" data-exams-tab="announcements">مواعيد الكوزات (${exams.length})</button>
        <button type="button" role="tab" aria-selected="${uiState.examsTab === 'quizzes'}" class="pill-btn" data-exams-tab="quizzes">الاختبارات التدريبية (${quizzes.length})</button>
      </div>

      ${uiState.examsTab === 'announcements' ? `
        ${upcoming.length ? `<div class="grid grid-2">${upcoming.map(e => renderExamCard(e, pub)).join('')}</div>` : '<div class="empty-state"><h3>لا توجد مواعيد قادمة حالياً</h3></div>'}
        ${postponedTbd.length ? `<h2 class="panel-title">مواعيد مؤجلة</h2><div class="grid grid-2">${postponedTbd.map(e => renderExamCard(e, pub)).join('')}</div>` : ''}
        ${pastOrEnded.length ? `<h2 class="panel-title">منتهية أو ملغاة</h2><div class="grid grid-2">${pastOrEnded.map(e => renderExamCard(e, pub)).join('')}</div>` : ''}
      ` : `
        ${quizzes.length ? `<div class="grid grid-2">${quizzes.map(q => renderQuizCard(q, pub, attempts[q.id])).join('')}</div>` : '<div class="empty-state"><h3>لا توجد اختبارات تدريبية منشورة بعد</h3></div>'}
      `}
    </div>
  `;
}

function renderQuizRunnerView(pub, quizId) {
  const quiz = pub.practiceQuizzes.find(q => q.id === quizId);
  if (!quiz) return '<div class="empty-state"><h3>الاختبار غير متاح</h3><a href="#exams" class="btn btn-sm" style="margin-top:10px;">العودة</a></div>';

  if (uiState.activeQuizId !== quiz.id) {
    uiState.activeQuizId = quiz.id;
    uiState.quizAnswers = {};
    uiState.quizCurrentIndex = 0;
    uiState.quizResult = null;
    uiState.quizImmediateChecked = new Set();
    uiState.quizImmediateKeys = null;
    uiState.quizImmediateKeysForId = null;
  }

  const gradingMode = quiz.gradingMode || ((quiz.hideAnswersBeforeSubmit || quiz.answerVisibility === 'score_only') ? 'server_hidden_keys' : 'client_open_key');
  if (pub.mode === 'firebase' && gradingMode === 'server_hidden_keys' && !pub.functionsGradingEnabled) {
    return `<div class="stack"><a href="#exams" class="btn btn-sm btn-ghost">${icon('chevronRight', 15)}<span>العودة</span></a><div class="callout callout-warn"><span>هذا الاختبار يعتمد نمط إخفاء الإجابات (<code>score_only</code>) المعطّل حالياً حتى تفعيل دالة التصحيح الخلفية <code>gradePracticeQuiz</code> على خطة Blaze.</span></div></div>`;
  }
  if (pub.mode === 'firebase' && gradingMode === 'client_open_key' && pub.portalSettings.allowOpenKeyClientQuizzes !== true) {
    return `<div class="stack"><a href="#exams" class="btn btn-sm btn-ghost">${icon('chevronRight', 15)}<span>العودة</span></a><div class="callout callout-warn"><span>الاختبارات التدريبية مفتوحة الإجابات لم تُفعّل بعد من قبل مالك البوابة (محسن) في إعدادات الإدارة.</span></div></div>`;
  }

  if (quiz.answerVisibility === 'immediate' && gradingMode === 'client_open_key' && uiState.quizImmediateKeysForId !== quiz.id) {
    uiState.quizImmediateKeysForId = quiz.id;
    store.getOpenQuizKeysForImmediateMode(quiz.id).then((keys) => {
      if (uiState.activeQuizId === quiz.id) {
        uiState.quizImmediateKeys = keys;
        renderApp();
      }
    });
  }

  const questions = quiz.questions || [];
  if (!questions.length) return '<div class="callout callout-warn">أسئلة الاختبار غير متاحة بعد؛ أعد المحاولة بعد اكتمال الحفظ.</div>';
  const curIdx = Math.max(0, Math.min(uiState.quizCurrentIndex, questions.length - 1));
  const curQ = questions[curIdx];

  if (uiState.quizResult) {
    const res = uiState.quizResult;
    return `
      <div class="stack">
        <div class="row-between">
          <a href="#exams" class="btn btn-sm btn-ghost">${icon('chevronRight', 15)}<span>العودة</span></a>
          <button type="button" class="btn btn-sm btn-primary" id="retryQuizBtn">${icon('rotate', 15)}<span>إعادة المحاولة</span></button>
        </div>
        <section class="card card-pad stack-sm">
          <h1 style="margin:0; font-size:1.15rem;">${escapeHtml(quiz.title)}</h1>
          <div class="countdown-cells">
            <div class="countdown-cell"><div class="countdown-num" style="color:var(--accent);">${res.earnedPoints}/${res.autoGradablePoints}</div><div class="countdown-lbl">النتيجة (${res.percentage}%)</div></div>
            <div class="countdown-cell"><div class="countdown-num" style="color:var(--ok);">${res.correctCount}</div><div class="countdown-lbl">صحيح</div></div>
            <div class="countdown-cell"><div class="countdown-num" style="color:var(--danger);">${res.incorrectCount}</div><div class="countdown-lbl">خطأ</div></div>
          </div>
          <div class="field-hint">${escapeHtml(res.disclaimer)}</div>
        </section>
        ${res.answerVisibility !== 'score_only' ? questions.map((q, i) => {
          const b = res.breakdown.find(x => x.questionId === q.id);
          return `<article class="card card-pad stack-sm">
            <div class="row-between"><span class="badge mono">سؤال ${i + 1}</span><span class="badge ${b?.status === 'correct' ? 'badge-ok' : (b?.status === 'incorrect' ? 'badge-danger' : 'badge-warn')}">${b?.status === 'correct' ? 'صحيح' : (b?.status === 'incorrect' ? 'خطأ' : (b?.status === 'self_review' ? 'مراجعة ذاتية' : 'غير مجاب'))}</span></div>
            <div style="font-weight:600;">${renderMathSafeHtml(q.prompt)}</div>
            ${q.type === 'short_text'
              ? `<div class="math-q-box"><div class="field-hint">إجابتك: ${escapeHtml(b?.userAnswer || '—')}</div>${b?.modelAnswer ? `<div style="margin-top:4px;">النموذجية: ${escapeHtml(b.modelAnswer)}</div>` : ''}</div>`
              : (q.options || []).map(o => `<div class="quiz-opt ${b?.correctOptionId === o.id ? 'correct' : (b?.userAnswer === o.id ? 'wrong' : '')}" style="cursor:default;">${escapeHtml(o.text)}</div>`).join('')}
            ${b?.explanation ? `<div class="field-hint">التفسير: ${escapeHtml(b.explanation)}</div>` : ''}
          </article>`;
        }).join('') : '<div class="callout">تم إخفاء الإجابات الصحيحة حسب إعداد الاختبار.</div>'}
      </div>
    `;
  }

  const currentVal = uiState.quizAnswers[curQ.id] ?? '';
  const checked = quiz.answerVisibility === 'immediate' && uiState.quizImmediateChecked.has(curQ.id);
  const immKey = checked ? uiState.quizImmediateKeys?.[curQ.id] : null;

  return `
    <div class="stack">
      <div class="row-between">
        <a href="#exams" class="btn btn-sm btn-ghost">${icon('chevronRight', 15)}<span>إلغاء</span></a>
        <span class="badge mono">سؤال ${curIdx + 1} / ${questions.length}</span>
      </div>
      <div class="field-hint">اختبار تدريبي شخصي مفتوح الإجابات — لا يُعد درجة رسمية أو امتحاناً محمياً.</div>
      <div class="pill-scroll">
        ${questions.map((q, i) => {
          const done = uiState.quizAnswers[q.id] !== undefined && String(uiState.quizAnswers[q.id]).trim() !== '';
          return `<button type="button" data-quiz-jump="${i}" class="pill-btn mono ${i === curIdx ? 'active' : ''}" style="min-width:38px; justify-content:center; ${done && i !== curIdx ? 'border-color:var(--ok); color:var(--ok);' : ''}">${i + 1}</button>`;
        }).join('')}
      </div>
      <section class="card card-pad stack">
        <div style="font-size:1.02rem; font-weight:600;">${renderMathSafeHtml(curQ.prompt)}</div>
        ${curQ.type === 'short_text'
          ? `<textarea class="textarea" data-quiz-text="${escapeHtml(curQ.id)}" placeholder="اكتب إجابتك للمراجعة الذاتية…">${escapeHtml(currentVal)}</textarea>`
          : `<div class="stack-sm">${(curQ.options || []).map(o => {
              const sel = currentVal === o.id;
              let cls = sel ? 'selected' : '';
              if (checked && immKey?.correctOptionId) cls = o.id === immKey.correctOptionId ? 'correct' : (sel ? 'wrong' : '');
              return `<button type="button" data-quiz-opt="${escapeHtml(o.id)}" data-quiz-qid="${escapeHtml(curQ.id)}" class="quiz-opt ${cls}">${escapeHtml(o.text)}</button>`;
            }).join('')}</div>`}
        ${checked && immKey?.explanation ? `<div class="field-hint">${escapeHtml(immKey.explanation)}</div>` : ''}
        <div class="row-between" style="padding-top:10px; border-top:1px solid var(--border);">
          <div class="row-wrap">
            <button type="button" class="btn btn-sm" id="quizPrevBtn" ${curIdx === 0 ? 'disabled' : ''}>السابق</button>
            <button type="button" class="btn btn-sm" id="quizNextBtn" ${curIdx >= questions.length - 1 ? 'disabled' : ''}>التالي</button>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="submitQuizBtn">تسليم الاختبار</button>
        </div>
      </section>
    </div>
  `;
}

// ============================================================================
// SEMINARS VIEW (#seminars)
// ============================================================================
function renderSeminarsView(pub) {
  const semId = pub.portalSettings.activeSemesterId;
  const groups = listPublicSeminars(pub.seminars, {
    subjectId: uiState.seminarCourseFilter,
    semesterId: semId,
    searchStudent: uiState.seminarSearch
  });
  const nextGroup = findNextUpcomingSeminar(groups);

  return `
    <div class="stack">
      <h1 style="margin:0; font-size:1.3rem;">السمنرات والكروبات</h1>

      <div class="pill-scroll">
        <button type="button" class="pill-btn ${uiState.seminarCourseFilter === '' ? 'active' : ''}" data-sem-course="">الكل</button>
        ${pub.courses.map(c => `<button type="button" class="pill-btn ${uiState.seminarCourseFilter === c.id ? 'active' : ''}" data-sem-course="${escapeHtml(c.id)}">${escapeHtml(c.nameAr)}</button>`).join('')}
      </div>

      <div class="search-wrap">
        ${icon('search', 17)}
        <input id="seminarStudentSearch" type="search" class="input" aria-label="بحث باسم الطالب أو رقم الكروب" placeholder="ابحث باسم الطالب أو رقم الكروب…" value="${escapeHtml(uiState.seminarSearch)}" />
      </div>

      ${groups.length
        ? `<div class="grid grid-2">${groups.map(g => renderSeminarCard(g, pub, nextGroup?.id === g.id)).join('')}</div>`
        : `<div class="empty-state"><h3>${uiState.seminarSearch ? 'لا توجد نتائج مطابقة' : 'لا توجد كروبات سمنار مسجلة بعد'}</h3></div>`}
    </div>
  `;
}

// ============================================================================
// ARCHIVE VIEW (#archive)
// ============================================================================
function renderArchiveView(pub) {
  const archived = pub.semesters.filter(s => s.status === 'archived');
  const selId = uiState.archiveSemesterId || archived[0]?.id || '';
  const mats = selId ? pub.materials.filter(m => m.semesterId === selId) : [];

  return `
    <div class="stack">
      <h1 style="margin:0; font-size:1.3rem;">أرشيف الفصول</h1>
      ${archived.length ? `
        <select id="archiveSemesterSelect" class="select" style="max-width:300px;">
          ${archived.map(s => `<option value="${escapeHtml(s.id)}" ${selId === s.id ? 'selected' : ''}>${escapeHtml(s.academicYear)} — ${escapeHtml(s.name)}</option>`).join('')}
        </select>
        <div class="stack-sm">${mats.length ? mats.map(renderMaterialRow).join('') : '<p class="field-hint">لا توجد ملفات في هذا الفصل.</p>'}</div>
      ` : `<div class="empty-state"><h3>لا توجد فصول مؤرشفة بعد</h3><p>الفصل النشط الحالي: ${escapeHtml(pub.portalSettings.academicYear)} — ${escapeHtml(pub.portalSettings.semesterName)}</p></div>`}

      <div class="list-row">
        <div>
          <strong style="font-size:0.9rem;">دليل المنهاج الدراسي (2023/2024)</strong>
          <div class="field-hint">مرجع مساند فقط — لا يغيّر مواد أو جدول شعبة B</div>
        </div>
        <a href="${escapeHtml(pub.portalSettings.curriculumGuideUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">${icon('external', 14)}<span>فتح</span></a>
      </div>
    </div>
  `;
}

function renderApp() {
  const pub = store.getPublicState();
  const route = parseRoute();
  highlightActiveNav(route);

  const brandTitle = document.getElementById('portalBrandTitle');
  const footerCredit = document.getElementById('footerCredit');
  const footerMeta = document.getElementById('footerSemesterMeta');
  if (brandTitle) brandTitle.textContent = pub.portalSettings.shortTitle || 'بوابة شعبة B';
  if (footerCredit) footerCredit.textContent = pub.portalSettings.footerText || 'بإدارة محسن';
  if (footerMeta) footerMeta.textContent = `${pub.portalSettings.academicYear} — ${pub.portalSettings.semesterName}`;

  const root = document.getElementById('appRoot');
  if (!root) return;
  if (route.view === 'home') root.innerHTML = renderHomeView(pub);
  else if (route.view === 'courses') root.innerHTML = renderCoursesView(pub);
  else if (route.view === 'course') root.innerHTML = renderCourseDetailView(pub, route.courseId, route.tab);
  else if (route.view === 'schedule') root.innerHTML = renderScheduleView(pub);
  else if (route.view === 'exams') root.innerHTML = renderExamsView(pub);
  else if (route.view === 'quiz') root.innerHTML = renderQuizRunnerView(pub, route.quizId);
  else if (route.view === 'seminars') root.innerHTML = renderSeminarsView(pub);
  else if (route.view === 'archive') root.innerHTML = renderArchiveView(pub);
}

function exportMathPdf(onlyId = null) {
  const pub = store.getPublicState();
  const hws = selectMathHomeworksForBooklet(pub.mathHomeworks, { semesterId: pub.portalSettings.activeSemesterId, onlyHomeworkId: onlyId });
  if (!hws.length) { showToast('لا توجد واجبات منشورة للتصدير.', 'warn'); return; }
  const html = buildMathBookletHtml(pub.mathHomeworks, { portalSettings: pub.portalSettings, onlyHomeworkId: onlyId });
  openMathBookletPrintWindow(html);
}

document.addEventListener('click', async (e) => {
  if (e.target.closest('#clearHomeSearchBtn')) { uiState.searchQuery = ''; renderApp(); return; }
  if (e.target.closest('#exportAllMathPdfBtn')) { exportMathPdf(null); return; }
  const oneHw = e.target.closest('[data-export-single-hw]');
  if (oneHw) { exportMathPdf(oneHw.dataset.exportSingleHw); return; }
  const togSol = e.target.closest('[data-toggle-solution]');
  if (togSol) {
    const id = togSol.dataset.toggleSolution;
    if (uiState.mathRevealed.has(id)) uiState.mathRevealed.delete(id); else uiState.mathRevealed.add(id);
    renderApp();
    return;
  }
  const exTab = e.target.closest('[data-exams-tab]');
  if (exTab) { uiState.examsTab = exTab.dataset.examsTab; renderApp(); return; }
  const semCourse = e.target.closest('[data-sem-course]');
  if (semCourse) { uiState.seminarCourseFilter = semCourse.dataset.semCourse; renderApp(); return; }
  const qJump = e.target.closest('[data-quiz-jump]');
  if (qJump) { uiState.quizCurrentIndex = Number(qJump.dataset.quizJump); renderApp(); return; }
  const qOpt = e.target.closest('[data-quiz-opt]');
  if (qOpt) {
    uiState.quizAnswers[qOpt.dataset.quizQid] = qOpt.dataset.quizOpt;
    uiState.quizImmediateChecked.add(qOpt.dataset.quizQid);
    renderApp();
    return;
  }
  if (e.target.closest('#quizPrevBtn')) { uiState.quizCurrentIndex = Math.max(0, uiState.quizCurrentIndex - 1); renderApp(); return; }
  if (e.target.closest('#quizNextBtn')) { uiState.quizCurrentIndex += 1; renderApp(); return; }
  if (e.target.closest('#submitQuizBtn')) {
    try {
      const res = await store.submitPracticeQuiz(uiState.activeQuizId, uiState.quizAnswers);
      uiState.quizResult = res;
      saveLocalQuizAttempt(res);
      renderApp();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) { showToast(err.message, 'error'); }
    return;
  }
  if (e.target.closest('#retryQuizBtn')) {
    uiState.quizAnswers = {}; uiState.quizCurrentIndex = 0; uiState.quizResult = null; uiState.quizImmediateChecked = new Set();
    renderApp();
  }
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'homeQuickSearch') {
    uiState.searchQuery = e.target.value; renderApp();
    const inp = document.getElementById('homeQuickSearch');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  } else if (e.target.id === 'seminarStudentSearch') {
    uiState.seminarSearch = e.target.value; renderApp();
    const inp = document.getElementById('seminarStudentSearch');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  } else if (e.target.dataset.quizText) {
    uiState.quizAnswers[e.target.dataset.quizText] = e.target.value;
  }
});

document.addEventListener('change', (e) => {
  if (e.target.id === 'examCourseFilterSelect') { uiState.examCourseFilter = e.target.value; renderApp(); }
  else if (e.target.id === 'archiveSemesterSelect') { uiState.archiveSemesterId = e.target.value; renderApp(); }
});

function scheduleNextHomeTick() {
  if (scheduleTransitionTimerId) {
    clearTimeout(scheduleTransitionTimerId);
    scheduleTransitionTimerId = null;
  }
  const pub = store.getPublicState();
  const summary = resolveHomeScheduleSummary(pub.schedule, {
    semesterId: pub.portalSettings.activeSemesterId,
    nowInput: new Date()
  });
  if (Number.isFinite(summary.nextTransitionMs) && summary.nextTransitionMs > 0) {
    const delay = Math.min(summary.nextTransitionMs + 250, 3600 * 1000);
    scheduleTransitionTimerId = setTimeout(() => {
      refreshLiveTimeAndHomeIfNeeded();
    }, delay);
  }
}

function refreshLiveTimeAndHomeIfNeeded() {
  updateClock();
  const route = parseRoute();
  if (route.view === 'home') {
    const pub = store.getPublicState();
    const semId = pub.portalSettings.activeSemesterId;
    const summary = resolveHomeScheduleSummary(pub.schedule, { semesterId: semId, nowInput: new Date() });
    const nextSig = scheduleSignature(summary);
    if (nextSig !== lastHomeScheduleSignature) {
      lastHomeScheduleSignature = nextSig;
      const sec = document.getElementById('homeScheduleSummarySection');
      if (sec) {
        sec.dataset.scheduleKind = summary.kind;
        sec.dataset.scheduleDateKey = summary.dateKey || '';
        sec.style.borderColor = summary.isToday ? 'color-mix(in srgb, var(--accent) 42%, var(--border))' : '';
        sec.innerHTML = renderScheduleSummaryInner(pub, summary);
      } else {
        renderApp();
      }
    }
    const cdEl = document.getElementById('homeNearestCountdown');
    if (cdEl) {
      const { upcoming } = partitionExamAnnouncements(pub.examAnnouncements.filter(e => e.semesterId === semId));
      const nearest = upcoming[0];
      if (nearest && nearest.dateISO) {
        const cd = computeCountdown(nearest.dateISO);
        const nums = cdEl.querySelectorAll('.countdown-num');
        if (nums.length === 3) {
          nums[0].textContent = String(cd.days);
          nums[1].textContent = String(cd.hours);
          nums[2].textContent = String(cd.mins);
        }
      } else {
        renderApp();
      }
    }
  }
  scheduleNextHomeTick();
}

window.addEventListener('hashchange', () => { renderApp(); scheduleNextHomeTick(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refreshLiveTimeAndHomeIfNeeded();
});
window.addEventListener('focus', () => refreshLiveTimeAndHomeIfNeeded());
window.addEventListener('pageshow', () => refreshLiveTimeAndHomeIfNeeded());

registerBuildMeta();
initStaticChrome();
updateClock();
setInterval(refreshLiveTimeAndHomeIfNeeded, 30000);
store.subscribe(() => { renderApp(); scheduleNextHomeTick(); });
store.init({ isAdminSurface: false }).then(() => { renderApp(); scheduleNextHomeTick(); }).catch(err => {
  const root = document.getElementById('appRoot');
  if (root) root.innerHTML = `<div class="callout callout-danger">${escapeHtml(err.message)}</div>`;
});
