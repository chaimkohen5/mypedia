#!/usr/bin/env node
// Static site generator for the encyclopedia (read-only GitHub Pages mirror).
// No dependencies. Article HTML depends only on the article file + template,
// so unchanged articles are served from a content-hash render cache.
// Wiki-link existence/summaries are resolved client-side against sharded
// manifest files, so a newly created article lights up links in old pages
// without re-rendering them.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(SITE_DIR, '..');
const CONTENT = join(ROOT, 'content', 'articles');
const DIST = join(ROOT, 'dist');
const CACHE = join(ROOT, '.cache', 'render');
const MANIFEST_SHARDS = 32;
const SEARCH_SHARDS = 16;

const sha = (s) => createHash('sha256').update(s).digest('hex');
// FNV-1a over UTF-16 code units; app.js implements the identical function.
export function fnv(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function parseArticle(raw, file) {
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) throw new Error(`Missing frontmatter: ${file}`);
  const meta = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i < 0) continue;
    const key = line.slice(0, i).trim();
    const val = line.slice(i + 1).trim();
    try { meta[key] = JSON.parse(val); } catch { meta[key] = val; }
  }
  return { ...meta, body: m[2].replace(/\s+$/, ''), raw, file };
}

// --- Markdown subset renderer (headings, lists, bold/italic/code, links, wiki-links) ---
function inline(text) {
  let s = esc(text);
  // Wiki links first: [[target]] or [[target|display]] -> unresolved span.
  s = s.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, display) =>
    `<span class="wl" data-target="${esc(target.trim())}">${esc((display || target).trim())}</span>`);
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  s = s.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" rel="noopener">$1</a>');
  return s;
}

function renderMarkdown(body) {
  const lines = body.split('\n');
  const out = [];
  let para = [];
  let list = null; // {tag, items}
  const flushPara = () => { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; } };
  const flushList = () => {
    if (list) { out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`); list = null; }
  };
  for (const line of lines) {
    const t = line.trim();
    const h = t.match(/^(#{2,4})\s+(.*)$/);
    const ul = t.match(/^[-*]\s+(.*)$/);
    const ol = t.match(/^\d+[.)]\s+(.*)$/);
    if (h) { flushPara(); flushList(); const lvl = h[1].length; out.push(`<h${lvl}>${inline(h[2])}</h${lvl}>`); }
    else if (ul) { flushPara(); if (!list || list.tag !== 'ul') { flushList(); list = { tag: 'ul', items: [] }; } list.items.push(ul[1]); }
    else if (ol) { flushPara(); if (!list || list.tag !== 'ol') { flushList(); list = { tag: 'ol', items: [] }; } list.items.push(ol[1]); }
    else if (t === '') { flushPara(); flushList(); }
    else if (t.startsWith('> ')) { flushPara(); flushList(); out.push(`<blockquote>${inline(t.slice(2))}</blockquote>`); }
    else { flushList(); para.push(t); }
  }
  flushPara(); flushList();
  return out.join('\n');
}

const plainText = (body) => body.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, a, b) => b || a)
  .replace(/[#>*`]/g, '').replace(/\s+/g, ' ').trim();

function layout({ title, base, content, description }) {
  return `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} — אינציקלופדיה</title>
${description ? `<meta name="description" content="${esc(description)}">` : ''}
<link rel="stylesheet" href="${base}assets/style.css">
</head>
<body data-base="${base}">
<header class="topbar">
  <a class="brand" href="${base}index.html">אינציקלופדיה</a>
  <nav>
    <a href="${base}index.html">דף הבית</a>
    <a href="${base}all.html">מפתח ערכים</a>
    <a href="${base}recent.html">שינויים אחרונים</a>
    <a href="${base}search.html">חיפוש</a>
  </nav>
  <form class="topsearch" action="${base}search.html" method="get" role="search">
    <input type="search" name="q" placeholder="חיפוש באינציקלופדיה" aria-label="חיפוש באינציקלופדיה">
  </form>
</header>
<main>
${content}
</main>
<footer>אינציקלופדיה עברית לקריאה בלבד · העריכה נעשית במרחב המקור</footer>
<div id="wl-pop" class="wl-pop" hidden role="tooltip"></div>
<script src="${base}assets/app.js" defer></script>
</body>
</html>
`;
}

function articlePage(a) {
  const content = `<article>
<h1>${esc(a.title)}</h1>
<p class="meta">${esc(a.group || '')}${a.updated ? ` · עודכן ${esc(String(a.updated).slice(0, 10))}` : ''}</p>
${a.summary ? `<p class="summary">${esc(a.summary)}</p>` : ''}
${renderMarkdown(a.body)}
</article>`;
  return layout({ title: a.title, base: '../', content, description: a.summary });
}

// --- Load articles ---
const files = readdirSync(CONTENT).filter((f) => f.endsWith('.md')).sort();
const articles = files.map((f) => parseArticle(readFileSync(join(CONTENT, f), 'utf8'), f));
const byTitle = new Map();
for (const a of articles) {
  if (!a.title || !a.slug) throw new Error(`Article missing title/slug: ${a.file}`);
  if (byTitle.has(a.title)) throw new Error(`Duplicate title: ${a.title}`);
  byTitle.set(a.title, a);
}
articles.sort((x, y) => x.title.localeCompare(y.title, 'he'));

mkdirSync(join(DIST, 'a'), { recursive: true });
mkdirSync(join(DIST, 'data'), { recursive: true });
mkdirSync(join(DIST, 'assets'), { recursive: true });
mkdirSync(join(DIST, 'groups'), { recursive: true });
mkdirSync(CACHE, { recursive: true });

