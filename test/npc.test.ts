// Offline tests for the NPC kit: global fetch is a fake OpenRouter, so nothing is billed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIN_LINES, dialoguePrompt, loadCast, moodsFor, parseDialogue, type Cast } from "../src/app/cast.ts";
import { exportCast, type Manifest } from "../src/app/export.ts";
import { installFakeOpenRouter } from "../src/app/fake-openrouter.ts";
import { mockDialogue } from "../src/app/mock.ts";
import { buildCharacter, readState, starTake } from "../src/app/npc.ts";

const FAST = { pollIntervalMs: 1, retryBaseMs: 1 };
const quiet = () => {};
process.env.OPENROUTER_API_KEY = "test-key";

async function cast(): Promise<Cast> {
  return loadCast("samples/saltglass.json");
}

async function temp() {
  const dir = await mkdtemp(join(tmpdir(), "npc-test-"));
  return { work: join(dir, "work"), out: join(dir, "export"), cleanup: () => rm(dir, { recursive: true, force: true }) };
}

const count = (calls: { method: string; path: string }[], path: string) => calls.filter((c) => c.method === "POST" && c.path === path).length;

test("one character: portrait, 24 lines, every line voiced, 5 moods x 2 takes", async () => {
  const { work, cleanup } = await temp();
  const fake = installFakeOpenRouter({ reply: mockDialogue });
  try {
    const c = await cast();
    const r = await buildCharacter(c, c.characters[0]!, { work, client: FAST, say: quiet });
    assert.equal(r.failures.length, 0);
    assert.equal(r.lines.length, 24);
    assert.equal(r.voiced, 24);
    assert.equal(r.takes.length, 10);
    assert.equal(count(fake.calls, "/api/v1/audio/speech"), 24);
    assert.equal(count(fake.calls, "/api/v1/videos"), 10);
    // Two chat calls: the portrait (image) and the dialogue (JSON).
    const chats = fake.calls.filter((x) => x.path === "/api/v1/chat/completions");
    assert.equal(chats.length, 2);
    assert.deepEqual(chats[1]!.body.response_format, { type: "json_object" });
    const speech = fake.calls.find((x) => x.path === "/api/v1/audio/speech")!.body;
    assert.equal(speech.voice, "alice");
    assert.equal(speech.model, "elevenlabs/eleven-v4-turbo");
    const s = await readState(join(work, "oda-venn"));
    assert.deepEqual(s?.starred, { neutral: 1, happy: 1, angry: 1, sad: 1, surprised: 1 });
  } finally {
    fake.restore();
    await cleanup();
  }
});

test("a rerun pays for nothing that exists", async () => {
  const { work, cleanup } = await temp();
  const fake = installFakeOpenRouter({ reply: mockDialogue });
  try {
    const c = await cast();
    await buildCharacter(c, c.characters[1]!, { work, client: FAST, say: quiet });
    const before = fake.calls.filter((x) => x.method === "POST").length;
    const again = await buildCharacter(c, c.characters[1]!, { work, client: FAST, say: quiet });
    assert.equal(fake.calls.filter((x) => x.method === "POST").length, before);
    assert.equal(again.plannedUsd, 0);
    assert.equal(again.bill.totalUsd, 0);
    assert.equal(again.lines.length, 24);
  } finally {
    fake.restore();
    await cleanup();
  }
});

test("a changed voice re-voices the lines but keeps the dialogue", async () => {
  const { work, cleanup } = await temp();
  const fake = installFakeOpenRouter({ reply: mockDialogue });
  try {
    const c = await cast();
    const ch = c.characters[0]!;
    await buildCharacter(c, ch, { work, client: FAST, say: quiet, skipLoops: true });
    const other = { ...ch, voice: { ...ch.voice, voice: "laura" } };
    await buildCharacter(c, other, { work, client: FAST, say: quiet, skipLoops: true });
    assert.equal(count(fake.calls, "/api/v1/audio/speech"), 48);
    const dialogueCalls = fake.calls.filter((x) => x.path === "/api/v1/chat/completions" && x.body.response_format);
    assert.equal(dialogueCalls.length, 1);
  } finally {
    fake.restore();
    await cleanup();
  }
});

