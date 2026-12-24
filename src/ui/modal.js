import { escapeHtml } from '../core/sanitize.js';
import { icon } from './icons.js';

let previouslyFocused = null;
let onCloseCallback = null;

function getFocusableElements(container) {
  return [...container.querySelectorAll(
    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  )].filter(el => el.offsetParent !== null);
}

export function openModal({ title, bodyHtml, onClose = null, wide = false }) {
  const backdrop = document.getElementById('modalBackdrop');
  const dialog = document.getElementById('modalDialog');
  if (!backdrop || !dialog) return;

  previouslyFocused = document.activeElement;
  onCloseCallback = onClose;
  dialog.style.maxWidth = wide ? '820px' : '680px';
  dialog.setAttribute('aria-labelledby', 'modalTitleHeading');
  dialog.innerHTML = `
    <div class="row-between" style="margin-bottom:16px; padding-bottom:12px; border-bottom:1px solid var(--border);">
      <h2 id="modalTitleHeading" style="margin:0; font-size:1.05rem; font-weight:600;">${escapeHtml(title)}</h2>
      <button type="button" class="btn btn-icon btn-sm" data-modal-close aria-label="إغلاق النافذة">
        ${icon('x', 18)}
      </button>
    </div>
    <div id="modalBody">${bodyHtml}</div>
  `;

  backdrop.hidden = false;
  const focusables = getFocusableElements(dialog);
  if (focusables[0]) focusables[0].focus();
}

export function closeModal() {
  const backdrop = document.getElementById('modalBackdrop');
  const dialog = document.getElementById('modalDialog');
  if (!backdrop || backdrop.hidden) return;
  backdrop.hidden = true;
  if (dialog) dialog.innerHTML = '';
  if (typeof onCloseCallback === 'function') {
    try { onCloseCallback(); } catch { /* ignore */ }
  }
  onCloseCallback = null;
  if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
    previouslyFocused.focus();
  }
  previouslyFocused = null;
}

export function bindModalAccessibility() {
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-modal-close]') || e.target.id === 'modalBackdrop') {
      closeModal();
    }
  });

  document.addEventListener('keydown', (e) => {
    const backdrop = document.getElementById('modalBackdrop');
    const dialog = document.getElementById('modalDialog');
    if (!backdrop || backdrop.hidden || !dialog) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      closeModal();
      return;
    }

    if (e.key === 'Tab') {
      const focusables = getFocusableElements(dialog);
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
}

export function showToast(message, tone = 'ok') {
  const region = document.getElementById('toastRegion');
  if (!region) return;
  const el = document.createElement('div');
  const iconName = tone === 'error' ? 'alert' : (tone === 'warn' ? 'alert' : 'check');
  el.className = `toast toast-${tone}`;
  el.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  el.innerHTML = `${icon(iconName, 17)}<span class="wrap-anywhere">${escapeHtml(message)}</span>`;
  region.appendChild(el);
  setTimeout(() => { el.remove(); }, 3800);
}
