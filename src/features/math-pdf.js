import { isSoftDeleted } from '../core/rbac.js';
import { escapeHtml } from '../core/sanitize.js';
import { formatBaghdadDateTime, getBaghdadParts } from '../core/time.js';

/**
 * Safely render plain text with inline ($...$) and display ($$...$$) LaTeX math
 * using KaTeX when available in the browser, while escaping ALL non-math HTML
 * to guarantee zero XSS even on untrusted text!
 */
export function renderMathSafeHtml(rawText) {
  const text = String(rawText ?? '');
  if (!text) return '';

  const katexLib = typeof window !== 'undefined' ? window.katex : null;
  const segments = [];
  // Match $$...$$ first, then single $...$ (non-greedy, not empty)
  const regex = /(\$\$[\s\S]+?\$\$|\$(?!\s)([^$\n]+?)(?<!\s)\$)/g;
  let lastIdx = 0;
  let match;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIdx) {
      segments.push({ kind: 'text', value: text.slice(lastIdx, match.index) });
    }
    const token = match[0];
    const isDisplay = token.startsWith('$$');
    const expr = isDisplay ? token.slice(2, -2).trim() : token.slice(1, -1).trim();
    segments.push({ kind: isDisplay ? 'displayMath' : 'inlineMath', value: expr });
    lastIdx = regex.lastIndex;
  }
  if (lastIdx < text.length) {
    segments.push({ kind: 'text', value: text.slice(lastIdx) });
  }

  return segments.map(seg => {
    if (seg.kind === 'text') {
      return escapeHtml(seg.value).replace(/\n/g, '<br>');
    }
    if (katexLib && typeof katexLib.renderToString === 'function') {
      try {
        const rendered = katexLib.renderToString(seg.value, {
          displayMode: seg.kind === 'displayMath',
          throwOnError: false,
          strict: false
        });
        return seg.kind === 'displayMath'
          ? `<div class="math-block" dir="ltr">${rendered}</div>`
          : `<span class="math-inline" dir="ltr">${rendered}</span>`;
      } catch {
        // Fallback to escaped monospace math expression
      }
    }
    return seg.kind === 'displayMath'
      ? `<div class="math-block math-fallback" dir="ltr">${escapeHtml(seg.value)}</div>`
      : `<code class="math-inline math-fallback" dir="ltr">${escapeHtml(seg.value)}</code>`;
  }).join('');
}

/**
 * Filter & sort Math homeworks for student notebook or compiled PDF export.
 * Excludes drafts, deleted, and archived homeworks by default unless explicitly opted-in by admin.
 */
export function selectMathHomeworksForBooklet(homeworks, {
  semesterId,
  includeDrafts = false,
  includeArchived = false,
  onlyHomeworkId = null
} = {}) {
  return (homeworks || [])
    .filter(hw => {
      if (isSoftDeleted(hw)) return false;
      if (semesterId && hw.semesterId !== semesterId) return false;
      if (onlyHomeworkId && hw.id !== onlyHomeworkId) return false;
      if (hw.status === 'draft' && !includeDrafts) return false;
      if (hw.status === 'archived' && !includeArchived) return false;
      return true;
    })
    .sort((a, b) => (Number(a.orderIndex) || Number(a.number) || 0) - (Number(b.orderIndex) || Number(b.number) || 0));
}

/**
 * Build a clean, self-contained Arabic RTL printable HTML document suitable for
 * browser Print-to-PDF (preserves sharp Arabic shaping, KaTeX math formulas,
 * embedded handwriting/board images, Table of Contents, page breaks, and page numbers).
 */
