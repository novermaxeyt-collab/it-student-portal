import {
  DAYS_AR,
  EXAM_STATUSES,
  MATERIAL_CATEGORIES,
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
import {
  findNextUpcomingSeminar,
  listPublicSeminars
} from '../features/seminar-engine.js';
import { icon } from './icons.js';
import { bindModalAccessibility, openModal, showToast } from './modal.js';

const THEME_KEY = 'section_b_theme_v1';

const store = new PortalStore({ firebaseConfig: window.PORTAL_FIREBASE || null });

const uiState = {
  searchQuery: '',
  courseSubTab: 'lectures',
  mathRevealed: new Set(),
  examsTab: 'announcements', // 'announcements' | 'quizzes'
  examCourseFilter: '',
  seminarCourseFilter: '',
  seminarSearch: '',
  archiveSemesterId: '',
  // Active Quiz Runner state
  activeQuizId: null,
  quizAnswers: {},
  quizCurrentIndex: 0,
  quizResult: null,
  quizImmediateChecked: new Set()
};

// ============================================================================
// THEME & CHROME
// ============================================================================
function applyTheme(mode) {
  document.documentElement.classList.toggle('dark', mode === 'dark');
  try { localStorage.setItem(THEME_KEY, mode); } catch { /* ignore */ }
  const btn = document.getElementById('themeToggleBtn');
  if (btn) {
    btn.innerHTML = icon(mode === 'dark' ? 'sun' : 'moon', 18);
    btn.setAttribute('aria-label', mode === 'dark' ? 'التبديل إلى الوضع الفاتح' : 'التبديل إلى الوضع الداكن');
  }
}

function initStaticChrome() {
  const navSpecs = [
    ['home', 'home', 'الرئيسية'],
    ['courses', 'book', 'المواد'],
    ['schedule', 'calendar', 'الجدول'],
    ['exams', 'clipboard', 'الكوزات والامتحانات'],
    ['seminars', 'users', 'السمنرات'],
    ['archive', 'archive', 'الأرشيف']
  ];
  for (const [key, ic, label] of navSpecs) {
    const desk = document.getElementById(`nav-${key}`);
    if (desk) desk.innerHTML = `${icon(ic, 16)}<span>${label}</span>`;
    const mob = document.getElementById(`mob-${key}`);
    if (mob) mob.innerHTML = `${icon(ic, 18)}<span>${key === 'exams' ? 'الامتحانات' : label}</span>`;
  }
  const adminLink = document.getElementById('adminPortalLink');
  if (adminLink) adminLink.innerHTML = `${icon('shield', 16)}<span>الإدارة</span>`;

  const savedTheme = (() => { try { return localStorage.getItem(THEME_KEY); } catch { return null; } })();
  applyTheme(savedTheme || 'light');

  document.getElementById('themeToggleBtn')?.addEventListener('click', () => {
    const isDark = document.documentElement.classList.contains('dark');
    applyTheme(isDark ? 'light' : 'dark');
  });

  bindModalAccessibility();
}

function updateClock() {
  const el = document.getElementById('baghdadClockChip');
  if (!el) return;
  const parts = getBaghdadParts(new Date());
  if (parts) el.textContent = `${parts.dayNameAr} • ${parts.timeStr} بغداد`;
}

// ============================================================================
// DEEP-LINK HASH ROUTER
// Supported routes:
//   #home, #courses, #course/<COURSE_ID>[/<TAB>], #schedule, #exams,
//   #quiz/<QUIZ_ID>, #seminars, #archive
// ============================================================================
function parseRoute() {
  const raw = decodeURIComponent((location.hash || '#home').replace(/^#\/?/, '')).trim();
  const parts = raw.split('/').filter(Boolean);
  const head = parts[0] || 'home';

  if (head === 'course' && parts[1]) {
    return { view: 'course', courseId: parts[1].toUpperCase(), tab: parts[2] || null };
  }
  if (head === 'quiz' && parts[1]) {
    return { view: 'quiz', quizId: parts[1] };
  }
  if (['home', 'courses', 'schedule', 'exams', 'seminars', 'archive'].includes(head)) {
    return { view: head };
  }
  return { view: 'home' };
}

function highlightActiveNav(route) {
  const navKey = route.view === 'course' ? 'courses' : (route.view === 'quiz' ? 'exams' : route.view);
  document.querySelectorAll('[data-route]').forEach(link => {
    if (link.dataset.route === navKey) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}

// ============================================================================
// SHARED COMPONENT HELPERS
// ============================================================================
function courseById(pub, id) {
  return pub.courses.find(c => c.id === id) || null;
}

function courseChipHtml(course) {
  if (!course) return '<span class="badge">عام — شعبة B</span>';
  return `<span class="badge" style="border-color:${escapeHtml(course.accent)}40; background:${escapeHtml(course.accentSoft)}; color:var(--ink);">
    <span class="course-dot" style="background:${escapeHtml(course.accent)};"></span>
    <span class="mono">${escapeHtml(course.code)}</span>
    <span>${escapeHtml(course.nameAr)}</span>
  </span>`;
}

function examStatusBadge(exam) {
  const st = exam.status;
  if (st === 'cancelled') return `<span class="badge badge-danger">${EXAM_STATUSES.cancelled}</span>`;
  if (st === 'postponed') return `<span class="badge badge-warn">${EXAM_STATUSES.postponed}</span>`;
  if (st === 'completed') return `<span class="badge badge-ok">${EXAM_STATUSES.completed}</span>`;
  if (exam._display?.bucket === 'past') return `<span class="badge">منتهي</span>`;
  if (exam._display?.isToday) return `<span class="badge badge-accent">اليوم</span>`;
  return `<span class="badge badge-accent">${EXAM_STATUSES.upcoming}</span>`;
}

function seminarStatusBadge(status) {
  if (status === 'presented') return `<span class="badge badge-ok">${SEMINAR_STATUSES.presented}</span>`;
  if (status === 'scheduled') return `<span class="badge badge-accent">${SEMINAR_STATUSES.scheduled}</span>`;
  if (status === 'postponed') return `<span class="badge badge-warn">${SEMINAR_STATUSES.postponed}</span>`;
  if (status === 'cancelled') return `<span class="badge badge-danger">${SEMINAR_STATUSES.cancelled}</span>`;
  return `<span class="badge">${SEMINAR_STATUSES.unscheduled}</span>`;
}

function renderMaterialCard(mat, course) {
  const catLabel = MATERIAL_CATEGORIES[mat.category] || 'ملف';
  const accessBadge = mat.accessVerifiedPublic === false
    ? '<span class="badge badge-danger">قد يتطلب صلاحية وصول</span>'
    : (mat.sourceType === 'drive' ? '<span class="badge">Google Drive</span>' : '<span class="badge">ملف مرفق</span>');

  return `
    <article class="card card-pad stack-sm">
      <div class="row-between">
        <div class="row-wrap">
          ${course ? courseChipHtml(course) : ''}
          <span class="badge">${escapeHtml(catLabel)}</span>
          ${accessBadge}
        </div>
        <span class="mono field-hint">#${escapeHtml(mat.orderIndex || 1)}</span>
      </div>
      <div>
        <h3 style="margin:0; font-size:0.98rem; font-weight:600;" class="wrap-anywhere">${escapeHtml(mat.title)}</h3>
        ${mat.description ? `<p style="margin:6px 0 0; font-size:0.86rem; color:var(--ink-muted);" class="wrap-anywhere">${escapeHtml(mat.description)}</p>` : ''}
      </div>
      <div class="row-between" style="padding-top:10px; border-top:1px solid var(--border);">
        <span class="field-hint wrap-anywhere">المصدر: ${escapeHtml(mat.sourceLabel || 'إدارة الشعبة')}</span>
        ${mat.url ? `
          <a href="${escapeHtml(mat.url)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-primary">
            ${icon('external', 15)}<span>فتح الملف</span>
          </a>
        ` : '<span class="badge badge-warn">الرابط غير مضاف بعد</span>'}
      </div>
    </article>
  `;
}

function renderExamAnnouncementCard(ex, pub) {
  const course = courseById(pub, ex.subjectId);
  const disp = ex._display || {};
  const hasDate = Boolean(ex.dateISO);
  const dateText = hasDate
    ? formatBaghdadDateTime(ex.dateISO)
    : (ex.status === 'postponed' ? 'الموعد الجديد لم يُحدد بعد' : 'الموعد غير محدد بعد');

  return `
    <article class="card card-pad stack-sm">
      <div class="row-between">
        <div class="row-wrap">
          ${courseChipHtml(course)}
          <span class="badge">${escapeHtml(getExamTypeLabel(ex.type))}</span>
          ${examStatusBadge(ex)}
        </div>
        ${ex.room ? `<span class="badge mono">${icon('mapPin', 13)} ${escapeHtml(ex.room)}</span>` : ''}
      </div>
      <h3 style="margin:0; font-size:1rem; font-weight:600;" class="wrap-anywhere">${escapeHtml(ex.title)}</h3>
      ${ex.topics ? `<p style="margin:0; font-size:0.88rem; color:var(--ink-secondary);" class="wrap-anywhere"><strong>المادة المطلوبة:</strong> ${escapeHtml(ex.topics)}</p>` : ''}
      <div class="callout ${ex.status === 'postponed' ? 'callout-warn' : (ex.status === 'cancelled' ? 'callout-danger' : '')}">
        ${icon('clock', 16)}
        <div class="stack-sm" style="gap:4px;">
          <div><strong>الموعد (بتوقيت بغداد):</strong> ${escapeHtml(dateText)}</div>
          ${ex.status === 'postponed' && ex.previousDateISO ? `<div class="field-hint">الموعد السابق قبل التأجيل: <span style="text-decoration:line-through;">${escapeHtml(formatBaghdadDateTime(ex.previousDateISO))}</span></div>` : ''}
          ${ex.postponementReason ? `<div class="field-hint">سبب التأجيل: ${escapeHtml(ex.postponementReason)}</div>` : ''}
          ${disp.isUpcoming && hasDate ? (() => {
            const cd = computeCountdown(ex.dateISO);
            return `<div class="mono field-hint">المتبقي: ${cd.days} يوم و ${cd.hours} ساعة و ${cd.mins} دقيقة</div>`;
          })() : ''}
        </div>
      </div>
      ${ex.notes ? `<p style="margin:0; font-size:0.85rem; color:var(--ink-muted);" class="wrap-anywhere">${escapeHtml(ex.notes)}</p>` : ''}
      ${(ex.reviewLinks || []).length ? `
        <div class="row-wrap">
          ${ex.reviewLinks.map(rl => `<a href="${escapeHtml(rl.url)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">${icon('external', 14)}<span>${escapeHtml(rl.title)}</span></a>`).join('')}
        </div>
      ` : ''}
    </article>
  `;
}

function renderSeminarCard(grp, pub, isNextHighlight = false) {
  const course = courseById(pub, grp.subjectId);
  const topicSrcLabel = TOPIC_SOURCES[grp.topicSource] || 'محدد من المدرس';
  const dateDisplay = grp.scheduledDateISO
    ? formatBaghdadDateTime(grp.scheduledDateISO)
    : (grp.status === 'postponed' ? 'الموعد الجديد لم يُحدد بعد' : 'لم يُحدد موعد بعد');

  return `
    <article class="card card-pad stack-sm" ${isNextHighlight ? 'style="border-color:var(--accent);"' : ''}>
      <div class="row-between">
        <div class="row-wrap">
          <span class="badge badge-accent mono">مجموعة #${escapeHtml(grp.groupNumber)}</span>
          <span class="badge mono">الدور: ${escapeHtml(grp.turnOrder)}</span>
          ${course ? courseChipHtml(course) : ''}
          ${isNextHighlight ? '<span class="badge badge-ok">السمنار القادم</span>' : ''}
        </div>
        ${seminarStatusBadge(grp.status)}
      </div>

      <div>
        <h3 style="margin:0; font-size:0.98rem; font-weight:600;" class="wrap-anywhere">
          ${grp.topic ? escapeHtml(grp.topic) : '<span style="color:var(--ink-muted);">الموضوع لم يُحدد بعد</span>'}
        </h3>
        <div class="field-hint" style="margin-top:4px;">اختيار الموضوع: ${escapeHtml(topicSrcLabel)}</div>
      </div>

      <div style="background:var(--surface-2); border:1px solid var(--border); border-radius:var(--radius-sm); padding:10px 12px;">
        <div class="field-hint" style="margin-bottom:6px;">أعضاء المجموعة (${(grp.members || []).length} / 4):</div>
        <div class="row-wrap">
          ${(grp.members || []).map(name => `<span class="badge" style="background:var(--surface);">${escapeHtml(name)}</span>`).join('')}
        </div>
      </div>

      <div class="row-between field-hint">
        <span>${icon('calendar', 14)} ${escapeHtml(dateDisplay)}</span>
        ${grp.status === 'postponed' && grp.previousDateISO ? `<span>الموعد السابق: ${escapeHtml(formatBaghdadDateTime(grp.previousDateISO))}</span>` : ''}
      </div>
      ${grp.postponementReason ? `<div class="callout callout-warn"><span>سبب التأجيل: ${escapeHtml(grp.postponementReason)}</span></div>` : ''}
      ${grp.notes ? `<p style="margin:0; font-size:0.84rem; color:var(--ink-muted);" class="wrap-anywhere">${escapeHtml(grp.notes)}</p>` : ''}

      ${(grp.attachments || []).length ? `
        <div class="row-wrap" style="padding-top:8px; border-top:1px solid var(--border);">
          ${grp.attachments.map(att => `
            <a href="${escapeHtml(att.url)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">
              ${icon('file', 14)}<span>${escapeHtml(att.title || 'ملف العرض / التقرير')}</span>
            </a>
          `).join('')}
        </div>
      ` : ''}
    </article>
  `;
}

// ============================================================================
// VIEW 1: HOME (#home)
// ============================================================================
function renderHomeView(pub) {
  const activeSemesterId = pub.portalSettings.activeSemesterId;
  const nowParts = getBaghdadParts(new Date());
  const todayIndex = nowParts?.dayIndex ?? 0;

  const todaySlots = pub.schedule.filter(s => s.day === todayIndex).sort((a, b) => a.start.localeCompare(b.start));
  const activeAnns = pub.announcements
    .filter(a => a.semesterId === activeSemesterId)
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));

  const activeExams = pub.examAnnouncements.filter(e => e.semesterId === activeSemesterId);
  const { upcoming: upcomingExams, postponedTbd } = partitionExamAnnouncements(activeExams);
  const nearestExam = upcomingExams[0] || null;

  const activeMathHws = selectMathHomeworksForBooklet(pub.mathHomeworks, { semesterId: activeSemesterId });
  const activeQuizzes = pub.practiceQuizzes.filter(q => q.semesterId === activeSemesterId);
  const activeSeminars = listPublicSeminars(pub.seminars, { semesterId: activeSemesterId });
  const nextSeminar = findNextUpcomingSeminar(activeSeminars);

  // Quick Global Search Results (if query entered)
  const q = uiState.searchQuery.trim().toLowerCase();
  let searchResultsHtml = '';
  if (q.length >= 2) {
    const matchedMats = pub.materials.filter(m => m.semesterId === activeSemesterId && `${m.title} ${m.description} ${m.subjectId}`.toLowerCase().includes(q));
    const matchedHws = activeMathHws.filter(h => `${h.title} ${h.topic} ${h.questionsText}`.toLowerCase().includes(q));
    const matchedExams = activeExams.filter(e => `${e.title} ${e.topics} ${e.subjectId}`.toLowerCase().includes(q));
    const matchedSeminars = listPublicSeminars(pub.seminars, { semesterId: activeSemesterId, searchStudent: uiState.searchQuery });
    const matchedQuizzes = activeQuizzes.filter(qz => `${qz.title} ${qz.description} ${qz.subjectId}`.toLowerCase().includes(q));
    const totalFound = matchedMats.length + matchedHws.length + matchedExams.length + matchedSeminars.length + matchedQuizzes.length;

    searchResultsHtml = `
      <section class="card card-pad stack-sm" aria-label="نتائج البحث السريع">
        <div class="row-between">
          <h2 class="panel-title">${icon('search', 18)} نتائج البحث عن «${escapeHtml(uiState.searchQuery)}» (${totalFound})</h2>
          <button type="button" class="btn btn-sm btn-ghost" id="clearHomeSearchBtn">مسح البحث</button>
        </div>
        ${totalFound === 0 ? '<p class="field-hint">لم يتم العثور على نتائج مطابقة في المحتوى المنشور لشعبة B.</p>' : `
          <div class="stack-sm">
            ${matchedMats.slice(0, 4).map(m => `<a href="#course/${escapeHtml(m.subjectId)}/lectures" class="row-between card card-pad" style="text-decoration:none; color:inherit; padding:10px 14px;"><span><strong>${escapeHtml(m.title)}</strong> · <span class="field-hint">${escapeHtml(m.subjectId)}</span></span><span class="badge">ملزمة / ملف</span></a>`).join('')}
            ${matchedHws.slice(0, 3).map(h => `<a href="#course/MT101/homework" class="row-between card card-pad" style="text-decoration:none; color:inherit; padding:10px 14px;"><span><strong>واجب #${escapeHtml(h.number)}: ${escapeHtml(h.title)}</strong></span><span class="badge badge-accent">دفتر الرياضيات</span></a>`).join('')}
            ${matchedExams.slice(0, 3).map(e => `<a href="#exams" class="row-between card card-pad" style="text-decoration:none; color:inherit; padding:10px 14px;"><span><strong>${escapeHtml(e.title)}</strong> · ${escapeHtml(e.subjectId)}</span><span class="badge badge-warn">إعلان موعد</span></a>`).join('')}
            ${matchedQuizzes.slice(0, 3).map(qz => `<a href="#quiz/${escapeHtml(qz.id)}" class="row-between card card-pad" style="text-decoration:none; color:inherit; padding:10px 14px;"><span><strong>${escapeHtml(qz.title)}</strong> · ${escapeHtml(qz.subjectId)}</span><span class="badge badge-ok">اختبار تدريبي</span></a>`).join('')}
            ${matchedSeminars.slice(0, 4).map(g => `<a href="#seminars" class="row-between card card-pad" style="text-decoration:none; color:inherit; padding:10px 14px;"><span><strong>سمنار مجموعة #${escapeHtml(g.groupNumber)} (${escapeHtml(g.subjectId)})</strong> — ${escapeHtml((g.members || []).join('، '))}</span><span class="badge">سمنار</span></a>`).join('')}
          </div>
        `}
      </section>
    `;
  }

  let nextEventBoxHtml = '';
  if (nearestExam) {
    const cd = computeCountdown(nearestExam.dateISO);
    const c = courseById(pub, nearestExam.subjectId);
    nextEventBoxHtml = `
      <div class="next-box">
        <div class="row-between">
          <span class="badge badge-accent">${icon('clock', 14)} أقرب موعد قادم</span>
          ${c ? `<span class="mono field-hint">${escapeHtml(c.code)}</span>` : ''}
        </div>
        <div>
          <h2 style="margin:0; font-size:1rem; font-weight:600;" class="wrap-anywhere">${escapeHtml(nearestExam.title)}</h2>
          <p class="field-hint" style="margin:4px 0 0;">${escapeHtml(formatBaghdadDateTime(nearestExam.dateISO))}${nearestExam.room ? ` · ${escapeHtml(nearestExam.room)}` : ''}</p>
        </div>
        <div class="countdown-cells" aria-label="العد التنازلي لأقرب موعد">
          <div class="countdown-cell"><div class="countdown-num">${cd.days}</div><div class="countdown-lbl">يوم</div></div>
          <div class="countdown-cell"><div class="countdown-num">${cd.hours}</div><div class="countdown-lbl">ساعة</div></div>
          <div class="countdown-cell"><div class="countdown-num">${cd.mins}</div><div class="countdown-lbl">دقيقة</div></div>
        </div>
        <a href="#exams" class="btn btn-sm">عرض تفاصيل الكوزات والامتحانات</a>
      </div>
    `;
  } else {
    const nextSlot = todaySlots[0] || pub.schedule[0];
    const c = nextSlot ? courseById(pub, nextSlot.subjectId) : null;
    nextEventBoxHtml = `
      <div class="next-box">
        <div class="row-between">
          <span class="badge badge-accent">${icon('calendar', 14)} ${todaySlots.length ? `محاضرات اليوم (${nowParts.dayNameAr})` : 'أقرب محاضرة في جدول شعبة B'}</span>
          <span class="mono field-hint">${escapeHtml(pub.portalSettings.semesterName)}</span>
        </div>
        ${nextSlot && c ? `
          <div>
            <h2 style="margin:0; font-size:1rem; font-weight:600;">${escapeHtml(c.nameAr)} <span class="ltr-inline mono field-hint">(${escapeHtml(c.code)})</span></h2>
            <p class="field-hint" style="margin:4px 0 0;">${DAYS_AR[nextSlot.day]} · ${escapeHtml(nextSlot.timeLabel)} · القاعة <span class="mono">${escapeHtml(nextSlot.room)}</span></p>
            <p class="field-hint" style="margin:2px 0 0;">التدريسي: ${escapeHtml(c.instructor)}</p>
          </div>
        ` : '<p class="field-hint">لا توجد مواعيد كوزات أو امتحانات مجدولة حالياً.</p>'}
        <div class="row-wrap">
          <a href="#schedule" class="btn btn-sm btn-primary">الجدول الكامل لشعبة B</a>
          <a href="#exams" class="btn btn-sm">الكوزات والامتحانات</a>
        </div>
      </div>
    `;
  }

  return `
    <div class="stack-lg">
      <section class="hero-band">
        <div class="stack" style="justify-content:space-between;">
          <div>
            <div class="row-wrap" style="margin-bottom:10px;">
              <span class="badge badge-accent">${escapeHtml(pub.portalSettings.stageLabel)}</span>
              <span class="badge mono">${escapeHtml(pub.portalSettings.academicYear)} • ${escapeHtml(pub.portalSettings.semesterName)}</span>
            </div>
            <h1 class="hero-title">${escapeHtml(pub.portalSettings.portalName)}</h1>
            <p class="hero-desc">${escapeHtml(pub.portalSettings.subtitle)}</p>
          </div>

          <div class="stack-sm">
            <div class="search-wrap">
              ${icon('search', 18)}
              <input id="homeQuickSearch" type="search" class="input" aria-label="البحث في بوابة شعبة B" placeholder="ابحث عن محاضرة، واجب رياضيات، اسم طالب في سمنار، أو اختبار…" value="${escapeHtml(uiState.searchQuery)}" />
            </div>
            <div class="row-wrap">
              <a href="#course/MT101/homework" class="btn btn-sm btn-primary">${icon('sigma', 15)}<span>دفتر واجبات الرياضيات</span></a>
              <a href="#seminars" class="btn btn-sm">${icon('users', 15)}<span>السمنرات والمجموعات</span></a>
              <a href="${escapeHtml(pub.portalSettings.driveRootUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">${icon('external', 15)}<span>مجلد المصادر (Drive)</span></a>
            </div>
          </div>
        </div>
        ${nextEventBoxHtml}
      </section>

      ${searchResultsHtml}

      <div class="grid grid-home">
        <!-- Today's Schedule & Important Announcements -->
        <div class="stack">
          <section class="card card-pad stack-sm">
            <div class="panel-head" style="margin-bottom:4px;">
              <h2 class="panel-title">${icon('calendar', 18)} محاضرات اليوم (${escapeHtml(nowParts?.dayNameAr || '')})</h2>
              <a href="#schedule" class="btn btn-sm btn-ghost">الجدول الأسبوعي</a>
            </div>
            ${todaySlots.length ? todaySlots.map(slot => {
              const c = courseById(pub, slot.subjectId);
              return `
                <a href="#course/${escapeHtml(slot.subjectId)}" class="row-between" style="padding:12px; border-radius:var(--radius-sm); background:var(--surface-2); border:1px solid var(--border); text-decoration:none; color:inherit;">
                  <div>
                    <div class="row-wrap" style="gap:6px;">
                      <span class="course-dot" style="background:${escapeHtml(c?.accent || 'var(--accent)')};"></span>
                      <strong>${escapeHtml(c?.nameAr || slot.subjectId)}</strong>
                      <span class="mono field-hint ltr-inline">${escapeHtml(c?.nameEn || '')}</span>
                    </div>
                    <div class="field-hint" style="margin-top:4px;">${escapeHtml(c?.instructor || '')}</div>
                  </div>
                  <div style="text-align:left;">
                    <div class="mono" style="font-size:0.84rem; font-weight:600;">${escapeHtml(slot.timeLabel)}</div>
                    <span class="badge mono" style="margin-top:4px;">${escapeHtml(slot.room)}</span>
                  </div>
                </a>
              `;
            }).join('') : `
              <div class="callout">
                ${icon('calendar', 17)}
                <span>لا توجد محاضرات مجدولة لشعبة B اليوم (${escapeHtml(nowParts?.dayNameAr || '')}). أيام دوام شعبة B هي: الثلاثاء، الأربعاء، والخميس.</span>
              </div>
            `}
          </section>

          <section class="card card-pad stack-sm">
            <div class="panel-head" style="margin-bottom:4px;">
              <h2 class="panel-title">${icon('megaphone', 18)} التبليغات المهمة (${activeAnns.length})</h2>
            </div>
            ${activeAnns.length ? activeAnns.slice(0, 5).map(ann => {
              const c = ann.subjectId ? courseById(pub, ann.subjectId) : null;
              return `
                <article style="padding:12px 14px; border-radius:var(--radius-sm); border:1px solid var(--border); background:${ann.pinned ? 'var(--accent-soft)' : 'var(--surface-2)'};">
                  <div class="row-between" style="margin-bottom:6px;">
                    <div class="row-wrap">
                      ${ann.pinned ? `<span class="badge badge-accent">${icon('pin', 12)} مثبت</span>` : ''}
                      ${ann.priority === 'urgent' ? '<span class="badge badge-danger">عاجل</span>' : (ann.priority === 'important' ? '<span class="badge badge-warn">مهم</span>' : '')}
                      ${c ? courseChipHtml(c) : '<span class="badge">عام — شعبة B</span>'}
                    </div>
                    <span class="field-hint mono">${escapeHtml(formatBaghdadDateTime(ann.updatedAt || ann.createdAt, { includeTime: false, includeWeekday: false }))}</span>
                  </div>
                  <h3 style="margin:0 0 4px; font-size:0.95rem; font-weight:600;" class="wrap-anywhere">${escapeHtml(ann.title)}</h3>
                  <p style="margin:0; font-size:0.86rem; color:var(--ink-secondary);" class="wrap-anywhere">${escapeHtml(ann.body)}</p>
                </article>
              `;
            }).join('') : '<p class="field-hint">لا توجد تبليغات منشورة حالياً.</p>'}
          </section>
        </div>

        <!-- Upcoming Snapshot: Math Homework, Exams, Quizzes, Seminars -->
        <aside class="stack">
          <section class="card card-pad stack-sm">
            <div class="panel-head" style="margin-bottom:4px;">
              <h2 class="panel-title">${icon('sigma', 18)} دفتر واجبات الرياضيات</h2>
              <a href="#course/MT101/homework" class="btn btn-sm btn-ghost">فتح الدفتر</a>
            </div>
            <p class="field-hint" style="margin:0;">الواجبات المنشورة: <strong class="mono">${activeMathHws.length}</strong> · المكتملة الحل: <strong class="mono">${activeMathHws.filter(h => h.solutionStatus === 'complete').length}</strong></p>
            <button type="button" class="btn btn-sm" id="homeExportMathPdfBtn">
              ${icon('printer', 15)}<span>تصدير الدفتر المجمّع (PDF)</span>
            </button>
          </section>

          <section class="card card-pad stack-sm">
            <div class="panel-head" style="margin-bottom:4px;">
              <h2 class="panel-title">${icon('clipboard', 18)} الكوزات والاختبارات</h2>
              <a href="#exams" class="btn btn-sm btn-ghost">عرض الكل</a>
            </div>
            <div class="row-wrap">
              <span class="badge badge-accent">مواعيد قادمة: <strong class="mono">${upcomingExams.length}</strong></span>
              ${postponedTbd.length ? `<span class="badge badge-warn">مؤجلة بلا موعد: <strong class="mono">${postponedTbd.length}</strong></span>` : ''}
              <span class="badge badge-ok">اختبارات تدريبية: <strong class="mono">${activeQuizzes.length}</strong></span>
            </div>
            ${upcomingExams[0] ? `<p class="field-hint" style="margin:0;">الأقرب: <strong>${escapeHtml(upcomingExams[0].title)}</strong> (${escapeHtml(formatBaghdadDateTime(upcomingExams[0].dateISO))})</p>` : '<p class="field-hint" style="margin:0;">لا توجد إعلانات كوزات أو امتحانات قادمة حالياً.</p>'}
          </section>

          <section class="card card-pad stack-sm">
            <div class="panel-head" style="margin-bottom:4px;">
              <h2 class="panel-title">${icon('users', 18)} السمنرات القريبة</h2>
              <a href="#seminars" class="btn btn-sm btn-ghost">كل المجموعات</a>
            </div>
            ${nextSeminar ? `
              <p class="field-hint" style="margin:0;">
                <strong>مجموعة #${escapeHtml(nextSeminar.groupNumber)} (${escapeHtml(nextSeminar.subjectId)})</strong> — ${escapeHtml(nextSeminar.topic || 'الموضوع غير محدد')}<br/>
                ${escapeHtml(formatBaghdadDateTime(nextSeminar.scheduledDateISO))}
              </p>
            ` : `<p class="field-hint" style="margin:0;">${activeSeminars.length ? `إجمالي المجموعات المسجلة: ${activeSeminars.length} (لا توجد مواعيد قريبة محددة).` : 'لم تُضف مجموعات سمنرات لشعبة B بعد.'}</p>`}
          </section>
        </aside>
      </div>

      <!-- 6 Section B Courses Grid -->
      <section class="stack-sm">
        <div class="panel-head">
          <h2 class="panel-title">${icon('book', 18)} مواد شعبة B (${pub.courses.length} مواد)</h2>
          <a href="#courses" class="btn btn-sm btn-ghost">استعراض كل المواد</a>
        </div>
        <div class="grid grid-3">
          ${pub.courses.map(c => renderCourseSummaryCard(c, pub)).join('')}
        </div>
      </section>
    </div>
  `;
}

function renderCourseSummaryCard(course, pub) {
  const activeSemesterId = pub.portalSettings.activeSemesterId;
  const matCount = pub.materials.filter(m => m.subjectId === course.id && m.semesterId === activeSemesterId).length;
  const slot = pub.schedule.find(s => s.subjectId === course.id);
  const semCount = pub.seminars.filter(s => s.subjectId === course.id && s.semesterId === activeSemesterId).length;
  const quizCount = pub.practiceQuizzes.filter(q => q.subjectId === course.id && q.semesterId === activeSemesterId).length;

  return `
    <a href="#course/${escapeHtml(course.id)}" class="course-card">
      <div class="stack-sm" style="gap:8px;">
        <div class="row-between">
          <span class="badge mono" style="border-color:${escapeHtml(course.accent)}40; background:${escapeHtml(course.accentSoft)}; color:var(--ink);">
            <span class="course-dot" style="background:${escapeHtml(course.accent)};"></span>
            ${escapeHtml(course.code)}
          </span>
          ${slot ? `<span class="field-hint mono">${DAYS_AR[slot.day]} · ${escapeHtml(slot.room)}</span>` : ''}
        </div>
        <div>
          <h3 style="margin:0; font-size:1.02rem; font-weight:600;">${escapeHtml(course.nameAr)}</h3>
          <div class="field-hint ltr-inline" style="margin-top:2px;">${escapeHtml(course.nameEn)}</div>
        </div>
        <div class="field-hint">${escapeHtml(course.instructor)}</div>
      </div>

      <div class="row-wrap" style="padding-top:10px; border-top:1px solid var(--border); font-size:0.78rem; color:var(--ink-muted);">
        <span>ملفات: <strong class="mono">${matCount}</strong></span>
        ${course.id === 'MT101' ? `<span>· دفتر واجبات: <strong class="mono">${selectMathHomeworksForBooklet(pub.mathHomeworks, { semesterId: activeSemesterId }).length}</strong></span>` : ''}
        <span>· اختبارات: <strong class="mono">${quizCount}</strong></span>
        <span>· سمنرات: <strong class="mono">${semCount}</strong></span>
      </div>
    </a>
  `;
}

// ============================================================================
// VIEW 2: COURSES LIST (#courses) & COURSE DETAIL (#course/<ID>)
// ============================================================================
function renderCoursesView(pub) {
  return `
    <div class="stack-lg">
      <div class="row-between">
        <div>
          <h1 style="margin:0; font-size:1.35rem;">المواد الدراسية — شعبة B</h1>
          <p class="field-hint" style="margin:4px 0 0;">اختر أي مادة للاطلاع على المحاضرات والملازم، الشرح والملخصات، الواجبات والحلول، الكوزات، الاختبارات التدريبية، والسمنرات.</p>
        </div>
        <a href="${escapeHtml(pub.portalSettings.driveRootUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">
          ${icon('external', 15)}<span>مجلد المصادر الكامل</span>
        </a>
      </div>
      <div class="grid grid-3">
        ${pub.courses.map(c => renderCourseSummaryCard(c, pub)).join('')}
      </div>
    </div>
  `;
}

function renderCourseDetailView(pub, courseId, routeTab) {
  const course = courseById(pub, courseId);
  if (!course) {
    return `<div class="empty-state"><h3>المادة غير موجودة</h3><p>الرمز المطلوب لا يتبع مواد شعبة B المعتمدة.</p><a href="#courses" class="btn btn-sm" style="margin-top:12px;">العودة إلى المواد</a></div>`;
  }

  const activeSemesterId = pub.portalSettings.activeSemesterId;
  const validTabs = ['lectures', 'summaries', 'homework', 'exams', 'quizzes', 'seminars'];
  const tab = validTabs.includes(routeTab) ? routeTab : (validTabs.includes(uiState.courseSubTab) ? uiState.courseSubTab : 'lectures');
  uiState.courseSubTab = tab;

  const slots = pub.schedule.filter(s => s.subjectId === course.id);
  const allCourseMats = pub.materials
    .filter(m => m.subjectId === course.id && m.semesterId === activeSemesterId)
    .sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0));
  const lectures = allCourseMats.filter(m => ['lecture', 'lab', 'book', 'reference'].includes(m.category));
  const summaries = allCourseMats.filter(m => m.category === 'summary');
  const mathHws = course.id === 'MT101' ? selectMathHomeworksForBooklet(pub.mathHomeworks, { semesterId: activeSemesterId }) : [];
  const courseExams = pub.examAnnouncements.filter(e => e.subjectId === course.id && e.semesterId === activeSemesterId);
  const { upcoming, postponedTbd, pastOrEnded } = partitionExamAnnouncements(courseExams);
  const courseQuizzes = pub.practiceQuizzes.filter(q => q.subjectId === course.id && q.semesterId === activeSemesterId);
  const courseSeminars = listPublicSeminars(pub.seminars, { subjectId: course.id, semesterId: activeSemesterId });
  const nextSem = findNextUpcomingSeminar(courseSeminars);
  const attempts = loadLocalQuizAttempts();

  const tabMeta = [
    ['lectures', `المحاضرات والملازم (${lectures.length})`],
    ['summaries', `الشرح والملخصات (${summaries.length})`],
    ['homework', course.id === 'MT101' ? `دفتر الواجبات والحلول (${mathHws.length})` : 'الواجبات والحلول'],
    ['exams', `إعلانات الكوزات (${courseExams.length})`],
    ['quizzes', `الاختبارات التدريبية (${courseQuizzes.length})`],
    ['seminars', `السمنرات (${courseSeminars.length})`]
  ];

  let tabBody = '';
  if (tab === 'lectures') {
    tabBody = lectures.length
      ? `<div class="grid grid-2">${lectures.map(m => renderMaterialCard(m, null)).join('')}</div>`
      : `<div class="empty-state">${icon('file', 28)}<h3>لا توجد محاضرات منشورة بعد</h3><p>ستظهر المحاضرات والملازم هنا فور نشرها من إدارة شعبة B، أو يمكنك مراجعة مجلد المادة على Google Drive.</p></div>`;
  } else if (tab === 'summaries') {
    tabBody = summaries.length
      ? `<div class="grid grid-2">${summaries.map(m => renderMaterialCard(m, null)).join('')}</div>`
      : `<div class="empty-state">${icon('book', 28)}<h3>لا توجد ملخصات منشورة لهذه المادة بعد</h3><p>عند إضافة شروحات أو ملخصات جديدة ستظهر هنا مباشرة.</p></div>`;
  } else if (tab === 'homework') {
    if (course.id === 'MT101') {
      tabBody = `
        <div class="stack">
          <div class="card card-pad row-between">
            <div class="stack-sm" style="gap:4px;">
              <h2 style="margin:0; font-size:1.05rem;">دفتر واجبات الرياضيات 1 وحلولها (MT101)</h2>
              <p class="field-hint" style="margin:0;">ملف منظم وقابل للطباعة يجمع واجبات المادة وحلولها بخطوات واضحة لتسليمه عند طلب المدرس. لا يمثل هذا الدفتر وعداً بدرجة أو تقييم رسمي.</p>
            </div>
            <div class="row-wrap">
              <button type="button" class="btn btn-primary btn-sm" id="exportAllMathPdfBtn">
                ${icon('printer', 15)}<span>تصدير الدفتر المجمّع (PDF)</span>
              </button>
            </div>
          </div>

          ${mathHws.length ? mathHws.map(hw => {
            const revealed = uiState.mathRevealed.has(hw.id);
            const steps = Array.isArray(hw.solutionSteps) ? hw.solutionSteps.filter(s => String(s).trim()) : [];
            const imageAtts = (hw.attachments || []).filter(a => a.type === 'image' || /\.(png|jpe?g|webp)$/i.test(a.url || '') || String(a.url || '').startsWith('data:image/'));
            const linkAtts = (hw.attachments || []).filter(a => !imageAtts.includes(a));

            return `
              <article class="card card-pad stack-sm">
                <div class="row-between">
                  <div class="row-wrap">
                    <span class="badge badge-accent mono">واجب #${escapeHtml(hw.number)}</span>
                    <span class="badge ${hw.solutionStatus === 'complete' ? 'badge-ok' : 'badge-warn'}">
                      ${hw.solutionStatus === 'complete' ? 'الحل مكتمل' : 'الحل ناقص — قيد التوثيق'}
                    </span>
                    ${hw.date ? `<span class="field-hint mono">${escapeHtml(hw.date)}</span>` : ''}
                  </div>
                  <button type="button" class="btn btn-sm" data-export-single-hw="${escapeHtml(hw.id)}">
                    ${icon('download', 14)}<span>تنزيل / طباعة هذا الواجب</span>
                  </button>
                </div>

                <div>
                  <h3 style="margin:0; font-size:1.02rem; font-weight:600;">${escapeHtml(hw.title)}</h3>
                  ${hw.topic ? `<p class="field-hint" style="margin:4px 0 0;">المحاضرة / الموضوع: ${escapeHtml(hw.topic)}</p>` : ''}
                </div>

                <div class="math-q-box">
                  <div class="field-label" style="margin-bottom:6px;">نص الأسئلة</div>
                  <div class="wrap-anywhere">${renderMathSafeHtml(hw.questionsText)}</div>
                </div>

                <div>
                  <button type="button" class="btn btn-sm" data-toggle-solution="${escapeHtml(hw.id)}" aria-expanded="${revealed}">
                    ${icon(revealed ? 'eyeOff' : 'eye', 15)}
                    <span>${revealed ? 'إخفاء الحل' : 'إظهار الحل والخطوات'}</span>
                  </button>
                </div>

                ${revealed ? `
                  <div class="math-sol-box stack-sm">
                    <div class="row-between">
                      <div class="field-label">خطوات الحل</div>
                      <span class="badge ${hw.solutionStatus === 'complete' ? 'badge-ok' : 'badge-warn'}">
                        ${hw.solutionStatus === 'complete' ? 'موثّق' : 'ناقص'}
                      </span>
                    </div>
                    ${steps.length ? `
                      <ol style="margin:0; padding-right:20px;" class="stack-sm">
                        ${steps.map(st => `<li class="wrap-anywhere">${renderMathSafeHtml(st)}</li>`).join('')}
                      </ol>
                    ` : `
                      <div class="callout callout-warn">
                        ${icon('alert', 16)}
                        <span>الحل غير مكتمل بعد. لا يقوم الموقع بتوليد حلول تلقائية ونسبتها للمدرس؛ سيظهر الحل فور توثيقه من الإدارة.</span>
                      </div>
                    `}
                    ${hw.solutionSourceNote ? `<p class="field-hint" style="margin:0;">ملاحظة: ${escapeHtml(hw.solutionSourceNote)}</p>` : ''}
                  </div>
                ` : ''}

                ${imageAtts.length ? `
                  <div class="grid grid-2">
                    ${imageAtts.map(img => `
                      <figure style="margin:0; border:1px solid var(--border); border-radius:var(--radius-sm); padding:8px; background:var(--surface-2);">
                        <img src="${escapeHtml(img.url)}" alt="${escapeHtml(img.title || 'صورة سبورة / واجب')}" loading="lazy" style="width:100%; max-height:260px; object-fit:contain; border-radius:6px;" />
                        <figcaption class="field-hint" style="margin-top:6px;">${escapeHtml(img.title || 'صورة مرفقة')}</figcaption>
                      </figure>
                    `).join('')}
                  </div>
                ` : ''}

                ${linkAtts.length ? `
                  <div class="row-wrap">
                    ${linkAtts.map(att => `<a href="${escapeHtml(att.url)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">${icon('external', 14)}<span>${escapeHtml(att.title || 'مرفق')}</span></a>`).join('')}
                  </div>
                ` : ''}
              </article>
            `;
          }).join('') : `<div class="empty-state">${icon('sigma', 28)}<h3>لا توجد واجبات رياضيات منشورة بعد</h3><p>ستظهر الواجبات وحلولها هنا فور إضافتها من لوحة الإدارة.</p></div>`}
        </div>
      `;
    } else {
      tabBody = `<div class="empty-state">${icon('clipboard', 28)}<h3>لا توجد واجبات منشورة لهذه المادة حالياً</h3><p>يمكن لإدارة الشعبة إضافة واجبات أو مراجعها ضمن قسم المحاضرات والملفات.</p></div>`;
    }
  } else if (tab === 'exams') {
    const ordered = [...upcoming, ...postponedTbd, ...pastOrEnded];
    tabBody = ordered.length
      ? `<div class="grid grid-2">${ordered.map(ex => renderExamAnnouncementCard(ex, pub)).join('')}</div>`
      : `<div class="empty-state">${icon('calendar', 28)}<h3>لا توجد إعلانات كوزات أو امتحانات لهذه المادة</h3><p>عندما يحدد التدريسي موعد كوز أو امتحان، ستنشره الإدارة هنا بتوقيت بغداد مع الموضوعات المطلوبة.</p></div>`;
  } else if (tab === 'quizzes') {
    tabBody = courseQuizzes.length
      ? `<div class="grid grid-2">${courseQuizzes.map(qz => renderPracticeQuizCard(qz, pub, attempts[qz.id])).join('')}</div>`
      : `<div class="empty-state">${icon('clipboard', 28)}<h3>لا توجد اختبارات تدريبية منشورة لهذه المادة بعد</h3><p>يمكن للإدارة استيراد اختبار جاهز بصيغة JSON أو إنشاؤه يدوياً ليتمكن الطلبة من التدرب عليه هنا.</p></div>`;
  } else if (tab === 'seminars') {
    tabBody = courseSeminars.length
      ? `<div class="grid grid-2">${courseSeminars.map(g => renderSeminarCard(g, pub, nextSem?.id === g.id)).join('')}</div>`
      : `<div class="empty-state">${icon('users', 28)}<h3>لا توجد مجموعات سمنار مسجلة لشعبة B في هذه المادة بعد</h3><p>${course.id === 'PF101' ? 'ملاحظة: الملف الموجود حالياً في مجلد د. قحطان يخص شعبة A فقط، ولم يُستورد ضمن شعبة B.' : 'ستظهر المجموعات وأدوارها ومواضيعها هنا فور إضافتها من الإدارة.'}</p></div>`;
  }

  return `
    <div class="stack-lg">
      <div class="row-wrap">
        <a href="#courses" class="btn btn-sm btn-ghost">${icon('chevronRight', 15)}<span>كل المواد</span></a>
      </div>

      <section class="card card-pad stack-sm" style="border-top:3px solid ${escapeHtml(course.accent)};">
        <div class="row-between">
          <div class="row-wrap">
            <span class="badge mono" style="border-color:${escapeHtml(course.accent)}40; background:${escapeHtml(course.accentSoft)}; color:var(--ink);">${escapeHtml(course.code)}</span>
            <span class="badge">${escapeHtml(course.instructor)}</span>
            ${slots.map(s => `<span class="badge mono">${DAYS_AR[s.day]} · ${escapeHtml(s.timeLabel)} · ${escapeHtml(s.room)}</span>`).join('')}
          </div>
          <a href="${escapeHtml(course.driveFolderUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">
            ${icon('external', 15)}<span>مجلد المادة (Drive)</span>
          </a>
        </div>
        <div>
          <h1 style="margin:0; font-size:1.35rem;">${escapeHtml(course.nameAr)}</h1>
          <div class="field-hint ltr-inline" style="margin-top:2px;">${escapeHtml(course.nameEn)}</div>
          <p style="margin:8px 0 0; font-size:0.9rem; color:var(--ink-secondary);">${escapeHtml(course.description)}</p>
        </div>
        ${course.sourceNotes ? `<div class="callout">${icon('alert', 16)}<span>${escapeHtml(course.sourceNotes)}</span></div>` : ''}
      </section>

      <div class="tab-bar" role="tablist" aria-label="أقسام المادة">
        ${tabMeta.map(([k, lbl]) => `
          <a href="#course/${escapeHtml(course.id)}/${k}" role="tab" aria-selected="${tab === k}" class="tab-btn" style="text-decoration:none;">
            ${escapeHtml(lbl)}
          </a>
        `).join('')}
      </div>

      <section>${tabBody}</section>
    </div>
  `;
}

// ============================================================================
// VIEW 3: SECTION B SCHEDULE (#schedule)
// ============================================================================
function renderScheduleView(pub) {
  const nowParts = getBaghdadParts(new Date());
  const todayIdx = nowParts?.dayIndex ?? -1;
  const studyDays = [2, 3, 4]; // Tuesday, Wednesday, Thursday (Verified Section B days)
  const extraDays = [...new Set(pub.schedule.map(s => s.day))].filter(d => !studyDays.includes(d)).sort();
  const displayDays = [...studyDays, ...extraDays].sort((a, b) => a - b);

  return `
    <div class="stack-lg">
      <div class="row-between">
        <div>
          <h1 style="margin:0; font-size:1.35rem;">الجدول الأسبوعي — شعبة B</h1>
          <p class="field-hint" style="margin:4px 0 0;">الجدول المسائي المعتمد لشعبة B (${escapeHtml(pub.portalSettings.academicYear)} — ${escapeHtml(pub.portalSettings.semesterName)}) بتوقيت بغداد.</p>
        </div>
        <div class="row-wrap">
          <a href="${escapeHtml(pub.portalSettings.schedulePdfUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">
            ${icon('external', 15)}<span>نسخة الجدول الرسمية (PDF)</span>
          </a>
        </div>
      </div>

      <div class="stack">
        ${displayDays.map(day => {
          const slots = pub.schedule.filter(s => s.day === day).sort((a, b) => a.start.localeCompare(b.start));
          const isToday = day === todayIdx;
          return `
            <section class="card" ${isToday ? 'style="border-color:var(--accent);"' : ''}>
              <div class="row-between" style="padding:12px 16px; background:var(--surface-2); border-bottom:1px solid var(--border); border-radius:var(--radius-md) var(--radius-md) 0 0;">
                <div class="row-wrap">
                  <h2 style="margin:0; font-size:1rem;">${DAYS_AR[day]}</h2>
                  ${isToday ? '<span class="badge badge-accent">اليوم</span>' : ''}
                </div>
                <span class="mono field-hint">${slots.length} محاضرة</span>
              </div>
              <div class="grid grid-2 card-pad">
                ${slots.map(slot => {
                  const c = courseById(pub, slot.subjectId);
                  return `
                    <a href="#course/${escapeHtml(slot.subjectId)}" class="course-card" style="background:var(--surface-2);">
                      <div class="row-between">
                        <span class="badge mono" style="border-color:${escapeHtml(c?.accent || 'var(--accent)')}40; background:${escapeHtml(c?.accentSoft || 'var(--accent-soft)')}; color:var(--ink);">
                          <span class="course-dot" style="background:${escapeHtml(c?.accent || 'var(--accent)')};"></span>
                          ${escapeHtml(slot.subjectId)}
                        </span>
                        <span class="mono" style="font-size:0.84rem; font-weight:600;">${escapeHtml(slot.timeLabel)}</span>
                      </div>
                      <div>
                        <div style="font-size:1rem; font-weight:600;">${escapeHtml(c?.nameAr || slot.subjectId)}</div>
                        <div class="field-hint ltr-inline">${escapeHtml(c?.nameEn || '')}</div>
                      </div>
                      <div class="row-between" style="padding-top:8px; border-top:1px solid var(--border);">
                        <span class="field-hint">${escapeHtml(c?.instructor || '')}</span>
                        <span class="badge mono">${icon('mapPin', 13)} ${escapeHtml(slot.room)}</span>
                      </div>
                    </a>
                  `;
                }).join('')}
              </div>
            </section>
          `;
        }).join('')}
      </div>

      <div class="callout">
        ${icon('book', 17)}
        <div>
          <strong>مرجع مساند:</strong> ${escapeHtml(pub.portalSettings.curriculumGuideNote)}
          <a href="${escapeHtml(pub.portalSettings.curriculumGuideUrl)}" target="_blank" rel="noopener noreferrer" style="color:var(--accent); margin-right:6px;">فتح دليل المنهاج (PDF)</a>
        </div>
      </div>
    </div>
  `;
}

// ============================================================================
// VIEW 4: EXAMS & INTERACTIVE PRACTICE QUIZZES (#exams & #quiz/<id>)
// ============================================================================
function renderPracticeQuizCard(quiz, pub, lastAttempt) {
  const course = courseById(pub, quiz.subjectId);
  const qCount = (quiz.questions || []).length;
  return `
    <article class="card card-pad stack-sm">
      <div class="row-between">
        <div class="row-wrap">
          ${courseChipHtml(course)}
          <span class="badge badge-ok">اختبار تدريبي تفاعلي</span>
        </div>
        <span class="mono field-hint">${qCount} سؤال · ${escapeHtml(quiz.totalPoints)} درجة</span>
      </div>
      <div>
        <h3 style="margin:0; font-size:1rem; font-weight:600;" class="wrap-anywhere">${escapeHtml(quiz.title)}</h3>
        ${quiz.description ? `<p style="margin:6px 0 0; font-size:0.86rem; color:var(--ink-muted);" class="wrap-anywhere">${escapeHtml(quiz.description)}</p>` : ''}
      </div>
      ${quiz.sourceAttribution ? `<div class="field-hint">المصدر: ${escapeHtml(quiz.sourceAttribution)}</div>` : ''}
      ${lastAttempt ? `<div class="badge badge-accent">آخر محاولة على جهازك: ${escapeHtml(lastAttempt.earnedPoints)} / ${escapeHtml(lastAttempt.autoGradablePoints)} (${escapeHtml(lastAttempt.percentage)}%)</div>` : ''}
      <div class="row-between" style="padding-top:10px; border-top:1px solid var(--border);">
        <span class="field-hint">بدون حساب طالب · نتيجة شخصية تدريبية</span>
        <a href="#quiz/${escapeHtml(quiz.id)}" class="btn btn-sm btn-primary">بدء الاختبار التدريبي</a>
      </div>
    </article>
  `;
}

function renderExamsView(pub) {
  const activeSemesterId = pub.portalSettings.activeSemesterId;
  const cf = uiState.examCourseFilter;

  const exams = pub.examAnnouncements.filter(e => e.semesterId === activeSemesterId && (!cf || e.subjectId === cf));
  const { upcoming, postponedTbd, pastOrEnded } = partitionExamAnnouncements(exams);

  const quizzes = pub.practiceQuizzes.filter(q => q.semesterId === activeSemesterId && (!cf || q.subjectId === cf));
  const attempts = loadLocalQuizAttempts();

  return `
    <div class="stack-lg">
      <div class="row-between">
        <div>
          <h1 style="margin:0; font-size:1.35rem;">الكوزات والامتحانات</h1>
          <p class="field-hint" style="margin:4px 0 0;">فصل واضح بين إعلانات المواعيد الرسمية للكوزات والامتحانات، وبين الاختبارات التدريبية التفاعلية داخل الموقع.</p>
        </div>
        <select id="examCourseFilterSelect" class="select" style="width:auto; min-width:210px;" aria-label="تصفية حسب المادة">
          <option value="">كل مواد شعبة B</option>
          ${pub.courses.map(c => `<option value="${escapeHtml(c.id)}" ${cf === c.id ? 'selected' : ''}>${escapeHtml(c.code)} — ${escapeHtml(c.nameAr)}</option>`).join('')}
        </select>
      </div>

      <div class="tab-bar" role="tablist">
        <button type="button" role="tab" aria-selected="${uiState.examsTab === 'announcements'}" class="tab-btn" data-exams-tab="announcements">
          ${icon('calendar', 15)}<span>إعلانات المواعيد الفعلية (${exams.length})</span>
        </button>
        <button type="button" role="tab" aria-selected="${uiState.examsTab === 'quizzes'}" class="tab-btn" data-exams-tab="quizzes">
          ${icon('clipboard', 15)}<span>الاختبارات التدريبية داخل الموقع (${quizzes.length})</span>
        </button>
      </div>

      ${uiState.examsTab === 'announcements' ? `
        <div class="stack-lg">
          <section class="stack-sm">
            <h2 class="panel-title">المواعيد القادمة (${upcoming.length})</h2>
            ${upcoming.length
              ? `<div class="grid grid-2">${upcoming.map(ex => renderExamAnnouncementCard(ex, pub)).join('')}</div>`
              : `<div class="empty-state">${icon('calendar', 26)}<h3>لا توجد كوزات أو امتحانات قادمة حالياً</h3><p>عند الإعلان عن موعد جديد من الإدارة سيظهر هنا مع العد التنازلي بتوقيت بغداد.</p></div>`}
          </section>

          ${postponedTbd.length ? `
            <section class="stack-sm">
              <h2 class="panel-title">مواعيد مؤجلة أو بانتظار التحديد (${postponedTbd.length})</h2>
              <div class="grid grid-2">${postponedTbd.map(ex => renderExamAnnouncementCard(ex, pub)).join('')}</div>
            </section>
          ` : ''}

          ${pastOrEnded.length ? `
            <section class="stack-sm">
              <h2 class="panel-title">مواعيد منتهية أو ملغاة (${pastOrEnded.length})</h2>
              <div class="grid grid-2">${pastOrEnded.map(ex => renderExamAnnouncementCard(ex, pub)).join('')}</div>
            </section>
          ` : ''}
        </div>
      ` : `
        <div class="stack">
          <div class="callout">
            ${icon('alert', 16)}
            <span>الاختبارات هنا <strong>تدريبية للتقويم الذاتي فقط</strong> بدون تسجيل دخول؛ نتائجك تُحفظ على جهازك الشخصي ولا تُعد سجلاً رسمياً للدرجات.</span>
          </div>
          ${quizzes.length
            ? `<div class="grid grid-2">${quizzes.map(qz => renderPracticeQuizCard(qz, pub, attempts[qz.id])).join('')}</div>`
            : `<div class="empty-state">${icon('clipboard', 28)}<h3>لا توجد اختبارات تدريبية منشورة حالياً</h3><p>يمكن للإدارة رفع ملف اختبار تدريبي جاهز بصيغة JSON أو إنشاؤه من لوحة الإدارة ليظهر هنا للطلبة.</p></div>`}
        </div>
      `}
    </div>
  `;
}

function renderQuizRunnerView(pub, quizId) {
  const quiz = pub.practiceQuizzes.find(q => q.id === quizId);
  if (!quiz) {
    return `<div class="empty-state"><h3>الاختبار التدريبي غير موجود أو غير منشور</h3><a href="#exams" class="btn btn-sm" style="margin-top:12px;">العودة إلى الاختبارات</a></div>`;
  }

  if (uiState.activeQuizId !== quiz.id) {
    uiState.activeQuizId = quiz.id;
    uiState.quizAnswers = {};
    uiState.quizCurrentIndex = 0;
    uiState.quizResult = null;
    uiState.quizImmediateChecked = new Set();
  }

  const course = courseById(pub, quiz.subjectId);
  const questions = quiz.questions || [];
  const curIdx = Math.max(0, Math.min(uiState.quizCurrentIndex, questions.length - 1));
  const curQ = questions[curIdx];
  const answeredCount = questions.filter(q => {
    const v = uiState.quizAnswers[q.id];
    return v !== undefined && v !== null && String(v).trim() !== '';
  }).length;
  const unansweredNums = questions.map((q, i) => {
    const v = uiState.quizAnswers[q.id];
    return (v === undefined || v === null || String(v).trim() === '') ? (i + 1) : null;
  }).filter(Boolean);

  // Result View after submit
  if (uiState.quizResult) {
    const res = uiState.quizResult;
    const hideKeys = res.answerVisibility === 'score_only';
    return `
      <div class="stack-lg">
        <div class="row-between">
          <a href="#exams" class="btn btn-sm btn-ghost">${icon('chevronRight', 15)}<span>العودة إلى الاختبارات</span></a>
          <button type="button" class="btn btn-sm btn-primary" id="retryQuizBtn">${icon('rotate', 15)}<span>إعادة المحاولة</span></button>
        </div>

        <section class="card card-pad stack">
          <div class="row-wrap">
            ${courseChipHtml(course)}
            <span class="badge badge-ok">تم التسليم التدريبي</span>
          </div>
          <h1 style="margin:0; font-size:1.3rem;">${escapeHtml(quiz.title)}</h1>
          <div class="grid grid-3">
            <div class="countdown-cell">
              <div class="countdown-num" style="color:var(--accent);">${escapeHtml(res.earnedPoints)} / ${escapeHtml(res.autoGradablePoints)}</div>
              <div class="countdown-lbl">الدرجة الآلية (${escapeHtml(res.percentage)}%)</div>
            </div>
            <div class="countdown-cell">
              <div class="countdown-num" style="color:var(--ok);">${escapeHtml(res.correctCount)}</div>
              <div class="countdown-lbl">إجابات صحيحة</div>
            </div>
            <div class="countdown-cell">
              <div class="countdown-num" style="color:var(--danger);">${escapeHtml(res.incorrectCount)}</div>
              <div class="countdown-lbl">إجابات خاطئة (${res.unansweredIds.length} غير مجاب)</div>
            </div>
          </div>
          <div class="callout">
            ${icon('alert', 16)}
            <span>${escapeHtml(res.disclaimer)} ${res.selfReviewCount ? `تتضمن المحاولة ${res.selfReviewCount} سؤالاً نصياً للمراجعة الذاتية غير محسوب ضمن التصحيح الآلي.` : ''}</span>
          </div>
        </section>

        ${hideKeys ? `
          <div class="callout callout-warn">
            ${icon('eyeOff', 16)}
            <span>إعداد هذا الاختبار يعرض النتيجة الإجمالية فقط دون كشف مفاتيح الإجابات.</span>
          </div>
        ` : `
          <section class="stack">
            <h2 class="panel-title">مراجعة الإجابات والتفسير</h2>
            ${questions.map((q, idx) => {
              const b = res.breakdown.find(x => x.questionId === q.id);
              const badgeCls = b?.status === 'correct' ? 'badge-ok' : (b?.status === 'incorrect' ? 'badge-danger' : (b?.status === 'self_review' ? 'badge-accent' : 'badge-warn'));
              const badgeLbl = b?.status === 'correct' ? 'صحيحة' : (b?.status === 'incorrect' ? 'خاطئة' : (b?.status === 'self_review' ? 'مراجعة ذاتية' : 'غير مجاب'));
              return `
                <article class="card card-pad stack-sm">
                  <div class="row-between">
                    <span class="badge mono">سؤال ${idx + 1} · ${escapeHtml(q.points)} درجة</span>
                    <span class="badge ${badgeCls}">${badgeLbl}</span>
                  </div>
                  <div style="font-weight:600;" class="wrap-anywhere">${renderMathSafeHtml(q.prompt)}</div>
                  ${q.type === 'short_text' ? `
                    <div class="math-q-box">
                      <div class="field-hint">إجابتك: ${b?.userAnswer ? escapeHtml(b.userAnswer) : '<em>لم تُكتب إجابة</em>'}</div>
                      ${b?.modelAnswer ? `<div style="margin-top:6px;"><strong>الإجابة النموذجية للمراجعة الذاتية:</strong> ${escapeHtml(b.modelAnswer)}</div>` : ''}
                    </div>
                  ` : `
                    <div class="stack-sm">
                      ${(q.options || []).map(opt => {
                        const isUser = b?.userAnswer === opt.id;
                        const isRight = b?.correctOptionId === opt.id;
                        const cls = isRight ? 'correct' : (isUser && !isRight ? 'wrong' : '');
                        return `<div class="quiz-opt ${cls}" style="cursor:default;">
                          <span class="mono" style="font-size:0.8rem;">${isRight ? '✓' : (isUser ? '✕' : '•')}</span>
                          <span class="wrap-anywhere">${escapeHtml(opt.text)}</span>
                        </div>`;
                      }).join('')}
                    </div>
                  `}
                  ${b?.explanation ? `<div class="callout">${icon('book', 15)}<span><strong>التفسير:</strong> ${escapeHtml(b.explanation)} ${b.reference ? `(${escapeHtml(b.reference)})` : ''}</span></div>` : ''}
                </article>
              `;
            }).join('')}
          </section>
        `}
      </div>
    `;
  }

  // Active Question Taking View
  const currentVal = uiState.quizAnswers[curQ.id] ?? '';
  const isImmediateChecked = quiz.answerVisibility === 'immediate' && uiState.quizImmediateChecked.has(curQ.id);

  return `
    <div class="stack-lg">
      <div class="row-between">
        <a href="#exams" class="btn btn-sm btn-ghost">${icon('chevronRight', 15)}<span>إلغاء والعودة</span></a>
        <span class="badge mono">أُجيب عن ${answeredCount} / ${questions.length}</span>
      </div>

      <section class="card card-pad stack-sm">
        <div class="row-wrap">
          ${courseChipHtml(course)}
          <span class="badge badge-ok">اختبار تدريبي</span>
          <span class="badge mono">${escapeHtml(quiz.totalPoints)} درجة</span>
        </div>
        <h1 style="margin:0; font-size:1.25rem;">${escapeHtml(quiz.title)}</h1>
        ${quiz.instructions ? `<p class="field-hint" style="margin:0;">${escapeHtml(quiz.instructions)}</p>` : ''}

        <!-- Question Navigator -->
        <div class="row-wrap" role="navigation" aria-label="التنقل بين أسئلة الاختبار" style="padding-top:8px;">
          ${questions.map((q, i) => {
            const answered = uiState.quizAnswers[q.id] !== undefined && String(uiState.quizAnswers[q.id]).trim() !== '';
            const isCur = i === curIdx;
            return `<button type="button" data-quiz-jump="${i}" class="btn btn-sm mono ${isCur ? 'btn-primary' : ''}" style="min-width:38px; padding:0 8px; ${!isCur && answered ? 'border-color:var(--ok); color:var(--ok);' : ''}" aria-label="السؤال ${i + 1}${answered ? ' (مجاب)' : ' (غير مجاب)'}">${i + 1}</button>`;
          }).join('')}
        </div>
      </section>

      <section class="card card-pad stack">
        <div class="row-between">
          <span class="badge badge-accent mono">السؤال ${curIdx + 1} من ${questions.length}</span>
          <span class="field-hint mono">${escapeHtml(curQ.points)} درجة</span>
        </div>
        <div style="font-size:1.05rem; font-weight:600;" class="wrap-anywhere">${renderMathSafeHtml(curQ.prompt)}</div>

        ${curQ.type === 'short_text' ? `
          <div class="field">
            <label for="quizShortTextInput" class="field-label">إجابتك النصية (للمراجعة الذاتية)</label>
            <textarea id="quizShortTextInput" class="textarea" data-quiz-text="${escapeHtml(curQ.id)}" placeholder="اكتب إجابتك هنا…">${escapeHtml(currentVal)}</textarea>
          </div>
        ` : `
          <div class="stack-sm" role="radiogroup" aria-label="خيارات السؤال">
            ${(curQ.options || []).map(opt => {
              const selected = currentVal === opt.id;
              let feedbackCls = selected ? 'selected' : '';
              if (isImmediateChecked && curQ.correctOptionId) {
                if (opt.id === curQ.correctOptionId) feedbackCls = 'correct';
                else if (selected) feedbackCls = 'wrong';
              }
              return `
                <button type="button" role="radio" aria-checked="${selected}" data-quiz-opt="${escapeHtml(opt.id)}" data-quiz-qid="${escapeHtml(curQ.id)}" class="quiz-opt ${feedbackCls}">
                  <span class="mono" style="width:22px; text-align:center;">${selected ? '●' : '○'}</span>
                  <span class="wrap-anywhere">${escapeHtml(opt.text)}</span>
                </button>
              `;
            }).join('')}
          </div>
        `}

        ${isImmediateChecked && curQ.explanation ? `
          <div class="callout">${icon('book', 16)}<span>${escapeHtml(curQ.explanation)}</span></div>
        ` : ''}

        ${unansweredNums.length ? `<div class="field-hint">الأسئلة غير المجابة بعد: <span class="mono">${unansweredNums.join('، ')}</span></div>` : '<div class="field-hint" style="color:var(--ok);">تمت الإجابة عن جميع الأسئلة.</div>'}

        <div class="row-between" style="padding-top:12px; border-top:1px solid var(--border);">
          <div class="row-wrap">
            <button type="button" class="btn btn-sm" id="quizPrevBtn" ${curIdx === 0 ? 'disabled' : ''}>السابق</button>
            <button type="button" class="btn btn-sm" id="quizNextBtn" ${curIdx >= questions.length - 1 ? 'disabled' : ''}>التالي</button>
          </div>
          <button type="button" class="btn btn-primary" id="submitQuizBtn">${icon('check', 16)}<span>تسليم الاختبار وعرض النتيجة</span></button>
        </div>
      </section>
    </div>
  `;
}

// ============================================================================
// VIEW 5: SEMINARS (#seminars)
// ============================================================================
function renderSeminarsView(pub) {
  const activeSemesterId = pub.portalSettings.activeSemesterId;
  const groups = listPublicSeminars(pub.seminars, {
    subjectId: uiState.seminarCourseFilter,
    semesterId: activeSemesterId,
    searchStudent: uiState.seminarSearch
  });
  const nextGroup = findNextUpcomingSeminar(groups);

  return `
    <div class="stack-lg">
      <div>
        <h1 style="margin:0; font-size:1.35rem;">السمنرات والمجموعات — شعبة B</h1>
        <p class="field-hint" style="margin:4px 0 0;">لكل مادة مجموعاتها المستقلة (من طالب واحد إلى 4 طلاب كحد أقصى). ابحث باسمك لمعرفة مجموعتك وموضوعك وموعد إلقائك.</p>
      </div>

      <div class="card card-pad grid grid-2">
        <div class="search-wrap">
          ${icon('search', 18)}
          <input id="seminarStudentSearch" type="search" class="input" aria-label="البحث باسم الطالب أو الموضوع" placeholder="ابحث باسم الطالب أو موضوع السمنار أو رقم المجموعة…" value="${escapeHtml(uiState.seminarSearch)}" />
        </div>
        <select id="seminarCourseSelect" class="select" aria-label="تصفية السمنرات حسب المادة">
          <option value="">كل مواد شعبة B</option>
          ${pub.courses.map(c => `<option value="${escapeHtml(c.id)}" ${uiState.seminarCourseFilter === c.id ? 'selected' : ''}>${escapeHtml(c.code)} — ${escapeHtml(c.nameAr)}</option>`).join('')}
        </select>
      </div>

      ${groups.length ? `
        <div class="grid grid-2">
          ${groups.map(g => renderSeminarCard(g, pub, nextGroup?.id === g.id)).join('')}
        </div>
      ` : `
        <div class="empty-state">
          ${icon('users', 28)}
          <h3>${uiState.seminarSearch ? 'لم يتم العثور على مجموعة مطابقة لبحثك' : 'لا توجد مجموعات سمنار مسجلة لشعبة B بعد'}</h3>
          <p>${uiState.seminarSearch ? 'جرّب كتابة الاسم الأول فقط أو مسح تصفية المادة.' : 'بإمكان محسن أو ممثل الشعبة إضافة المجموعات يدوياً أو استيرادها دفعة واحدة عبر JSON أو CSV من لوحة الإدارة. (ملف مجلد د. قحطان الحالي يخص شعبة A فقط لذا تم استبعاده).'}</p>
        </div>
      `}
    </div>
  `;
}

// ============================================================================
// VIEW 6: SEMESTER ARCHIVE (#archive)
// ============================================================================
function renderArchiveView(pub) {
  const archivedSemesters = pub.semesters.filter(s => s.status === 'archived');
  const selectedId = uiState.archiveSemesterId || archivedSemesters[0]?.id || '';

  let archivedContentHtml = '';
  if (selectedId) {
    const mats = pub.materials.filter(m => m.semesterId === selectedId);
    const hws = pub.mathHomeworks.filter(h => h.semesterId === selectedId);
    const sems = listPublicSeminars(pub.seminars, { semesterId: selectedId });
    const sched = (pub.allSchedules || []).filter(s => s.semesterId === selectedId);
    archivedContentHtml = `
      <div class="stack">
        <div class="row-wrap">
          <span class="badge">ملفات مؤرشفة: <strong class="mono">${mats.length}</strong></span>
          <span class="badge">واجبات رياضيات: <strong class="mono">${hws.length}</strong></span>
          <span class="badge">سمنرات: <strong class="mono">${sems.length}</strong></span>
          <span class="badge">حصص جدول الفصل: <strong class="mono">${sched.length}</strong></span>
        </div>
        ${mats.length ? `<div class="grid grid-2">${mats.map(m => renderMaterialCard(m, courseById(pub, m.subjectId))).join('')}</div>` : '<p class="field-hint">لا توجد ملفات منشورة ضمن هذا الفصل المؤرشف.</p>'}
      </div>
    `;
  }

  return `
    <div class="stack-lg">
      <div>
        <h1 style="margin:0; font-size:1.35rem;">أرشيف الفصول والمراجع المساندة</h1>
        <p class="field-hint" style="margin:4px 0 0;">يفصل الأرشيف محتوى الفصول السابقة عن الفصل النشط الحالي (${escapeHtml(pub.portalSettings.academicYear)} — ${escapeHtml(pub.portalSettings.semesterName)}) دون خلط أو حذف دائم.</p>
      </div>

      ${archivedSemesters.length ? `
        <div class="card card-pad stack">
          <div class="field" style="max-width:340px;">
            <label for="archiveSemesterSelect" class="field-label">اختر فصلاً مؤرشفاً</label>
            <select id="archiveSemesterSelect" class="select">
              ${archivedSemesters.map(s => `<option value="${escapeHtml(s.id)}" ${selectedId === s.id ? 'selected' : ''}>${escapeHtml(s.academicYear)} — ${escapeHtml(s.name)}</option>`).join('')}
            </select>
          </div>
          ${archivedContentHtml}
        </div>
      ` : `
        <div class="empty-state">
          ${icon('archive', 28)}
          <h3>لا توجد فصول مؤرشفة بعد</h3>
          <p>الفصل الحالي (${escapeHtml(pub.portalSettings.academicYear)} — ${escapeHtml(pub.portalSettings.semesterName)}) هو الفصل النشط الأول على البوابة. عند الانتقال إلى فصل جديد من لوحة الإدارة سيُحفظ محتوى هذا الفصل هنا تلقائياً.</p>
        </div>
      `}

      <section class="card card-pad stack-sm">
        <h2 class="panel-title">${icon('book', 18)} مراجع مساندة (ليست جزءاً من الجدول النشط)</h2>
        <div class="callout">
          ${icon('alert', 16)}
          <div>
            <strong>دليل المنهاج الدراسي (2023 / 2024):</strong> ${escapeHtml(pub.portalSettings.curriculumGuideNote)}
            <div style="margin-top:8px;">
              <a href="${escapeHtml(pub.portalSettings.curriculumGuideUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">
                ${icon('external', 14)}<span>فتح دليل المنهاج (PDF)</span>
              </a>
            </div>
          </div>
        </div>
      </section>
    </div>
  `;
}

// ============================================================================
// MAIN RENDER & INTERACTION BINDING
// ============================================================================
function renderApp() {
  const pub = store.getPublicState();
  const route = parseRoute();
  highlightActiveNav(route);

  // Sync dynamic header/footer text
  const brandTitle = document.getElementById('portalBrandTitle');
  const brandSub = document.getElementById('portalBrandSub');
  const footerCredit = document.getElementById('footerCredit');
  const footerMeta = document.getElementById('footerSemesterMeta');
  if (brandTitle) brandTitle.textContent = pub.portalSettings.shortTitle || 'بوابة شعبة B';
  if (brandSub) brandSub.textContent = `${pub.portalSettings.institution} · ${pub.portalSettings.academicYear}`;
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

function triggerMathBookletExport(onlyHomeworkId = null) {
  const pub = store.getPublicState();
  const hws = selectMathHomeworksForBooklet(pub.mathHomeworks, {
    semesterId: pub.portalSettings.activeSemesterId,
    onlyHomeworkId
  });
  if (!hws.length) {
    showToast('لا توجد واجبات منشورة للتصدير حالياً.', 'warn');
    return;
  }
  const html = buildMathBookletHtml(pub.mathHomeworks, {
    portalSettings: pub.portalSettings,
    onlyHomeworkId
  });
  const res = openMathBookletPrintWindow(html, onlyHomeworkId ? `MT101_HW_${onlyHomeworkId}.html` : 'MT101_SectionB_Booklet.html');
  showToast(res.mode === 'print_window' ? 'تم تجهيز دفتر الرياضيات للطباعة أو الحفظ بصيغة PDF.' : 'تم تنزيل نسخة الطباعة الجاهزة (افتحها واختر حفظ كـ PDF).');
}

document.addEventListener('click', async (e) => {
  if (e.target.closest('#clearHomeSearchBtn')) {
    uiState.searchQuery = '';
    renderApp();
    return;
  }

  if (e.target.closest('#exportAllMathPdfBtn') || e.target.closest('#homeExportMathPdfBtn')) {
    triggerMathBookletExport(null);
    return;
  }

  const singleHwBtn = e.target.closest('[data-export-single-hw]');
  if (singleHwBtn) {
    triggerMathBookletExport(singleHwBtn.dataset.exportSingleHw);
    return;
  }

  const toggleSol = e.target.closest('[data-toggle-solution]');
  if (toggleSol) {
    const id = toggleSol.dataset.toggleSolution;
    if (uiState.mathRevealed.has(id)) uiState.mathRevealed.delete(id);
    else uiState.mathRevealed.add(id);
    renderApp();
    return;
  }

  const examsTabBtn = e.target.closest('[data-exams-tab]');
  if (examsTabBtn) {
    uiState.examsTab = examsTabBtn.dataset.examsTab;
    renderApp();
    return;
  }

  // Practice Quiz interactions
  const qJump = e.target.closest('[data-quiz-jump]');
  if (qJump) {
    uiState.quizCurrentIndex = Number(qJump.dataset.quizJump);
    renderApp();
    return;
  }
  const qOpt = e.target.closest('[data-quiz-opt]');
  if (qOpt) {
    const qid = qOpt.dataset.quizQid;
    uiState.quizAnswers[qid] = qOpt.dataset.quizOpt;
    uiState.quizImmediateChecked.add(qid);
    renderApp();
    return;
  }
  if (e.target.closest('#quizPrevBtn')) {
    uiState.quizCurrentIndex = Math.max(0, uiState.quizCurrentIndex - 1);
    renderApp();
    return;
  }
  if (e.target.closest('#quizNextBtn')) {
    uiState.quizCurrentIndex += 1;
    renderApp();
    return;
  }
  if (e.target.closest('#submitQuizBtn')) {
    try {
      const result = await store.submitPracticeQuiz(uiState.activeQuizId, uiState.quizAnswers);
      uiState.quizResult = result;
      saveLocalQuizAttempt(result);
      showToast('تم تصحيح محاولتك التدريبية وحفظها محلياً على جهازك.');
      renderApp();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      showToast(err.message || 'تعذر تسليم الاختبار.', 'error');
    }
    return;
  }
  if (e.target.closest('#retryQuizBtn')) {
    uiState.quizAnswers = {};
    uiState.quizCurrentIndex = 0;
    uiState.quizResult = null;
    uiState.quizImmediateChecked = new Set();
    renderApp();
    return;
  }
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'homeQuickSearch') {
    uiState.searchQuery = e.target.value;
    renderApp();
    const inp = document.getElementById('homeQuickSearch');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
    return;
  }
  if (e.target.id === 'seminarStudentSearch') {
    uiState.seminarSearch = e.target.value;
    renderApp();
    const inp = document.getElementById('seminarStudentSearch');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
    return;
  }
  if (e.target.dataset.quizText) {
    uiState.quizAnswers[e.target.dataset.quizText] = e.target.value;
  }
});

document.addEventListener('change', (e) => {
  if (e.target.id === 'examCourseFilterSelect') {
    uiState.examCourseFilter = e.target.value;
    renderApp();
  } else if (e.target.id === 'seminarCourseSelect') {
    uiState.seminarCourseFilter = e.target.value;
    renderApp();
  } else if (e.target.id === 'archiveSemesterSelect') {
    uiState.archiveSemesterId = e.target.value;
    renderApp();
  }
});

window.addEventListener('hashchange', () => {
  renderApp();
  window.scrollTo({ top: 0, behavior: 'smooth' });
});

// Boot
initStaticChrome();
updateClock();
setInterval(updateClock, 30000);
store.subscribe(() => renderApp());
store.init().then(() => renderApp()).catch(err => {
  const root = document.getElementById('appRoot');
  if (root) {
    root.innerHTML = `<div class="callout callout-danger" role="alert">${icon('alert', 18)}<span>تعذر تهيئة البوابة: ${escapeHtml(err.message)}</span></div>`;
  }
});
