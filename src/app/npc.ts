/**
 * Builds one character of the cast, in four paid steps, each cached so a rerun pays only for
 * what is missing:
 *
 *   1. portrait   one 16:9 still with the cast's shared style line (or your own art)
 *   2. dialogue   20 to 40 lines tagged by situation and mood, from a chat model, as JSON
 *   3. voice      every line spoken in the character's fixed voice, cached by model+voice+text
 *   4. loops      mischief takes for neutral, happy, angry, sad and surprised, ping-ponged
 *
 * Everything lands in work/<slug>/. `npm run export` turns it into files a game loads.
 */

import { existsSync, readdirSync } from "node:fs";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { estimateCostUsd, mapWithConcurrency, type ClientOptions, type Duration, type Resolution } from "../mischief.ts";
import {
  MOOD_IDS,
  dialoguePrompt,
  moodsFor,
  parseDialogue,
  portraitPrompt,
  slugify,
  voiceOf,
  type Cast,
  type CastCharacter,
  type Line,
  type MoodId,
} from "./cast.ts";
import { estimateTakesUsd, makeTakes, planTakes, takeState, type TakePlan, type TakeResult } from "./loops.ts";
import { Bill, hasFfmpeg, hashOf, logRun, padTo169, writeAtomic } from "./media.ts";
import { OpenRouterError, PRICES, chatJson, chatModel, imageModel, isFatal, makeStill, speak, type CallOptions } from "./openrouter.ts";

/** A rough line length for estimates before the dialogue exists. */
const EST_LINE_CHARS = 90;

export interface CharacterState {
  name: string;
  slug: string;
  role: string;
  portrait: string;
  /** Hash of what made the portrait (model and prompt, or the supplied image), so a changed look makes a new one. */
  portraitKey?: string;
  /** "image" when the user supplied the art: kept on later runs without --image. */
  portraitSource?: "image" | "model";
  takes: number;
  duration: Duration;
  resolution: Resolution;
  starred: Partial<Record<MoodId, number>>;
  /** The dialogue file in use, under work/<slug>/. */
  dialogue?: string;
  voice: { model: string; voice: string };
  mock?: boolean;
}

export interface BuildOptions {
  work: string;
  takes?: number;
  lines?: number;
  duration?: Duration;
  resolution?: Resolution;
  /** Your own art for this character instead of a generated portrait. */
  image?: string;
  dryRun?: boolean;
  skipVoice?: boolean;
  skipLoops?: boolean;
  skipDialogue?: boolean;
  mock?: boolean;
  client?: ClientOptions;
  call?: CallOptions;
  say?: (line: string) => void;
  /** Costs are added here as they happen, so a caller still has them if the build throws. */
  bill?: Bill;
}

export interface BuildResult {
  slug: string;
  bill: Bill;
  plannedUsd: number;
  lines: Line[];
  voiced: number;
  takes: TakeResult[];
  failures: string[];
}

export function workDir(work: string, slug: string): string {
  if (!/^[a-z0-9-]{1,40}$/.test(slug)) throw new Error(`Bad character name: ${slug}`);
  return join(work, slug);
}

export async function readState(dir: string): Promise<CharacterState | undefined> {
  const f = join(dir, "state.json");
  return existsSync(f) ? (JSON.parse(await readFile(f, "utf8")) as CharacterState) : undefined;
}

async function writeState(dir: string, s: CharacterState): Promise<void> {
  await writeAtomic(join(dir, "state.json"), JSON.stringify(s, null, 2) + "\n");
}

/** Keyed by the request itself, so editing a mood prompt, the look or the voice keeps the paid draft. */
export function dialogueFile(cast: Cast, ch: CastCharacter, count: number, model = chatModel()): string {
  const p = dialoguePrompt(cast, ch, count);
  return `dialogue-${hashOf(model, p.system, p.user).slice(0, 12)}.json`;
}

export function speechFile(dir: string, voice: { model: string; voice: string; instructions?: string }, text: string): { key: string; existing?: string } {
  const key = hashOf(voice.model, voice.voice, voice.instructions ?? "", text).slice(0, 16);
  const existing = ["mp3", "wav", "ogg"].map((e) => `${key}.${e}`).find((f) => existsSync(join(dir, "speech", f)));
  return { key, existing };
}

