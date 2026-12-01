/**
 * The static preview page written to export/index.html. It needs no server: the cast data is
 * inlined, and the loops and audio are relative files, so it opens straight from disk.
 * Direction and tokens: DESIGN.md.
 */

import type { Manifest } from "./export.ts";

export function previewHtml(title: string, manifests: Manifest[]): string {
  const data = JSON.stringify(manifests).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}, NPC preview</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,400..700&display=swap" rel="stylesheet">
<style>
:root {
  --bone: #ece6da; --bone-2: #e1d8c6; --ink: #1d2226; --ink-2: #4f565b; --line: #c9bea9;
  --coral: #b4442c; --coral-ink: #fff6ee; --sky: #2b6c9e; --bad: #9c2416; --r: 8px;
}
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--bone); color: var(--ink); }
body { font: 16px/1.5 "Bricolage Grotesque", system-ui, sans-serif; font-style: normal; font-variant-numeric: tabular-nums; }
::selection { background: var(--coral); color: var(--coral-ink); }
:focus-visible { outline: 3px solid var(--sky); outline-offset: 2px; }
header { padding: 20px 24px 16px; border-bottom: 1px solid var(--ink); }
h1 { margin: 0; font-size: 1.75rem; line-height: 1.15; letter-spacing: -0.01em; }
header p { margin: 4px 0 0; color: var(--ink-2); max-width: 70ch; }
nav { display: flex; flex-wrap: wrap; gap: 8px; padding: 16px 24px 0; }
nav button { font: inherit; font-weight: 600; padding: 8px 14px; border: 1px solid var(--ink); border-radius: 999px; background: transparent; color: var(--ink); cursor: pointer; min-height: 40px; }
nav button[aria-pressed="true"] { background: var(--ink); color: var(--bone); }
main { display: grid; grid-template-columns: minmax(0, 3fr) minmax(320px, 2fr); gap: 24px 40px; padding: 24px; max-width: 1400px; }
.stage { position: relative; aspect-ratio: 16 / 9; background: var(--ink); border-radius: var(--r); overflow: hidden; border: 1px solid var(--ink); }
.stage img, .stage video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; opacity: 0; transition: opacity 160ms cubic-bezier(0.16, 1, 0.3, 1); }
.stage .on { opacity: 1; }
.who h2 { margin: 16px 0 0; font-size: 1.25rem; }
.who p { margin: 2px 0 0; color: var(--ink-2); }
.who .now { color: var(--ink); font-weight: 600; margin-top: 8px; }
.lines { max-height: min(75vh, 760px); overflow-y: auto; scrollbar-color: var(--line) transparent; }
.lines h3 { margin: 24px 0 8px; font-size: 1rem; }
.lines h3:first-child { margin-top: 0; }
.lines ol { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
.lines button { width: 100%; text-align: left; font: inherit; color: var(--ink); background: transparent; border: 0; border-radius: 6px; padding: 8px 10px; cursor: pointer; display: grid; grid-template-columns: 5.5rem 1fr; gap: 8px; }
.lines button:hover { background: var(--bone-2); }
.lines button[aria-current="true"] { background: var(--ink); color: var(--bone); }
.lines button[aria-current="true"] .mood { color: #f3b8a4; }
.lines button:disabled { color: var(--ink-2); cursor: not-allowed; }
.mood { color: var(--coral); font-weight: 600; font-size: 0.875rem; padding-top: 1px; }
.empty { padding: 24px; }
@media (max-width: 860px) {
  main { grid-template-columns: 1fr; padding: 16px; }
  header, nav { padding-left: 16px; padding-right: 16px; }
  .lines { max-height: none; }
  /* Keep the loop in view while scrolling the lines. */
  main > section:first-child { position: sticky; top: 0; z-index: 1; background: var(--bone); padding: 8px 0; }
  .who h2 { margin-top: 8px; }
}
@media (prefers-reduced-motion: reduce) { .stage img, .stage video { transition: none; } }
</style>
</head>
<body>
<header>
  <h1>${esc(title)}</h1>
  <p>Click a line to hear it with its mood loop. Mood loops are not lip sync: the mouth moves on its own.</p>
</header>
<nav id="cast" aria-label="Characters"></nav>
<main id="main"></main>
<script id="data" type="application/json">${data}</script>
<script>
const cast = JSON.parse(document.getElementById("data").textContent);
const SITUATIONS = { greet: "Greet", trade: "Trade", quest: "Quest", farewell: "Farewell", hurt: "Hurt" };
const audio = new Audio();
let current = null;

function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
}

function showLoop(stage, src) {
  for (const v of stage.querySelectorAll("video, img")) {
    const on = v.tagName === "VIDEO" ? v.dataset.src === src : !stage.querySelector('video[data-src="' + src + '"]');
    v.classList.toggle("on", on);
    if (v.tagName === "VIDEO") on ? v.play().catch(() => {}) : v.pause();
  }
}

function render(m) {
  current = m;
  document.querySelectorAll("#cast button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.slug === m.slug)));
  const main = document.getElementById("main");
  const stage = el("div", { className: "stage" }, el("img", { src: m.slug + "/" + m.portrait, alt: m.name }));
  for (const [mood, loop] of Object.entries(m.loops)) {
    const v = el("video", { muted: true, loop: true, playsInline: true, preload: "auto" });
    v.dataset.src = loop.mp4;
    v.setAttribute("aria-hidden", "true");
    if (loop.webm) v.append(el("source", { src: m.slug + "/" + loop.webm, type: "video/webm" }));
    v.append(el("source", { src: m.slug + "/" + loop.mp4, type: "video/mp4" }));
    stage.append(v);
  }
  const now = el("p", { className: "now" }, "Neutral");
  now.setAttribute("aria-live", "polite");
  const who = el("div", { className: "who" }, el("h2", {}, m.name), el("p", {}, m.role + " · voice " + m.voice.voice + " on " + m.voice.model), now);
  const neutral = m.loops.neutral ? m.loops.neutral.mp4 : null;
  const list = el("div", { className: "lines" });
  if (!m.lines.length) list.append(el("p", {}, "No dialogue yet. Run npm run cast for this character."));
  for (const [sit, label] of Object.entries(SITUATIONS)) {
    const lines = m.lines.filter((l) => l.situation === sit);
    if (!lines.length) continue;
    const ol = el("ol");
    for (const l of lines) {
      const b = el("button", { type: "button", disabled: !l.audio, title: l.audio ? l.id : "Not voiced yet" }, el("span", { className: "mood" }, l.mood), el("span", {}, l.text));
      b.addEventListener("click", () => {
        list.querySelectorAll("button").forEach((x) => x.removeAttribute("aria-current"));
        b.setAttribute("aria-current", "true");
        showLoop(stage, l.loop);
        now.textContent = l.mood[0].toUpperCase() + l.mood.slice(1) + ", " + l.id;
        audio.src = m.slug + "/" + l.audio;
        audio.onended = () => { showLoop(stage, neutral); now.textContent = "Neutral"; b.removeAttribute("aria-current"); };
        audio.play().catch(() => {});
      });
      ol.append(el("li", {}, b));
    }
    list.append(el("h3", {}, label), ol);
  }
  main.replaceChildren(el("section", { ariaLabel: "Character" }, stage, who), el("section", { ariaLabel: "Lines" }, list));
  showLoop(stage, neutral);
}

const nav = document.getElementById("cast");
for (const m of cast) {
  const b = el("button", { type: "button" }, m.name);
  b.dataset.slug = m.slug;
  b.addEventListener("click", () => { audio.pause(); render(m); });
  nav.append(b);
}
if (cast.length) render(cast[0]);
else document.getElementById("main").replaceChildren(el("p", { className: "empty" }, "Nothing exported yet. Run npm run cast, then npm run export."));
</script>
</body>
</html>
`;
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}
