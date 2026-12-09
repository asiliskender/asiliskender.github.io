// Builds the whole site into _site/:
//   - copies the hand-written pages (home, now, ...) listed in STATIC_ENTRIES
//   - compiles notes/*.md into /notes/<slug>.html pages with wikilinks,
//     backlinks and a graph.json used by the interactive graph.
//
// Usage: node scripts/build.mjs

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import MarkdownIt from 'markdown-it';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, '_site');
const NOTES_DIR = path.join(ROOT, 'notes');
const ATTACH_DIR = path.join(ROOT, 'attachments');
const THEME_DIR = path.join(ROOT, 'theme');

// Only these top-level entries are published as-is. Everything else in the
// repo (inbox/, the vault's md sources, scripts...) never reaches the site.
const STATIC_ENTRIES = ['index.html', 'style.css', 'script.js', 'favicon.png', 'CNAME', 'now'];

const SITE_NAME = 'notes.asiliskender';
const HOME_NOTE = 'welcome';
const BASE = '/notes';
const ASSET_VERSION = Date.now().toString(36);

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.avif', '.bmp']);

// ---------- helpers ----------

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const key = (name) => name.normalize('NFC').trim().toLowerCase();

// "what is in my mind" -> "what+is+in+my+mind" (same shape as Obsidian Publish URLs).
// Characters that are awkward in file names / URLs are dropped.
function slugify(name) {
  return name
    .normalize('NFC')
    .replace(/ı/g, 'i').replace(/İ/g, 'I')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .trim()
    .replace(/\s+/g, '+')
    .replace(/[^A-Za-z0-9+\-_.]/g, '')
    .replace(/\++/g, '+')
    .replace(/^[+.]+|[+.]+$/g, '') || 'note';
}

const headingId = (text) =>
  text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-');

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    if (d.name.startsWith('.')) return [];
    const p = path.join(dir, d.name);
    return d.isDirectory() ? walk(p) : [p];
  });
}

