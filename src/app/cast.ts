/**
 * The cast file (samples/saltglass.json): one shared style line for the whole cast, and per
 * character a name, role, personality, look and a fixed voice. This file also holds the prompts
 * and the dialogue checks, so what is sent to the models is in one place.
 */

import { readFile } from "node:fs/promises";
import type { Mood } from "./loops.ts";
import { speechModel } from "./openrouter.ts";

export const MOOD_IDS = ["neutral", "happy", "angry", "sad", "surprised"] as const;
export type MoodId = (typeof MOOD_IDS)[number];

export const SITUATIONS = ["greet", "trade", "quest", "farewell", "hurt"] as const;
export type Situation = (typeof SITUATIONS)[number];

export const DEFAULT_MOOD_PROMPTS: Record<MoodId, string> = {
  neutral: "The camera stays still. The character stands at ease, breathes, blinks and shifts their weight a little, cloth stirring in a light wind.",
  happy: "The camera stays still. The character's face lights up, they laugh and nod, shoulders bouncing.",
  angry: "The camera stays still. The character scowls, leans forward and jabs a finger toward the viewer, then folds their arms.",
  sad: "The camera stays still. The character's shoulders drop, they look down and sigh, then look back up slowly.",
  surprised: "The camera stays still. The character startles, eyes wide, leaning back with hands half raised, then settles.",
};

export interface CastCharacter {
  name: string;
  role: string;
  personality: string;
  look: string;
  voice: { model?: string; voice: string; instructions?: string };
  moods?: Partial<Record<MoodId, string>>;
}

export interface Cast {
  title: string;
  /** The world they live in, for the dialogue. */
  world: string;
  /** One art style for the whole cast, so the portraits match. */
  style: string;
  /** Where the portraits are set. */
  setting: string;
  characters: CastCharacter[];
}

export interface Line {
  id: string;
  situation: Situation;
  mood: MoodId;
  text: string;
}

export async function loadCast(path: string): Promise<Cast> {
  const c = JSON.parse(await readFile(path, "utf8")) as Partial<Cast>;
  for (const key of ["title", "world", "style", "setting"] as const) {
    if (typeof c[key] !== "string" || !c[key]!.trim()) throw new Error(`${path}: "${key}" is missing.`);
  }
  if (!Array.isArray(c.characters) || c.characters.length === 0) throw new Error(`${path}: "characters" needs at least one character.`);
  const slugs = new Set<string>();
  for (const [i, ch] of c.characters.entries()) {
    for (const key of ["name", "role", "personality", "look"] as const) {
      if (typeof ch?.[key] !== "string" || !ch[key].trim()) throw new Error(`${path}: character ${i + 1} has no "${key}".`);
    }
    if (typeof ch.voice?.voice !== "string") throw new Error(`${path}: ${ch.name} needs "voice": { "voice": "<voice id>" }.`);
    for (const k of Object.keys(ch.moods ?? {})) {
      if (!(MOOD_IDS as readonly string[]).includes(k)) throw new Error(`${path}: ${ch.name} has an unknown mood "${k}". Moods are ${MOOD_IDS.join(", ")}.`);
    }
    const s = slugify(ch.name);
    if (slugs.has(s)) throw new Error(`${path}: two characters share the name ${ch.name}.`);
    slugs.add(s);
  }
  return c as Cast;
}

export function slugify(name: string): string {
  return name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "npc";
}

export function moodsFor(ch: CastCharacter): Mood[] {
  return MOOD_IDS.map((id) => ({ id, prompt: ch.moods?.[id] ?? DEFAULT_MOOD_PROMPTS[id] }));
}

export function voiceOf(ch: CastCharacter): { model: string; voice: string; instructions?: string } {
  return { model: ch.voice.model ?? speechModel(), voice: ch.voice.voice, instructions: ch.voice.instructions };
}

export function portraitPrompt(cast: Cast, ch: CastCharacter): string {
  return [
    cast.style.trim(),
    "",
    `One character, ${ch.name}, ${ch.role}: ${ch.look.trim()}`,
    "Framed from the waist up, facing the viewer, centred in the middle third of a wide 16:9 frame, with clear space on both sides.",
    `Background: ${cast.setting.trim()}`,
    "No text, captions, speech bubbles or logos.",
  ].join("\n");
}

export function dialoguePrompt(cast: Cast, ch: CastCharacter, count: number): { system: string; user: string } {
  return {
    system: [
      `You write voiced lines for a non-player character in a game set in this world: ${cast.world.trim()}`,
      `Write exactly ${count} short lines for ${ch.name}, ${ch.role}. Personality: ${ch.personality.trim()}`,
      `Spread them across these situations: ${SITUATIONS.join(", ")} (hurt is when the player attacks or hurts them).`,
      `Give each line one mood from: ${MOOD_IDS.join(", ")}. Match the mood to the line.`,
      "Each line is spoken aloud by a voice actor: one or two sentences, under 160 characters, no stage directions, no emoji, no markdown.",
      'Reply only with JSON: {"lines": [{"situation": "...", "mood": "...", "text": "..."}]}',
    ].join("\n"),
    user: `Write the ${count} lines for ${ch.name} now.`,
  };
}

export const MIN_LINES = 10;
export const MAX_LINE_CHARS = 200;

/**
 * Keeps the lines that are usable and numbers them by situation (greet-01, greet-02...).
 * A line with an unknown situation is dropped; an unknown mood becomes neutral. Fails when
 * fewer than MIN_LINES survive, so a bad reply is not voiced and paid for.
 */
export function parseDialogue(value: unknown): Line[] {
  const raw = Array.isArray((value as { lines?: unknown })?.lines) ? (value as { lines: unknown[] }).lines : [];
  const counts = new Map<string, number>();
  const lines: Line[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const l = (item ?? {}) as { situation?: unknown; mood?: unknown; text?: unknown };
    const situation = String(l.situation ?? "").toLowerCase() as Situation;
    if (!SITUATIONS.includes(situation)) continue;
    const text = typeof l.text === "string" ? l.text.replace(/\s+/g, " ").trim() : "";
    if (!text || text.length > MAX_LINE_CHARS || seen.has(text)) continue;
    seen.add(text);
    const mood = (MOOD_IDS as readonly string[]).includes(String(l.mood)) ? (l.mood as MoodId) : "neutral";
    const n = (counts.get(situation) ?? 0) + 1;
    counts.set(situation, n);
    lines.push({ id: `${situation}-${String(n).padStart(2, "0")}`, situation, mood, text });
  }
  if (lines.length < MIN_LINES) {
    throw new Error(`The chat model gave ${lines.length} usable lines (need at least ${MIN_LINES}). Nothing was voiced. Run again for a new draft.`);
  }
  return lines;
}
