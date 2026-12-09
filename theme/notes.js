// Stacked-note navigation.
//  - Clicking a note link opens the note as a new column to the right of the
//    note that contains the link; columns after it are closed.
//  - Columns that scroll out of view collapse to a vertical title (spine).
//  - The whole stack lives in the URL: /notes/<first>?stackedNotes=<a>&stackedNotes=<b>
//  - Hovering a link shows a preview of the note (or highlights it if it is
//    already open). The graph follows the most recently opened note.
(() => {
  const site = document.querySelector('.site');
  const stack = document.querySelector('.stack');
  const inner = document.querySelector('.stack-inner');
  if (!site || !stack || !inner) return;

  const BASE = site.dataset.base || '/notes';
  const SITE_NAME = site.dataset.siteName || '';
  const PANE_W = 625;
  const SPINE_W = 40;
  const PARAM = 'stackedNotes';
  const mobile = window.matchMedia('(max-width: 800px)');

  const cache = new Map(); // slug -> Promise<template .pane element>
  const panes = () => [...inner.querySelectorAll('.pane')];
  let focus = 0; // the column the graph follows
  let graph = null;

  // ---------- URL <-> stack ----------

  function slugFromUrl(href) {
    let url;
    try {
      url = new URL(href, location.href);
    } catch {
      return null;
    }
    if (url.origin !== location.origin) return null;
    const m = url.pathname.match(new RegExp(`^${BASE}/([^/]+?)(?:\\.html)?/?$`));
    return m ? m[1] : null;
  }

  // Slugs contain "+", which URLSearchParams would turn into spaces, so the
  // query string is split by hand.
  function stackFromLocation() {
    const first = slugFromUrl(location.href);
    const rest = location.search
      .slice(1)
      .split('&')
      .map((part) => part.split('='))
      .filter(([k, v]) => k === PARAM && v)
      .map(([, v]) => decodeURIComponent(v.replace(/%2B/gi, '+')));
    return first ? [first, ...rest] : rest;
  }

  function urlForStack(slugs) {
    const [first, ...rest] = slugs;
    const query = rest.map((s) => `${PARAM}=${s}`).join('&');
    return `${BASE}/${first}${query ? `?${query}` : ''}`;
  }

  function updateTitle() {
    const titles = panes().map((p) => p.dataset.title);
    if (!titles.length) return;
    document.title = mobile.matches ? `${titles[titles.length - 1]} - ${SITE_NAME}` : titles.join(' | ');
  }

  function syncUrl(how) {
    const list = panes();
    const slugs = list.map((p) => p.dataset.slug);
    const url = mobile.matches ? `${BASE}/${slugs[slugs.length - 1]}` : urlForStack(slugs);
    updateTitle();
    if (how === 'push') {
      history.pushState({ stack: slugs }, '', url);
      if (window.dataLayer) {
        window.dataLayer.push({ event: 'virtual_page_view', page_path: `${BASE}/${slugs[slugs.length - 1]}`, page_title: document.title });
      }
    } else {
      history.replaceState({ stack: slugs }, '', url + location.hash);
    }
  }

  // ---------- loading ----------

  function fetchPane(slug) {
    if (!cache.has(slug)) {
      const request = fetch(`${BASE}/${slug}.html`)
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.text();
        })
        .then((html) => {
          const pane = new DOMParser().parseFromString(html, 'text/html').querySelector('.pane');
          if (!pane) throw new Error('no pane');
          return pane;
        });
      request.catch(() => cache.delete(slug));
      cache.set(slug, request);
    }
    return cache.get(slug);
  }

  const loadPane = async (slug) => document.importNode(await fetchPane(slug), true);

  // ---------- layout ----------

  function layout() {
    const list = panes();
    const n = list.length;
    list.forEach((p, i) => {
      p.style.left = `${i * SPINE_W}px`;
      p.style.right = `${-(PANE_W - SPINE_W * (n - i))}px`;
    });
    markActiveLinks();
    updateObscured();
  }

  function updateObscured() {
    if (mobile.matches) return;
    const list = panes();
    const box = stack.getBoundingClientRect();
    const rects = list.map((p) => p.getBoundingClientRect());
    list.forEach((p, i) => {
      const r = rects[i];
      const next = rects[i + 1];
      const prev = rects[i - 1];
      const visibleRight = Math.min(next ? next.left : Infinity, box.right);
      p.classList.toggle('is-squished', visibleRight - r.left < SPINE_W + 20);
      p.classList.toggle('is-overlay', !!prev && r.left < prev.right - 1);
    });
  }

  // A link whose note is open in the next column is highlighted.
  function markActiveLinks() {
    const list = panes();
    list.forEach((p, i) => {
      const nextSlug = list[i + 1]?.dataset.slug;
      p.querySelectorAll('.note a.internal-link').forEach((a) => {
        a.classList.toggle('is-active-link', !!nextSlug && a.dataset.slug === nextSlug);
      });
    });
  }

  function scrollToPane(i, smooth = true) {
    const max = stack.scrollWidth - stack.clientWidth;
    const left = Math.max(0, Math.min(i * (PANE_W - SPINE_W), max));
    stack.scrollTo({ left, behavior: smooth ? 'smooth' : 'auto' });
  }

  function scrollToEnd(smooth = true) {
    const list = panes();
    const last = list.length - 1;
    // Show the newest column fully, keeping as much of the previous ones as fits.
    const max = stack.scrollWidth - stack.clientWidth;
    stack.scrollTo({ left: Math.max(0, Math.min(last * (PANE_W - SPINE_W), max)), behavior: smooth ? 'smooth' : 'auto' });
  }

  function setFocus(i) {
    const list = panes();
    focus = Math.max(0, Math.min(i, list.length - 1));
    if (graph && list[focus]) graph.setFocus(list[focus].dataset.slug);
  }

  // ---------- opening ----------

  function findAnchor(pane, hash) {
    if (!hash || hash.length < 2) return null;
    return pane.querySelector(`[id="${CSS.escape(decodeURIComponent(hash.slice(1)))}"]`);
  }

  let toastTimer;
  function toast(message) {
    let el = document.querySelector('.toast');
    if (!el) {
      el = document.createElement('div');
      el.className = 'toast';
      el.setAttribute('role', 'status');
      document.body.appendChild(el);
    }
    el.textContent = message;
    requestAnimationFrame(() => el.classList.add('is-visible'));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('is-visible'), 2400);
  }

  const missingToast = (title) => toast(`“${title}” hasn't been written yet.`);

  async function openNote(slug, fromIndex, hash) {
    hidePopover();
    const list = panes();
    const existing = list.findIndex((p) => p.dataset.slug === slug);

    if (existing >= 0 && !mobile.matches) {
      scrollToPane(existing);
      setFocus(existing);
      const target = findAnchor(list[existing], hash);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }

    let pane;
    try {
      pane = await loadPane(slug);
    } catch {
      toast('This note could not be loaded.');
      return;
    }

    (mobile.matches ? list : list.slice(fromIndex + 1)).forEach((p) => p.remove());
    inner.appendChild(pane);
    layout();
    syncUrl('push');
    setFocus(panes().length - 1);
    scrollToEnd();
    const target = findAnchor(pane, hash);
    if (target) target.scrollIntoView({ block: 'start' });
  }

  async function restore() {
    const slugs = stackFromLocation();
    const current = panes().map((p) => p.dataset.slug);
    const wanted = mobile.matches ? slugs.slice(-1) : slugs;
    if (wanted.join('\n') !== current.join('\n')) {
      // Keep the columns that are already right, load the rest.
      let keep = 0;
      while (keep < current.length && current[keep] === wanted[keep]) keep++;
      let fresh;
      try {
        fresh = await Promise.all(wanted.slice(keep).map(loadPane));
      } catch {
        if (!current.length) location.reload();
        fresh = [];
      }
      panes().slice(keep).forEach((p) => p.remove());
      fresh.forEach((p) => inner.appendChild(p));
      layout();
    }
    updateTitle();
    setFocus(panes().length - 1);
    scrollToEnd(false);
  }

  // ---------- hover preview ----------

  let popover = null;
  let hoverTimer = null;
  let hoverLink = null;

  function hidePopover() {
    clearTimeout(hoverTimer);
    hoverLink = null;
    if (popover) {
      const el = popover;
      popover = null;
      el.classList.remove('is-visible');
      setTimeout(() => el.remove(), 150);
    }
    document.querySelectorAll('.pane.is-hover-destination').forEach((p) => p.classList.remove('is-hover-destination'));
  }

  function placePopover(el, link) {
    const r = link.getBoundingClientRect();
    const w = 500;
    const h = 400;
    const margin = 12;
    let left = r.left + r.width / 2 - w / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - w - margin));
    let top = r.top - h - 8;
    if (top < margin) top = r.bottom + 8;
    top = Math.max(margin, Math.min(top, window.innerHeight - h - margin));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }

  async function showPopover(link, slug) {
    let template;
    try {
      template = await fetchPane(slug);
    } catch {
      return;
    }
    if (hoverLink !== link) return;
    const el = document.createElement('div');
    el.className = 'popover';
    el.setAttribute('aria-hidden', 'true');
    const innerEl = document.createElement('div');
    innerEl.className = 'popover-inner';
    const note = template.querySelector('.note');
    if (note) innerEl.appendChild(document.importNode(note, true));
    el.appendChild(innerEl);
    document.body.appendChild(el);
    placePopover(el, link);
    popover = el;
    requestAnimationFrame(() => el.classList.add('is-visible'));
  }

  inner.addEventListener('pointerover', (e) => {
    if (mobile.matches || e.pointerType === 'touch') return;
    const link = e.target.closest('.note a.internal-link[data-slug]');
    if (!link || link === hoverLink) return;
    hidePopover();
    hoverLink = link;
    const slug = link.dataset.slug;
    const open = panes().find((p) => p.dataset.slug === slug);
    if (open) {
      open.classList.add('is-hover-destination');
      return;
    }
    hoverTimer = setTimeout(() => showPopover(link, slug), 250);
  });

  inner.addEventListener('pointerout', (e) => {
    if (!hoverLink) return;
    const to = e.relatedTarget;
    if (to && hoverLink.contains(to)) return;
    if (e.target.closest('a') === hoverLink) hidePopover();
  });

  // ---------- events ----------

  inner.addEventListener('click', (e) => {
    const paneEl = e.target.closest('.pane');
    if (!paneEl) return;
    const index = panes().indexOf(paneEl);

    if (e.target.closest('.pane-spine')) {
      scrollToPane(index);
      setFocus(index);
      return;
    }

    const link = e.target.closest('a.internal-link');
    if (!link || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;

    if (link.classList.contains('is-unresolved')) {
      e.preventDefault();
      missingToast(link.dataset.unresolved || link.textContent);
      return;
    }

    const url = new URL(link.href, location.href);
    const slug = slugFromUrl(url.href);
    if (!slug) return;
    e.preventDefault();

    if (slug === paneEl.dataset.slug) {
      const target = findAnchor(paneEl, url.hash);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    openNote(slug, index, url.hash);
  });

  // Clicking inside a column makes the graph follow it.
  inner.addEventListener('pointerdown', (e) => {
    const paneEl = e.target.closest('.pane');
    if (!paneEl || mobile.matches || e.target.closest('a')) return;
    const index = panes().indexOf(paneEl);
    if (index !== focus) setFocus(index);
  });

  // Never scroll past the point where the last column sits right after the
  // spines; beyond it the last column would slide over them.
  stack.addEventListener(
    'scroll',
    () => {
      hidePopover();
      if (!mobile.matches) {
        const limit = Math.max(0, (panes().length - 1) * (PANE_W - SPINE_W));
        if (stack.scrollLeft > limit) stack.scrollLeft = limit;
      }
      updateObscured();
    },
    { passive: true },
  );
  inner.addEventListener('scroll', hidePopover, { passive: true, capture: true });
  window.addEventListener('resize', layout);
  mobile.addEventListener('change', () => {
    if (mobile.matches) {
      const list = panes();
      list.slice(0, -1).forEach((p) => p.remove());
    }
    layout();
    syncUrl('replace');
    setFocus(panes().length - 1);
  });

  window.addEventListener('popstate', restore);

  // ---------- graph ----------

  function openGraphModal(mode) {
    const modal = document.createElement('div');
    modal.className = 'graph-modal';
    modal.innerHTML = `
      <div class="graph-modal-box">
        <h3 class="graph-heading">${mode === 'global' ? 'All notes' : 'Graph'}</h3>
        <canvas class="graph-canvas"></canvas>
        <div class="graph-controls">
          <button class="graph-btn" type="button" aria-label="Close" title="Close">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
          </button>
        </div>
      </div>`;
    document.body.appendChild(modal);
    const close = () => {
      modal.remove();
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (e) => e.key === 'Escape' && close();
    document.addEventListener('keydown', onKey);
    modal.addEventListener('click', (e) => {
      if (e.target === modal || e.target.closest('.graph-btn')) close();
    });

    const big = new window.NotesGraph(modal.querySelector('canvas'), graph.data, {
      mode,
      labelZoom: 0.5,
      onMissing: missingToast,
      onOpen: (slug) => {
        close();
        openNote(slug, focus);
      },
    });
    big.setFocus(panes()[focus]?.dataset.slug);
  }

  async function initGraph() {
    const canvas = document.querySelector('.site-right .graph-canvas');
    if (!canvas || !window.NotesGraph || !site.dataset.graph) return;
    let data;
    try {
      data = await (await fetch(site.dataset.graph)).json();
    } catch {
      return;
    }
    graph = new window.NotesGraph(canvas, data, {
      onOpen: (slug) => openNote(slug, focus),
      onMissing: missingToast,
    });
    graph.data = data;
    graph.setFocus(panes()[focus]?.dataset.slug);

    document.querySelector('.site-right').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-graph-action]');
      if (btn) openGraphModal(btn.dataset.graphAction === 'global' ? 'global' : 'local');
    });
  }

  // ---------- boot ----------

  const first = panes()[0];
  if (first) cache.set(first.dataset.slug, Promise.resolve(first.cloneNode(true)));
  layout();
  if (location.search.includes(PARAM)) {
    restore().then(() => syncUrl('replace'));
  } else {
    syncUrl('replace');
    setFocus(0);
    const target = first && findAnchor(first, location.hash);
    if (target) target.scrollIntoView({ block: 'start' });
  }
  initGraph();
})();