export async function takesFor(dir: string, ch: CastCharacter, s: Pick<CharacterState, "portrait" | "takes" | "duration" | "resolution">): Promise<TakePlan[]> {
  const portrait = new Uint8Array(await readFile(join(dir, s.portrait)));
  return planTakes(portrait, moodsFor(ch), s.takes, join(dir, "takes"), s.duration, s.resolution);
}

export async function buildCharacter(cast: Cast, ch: CastCharacter, opts: BuildOptions): Promise<BuildResult> {
  const say = opts.say ?? console.log;
  const slug = slugify(ch.name);
  const dir = workDir(opts.work, slug);
  const log = join(opts.work, "runs.jsonl");
  const bill = opts.bill ?? new Bill();
  const failures: string[] = [];
  const prev = await readState(dir);
  const takes = opts.takes ?? prev?.takes ?? 2;
  const duration = opts.duration ?? prev?.duration ?? 3;
  const resolution = opts.resolution ?? prev?.resolution ?? "480p";
  const count = opts.lines ?? 24;
  if (!Number.isInteger(count) || count < 20 || count > 40) throw new Error(`--lines must be 20 to 40, got ${count}.`);
  // Checked here, before anything is paid for or saved (planTakes checks it again later).
  if (!Number.isInteger(takes) || takes < 1 || takes > 4) throw new Error(`--takes must be 1 to 4, got ${takes}.`);
  const voice = voiceOf(ch);
  const portraitKey = opts.image
    ? hashOf("image", new Uint8Array(await readFile(opts.image))).slice(0, 12)
    : hashOf(opts.call?.model ?? imageModel(), portraitPrompt(cast, ch)).slice(0, 12); // the model actually used
  const prevPortrait = prev?.portrait && existsSync(join(dir, prev.portrait)) ? prev.portrait : undefined;
  // Reuse the portrait only if it came from the same inputs. Art the user supplied is kept until
  // they pass a new --image; a portrait from before keys existed is kept rather than paid for again.
  // An earlier portrait made from these same inputs (look A, then B, then A again) is reused too.
  const sameInputs = existsSync(dir) ? readdirSync(dir).find((f) => f.startsWith(`portrait-${portraitKey}.`)) : undefined;
  const portraitOk = prevPortrait &&
    (prev!.portraitKey === portraitKey || (!opts.image && (prev!.portraitSource === "image" || !prev!.portraitKey)))
    ? prevPortrait
    : sameInputs;
  const dFile = dialogueFile(cast, ch, count, opts.call?.model ?? chatModel());
  const haveDialogue = existsSync(join(dir, dFile));

  // Price everything before spending.
  let planned = 0;
  if (!portraitOk && !opts.image) planned += PRICES.stillUsd;
  if (!opts.skipDialogue && !haveDialogue) planned += 0.003;
  if (!opts.skipVoice) {
    if (haveDialogue) {
      const lines = parseDialogue(JSON.parse(await readFile(join(dir, dFile), "utf8")));
      planned += lines.filter((l) => !speechFile(dir, voice, l.text).existing).reduce((s, l) => s + l.text.length * PRICES.speechPerChar, 0);
    } else if (!opts.skipDialogue) {
      planned += count * EST_LINE_CHARS * PRICES.speechPerChar;
    }
  }
  if (!opts.skipLoops) {
    planned += portraitOk
      ? estimateTakesUsd(await takesFor(dir, ch, { portrait: portraitOk, takes, duration, resolution }))
      : MOOD_IDS.length * takes * estimateCostUsd(duration, resolution);
  }
  const plannedUsd = Math.round(planned * 10_000) / 10_000;
  say(`${ch.name} (${ch.role}): estimated $${plannedUsd.toFixed(3)}${opts.mock ? " (mock: nothing is billed)" : ""}`);
  if (opts.dryRun) {
    if (!portraitOk && !opts.image) say(`  portrait prompt:\n${indent(portraitPrompt(cast, ch))}`);
    if (!haveDialogue && !opts.skipDialogue) say(`  dialogue prompt:\n${indent(dialoguePrompt(cast, ch, count).system)}`);
    say(`  voice: ${voice.model} / ${voice.voice}; loops: ${MOOD_IDS.length} moods x ${takes} takes, ${duration} s ${resolution}`);
    return { slug, bill, plannedUsd, lines: [], voiced: 0, takes: [], failures };
  }

  // 1. Portrait
  let portrait = portraitOk;
  const reusedPrev = portraitOk !== undefined && portraitOk === prevPortrait;
  let portraitSource = reusedPrev ? prev?.portraitSource : portraitOk ? (opts.image ? "image" : "model") : undefined;
  let usedKey = reusedPrev ? prev?.portraitKey : portraitOk ? portraitKey : undefined;
  if (!portrait) {
    usedKey = portraitKey;
    await mkdir(dir, { recursive: true });
    if (opts.image) {
      portraitSource = "image";
      if (await hasFfmpeg()) {
        portrait = `portrait-${portraitKey}.png`;
        await padTo169(opts.image, join(dir, portrait));
      } else {
        portrait = `portrait-${portraitKey}${extname(opts.image).toLowerCase()}`;
        await copyFile(opts.image, join(dir, portrait));
      }
    } else {
      portraitSource = "model";
      const still = await paidOrBilled(makeStill(portraitPrompt(cast, ch), opts.call), bill, log, `${slug} portrait`, "portrait", slug);
      portrait = `portrait-${portraitKey}.${still.value.mime === "image/jpeg" ? "jpg" : still.value.mime === "image/webp" ? "webp" : "png"}`;
      await writeAtomic(join(dir, portrait), still.value.bytes);
      const usd = bill.add(`${slug} portrait`, still.costUsd, still.estimatedCostUsd, still.wallTimeMs);
      await logRun(log, { kind: "portrait", character: slug, model: still.model, cost_usd: still.costUsd, estimated_cost_usd: still.estimatedCostUsd, wall_time_s: still.wallTimeMs / 1000 });
      say(`  portrait: $${usd.toFixed(3)}${still.costUsd === null ? " (estimated)" : ""}, ${(still.wallTimeMs / 1000).toFixed(0)} s`);
    }
  }
  const state: CharacterState = {
    name: ch.name, slug, role: ch.role, portrait, portraitKey: usedKey, portraitSource, takes, duration, resolution,
    starred: prev?.starred ?? {}, dialogue: prev?.dialogue, voice: { model: voice.model, voice: voice.voice }, mock: opts.mock || undefined,
  };
  await writeState(dir, state);

  // 2. Dialogue
  let lines: Line[] = [];
  if (haveDialogue) {
    lines = parseDialogue(JSON.parse(await readFile(join(dir, dFile), "utf8")));
    state.dialogue = dFile;
  } else if (!opts.skipDialogue) {
    const p = dialoguePrompt(cast, ch, count);
    const r = await paidOrBilled(chatJson([{ role: "system", content: p.system }, { role: "user", content: p.user }], opts.call),
      bill, log, `${slug} dialogue`, "dialogue", slug);
    const usd = bill.add(`${slug} dialogue`, r.costUsd, r.estimatedCostUsd, r.wallTimeMs);
    await logRun(log, { kind: "dialogue", character: slug, model: r.model, cost_usd: r.costUsd, estimated_cost_usd: r.estimatedCostUsd, wall_time_s: r.wallTimeMs / 1000 });
    lines = parseDialogue(r.value); // throws before any line is voiced if the draft is unusable
    await writeAtomic(join(dir, dFile), JSON.stringify({ model: r.model, lines }, null, 2) + "\n");
    state.dialogue = dFile;
    say(`  dialogue: ${lines.length} lines, $${usd.toFixed(4)}`);
  } else if (state.dialogue && existsSync(join(dir, state.dialogue))) {
    lines = parseDialogue(JSON.parse(await readFile(join(dir, state.dialogue), "utf8")));
  }
  await writeState(dir, state);

  // 3. Voice, 3 lines at a time. A bad key or no credits stops the rest.
  let voiced = 0;
  if (!opts.skipVoice && lines.length) {
    let stop = false;
    const results = await mapWithConcurrency(lines, 3, async (l) => {
      const { key, existing } = speechFile(dir, voice, l.text);
      if (existing) return "cached";
      if (stop) throw new Error("not sent: an earlier speech call was refused");
      try {
        const s = await speak(l.text, { ...opts.call, model: voice.model, voice: voice.voice, instructions: voice.instructions });
        const file = `${key}.${s.value.ext}`;
        await writeAtomic(join(dir, "speech", file), s.value.bytes);
        bill.add(`${slug} ${l.id}`, s.costUsd, s.estimatedCostUsd, s.wallTimeMs);
        say(`  ${l.id}: $${(s.costUsd ?? s.estimatedCostUsd).toFixed(4)}${s.costUsd === null ? " (estimated)" : ""}, ${(s.wallTimeMs / 1000).toFixed(1)} s`);
        await logRun(log, { kind: "speech", character: slug, line: l.id, model: s.model, voice: voice.voice, chars: l.text.length, file, cost_usd: s.costUsd, estimated_cost_usd: s.estimatedCostUsd, wall_time_s: s.wallTimeMs / 1000 });
        return "made";
      } catch (err) {
        if (isFatal(err)) stop = true;
        throw err;
      }
    });
    results.forEach((r, i) => {
      if (r.status === "fulfilled") voiced++;
      else failures.push(`${lines[i]!.id} voice: ${(r.reason as Error).message}`);
    });
    say(`  voice: ${voiced}/${lines.length} lines (${results.filter((r) => r.status === "fulfilled" && r.value === "cached").length} from cache)`);
  }

  // 4. Loops
  let takeResults: TakeResult[] = [];
  if (!opts.skipLoops) {
    const plan = await takesFor(dir, ch, state);
    const todo = plan.filter((t) => takeState(t) !== "done").length;
    if (todo) say(`  loops: making ${todo} takes, 3 at a time`);
    takeResults = await makeTakes(plan, { portraitPath: join(dir, portrait), duration, resolution, client: opts.client, bill, log, onProgress: (m) => say(`  ${m}`) });
    for (const r of takeResults) {
      if (r.clip && state.starred[r.plan.mood as MoodId] === undefined) state.starred[r.plan.mood as MoodId] = r.plan.take;
      if (r.error) failures.push(`${r.plan.mood} take ${r.plan.take}: ${r.error}`);
    }
    await writeState(dir, state);
  }
  return { slug, bill, plannedUsd, lines, voiced, takes: takeResults, failures };
}

