/* Plumilla: a Markdown reader and editor. Plain ES module, no build step.
   The same files run as a website and as a Claude artifact.
   Sections: state · editor · formatting · rendering · outline · documents · taking text out ·
   files on disk (Chrome and Edge) · the website · desktop app (from Claude) · interface. */

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const root = document.documentElement;
const app = $("#app");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const isMac = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
const MOD = isMac ? "⌘" : "Ctrl+";
const SHIFT = isMac ? "⇧" : "Shift+";
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

const STORE_KEY = "plumilla.v1";
const MD_EXT = /\.(md|markdown|mdown|mkd|mdx|txt)$/i;
// Loaded only when a document needs them. The hash makes the browser refuse a file that was altered.
const KATEX_JS = ["https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/katex.min.js", "sha384-a1WQdjRj162i159OYq041X6I4K8NenkrI09LlPmiHg0YOb7CR+wJOraXwK9abpnE"];
const KATEX_CSS = ["https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/katex.min.css", "sha384-WwGtaC6ywCHxA5cstpj/3+xIZvTez8dq2IcBQaXRkenHZ7FVVq1ZROtURwfbtTlG"];
const MERMAID_JS = ["https://cdn.jsdelivr.net/npm/mermaid@10.9.8/dist/mermaid.min.js", "sha384-N3QqR/7q+xm3BGX+CBbNI8AUmRRqcsDzToy+0z1NLDI0QmTKW8zvwLvqulJgk3dP"];

// True on the website; false inside Claude, which frames the page and adds window.claude.
const standalone = window.top === window && !window.claude;

/* ---------- state ---------- */

// A document: {id, name, text, file, savedHash, diskTime, eol, auto, updated}.
// `file` is true once the document is tied to a file on disk (Chrome and Edge only).
let state = { docs: [], activeId: null, view: "split", sidebar: true, theme: "auto" };
const caps = { downloads: null, desktop: null, inApp: false, install: "unavailable" };
let ed = null;
let outline = [];
let storageOk = true;
let storageWarned = false;

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const active = () => state.docs.find((d) => d.id === state.activeId) || null;
const stem = (name) => name.replace(MD_EXT, "");
const isDirty = (d) => !!d.file && d.savedHash !== hash(d.text);

function hash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return h + ":" + s.length;
}

function normalize(raw) {
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  return { text: raw.replace(/\r\n?/g, "\n"), eol };
}

function newDoc({ name = "Untitled", text = "", eol = "\n", auto = false } = {}) {
  const d = { id: uid(), name, text, file: false, eol, auto, savedHash: null, updated: Date.now() };
  state.docs.unshift(d);
  return d;
}

function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    if (saved && Array.isArray(saved.docs)) state = { ...state, ...saved };
    stored = new Set(state.docs.map((d) => d.id));
  } catch {
    storageOk = false;
  }
}

function writeState() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(state));
    stored = new Set(state.docs.map((d) => d.id));
    storageOk = true;
  } catch {
    storageOk = false;
    if (!storageWarned) {
      storageWarned = true;
      toast("This browser can't keep more text. Copy or download your documents so nothing is lost.");
    }
  }
}

let persistTimer;
function persist() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(writeState, 300);
}

// Two tabs share one store. Take in what the other tab wrote, so neither overwrites the other's work.
let stored = new Set(); // the ids last seen in the store: one that goes missing was deleted there
function takeIn(json) {
  let theirs;
  try { theirs = JSON.parse(json).docs; } catch { return; }
  if (!Array.isArray(theirs)) return;
  const here = new Map(state.docs.map((d) => [d.id, d]));
  const there = new Set(theirs.map((d) => d.id));
  const before = active();
  const text = before?.text;
  for (const t of theirs) {
    const d = here.get(t.id);
    if (d) { if (t.updated > d.updated) Object.assign(d, t); } else if (!stored.has(t.id)) state.docs.push(t);
  }
  state.docs = state.docs.filter((d) => there.has(d.id) || !stored.has(d.id) || d === before);
  stored = there;
  if (before && before.text !== text) { ed.set(before.text); render(); }
  refreshChrome();
}

/* ---------- editor ---------- */

// Both editors speak in plain offsets, so the formatting commands work on either.
function createEditor(host, onChange) {
  if (window.CodeMirror) {
    const cm = window.CodeMirror(host, {
      mode: { name: "gfm", highlightFormatting: true },
      theme: "plumilla",
      lineWrapping: true,
      tabSize: 2,
      indentUnit: 2,
      indentWithTabs: false,
      viewportMargin: 40,
      placeholder: "Start writing…",
      extraKeys: {
        Enter: "newlineAndIndentContinueMarkdownList",
        Tab: (c) => (c.somethingSelected() ? c.indentSelection("add") : c.replaceSelection("  ", "end")),
        "Shift-Tab": (c) => c.indentSelection("subtract"),
        "Cmd-B": () => run("bold"), "Ctrl-B": () => run("bold"),
        "Cmd-I": () => run("italic"), "Ctrl-I": () => run("italic"),
        "Cmd-K": () => run("link"), "Ctrl-K": () => run("link"),
      },
    });
    let silent = false;
    cm.on("change", () => { if (!silent) onChange(); });
    return {
      get: () => cm.getValue(),
      set(text) { silent = true; cm.setValue(text); cm.clearHistory(); silent = false; },
      sel: () => ({ start: cm.indexFromPos(cm.getCursor("from")), end: cm.indexFromPos(cm.getCursor("to")) }),
      replace: (start, end, str) => cm.replaceRange(str, cm.posFromIndex(start), cm.posFromIndex(end), "+input"),
      select: (start, end) => cm.setSelection(cm.posFromIndex(start), cm.posFromIndex(end)),
      focus: () => cm.focus(),
      refresh: () => cm.refresh(),
      scroller: cm.getScrollerElement(),
      reveal(offset) {
        const pos = cm.posFromIndex(offset);
        cm.setCursor(pos);
        cm.scrollTo(null, Math.max(0, cm.charCoords(pos, "local").top - 48));
      },
    };
  }
  // CodeMirror did not load (offline, say): a plain text box still edits.
  const ta = document.createElement("textarea");
  ta.id = "plain-editor";
  ta.className = "plain-editor";
  ta.placeholder = "Start writing…";
  ta.setAttribute("aria-label", "Markdown source");
  ta.addEventListener("input", onChange);
  host.append(ta);
  return {
    get: () => ta.value,
    set: (text) => { ta.value = text; },
    sel: () => ({ start: ta.selectionStart, end: ta.selectionEnd }),
    replace(start, end, str) { ta.setRangeText(str, start, end, "end"); onChange(); },
    select: (start, end) => ta.setSelectionRange(start, end),
    focus: () => ta.focus(),
    refresh() {},
    scroller: ta,
    reveal(offset) { ta.focus(); ta.setSelectionRange(offset, offset); },
  };
}

