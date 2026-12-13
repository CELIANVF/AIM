/**
 * AIM — shared UX behaviors.
 *
 * Provides:
 *   - Theme management (light / dark / auto) persisted in localStorage.
 *   - Sidebar collapse persistence on desktop.
 *   - Dismissible flash messages with auto-dismiss for success.
 *   - "/" keyboard shortcut to focus the global search.
 *   - Loading state on form submission (disables button + shows spinner).
 *
 * Designed to be safe to load on every page (no-ops if elements are missing).
 */
(function () {
  'use strict';

  /* ---------- Theme ---------- */
  var THEME_KEY = 'aim:theme';
  function resolveTheme(pref) {
    if (pref === 'dark') return 'dark';
    if (pref === 'light') return 'light';
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  function applyTheme(pref) {
    var root = document.documentElement;
    root.setAttribute('data-theme-pref', pref);
    root.setAttribute('data-theme', resolveTheme(pref));
  }
  function nextTheme(current) {
    if (current === 'light') return 'dark';
    if (current === 'dark') return 'auto';
    return 'light';
  }
  function initTheme() {
    var saved = null;
    try { saved = localStorage.getItem(THEME_KEY); } catch (e) {}
    var pref = saved || 'auto';
    applyTheme(pref);

    try {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () {
        var p = document.documentElement.getAttribute('data-theme-pref') || 'auto';
        if (p === 'auto') applyTheme('auto');
      });
    } catch (e) {}

    document.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-theme-toggle]');
      if (!btn) return;
      var current = document.documentElement.getAttribute('data-theme-pref') || 'auto';
      var next = nextTheme(current);
      applyTheme(next);
      try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
      btn.setAttribute('title', themeLabel(next));
      btn.setAttribute('aria-label', themeLabel(next));
    });

    var btn = document.querySelector('[data-theme-toggle]');
    if (btn) {
      var current = document.documentElement.getAttribute('data-theme-pref') || 'auto';
      btn.setAttribute('title', themeLabel(current));
      btn.setAttribute('aria-label', themeLabel(current));
    }
  }
  function themeLabel(theme) {
    if (theme === 'light') return 'Thème clair (clic pour passer au sombre)';
    if (theme === 'dark') return 'Thème sombre (clic pour passer à automatique)';
    return 'Thème automatique (clic pour passer au clair)';
  }

  /* ---------- Sidebar collapse (desktop) ---------- */
  var SIDEBAR_KEY = 'aim:sidebar-collapsed';
  function initSidebarCollapse() {
    var btn = document.querySelector('[data-sidebar-collapse]');
    if (!btn) return;
    var saved = null;
    try { saved = localStorage.getItem(SIDEBAR_KEY); } catch (e) {}
    function syncSidebarButton(isOn) {
      btn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
      btn.setAttribute('aria-label', isOn ? 'Agrandir le menu latéral' : 'Réduire le menu latéral');
      var label = btn.querySelector('.sidebar-collapse-label');
      if (label) label.textContent = isOn ? 'Agrandir' : 'Réduire';
    }
    if (saved === '1' && window.innerWidth > 1024) {
      document.body.classList.add('sidebar-collapsed');
    }
    syncSidebarButton(document.body.classList.contains('sidebar-collapsed'));
    btn.addEventListener('click', function () {
      var isOn = document.body.classList.toggle('sidebar-collapsed');
      syncSidebarButton(isOn);
      try { localStorage.setItem(SIDEBAR_KEY, isOn ? '1' : '0'); } catch (e) {}
    });
  }

  /* ---------- Dismissible flashes ---------- */
  function dismissFlash(el) {
    if (!el || el.classList.contains('is-dismissing')) return;
    el.classList.add('is-dismissing');
    setTimeout(function () {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 260);
  }
  function initFlashes() {
    var flashes = document.querySelectorAll('.flash');
    for (var i = 0; i < flashes.length; i++) {
      var el = flashes[i];
      if (!el.querySelector('.flash-icon')) {
        var iconName = 'info';
        if (el.classList.contains('success')) iconName = 'check';
        else if (el.classList.contains('danger') || el.classList.contains('error')) iconName = 'triangle-alert';
        else if (el.classList.contains('warning')) iconName = 'circle-alert';
        var iconWrap = document.createElement('span');
        iconWrap.className = 'flash-icon';
        iconWrap.setAttribute('aria-hidden', 'true');
        iconWrap.innerHTML = '<i data-lucide="' + iconName + '" class="icon" style="width:18px;height:18px"></i>';
        el.insertBefore(iconWrap, el.firstChild);
      }
      if (el.querySelector('.flash-close')) continue;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'flash-close';
      btn.setAttribute('aria-label', 'Fermer ce message');
      btn.textContent = '×';
      el.appendChild(btn);

      (function (flashEl) {
        btn.addEventListener('click', function () { dismissFlash(flashEl); });
        if (flashEl.classList.contains('success') || flashEl.classList.contains('info')) {
          setTimeout(function () { dismissFlash(flashEl); }, 6000);
        }
      })(el);
    }
    initIcons();
  }

  /* ---------- "/" focuses global search ---------- */
  function initSearchShortcut() {
    var input = document.querySelector('.search input[type="text"], .search input[name="q"]');
    if (!input) return;
    document.addEventListener('keydown', function (e) {
      if (e.key !== '/') return;
      var t = e.target;
      var tag = (t && t.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || (t && t.isContentEditable)) return;
      e.preventDefault();
      input.focus();
      try { input.select(); } catch (err) {}
    });
  }

  /* ---------- Form submit loading state ---------- */
  function initFormSubmit() {
    document.addEventListener('submit', function (e) {
      var form = e.target;
      if (!form || form.tagName !== 'FORM') return;
      if (form.hasAttribute('data-no-loading')) return;
      var btns = form.querySelectorAll('button[type="submit"], input[type="submit"], button:not([type])');
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        if (b.disabled) continue;
        b.classList.add('is-loading');
        // Re-enable after timeout safety net to avoid stuck UI on validation errors that prevent submit
        setTimeout((function (bb) {
          return function () { bb.classList.remove('is-loading'); };
        })(b), 15000);
      }
    }, true);
  }

  /* ---------- Lucide icons ---------- */
  function initIcons(root) {
    if (typeof lucide === 'undefined') return;
    if (root) {
      lucide.createIcons({ root: root });
    } else {
      lucide.createIcons();
    }
  }
  window.aimRefreshIcons = initIcons;
  window.aimIcon = function (name, size) {
    size = size || 16;
    return '<i data-lucide="' + name + '" class="icon" style="width:' + size + 'px;height:' + size + 'px" aria-hidden="true"></i>';
  };

  /* ---------- Init on DOM ready ---------- */
  function run() {
    initTheme();
    initSidebarCollapse();
    initFlashes();
    initSearchShortcut();
    initFormSubmit();
    initIcons();
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', run);
  } else {
    run();
  }
})();