function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const name of fs.readdirSync(src)) {
      if (name === '.DS_Store') continue;
      copyRecursive(path.join(src, name), path.join(dest, name));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

// Minimal front matter: only flat "key: value" pairs are needed (publish, title).
function splitFrontMatter(src) {
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { data: {}, body: src };
  const data = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (kv) data[kv[1].toLowerCase()] = kv[2].replace(/^["']|["']$/g, '').trim();
  }
  return { data, body: src.slice(m[0].length) };
}

// ---------- collect notes & attachments ----------

const notes = []; // { name, slug, file, body }
const byKey = new Map();
const usedSlugs = new Set();

for (const file of walk(NOTES_DIR).filter((f) => f.endsWith('.md')).sort()) {
  const name = path.basename(file, '.md');
  const { data, body } = splitFrontMatter(fs.readFileSync(file, 'utf8'));
  if (String(data.publish).toLowerCase() === 'false') continue;
  let slug = slugify(name);
  for (let i = 2; usedSlugs.has(slug.toLowerCase()); i++) slug = `${slugify(name)}-${i}`;
  usedSlugs.add(slug.toLowerCase());
  const note = { name, title: data.title || name, slug, file, body };
  notes.push(note);
  byKey.set(key(name), note);
}

const attachments = new Map(); // basename (lowercase) -> relative path inside attachments/
for (const file of walk(ATTACH_DIR)) {
  attachments.set(key(path.basename(file)), path.relative(ATTACH_DIR, file));
}
const attachmentUrl = (rel) => `${BASE}/attachments/${rel.split(path.sep).map(encodeURIComponent).join('/')}`;

// Unresolved targets get a stable pseudo-slug so the graph can show them.
const unresolved = new Map(); // key -> { name, slug }
function resolveTarget(rawTarget) {
  const target = rawTarget.replace(/\.md$/i, '').split('/').pop();
  const note = byKey.get(key(target));
  if (note) return { note };
  const k = key(target);
  if (!unresolved.has(k)) unresolved.set(k, { name: target.trim(), slug: slugify(target) });
  return { missing: unresolved.get(k) };
}

// ---------- markdown ----------

const md = new MarkdownIt({ html: true, linkify: true, breaks: true, typographer: false });

// [[target#heading|alias]] and ![[embed]]
md.inline.ruler.before('link', 'wikilink', (state, silent) => {
  const { src, pos } = state;
  const embed = src.charCodeAt(pos) === 0x21; // "!"
  const start = embed ? pos + 1 : pos;
  if (!src.startsWith('[[', start)) return false;
  const end = src.indexOf(']]', start + 2);
  if (end < 0) return false;
  const inner = src.slice(start + 2, end);
  if (!inner.trim() || inner.includes('\n')) return false;
  if (!silent) {
    const token = state.push('wikilink', '', 0);
    token.meta = { inner, embed };
  }
  state.pos = end + 2;
  return true;
});

function internalLinkHtml(rawTarget, label, env) {
  const [target, heading] = rawTarget.split('#');
  const text = escapeHtml(label ?? (target || heading));
  if (!target.trim() && heading) {
    return `<a class="internal-link" href="#${escapeHtml(headingId(heading))}">${text}</a>`;
  }
  const { note, missing } = resolveTarget(target);
  if (note) {
    env.links.add(note.slug);
    const hash = heading ? `#${escapeHtml(headingId(heading))}` : '';
    return `<a class="internal-link" href="${BASE}/${note.slug}${hash}" data-slug="${note.slug}">${text}</a>`;
  }
  env.links.add(`?${missing.slug}`);
  return `<a class="internal-link is-unresolved" href="${BASE}/${missing.slug}" data-unresolved="${escapeHtml(missing.name)}">${text}</a>`;
}

md.renderer.rules.wikilink = (tokens, idx, _opts, env) => {
  const { inner, embed } = tokens[idx].meta;
  const pipe = inner.indexOf('|');
  const target = (pipe >= 0 ? inner.slice(0, pipe) : inner).trim();
  const label = pipe >= 0 ? inner.slice(pipe + 1).trim() : undefined;

  if (embed) {
    const ext = path.extname(target).toLowerCase();
    const rel = attachments.get(key(path.basename(target)));
    if (IMAGE_EXT.has(ext) && rel) {
      const size = label && /^\d+(x\d+)?$/.test(label) ? label.split('x') : null;
      const dims = size ? ` width="${size[0]}"${size[1] ? ` height="${size[1]}"` : ''}` : '';
      const alt = size ? path.basename(target, ext) : label ?? path.basename(target, ext);
      return `<img class="internal-embed" src="${attachmentUrl(rel)}" alt="${escapeHtml(alt)}"${dims} loading="lazy">`;
    }
    if (rel) return `<a class="internal-link" href="${attachmentUrl(rel)}" target="_blank" rel="noopener">${escapeHtml(label ?? target)}</a>`;
  }
  return internalLinkHtml(target, label, env);
};

// Markdown links: external -> new tab with icon; relative .md links -> internal notes.
const defaultLinkOpen = md.renderer.rules.link_open || ((t, i, o, e, s) => s.renderToken(t, i, o));
md.renderer.rules.link_open = (tokens, idx, opts, env, self) => {
  const token = tokens[idx];
  const href = token.attrGet('href') || '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith('mailto:')) {
    token.attrJoin('class', 'external-link');
    token.attrSet('target', '_blank');
    token.attrSet('rel', 'noopener');
  } else if (href && !href.startsWith('#') && !href.startsWith('/')) {
    const decoded = decodeURIComponent(href.replace(/\+/g, ' '));
    const [target, heading] = decoded.split('#');
    const { note, missing } = resolveTarget(target);
    if (note) {
      env.links.add(note.slug);
      token.attrSet('href', `${BASE}/${note.slug}${heading ? `#${headingId(heading)}` : ''}`);
      token.attrSet('data-slug', note.slug);
      token.attrJoin('class', 'internal-link');
    } else if (!path.extname(target) || /\.md$/i.test(target)) {
      env.links.add(`?${missing.slug}`);
      token.attrSet('href', `${BASE}/${missing.slug}`);
      token.attrSet('data-unresolved', missing.name);
      token.attrJoin('class', 'internal-link is-unresolved');
    }
  }
  return defaultLinkOpen(tokens, idx, opts, env, self);
};

// Relative image paths point into attachments/.
const defaultImage = md.renderer.rules.image;
md.renderer.rules.image = (tokens, idx, opts, env, self) => {
  const token = tokens[idx];
  const src = token.attrGet('src') || '';
  if (!/^[a-z][a-z0-9+.-]*:/i.test(src) && !src.startsWith('/')) {
    const rel = attachments.get(key(path.basename(decodeURIComponent(src))));
    if (rel) token.attrSet('src', attachmentUrl(rel));
  }
  token.attrSet('loading', 'lazy');
  return defaultImage(tokens, idx, opts, env, self);
};

// Heading ids so [[note#heading]] can jump.
md.core.ruler.push('heading_ids', (state) => {
  state.tokens.forEach((t, i) => {
    if (t.type === 'heading_open') t.attrSet('id', headingId(state.tokens[i + 1].content));
  });
});

function renderNote(note) {
  const body = note.body
    .replace(/%%[\s\S]*?%%/g, '') // Obsidian comments
    .replace(/==([^=\n]+)==/g, '<mark>$1</mark>'); // highlights
  const env = { links: new Set() };
  const html = md.render(body, env);
  return { html, links: env.links };
}

// ---------- render all notes, compute backlinks + graph ----------

for (const note of notes) Object.assign(note, renderNote(note));

function excerpt(note) {
  const text = note.body
    .replace(/!?\[\[([^\]|]+)\|?([^\]]*)\]\]/g, (_, a, b) => b || a)
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#*_>`~=-]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
}