function onEdit() {
  const d = active();
  if (!d) return;
  d.text = ed.get();
  d.updated = Date.now();
  persist();
  scheduleRender();
}

/* ---------- formatting ---------- */

function wrapWith(mark, placeholder) {
  const text = ed.get();
  const { start, end } = ed.sel();
  const picked = text.slice(start, end);
  const n = mark.length;
  if (start !== end && text.slice(start - n, start) === mark && text.slice(end, end + n) === mark) {
    ed.replace(end, end + n, "");
    ed.replace(start - n, start, "");
    ed.select(start - n, end - n);
  } else if (picked.length >= 2 * n + 1 && picked.startsWith(mark) && picked.endsWith(mark)) {
    const inner = picked.slice(n, -n);
    ed.replace(start, end, inner);
    ed.select(start, start + inner.length);
  } else {
    const inner = picked || placeholder;
    ed.replace(start, end, mark + inner + mark);
    ed.select(start + n, start + n + inner.length);
  }
  ed.focus();
}

function editLines(change) {
  const text = ed.get();
  let { start, end } = ed.sel();
  if (end > start && text[end - 1] === "\n") end -= 1;
  const from = text.lastIndexOf("\n", start - 1) + 1;
  let to = text.indexOf("\n", end);
  if (to === -1) to = text.length;
  const lines = text.slice(from, to).split("\n");
  const out = change(lines).join("\n");
  ed.replace(from, to, out);
  if (lines.length > 1) ed.select(from, from + out.length);
  else ed.select(from + out.length, from + out.length);
  ed.focus();
}

