/**
 * OPTICA predictive search enhancements
 * -------------------------------------
 * Layered on top of Horizon's predictive search. Adds:
 *   1. Ctrl+K shortcut on Windows / Linux (Horizon already handles Cmd+K on Mac).
 *   2. Recent searches sidebar (localStorage-backed, capped at 6, deduped).
 *   3. Pane-aware keyboard navigation (Left/Right when input is empty).
 *
 * Does not modify Horizon's predictive search engine.
 */

const STORAGE_KEY = 'optica:recent_searches';
const MAX_RECENT = 6;
const SELECTORS = {
  modal: '#search-modal',
  input: '#cmdk-input',
  recentGroup: '[data-optica-recent-group]',
  recentList: '[data-optica-recent-list]',
  sidebar: '[data-optica-search-sidebar]',
  mainPane: '.optica-search-panes__main',
  form: '.predictive-search-form',
};

/* ---------- storage ---------- */

function readRecent() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, MAX_RECENT) : [];
  } catch (_) {
    return [];
  }
}

function writeRecent(list) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, MAX_RECENT)));
  } catch (_) {
    /* quota or privacy mode — silently ignore */
  }
}

function pushRecent(query) {
  const q = (query || '').trim();
  if (q.length < 2) return;
  const existing = readRecent().filter((item) => item.toLowerCase() !== q.toLowerCase());
  existing.unshift(q);
  writeRecent(existing);
}

function searchUrlFor(query) {
  const root = (window.Shopify && window.Shopify.routes && window.Shopify.routes.root) || '/';
  return `${root.replace(/\/$/, '')}/search?q=${encodeURIComponent(query)}`;
}

/* ---------- render ---------- */

function renderRecent(modal) {
  const group = modal.querySelector(SELECTORS.recentGroup);
  const list = modal.querySelector(SELECTORS.recentList);
  if (!group || !list) return;

  const items = readRecent();
  if (items.length === 0) {
    group.hidden = true;
    list.innerHTML = '';
    return;
  }

  group.hidden = false;
  list.innerHTML = items
    .map(
      (q) =>
        `<li><a href="${searchUrlFor(q)}" data-optica-recent-item>${escapeHtml(q)}</a></li>`
    )
    .join('');
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (ch) => {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
  });
}

/* ---------- modal control ---------- */

function getModal() {
  return document.querySelector(SELECTORS.modal);
}

/* ---------- cmdK shortcut ---------- */

function isEditableTarget(el) {
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

// Horizon's predictive-search.js already toggles the modal on Cmd+K (metaKey).
// We only add Ctrl+K for Windows / Linux, so the two handlers never both fire
// (which used to open the dialog twice on a Mac).
document.addEventListener('keydown', (event) => {
  const isCtrlK =
    event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    !event.altKey &&
    event.key.toLowerCase() === 'k';
  if (!isCtrlK) return;

  const modal = getModal();
  if (!modal) return;

  // Leave other text fields (newsletter, Rx notes...) alone.
  const active = document.activeElement;
  if (isEditableTarget(active) && !modal.contains(active)) return;

  event.preventDefault();
  if (typeof modal.toggleDialog === 'function') {
    modal.toggleDialog();
  } else if (typeof modal.showDialog === 'function') {
    modal.showDialog();
  }
});

/* ---------- recent-searches lifecycle ---------- */

document.addEventListener('submit', (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  if (!form.matches(SELECTORS.form)) return;
  const input = form.querySelector('input[name="q"]');
  if (input) pushRecent(input.value);
});

// Horizon handles Enter itself (it navigates without a form submit), so record
// the query on Enter too. Capture phase runs before Horizon's handler.
document.addEventListener(
  'keydown',
  (event) => {
    if (event.key !== 'Enter') return;
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || !target.matches(SELECTORS.input)) return;
    pushRecent(target.value);
  },
  true
);

// Clicks on search links and on product cards inside the results are
// navigations without a form submit.
document.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;

  const link = target.closest(`${SELECTORS.modal} a[href*="/search?"]`);
  if (link instanceof HTMLAnchorElement) {
    try {
      const url = new URL(link.href, window.location.origin);
      const q = url.searchParams.get('q');
      if (q) pushRecent(q);
    } catch (_) {
      /* ignore malformed urls */
    }
    return;
  }

  const productLink = target.closest(`${SELECTORS.modal} .predictive-search-results__card a`);
  if (productLink) {
    const input = document.querySelector(SELECTORS.input);
    if (input instanceof HTMLInputElement && input.value) pushRecent(input.value);
  }
});

/* ---------- open: render recents + focus ---------- */

// Every way of opening (header button, Cmd+K, Ctrl+K) fires Horizon's
// `dialog:open` event on the dialog-component, so hook that once.
function onDialogOpen() {
  const modal = getModal();
  if (!modal) return;
  renderRecent(modal);
  const input = modal.querySelector(SELECTORS.input);
  if (input instanceof HTMLInputElement && document.activeElement !== input) input.focus();
}

/* ---------- shortcut hint ---------- */

function setShortcutHint(modal) {
  const key = modal.querySelector('[data-optica-shortcut-key]');
  if (!key) return;
  const platform =
    (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
  const isMac = /mac|iphone|ipad|ipod/i.test(platform);
  key.textContent = isMac ? '\u2318' : 'Ctrl';
}

/* ---------- pane-aware arrow navigation ---------- */

document.addEventListener('keydown', (event) => {
  const modal = getModal();
  if (!modal || !(event.target instanceof Node) || !modal.contains(event.target)) return;
  const key = event.key;
  if (key !== 'ArrowRight' && key !== 'ArrowLeft') return;

  // Only intervene when the input is empty/unfocused (otherwise let the user
  // move the caret inside the search field normally).
  const input = modal.querySelector(SELECTORS.input);
  if (input && document.activeElement === input && input.value.length > 0) return;

  const sidebar = modal.querySelector(SELECTORS.sidebar);
  const main = modal.querySelector(SELECTORS.mainPane);
  if (!sidebar || !main) return;

  const goingRight = key === 'ArrowRight';
  const target = goingRight ? sidebar : main;
  const firstFocusable = target.querySelector('a, button, [tabindex]:not([tabindex="-1"])');
  if (firstFocusable) {
    event.preventDefault();
    firstFocusable.focus();
  }
});

const initialModal = getModal();
if (initialModal) {
  initialModal.addEventListener('dialog:open', onDialogOpen);
  setShortcutHint(initialModal);
  // In case the modal is already open (rare, but harmless).
  renderRecent(initialModal);
}