test("editing a mood animation or the look keeps the paid dialogue", async () => {
  const { work, cleanup } = await temp();
  const fake = installFakeOpenRouter({ reply: mockDialogue });
  try {
    const c = await cast();
    const ch = c.characters[0]!;
    await buildCharacter(c, ch, { work, client: FAST, say: quiet, skipLoops: true });
    // Same values in a different key order, a new animation prompt and a new look.
    const reordered = Object.fromEntries(Object.entries(ch).reverse()) as typeof ch;
    const edited = { ...reordered, look: `${ch.look} Wears a red scarf.`, moods: { ...(ch.moods ?? {}), happy: "Laughs and claps once." } };
    await buildCharacter(c, edited, { work, client: FAST, say: quiet, skipLoops: true });
    const dialogueCalls = fake.calls.filter((x) => x.path === "/api/v1/chat/completions" && x.body.response_format);
    assert.equal(dialogueCalls.length, 1);
    assert.equal(count(fake.calls, "/api/v1/audio/speech"), 24); // nothing re-voiced
  } finally {
    fake.restore();
    await cleanup();
  }
});

test("an unusable dialogue draft is not voiced", async () => {
  const { work, cleanup } = await temp();
  const fake = installFakeOpenRouter({ reply: () => JSON.stringify({ lines: [{ situation: "greet", mood: "happy", text: "Hi." }] }) });
  try {
    const c = await cast();
    await assert.rejects(buildCharacter(c, c.characters[0]!, { work, client: FAST, say: quiet }), /1 usable lines/);
    assert.equal(count(fake.calls, "/api/v1/audio/speech"), 0);
    assert.equal(count(fake.calls, "/api/v1/videos"), 0);
  } finally {
    fake.restore();
    await cleanup();
  }
});

test("a bad key on speech stops the rest of the lines", async () => {
  const { work, cleanup } = await temp();
  const fake = installFakeOpenRouter({ reply: mockDialogue, failWith: (_m, p) => (p === "/api/v1/audio/speech" ? 402 : undefined) });
  try {
    const c = await cast();
    const r = await buildCharacter(c, c.characters[0]!, { work, client: FAST, say: quiet, skipLoops: true });
    assert.ok(count(fake.calls, "/api/v1/audio/speech") <= 3, "only the first wave was sent");
    assert.equal(r.voiced, 0);
    assert.ok(r.failures.some((f) => /not sent/.test(f)));
  } finally {
    fake.restore();
    await cleanup();
  }
});

test("a 5xx on mischief submits stops the loop batch and blocks resubmits", async () => {
  const { work, cleanup } = await temp();
  const fake = installFakeOpenRouter({ reply: mockDialogue, failWith: (m, p) => (m === "POST" && p === "/api/v1/videos" ? 503 : undefined) });
  try {
    const c = await cast();
    const r = await buildCharacter(c, c.characters[0]!, { work, client: FAST, say: quiet, skipVoice: true });
    const posts = count(fake.calls, "/api/v1/videos");
    assert.ok(posts >= 3 && posts <= 5, `got ${posts}`);
    assert.equal(r.failures.length, 10);
    assert.ok(r.failures.some((f) => /batch stopped/.test(f)));
  } finally {
    fake.restore();
    await cleanup();
  }
});

test("a dry run makes nothing and prices the character", async () => {
  const { work, cleanup } = await temp();
  const fake = installFakeOpenRouter();
  try {
    const c = await cast();
    const r = await buildCharacter(c, c.characters[0]!, { work, dryRun: true, say: quiet });
    assert.equal(fake.calls.length, 0);
    // Portrait 0.14 + dialogue 0.003 + 24 lines x 90 chars x 0.00004 + 10 takes x 0.015
    assert.equal(r.plannedUsd, 0.3794);
  } finally {
    fake.restore();
    await cleanup();
  }
});

