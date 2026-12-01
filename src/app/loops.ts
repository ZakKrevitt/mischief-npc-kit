/**
 * Mood loops: one portrait, a few mischief takes per mood (idle, talking, happy...), each made
 * into a seamless loop by ping-pong.
 *
 * Paying once per take is the point of this file:
 *   - Each take is named by a hash of the portrait, prompt, length, quality and take number, so a
 *     finished take is never made again and a changed prompt makes a new one.
 *   - The job is written to <take>.job.json the moment submit() returns. If the run stops after
 *     that, the next run resumes the job (poll and download only) instead of paying again.
 *   - A submit that failed without a clear answer (5xx or network) may have started a paid job,
 *     so it writes <take>.unknown and that take is not submitted again until you delete the file.
 *   - At most 3 takes are in flight, and createBatchGuard stops the batch on a bad key, no
 *     credits, or an outage.
 */

import { existsSync } from "node:fs";
import { readFile, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  downloadExpired,
  billingOutcome,
  createBatchGuard,
  estimateCostUsd,
  mapWithConcurrency,
  resume,
  submit,
  type ClientOptions,
  type Duration,
  type Resolution,
  type VideoJob,
} from "../mischief.ts";
import { Bill, hasFfmpeg, hashOf, logRun, pingPong, writeAtomic } from "./media.ts";

export const CONCURRENCY = 3;

export interface Mood {
  id: string;
  /** The motion prompt. Describe what moves, not what the portrait already shows. */
  prompt: string;
}

export interface TakePlan {
  mood: string;
  take: number;
  prompt: string;
  /** Path without extension: <dir>/<mood>-t<take>-<hash>. */
  base: string;
  estimatedCostUsd: number;
}

export type TakeState = "done" | "resume" | "blocked" | "todo";

export function planTakes(
  portrait: Uint8Array,
  moods: Mood[],
  takes: number,
  dir: string,
  duration: Duration = 3,
  resolution: Resolution = "480p",
): TakePlan[] {
  if (!Number.isInteger(takes) || takes < 1 || takes > 4) throw new Error(`takes must be 1 to 4, got ${takes}.`);
  const portraitHash = hashOf(portrait);
  const estimate = estimateCostUsd(duration, resolution);
  return moods.flatMap((m) =>
    Array.from({ length: takes }, (_, i) => {
      const take = i + 1;
      const key = hashOf(portraitHash, m.prompt, duration, resolution, take).slice(0, 10);
      return { mood: m.id, take, prompt: m.prompt, base: join(dir, `${m.id}-t${take}-${key}`), estimatedCostUsd: estimate };
    }),
  );
}

export function takeState(t: TakePlan): TakeState {
  if (existsSync(`${t.base}.mp4`)) return "done";
  if (existsSync(`${t.base}.job.json`)) return "resume";
  if (existsSync(`${t.base}.unknown`)) return "blocked";
  return "todo";
}

/** What a run would cost: only takes that need a new submit. Resumed jobs were paid already. */
export function estimateTakesUsd(plan: TakePlan[]): number {
  return Math.round(plan.filter((t) => takeState(t) === "todo").reduce((s, t) => s + t.estimatedCostUsd, 0) * 10_000) / 10_000;
}

export interface TakeResult {
  plan: TakePlan;
  /** The raw clip, and the ping-pong loop when ffmpeg is installed. */
  clip?: string;
  loop?: string;
  error?: string;
  costUsd?: number | null;
  wallTimeMs?: number;
}

export interface MakeTakesOptions {
  portraitPath: string;
  duration?: Duration;
  resolution?: Resolution;
  client?: ClientOptions;
  bill: Bill;
  log: string;
  onProgress?: (msg: string) => void;
}