const BLOCK_PREFIX = /^(\s*)(?:#{1,6} +|> ?|[-*+] \[[ xX]\] +|[-*+] +|\d+[.)] +)?/;
const BLOCKS = {
  quote: { test: /^\s*> ?/, prefix: "> " },
  list: { test: /^\s*[-*+] +(?!\[[ xX]\])/, prefix: "- " },
  task: { test: /^\s*[-*+] \[[ xX]\] +/, prefix: "- [ ] " },
};

function toggleBlock(kind) {
  const { test, prefix } = BLOCKS[kind];
  editLines((lines) => {
    const filled = lines.filter((l) => l.trim());
    const isOn = filled.length > 0 && filled.every((l) => test.test(l));
    return lines.map((l) => {
      if (!l.trim() && lines.length > 1) return l;
      const bare = l.replace(BLOCK_PREFIX, "$1");
      if (isOn) return bare;
      const indent = bare.match(/^\s*/)[0];
      return indent + prefix + bare.slice(indent.length);
    });
  });
}

function cycleHeading() {
  editLines((lines) => lines.map((l) => {
    const m = l.match(/^(#{1,6}) +/);
    const level = m ? m[1].length : 0;
    const next = level >= 3 ? 0 : level + 1;
    const bare = l.replace(/^#{1,6} +/, "");
    return next ? "#".repeat(next) + " " + bare : bare;
  }));
}

function insertLink() {
  const text = ed.get();
  const { start, end } = ed.sel();
  const picked = text.slice(start, end);
  if (/^https?:\/\/\S+$/.test(picked)) {
    ed.replace(start, end, `[link text](${picked})`);
    ed.select(start + 1, start + 10);
  } else {
    const label = picked || "link text";
    ed.replace(start, end, `[${label}](https://)`);
    const at = start + label.length + 3;
    ed.select(at, at + 8);
  }
  ed.focus();
}

function insertCode() {
  const text = ed.get();
  const { start, end } = ed.sel();
  if (!text.slice(start, end).includes("\n")) return wrapWith("`", "code");
  const picked = text.slice(start, end).replace(/\n$/, "");
  ed.replace(start, end, "```\n" + picked + "\n```\n");
  ed.select(start + 4, start + 4 + picked.length);
  ed.focus();
}

/* ---------- rendering ---------- */

const PURIFY = {
  FORBID_TAGS: ["style", "form", "button", "select", "textarea", "option", "dialog", "iframe"],
  FORBID_ATTR: ["style", "id", "name", "autofocus", "srcset"],
};
const mdReady = () => !!(window.marked && window.DOMPurify);

function setupMarkdown() {
  if (!mdReady()) return;
  const mathBlock = {
    name: "mathBlock",
    level: "block",
    start: (src) => { const i = src.indexOf("$$"); return i < 0 ? undefined : i; },
    tokenizer(src) {
      const m = /^\$\$[ \t]*\n?([\s\S]+?)\n?[ \t]*\$\$[ \t]*(?:\n|$)/.exec(src);
      if (m) return { type: "mathBlock", raw: m[0], tex: m[1].trim() };
    },
    renderer: (t) => `<div class="math" data-display="1" data-tex="${esc(t.tex)}">${esc(t.tex)}</div>\n`,
  };
  const mathInline = {
    name: "mathInline",
    level: "inline",
    start: (src) => { const i = src.indexOf("$"); return i < 0 ? undefined : i; },
    tokenizer(src) {
      const m = /^\$(?!\s)((?:\\.|[^$\\\n])+?)(?<!\s)\$(?!\d)/.exec(src);
      if (m) return { type: "mathInline", raw: m[0], tex: m[1] };
    },
    renderer: (t) => `<span class="math" data-tex="${esc(t.tex)}">${esc(t.tex)}</span>`,
  };
  window.marked.use({ gfm: true, extensions: [mathBlock, mathInline] });
  window.DOMPurify.addHook("uponSanitizeElement", (node, data) => {
    if (data.tagName === "input" && node.getAttribute("type") !== "checkbox") node.remove();
  });
}

function splitFrontMatter(text) {
  const m = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text);
  if (!m || !/^[\w-]+\s*:/m.test(m[1])) return { meta: null, body: text, offset: 0 };
  return { meta: m[1], body: text.slice(m[0].length), offset: m[0].length };
}

const safeDecode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
const slugify = (s) => s.toLowerCase().trim().replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s+/g, "-");

function toHtml(text) {
  const { meta, body, offset } = splitFrontMatter(text);
  const tokens = window.marked.lexer(body);
  const heads = [];
  let from = 0;
  for (const t of tokens) {
    if (t.type !== "heading") continue;
    const at = body.indexOf(t.raw.split("\n")[0], from);
    if (at >= 0) from = at + 1;
    heads.push({ level: t.depth, text: t.text, offset: at >= 0 ? at + offset : null });
  }
  let html = window.marked.parser(tokens);
  if (meta) html = `<details class="frontmatter"><summary>Front matter</summary><pre>${esc(meta)}</pre></details>` + html;
  return { html: window.DOMPurify.sanitize(html, PURIFY), heads };
}

let renderTimer;
function scheduleRender() {
  clearTimeout(renderTimer);
  const big = (active()?.text.length || 0) > 150000;
  renderTimer = setTimeout(() => { render(); refreshChrome(); }, big ? 450 : 110);
}

function render() {
  const d = active();
  const text = d ? d.text : "";
  const pv = $("#preview");
  pv.classList.remove("plain");
  outline = [];

  if (!text.trim()) {
    pv.innerHTML = '<p class="blank"><b>Nothing to read yet</b>Switch to Write and start typing, or drop a Markdown file on the window.</p>';
  } else if (!mdReady()) {
    pv.classList.add("plain");
    pv.textContent = text;
  } else {
    const { html, heads } = toHtml(text);
    pv.innerHTML = html;
    enhance(pv, heads);
  }

  if (d && d.auto && !d.file) {
    const name = (outline[0]?.text || "").trim().slice(0, 64) || "Untitled";
    if (name !== d.name) { d.name = name; persist(); }
  }
  drawOutline();
  onPreviewScroll();
  if (effectiveView() === "split" && lead === "write") mirror(ed.scroller, $("#pane-read"));
}

function enhance(pv, heads) {
  // Headings: match the rendered ones to the source ones, in order.
  const els = $$(":scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6", pv);
  const aligned = els.length === heads.length;
  const seen = new Map();
  outline = els.map((el, i) => {
    const text = el.textContent.trim();
    const base = slugify(text) || "section";
    const count = seen.get(base) || 0;
    seen.set(base, count + 1);
    return { el, text, level: Number(el.tagName[1]), offset: aligned ? heads[i].offset : null, slug: count ? `${base}-${count}` : base };
  });

  for (const table of $$("table", pv)) {
    const wrap = document.createElement("div");
    wrap.className = "table-wrap";
    table.replaceWith(wrap);
    wrap.append(table);
  }

  for (const a of $$("a[href]", pv)) {
    if (/^https?:/i.test(a.getAttribute("href"))) { a.target = "_blank"; a.rel = "noopener noreferrer"; }
  }

  for (const code of $$("pre > code", pv)) {
    const lang = (code.className.match(/language-([\w+#.-]+)/) || [])[1];
    if (!lang || lang === "mermaid") continue;
    code.parentElement.dataset.lang = lang;
    if (window.hljs?.getLanguage(lang)) {
      try { window.hljs.highlightElement(code); } catch { /* leave it plain */ }
    }
  }

  $$('li input[type="checkbox"]', pv).forEach((box, i) => {
    box.disabled = false;
    box.setAttribute("aria-label", "Task");
    box.addEventListener("change", () => toggleTask(i, box.checked));
  });

  fixImages(pv);
  renderMath(pv);
  renderDiagrams(pv);
}

// Ticking a box in the finished page rewrites the matching [ ] in the source.
function toggleTask(index, checked) {
  const d = active();
  if (!d) return;
  const masked = d.text.replace(/^([ \t]*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\2[ \t]*$|(?![\s\S]))/gm, (m) => m.replace(/[^\n]/g, " "));
  const task = /^[ \t]*(?:>[ \t]*)*(?:[-*+]|\d+[.)])[ \t]+\[([ xX])\]/gm;
  let m;
  let n = 0;
  while ((m = task.exec(masked))) {
    if (n++ !== index) continue;
    const at = m.index + m[0].length - 2;
    ed.replace(at, at + 1, checked ? "x" : " ");
    return;
  }
}

function fixImages(pv) {
  for (const img of $$("img", pv)) {
    const src = img.getAttribute("src") || "";
    if (/^data:image\//i.test(src)) continue;
    if (!/^https?:/i.test(src)) missingImage(img, "This picture is a separate file. Plumilla sees only the file you open.");
    else if (!standalone) missingImage(img, "This picture is on the web, and pages inside Claude can't load it.", src);
    else {
      img.referrerPolicy = "no-referrer";
      img.addEventListener("error", () => missingImage(img, "This picture didn't load.", src));
    }
  }
}

function missingImage(img, why, link) {
  const box = document.createElement("span");
  box.className = "img-missing";
  const name = document.createElement("b");
  name.textContent = img.alt || "Picture";
  const note = document.createElement("span");
  note.textContent = why;
  box.append(name, note);
  if (link && /^https:\/\//i.test(link)) {
    const a = document.createElement("a");
    a.href = link;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = "Open the picture";
    box.append(a);
  }
  img.replaceWith(box);
}

const loading = {};
function loadScript([src, integrity]) {
  return (loading[src] ||= new Promise((resolve, reject) => {
    const s = Object.assign(document.createElement("script"), { src, integrity, crossOrigin: "anonymous" });
    s.onload = resolve;
    s.onerror = () => { delete loading[src]; s.remove(); reject(new Error("load failed")); };
    document.head.append(s);
  }));
}
function loadCss([href, integrity]) {
  if (loading[href]) return;
  loading[href] = true;
  document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href, integrity, crossOrigin: "anonymous" }));
}

async function renderMath(pv) {
  const nodes = $$(".math", pv);
  if (!nodes.length) return;
  loadCss(KATEX_CSS);
  try { await loadScript(KATEX_JS); } catch { return; }
  for (const n of nodes) {
    if (!n.isConnected) continue;
    try { window.katex.render(n.dataset.tex, n, { displayMode: n.dataset.display === "1", throwOnError: false }); } catch { /* keep the source text */ }
  }
}

const diagramCache = new Map();
let diagramSeq = 0;
let diagramTheme = "";
const isDark = () => getComputedStyle(root).colorScheme.includes("dark");
const token = (name) => getComputedStyle(root).getPropertyValue(name).trim();

async function renderDiagrams(pv) {
  const blocks = $$("pre > code.language-mermaid", pv);
  if (!blocks.length) return;
  const theme = isDark() ? "night" : "paper";
  const jobs = [];
  for (const code of blocks) {
    const src = code.textContent;
    const key = theme + "\n" + src;
    const fig = document.createElement("figure");
    fig.className = "diagram";
    if (diagramCache.has(key)) fig.innerHTML = diagramCache.get(key);
    else { fig.textContent = "Drawing the diagram…"; jobs.push({ fig, src, key }); }
    code.parentElement.replaceWith(fig);
  }
  if (!jobs.length) return;
  try { await loadScript(MERMAID_JS); } catch {
    for (const j of jobs) j.fig.textContent = "Diagrams need an internet connection the first time they are drawn.";
    return;
  }
  if (diagramTheme !== theme) {
    diagramTheme = theme;
    window.mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: "base",
      themeVariables: {
        fontFamily: token("--font-display"),
        fontSize: "14px",
        background: token("--paper"),
        primaryColor: token("--accent-wash"),
        primaryTextColor: token("--ink"),
        primaryBorderColor: token("--accent"),
        lineColor: token("--ink-soft"),
        secondaryColor: token("--chrome"),
        tertiaryColor: token("--paper"),
        edgeLabelBackground: token("--paper"),
      },
    });
  }
  for (const j of jobs) {
    const id = "plumilla-diagram-" + ++diagramSeq;
    try {
      const { svg } = await window.mermaid.render(id, j.src);
      diagramCache.set(j.key, svg);
      if (j.fig.isConnected) j.fig.innerHTML = svg;
    } catch {
      if (j.fig.isConnected) { j.fig.textContent = "This diagram's source has a mistake, so it can't be drawn yet."; j.fig.classList.add("diagram-error"); }
    } finally {
      document.getElementById("d" + id)?.remove(); // Mermaid's scratch element, left behind after a failed draw
    }
  }
}

/* ---------- outline, scrolling ---------- */

function drawOutline() {
  const nav = $("#outline");
  nav.replaceChildren();
  if (!outline.length) {
    const p = document.createElement("p");
    p.className = "side-empty";
    p.textContent = "Headings in your document appear here.";
    nav.append(p);
    return;
  }
  const top = Math.min(...outline.map((o) => o.level));
  outline.forEach((o, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "outline-item";
    b.dataset.depth = o.level - top;
    b.style.setProperty("--depth", o.level - top);
    b.textContent = o.text;
    b.addEventListener("click", () => jumpTo(i));
    o.button = b;
    nav.append(b);
  });
}

function scrollPreviewTo(el) {
  $("#pane-read").scrollTo({ top: Math.max(0, el.offsetTop - 20), behavior: reducedMotion() ? "auto" : "smooth" });
}

function jumpTo(i) {
  const o = outline[i];
  const view = effectiveView();
  lead = "outline";
  if (view !== "write" && o.el) scrollPreviewTo(o.el);
  if (view !== "read" && o.offset != null) ed.reveal(o.offset);
  setDrawer(false);
}

let lead = "write";
let scrollTick = false;

function mirror(from, to) {
  const a = from.scrollHeight - from.clientHeight;
  const b = to.scrollHeight - to.clientHeight;
  if (a > 0 && b > 0) to.scrollTop = (from.scrollTop / a) * b;
}

function onPreviewScroll() {
  if (scrollTick) return;
  scrollTick = true;
  requestAnimationFrame(() => {
    scrollTick = false;
    const pane = $("#pane-read");
    const max = pane.scrollHeight - pane.clientHeight;
    $("#progress-ink").style.transform = `scaleX(${max > 0 ? Math.min(1, pane.scrollTop / max) : 0})`;
    let here = -1;
    outline.forEach((o, i) => { if (o.el.offsetTop <= pane.scrollTop + 90) here = i; });
    outline.forEach((o, i) => o.button?.classList.toggle("is-here", i === here));
  });
}

function bindScrolling() {
  const write = ed.scroller;
  const read = $("#pane-read");
  for (const type of ["pointerenter", "touchstart", "wheel"]) {
    write.addEventListener(type, () => { lead = "write"; }, { passive: true });
    read.addEventListener(type, () => { lead = "read"; }, { passive: true });
  }
  write.addEventListener("scroll", () => { if (effectiveView() === "split" && lead === "write") mirror(write, read); }, { passive: true });
  read.addEventListener("scroll", () => {
    onPreviewScroll();
    if (effectiveView() === "split" && lead === "read") mirror(read, write);
  }, { passive: true });
}

/* ---------- documents ---------- */

function activate(id) {
  state.activeId = id;
  const d = active();
  ed.set(d ? d.text : "");
  persist();
  render();
  refreshChrome();
  $("#pane-read").scrollTop = 0;
  ed.scroller.scrollTop = 0;
  if (d?.file) refreshFromDisk(d);
}

function createBlank() {
  const d = newDoc({ auto: true });
  if (state.view === "read") setView(narrow() ? "write" : "split");
  activate(d.id);
  ed.focus();
}

function removeDoc(d, button) {
  const risky = d.file ? isDirty(d) : d.text.trim() !== "";
  if (risky && button.dataset.armed !== "1") {
    button.dataset.armed = "1";
    button.textContent = d.file ? "Drop edits?" : "Delete?";
    setTimeout(() => { if (button.isConnected) { button.dataset.armed = ""; button.textContent = "×"; } }, 3500);
    return;
  }
  dropHandle(d);
  state.docs = state.docs.filter((x) => x.id !== d.id);
  if (!state.docs.length) newDoc({ auto: true });
  if (state.activeId === d.id) activate(state.docs[0].id);
  else { persist(); refreshChrome(); }
}

function drawDocs() {
  const list = $("#doc-list");
  list.replaceChildren();
  for (const d of state.docs) {
    const li = document.createElement("li");
    li.className = "doc-row" + (d.id === state.activeId ? " is-active" : "");
    const open = document.createElement("button");
    open.type = "button";
    open.className = "doc-open";
    if (d.id === state.activeId) open.setAttribute("aria-current", "true");
    const name = document.createElement("span");
    name.className = "doc-name";
    name.textContent = stem(d.name);
    const sub = document.createElement("span");
    sub.className = "doc-sub";
    sub.textContent = d.file ? (isDirty(d) ? "Edited · " : "") + "On your disk" : caps.inApp ? "In this app" : "In this browser";
    open.append(name, sub);
    open.addEventListener("click", () => { if (d.id !== state.activeId) activate(d.id); setDrawer(false); });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "doc-remove";
    remove.textContent = "×";
    remove.title = d.file ? "Remove from this list. The file stays on your disk." : "Delete this document";
    remove.setAttribute("aria-label", (d.file ? "Remove " : "Delete ") + stem(d.name));
    remove.addEventListener("click", () => removeDoc(d, remove));
    li.append(open, remove);
    list.append(li);
  }
}

function readable(f) {
  if (f.size > 4e6) toast(`${f.name} is over 4 MB, too large to keep in this browser.`);
  else if (!MD_EXT.test(f.name) && f.type && !f.type.startsWith("text/")) toast(`${f.name} isn't a text file, so Plumilla can't open it.`);
  else return true;
  return false;
}

async function importFiles(files) {
  let last = null;
  for (const f of files) {
    if (!readable(f)) continue;
    const { text, eol } = normalize(await f.text());
    last = newDoc({ name: f.name, text, eol });
  }
  if (last) activate(last.id);
}

/* ---------- taking text out ---------- */

const fileName = (d, ext = ".md") => (stem(d.name).replace(/[\\/:*?"<>|]+/g, " ").trim() || "Untitled") + ext;
const onDisk = (d) => (d.eol === "\r\n" ? d.text.replace(/\n/g, "\r\n") : d.text);

async function copyText(text, done) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    toast("Copying was blocked here. Select the text in Write view and copy it yourself.");
  }
}

function cleanHtml(d) {
  return mdReady() ? toHtml(d.text).html : `<pre>${esc(d.text)}</pre>`;
}

async function copyFormatted() {
  const d = active();
  if (!d) return;
  const html = cleanHtml(d);
  try {
    await navigator.clipboard.write([new ClipboardItem({
      "text/html": new Blob([html], { type: "text/html" }),
      "text/plain": new Blob([d.text], { type: "text/plain" }),
    })]);
    toast("Copied with its formatting. Paste it into mail or a document.");
  } catch {
    copyText(html, "Copied as HTML code.");
  }
}

function standaloneHtml(d) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(stem(d.name))}</title>
<style>
body{max-width:42em;margin:3em auto;padding:0 1.25em;font:18px/1.7 Georgia,serif;color:#141a30;background:#f8f9fb}
h1,h2,h3,h4{font-family:"Helvetica Neue",Arial,sans-serif;line-height:1.15}
a{color:#2238d8}pre{padding:1em;border-radius:8px;background:#eef0f6;overflow-x:auto}
code{font:.85em Menlo,Consolas,monospace}blockquote{margin-left:0;padding-left:1em;border-left:3px solid #2238d8;color:#596179}
table{border-collapse:collapse}th,td{border-bottom:1px solid #d8dce7;padding:.4em .9em .4em 0;text-align:left}img{max-width:100%}
</style>
</head>
<body>
${cleanHtml(d)}
</body>
</html>
`;
}

async function download(kind) {
  const d = active();
  if (!d || !caps.downloads) return;
  const filename = fileName(d, kind === "html" ? ".html" : ".md");
  try {
    await caps.downloads.save({ filename, data: (kind === "html" ? standaloneHtml(d) : onDisk(d)) || " " });
    toast("Downloaded " + filename);
  } catch (e) {
    if (e?.code === "declined") return;
    if (e?.code === "rate_limited") toast("One moment, then try the download again.");
    else toast("Downloading isn't available here. Use Copy Markdown instead.");
  }
}

/* ---------- files on disk (Chrome and Edge) ---------- */

// These browsers can hand the page a file the reader picks, and let it save back to that one file.
// Nothing else on the disk is reachable. Other browsers open copies and save by downloading.
const canPick = standalone && "showOpenFilePicker" in window;
const PICK = { types: [{ description: "Markdown", accept: { "text/markdown": [".md", ".markdown", ".mdown", ".mkd", ".mdx"], "text/plain": [".txt"] } }] };
const handles = new Map();

// File handles can't go in localStorage, so they sit in a small database: document id → handle.
function handleStore(mode, act) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("plumilla", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("handles");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("handles", mode);
      const request = act(tx.objectStore("handles"));
      tx.oncomplete = () => { db.close(); resolve(request.result); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

function keepHandle(d, handle) {
  handles.set(d.id, handle);
  handleStore("readwrite", (s) => s.put(handle, d.id)).catch(() => { /* kept until the page closes */ });
}

function dropHandle(d) {
  if (!d.file) return;
  handles.delete(d.id);
  handleStore("readwrite", (s) => s.delete(d.id)).catch(() => {});
}

async function handleOf(d) {
  if (!d.file || !canPick) return null;
  if (!handles.has(d.id)) {
    const kept = await handleStore("readonly", (s) => s.get(d.id)).catch(() => null);
    if (kept) handles.set(d.id, kept);
  }
  return handles.get(d.id) || null;
}

async function docsOn(handle) {
  const found = [];
  for (const d of state.docs) {
    const h = await handleOf(d);
    if (h && (await h.isSameEntry(handle).catch(() => false))) found.push(d);
  }
  return found;
}

async function pickFiles() {
  let picked;
  try {
    picked = await window.showOpenFilePicker({ ...PICK, multiple: true });
  } catch (e) {
    if (e.name !== "AbortError") $("#file-input").click();
    return;
  }
  for (const handle of picked) await openHandle(handle);
}

async function openHandle(handle) {
  try {
    const file = await handle.getFile();
    if (!readable(file)) return;
    const { text, eol } = normalize(await file.text());
    const onFile = { text, eol, name: file.name, savedHash: hash(text), diskTime: file.lastModified, updated: Date.now() };
    let [d] = await docsOn(handle);
    if (!d) {
      d = newDoc({ name: file.name, text, eol });
      Object.assign(d, onFile, { file: true });
      keepHandle(d, handle);
    } else if (!isDirty(d)) Object.assign(d, onFile);
    activate(d.id);
  } catch (e) {
    toast(`Couldn't open ${handle.name}: ${reason(e)}.`);
  }
}

function reason(e) {
  return {
    NotFoundError: "it is no longer there",
    NotAllowedError: "the browser didn't allow it",
    NoModificationAllowedError: "the file is locked",
    QuotaExceededError: "the disk is full",
  }[e?.name] || String(e?.message || e);
}

// Pick up changes made to the file outside Plumilla, unless there are unsaved edits here.
async function refreshFromDisk(d) {
  if (isDirty(d)) return;
  try {
    const handle = await handleOf(d);
    if (!handle || (await handle.queryPermission({ mode: "read" })) !== "granted") return;
    const file = await handle.getFile();
    if (file.lastModified === d.diskTime) return;
    const { text, eol } = normalize(await file.text());
    if (isDirty(d)) return;
    const changed = text !== d.text;
    Object.assign(d, { text, eol, savedHash: hash(text), diskTime: file.lastModified, updated: Date.now() });
    if (changed && d.id === state.activeId) { ed.set(text); render(); refreshChrome(); }
    persist();
  } catch { /* the file moved or access changed: keep the copy held here */ }
}

async function saveToDisk(d, { as = false, replace = false } = {}) {
  try {
    let handle = as ? null : await handleOf(d);
    if (handle) {
      const mode = { mode: "readwrite" };
      if ((await handle.queryPermission(mode)) !== "granted" && (await handle.requestPermission(mode)) !== "granted") {
        return toast("Not saved. The browser needs your permission to change this file.");
      }
      if (!replace) {
        const file = await handle.getFile();
        if (file.lastModified !== d.diskTime && hash(normalize(await file.text()).text) !== d.savedHash) {
          return toast(`${file.name} was changed by something else since you opened it.`, { label: "Replace it", run: () => saveToDisk(d, { replace: true }) });
        }
      }
    } else {
      handle = await window.showSaveFilePicker({ ...PICK, suggestedName: fileName(d) }); // it asks before replacing a file
    }
    const text = d.text;
    const out = await handle.createWritable();
    await out.write(onDisk(d));
    await out.close();
    // Another entry on the same file keeps its text, but no longer speaks for the file.
    for (const x of await docsOn(handle)) if (x !== d) { dropHandle(x); Object.assign(x, { file: false, savedHash: null, updated: Date.now() }); }
    const file = await handle.getFile();
    Object.assign(d, { file: true, name: file.name, auto: false, savedHash: hash(text), diskTime: file.lastModified, updated: Date.now() });
    keepHandle(d, handle);
    writeState();
    refreshChrome();
    toast("Saved to " + file.name);
  } catch (e) {
    if (e.name === "AbortError") return;
    toast(`Couldn't save: ${reason(e)}.`, { label: "Save a copy…", run: () => saveToDisk(d, { as: true }) });
  }
}

/* ---------- the website: installing, working offline, a stricter page ---------- */

let installPrompt = null;

function setupWebsite() {
  document.title = "Plumilla: a quiet Markdown reader and editor";

  // Plumilla opens other people's files. The sanitizer is the first lock; this is the second:
  // whatever slips through still can't run a script or send anything out.
  const policy = document.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = [
    "default-src 'none'",
    "script-src 'self' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net",
    "style-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com https://cdn.jsdelivr.net",
    "img-src 'self' https: data: blob:",
    "connect-src 'self'",
    "manifest-src 'self'",
    "worker-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  document.head.append(policy);

  caps.downloads = {
    async save({ filename, data }) {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([data], { type: filename.endsWith(".html") ? "text/html" : "text/markdown" }));
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    },
  };

  const manifest = document.createElement("link");
  manifest.rel = "manifest";
  manifest.href = "manifest.webmanifest";
  document.head.append(manifest);
  addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installPrompt = e; caps.install = "available"; refreshChrome(); });
  addEventListener("appinstalled", () => { installPrompt = null; caps.install = "unavailable"; refreshChrome(); });

  // Double-clicking a Markdown file opens it here, once Plumilla is installed and chosen for such files.
  if (canPick) window.launchQueue?.setConsumer(async ({ files }) => { for (const handle of files) await openHandle(handle); });

  if (isSecureContext && navigator.serviceWorker) {
    navigator.serviceWorker.register("sw.js").then(() => navigator.serviceWorker.ready).then((worker) => {
      // The first visit loads its libraries before the worker is there to keep them: name them now.
      const keep = () => worker.active?.postMessage({ keep: performance.getEntriesByType("resource").map((r) => r.name) });
      if (document.readyState === "complete") keep(); else addEventListener("load", keep);
    }).catch(() => { /* Plumilla still works, just not offline */ });
  }
}

/* ---------- desktop app (installed from Claude) ---------- */

// It asks for no permission, so it can be shared with anyone: a window, menus and an icon, and no reach into the disk.

// dragHeight must stay 0: any other height lays a strip over the page that drags the window and
// swallows every click under it, the whole bar included. At 0 the page's own `app-region` areas do it.
const WINDOW_OPTIONS = { titleBarStyle: "hiddenInset", dragHeight: 0, width: 1180, height: 780, minWidth: 420, minHeight: 420 };

function drawIcon() {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const x = c.getContext("2d");
  const pad = 14;
  const side = 256 - pad * 2;
  const ink = x.createLinearGradient(0, pad, 0, 256 - pad);
  ink.addColorStop(0, "#3b53f3");
  ink.addColorStop(1, "#151f80");
  x.beginPath();
  if (x.roundRect) x.roundRect(pad, pad, side, side, 54); else x.rect(pad, pad, side, side);
  x.fillStyle = ink;
  x.fill();
  x.beginPath();
  x.moveTo(128, 50);
  x.bezierCurveTo(160, 94, 186, 124, 186, 154);
  x.arc(128, 154, 58, 0, Math.PI);
  x.bezierCurveTo(70, 124, 96, 94, 128, 50);
  x.closePath();
  x.fillStyle = "#f8f9fb";
  x.fill();
  x.strokeStyle = "#2238d8";
  x.lineWidth = 10;
  x.lineCap = "round";
  for (const [x1, y1, x2, y2] of [[118, 128, 112, 184], [146, 128, 140, 184], [100, 146, 158, 146], [98, 168, 156, 168]]) {
    x.beginPath();
    x.moveTo(x1, y1);
    x.lineTo(x2, y2);
    x.stroke();
  }
  return c.toDataURL("image/png");
}

function appMenu() {
  const item = (label, cmd, accelerator) => ({ label, accelerator, click: () => run(cmd) });
  return [
    { label: "File", submenu: [
      item("New", "new", "CmdOrCtrl+N"),
      item("Open…", "open", "CmdOrCtrl+O"),
      { type: "separator" },
      ...(caps.downloads
        ? [item("Download Markdown", "save", "CmdOrCtrl+S"), item("Copy Markdown", "copy")]
        : [item("Copy Markdown", "copy", "CmdOrCtrl+S")]),
      item("Print…", "print", "CmdOrCtrl+P"),
    ] },
    { role: "editMenu" },
    { label: "Format", submenu: [
      item("Bold", "bold", "CmdOrCtrl+B"),
      item("Italic", "italic", "CmdOrCtrl+I"),
      item("Link", "link", "CmdOrCtrl+K"),
      { type: "separator" },
      item("Heading", "heading"),
      item("Bulleted List", "list"),
      item("Task List", "task"),
      item("Quote", "quote"),
      item("Code", "code"),
    ] },
    { label: "View", submenu: [
      item("Write", "write", "CmdOrCtrl+1"),
      item("Split", "split", "CmdOrCtrl+2"),
      item("Read", "read", "CmdOrCtrl+3"),
      item("Flip Between Write and Read", "flip", "CmdOrCtrl+E"),
      { type: "separator" },
      item("Documents and Outline", "sidebar"),
    ] },
  ];
}

const drawAppMenu = () => { if (caps.inApp) caps.desktop.Menu?.setApplicationMenu(appMenu()).catch(() => {}); };

async function setupDesktop(desktop) {
  if (!desktop) return;
  caps.desktop = desktop;
  if (!desktop.window) {
    // Beside a chat or in the Claude app: the page can only offer to install itself.
    try { caps.install = (await desktop.install?.state()) || "unavailable"; } catch { caps.install = "unavailable"; }
    refreshChrome();
    return;
  }
  caps.inApp = true;
  root.classList.add("in-app");
  desktop.app?.dock?.setIcon(drawIcon()).catch(() => {});
  try { await desktop.window.setOptions(WINDOW_OPTIONS); } catch { /* keep the default window */ }
  try {
    const { applied } = await desktop.window.getOptions();
    root.classList.toggle("inset-titlebar", applied?.titleBarStyle === "hiddenInset" && isMac);
  } catch { /* default title bar */ }
  drawAppMenu();
  refreshChrome();
}

async function installApp() {
  if (installPrompt) {
    const prompt = installPrompt;
    installPrompt = null;
    caps.install = "unavailable"; // the browser offers again if they change their mind
    prompt.prompt();
    refreshChrome();
    return;
  }
  const install = caps.desktop?.install;
  if (!install) return;
  try {
    const result = caps.install === "installed" && install.open ? await install.open() : await install.request();
    if (result === "installed") caps.install = "installed";
    if (result === "failed" || result === "unavailable") toast("The app couldn't be installed from here. Open Plumilla in the Claude desktop app and try again.");
  } catch {
    toast("The app couldn't be installed from here. Open Plumilla in the Claude desktop app and try again.");
  }
  refreshChrome();
}

/* ---------- interface ---------- */

const narrow = () => window.innerWidth < 760;
const effectiveView = () => (narrow() && state.view === "split" ? "read" : state.view);

function applyView(animate) {
  const view = effectiveView();
  const was = app.dataset.view;
  app.dataset.view = view;
  for (const b of $$("#view-seg button")) b.setAttribute("aria-pressed", String(b.dataset.view === view));
  if (view !== "read") requestAnimationFrame(() => ed.refresh());
  if (animate && view !== "write" && was === "write" && !reducedMotion()) {
    const pv = $("#preview");
    pv.classList.remove("settle");
    void pv.offsetWidth;
    pv.classList.add("settle");
  }
}

function setView(view) {
  state.view = view;
  persist();
  applyView(true);
  if (view === "write") ed.focus();
}

function setDrawer(open) {
  if (open) app.dataset.drawer = "open"; else delete app.dataset.drawer;
}

function toggleSidebar() {
  if (window.innerWidth < 900) return setDrawer(app.dataset.drawer !== "open");
  state.sidebar = !state.sidebar;
  app.dataset.sidebar = state.sidebar ? "open" : "closed";
  persist();
  requestAnimationFrame(() => ed.refresh());
}

function applyTheme() {
  if (state.theme === "auto") delete root.dataset.plumilla; else root.dataset.plumilla = state.theme;
}

function setTheme(theme) {
  state.theme = theme;
  persist();
  applyTheme();
  render();
}

function refreshChrome() {
  const d = active();
  const title = $("#doc-title");
  if (document.activeElement !== title) title.value = d ? stem(d.name) : "";
  title.readOnly = !!d?.file;
  title.title = d?.file ? "The file's name on your disk" : "Rename this document";
  $("#dirty-dot").hidden = !(d && isDirty(d));

  const save = $("#btn-save");
  const mode = canPick ? "Save" : caps.downloads ? "Download" : "Copy";
  save.textContent = mode;
  save.title = { Save: `Save to your disk (${MOD}S)`, Download: "Download as a Markdown file", Copy: "Copy the Markdown" }[mode];

  const words = d ? (d.text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).length : 0;
  $("#stat-words").textContent = words ? `${words.toLocaleString()} ${words === 1 ? "word" : "words"} · ${Math.max(1, Math.round(words / 230))} min read` : "Empty document";
  $("#stat-save").textContent = !d ? "" : d.file
    ? (isDirty(d) ? `Edited · ${MOD}S to save` : "Saved to your disk")
    : storageOk ? (caps.inApp ? "Kept in this app" : "Kept in this browser") : caps.inApp ? "Not kept: storage is off" : "Not kept: this browser's storage is off";

  const install = $("#btn-install");
  install.hidden = caps.inApp || caps.install === "unavailable";
  install.textContent = caps.install === "installed" ? "Open the app" : "Install as an app";

  drawDocs();
}

let toastTimer;
function toast(message, action) {
  $("#toast-msg").textContent = message;
  const act = $("#toast-act");
  act.hidden = !action;
  if (action) { act.textContent = action.label; act.onclick = () => { showToast(false); action.run(); }; }
  showToast(true);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => showToast(false), action ? 8000 : 3600);
}

