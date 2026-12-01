/**
 * The non-video OpenRouter calls this kit makes, on the same key as mischief:
 *
 *   chatJson()  POST /api/v1/chat/completions                   a reply as JSON (persona, dialogue)
 *   makeStill() POST /api/v1/chat/completions, modalities image  a 16:9 portrait
 *   speak()     POST /api/v1/audio/speech                        text to speech, OpenAI compatible
 *
 * Every call here is paid and none is retried automatically. Each returns the cost OpenRouter
 * reported (usage.cost) when there is one, an estimate from the price table otherwise, and the
 * wall time. Model ids and prices were checked on 2026-12-01: see AGENTS.md, and check again.
 */

import { OPENROUTER_BASE_URL, toImageUrl } from "../mischief.ts";

/** Defaults. CHAT_MODEL, IMAGE_MODEL and SPEECH_MODEL in .env override them, read at call time. */
export const CHAT_MODEL = "google/gemini-3.5-flash-lite";
export const IMAGE_MODEL = "google/gemini-3-pro-image";
export const SPEECH_MODEL = "elevenlabs/eleven-v4-turbo";

export const chatModel = () => process.env.CHAT_MODEL || CHAT_MODEL;
export const imageModel = () => process.env.IMAGE_MODEL || IMAGE_MODEL;
export const speechModel = () => process.env.SPEECH_MODEL || SPEECH_MODEL;

/** Rough prices for when a call reports no cost. From the OpenRouter models API, 2026-12-01. */
export const PRICES = {
  /** A 16:9 1K still from google/gemini-3-pro-image: about $0.134 of image output plus the prompt. */
  stillUsd: 0.14,
  /** google/gemini-3.5-flash-lite, per token. */
  chatInputPerToken: 0.0000003,
  chatOutputPerToken: 0.0000025,
  /** elevenlabs/eleven-v4-turbo lists $0.00004 per input unit; we read that as per character. Untested. */
  speechPerChar: 0.00004,
} as const;

export interface Paid<T> {
  value: T;
  /** Cost OpenRouter reported, or null. */
  costUsd: number | null;
  /** From PRICES, for when costUsd is null. */
  estimatedCostUsd: number;
  wallTimeMs: number;
  model: string;
}

/** An OpenRouter error with the status kept, so a caller can stop a batch on 401, 402 or 403. */
/** What a call that went through cost, kept on the error when its reply was unusable. */
export interface PaidMeta {
  costUsd: number | null;
  estimatedCostUsd: number;
  wallTimeMs: number;
  model: string;
}

export class OpenRouterError extends Error {
  constructor(message: string, readonly status?: number, readonly paid?: PaidMeta) {
    super(message);
    this.name = "OpenRouterError";
  }
}

/** True when every later call would fail the same way: no key, a bad key, no credits, no access. */
export function isFatal(err: unknown): boolean {
  if (err instanceof OpenRouterError) return err.status === undefined ? /OPENROUTER_API_KEY/.test(err.message) : [401, 402, 403].includes(err.status);
  return false;
}

export interface CallOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  signal?: AbortSignal;
}

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

/** Asks a chat model for a JSON object and parses it. Fails, without retrying, if the reply is not JSON. */
export async function chatJson<T = unknown>(messages: ChatMessage[], opts: CallOptions = {}): Promise<Paid<T>> {
  const model = opts.model ?? chatModel();
  const started = Date.now();
  const body = await post(opts, "/api/v1/chat/completions", {
    model,
    messages,
    response_format: { type: "json_object" },
  });
  const parsed = JSON.parse(new TextDecoder().decode(body));
  const content = String(parsed?.choices?.[0]?.message?.content ?? "");
  const usage = parsed?.usage ?? {};
  const estimate = (usage.prompt_tokens ?? 0) * PRICES.chatInputPerToken + (usage.completion_tokens ?? 0) * PRICES.chatOutputPerToken;
  let value: T;
  try {
    value = JSON.parse(stripFences(content)) as T;
  } catch {
    // The call went through and was billed: keep its cost so the caller can put it on the bill.
    throw new OpenRouterError(`${model} did not reply with JSON. It said: ${content.slice(0, 300)}`, undefined,
      { costUsd: numberOrNull(usage.cost), estimatedCostUsd: round(estimate), wallTimeMs: Date.now() - started, model });
  }
  return { value, costUsd: numberOrNull(usage.cost), estimatedCostUsd: round(estimate), wallTimeMs: Date.now() - started, model };
}