export async function makeTakes(plan: TakePlan[], opts: MakeTakesOptions): Promise<TakeResult[]> {
  const duration = opts.duration ?? 3;
  const resolution = opts.resolution ?? "480p";
  const guard = createBatchGuard();
  const say = opts.onProgress ?? (() => {});

  const results = await mapWithConcurrency(plan, CONCURRENCY, async (t): Promise<TakeResult> => {
    const name = basename(t.base);
    if (takeState(t) === "done") return { plan: t, clip: `${t.base}.mp4`, loop: await ensureLoop(t) };
    if (takeState(t) === "blocked") {
      throw new Error(`${name}: an earlier submit may have gone through. Check https://openrouter.ai/activity, then delete ${t.base}.unknown to try again.`);
    }
    if (guard.stopped) throw new Error(`${name}: not sent, the batch stopped after an earlier error.`);

    const started = Date.now();
    let job: VideoJob;
    let resumed = false;
    if (takeState(t) === "resume") {
      job = JSON.parse(await readFile(`${t.base}.job.json`, "utf8")) as VideoJob;
      resumed = true;
      say(`${name}: resuming job ${job.id} from an earlier run (no new charge)`);
    } else {
      try {
        job = await submit({ image: opts.portraitPath, prompt: t.prompt, duration, resolution }, opts.client);
      } catch (err) {
        if (billingOutcome(err) === "may_be_billed") {
          opts.bill.add(`${name} (submit failed, may be billed)`, null, t.estimatedCostUsd);
          await writeAtomic(`${t.base}.unknown`, `${(err as Error).message}\n`);
        }
        guard.failed(err);
        throw err;
      }
      await writeAtomic(`${t.base}.job.json`, JSON.stringify(job));
      say(`${name}: submitted ${job.id}`);
    }

    let done;
    try {
      done = await resume(job, opts.client); // polls and downloads only: never submits again
    } catch (err) {
      const status = (err as { job?: VideoJob }).job?.status;
      if (status === "failed" || status === "cancelled" || status === "expired") {
        await unlink(`${t.base}.job.json`).catch(() => {}); // ended without a charge: the next run submits fresh
      } else if (status === "completed" && downloadExpired(err)) {
        // Finished and billed, but the download link expired (about 24 h: a 410, or past expires_at). Resuming
        // can never work, so the job file goes and the next run makes this take again, as a new paid clip.
        // Nothing is resubmitted now. A bare 404 can be brief, so it keeps the job file like any other error.
        await unlink(`${t.base}.job.json`).catch(() => {});
        if (!resumed) opts.bill.add(`${name} (finished, link expired)`, null, t.estimatedCostUsd);
        guard.failed(err);
        throw new Error(`${name} finished but its download link expired. The next run makes it again as a new paid take.`);
      } else {
        // Still running, or finished and not downloaded: keep the job file so the next run resumes it.
        opts.bill.add(`${name} (not downloaded yet, may be billed)`, null, t.estimatedCostUsd);
      }
      guard.failed(err);
      throw err;
    }
    guard.succeeded();
    const wallTimeMs = Date.now() - started;
    opts.bill.add(`${name}${resumed ? " (resumed)" : ""}`, done.costUsd, t.estimatedCostUsd, wallTimeMs);
    await writeAtomic(`${t.base}.mp4`, done.video);
    await unlink(`${t.base}.job.json`).catch(() => {});
    await logRun(opts.log, {
      kind: "loop", mood: t.mood, take: t.take, prompt: t.prompt, duration, resolution, job_id: done.job.id,
      cost_usd: done.costUsd, estimated_cost_usd: t.estimatedCostUsd, wall_time_s: Math.round(wallTimeMs / 100) / 10, resumed,
    });
    const cost = done.costUsd ?? t.estimatedCostUsd;
    say(`${name}: done in ${(wallTimeMs / 1000).toFixed(0)} s, $${cost.toFixed(3)}${done.costUsd === null ? " (estimated)" : ""}`);
    return { plan: t, clip: `${t.base}.mp4`, loop: await ensureLoop(t), costUsd: done.costUsd, wallTimeMs };
  });

  return results.map((r, i) =>
    r.status === "fulfilled" ? r.value : { plan: plan[i]!, error: (r.reason as Error)?.message ?? String(r.reason) },
  );
}

/** The ping-pong loop for a finished take, made once. Falls back to the raw clip without ffmpeg. */
async function ensureLoop(t: TakePlan): Promise<string> {
  const loop = `${t.base}.loop.mp4`;
  if (existsSync(loop)) return loop;
  if (!(await hasFfmpeg())) return `${t.base}.mp4`;
  try {
    await pingPong(`${t.base}.mp4`, loop);
    return loop;
  } catch {
    return `${t.base}.mp4`;
  }
}