test("export writes a manifest per character, a cast file and a preview page", async () => {
  const { work, out, cleanup } = await temp();
  const fake = installFakeOpenRouter({ reply: mockDialogue });
  try {
    const c = await cast();
    await buildCharacter(c, c.characters[0]!, { work, client: FAST, say: quiet });
    const ex = await exportCast(c, work, out, { webm: false, say: quiet });
    assert.deepEqual(ex.missing, ["Tumble: not built yet", "Marshal Corran: not built yet"]);
    const m = JSON.parse(await readFile(join(out, "oda-venn", "manifest.json"), "utf8")) as Manifest;
    assert.equal(m.lines.length, 24);
    assert.deepEqual(Object.keys(m.loops).sort(), ["angry", "happy", "neutral", "sad", "surprised"]);
    for (const l of m.lines) {
      assert.ok(l.audio && existsSync(join(out, "oda-venn", l.audio)), `${l.id} audio`);
      assert.equal(l.loop, m.loops[l.mood]!.mp4);
    }
    assert.ok(existsSync(join(out, "oda-venn", m.portrait)));
    assert.match(m.note, /not lip sync/);
    const castFile = JSON.parse(await readFile(join(out, "cast.json"), "utf8"));
    assert.deepEqual(castFile.characters, [{ name: "Oda Venn", slug: "oda-venn", role: "water merchant", manifest: "oda-venn/manifest.json" }]);
    const html = await readFile(join(out, "index.html"), "utf8");
    assert.match(html, /Saltglass Bazaar/);
    assert.ok(!html.includes("</script><script"), "the inlined data cannot close the script tag");
  } finally {
    fake.restore();
    await cleanup();
  }
});

test("a mood with no take falls back to the neutral loop in the manifest", async () => {
  const { work, out, cleanup } = await temp();
  const c = await cast();
  // Fail the angry take by its prompt, not by call order: takes run in parallel, so the
  // second submit can be any mood, including neutral, which has nothing to fall back to.
  const lost = "angry";
  const anger = moodsFor(c.characters[0]!).find((m) => m.id === lost)!.prompt;
  const fake = installFakeOpenRouter({ reply: mockDialogue, failWith: (m, p, body) => (m === "POST" && p === "/api/v1/videos" && body?.prompt === anger ? 400 : undefined) });
  try {
    const r = await buildCharacter(c, c.characters[0]!, { work, client: FAST, say: quiet, takes: 1 });
    assert.deepEqual(r.takes.filter((t) => t.error).map((t) => t.plan.mood), [lost]);
    const ex = await exportCast(c, work, out, { webm: false, say: quiet });
    assert.ok(ex.missing.includes(`Oda Venn: no ${lost} loop`));
    const m = ex.manifests[0]!;
    for (const l of m.lines.filter((x) => x.mood === lost)) assert.equal(l.loop, m.loops.neutral!.mp4);
  } finally {
    fake.restore();
    await cleanup();
  }
});

test("starring a take changes what export uses", async () => {
  const { work, out, cleanup } = await temp();
  const fake = installFakeOpenRouter({ reply: mockDialogue });
  try {
    const c = await cast();
    await buildCharacter(c, c.characters[0]!, { work, client: FAST, say: quiet, skipVoice: true });
    await starTake(work, c, "oda-venn", "angry", 2);
    const ex = await exportCast(c, work, out, { webm: false, say: quiet });
    assert.equal(ex.manifests[0]!.loops.angry!.take, 2);
    await assert.rejects(starTake(work, c, "oda-venn", "angry", 3), /has not been made/);
  } finally {
    fake.restore();
    await cleanup();
  }
});