/** Runs a paid call; if it went through but its reply was unusable, its cost still goes on the bill and the log. */
async function paidOrBilled<T>(call: Promise<T>, bill: Bill, log: string, what: string, kind: string, slug: string): Promise<T> {
  try {
    return await call;
  } catch (err) {
    const paid = err instanceof OpenRouterError ? err.paid : undefined;
    if (paid) {
      bill.add(what, paid.costUsd, paid.estimatedCostUsd, paid.wallTimeMs);
      await logRun(log, { kind, character: slug, model: paid.model, status: "unusable reply", cost_usd: paid.costUsd,
        estimated_cost_usd: paid.estimatedCostUsd, wall_time_s: paid.wallTimeMs / 1000, error: (err as Error).message.slice(0, 300) });
    }
    throw err;
  }
}

export async function starTake(work: string, cast: Cast, slug: string, mood: MoodId, take: number): Promise<CharacterState> {
  const dir = workDir(work, slug);
  const s = await readState(dir);
  const ch = cast.characters.find((c) => slugify(c.name) === slug);
  if (!s || !ch) throw new Error(`No character "${slug}" built yet. Run npm run cast first.`);
  if (!MOOD_IDS.includes(mood)) throw new Error(`Unknown mood ${mood}. Moods: ${MOOD_IDS.join(", ")}.`);
  const t = (await takesFor(dir, ch, s)).find((p) => p.mood === mood && p.take === take);
  if (!t || takeState(t) !== "done") throw new Error(`${mood} take ${take} has not been made.`);
  s.starred[mood] = take;
  await writeState(dir, s);
  return s;
}

function indent(s: string): string {
  return s.split("\n").map((l) => `    ${l}`).join("\n");
}
