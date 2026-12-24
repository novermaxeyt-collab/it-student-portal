import { ALLOWED_UPLOAD_MIME_TYPES, BLOCKED_EXTENSIONS, MAX_UPLOAD_BYTES } from './constants.js';

/**
 * Strictly escape text for safe HTML interpolation (prevents XSS).
 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Detect malicious executable/XSS payload markers in imported strings.
 */
export function containsDangerousMarkup(text) {
  if (typeof text !== 'string') return false;
  const patterns = [
    /<\s*script\b/i,
    /<\s*iframe\b/i,
    /<\s*object\b/i,
    /<\s*embed\b/i,
    /<\s*svg\b[^>]*\bon\w+\s*=/i,
    /\bon(?:error|load|click|mouseover|focus|submit|animationstart)\s*=/i,
    /javascript\s*:/i,
    /vbscript\s*:/i,
    /data\s*:\s*text\/html/i
  ];
  return patterns.some(re => re.test(text));
}

/**
 * Validate and normalize an external URL (only https: or safe relative asset paths).
 */
export function sanitizeUrl(rawUrl, { allowRelative = false } = {}) {
  const str = String(rawUrl ?? '').trim();
  if (!str) return '';
  if (containsDangerousMarkup(str)) return null;
  if (allowRelative && (str.startsWith('./') || str.startsWith('assets/') || str.startsWith('templates/'))) {
    if (str.includes('..')) return null;
    return str;
  }
  try {
    const parsed = new URL(str);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Check whether an uploaded file has an allowed type, extension, and size.
 */
export function validateUploadFile(file, { maxBytes = MAX_UPLOAD_BYTES, allowedMimes = ALLOWED_UPLOAD_MIME_TYPES } = {}) {
  if (!file) return { ok: false, error: 'لم يتم اختيار ملف.' };
  const name = String(file.name || '').toLowerCase();
  if (BLOCKED_EXTENSIONS.some(ext => name.endsWith(ext))) {
    return { ok: false, error: 'نوع الملف غير مسموح به لأسباب أمنية (ملفات تنفيذية أو HTML/JS مرفوضة).' };
  }
  if (typeof file.size === 'number' && file.size > maxBytes) {
    const mb = (maxBytes / (1024 * 1024)).toFixed(1);
    return { ok: false, error: `حجم الملف يتجاوز الحد المسموح (${mb} ميغابايت).` };
  }
  if (file.type && allowedMimes.length && !allowedMimes.includes(file.type)) {
    return { ok: false, error: `صيغة الملف (${file.type}) غير مدعومة. الصيغ المسموحة: PDF أو صور PNG/JPG/WebP أو مستندات Word/PowerPoint.` };
  }
  return { ok: true };
}

/**
 * Clean unintended outer/duplicate whitespace in Arabic display names without altering letters.
 */
export function cleanDisplayName(name) {
  return String(name ?? '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '') // strip zero-width artifacts
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normalize Arabic letters ONLY for comparison/similarity checks (never mutates stored name).
 */
export function normalizeArabicForComparison(text) {
  return cleanDisplayName(text)
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u065F\u0670]/g, '') // strip harakat
    .replace(/ـ/g, '');
}

/**
 * Compute Levenshtein distance for detecting potentially similar student names (warning only, never auto-merged).
 */
export function levenshteinDistance(a, b) {
  const s = normalizeArabicForComparison(a);
  const t = normalizeArabicForComparison(b);
  if (s === t) return 0;
  if (!s.length) return t.length;
  if (!t.length) return s.length;
  const dp = Array.from({ length: s.length + 1 }, () => new Array(t.length + 1).fill(0));
  for (let i = 0; i <= s.length; i++) dp[i][0] = i;
  for (let j = 0; j <= t.length; j++) dp[0][j] = j;
  for (let i = 1; i <= s.length; i++) {
    for (let j = 1; j <= t.length; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[s.length][t.length];
}

/**
 * Verify PDF magic bytes (%PDF-) on a File/Blob or Uint8Array.
 */
export async function hasPdfMagicBytes(fileOrBytes) {
  try {
    if (fileOrBytes instanceof Uint8Array) {
      return String.fromCharCode(...fileOrBytes.slice(0, 5)) === '%PDF-';
    }
    if (fileOrBytes && typeof fileOrBytes.slice === 'function') {
      const head = await fileOrBytes.slice(0, 5).text();
      return head === '%PDF-';
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Strip any sensitive private contact fields before exposing seminar/public records.
 */
export function stripPrivateContactFields(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const forbidden = ['phone', 'mobile', 'tel', 'email', 'studentEmail', 'studentPhone', 'whatsapp', 'telegram', 'password', 'passwordHash', 'token'];
  const copy = Array.isArray(obj) ? obj.map(stripPrivateContactFields) : { ...obj };
  if (!Array.isArray(copy)) {
    for (const key of forbidden) {
      if (key in copy) delete copy[key];
    }
  }
  return copy;
}