/**
 * AIM — menus déroulants, confirmation modale et recherche mobile.
 * (Ajouts suite à la revue UI/UX de déc. 2026.)
 */
(function () {
  'use strict';

  /* ---------- Menus déroulants ([data-menu]) ---------- */
  function initMenus() {
    document.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-menu] .menu__btn, [data-menu].menu__btn');
      var openMenus = Array.prototype.slice.call(document.querySelectorAll('.menu.is-open'));
      if (btn) {
        var menu = btn.closest('.menu');
        var willOpen = !menu.classList.contains('is-open');
        openMenus.forEach(function (m) { m.classList.remove('is-open'); var b = m.querySelector('.menu__btn'); if (b) b.setAttribute('aria-expanded', 'false'); });
        if (willOpen) {
          menu.classList.add('is-open');
          btn.setAttribute('aria-expanded', 'true');
        }
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      openMenus.forEach(function (m) {
        if (!m.contains(e.target)) {
          m.classList.remove('is-open');
          var b = m.querySelector('.menu__btn');
          if (b) b.setAttribute('aria-expanded', 'false');
        }
      });
    });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      var open = document.querySelector('.menu.is-open');
      if (!open) return;
      open.classList.remove('is-open');
      var b = open.querySelector('.menu__btn');
      if (b) { b.setAttribute('aria-expanded', 'false'); b.focus(); }
    });
  }

  /* ---------- Recherche mobile (icône qui déplie) ---------- */
  function initMobileSearch() {
    var toggle = document.querySelector('[data-search-toggle]');
    var search = document.querySelector('.top-bar .search');
    if (!toggle || !search) return;
    toggle.addEventListener('click', function (e) {
      e.stopPropagation();
      var open = search.classList.toggle('search--open');
      toggle.setAttribute('aria-expanded', String(open));
      if (open) {
        var input = search.querySelector('input');
        if (input) input.focus();
      }
    });
    document.addEventListener('click', function (e) {
      if (!search.classList.contains('search--open')) return;
      if (search.contains(e.target) || toggle.contains(e.target)) return;
      search.classList.remove('search--open');
      toggle.setAttribute('aria-expanded', 'false');
    });
  }

  /* ---------- Confirmation modale (forms avec data-confirm) ---------- */
  var modalRoot = null;
  function ensureModal() {
    if (modalRoot) return modalRoot;
    modalRoot = document.createElement('div');
    modalRoot.className = 'aim-modal-root';
    modalRoot.innerHTML =
      '<div class="aim-modal-backdrop" data-modal-close></div>' +
      '<div class="aim-modal" role="alertdialog" aria-modal="true" aria-labelledby="aim-modal-title" aria-describedby="aim-modal-text">' +
      '  <div class="aim-modal__icon" aria-hidden="true"><i data-lucide="triangle-alert" style="width:20px;height:20px"></i></div>' +
      '  <h2 id="aim-modal-title">Confirmation</h2>' +
      '  <p id="aim-modal-text"></p>' +
      '  <div class="aim-modal__actions">' +
      '    <button type="button" class="btn btn-outline" data-modal-cancel>Annuler</button>' +
      '    <button type="button" class="btn btn-danger" data-modal-ok>Confirmer</button>' +
      '  </div>' +
      '</div>';
    document.body.appendChild(modalRoot);
    if (window.aimRefreshIcons) window.aimRefreshIcons(modalRoot);
    return modalRoot;
  }

  function initConfirm() {
    var pendingForm = null;
    var lastFocus = null;

    function close() {
      if (!modalRoot) return;
      modalRoot.classList.remove('is-open');
      if (pendingForm) {
        var bs = pendingForm.querySelectorAll('.is-loading');
        for (var i = 0; i < bs.length; i++) bs[i].classList.remove('is-loading');
      }
      pendingForm = null;
      document.removeEventListener('keydown', onKey, true);
      if (lastFocus && lastFocus.focus) lastFocus.focus();
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
    }
    function open(form, message) {
      var root = ensureModal();
      pendingForm = form;
      lastFocus = document.activeElement;
      root.querySelector('#aim-modal-text').textContent = message;
      root.querySelector('#aim-modal-title').textContent =
        form.getAttribute('data-confirm-title') || 'Confirmation';
      root.classList.add('is-open');
      document.addEventListener('keydown', onKey, true);
      root.querySelector('[data-modal-cancel]').focus();
    }

    // Intercepte les soumissions des formulaires porteurs de data-confirm.
    document.addEventListener('submit', function (e) {
      var form = e.target;
      if (!form || form.tagName !== 'FORM') return;
      var msg = form.getAttribute('data-confirm');
      if (!msg || form.hasAttribute('data-confirmed')) return;
      e.preventDefault();
      e.stopPropagation();
      open(form, msg);
    }, true);

    document.addEventListener('click', function (e) {
      if (e.target.closest('[data-modal-close]') || e.target.closest('[data-modal-cancel]')) {
        close();
        return;
      }
      var ok = e.target.closest('[data-modal-ok]');
      if (ok && pendingForm) {
        var form = pendingForm;
        form.setAttribute('data-confirmed', '1');
        close();
        if (form.requestSubmit) form.requestSubmit();
        else form.submit();
      }
    });
  }

  function run() {
    initMenus();
    initMobileSearch();
    initConfirm();
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', run);
  } else {
    run();
  }
})();
