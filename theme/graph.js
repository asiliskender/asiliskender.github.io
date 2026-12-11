// Small force-directed graph on <canvas>, no dependencies.
// window.NotesGraph(canvas, data, { onOpen(slug) })
//   .setFocus(slug)       local graph: the note plus everything it links to / from
//   .setMode('global')    every note and every link
(() => {
  // Drawn like a picture in Windows 98 Paint: square nodes in Paint's
  // palette colours with black outlines, the open note in red, black wires.
  const COLORS = {
    nodeFocus: '#ff0000',
    nodeUnresolved: '#ffffff',
    outline: '#000000',
    outlineUnresolved: '#808080',
    link: 'rgba(0, 0, 0, 0.55)',
    linkHover: '#000000',
    label: '#000000',
    labelUnresolved: '#808080',
    selection: '#000080',
  };
  const NODE_COLORS = ['#ffff00', '#00ff00', '#00ffff', '#ff00ff', '#8080ff', '#ff8040', '#00ff80', '#ff0080', '#80ffff', '#0080ff'];
  const colorOf = (id) => {
    let h = 0;
    for (const ch of id) h = (h * 31 + ch.codePointAt(0)) >>> 0;
    return NODE_COLORS[h % NODE_COLORS.length];
  };
  const FONT = '11px Tahoma, "MS Sans Serif", "Microsoft Sans Serif", Geneva, Verdana, sans-serif';

  class NotesGraph {
    constructor(canvas, data, opts = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.onOpen = opts.onOpen || (() => {});
      this.onMissing = opts.onMissing || (() => {});
      this.labelZoom = opts.labelZoom ?? 0.6;
      this.mode = opts.mode || 'local';
      this.focus = null;

      this.meta = new Map(data.nodes.map((n) => [n.id, n]));
      this.adj = new Map(data.nodes.map((n) => [n.id, new Set()]));
      this.allLinks = [];
      const seen = new Set();
      for (const [a, b] of data.links) {
        if (!this.adj.has(a) || !this.adj.has(b) || a === b) continue;
        const k = a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
        if (seen.has(k)) continue;
        seen.add(k);
        this.adj.get(a).add(b);
        this.adj.get(b).add(a);
        this.allLinks.push([a, b]);
      }

      this.state = new Map(); // id -> {x, y, vx, vy, fixed}
      this.nodes = [];
      this.links = [];
      this.view = { x: 0, y: 0, k: 1 };
      this.alpha = 0;
      this.hover = null;
      this.drag = null;
      this.running = false;

      this._resize = this._resize.bind(this);
      this._tick = this._tick.bind(this);
      new ResizeObserver(this._resize).observe(canvas);
      this._resize();
      this._bindPointer();
    }

    setMode(mode) {
      this.mode = mode;
      this._rebuild();
    }

    setFocus(slug) {
      this.focus = slug;
      this._rebuild();
    }

    _rebuild() {
      let ids;
      if (this.mode === 'global' || !this.focus || !this.adj.has(this.focus)) {
        ids = [...this.meta.keys()];
        if (this.mode !== 'global') ids = ids.filter((id) => this.meta.get(id).r || this.adj.get(id).size);
      } else {
        ids = [this.focus, ...this.adj.get(this.focus)];
      }
      const idSet = new Set(ids);

      // Keep positions of nodes that stay; new nodes appear next to a neighbour
      // that is already placed, or near the centre.
      const anchor = this.state.get(this.focus);
      for (const id of ids) {
        if (this.state.has(id)) continue;
        const known = [...this.adj.get(id)].map((n) => this.state.get(n)).find(Boolean) || anchor;
        const angle = Math.random() * Math.PI * 2;
        const r = known ? 30 + Math.random() * 20 : 60 * Math.random();
        this.state.set(id, {
          x: (known ? known.x : 0) + Math.cos(angle) * r,
          y: (known ? known.y : 0) + Math.sin(angle) * r,
          vx: 0,
          vy: 0,
        });
      }

      this.nodes = ids.map((id) => {
        const s = this.state.get(id);
        s.id = id;
        return s;
      });
      this.links = this.allLinks
        .filter(([a, b]) => idSet.has(a) && idSet.has(b))
        .map(([a, b]) => [this.state.get(a), this.state.get(b)]);

      // Centre the view on the focused note. With no note focused (the "now"
      // window) zoom out so the whole garden fits, and zoom back in after.
      if (this.mode !== 'global' && this.focus && this.state.has(this.focus)) {
        this._panTarget = this.state.get(this.focus);
        if (this._overview) this.view.k = 1;
        this._overview = false;
      } else {
        this._panTarget = null;
        if (this.mode !== 'global' && !this._overview) {
          this.view = { x: 0, y: 0, k: 0.5 };
          this._overview = true;
        }
      }
      this.reheat(0.9);
    }

    radius(id) {
      const deg = this.adj.get(id)?.size || 0;
      const base = this.meta.get(id)?.r ? 3 + Math.sqrt(deg) * 0.9 : 2.5;
      return id === this.focus && this.mode !== 'global' ? Math.max(base, 6) : base;
    }

    reheat(alpha = 0.5) {
      this.alpha = Math.max(this.alpha, alpha);
      if (!this.running) {
        this.running = true;
        requestAnimationFrame(this._tick);
      }
    }

    _simulate() {
      const nodes = this.nodes;
      const alpha = this.alpha;
      // With no focused note the layout behaves like the global graph.
      const global = this.mode === 'global' || !this.focus;
      const repulse = global ? 6000 : 2600;
      const linkLen = global ? 90 : 105;

      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j];
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let d2 = dx * dx + dy * dy;
          if (d2 < 0.01) {
            dx = Math.random() - 0.5;
            dy = Math.random() - 0.5;
            d2 = 0.5;
          }
          if (d2 > 250000) continue;
          const f = (repulse * alpha) / d2;
          const d = Math.sqrt(d2);
          const fx = (dx / d) * f;
          const fy = (dy / d) * f;
          a.vx -= fx;
          a.vy -= fy;
          b.vx += fx;
          b.vy += fy;
        }
      }

      for (const [a, b] of this.links) {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.sqrt(dx * dx + dy * dy) || 1;
        const f = ((d - linkLen) / d) * 0.08 * alpha;
        a.vx += dx * f;
        a.vy += dy * f;
        b.vx -= dx * f;
        b.vy -= dy * f;
      }

      const centre = this.mode !== 'global' && this.focus ? this.state.get(this.focus) : null;
      for (const n of nodes) {
        // Gentle pull towards the origin keeps disconnected nodes in view.
        const pull = global ? 0.02 : 0.012;
        n.vx -= n.x * pull * alpha;
        n.vy -= n.y * pull * alpha;
        if (n.fixed || n === centre) {
          n.vx = n.vy = 0;
          if (n === centre && !n.fixed) {
            n.x += (0 - n.x) * 0.1;
            n.y += (0 - n.y) * 0.1;
          }
          continue;
        }
        n.vx *= 0.6;
        n.vy *= 0.6;
        n.x += n.vx;
        n.y += n.vy;
      }
    }

    _tick() {
      if (this.alpha > 0.004) {
        this._simulate();
        this.alpha *= this.drag ? 1 : 0.975;
      }
      if (this._panTarget) {
        // Smoothly keep the focused node in the middle.
        this.view.x += (-this._panTarget.x * this.view.k - this.view.x) * 0.15;
        this.view.y += (-this._panTarget.y * this.view.k - this.view.y) * 0.15;
      }
      this._draw();
      if (this.alpha > 0.004 || this.drag) {
        requestAnimationFrame(this._tick);
      } else {
        this.running = false;
      }
    }

    _resize() {
      const rect = this.canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      this.w = rect.width;
      this.h = rect.height;
      this.canvas.width = Math.max(1, Math.round(rect.width * dpr));
      this.canvas.height = Math.max(1, Math.round(rect.height * dpr));
      this.dpr = dpr;
      this._draw();
    }

    toScreen(n) {
      return [this.w / 2 + this.view.x + n.x * this.view.k, this.h / 2 + this.view.y + n.y * this.view.k];
    }

    toWorld(sx, sy) {
      return [(sx - this.w / 2 - this.view.x) / this.view.k, (sy - this.h / 2 - this.view.y) / this.view.k];
    }

    _draw() {
      const { ctx, dpr, view } = this;
      if (!this.w) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, this.w, this.h);
      ctx.save();
      ctx.translate(this.w / 2 + view.x, this.h / 2 + view.y);
      ctx.scale(view.k, view.k);

      const hover = this.hover;
      const near = hover ? this.adj.get(hover.id) : null;

      ctx.lineWidth = 1 / view.k;
      for (const [a, b] of this.links) {
        const lit = hover && (a === hover || b === hover);
        ctx.strokeStyle = lit ? COLORS.linkHover : COLORS.link;
        ctx.globalAlpha = hover && !lit ? 0.4 : 1;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }

      for (const n of this.nodes) {
        const resolved = this.meta.get(n.id).r;
        const dim = hover && n !== hover && !near.has(n.id);
        ctx.globalAlpha = dim ? 0.35 : 1;
        const isFocus = n.id === this.focus && this.mode !== 'global';
        const r = this.radius(n.id);
        ctx.fillStyle = isFocus ? COLORS.nodeFocus : resolved ? colorOf(n.id) : COLORS.nodeUnresolved;
        ctx.fillRect(n.x - r, n.y - r, r * 2, r * 2);
        ctx.strokeStyle = resolved ? COLORS.outline : COLORS.outlineUnresolved;
        ctx.strokeRect(n.x - r, n.y - r, r * 2, r * 2);
      }

      // Labels are drawn unscaled so they stay crisp and readable.
      ctx.restore();
      ctx.save();
      ctx.font = FONT;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const showAll = view.k >= this.labelZoom;
      for (const n of this.nodes) {
        const dim = hover && n !== hover && !near.has(n.id);
        if (!showAll && n !== hover && n.id !== this.focus) continue;
        const [sx, sy] = this.toScreen(n);
        if (sx < -80 || sx > this.w + 80 || sy < -20 || sy > this.h + 20) continue;
        const label = this._label(n);
        const top = Math.round(sy + this.radius(n.id) * view.k + 3);
        ctx.globalAlpha = dim ? 0.3 : 1;
        if (n === hover) {
          const w = Math.ceil(ctx.measureText(label).width) + 4;
          ctx.fillStyle = COLORS.selection;
          ctx.fillRect(Math.round(sx - w / 2), top - 1, w, 14);
          ctx.fillStyle = '#ffffff';
        } else {
          ctx.fillStyle = this.meta.get(n.id).r ? COLORS.label : COLORS.labelUnresolved;
        }
        ctx.fillText(label, Math.round(sx), top);
      }
      ctx.restore();
    }

    // The node under a screen point: its dot (with some slack) or its label.
    _nodeAt(sx, sy) {
      const [wx, wy] = this.toWorld(sx, sy);
      let best = null;
      let bestD = Infinity;
      for (const n of this.nodes) {
        const r = this.radius(n.id) + 8 / this.view.k;
        const d = (n.x - wx) ** 2 + (n.y - wy) ** 2;
        if (d < r * r && d < bestD) {
          best = n;
          bestD = d;
        }
      }
      if (best) return best;

      // Labels are drawn in screen space below each dot.
      const showAll = this.view.k >= this.labelZoom;
      this.ctx.save();
      this.ctx.font = FONT;
      for (const n of this.nodes) {
        if (!showAll && n !== this.hover && n.id !== this.focus) continue;
        const [nx, ny] = this.toScreen(n);
        const top = ny + this.radius(n.id) * this.view.k + 1;
        const half = this.ctx.measureText(this._label(n)).width / 2 + 3;
        if (sx >= nx - half && sx <= nx + half && sy >= top && sy <= top + 15) {
          best = n;
          break;
        }
      }
      this.ctx.restore();
      return best;
    }

    _label(n) {
      const full = this.meta.get(n.id).t;
      return n === this.hover || full.length <= 32 ? full : `${full.slice(0, 30).trimEnd()}…`;
    }

    _bindPointer() {
      const c = this.canvas;
      const pos = (e) => {
        const r = c.getBoundingClientRect();
        return [e.clientX - r.left, e.clientY - r.top];
      };

      c.addEventListener('pointerdown', (e) => {
        const [sx, sy] = pos(e);
        const node = this._nodeAt(sx, sy);
        c.setPointerCapture(e.pointerId);
        this.drag = { node, sx, sy, vx: this.view.x, vy: this.view.y, moved: false };
        if (node) {
          node.fixed = true;
          this.reheat(0.3);
        }
      });

      c.addEventListener('pointermove', (e) => {
        const [sx, sy] = pos(e);
        const d = this.drag;
        if (d) {
          if (Math.abs(sx - d.sx) + Math.abs(sy - d.sy) > 6) d.moved = true;
          if (d.node) {
            const [wx, wy] = this.toWorld(sx, sy);
            d.node.x = wx;
            d.node.y = wy;
            this.reheat(0.3);
          } else if (d.moved) {
            this._panTarget = null;
            this.view.x = d.vx + (sx - d.sx);
            this.view.y = d.vy + (sy - d.sy);
            this._draw();
          }
          return;
        }
        const hover = this._nodeAt(sx, sy);
        if (hover !== this.hover) {
          this.hover = hover;
          c.style.cursor = hover ? 'pointer' : 'default';
          this._draw();
        }
      });

      const end = (e) => {
        const d = this.drag;
        if (!d) return;
        this.drag = null;
        if (d.node) {
          d.node.fixed = false;
          if (!d.moved) {
            if (this.meta.get(d.node.id).r) this.onOpen(d.node.id);
            else this.onMissing(this.meta.get(d.node.id).t);
          }
        }
        this.reheat(0.1);
        if (e.pointerId !== undefined && c.hasPointerCapture(e.pointerId)) c.releasePointerCapture(e.pointerId);
      };
      c.addEventListener('pointerup', end);
      c.addEventListener('pointercancel', end);
      c.addEventListener('pointerleave', () => {
        if (!this.drag && this.hover) {
          this.hover = null;
          this._draw();
        }
      });

      c.addEventListener(
        'wheel',
        (e) => {
          e.preventDefault();
          const [sx, sy] = pos(e);
          const k0 = this.view.k;
          const k1 = Math.min(4, Math.max(0.2, k0 * Math.exp(-e.deltaY * 0.0015)));
          // Zoom around the cursor.
          const cx = sx - this.w / 2;
          const cy = sy - this.h / 2;
          this.view.x = cx - ((cx - this.view.x) * k1) / k0;
          this.view.y = cy - ((cy - this.view.y) * k1) / k0;
          this.view.k = k1;
          this._panTarget = null;
          this._draw();
        },
        { passive: false },
      );
    }
  }

  window.NotesGraph = NotesGraph;
})();