export function buildMathBookletHtml(homeworks, {
  portalSettings = {},
  includeDrafts = false,
  includeArchived = false,
  onlyHomeworkId = null,
  nowInput = new Date()
} = {}) {
  const selected = selectMathHomeworksForBooklet(homeworks, {
    semesterId: portalSettings.activeSemesterId,
    includeDrafts,
    includeArchived,
    onlyHomeworkId
  });

  const baghdadNow = getBaghdadParts(nowInput);
  const updatedLabel = baghdadNow
    ? formatBaghdadDateTime(baghdadNow.isoBaghdad, { includeTime: true, includeWeekday: true })
    : '';
  const isSingle = Boolean(onlyHomeworkId && selected.length === 1);
  const docTitle = isSingle
    ? `واجب الرياضيات #${selected[0].number} — ${selected[0].title}`
    : `دفتر واجبات الرياضيات 1 وحلولها — شعبة B`;

  const tocHtml = !isSingle ? `
    <section class="pdf-toc">
      <h2>فهرس الواجبات (${selected.length})</h2>
      <table>
        <thead>
          <tr>
            <th style="width:64px">الرقم</th>
            <th>عنوان الواجب والموضوع</th>
            <th style="width:120px">التاريخ</th>
            <th style="width:110px">حالة الحل</th>
          </tr>
        </thead>
        <tbody>
          ${selected.map((hw, i) => `
            <tr>
              <td class="mono">${i + 1} (واجب ${escapeHtml(hw.number)})</td>
              <td>
                <strong>${escapeHtml(hw.title)}</strong>
                ${hw.topic ? `<div class="sub">${escapeHtml(hw.topic)}</div>` : ''}
              </td>
              <td class="mono">${escapeHtml(hw.date || 'غير محدد')}</td>
              <td>
                <span class="badge ${hw.solutionStatus === 'complete' ? 'ok' : 'warn'}">
                  ${hw.solutionStatus === 'complete' ? 'مكتمل' : 'ناقص / قيد التوثيق'}
                </span>
                ${hw.status !== 'published' ? `<span class="badge draft">${hw.status === 'draft' ? 'مسودة' : 'مؤرشف'}</span>` : ''}
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </section>
  ` : '';

  const itemsHtml = selected.map((hw, idx) => {
    const steps = Array.isArray(hw.solutionSteps) ? hw.solutionSteps.filter(s => String(s).trim()) : [];
    const imageAtts = (hw.attachments || []).filter(a => a.type === 'image' || /\.(png|jpe?g|webp)$/i.test(a.url || '') || String(a.url || '').startsWith('data:image/'));
    const linkAtts = (hw.attachments || []).filter(a => !imageAtts.includes(a));

    return `
      <article class="hw-card ${idx > 0 ? 'page-break-before' : ''}">
        <header class="hw-head">
          <div class="hw-meta">
            <span class="hw-num">واجب رقم ${escapeHtml(hw.number)}</span>
            <span class="mono">MT101 • الرياضيات 1</span>
            <span class="mono">${escapeHtml(hw.date || 'التاريخ غير محدد')}</span>
          </div>
          <h2>${escapeHtml(hw.title)}</h2>
          ${hw.topic ? `<p class="hw-topic">المحاضرة / الموضوع: ${escapeHtml(hw.topic)}</p>` : ''}
        </header>

        <section class="hw-box question-box">
          <h3>نص الأسئلة</h3>
          <div class="math-content">${renderMathSafeHtml(hw.questionsText)}</div>
        </section>

        <section class="hw-box solution-box">
          <div class="sol-head">
            <h3>الحل والخطوات</h3>
            <span class="badge ${hw.solutionStatus === 'complete' ? 'ok' : 'warn'}">
              ${hw.solutionStatus === 'complete' ? 'حل مكتمل' : 'الحل ناقص — قيد التوثيق'}
            </span>
          </div>
          ${steps.length ? `
            <ol class="steps-list">
              ${steps.map(st => `<li class="math-content">${renderMathSafeHtml(st)}</li>`).join('')}
            </ol>
          ` : `
            <p class="incomplete-note">لم تُوثّق خطوات الحل بعد لهذا الواجب. لا يقوم الموقع بتوليد حلول تلقائية بدلاً من حل المدرس.</p>
          `}
          ${hw.solutionSourceNote ? `<p class="source-note">ملاحظة المصدر: ${escapeHtml(hw.solutionSourceNote)}</p>` : ''}
        </section>

        ${imageAtts.length ? `
          <section class="hw-images">
            <h3>صور السبورة والكتابة المرفقة</h3>
            <div class="img-grid">
              ${imageAtts.map(img => `
                <figure>
                  <img src="${escapeHtml(img.url)}" alt="${escapeHtml(img.title || 'مرفق الواجب')}" />
                  <figcaption>${escapeHtml(img.title || 'صورة مرفقة')}</figcaption>
                </figure>
              `).join('')}
            </div>
          </section>
        ` : ''}

        ${linkAtts.length ? `
          <section class="hw-links">
            <h3>روابط ومراجع مرفقة</h3>
            <ul>
              ${linkAtts.map(att => `<li><strong>${escapeHtml(att.title || 'ملف مرفق')}:</strong> <span dir="ltr" class="mono">${escapeHtml(att.url)}</span></li>`).join('')}
            </ul>
          </section>
        ` : ''}
      </article>
    `;
  }).join('');

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(docTitle)}</title>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fira+Code:wght@400;500&family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&display=swap" />
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css" />
  <style>
    @page {
      size: A4 portrait;
      margin: 16mm 14mm 18mm 14mm;
      @bottom-center {
        content: "صفحة " counter(page) " من " counter(pages);
        font-family: 'IBM Plex Sans Arabic', sans-serif;
        font-size: 9pt;
        color: #475569;
      }
      @bottom-left {
        content: "${escapeHtml(portalSettings.footerText || 'بإدارة محسن')} — شعبة B";
        font-family: 'IBM Plex Sans Arabic', sans-serif;
        font-size: 9pt;
        color: #64748B;
      }
    }
    * { box-sizing: border-box; }
    body {
      font-family: 'IBM Plex Sans Arabic', Tahoma, sans-serif;
      color: #0F172A;
      background: #FFFFFF;
      margin: 0;
      padding: 20px;
      line-height: 1.75;
      font-size: 11.5pt;
    }
    .print-toolbar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      padding: 12px 16px;
      margin-bottom: 18px;
      border-radius: 10px;
      background: #F1F5F9;
      border: 1px solid #CBD5E1;
    }
    .print-btn {
      background: #0E7490;
      color: #FFFFFF;
      border: none;
      border-radius: 8px;
      padding: 10px 18px;
      font-family: inherit;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    @media print {
      body { padding: 0; }
      .print-toolbar { display: none !important; }
      .page-break-before { page-break-before: always; break-before: page; }
      .hw-card, .hw-box, figure { break-inside: avoid; }
    }
    .cover {
      border-bottom: 2px solid #0E7490;
      padding-bottom: 14px;
      margin-bottom: 18px;
    }
    .cover h1 { margin: 0 0 6px 0; font-size: 19pt; color: #0F172A; }
    .cover-meta { font-size: 10pt; color: #475569; display: flex; flex-wrap: wrap; gap: 14px; }
    .disclaimer {
      margin-top: 10px;
      font-size: 9.5pt;
      color: #475569;
      background: #F8FAFC;
      border: 1px solid #E2E8F0;
      border-radius: 8px;
      padding: 8px 12px;
    }
    .pdf-toc { margin-bottom: 20px; }
    .pdf-toc h2 { font-size: 13pt; margin-bottom: 8px; }
    table { width: 100%; border-collapse: collapse; font-size: 10pt; }
    th, td { border: 1px solid #CBD5E1; padding: 7px 10px; text-align: right; vertical-align: top; }
    th { background: #F1F5F9; font-weight: 600; }
    .sub { font-size: 9pt; color: #475569; margin-top: 2px; }
    .mono { font-family: 'Fira Code', monospace; font-size: 9.5pt; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 6px; font-size: 8.5pt; font-weight: 600; }
    .badge.ok { background: #DCFCE7; color: #166534; }
    .badge.warn { background: #FEF3C7; color: #92400E; }
    .badge.draft { background: #E2E8F0; color: #334155; margin-right: 4px; }
    .hw-card { border: 1px solid #CBD5E1; border-radius: 10px; padding: 16px; margin-bottom: 18px; }
    .hw-head { border-bottom: 1px solid #E2E8F0; padding-bottom: 10px; margin-bottom: 12px; }
    .hw-meta { display: flex; flex-wrap: wrap; gap: 12px; font-size: 9.5pt; color: #475569; margin-bottom: 4px; }
    .hw-num { font-weight: 700; color: #0E7490; }
    .hw-head h2 { margin: 0; font-size: 14pt; }
    .hw-topic { margin: 4px 0 0; font-size: 10pt; color: #475569; }
    .hw-box { border-radius: 8px; padding: 12px 14px; margin-bottom: 12px; }
    .question-box { background: #F8FAFC; border: 1px solid #CBD5E1; }
    .solution-box { background: #FFFFFF; border: 1px solid #0E7490; }
    .hw-box h3 { margin: 0 0 8px; font-size: 11pt; color: #0F172A; }
    .sol-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 8px; }
    .sol-head h3 { margin: 0; }
    .steps-list { margin: 0; padding-right: 20px; }
    .steps-list li { margin-bottom: 6px; }
    .incomplete-note { color: #92400E; background: #FFFBEB; border: 1px solid #FDE68A; padding: 8px 10px; border-radius: 6px; font-size: 10pt; margin: 0; }
    .source-note { margin: 8px 0 0; font-size: 9pt; color: #64748B; }
    .math-block { margin: 8px 0; text-align: center; overflow-x: auto; }
    .math-inline { display: inline-block; unicode-bidi: isolate; }
    .hw-images figure { margin: 10px 0; text-align: center; }
    .hw-images img { max-width: 100%; max-height: 360px; border: 1px solid #CBD5E1; border-radius: 8px; object-fit: contain; }
    .hw-images figcaption { font-size: 9pt; color: #475569; margin-top: 4px; }
    .hw-links ul { margin: 4px 0 0; padding-right: 18px; font-size: 9.5pt; word-break: break-all; }
    .pdf-footer { margin-top: 24px; padding-top: 10px; border-top: 1px solid #CBD5E1; display: flex; justify-content: space-between; font-size: 10pt; color: #475569; }
  </style>
</head>
<body>
  <div class="print-toolbar">
    <span>معاينة للطباعة — لحفظ الملف كـ PDF استخدم نافذة طباعة المتصفح (اختر «حفظ بتنسيق PDF» وفعّل «رسومات الخلفية»).</span>
    <button type="button" class="print-btn" onclick="window.print()">طباعة / حفظ كـ PDF عبر المتصفح</button>
  </div>

  <header class="cover">
    <h1>${escapeHtml(docTitle)}</h1>
    <div class="cover-meta">
      <span>المادة: الرياضيات 1 (MT101) — د. إبراهيم</span>
      <span>المرحلة الأولى — شعبة B (${escapeHtml(portalSettings.academicYear || '2026 / 2027')} / ${escapeHtml(portalSettings.semesterName || 'الفصل الأول')})</span>
      <span>تاريخ التحديث (بغداد): ${escapeHtml(updatedLabel)}</span>
      <span>عدد الواجبات: ${selected.length}</span>
    </div>
    <div class="disclaimer">
      ملف مرجعي منظم قابل للطباعة لجمع واجبات الرياضيات وحلولها. لا يُعد هذا الملف وعداً بدرجة رسمية أو وثيقة تقييم صادرة عن الكلية.
    </div>
  </header>

  ${tocHtml}
  ${selected.length ? itemsHtml : '<p>لا توجد واجبات منشورة للتصدير حالياً.</p>'}

  <footer class="pdf-footer">
    <strong>${escapeHtml(portalSettings.footerText || 'بإدارة محسن')}</strong>
    <span>بوابة شعبة B — قسم تقنيات المعلومات</span>
  </footer>
</body>
</html>`;
}

/**
 * Open the compiled booklet in a print-ready window (or trigger HTML download fallback if popup blocked).
 */
export function openMathBookletPrintWindow(htmlContent, filename = 'MT101_SectionB_Homework_Booklet.html') {
  if (typeof window === 'undefined') return { ok: false, mode: 'ssr' };
  const win = window.open('', '_blank', 'noopener,noreferrer');
  if (win && win.document) {
    win.document.open();
    win.document.write(htmlContent);
    win.document.close();
    return { ok: true, mode: 'print_window' };
  }
  // Popup blocked fallback: download standalone print-ready HTML
  const blob = new Blob([htmlContent], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { ok: true, mode: 'download_fallback' };
}
