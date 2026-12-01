/**
 * Small file helpers: content hashes for the cache, atomic writes, the run log, and the
 * ffmpeg steps (pad art to 16:9, ping-pong a clip into a seamless loop, WebM export).
 * ffmpeg is optional: without it, loops stay as the raw 3 s clips.
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export function hashOf(...parts: (string | Uint8Array | number)[]): string {
  const h = createHash("sha256");
  for (const p of parts) {
    h.update(typeof p === "number" ? String(p) : p);
    h.update("\0");
  }
  return h.digest("hex");
}

/** Writes via a temp file and a rename, so a crash never leaves half a file under the real name. */
export async function writeAtomic(path: string, data: Uint8Array | string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.part`;
  await writeFile(tmp, data);
  await rename(tmp, path);
}

/** One JSON line per paid call: what ran, what it cost, how long it took. */
export async function logRun(path: string, entry: Record<string, unknown>): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
}

/** Adds up what a run cost: the reported cost when there is one, the estimate otherwise. */
export class Bill {
  private total = 0;
  private estimated = false;
  readonly lines: { what: string; usd: number; estimated: boolean; wallTimeMs: number }[] = [];

  add(what: string, costUsd: number | null, estimatedCostUsd: number, wallTimeMs = 0): number {
    const usd = costUsd ?? estimatedCostUsd;
    this.total = Math.round((this.total + usd) * 10_000) / 10_000;
    if (costUsd === null) this.estimated = true;
    this.lines.push({ what, usd, estimated: costUsd === null, wallTimeMs });
    return usd;
  }

  get totalUsd(): number {
    return this.total;
  }

  /** "$0.163" or "$0.163 (some lines estimated)". */
  describe(): string {
    return `$${this.total.toFixed(3)}${this.estimated ? " (some costs estimated: no cost was reported)" : ""}`;
  }
}

export function usd(n: number): string {
  return `$${n.toFixed(3)}`;
}

export function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

let ffmpegChecked: boolean | undefined;
export async function hasFfmpeg(): Promise<boolean> {
  if (ffmpegChecked !== undefined) return ffmpegChecked;
  try {
    await run("ffmpeg", ["-version"]);
    ffmpegChecked = true;
  } catch {
    ffmpegChecked = false;
  }
  return ffmpegChecked;
}

/**
 * Fits any image into 1280x720 with the subject in the middle: scaled to fit, padded with a
 * blurred copy of itself. mischief would center-crop a non-16:9 image and could cut off a head.
 */
export async function padTo169(input: string, output: string): Promise<void> {
  await mkdir(dirname(output), { recursive: true });
  await run("ffmpeg", [
    "-loglevel", "error", "-y", "-i", input,
    "-filter_complex",
    "[0:v]scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,boxblur=24:2[bg];" +
      "[0:v]scale=1280:720:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2",
    "-frames:v", "1", output,
  ]);
}

/**
 * Plays a clip forward then backward, so it loops without a jump (mischief has no last_frame,
 * so a clip never ends where it began). Writes an MP4 and, when asked, a WebM next to it.
 */
export async function pingPong(input: string, outMp4: string, outWebm?: string): Promise<void> {
  await mkdir(dirname(outMp4), { recursive: true });
  const filter = "[0:v]split[a][b];[b]reverse,trim=start_frame=1,setpts=PTS-STARTPTS[r];[a][r]concat=n=2:v=1:a=0,format=yuv420p[v]";
  await run("ffmpeg", ["-loglevel", "error", "-y", "-i", input, "-filter_complex", filter, "-map", "[v]", "-an",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-movflags", "+faststart", `${outMp4}.part.mp4`]);
  await rename(`${outMp4}.part.mp4`, outMp4);
  if (outWebm) {
    await run("ffmpeg", ["-loglevel", "error", "-y", "-i", outMp4, "-an", "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "36",
      "-row-mt", "1", "-deadline", "good", "-cpu-used", "4", `${outWebm}.part.webm`]);
    await rename(`${outWebm}.part.webm`, outWebm);
  }
}
