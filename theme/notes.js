// Stacked-pane navigation for the notes: clicking a note link opens it as a
// new pane to the right, earlier panes collapse into vertical spines, the URL
// and graph follow the active note, and back/forward restore the stack.
(() => {
  const site = document.querySelector('.site');
  const stack = document.querySelector('.stack');
  const inner = document.querySelector('.stack-inner');
  if (!site || !stack || !inner) return;

  const BASE = site.dataset.base || '/notes';
  const SITE_NAME = site.dataset.siteName || '';
  const PANE_W = 700;
  const SPINE_W = 36;
  const mobile = window.matchMedia('(max-width: 750px)');

  const cache = new Map(); // slug -> <article class="pane"> template
  const panes = () => [...inner.querySelectorAll('.pane')];
  let active = 0;
  let graph = null;

  // ---------- helpers ----------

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

  function findAnchor(pane, hash) {
    if (!hash || hash.length < 2) return null;
    const id = decodeURIComponent(hash.slice(1));
    return pane.querySelector(`[id="${CSS.escape(id)}"]`);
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
    toastTimer = setTimeout(() => el.classList.remove('is-visible'), 2600);
  }

  async function loadPane(slug) {
    if (!cache.has(slug)) {
      const res = await fetch(`${BASE}/${slug}.html`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
      const pane = doc.querySelector('.pane');
      if (!pane) throw new Error('no pane');
      cache.set(slug, pane);
    }
    return document.importNode(cache.get(slug), true);
  }

  // ---------- layout ----------

  function layout() {
    const list = panes();
    const n = list.length;
    stack.classList.toggle('has-many', n > 1);
    list.forEach((p, i) => {
      p.style.left = `${i * SPINE_W}px`;
      p.style.right = `${-(PANE_W - SPINE_W * (n - i))}px`;
    });
    updateSquish();
  }

  function updateSquish() {
    if (mobile.matches) return;
    const list = panes();
    const box = stack.getBoundingClientRect();
    const rects = list.map((p) => p.getBoundingClientRect());
    list.forEach((p, i) => {
      const r = rects[i];
      const next = rects[i + 1];
      const prev = rects[i - 1];
      const visibleRight = Math.min(next ? next.left : Infinity, box.right);
      p.classList.toggle('is-squished', visibleRight - r.left < 100);
      p.classList.toggle('is-overlay', !!prev && r.left < prev.right - 1);
    });
  }

  function scrollToPane(i, smooth = true) {
    const max = stack.scrollWidth - stack.clientWidth;
    const left = Math.max(0, Math.min(i * (PANE_W - SPINE_W), max));
    stack.scrollTo({ left, behavior: smooth ? 'smooth' : 'auto' });
  }

  // ---------- active note: URL, title, graph, analytics ----------

  function setActive(i, how = 'push') {
    const list = panes();
    active = Math.max(0, Math.min(i, list.length - 1));
    const pane = list[active];
    if (!pane) return;
    list.forEach((p, j) => p.classList.toggle('is-active', j === active));
    const slug = pane.dataset.slug;
    const title = pane.dataset.title;
    document.title = SITE_NAME ? `${title} - ${SITE_NAME}` : title;

    const state = { stack: list.map((p) => p.dataset.slug), active };
    const url = `${BASE}/${slug}`;
    if (how === 'push' && location.pathname !== url) {
      history.pushState(state, '', url);
      if (window.dataLayer) {
        window.dataLayer.push({ event: 'virtual_page_view', page_path: url, page_title: document.title });
      }
    } else if (how !== 'none') {
      history.replaceState(state, '', how === 'replace' ? url : location.href);
    }
    if (graph) graph.setFocus(slug);
  }

  // ---------- opening / closing ----------

  async function openNote(slug, fromIndex, hash) {
    const list = panes();
    const existing = list.findIndex((p) => p.dataset.slug === slug);

    if (existing >= 0 && !mobile.matches) {
      scrollToPane(existing);
      setActive(existing);
      return;
    }

    let pane;
    try {
      pane = await loadPane(slug);
    } catch {
      toast('This note could not be loaded.');
      return;
    }

    if (mobile.matches) {
      list.forEach((p) => p.remove());
    } else {
      list.slice(fromIndex + 1).forEach((p) => p.remove());
    }
    inner.appendChild(pane);
    layout();
    const index = panes().length - 1;
    setActive(index);
    requestAnimationFrame(() => {
      scrollToPane(index);
      const target = findAnchor(pane, hash);
      if (target) target.scrollIntoView({ block: 'start' });
      else pane.querySelector('.pane-scroll').scrollTop = 0;
      if (mobile.matches) window.scrollTo(0, 0);
    });
  }

  function closePane(i) {
    const list = panes();
    if (list.length < 2) return;
    list[i].remove();
    layout();
    const next = Math.min(i <= active ? active - 1 : active, panes().length - 1);
    setActive(Math.max(0, next), 'replace');
    scrollToPane(active);
  }

  async function restore(state) {
    const slugs = state && Array.isArray(state.stack) && state.stack.length ? state.stack : [slugFromUrl(location.href)];
    const current = panes().map((p) => p.dataset.slug);
    if (slugs.join('\n') !== current.join('\n')) {
      let fresh;
      try {
        fresh = await Promise.all(slugs.filter(Boolean).map(loadPane));
      } catch {
        location.reload();
        return;
      }
      inner.replaceChildren(...(mobile.matches ? fresh.slice(-1) : fresh));
      layout();
    }
    const idx = mobile.matches ? panes().length - 1 : Math.min(state?.active ?? panes().length - 1, panes().length - 1);
    setActive(idx, 'none');
    requestAnimationFrame(() => scrollToPane(idx, false));
  }

  // ---------- events ----------

  inner.addEventListener('click', (e) => {
    const paneEl = e.target.closest('.pane');
    if (!paneEl) return;
    const index = panes().indexOf(paneEl);

    if (e.target.closest('.pane-close')) {
      closePane(index);
      return;
    }

    if (e.target.closest('.pane-spine')) {
      scrollToPane(index);
      setActive(index);
      return;
    }

    const link = e.target.closest('a.internal-link');
    if (!link || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;

    if (link.classList.contains('is-unresolved')) {
      e.preventDefault();
      toast(`The link destination "${link.dataset.unresolved || link.textContent}" does not exist.`);
      return;
    }

    const url = new URL(link.href, location.href);
    const slug = slugFromUrl(url.href);
    if (!slug) return;
    e.preventDefault();

    if (slug === paneEl.dataset.slug && url.hash) {
      const target = findAnchor(paneEl, url.hash);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    openNote(slug, index, url.hash);
  });

  // Clicking anywhere in a pane (not on a link) makes it the active note.
  inner.addEventListener('pointerdown', (e) => {
    const paneEl = e.target.closest('.pane');
    if (!paneEl || mobile.matches) return;
    const index = panes().indexOf(paneEl);
    if (index !== active && !e.target.closest('a, button')) setActive(index, 'replace');
  });

  // Never scroll past the point where the last pane sits right after the
  // spines; beyond it the last pane would slide over them.
  stack.addEventListener(
    'scroll',
    () => {
      if (!mobile.matches) {
        const limit = Math.max(0, (panes().length - 1) * (PANE_W - SPINE_W));
        if (stack.scrollLeft > limit) stack.scrollLeft = limit;
      }
      requestAnimationFrame(updateSquish);
    },
    { passive: true },
  );
  window.addEventListener('resize', layout);
  mobile.addEventListener('change', () => {
    if (mobile.matches) {
      const keep = panes()[active];
      panes().forEach((p) => p !== keep && p.remove());
      layout();
      setActive(0, 'none');
    } else {
      layout();
    }
  });

  window.addEventListener('popstate', (e) => restore(e.state));

  // ---------- graph ----------

  function openGraphModal(mode) {
    const modal = document.createElement('div');
    modal.className = 'graph-modal';
    modal.innerHTML = `
      <div class="graph-modal-box">
        <h2 class="section-header graph-modal-title">${mode === 'global' ? 'Global graph' : 'Interactive graph'}</h2>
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
      onOpen: (slug) => {
        close();
        openNote(slug, active);
      },
    });
    big.setFocus(panes()[active]?.dataset.slug);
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
    graph = new window.NotesGraph(canvas, data, { onOpen: (slug) => openNote(slug, active) });
    graph.data = data;
    graph.setFocus(panes()[active]?.dataset.slug);

    document.querySelector('.site-right').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-graph-action]');
      if (btn) openGraphModal(btn.dataset.graphAction === 'global' ? 'global' : 'local');
    });
  }

  // ---------- boot ----------

  const first = panes()[0];
  if (first) cache.set(first.dataset.slug, first.cloneNode(true));
  layout();
  setActive(0, 'replace-state');
  if (location.hash && first) {
    const target = findAnchor(first, location.hash);
    if (target) target.scrollIntoView({ block: 'start' });
  }
  initGraph();
})();