// Plain text of a markdown line, used for previews.
function plainText(line) {
  return line
    .replace(/%%[\s\S]*?%%/g, '')
    .replace(/!?\[\[([^\]|]+)\|?([^\]]*)\]\]/g, (_, a, b) => b || a.split('#')[0])
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:[-*+]|\d+[.)]|>|#{1,6})\s+/, '')
    .replace(/[*_`~]|==/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// For each (source, target) pair, the line of the source that mentions the
// target: shown under the source's title in the target's backlinks.
function linkContexts(note) {
  const contexts = new Map();
  for (const line of note.body.split(/\r?\n/)) {
    const mentions = [
      ...[...line.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g)].map((m) => [m[1], m[2] || m[1]]),
      ...[...line.matchAll(/\[([^\]]*)\]\(([^)#]+\.md)[^)]*\)/gi)].map((m) => [decodeURIComponent(m[2]), m[1]]),
    ];
    if (!mentions.length) continue;
    const plain = plainText(line);
    for (const [t, label] of mentions) {
      const target = byKey.get(key(t.replace(/\.md$/i, '').split('/').pop()));
      if (target && !contexts.has(target.slug)) contexts.set(target.slug, around(plain, label.trim()));
    }
  }
  return contexts;
}

// A window of text around the first occurrence of `needle`, cut at word boundaries.
function around(text, needle, before = 70, after = 150) {
  const i = Math.max(0, text.indexOf(needle));
  let start = Math.max(0, i - before);
  let end = Math.min(text.length, i + needle.length + after);
  if (start > 0) start = text.indexOf(' ', start) + 1 || start;
  if (end < text.length) end = text.lastIndexOf(' ', end) > i ? text.lastIndexOf(' ', end) : end;
  return `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`;
}

const backlinks = new Map(notes.map((n) => [n.slug, []]));
for (const note of notes) {
  const contexts = linkContexts(note);
  for (const target of note.links) {
    if (target !== note.slug && backlinks.has(target)) {
      backlinks.get(target).push({ note, context: contexts.get(target) || excerpt(note) });
    }
  }
}

const graph = {
  nodes: [
    ...notes.map((n) => ({ id: n.slug, t: n.title, r: 1 })),
    ...[...unresolved.values()].map((u) => ({ id: `?${u.slug}`, t: u.name, r: 0 })),
  ],
  links: notes.flatMap((n) => [...n.links].filter((t) => t !== n.slug).map((t) => [n.slug, t])),
};

// ---------- page template ----------

const analyticsHead = `    <script async src="https://www.googletagmanager.com/gtm.js?id=GTM-W62BGTHX"></script>
    <script>
      window.dataLayer = window.dataLayer || [];
      function gtag(){dataLayer.push(arguments);}
      gtag('js', new Date());
    </script>`;

function paneHtml(note) {
  const bl = backlinks.get(note.slug);
  const backlinksHtml = bl.length
    ? `
          <footer class="note-footer">
            <h3 class="backlinks-heading">Links to this note</h3>
            <div class="backlinks">
${bl.map(({ note: b, context }) => `              <a class="backlink internal-link" href="${BASE}/${b.slug}" data-slug="${b.slug}"><p class="backlink-title">${escapeHtml(b.title)}</p><p class="backlink-preview">${escapeHtml(context)}</p></a>`).join('\n')}
            </div>
          </footer>`
    : '';
  // The landing note ends with the same "← back" link as the now page.
  const backHtml = note.slug === slugify(HOME_NOTE)
    ? `
          <nav class="back-nav"><a href="/">← back</a></nav>`
    : '';
  return `<article class="pane" data-slug="${note.slug}" data-title="${escapeHtml(note.title)}">
      <div class="pane-spine" aria-hidden="true">${escapeHtml(note.title)}</div>
      <div class="pane-scroll">
        <div class="pane-content">
          <div class="note">
            <h1 class="note-title">${escapeHtml(note.title)}</h1>
${note.html}          </div>${backHtml}${backlinksHtml}
        </div>
      </div>
    </article>`;
}

function pageHtml(note) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
${analyticsHead}
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${escapeHtml(note.title)} - ${SITE_NAME}</title>
    <meta name="description" content="${escapeHtml(excerpt(note))}">
    <meta property="og:title" content="${escapeHtml(note.title)}">
    <meta property="og:site_name" content="${SITE_NAME}">
    <link rel="icon" type="image/png" href="/favicon.png">
    <link rel="stylesheet" href="${BASE}/_assets/notes.css?v=${ASSET_VERSION}">
    <script src="${BASE}/_assets/graph.js?v=${ASSET_VERSION}" defer></script>
    <script src="${BASE}/_assets/notes.js?v=${ASSET_VERSION}" defer></script>
    <script src="/script.js?v=${ASSET_VERSION}" defer></script>
</head>
<body>
  <div class="site" data-base="${BASE}" data-graph="${BASE}/_assets/graph.json?v=${ASSET_VERSION}" data-site-name="${SITE_NAME}">
      <header class="site-header">
        <a class="site-title" href="${BASE}/${HOME_NOTE}">notes.<span class="scramble">asiliskender</span></a>
      </header>
    <div class="site-body">
      <div class="stack">
        <div class="stack-inner">
    ${paneHtml(note)}
        </div>
      </div>
      <aside class="site-right">
        <section class="graph-card">
          <h3 class="graph-heading">Graph</h3>
          <div class="graph-box">
            <canvas class="graph-canvas" aria-label="Graph of links around this note"></canvas>
            <div class="graph-controls">
              <button class="graph-btn" type="button" data-graph-action="global" aria-label="Global graph" title="Global graph">
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M8.2 7.2 10.8 15.8"/><path d="M15.8 7.2 13.2 15.8"/></svg>
              </button>
              <button class="graph-btn" type="button" data-graph-action="expand" aria-label="Expand graph" title="Expand">
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/></svg>
              </button>
            </div>
          </div>
        </section>
      </aside>
    </div>
  </div>
</body>
</html>
`;
}

const redirectHtml = (to) => `<!DOCTYPE html>
<html lang="en">
<head>
${analyticsHead}
    <meta charset="UTF-8">
    <title>${SITE_NAME}</title>
    <meta http-equiv="refresh" content="0; url=${to}">
    <link rel="canonical" href="${to}">
    <script>location.replace(${JSON.stringify(to)} + location.hash);</script>
</head>
<body><a href="${to}">${SITE_NAME}</a></body>
</html>
`;

// ---------- write output ----------

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'notes', '_assets'), { recursive: true });