const templateHash = sha(readFileSync(join(SITE_DIR, 'build.mjs'), 'utf8')
  + readFileSync(join(SITE_DIR, 'assets', 'style.css'), 'utf8')
  + readFileSync(join(SITE_DIR, 'assets', 'app.js'), 'utf8'));

// --- Article pages (incremental via content-hash cache) ---
let rendered = 0, cached = 0;
for (const a of articles) {
  const key = sha(templateHash + '\n' + a.raw);
  const cacheFile = join(CACHE, `${key}.html`);
  const dest = join(DIST, 'a', `${a.slug}.html`);
  if (existsSync(cacheFile)) { copyFileSync(cacheFile, dest); cached++; }
  else {
    const html = articlePage(a);
    writeFileSync(cacheFile, html);
    writeFileSync(dest, html);
    rendered++;
  }
}

// --- Manifest shards (title -> [slug, summary]) for client-side link resolution ---
const manifest = Array.from({ length: MANIFEST_SHARDS }, () => ({}));
for (const a of articles) manifest[fnv(a.title) % MANIFEST_SHARDS][a.title] = [a.slug, a.summary || ''];
manifest.forEach((shard, i) => writeFileSync(join(DIST, 'data', `manifest-${i}.json`), JSON.stringify(shard)));

// --- Search shards (full text, loaded on demand by search page) ---
const search = Array.from({ length: SEARCH_SHARDS }, () => []);
for (const a of articles) {
  search[fnv(a.slug) % SEARCH_SHARDS].push({ t: a.title, s: a.summary || '', g: a.group || '', u: a.slug, b: plainText(a.body) });
}
search.forEach((shard, i) => writeFileSync(join(DIST, 'data', `search-${i}.json`), JSON.stringify(shard)));

// --- Index pages ---
const groups = new Map();
for (const a of articles) {
  if (!groups.has(a.group)) groups.set(a.group, []);
  groups.get(a.group).push(a);
}
const groupSlug = (g) => 'g' + sha(g).slice(0, 10);
const recent = [...articles].sort((x, y) => String(y.updated || '').localeCompare(String(x.updated || ''))).slice(0, 100);
const main = byTitle.get('תחומי הידע');

const homeContent = `<h1>אינציקלופדיה</h1>
<p class="summary">אינציקלופדיה עברית של תחומי הידע האנושי — אקדמיים ולא־אקדמיים. ${articles.length.toLocaleString('he-IL')} ערכים.</p>
${main ? `<p><a href="a/${main.slug}.html">תחומי הידע</a> — מפת האינציקלופדיה כולה.</p>` : ''}
<h2>קבוצות</h2>
<ul class="groups">${[...groups.entries()].sort((x, y) => y[1].length - x[1].length)
  .map(([g, list]) => `<li><a href="groups/${groupSlug(g)}.html">${esc(g)}</a> (${list.length.toLocaleString('he-IL')})</li>`).join('')}</ul>
<h2>שינויים אחרונים</h2>
<ul>${recent.slice(0, 20).map((a) => `<li><a href="a/${a.slug}.html">${esc(a.title)}</a> <span class="meta">${esc(String(a.updated || '').slice(0, 10))}</span></li>`).join('')}</ul>`;
writeFileSync(join(DIST, 'index.html'), layout({ title: 'דף הבית', base: '', content: homeContent }));

for (const [g, list] of groups) {
  const content = `<h1>${esc(g)}</h1><p class="meta">${list.length.toLocaleString('he-IL')} ערכים</p>
<ul class="index">${list.map((a) => `<li><a href="../a/${a.slug}.html">${esc(a.title)}</a></li>`).join('')}</ul>`;
  writeFileSync(join(DIST, 'groups', `${groupSlug(g)}.html`), layout({ title: g, base: '../', content }));
}

writeFileSync(join(DIST, 'all.html'), layout({
  title: 'מפתח ערכים', base: '',
  content: `<h1>מפתח ערכים</h1><p class="meta">${articles.length.toLocaleString('he-IL')} ערכים</p>
<ul class="index">${articles.map((a) => `<li><a href="a/${a.slug}.html">${esc(a.title)}</a></li>`).join('')}</ul>`,
}));

writeFileSync(join(DIST, 'recent.html'), layout({
  title: 'שינויים אחרונים', base: '',
  content: `<h1>שינויים אחרונים</h1>
<ul>${recent.map((a) => `<li><a href="a/${a.slug}.html">${esc(a.title)}</a> <span class="meta">${esc(String(a.updated || '').slice(0, 10))}</span></li>`).join('')}</ul>`,
}));

writeFileSync(join(DIST, 'search.html'), layout({
  title: 'חיפוש', base: '',
  content: `<h1>חיפוש</h1>
<form id="search-form" role="search"><input type="search" id="search-q" placeholder="מילת חיפוש" aria-label="מילת חיפוש" autofocus>
<button type="submit">חפש</button></form>
<p id="search-status" class="meta"></p>
<ul id="search-results" class="results"></ul>`,
}));

copyFileSync(join(SITE_DIR, 'assets', 'style.css'), join(DIST, 'assets', 'style.css'));
copyFileSync(join(SITE_DIR, 'assets', 'app.js'), join(DIST, 'assets', 'app.js'));
writeFileSync(join(DIST, 'data', 'meta.json'), JSON.stringify({ count: articles.length, manifestShards: MANIFEST_SHARDS, searchShards: SEARCH_SHARDS }));

console.log(JSON.stringify({ articles: articles.length, rendered, cached, groups: groups.size }));