// The toast is a popover so that it also sits above an open sheet.
function showToast(on) {
  const t = $("#toast");
  t.hidden = !on;
  if (!t.showPopover) return;
  try {
    if (t.matches(":popover-open")) t.hidePopover();
    if (on) t.showPopover();
  } catch { /* shown in the page instead */ }
}

function openMenu() {
  const menu = $("#menu");
  const more = $("#btn-more");
  const rows = [];
  const item = (label, cmd, key) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "menu-item";
    b.setAttribute("role", "menuitem");
    const span = document.createElement("span");
    span.textContent = label;
    b.append(span);
    if (key) { const k = document.createElement("kbd"); k.textContent = key; b.append(k); }
    b.addEventListener("click", () => { closeMenu(); run(cmd); });
    rows.push(b);
  };
  const rule = () => rows.push(document.createElement("hr"));

  item("New document", "new", caps.inApp ? MOD + "N" : "");
  item("Open…", "open", MOD + "O");
  rule();
  if (canPick) { item("Save", "save", MOD + "S"); item("Save As…", "saveAs", SHIFT + MOD + "S"); }
  if (caps.downloads) { item("Download Markdown", "downloadMd"); item("Download as a web page", "downloadHtml"); }
  item("Copy Markdown", "copy");
  item("Copy with formatting", "copyFormatted");
  if (caps.inApp || standalone) item("Print or save as PDF…", "print", MOD + "P");
  rule();

  const row = document.createElement("div");
  row.className = "menu-row";
  const label = document.createElement("span");
  label.textContent = "Appearance";
  const seg = document.createElement("div");
  seg.className = "seg";
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", "Appearance");
  for (const [value, name] of [["auto", "Auto"], ["light", "Paper"], ["dark", "Night"]]) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = name;
    b.setAttribute("aria-pressed", String(state.theme === value));
    b.addEventListener("click", () => { setTheme(value); for (const x of $$("button", seg)) x.setAttribute("aria-pressed", String(x === b)); });
    seg.append(b);
  }
  row.append(label, seg);
  rows.push(row);
  rule();

  if (!caps.inApp && caps.install !== "unavailable") item(caps.install === "installed" ? "Open the app" : "Install as an app", "install");
  item("About Plumilla", "about");

  menu.replaceChildren(...rows);
  menu.hidden = false;
  const r = more.getBoundingClientRect();
  menu.style.top = r.bottom + 6 + "px";
  menu.style.left = Math.max(8, Math.min(r.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 8)) + "px";
  more.setAttribute("aria-expanded", "true");
  $("button", menu)?.focus();
}