test("parseDialogue drops bad lines, dedupes, numbers by situation and needs enough lines", () => {
  const good = Array.from({ length: MIN_LINES }, (_, i) => ({ situation: "greet", mood: "happy", text: `Hello number ${i}.` }));
  const lines = parseDialogue({
    lines: [
      ...good,
      { situation: "dance", mood: "happy", text: "Unknown situation." },
      { situation: "trade", mood: "furious", text: "Unknown mood becomes neutral." },
      { situation: "greet", mood: "happy", text: "Hello number 0." },
      { situation: "farewell", mood: "sad", text: "x".repeat(500) },
    ],
  });
  assert.equal(lines.length, MIN_LINES + 1);
  assert.equal(lines[0]!.id, "greet-01");
  assert.equal(lines[MIN_LINES - 1]!.id, `greet-${String(MIN_LINES).padStart(2, "0")}`);
  assert.deepEqual(lines.at(-1), { id: "trade-01", situation: "trade", mood: "neutral", text: "Unknown mood becomes neutral." });
  assert.throws(() => parseDialogue({ lines: good.slice(1) }), /need at least/);
  assert.throws(() => parseDialogue("not json"), /0 usable lines/);
});

test("the dialogue prompt asks for the count, the situations and JSON", async () => {
  const c = await cast();
  const p = dialoguePrompt(c, c.characters[2]!, 30);
  assert.match(p.system, /exactly 30 short lines for Marshal Corran/);
  assert.match(p.system, /greet, trade, quest, farewell, hurt/);
  assert.match(p.system, /Reply only with JSON/);
});

