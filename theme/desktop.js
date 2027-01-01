// The Windows 98 desktop: notes open as Notepad windows that can be moved,
// resized, maximized, rolled up and closed. A graph window follows whichever
// note window is active, and the address bar always shows that note's URL.
(() => {
  const desk = document.querySelector('.desktop');
  if (!desk) return;

  const BASE = desk.dataset.base; // "/notes"
  const HOME = desk.dataset.home; // slug of the landing note
  const NOW = ':now';
  const layer = desk.querySelector('.windows');
  const tplNotepad = document.getElementById('tpl-notepad');
  const graphWin = desk.querySelector('.graph-window');
  const phone = window.matchMedia('(max-width: 760px)');

  const wins = new Map(); // doc id -> notepad window
  let z = 10;
  let active = null; // the window with the blue title bar
  let noteFocus = null; // the last active notepad: the graph follows it
  let graph = null;
  let tracking = false; // page views are only reported after the first sync
  let pushNext = false; // the next URL change is a new history entry

  const docUrl = (id) => (id === NOW ? '/now/' : `${BASE}/${id}`);
  const pageUrl = (id) => (id === NOW ? '/now/' : id === HOME ? '/' : `${BASE}/${id}`);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const vw = () => desk.clientWidth;
  const vh = () => desk.clientHeight;
  const modified = (e) => e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0;

  // ---------- documents ----------

  const cache = new Map(); // id -> Promise<article.doc>
  function fetchDoc(id) {
    if (!cache.has(id)) {
      const p = fetch(docUrl(id))
        .then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.text();
        })
        .then((html) => {
          const doc = new DOMParser().parseFromString(html, 'text/html').querySelector('article.doc');
          if (!doc) throw new Error('No document in page');
          return doc;
        });
      p.catch(() => cache.delete(id));
      cache.set(id, p);
    }
    return cache.get(id);
  }

  // ---------- geometry ----------

  function rectOf(win) {
    return { x: win.offsetLeft, y: win.offsetTop, w: win.offsetWidth, h: win.offsetHeight };
  }

  function place(win, r) {
    win.style.left = `${Math.round(r.x)}px`;
    win.style.top = `${Math.round(r.y)}px`;
    win.style.right = 'auto';
    win.style.bottom = 'auto';
    if (r.w) win.style.width = `${Math.round(r.w)}px`;
    if (r.h) win.style.height = `${Math.round(r.h)}px`;
  }

  const GRAPH_W = 360;
  const ICONS_W = 104;

  const GRAPH_H = 380;
  const EDGE = 16;
  const STEP = 26;

  function noteWidth() {
    return clamp(vw() - ICONS_W - GRAPH_W - 3 * EDGE, 420, 600);
  }

  // Room left for Notepads: everything right of the icons, up to the graph
  // in the top right corner when it is there.
  function noteArea() {
    const left = ICONS_W + EDGE;
    const graphOn = graphWin && !graphWin.dataset.free && !graphWin.matches('.is-minimized, .is-closed')
      && vw() >= ICONS_W + GRAPH_W + 420 + 3 * EDGE;
    const right = graphOn ? vw() - EDGE - GRAPH_W - 24 : vw() - EDGE;
    return { left, right };
  }

  // The first Notepad stands in the middle of the page (moved left only as
  // far as it takes to clear the graph); each new one cascades a step down
  // and to the right of the window it was opened from, like Win98.
  function nextRect(from) {
    const n = wins.size;
    if (phone.matches) return { x: 4, y: 76, w: vw() - 8, h: vh() - 80 };
    const { left, right } = noteArea();
    const usable = from && from.isConnected && !from.classList.contains('is-maximized') && !from.classList.contains('is-minimized');
    const w = usable ? from.offsetWidth : Math.max(320, Math.min(noteWidth(), right - left - 4 * STEP));
    // Room for a few cascade steps to the right before the graph.
    const home = { x: Math.max(left, Math.min(Math.round((vw() - w) / 2), right - w - 4 * STEP)), y: EDGE, w, h: vh() - 2 * EDGE };
    let r;
    if (usable) {
      const b = rectOf(from);
      // Back to the start once the cascade reaches the graph or the bottom.
      r = { x: b.x + STEP, y: b.y + STEP, w: b.w, h: b.h };
      if (r.x + r.w > right || r.y + 200 > vh()) r = home;
    } else {
      const k = n % 6;
      r = { ...home, x: home.x + k * STEP, y: home.y + k * STEP };
      if (r.x + r.w > right) r.x = home.x;
    }
    r.x = Math.max(EDGE, r.x);
    r.w = Math.min(r.w, vw() - r.x - 8);
    r.h = clamp(Math.min(r.h, vh() - r.y - 8), 200, vh() - r.y - 8);
    return r;
  }

  // The graph stands in the top right corner.
  function graphRect() {
    const w = graphWin && graphWin.style.width ? graphWin.offsetWidth : GRAPH_W;
    const h = graphWin && graphWin.style.height ? graphWin.offsetHeight : GRAPH_H;
    return { x: Math.max(EDGE, vw() - EDGE - w), y: EDGE, w, h };
  }

  // Keep every title bar reachable after the browser window changes size.
  function keepOnScreen() {
    if (graphWin && !graphWin.dataset.free && !graphWin.matches('.is-maximized, .is-closed')) place(graphWin, graphRect());
    for (const win of layer.querySelectorAll('.window')) {
      if (win.classList.contains('is-maximized')) continue;
      const r = rectOf(win);
      const x = clamp(r.x, -(r.w - 60), vw() - 60);
      const y = clamp(r.y, 0, vh() - 22);
      if (x !== r.x || y !== r.y) place(win, { x, y });
    }
  }

  // ---------- windows ----------

  // A Notepad is as tall as its note, up to the bottom of the screen, so a
  // short note opens without a blank page under it.
  function fitHeight(win) {
    if (phone.matches || win.classList.contains('is-maximized')) return;
    const scroll = win.querySelector('.window-scroll');
    const article = scroll && scroll.querySelector('article.doc');
    if (!article) return;
    const chrome = win.offsetHeight - scroll.clientHeight;
    const max = vh() - win.offsetTop - EDGE;
    win.style.height = `${Math.round(clamp(chrome + article.offsetHeight, 120, Math.max(120, max)))}px`;
  }

  // Pictures change a note's height once they load.
  function fitWhenLoaded(win) {
    for (const img of win.querySelectorAll('.window-scroll img')) {
      if (!img.complete) img.addEventListener('load', () => fitHeight(win), { once: true });
    }
  }

  function adopt(win, article) {
    const id = article.dataset.id;
    const title = article.dataset.title;
    win.dataset.id = id;
    win.dataset.title = title;
    win.setAttribute('aria-label', title);
    win.querySelector('.title-bar-text').textContent = `${title} - Notepad`;
    const scroll = win.querySelector('.window-scroll');
    scroll.textContent = '';
    scroll.appendChild(article);
    return win;
  }

  async function open(id, opts = {}) {
    const existing = wins.get(id);
    if (existing) {
      existing.classList.remove('is-minimized');
      focus(existing);
      scrollToHash(existing, opts.hash);
      return existing;
    }
    let source;
    try {
      source = await fetchDoc(id);
    } catch {
      window.location.href = pageUrl(id);
      return null;
    }
    if (wins.has(id)) return open(id, opts);

    // On a phone there is a single Notepad: a link changes what it shows,
    // and the browser's back button goes back to the previous note.
    const only = phone.matches ? topmostNotepad() : null;
    if (only) {
      wins.delete(only.dataset.id);
      adopt(only, document.importNode(source, true));
      wins.set(id, only);
      only.classList.remove('is-minimized');
      only.querySelector('.window-scroll').scrollTop = 0;
      pushNext = !opts.fromHistory;
      focus(only);
      markOpenLinks();
      scrollToHash(only, opts.hash);
      return only;
    }

    const win = adopt(tplNotepad.content.firstElementChild.cloneNode(true), document.importNode(source, true));
    const rect = nextRect(opts.from);
    layer.appendChild(win);
    place(win, rect);
    fitHeight(win);
    fitWhenLoaded(win);
    wins.set(id, win);
    focus(win);
    markOpenLinks();
    scrollToHash(win, opts.hash);
    return win;
  }

  // The dice on the desktop: a note that has not been in front during this
  // visit. Once all of them have been, any note without a window will do.
  const seen = new Set();
  function openRandom() {
    const ids = [...document.querySelectorAll('.start-sub a[data-open]')]
      .map((a) => a.dataset.open)
      .filter((id) => id !== HOME);
    const closed = ids.filter((id) => !wins.has(id));
    const fresh = closed.filter((id) => !seen.has(id));
    const pool = [fresh, closed, ids.filter((id) => id !== noteFocus)].find((list) => list.length);
    if (pool) open(pool[Math.floor(Math.random() * pool.length)], { from: wins.get(noteFocus) });
  }

  function scrollToHash(win, hash) {
    if (!hash || hash.length < 2) return;
    const target = win.querySelector(`[id="${CSS.escape(decodeURIComponent(hash.slice(1)))}"]`);
    if (target) target.scrollIntoView({ block: 'start' });
  }

  function focus(win) {
    win.style.zIndex = String(++z);
    if (active !== win) {
      if (active) active.classList.remove('is-active');
      win.classList.add('is-active');
      active = win;
    }
    if (win.classList.contains('notepad')) {
      noteFocus = win.dataset.id;
      seen.add(noteFocus);
      syncUrl(win);
      syncGraph();
    }
    renderTasks();
  }

  // "now" is not a note, so with it in front the graph shows every note
  // with nothing highlighted instead of pretending another note is open.
  function syncGraph() {
    if (!graph) return;
    const target = noteFocus && noteFocus !== NOW ? noteFocus : null;
    if (graph.focus !== target) graph.setFocus(target);
  }

  // ---------- taskbar ----------

  const taskbar = document.querySelector('.taskbar');
  const tasks = taskbar?.querySelector('.taskbar-tasks');
  const startButton = taskbar?.querySelector('.start-button');
  const startMenu = document.getElementById('start-menu');
  let tasksQueued = false;

  // One button per window, in the order they were opened. Batched so a burst
  // of changes redraws the taskbar once.
  function renderTasks() {
    if (!tasks || tasksQueued) return;
    tasksQueued = true;
    queueMicrotask(() => {
      tasksQueued = false;
      tasks.replaceChildren();
      for (const win of layer.querySelectorAll('.window.notepad, .window.graph-window')) {
        if (win === graphWin && (phone.matches || win.classList.contains('is-closed'))) continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'task';
        const on = win === active && !win.classList.contains('is-minimized');
        btn.setAttribute('aria-pressed', String(on));
        const label = win.querySelector('.title-bar-text').textContent;
        btn.title = label;
        btn.innerHTML = win.querySelector('.title-bar-icon')?.innerHTML || '';
        const text = document.createElement('span');
        text.textContent = label;
        btn.appendChild(text);
        btn.addEventListener('click', () => {
          if (win.classList.contains('is-minimized')) restore(win);
          else if (win === active && win.style.zIndex === String(z)) minimize(win);
          else focus(win);
        });
        tasks.appendChild(btn);
      }
    });
  }

  function setStartMenu(open) {
    if (!startMenu) return;
    startMenu.hidden = !open;
    startButton.setAttribute('aria-expanded', String(open));
    if (!open) {
      for (const sub of startMenu.querySelectorAll('.has-sub')) {
        sub.classList.remove('is-open');
        sub.querySelector('button').setAttribute('aria-expanded', 'false');
      }
    }
  }

  if (startButton) {
    startButton.addEventListener('click', () => setStartMenu(startMenu.hidden));
    startMenu.addEventListener('click', (e) => {
      const sub = e.target.closest('.has-sub > button');
      if (sub) {
        const li = sub.parentElement;
        const openNow = !li.classList.contains('is-open');
        li.classList.toggle('is-open', openNow);
        sub.setAttribute('aria-expanded', String(openNow));
        return;
      }
      const link = e.target.closest('a');
      if (!link) return;
      if (link.dataset.open && !modified(e)) {
        e.preventDefault();
        open(link.dataset.open);
      }
      setStartMenu(false);
    });
    document.addEventListener('pointerdown', (e) => {
      if (startMenu.hidden || e.target.closest('#start-menu, .start-button')) return;
      setStartMenu(false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !startMenu.hidden) {
        setStartMenu(false);
        startButton.focus();
      }
    });
  }

  // The clock in the tray, with the date on hover like Win98.
  const clock = taskbar?.querySelector('.taskbar-clock');
  function tick() {
    const now = new Date();
    clock.textContent = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    clock.dateTime = now.toISOString();
    clock.title = now.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  }
  if (clock) {
    tick();
    setInterval(tick, 15000);
  }

  function topmostNotepad({ visible = false } = {}) {
    let best = null;
    for (const w of wins.values()) {
      if (visible && w.classList.contains('is-minimized')) continue;
      if (!best || +w.style.zIndex > +best.style.zIndex) best = w;
    }
    return best;
  }

  // The window that becomes active when the active one goes away.
  function activateNext() {
    active?.classList.remove('is-active');
    active = null;
    const next = topmostNotepad({ visible: true }) || (graphWin && !graphWin.matches('.is-minimized, .is-closed') && !phone.matches ? graphWin : null);
    if (next) focus(next);
    else renderTasks();
  }

  // The graph closes like any program; its desktop icon opens it again.
  function closeGraph() {
    graphWin.classList.add('is-closed');
    if (active === graphWin) activateNext();
    else renderTasks();
  }

  function openGraph() {
    if (!graphWin) return;
    if (graphWin.classList.contains('is-closed')) {
      graphWin.classList.remove('is-closed', 'is-minimized', 'is-maximized');
      delete graphWin.dataset.free;
      place(graphWin, graphRect());
    }
    graphWin.classList.remove('is-minimized');
    focus(graphWin);
    if (!graph) initGraph();
  }

  function closeWindow(win) {
    if (win === graphWin) return closeGraph();
    win.remove();
    if (win.classList.contains('notepad')) wins.delete(win.dataset.id);
    markOpenLinks();
    if (active !== win) return renderTasks();
    if (!wins.size) {
      history.replaceState(null, '', '/');
      document.title = desk.dataset.siteName;
    }
    activateNext();
  }

  function toggleMaximize(win) {
    win.classList.remove('is-minimized');
    const on = win.classList.toggle('is-maximized');
    win.querySelector('[data-action="maximize"]')?.setAttribute('aria-label', on ? 'Restore' : 'Maximize');
  }

  // Minimised windows live only as a button on the taskbar.
  function minimize(win) {
    win.classList.add('is-minimized');
    if (active === win) activateNext();
    else renderTasks();
  }

  function restore(win) {
    win.classList.remove('is-minimized');
    focus(win);
  }

  function act(win, action) {
    if (action === 'close') closeWindow(win);
    else if (action === 'maximize') toggleMaximize(win);
    else if (action === 'minimize') minimize(win);
  }

  // ---------- address bar + analytics ----------

  function syncUrl(win) {
    const url = pageUrl(win.dataset.id);
    document.title = win.dataset.id === HOME ? desk.dataset.siteName : `${win.dataset.title} - ${desk.dataset.siteName}`;
    const push = pushNext;
    pushNext = false;
    if (decodeURI(window.location.pathname) === decodeURI(url) && !window.location.search) return;
    if (push) history.pushState(null, '', url);
    else history.replaceState(null, '', url);
    if (tracking) {
      window.dataLayer = window.dataLayer || [];
      window.dataLayer.push({ event: 'virtual_page_view', page_path: url, page_title: document.title });
    }
  }

  // Links to notes that already have a window get a faint highlight.
  function markOpenLinks() {
    for (const a of layer.querySelectorAll('.doc a[data-slug]')) {
      a.classList.toggle('is-open-link', wins.has(a.dataset.slug));
    }
  }

  // ---------- "not written yet" tooltip ----------

  // Links to notes that do not exist yet show a small yellow Win98 tooltip
  // on hover (or on tap, for touch screens) instead of opening anything.
  const TIP_TEXT = 'Not written yet';
  let tip = null;
  let tipTimer = null;
  let tipFor = null;
  const pointer = { x: 0, y: 0 };

  function showTip(x, y, text = TIP_TEXT) {
    if (!tip) {
      tip = document.createElement('div');
      tip.className = 'tooltip';
      tip.setAttribute('role', 'tooltip');
      document.body.appendChild(tip);
    }
    tip.textContent = text;
    tip.style.left = `${clamp(x, 4, vw() - tip.offsetWidth - 4)}px`;
    tip.style.top = `${clamp(y + 20, 4, vh() - tip.offsetHeight - 4)}px`;
    tip.classList.add('is-visible');
  }

  function hideTip() {
    clearTimeout(tipTimer);
    tipFor = null;
    tip?.classList.remove('is-visible');
  }

  desk.addEventListener('pointermove', (e) => {
    pointer.x = e.clientX;
    pointer.y = e.clientY;
  });

  desk.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;
    const link = e.target.closest('.doc a.is-unresolved');
    if (link === tipFor) return;
    hideTip();
    if (!link) return;
    tipFor = link;
    tipTimer = setTimeout(() => showTip(pointer.x, pointer.y), 400);
  });

  // For the graph: the pointer is already over the grey node.
  function tipAtPointer() {
    hideTip();
    showTip(pointer.x, pointer.y);
    tipTimer = setTimeout(hideTip, 1500);
  }

  // ---------- pointer: focus, drag ----------

  desk.addEventListener(
    'pointerdown',
    (e) => {
      hidePopover();
      if (!e.target.closest('.doc a.is-unresolved')) hideTip();
      const win = e.target.closest('.window');
      if (!win) return;
      if (active !== win || win.style.zIndex !== String(z)) focus(win);
      const bar = e.target.closest('.title-bar');
      if (!bar || e.target.closest('button') || e.button !== 0) return;
      if (win.classList.contains('is-maximized') || phone.matches) return;
      e.preventDefault();
      const start = { px: e.clientX, py: e.clientY, x: win.offsetLeft, y: win.offsetTop };
      bar.setPointerCapture(e.pointerId);
      const move = (ev) => {
        win.classList.add('is-dragging');
        place(win, {
          x: clamp(start.x + ev.clientX - start.px, -(win.offsetWidth - 60), vw() - 60),
          y: clamp(start.y + ev.clientY - start.py, 0, vh() - 22),
        });
      };
      const up = () => {
        if (win === graphWin && win.classList.contains('is-dragging')) win.dataset.free = '1';
        win.classList.remove('is-dragging');
        bar.removeEventListener('pointermove', move);
        bar.removeEventListener('pointerup', up);
        bar.removeEventListener('pointercancel', up);
      };
      bar.addEventListener('pointermove', move);
      bar.addEventListener('pointerup', up);
      bar.addEventListener('pointercancel', up);
    },
    true,
  );

  desk.addEventListener('dblclick', (e) => {
    const bar = e.target.closest('.title-bar');
    if (!bar || e.target.closest('button')) return;
    const win = bar.closest('.window');
    if (win.classList.contains('notepad') || win === graphWin) toggleMaximize(win);
  });

  // ---------- clicks: window buttons, icons, links ----------

  desk.addEventListener('click', (e) => {
    const title = e.target.closest('.menu-title');
    if (title) {
      const list = title.nextElementSibling;
      const show = list.hidden;
      closeMenus();
      if (show) {
        list.hidden = false;
        title.setAttribute('aria-expanded', 'true');
        list.querySelector('button')?.focus({ preventScroll: true });
      }
      return;
    }
    const item = e.target.closest('[data-menu]');
    if (item) {
      const win = item.closest('.window');
      const menuTitle = item.closest('.menu').querySelector('.menu-title');
      closeMenus();
      if (item.dataset.menu === 'copy-link') copyLink(win, menuTitle);
      else if (item.dataset.menu === 'close') closeWindow(win);
      return;
    }

    const btn = e.target.closest('[data-action]');
    if (btn && !btn.disabled) {
      act(btn.closest('.window'), btn.dataset.action);
      return;
    }

    const icon = e.target.closest('.desktop-icon[data-open]');
    if (icon) {
      if (icon.dataset.open === ':graph') return openGraph();
      if (icon.dataset.open === ':random') return openRandom();
      if (modified(e)) return;
      e.preventDefault();
      open(icon.dataset.open);
      return;
    }

    const a = e.target.closest('.doc a');
    if (!a || modified(e)) return;
    if (a.classList.contains('is-unresolved')) {
      e.preventDefault();
      if (e.pointerType === 'touch' || !tip?.classList.contains('is-visible')) {
        const r = a.getBoundingClientRect();
        hideTip();
        tipFor = a;
        showTip(r.left, r.top);
        tipTimer = setTimeout(hideTip, 1500);
      }
      return;
    }
    const id = a.dataset.slug;
    if (!id) return; // external links, attachments, in-page anchors
    e.preventDefault();
    hidePopover();
    open(id, { from: a.closest('.window'), hash: a.hash });
  });

  // ---------- File menu ----------

  function closeMenus() {
    for (const list of layer.querySelectorAll('.menu-list:not([hidden])')) {
      list.hidden = true;
      list.previousElementSibling.setAttribute('aria-expanded', 'false');
    }
  }

  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('.menu')) closeMenus();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const open = layer.querySelector('.menu-list:not([hidden])');
    if (!open) return;
    closeMenus();
    open.previousElementSibling.focus();
  });

  // Copies the note's own address, the one that opens it straight away.
  async function copyLink(win, anchor) {
    const url = new URL(pageUrl(win.dataset.id), window.location.origin).href;
    let ok = false;
    try {
      await navigator.clipboard.writeText(url);
      ok = true;
    } catch {
      const field = document.createElement('textarea');
      field.value = url;
      field.style.position = 'fixed';
      field.style.opacity = '0';
      document.body.appendChild(field);
      field.select();
      ok = document.execCommand('copy');
      field.remove();
    }
    const r = anchor.getBoundingClientRect();
    hideTip();
    showTip(r.left, r.top, ok ? 'Link copied' : url);
    tipTimer = setTimeout(hideTip, ok ? 1500 : 6000);
  }

  // ---------- hover preview (a yellow tooltip with the note) ----------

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
      setTimeout(() => el.remove(), 120);
    }
  }

  function placePopover(el, link) {
    const r = link.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = clamp(r.left, 8, vw() - w - 8);
    let top = r.bottom + 6;
    if (top + h > vh() - 8) top = r.top - h - 6;
    el.style.left = `${left}px`;
    el.style.top = `${clamp(top, 8, vh() - h - 8)}px`;
  }

  async function showPopover(link, id) {
    let source;
    try {
      source = await fetchDoc(id);
    } catch {
      return;
    }
    if (hoverLink !== link) return;
    const el = document.createElement('div');
    el.className = 'popover';
    el.setAttribute('aria-hidden', 'true');
    const inner = document.createElement('div');
    inner.className = 'popover-inner';
    inner.appendChild(document.importNode(source, true));
    el.appendChild(inner);
    document.body.appendChild(el);
    placePopover(el, link);
    popover = el;
    requestAnimationFrame(() => el.classList.add('is-visible'));
  }

  desk.addEventListener('pointerover', (e) => {
    if (phone.matches || e.pointerType === 'touch') return;
    const link = e.target.closest('.doc a[data-slug]');
    if (!link || link === hoverLink) return;
    hidePopover();
    if (wins.has(link.dataset.slug)) return;
    hoverLink = link;
    hoverTimer = setTimeout(() => showPopover(link, link.dataset.slug), 350);
  });

  desk.addEventListener('pointerout', (e) => {
    if (!hoverLink) return;
    const to = e.relatedTarget;
    if (to && hoverLink.contains(to)) return;
    if (e.target.closest('a') === hoverLink) hidePopover();
  });

  desk.addEventListener(
    'scroll',
    () => {
      hidePopover();
      hideTip();
    },
    { passive: true, capture: true },
  );

  // ---------- graph ----------

  function initGraph() {
    const canvas = graphWin.querySelector('canvas');
    if (!canvas || !window.NotesGraph) return;
    fetch(desk.dataset.graph)
      .then((r) => r.json())
      .then((data) => {
        graph = new window.NotesGraph(canvas, data, {
          onOpen: (id) => open(id, { from: wins.get(noteFocus) }),
          onMissing: tipAtPointer,
        });
        graph.setFocus(noteFocus && noteFocus !== NOW ? noteFocus : null);
      })
      .catch(() => {});

    for (const btn of graphWin.querySelectorAll('[data-graph-mode]')) {
      btn.addEventListener('click', () => {
        for (const b of graphWin.querySelectorAll('[data-graph-mode]')) b.setAttribute('aria-pressed', String(b === btn));
        graph?.setMode(btn.dataset.graphMode);
      });
    }
  }

  // ---------- start ----------

  // Old Andy-style links (?stackedNotes=a&stackedNotes=b) open each note.
  // Parsed by hand: "+" is part of slugs, not a space.
  const stacked = window.location.search
    .slice(1)
    .split('&')
    .filter((p) => p.startsWith('stackedNotes='))
    .map((p) => decodeURIComponent(p.slice('stackedNotes='.length)))
    .filter(Boolean);

  const initial = [...layer.querySelectorAll('.window.notepad.is-initial')];
  for (const win of initial) {
    const article = win.querySelector('article.doc');
    const rect = nextRect(null);
    win.dataset.id = article.dataset.id;
    win.dataset.title = article.dataset.title;
    place(win, rect);
    fitHeight(win);
    fitWhenLoaded(win);
    wins.set(win.dataset.id, win);
    cache.set(win.dataset.id, Promise.resolve(article.cloneNode(true)));
    win.classList.remove('is-initial');
  }

  if (graphWin) {
    place(graphWin, graphRect());
    // Too narrow for the graph beside a note (tablets): it waits on the
    // taskbar instead of covering the text.
    if (!phone.matches && vw() < ICONS_W + GRAPH_W + 420 + 3 * EDGE) graphWin.classList.add('is-minimized');
    graphWin.classList.remove('is-initial');
  }

  if (initial.length) focus(initial[0]);
  // Phones have no graph; it is set up once the screen is wide enough.
  if (graphWin && !phone.matches) initGraph();
  phone.addEventListener('change', () => {
    if (graphWin && !phone.matches && !graph) initGraph();
    renderTasks();
  });
  renderTasks();
  markOpenLinks();
  tracking = true;

  (async () => {
    let from = initial[0];
    for (const id of stacked) from = (await open(id, { from })) || from;
  })();

  window.addEventListener('resize', keepOnScreen);

  // Back/forward: show the note of that address (in place on phones).
  window.addEventListener('popstate', () => {
    const path = decodeURI(window.location.pathname).replace(/\/+$/, '') || '/';
    const id = path === '/' ? HOME : path === '/now' ? NOW : path.startsWith(`${BASE}/`) ? path.slice(BASE.length + 1) : null;
    if (id) open(id, { from: wins.get(noteFocus), fromHistory: true });
  });
})();