function closeMenu() {
  $("#menu").hidden = true;
  $("#btn-more").setAttribute("aria-expanded", "false");
}

function showAbout() {
  const keys = [
    [MOD + "E", "Flip between Write and Read"],
    [MOD + "\\", "Show or hide documents and outline"],
    [`${MOD}B  ${MOD}I  ${MOD}K`, "Bold, italic, link"],
    [MOD + "S", "Save, download or copy"],
    [MOD + "O", "Open a file"],
  ];
  $("#about-keys").replaceChildren(...keys.flatMap(([k, what]) => {
    const dt = document.createElement("dt");
    dt.textContent = k;
    const dd = document.createElement("dd");
    dd.textContent = what;
    return [dt, dd];
  }));
  $("#about").showModal();
}

const commands = {
  new: createBlank,
  open: () => (canPick ? pickFiles() : $("#file-input").click()),
  save() {
    const d = active();
    if (!d) return;
    if (canPick) return saveToDisk(d);
    return caps.downloads ? download("md") : commands.copy();
  },
  saveAs: () => (canPick && active() ? saveToDisk(active(), { as: true }) : commands.save()),
  downloadMd: () => download("md"),
  downloadHtml: () => download("html"),
  copy: () => { const d = active(); if (d) copyText(d.text, "Markdown copied."); },
  copyFormatted,
  print: () => standalone ? window.print() : caps.desktop?.window?.print().catch(() => toast("Printing didn't start. Click the window, then try again.")),
  write: () => setView("write"),
  split: () => setView("split"),
  read: () => setView("read"),
  flip: () => setView(effectiveView() === "read" ? (state.view === "split" && !narrow() ? "split" : "write") : "read"),
  sidebar: toggleSidebar,
  bold: () => wrapWith("**", "bold text"),
  italic: () => wrapWith("*", "italic text"),
  link: insertLink,
  heading: cycleHeading,
  list: () => toggleBlock("list"),
  task: () => toggleBlock("task"),
  quote: () => toggleBlock("quote"),
  code: insertCode,
  install: installApp,
  about: showAbout,
};