test("cast files are checked", async () => {
  const dir = await mkdtemp(join(tmpdir(), "npc-file-"));
  try {
    const f = join(dir, "c.json");
    const base = { title: "T", world: "W", style: "S", setting: "S" };
    await writeFile(f, JSON.stringify({ ...base, characters: [] }));
    await assert.rejects(loadCast(f), /at least one character/);
    const ch = { name: "A", role: "r", personality: "p", look: "l", voice: { voice: "v" } };
    await writeFile(f, JSON.stringify({ ...base, characters: [ch, { ...ch }] }));
    await assert.rejects(loadCast(f), /share the name/);
    await writeFile(f, JSON.stringify({ ...base, characters: [{ ...ch, voice: undefined }] }));
    await assert.rejects(loadCast(f), /needs "voice"/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a build that throws after paying keeps what it paid on the caller's bill", async () => {
  const { work, cleanup } = await temp();
  const fake = installFakeOpenRouter({ reply: () => "not json at all" });
  try {
    const c = await cast();
    const { Bill } = await import("../src/app/media.ts");
    const bill = new Bill();
    await assert.rejects(buildCharacter(c, c.characters[0]!, { work, client: FAST, say: quiet, bill }));
    // The dialogue call went through (its reply was not JSON), so it is billed too.
    assert.deepEqual(bill.lines.map((l) => l.what), ["oda-venn portrait", "oda-venn dialogue"]);
    assert.equal(count(fake.calls, "/api/v1/audio/speech"), 0);
  } finally {
    fake.restore();
    await cleanup();
  }
});

test("a changed look makes a new portrait; the same look reuses it", async () => {
  const { work, cleanup } = await temp();
  const fake = installFakeOpenRouter({ reply: mockDialogue });
  try {
    const c = await cast();
    const ch = c.characters[0]!;
    const opts = { work, client: FAST, say: quiet, skipVoice: true, skipLoops: true, skipDialogue: true };
    await buildCharacter(c, ch, opts);
    const first = (await readState(join(work, "oda-venn")))!.portrait;
    await buildCharacter(c, ch, opts);
    const images = () => fake.calls.filter((x) => x.path === "/api/v1/chat/completions" && x.body.modalities).length;
    assert.equal(images(), 1);
    await buildCharacter(c, { ...ch, look: ch.look + " A red scarf." }, opts);
    assert.equal(images(), 2);
    const second = (await readState(join(work, "oda-venn")))!.portrait;
    assert.notEqual(second, first);
    assert.ok(existsSync(join(work, "oda-venn", first)), "the old portrait is kept");
    // Back to the first look: its portrait is found by its inputs, not paid for again.
    await buildCharacter(c, ch, opts);
    assert.equal(images(), 2);
    assert.equal((await readState(join(work, "oda-venn")))!.portrait, first);
  } finally {
    fake.restore();
    await cleanup();
  }
});

test("a bad take count fails before anything is paid for or saved", async () => {
  const { work, cleanup } = await temp();
  const fake = installFakeOpenRouter({ reply: mockDialogue });
  try {
    const c = await cast();
    await assert.rejects(buildCharacter(c, c.characters[0]!, { work, client: FAST, say: quiet, takes: 5 }), /--takes must be 1 to 4/);
    assert.equal(fake.calls.length, 0);
    assert.equal(await readState(join(work, "oda-venn")), undefined);
  } finally {
    fake.restore();
    await cleanup();
  }
});

test("a new loop MP4 drops the old WebM, even on an export without WebM", async () => {
  const { work, out, cleanup } = await temp();
  const fake = installFakeOpenRouter({ reply: mockDialogue, ffmpeg: true });
  try {
    const c = await cast();
    await buildCharacter(c, c.characters[0]!, { work, client: FAST, say: quiet, skipVoice: true });
    await exportCast(c, work, out, { webm: true, say: quiet });
    const webm = join(out, "oda-venn", "loops", "angry.webm");
    assert.ok(existsSync(webm));
    // The fake makes identical takes, so stand in for a different take by changing the exported
    // MP4: the next export sees a different source and copies it again.
    await writeFile(join(out, "oda-venn", "loops", "angry.mp4"), "an older take");
    await exportCast(c, work, out, { webm: false, say: quiet });
    assert.ok(!existsSync(webm), "the WebM of the old take is gone");
    assert.ok(existsSync(join(out, "oda-venn", "loops", "happy.webm")), "unchanged moods keep theirs");
  } finally {
    fake.restore();
    await cleanup();
  }
});

test("a model override is part of the portrait and dialogue keys", async () => {
  const { work, cleanup } = await temp();
  const fake = installFakeOpenRouter({ reply: mockDialogue });
  try {
    const c = await cast();
    const ch = c.characters[0]!;
    const opts = { work, client: FAST, say: quiet, skipVoice: true, skipLoops: true };
    await buildCharacter(c, ch, { ...opts, call: { model: "vendor/model-a" } });
    await buildCharacter(c, ch, { ...opts, call: { model: "vendor/model-b" } });
    await buildCharacter(c, ch, { ...opts, call: { model: "vendor/model-b" } }); // same override: all cached
    const chats = fake.calls.filter((x) => x.path === "/api/v1/chat/completions");
    assert.deepEqual(chats.map((x) => x.body.model), ["vendor/model-a", "vendor/model-a", "vendor/model-b", "vendor/model-b"]);
  } finally {
    fake.restore();
    await cleanup();
  }
});

test("every new speech line and loop take prints its cost and time", async () => {
  const { work, cleanup } = await temp();
  const fake = installFakeOpenRouter({ reply: mockDialogue });
  try {
    const c = await cast();
    const said: string[] = [];
    await buildCharacter(c, c.characters[0]!, { work, client: FAST, say: (l) => said.push(l), takes: 1 });
    assert.equal(said.filter((l) => /^ {2}\w+-\d{2}: \$\d+\.\d{4}.*, \d+\.\d s$/.test(l)).length, 24);
    assert.equal(said.filter((l) => /done in \d+ s, \$\d+\.\d{3}/.test(l)).length, 5);
    assert.equal(count(fake.calls, "/api/v1/videos"), 5);
  } finally {
    fake.restore();
    await cleanup();
  }
});