for (const entry of STATIC_ENTRIES) {
  const src = path.join(ROOT, entry);
  if (fs.existsSync(src)) copyRecursive(src, path.join(OUT, entry));
}

// The CDN caches script.js / style.css for hours, so the hand-written pages
// get a content hash on those references: a changed file is a new URL.
const fileHash = (file) => crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex').slice(0, 8);
const versioned = ['script.js', 'style.css'].filter((f) => fs.existsSync(path.join(ROOT, f)));
for (const file of walk(OUT).filter((f) => f.endsWith('.html'))) {
  let html = fs.readFileSync(file, 'utf8');
  for (const name of versioned) {
    const re = new RegExp(`((?:href|src)="(?:\\.\\./|/)?${name.replace('.', '\\.')})(?:\\?v=[^"]*)?"`, 'g');
    html = html.replace(re, `$1?v=${fileHash(path.join(ROOT, name))}"`);
  }
  fs.writeFileSync(file, html);
}

for (const note of notes) {
  fs.writeFileSync(path.join(OUT, 'notes', `${note.slug}.html`), pageHtml(note));
}

const home = byKey.get(key(HOME_NOTE));
fs.writeFileSync(path.join(OUT, 'notes', 'index.html'), redirectHtml(`${BASE}/${home ? home.slug : notes[0]?.slug ?? ''}`));

for (const name of fs.readdirSync(THEME_DIR)) {
  copyRecursive(path.join(THEME_DIR, name), path.join(OUT, 'notes', '_assets', name));
}
fs.writeFileSync(path.join(OUT, 'notes', '_assets', 'graph.json'), JSON.stringify(graph));

if (fs.existsSync(ATTACH_DIR)) copyRecursive(ATTACH_DIR, path.join(OUT, 'notes', 'attachments'));

console.log(
  `Built ${notes.length} notes (${unresolved.size} unresolved links, ${graph.links.length} edges, ${attachments.size} attachments) -> ${path.relative(ROOT, OUT)}/`,
);