// A menu shortcut in the desktop app and the same key in the page can both arrive: run once.
const lastRun = {};
function run(cmd) {
  const now = performance.now();
  if (!commands[cmd] || now - (lastRun[cmd] || -1e9) < 250) return;
  lastRun[cmd] = now;
  if (["bold", "italic", "link", "heading", "list", "task", "quote", "code"].includes(cmd) && effectiveView() === "read") setView(narrow() ? "write" : "split");
  commands[cmd]();
}

function bindInterface() {
  $("#btn-sidebar").addEventListener("click", toggleSidebar);
  $("#scrim").addEventListener("click", () => setDrawer(false));
  $("#btn-new").addEventListener("click", () => { run("new"); setDrawer(false); });
  $("#btn-open").addEventListener("click", () => run("open"));
  $("#btn-save").addEventListener("click", () => run("save"));
  $("#btn-install").addEventListener("click", () => run("install"));
  $("#btn-more").addEventListener("click", (e) => { e.stopPropagation(); if ($("#menu").hidden) openMenu(); else closeMenu(); });
  for (const b of $$("#view-seg button")) b.addEventListener("click", () => setView(b.dataset.view));
  for (const b of $$(".formatbar button")) {
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", () => run(b.dataset.cmd));
  }

  const title = $("#doc-title");
  title.addEventListener("input", () => {
    const d = active();
    if (!d || d.file) return;
    d.name = title.value.trim() || "Untitled";
    d.updated = Date.now();
    d.auto = false;
    persist();
    drawDocs();
  });
  title.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); ed.focus(); } });
  title.addEventListener("blur", refreshChrome);

  $("#file-input").addEventListener("change", (e) => { importFiles([...e.target.files]); e.target.value = ""; });

  document.addEventListener("click", (e) => { if (!$("#menu").hidden && !e.target.closest("#menu")) closeMenu(); });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { closeMenu(); setDrawer(false); return; }
    const mod = isMac ? e.metaKey : e.ctrlKey;
    if (!mod || e.altKey) return;
    const key = e.key.toLowerCase();
    const cmd = e.shiftKey
      ? { s: "saveAs" }[key]
      : { s: "save", o: "open", e: "flip", "\\": "sidebar", 1: "write", 2: "split", 3: "read", p: caps.inApp || standalone ? "print" : null }[key];
    if (cmd) { e.preventDefault(); run(cmd); }
  });

  // Links inside the finished page.
  $("#preview").addEventListener("click", (e) => {
    const a = e.target.closest("a[href]");
    if (!a) return;
    const href = a.getAttribute("href");
    if (href.startsWith("#")) {
      e.preventDefault();
      const target = outline.find((o) => o.slug === safeDecode(href.slice(1)).toLowerCase());
      if (target) scrollPreviewTo(target.el);
    } else if (!/^[a-z][a-z0-9+.-]*:/i.test(href)) {
      e.preventDefault();
      toast("That link points to another file. Open that file to read it here.");
    }
  });

  // Dropping files on the window.
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
  window.addEventListener("dragenter", (e) => { if (hasFiles(e)) { depth++; $("#drop").hidden = false; } });
  window.addEventListener("dragleave", (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; $("#drop").hidden = true; } });
  window.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    $("#drop").hidden = true;
    const files = [...e.dataTransfer.files];
    const items = [...e.dataTransfer.items].filter((x) => x.kind === "file");
    if (!canPick) return importFiles(files);
    // Ask for every handle before the first wait: the browser empties the drop right after it.
    Promise.all(items.map((x) => x.getAsFileSystemHandle())).then(async (dropped) => {
      for (const handle of dropped) if (handle?.kind === "file") await openHandle(handle);
    }).catch(() => importFiles(files));
  });

  // Sheets.
  $("#about-close").addEventListener("click", () => $("#about").close());
  for (const sheet of $$("dialog.sheet")) sheet.addEventListener("click", (e) => { if (e.target === sheet) sheet.close(); });

  // Keep the source column centred, and layouts honest when the window changes size.
  const pane = $("#pane-write");
  new ResizeObserver(() => {
    const w = pane.clientWidth;
    if (!w) return;
    pane.style.setProperty("--ed-gutter", Math.max(20, Math.round((w - 760) / 2)) + "px");
    ed.refresh();
  }).observe(pane);
  window.addEventListener("resize", () => applyView(false));

  // Diagrams are drawn in the page's colours, so redraw when the theme changes.
  new MutationObserver(() => render()).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => render());

  addEventListener("storage", (e) => { if (e.key === STORE_KEY && e.newValue) takeIn(e.newValue); });
  addEventListener("focus", () => { const d = active(); if (d?.file) refreshFromDisk(d); });
  addEventListener("pagehide", writeState);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") writeState(); });
}

