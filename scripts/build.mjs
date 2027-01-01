// Builds the whole site into _site/. Every page is the same Windows 98
// desktop with one Notepad window already open:
//   /                 the landing note (HOME_NOTE)
//   /notes/<slug>     a note from notes/*.md (wikilinks, backlinks)
//   /now/             now.md
// plus graph.json for the graph window. Other windows are opened in place
// by theme/desktop.js, which fetches those same pages.
//
// Usage: node scripts/build.mjs

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import MarkdownIt from 'markdown-it';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, '_site');
const NOTES_DIR = path.join(ROOT, 'notes');
const ATTACH_DIR = path.join(ROOT, 'attachments');
const THEME_DIR = path.join(ROOT, 'theme');

// Only these top-level entries are published as-is. Everything else in the
// repo (inbox/, the vault's md sources, scripts...) never reaches the site.
const STATIC_ENTRIES = ['CNAME'];

const SITE_NAME = 'asiliskender';
const GITHUB_URL = 'https://github.com/asiliskender';
const NOW_FILE = path.join(ROOT, 'now.md');
const NOW_ID = ':now';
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
  // Links to this site itself open as windows on the desktop.
  const own = href.match(/^https?:\/\/(?:www\.)?asiliskender\.com(\/[^?#]*)?(#.*)?$/i);
  if (own) {
    const p = decodeURIComponent((own[1] || '/').replace(/\/+$/, '')) || '/';
    const hash = own[2] || '';
    const home = byKey.get(key(HOME_NOTE));
    const slug = p === '/now' ? NOW_ID : p === '/' ? home?.slug : notes.find((n) => `${BASE}/${n.slug}` === p)?.slug;
    if (slug) {
      token.attrSet('href', `${slug === NOW_ID ? '/now/' : slug === home?.slug ? '/' : `${BASE}/${slug}`}${hash}`);
      token.attrSet('data-slug', slug);
      token.attrJoin('class', 'internal-link');
      return defaultLinkOpen(tokens, idx, opts, env, self);
    }
  }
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

// ---------- the "now" page ----------

const nowDoc = (() => {
  if (!fs.existsSync(NOW_FILE)) return null;
  const { data, body } = splitFrontMatter(fs.readFileSync(NOW_FILE, 'utf8'));
  const { html } = renderNote({ body });
  return { id: NOW_ID, title: data.title || 'now', html, description: excerpt({ body }), backlinks: [] };
})();

const noteDoc = (note) => ({
  id: note.slug,
  title: note.title,
  html: note.html,
  description: excerpt(note),
  backlinks: backlinks.get(note.slug),
});

// ---------- pixel icons (16x16, drawn at 32px on the desktop) ----------

const PALETTE = {
  k: '#000000', w: '#ffffff', s: '#c0c0c0', g: '#808080', b: '#000080',
  B: '#0000ff', t: '#008080', G: '#008000', y: '#ffff00', R: '#ff0000',
  L: '#00a800',
};

function pixelSvg(rows) {
  let rects = '';
  rows.forEach((row, y) => {
    if (row.length !== 16) throw new Error(`Icon row ${y} is ${row.length} pixels wide: "${row}"`);
    for (let x = 0; x < 16; ) {
      const c = row[x];
      let end = x + 1;
      while (end < 16 && row[end] === c) end++;
      if (c !== '.') rects += `<rect x="${x}" y="${y}" width="${end - x}" height="1" fill="${PALETTE[c]}"/>`;
      x = end;
    }
  });
  return `<svg viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true">${rects}</svg>`;
}

const COMPUTER_PIXELS = [
    '................',
    '.kkkkkkkkkkkkkk.',
    '.kwwwwwwwwwwwgk.',
    '.kwkkkkkkkkkkgk.',
    '.kwkttttttttkgk.',
    '.kwktwttttttkgk.',
    '.kwkttttttttkgk.',
    '.kwkttttttttkgk.',
    '.kwkttttttttkgk.',
    '.kwkkkkkkkkkkgk.',
    '.kwssssssssGsgk.',
    '.kggggggggggggk.',
    '.kkkkkkkkkkkkkk.',
    '..kwssssssssgk..',
    '..kggggggggggk..',
    '..kkkkkkkkkkkk..',
];

// The favicon is the desktop's computer icon, as a PNG (scale x scale per pixel).
// With a background colour the transparent pixels are filled (home-screen icons).
function pixelPng(rows, scale, background) {
  const size = 16 * scale;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    const row = rows[Math.floor(y / scale)];
    for (let x = 0; x < size; x++) {
      const c = row[Math.floor(x / scale)];
      if (c === '.' && !background) continue;
      const hex = c === '.' ? background : PALETTE[c];
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = parseInt(hex.slice(1, 3), 16);
      raw[o + 1] = parseInt(hex.slice(3, 5), 16);
      raw[o + 2] = parseInt(hex.slice(5, 7), 16);
      raw[o + 3] = 255;
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const ICONS = {
  // The My Computer icon from the old sesrengi blog theme (32x32 picture).
  computer: `<svg viewBox="0 0 32 32" aria-hidden="true"><image href="/assets/my-computer.png?v=${ASSET_VERSION}" width="32" height="32" style="image-rendering:pixelated"/></svg>`,
  notepad: pixelSvg([
    '................',
    '...k.k.k.k.k....',
    '..kkkkkkkkkkk...',
    '..kBBBBBBBBBk...',
    '..kwwwwwwwwwkg..',
    '..kwggggggwwkg..',
    '..kwwwwwwwwwkg..',
    '..kwgggggggwkg..',
    '..kwwwwwwwwwkg..',
    '..kwggggggwwkg..',
    '..kwwwwwwwwwkg..',
    '..kwgggggwwwkg..',
    '..kwwwwwwwwwkg..',
    '..kkkkkkkkkkkg..',
    '...ggggggggggg..',
    '................',
  ]),
  dos: pixelSvg([
    '................',
    '.kkkkkkkkkkkkkk.',
    '.kbbbbbbbbbbbbk.',
    '.kssssssssssssk.',
    '.kskkkkkkkkkksk.',
    '.kskwkkkkkkkksk.',
    '.kskkwkkkkkkksk.',
    '.kskwkwwwkkkksk.',
    '.kskkkkkkkkkksk.',
    '.kskkkkkkkkkksk.',
    '.kskkkkkkkkkksk.',
    '.kskkkkkkkkkksk.',
    '.kssssssssssssk.',
    '.kkkkkkkkkkkkkk.',
    '................',
    '................',
  ]),
  windows: pixelSvg([
    '................',
    '....RRRR.LLLL...',
    '...RRRRR.LLLLL..',
    '...RRRRR.LLLLL..',
    '..RRRRR.LLLLL...',
    '..RRRRR.LLLLL...',
    '..RRRR..LLLL....',
    '................',
    '....BBBB.yyyy...',
    '...BBBBB.yyyyy..',
    '...BBBBB.yyyyy..',
    '..BBBBB.yyyyy...',
    '..BBBBB.yyyyy...',
    '..BBBB..yyyy....',
    '................',
    '................',
  ]),
  folder: pixelSvg([
    '................',
    '................',
    '.kkkkk..........',
    'kwyyyyk.........',
    'kyyyyyykkkkkkk..',
    'kyyyyyyyyyyyyyk.',
    'kyyyyyyyyyyyyyk.',
    'kyyyyyyyyyyyyyk.',
    'kyyyyyyyyyyyyyk.',
    'kyyyyyyyyyyyyyk.',
    'kyyyyyyyyyyyyyk.',
    'kyyyyyyyyyyyyyk.',
    'kkkkkkkkkkkkkkk.',
    '................',
    '................',
    '................',
  ]),
  error: pixelSvg([
    '.....kkkkkk.....',
    '...kkRRRRRRkk...',
    '..kRRRRRRRRRRk..',
    '.kRRRRRRRRRRRRk.',
    '.kRRwwRRRRwwRRk.',
    'kRRRwwwRRwwwRRRk',
    'kRRRRwwwwwwRRRRk',
    'kRRRRRwwwwRRRRRk',
    'kRRRRRwwwwRRRRRk',
    'kRRRRwwwwwwRRRRk',
    'kRRRwwwRRwwwRRRk',
    '.kRRwwRRRRwwRRk.',
    '.kRRRRRRRRRRRRk.',
    '..kRRRRRRRRRRk..',
    '...kkRRRRRRkk...',
    '.....kkkkkk.....',
  ]),
  dice: pixelSvg([
    '...kkkkkkkkkkkk.',
    '..ksssssssssskk.',
    '.ksssssssssskgk.',
    'kkkkkkkkkkkkggk.',
    'kwwwwwwwwwwkggk.',
    'kwRRwwwwRRwkggk.',
    'kwRRwwwwRRwkggk.',
    'kwwwwwwwwwwkggk.',
    'kwwwwRRwwwwkggk.',
    'kwwwwRRwwwwkggk.',
    'kwwwwwwwwwwkggk.',
    'kwRRwwwwRRwkggk.',
    'kwRRwwwwRRwkgk..',
    'kwwwwwwwwwwkk...',
    'kkkkkkkkkkkk....',
    '................',
  ]),
  paint: pixelSvg([
    '................',
    '......kkkk......',
    '....kkwwwwkk....',
    '...kwwwwwwwwk...',
    '..kwRRwwwyywwk..',
    '..kwRRwwwyywwk..',
    '.kwwwwwwwwwwwwk.',
    '.kwwBBwwwwwwwk..',
    '.kwwBBwwwwwwk...',
    '.kwwwwwwGGwk....',
    '..kwwwwwGGwk....',
    '...kwwwwwwk.....',
    '....kkkkkk......',
    '................',
    '................',
    '................',
  ]),
};

// ---------- page template ----------

const analyticsHead = `    <script async src="https://www.googletagmanager.com/gtm.js?id=GTM-W62BGTHX"></script>
    <script>
      window.dataLayer = window.dataLayer || [];
      function gtag(){dataLayer.push(arguments);}
      gtag('js', new Date());
    </script>`;

// Written the way you would type it into Notepad: a label and a plain list
// of the notes that link here.
function backlinksHtml(doc) {
  if (!doc.backlinks.length) return '';
  return `
<section class="backlinks">
  <p class="backlinks-heading">Links to this note:</p>
  <ul class="backlinks-list">
${doc.backlinks.map(({ note: b, context }) => `    <li><a class="internal-link" href="${BASE}/${b.slug}" data-slug="${b.slug}">${escapeHtml(b.title)}</a>${context && context !== doc.title ? `<span class="backlink-preview">${escapeHtml(context)}</span>` : ''}</li>`).join('\n')}
  </ul>
</section>`;
}

function docHtml(doc) {
  return `<article class="doc" data-id="${doc.id}" data-title="${escapeHtml(doc.title)}">
${doc.html}${backlinksHtml(doc)}
</article>`;
}

const CONTROLS = `<button type="button" data-action="minimize" aria-label="Minimize"></button><button type="button" data-action="maximize" aria-label="Maximize"></button>`;

// A Notepad window; without a doc it is the empty template desktop.js clones.
function notepadHtml(doc) {
  const attrs = doc ? ` is-initial" data-id="${doc.id}" data-title="${escapeHtml(doc.title)}" aria-label="${escapeHtml(doc.title)}` : '';
  return `<section class="window notepad${attrs}" role="region">
  <div class="title-bar"><span class="title-bar-icon">${ICONS.notepad}</span><span class="title-bar-text">${doc ? `${escapeHtml(doc.title)} - Notepad` : ''}</span><div class="title-bar-controls">${CONTROLS}<button type="button" data-action="close" aria-label="Close"></button></div></div>
  <div class="menu-bar"><div class="menu"><button type="button" class="menu-title" aria-haspopup="true" aria-expanded="false"><u>F</u>ile</button><ul class="menu-list" role="menu" hidden><li><button type="button" role="menuitem" data-menu="copy-link">Copy <u>L</u>ink</button></li><li class="menu-sep" role="separator"></li><li><button type="button" role="menuitem" data-menu="close"><u>C</u>lose</button></li></ul></div><span aria-hidden="true"><u>E</u>dit</span><span aria-hidden="true"><u>S</u>earch</span><span aria-hidden="true"><u>H</u>elp</span></div>
  <div class="window-body"><div class="window-scroll">${doc ? docHtml(doc) : ''}</div></div>
</section>`;
}

// Paint's toolbox, drawn as small SVGs. Only decoration: the graph itself
// is driven by the mouse, and the zoom tool's options switch local/global.
const PAINT_TOOLS = [
  ['Free-Form Select', '<path d="M8 1.5l2 4.5 4.5 1-3.5 3 1 4.5-4-2.5-4 2.5 1-4.5-3.5-3 4.5-1z" fill="none" stroke="#000" stroke-dasharray="1 1"/>'],
  ['Select', '<rect x="2.5" y="3.5" width="11" height="9" fill="none" stroke="#000" stroke-dasharray="1 1"/>'],
  ['Eraser', '<path d="M2.5 10.5l6-6 4 4-5 5h-3z" fill="#ffff80" stroke="#000"/>'],
  ['Fill With Color', '<path d="M3.5 8.5l5-5 5 5-5 5z" fill="#fff" stroke="#000"/><path d="M13 9v4" stroke="#0000ff" stroke-width="2"/>'],
  ['Pick Color', '<path d="M3 13l7-7" stroke="#000" stroke-width="2"/><path d="M9 4l3 3" stroke="#000" stroke-width="3"/>'],
  ['Magnifier', '<circle cx="6.5" cy="6.5" r="3.5" fill="#fff" stroke="#000"/><path d="M9.5 9.5l4 4" stroke="#000" stroke-width="2"/>'],
  ['Pencil', '<path d="M3 13l1-3 7-7 2 2-7 7z" fill="#ffff00" stroke="#000"/>'],
  ['Brush', '<path d="M12 2l2 2-6 6-2-2z" fill="#804000"/><path d="M4 10c2-1 3 0 3 2s-3 2-4 2c1-1 0-3 1-4z"/>'],
  ['Airbrush', '<rect x="4.5" y="6.5" width="5" height="7" fill="#808080" stroke="#000"/><path d="M7 2v4" stroke="#000"/><path d="M11 2h1v1h-1zM13 4h1v1h-1zM12 6h1v1h-1z"/>'],
  ['Text', '<text x="8" y="13" text-anchor="middle" font-family="Times New Roman,serif" font-weight="bold" font-size="13">A</text>'],
  ['Line', '<path d="M3 13L13 3" stroke="#000"/>'],
  ['Curve', '<path d="M3 12c3-10 7 6 10-8" fill="none" stroke="#000"/>'],
  ['Rectangle', '<rect x="2.5" y="4.5" width="11" height="8" fill="none" stroke="#000"/>'],
  ['Polygon', '<path d="M3.5 12.5l2-9h7l-3 4 3 5z" fill="none" stroke="#000"/>'],
  ['Ellipse', '<ellipse cx="8" cy="8.5" rx="5.5" ry="4" fill="none" stroke="#000"/>'],
  ['Rounded Rectangle', '<rect x="2.5" y="4.5" width="11" height="8" rx="2.5" fill="none" stroke="#000"/>'],
];

// The 28 colours of the Windows 98 Paint palette.
const PAINT_PALETTE = [
  '#000000', '#808080', '#800000', '#808000', '#008000', '#008080', '#000080',
  '#800080', '#808040', '#004040', '#0080ff', '#004080', '#8000ff', '#804000',
  '#ffffff', '#c0c0c0', '#ff0000', '#ffff00', '#00ff00', '#00ffff', '#0000ff',
  '#ff00ff', '#ffff80', '#00ff80', '#80ffff', '#8080ff', '#ff0080', '#ff8040',
];

const paintToolsHtml = PAINT_TOOLS.map(
  ([name, svg]) => `<span class="paint-tool${name === 'Magnifier' ? ' is-on' : ''}" title="${name}"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">${svg}</svg></span>`,
).join('');

const paintPaletteHtml = [0, 1]
  .map((row) => PAINT_PALETTE.filter((_, i) => (i < 14) === (row === 0)))
  .flat()
  .map((c) => `<span style="background:${c}"></span>`)
  .join('');

const graphWindowHtml = `<section class="window graph-window is-initial" role="region" aria-label="Graph">
  <div class="title-bar"><span class="title-bar-icon">${ICONS.paint}</span><span class="title-bar-text">graph - Paint</span><div class="title-bar-controls">${CONTROLS}<button type="button" data-action="close" aria-label="Close"></button></div></div>
  <div class="menu-bar" aria-hidden="true"><span><u>F</u>ile</span><span><u>E</u>dit</span><span><u>V</u>iew</span><span><u>I</u>mage</span><span><u>O</u>ptions</span><span><u>H</u>elp</span></div>
  <div class="paint-main">
    <div class="paint-tools">
      <div class="paint-toolbox" aria-hidden="true">${paintToolsHtml}</div>
      <div class="paint-options" role="group" aria-label="Graph"><button type="button" data-graph-mode="local" aria-pressed="true">Local</button><button type="button" data-graph-mode="global" aria-pressed="false">Global</button></div>
    </div>
    <div class="paint-workspace">
      <div class="paint-canvas"><canvas class="graph-canvas" aria-label="Graph of links between notes"></canvas><span class="paint-handle is-right"></span><span class="paint-handle is-bottom"></span><span class="paint-handle is-corner"></span></div>
    </div>
  </div>
  <div class="paint-palette" aria-hidden="true"><span class="paint-current"><i class="is-fg"></i><i class="is-bg"></i></span><span class="paint-swatches">${paintPaletteHtml}</span></div>
  <div class="status-bar">For Help, click Help Topics on the Help Menu.</div>
</section>`;

// The taskbar along the bottom and its Start menu. The menu lists every
// note, so it is also the way to browse all of them.
function taskbarHtml(homeSlug) {
  const byTitle = [...notes].sort((x, y) => x.title.localeCompare(y.title, 'en', { sensitivity: 'base' }));
  const noteItems = byTitle
    .map((n) => `<li><a href="${BASE}/${n.slug}" data-open="${n.slug}" role="menuitem">${ICONS.notepad}<span>${escapeHtml(n.title)}</span></a></li>`)
    .join('');
  return `<div class="start-menu" id="start-menu" hidden>
    <div class="start-banner" aria-hidden="true"><span>${SITE_NAME}.com</span></div>
    <ul class="start-items" role="menu" aria-label="Start">
      <li><a href="/" data-open="${homeSlug}" role="menuitem">${ICONS.computer}<span>onur</span></a></li>
      ${nowDoc ? `<li><a href="/now/" data-open="${NOW_ID}" role="menuitem">${ICONS.notepad}<span>now</span></a></li>` : ''}
      <li class="has-sub"><button type="button" role="menuitem" aria-haspopup="true" aria-expanded="false">${ICONS.folder}<span>Notes</span><span class="start-arrow" aria-hidden="true"></span></button>
        <ul class="start-sub" role="menu" aria-label="Notes">${noteItems}</ul>
      </li>
      <li class="start-sep" role="separator"></li>
      <li><a href="${GITHUB_URL}" target="_blank" rel="noopener" role="menuitem">${ICONS.dos}<span>github</span></a></li>
    </ul>
  </div>
  <footer class="taskbar">
    <button type="button" class="start-button" aria-haspopup="true" aria-expanded="false" aria-controls="start-menu">${ICONS.windows}<span>Start</span></button>
    <span class="taskbar-sep" aria-hidden="true"></span>
    <div class="taskbar-tasks" role="toolbar" aria-label="Open windows"></div>
    <div class="taskbar-tray"><time class="taskbar-clock"></time></div>
  </footer>`;
}

// The Win98 message box for an address with nothing behind it.
const notFoundHtml = `<section class="window dialog is-active" role="alertdialog" aria-labelledby="error-title" aria-describedby="error-text">
  <div class="title-bar"><span class="title-bar-text" id="error-title">${SITE_NAME}</span><div class="title-bar-controls"><a class="title-bar-close" href="/" aria-label="Close"></a></div></div>
  <div class="dialog-body">${ICONS.error}<p id="error-text">Cannot find '<span class="error-path">this page</span>'. Make sure the path or Internet address is correct.</p></div>
  <div class="dialog-buttons"><a class="btn" href="/">OK</a></div>
</section>
<script>document.querySelector('.error-path').textContent = location.href;</script>`;

// Every page is the same desktop. `doc` is the note shown first; without one
// (the 404 page) the desktop shows `windows` instead.
function pageHtml(doc, homeSlug, { windows, title: pageTitle } = {}) {
  const isHome = doc && doc.id === homeSlug;
  const title = pageTitle || (isHome ? SITE_NAME : `${doc.title} - ${SITE_NAME}`);
  return `<!DOCTYPE html>
<html lang="en">
<head>
${analyticsHead}
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${escapeHtml(title)}</title>
${doc ? `    <meta name="description" content="${escapeHtml(doc.description)}">
    <meta property="og:title" content="${escapeHtml(doc.title)}">
    <meta property="og:site_name" content="${SITE_NAME}">` : '    <meta name="robots" content="noindex">'}
    <link rel="icon" type="image/png" sizes="32x32" href="/favicon.png">
    <link rel="apple-touch-icon" href="/apple-touch-icon.png">
    <script>document.documentElement.classList.add('js');</script>
    <link rel="stylesheet" href="/assets/desktop.css?v=${ASSET_VERSION}">
${doc ? `    <script src="/assets/graph.js?v=${ASSET_VERSION}" defer></script>\n` : ''}    <script src="/assets/desktop.js?v=${ASSET_VERSION}" defer></script>
</head>
<body>
  <div class="desktop" data-base="${BASE}" data-home="${homeSlug}" data-graph="/assets/graph.json?v=${ASSET_VERSION}" data-site-name="${SITE_NAME}">
    <nav class="desktop-icons" aria-label="Desktop">
      <a class="desktop-icon" href="/" data-open="${homeSlug}">${ICONS.computer}<span class="desktop-icon-label">onur</span></a>
      ${nowDoc ? `<a class="desktop-icon" href="/now/" data-open="${NOW_ID}">${ICONS.notepad}<span class="desktop-icon-label">now</span></a>` : ''}
      <a class="desktop-icon" href="${GITHUB_URL}" target="_blank" rel="noopener">${ICONS.dos}<span class="desktop-icon-label">github</span></a>
      ${doc ? `<button type="button" class="desktop-icon is-graph" data-open=":graph">${ICONS.paint}<span class="desktop-icon-label">graph</span></button>` : ''}
      <button type="button" class="desktop-icon" data-open=":random" aria-label="Open a random note">${ICONS.dice}<span class="desktop-icon-label">random</span></button>
    </nav>
    <div class="windows">
${doc ? `${notepadHtml(doc)}\n${doc.id === NOW_ID ? graphWindowHtml.replace('graph-window is-initial', 'graph-window is-initial is-minimized') : graphWindowHtml}` : windows}
    </div>
  </div>
  ${taskbarHtml(homeSlug)}
  <template id="tpl-notepad">${notepadHtml(null)}</template>
</body>
</html>
`;
}

const redirectHtml = (to) => `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <title>${SITE_NAME}</title>
    <meta http-equiv="refresh" content="0; url=${to}">
    <link rel="canonical" href="${to}">
    <script>location.replace(${JSON.stringify(to)} + location.search + location.hash);</script>
</head>
<body><a href="${to}">${SITE_NAME}</a></body>
</html>
`;

// ---------- write output ----------

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'notes'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'assets'), { recursive: true });

for (const entry of STATIC_ENTRIES) {
  const src = path.join(ROOT, entry);
  if (fs.existsSync(src)) copyRecursive(src, path.join(OUT, entry));
}

const home = byKey.get(key(HOME_NOTE)) || notes[0];
const homeSlug = home ? home.slug : '';

for (const note of notes) {
  fs.writeFileSync(path.join(OUT, 'notes', `${note.slug}.html`), pageHtml(noteDoc(note), homeSlug));
}
if (home) fs.writeFileSync(path.join(OUT, 'index.html'), pageHtml(noteDoc(home), homeSlug));
if (nowDoc) {
  fs.mkdirSync(path.join(OUT, 'now'), { recursive: true });
  fs.writeFileSync(path.join(OUT, 'now', 'index.html'), pageHtml(nowDoc, homeSlug));
}
fs.writeFileSync(path.join(OUT, 'notes', 'index.html'), redirectHtml('/'));
fs.writeFileSync(path.join(OUT, '404.html'), pageHtml(null, homeSlug, { windows: notFoundHtml, title: `Cannot find page - ${SITE_NAME}` }));

for (const name of fs.readdirSync(THEME_DIR)) {
  copyRecursive(path.join(THEME_DIR, name), path.join(OUT, 'assets', name));
}
fs.writeFileSync(path.join(OUT, 'assets', 'graph.json'), JSON.stringify(graph));
fs.writeFileSync(path.join(OUT, 'favicon.png'), pixelPng(COMPUTER_PIXELS, 2));
fs.writeFileSync(path.join(OUT, 'apple-touch-icon.png'), pixelPng(COMPUTER_PIXELS, 12, '#008080'));

if (fs.existsSync(ATTACH_DIR)) copyRecursive(ATTACH_DIR, path.join(OUT, 'notes', 'attachments'));

console.log(
  `Built ${notes.length} notes${nowDoc ? ' + now' : ''} (${unresolved.size} unresolved links, ${graph.links.length} edges, ${attachments.size} attachments) -> ${path.relative(ROOT, OUT)}/`,
);