/** Makes one 16:9 still. Returns PNG, JPEG or WebP bytes. */
export async function makeStill(prompt: string, opts: CallOptions = {}): Promise<Paid<{ bytes: Uint8Array; mime: string }>> {
  const model = opts.model ?? imageModel();
  const started = Date.now();
  const body = await post(opts, "/api/v1/chat/completions", {
    model,
    messages: [{ role: "user", content: prompt }],
    modalities: ["image", "text"],
    image_config: { aspect_ratio: "16:9" },
  });
  const parsed = JSON.parse(new TextDecoder().decode(body));
  const url: string | undefined = parsed?.choices?.[0]?.message?.images?.[0]?.image_url?.url;
  const match = url?.match(/^data:(image\/[a-z+]+);base64,(.+)$/);
  if (!match) {
    throw new OpenRouterError(`No image in the reply from ${model}. It said: ${String(parsed?.choices?.[0]?.message?.content ?? "").slice(0, 300)}`, undefined,
      { costUsd: numberOrNull(parsed?.usage?.cost), estimatedCostUsd: PRICES.stillUsd, wallTimeMs: Date.now() - started, model });
  }
  return {
    value: { bytes: new Uint8Array(Buffer.from(match[2]!, "base64")), mime: match[1]! },
    costUsd: numberOrNull(parsed?.usage?.cost),
    estimatedCostUsd: PRICES.stillUsd,
    wallTimeMs: Date.now() - started,
    model,
  };
}

export interface SpeechOptions extends CallOptions {
  voice: string;
  /** mp3 by default. Some models only offer pcm or wav: see GET /api/v1/audio/speech/models. */
  format?: "mp3" | "wav" | "pcm";
  /** A delivery note for models that accept one (the Gemini TTS models). */
  instructions?: string;
}

/**
 * Speaks a line. The body is OpenAI compatible: { model, input, voice, response_format }.
 * The reply is the audio bytes. Headerless PCM is wrapped as 24 kHz mono WAV so it plays.
 * Not yet tested against the live API by the kit authors: see AGENTS.md.
 */
export async function speak(text: string, opts: SpeechOptions): Promise<Paid<{ bytes: Uint8Array; ext: "mp3" | "wav" | "ogg" }>> {
  const model = opts.model ?? speechModel();
  if (!text.trim()) throw new OpenRouterError("Nothing to speak: the line is empty.");
  const started = Date.now();
  const payload: Record<string, unknown> = { model, input: text, voice: opts.voice, response_format: opts.format ?? "mp3" };
  if (opts.instructions) payload.instructions = opts.instructions;
  const { bytes, cost } = await postWithCost(opts, "/api/v1/audio/speech", payload);
  const audio = asPlayableAudio(bytes);
  return {
    value: audio,
    costUsd: cost,
    estimatedCostUsd: round(text.length * PRICES.speechPerChar),
    wallTimeMs: Date.now() - started,
    model,
  };
}

/** Names the container from the first bytes; wraps anything unrecognised as 16-bit PCM. */
export function asPlayableAudio(bytes: Uint8Array, pcmRate = 24_000, pcmChannels = 1): { bytes: Uint8Array; ext: "mp3" | "wav" | "ogg" } {
  const ascii = String.fromCharCode(...bytes.subarray(0, 4));
  if (ascii === "RIFF") return { bytes, ext: "wav" };
  if (ascii === "OggS") return { bytes, ext: "ogg" };
  if (ascii.startsWith("ID3") || (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0)) return { bytes, ext: "mp3" };
  if (bytes.length < 2) throw new OpenRouterError("The speech reply was empty.");
  return { bytes: wavFromPcm16(bytes, pcmRate, pcmChannels), ext: "wav" };
}

export function wavFromPcm16(pcm: Uint8Array, rate: number, channels: number): Uint8Array {
  const data = pcm.length - (pcm.length % 2);
  const out = new Uint8Array(44 + data);
  const v = new DataView(out.buffer);
  const text = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  v.setUint32(4, 36 + data, true);
  text(8, "WAVE");
  text(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, channels, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * channels * 2, true);
  v.setUint16(32, channels * 2, true);
  v.setUint16(34, 16, true);
  text(36, "data");
  v.setUint32(40, data, true);
  out.set(pcm.subarray(0, data), 44);
  return out;
}

// Internals

async function post(opts: CallOptions, path: string, body: unknown): Promise<Uint8Array> {
  return (await postWithCost(opts, path, body)).bytes;
}

/** One POST, never retried: every call here is paid. */
async function postWithCost(opts: CallOptions, path: string, body: unknown): Promise<{ bytes: Uint8Array; cost: number | null }> {
  const apiKey = opts.apiKey ?? process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new OpenRouterError("OPENROUTER_API_KEY is not set. Copy .env.example to .env and add your key.");
  let res: Response;
  try {
    res = await fetch(new URL(path, opts.baseUrl ?? OPENROUTER_BASE_URL), {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "X-Title": "mischief-kit" },
      body: JSON.stringify(body),
      signal: opts.signal,
    });
  } catch (err) {
    throw new OpenRouterError(`Network error on ${path}: ${(err as Error).message}. It may have been charged: check https://openrouter.ai/activity before trying again.`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!res.ok) {
    const text = new TextDecoder().decode(bytes);
    let message = text.slice(0, 500);
    try {
      message = JSON.parse(text)?.error?.message ?? message;
    } catch {}
    throw new OpenRouterError(`OpenRouter ${res.status} on ${path}: ${message}`, res.status);
  }
  // The speech endpoint returns raw audio, so there is no usage.cost to read: callers estimate.
  return { bytes, cost: null };
}

function stripFences(text: string): string {
  return text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
}

function numberOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function round(usd: number): number {
  return Math.round(usd * 10_000) / 10_000;
}

/** Re-exported so callers can turn a path or bytes into a data URL without importing mischief.ts. */
export { toImageUrl };
