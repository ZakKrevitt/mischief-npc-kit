/**
 * A fake OpenRouter for mock mode (`--mock`) and the offline tests. It replaces global fetch
 * and answers the four endpoints the kit uses, so the whole pipeline runs with no key and no
 * spend:
 *
 *   POST /api/v1/chat/completions   JSON replies from `reply`, or a still when modalities has "image"
 *   POST /api/v1/audio/speech       a short hum as WAV, about as long as the line would take to say
 *   POST /api/v1/videos             a video job, completed on the first poll
 *   GET  /api/v1/videos/:id/content a clip: a slow zoom on the start image with ffmpeg, or a stub
 *
 * Mock output says nothing about how the real models look or sound. It shows the app working.
 */

import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { wavFromPcm16 } from "./openrouter.ts";

const run = promisify(execFile);

export interface FakeOptions {
  /** Answers a chat request that asks for text. Gets the messages, returns the reply content. */
  reply?: (messages: { role: string; content: string }[]) => string;
  /** Status to return for a request, to test errors. Gets the parsed JSON body when there is one. Return undefined to answer normally. */
  failWith?: (method: string, path: string, body?: any) => number | undefined;
  /** Make real clips and stills with ffmpeg (mock mode). Tests leave this off for speed. */
  ffmpeg?: boolean;
}

export interface FakeOpenRouter {
  calls: { method: string; path: string; body?: any }[];
  restore(): void;
}

/** A 16x9 grey PNG, valid enough for the client and the browser. */
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAICAIAAAB/FOjAAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAE0lEQVR4nGPorM8kCTGMaqCFBgBby7iB5VGHrQAAAABJRU5ErkJggg==",
  "base64",
);

export function installFakeOpenRouter(opts: FakeOptions = {}): FakeOpenRouter {
  const realFetch = globalThis.fetch;
  const calls: FakeOpenRouter["calls"] = [];
  const jobs = new Map<string, { image: string; prompt: string; duration: number; polled: number }>();
  let n = 0;

  const fake = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const method = (init.method ?? "GET").toUpperCase();
    const path = url.pathname;
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, path, body });
    if (!/^Bearer \S+/.test(new Headers(init.headers).get("authorization") ?? "") && !url.searchParams.has("sig")) {
      return jsonRes(401, { error: { message: "No auth credentials found" } });
    }
    const status = opts.failWith?.(method, path, body);
    if (status) return jsonRes(status, { error: { message: `fake ${status}` } });

    if (method === "POST" && path === "/api/v1/chat/completions") {
      if (body.modalities?.includes("image")) {
        const png = opts.ffmpeg ? await fakeStill(String(body.messages?.[0]?.content ?? "")) : TINY_PNG;
        return jsonRes(200, {
          choices: [{ message: { content: "", images: [{ type: "image_url", image_url: { url: `data:image/png;base64,${png.toString("base64")}` } }] } }],
          usage: { cost: 0 },
        });
      }
      const content = opts.reply?.(body.messages) ?? JSON.stringify({ text: "Mock reply.", mood: "happy" });
      return jsonRes(200, { choices: [{ message: { content } }], usage: { prompt_tokens: 200, completion_tokens: 60, cost: 0 } });
    }

    if (method === "POST" && path === "/api/v1/audio/speech") {
      const seconds = Math.min(12, Math.max(0.8, String(body.input).split(/\s+/).length / 2.6));
      return new Response(new Uint8Array(hum(seconds)), { status: 200, headers: { "Content-Type": "audio/wav" } });
    }

    if (method === "POST" && path === "/api/v1/videos") {
      if (!body.prompt) return jsonRes(400, { error: { message: "prompt is required" } });
      const id = `fake-job-${++n}`;
      jobs.set(id, { image: body.frame_images?.[0]?.image_url?.url ?? "", prompt: body.prompt, duration: body.duration ?? 3, polled: 0 });
      return jsonRes(200, { id, polling_url: `${url.origin}/api/v1/videos/${id}`, status: "pending" });
    }

    const jobMatch = path.match(/^\/api\/v1\/videos\/([^/]+)(\/content)?$/);
    if (method === "GET" && jobMatch) {
      const job = jobs.get(jobMatch[1]!);
      if (!job) return jsonRes(404, { error: { message: "job not found" } });
      if (jobMatch[2]) {
        const mp4 = opts.ffmpeg ? await fakeClip(job.image, job.duration) : Buffer.from("fake-mp4");
        return new Response(new Uint8Array(mp4), { status: 200, headers: { "Content-Type": "video/mp4" } });
      }
      job.polled++;
      return jsonRes(200, {
        id: jobMatch[1], polling_url: `${url.origin}${path}`, status: "completed",
        unsigned_urls: [`${url.origin}${path}/content?index=0`], usage: { cost: 0 },
      });
    }

    return jsonRes(404, { error: { message: `fake OpenRouter has no ${method} ${path}` } });
  };

  globalThis.fetch = fake as typeof fetch;
  return { calls, restore: () => void (globalThis.fetch = realFetch) };
}

function jsonRes(status: number, data: unknown): Response {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

/** A soft 180 Hz hum that rises and falls like speech, as 24 kHz mono WAV. */
function hum(seconds: number): Uint8Array {
  const rate = 24_000;
  const samples = Math.round(seconds * rate);
  const pcm = new Uint8Array(samples * 2);
  const v = new DataView(pcm.buffer);
  for (let i = 0; i < samples; i++) {
    const t = i / rate;
    const syllable = Math.max(0, Math.sin(Math.PI * 4.2 * t)) ** 2;
    const fade = Math.min(1, t * 20, (seconds - t) * 20);
    const s = Math.sin(2 * Math.PI * (180 + 30 * Math.sin(2 * Math.PI * 1.3 * t)) * t) * 0.18 * syllable * fade;
    v.setInt16(i * 2, Math.round(s * 32767), true);
  }
  return wavFromPcm16(pcm, rate, 1);
}

async function fakeStill(prompt: string): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "fake-still-"));
  try {
    const out = join(dir, "still.png");
    // A warm paper colour with a soft vignette, so the mock portrait reads as a placeholder.
    const hue = [...prompt].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
    await run("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `color=c=0xe9dcc0:s=1280x720`,
      "-vf", `hue=h=${hue},vignette=PI/4,drawbox=x=520:y=170:w=240:h=380:color=0x2a2219@0.85:t=fill`, "-frames:v", "1", out]);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function fakeClip(imageUrl: string, duration: number): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "fake-clip-"));
  try {
    const src = join(dir, "start");
    const m = imageUrl.match(/^data:[^;]+;base64,(.+)$/);
    await writeFile(src, m ? Buffer.from(m[1]!, "base64") : TINY_PNG);
    const fps = 16;
    const frames = Math.round(duration * fps);
    const out = join(dir, "clip.mp4");
    await run("ffmpeg", ["-loglevel", "error", "-y", "-i", src, "-vf",
      `scale=1664:936,zoompan=z='1+0.04*sin(PI*on/${frames})':x='(iw-iw/zoom)/2':y='(ih-ih/zoom)/2+6*sin(on/5)':d=${frames}:s=832x480:fps=${fps},format=yuv420p`,
      "-frames:v", String(frames), "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-movflags", "+faststart", out]);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