/* ---------- start ---------- */

function start(carried = {}) {
  loadState();
  if (!state.docs.length) {
    const { text } = normalize($("#welcome-doc").textContent.trim() + "\n");
    state.activeId = newDoc({ name: "Welcome to Plumilla", text, auto: true }).id;
  }
  if (!active()) state.activeId = state.docs[0].id;

  // A new version of this page reloads it: put back what was being typed.
  if (carried && typeof carried.text === "string") {
    const d = state.docs.find((x) => x.id === carried.id);
    if (d) { d.text = carried.text; state.activeId = d.id; }
  }

  setupMarkdown();
  applyTheme();
  app.dataset.sidebar = state.sidebar ? "open" : "closed";
  ed = createEditor($("#editor"), onEdit);
  ed.set(active().text);
  bindInterface();
  bindScrolling();
  applyView(false);
  render();
  refreshChrome();
  document.fonts?.ready.then(() => ed.refresh());

  window.claude?.hot?.snapshot?.(() => ({ id: state.activeId, text: active()?.text ?? "" }));

  const use = (name) => {
    try { return Promise.resolve(window.claude?.use?.(name)).catch(() => null); } catch { return Promise.resolve(null); }
  };
  if (standalone) { setupWebsite(); refreshChrome(); return; }
  use("downloads").then((d) => { caps.downloads = d || null; drawAppMenu(); refreshChrome(); });
  use("desktop").then(setupDesktop).catch(() => {});
}

const hot = window.claude?.hot;
if (hot?.ready) hot.ready(start);
else start(hot?.data ?? {});
