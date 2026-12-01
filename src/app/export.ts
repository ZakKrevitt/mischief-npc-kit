/**
 * Turns work/ into files a game engine can load, and a static preview page:
 *
 *   export/cast.json                     the cast: names, roles, where each manifest is
 *   export/<slug>/manifest.json          lines with their audio and mood loop, the loops, the voice
 *   export/<slug>/audio/<line-id>.mp3    one file per line (or .wav, whatever the speech model sent)
 *   export/<slug>/loops/<mood>.mp4|webm  the starred take of each mood, as a seamless loop
 *   export/<slug>/portrait.png
 *   export/index.html                    open it in a browser: click a line to hear it with its loop
 *
 * Exporting is free: it only copies and converts files you already paid for.
 */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, rm } from "node:fs/promises";
import { extname, join } from "node:path";
import { promisify } from "node:util";
import { MOOD_IDS, parseDialogue, slugify, voiceOf, type Cast, type Line, type MoodId } from "./cast.ts";
import { takeState } from "./loops.ts";
import { hasFfmpeg, writeAtomic } from "./media.ts";
import { readState, speechFile, takesFor, workDir } from "./npc.ts";
import { previewHtml } from "./preview.ts";

const run = promisify(execFile);

export const LIP_SYNC_NOTE = "Mood loops are not lip sync: the mouth moves on its own and is not matched to the words.";

export interface ManifestLine extends Line {
  /** Relative to the manifest. Null when the line has not been voiced yet. */
  audio: string | null;
  /** The loop to play under this line: its mood's loop, or neutral when that mood has none. */
  loop: string | null;
}

export interface Manifest {
  name: string;
  slug: string;
  role: string;
  portrait: string;
  voice: { model: string; voice: string };
  loops: Partial<Record<MoodId, { mp4: string; webm?: string; take: number }>>;
  lines: ManifestLine[];
  note: string;
}

export interface ExportResult {
  out: string;
  manifests: Manifest[];
  missing: string[];
}

export async function exportCast(cast: Cast, work: string, out: string, opts: { webm?: boolean; say?: (s: string) => void } = {}): Promise<ExportResult> {
  const say = opts.say ?? console.log;
  const webm = (opts.webm ?? true) && (await hasFfmpeg());
  const manifests: Manifest[] = [];
  const missing: string[] = [];
  for (const ch of cast.characters) {
    const slug = slugify(ch.name);
    const dir = workDir(work, slug);
    const state = await readState(dir);
    if (!state) {
      missing.push(`${ch.name}: not built yet`);
      continue;
    }
    const dest = join(out, slug);
    await mkdir(join(dest, "loops"), { recursive: true });
    await mkdir(join(dest, "audio"), { recursive: true });

    const portrait = `portrait${extname(state.portrait)}`;
    await copyFile(join(dir, state.portrait), join(dest, portrait));

    const loops: Manifest["loops"] = {};
    const plan = await takesFor(dir, ch, state);
    for (const mood of MOOD_IDS) {
      const done = plan.filter((t) => t.mood === mood && takeState(t) === "done");
      const take = done.find((t) => t.take === state.starred[mood]) ?? done[0];
      if (!take) {
        missing.push(`${ch.name}: no ${mood} loop`);
        continue;
      }
      const src = existsSync(`${take.base}.loop.mp4`) ? `${take.base}.loop.mp4` : `${take.base}.mp4`;
      const mp4 = `loops/${mood}.mp4`;
      const fresh = await copyIfChanged(src, join(dest, mp4));
      loops[mood] = { mp4, take: take.take };
      const w = `loops/${mood}.webm`;
      // A new MP4 makes any old WebM stale, even on an export without WebM.
      if (fresh) await rm(join(dest, w), { force: true });
      if (webm) {
        if (!existsSync(join(dest, w))) {
          await run("ffmpeg", ["-loglevel", "error", "-y", "-i", join(dest, mp4), "-an", "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "36",
            "-row-mt", "1", "-deadline", "good", "-cpu-used", "4", join(dest, `${w}.part.webm`)]);
          await rename(join(dest, `${w}.part.webm`), join(dest, w));
        }
        loops[mood]!.webm = w;
      }
    }

    const lines: ManifestLine[] = [];
    const dialogue = state.dialogue && existsSync(join(dir, state.dialogue)) ? parseDialogue(JSON.parse(await readFile(join(dir, state.dialogue), "utf8"))) : [];
    if (!dialogue.length) missing.push(`${ch.name}: no dialogue`);
    const voice = voiceOf(ch);
    for (const l of dialogue) {
      const { existing } = speechFile(dir, voice, l.text);
      let audio: string | null = null;
      if (existing) {
        audio = `audio/${l.id}${extname(existing)}`;
        await copyIfChanged(join(dir, "speech", existing), join(dest, audio));
      } else {
        missing.push(`${ch.name}: ${l.id} not voiced`);
      }
      lines.push({ ...l, audio, loop: (loops[l.mood] ?? loops.neutral)?.mp4 ?? null });
    }

    const manifest: Manifest = { name: ch.name, slug, role: ch.role, portrait, voice: { model: voice.model, voice: voice.voice }, loops, lines, note: LIP_SYNC_NOTE };
    await writeAtomic(join(dest, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    manifests.push(manifest);
    say(`  ${ch.name}: ${lines.length} lines, ${Object.keys(loops).length} loops`);
  }
  await writeAtomic(join(out, "cast.json"), JSON.stringify({
    title: cast.title,
    note: LIP_SYNC_NOTE,
    characters: manifests.map((m) => ({ name: m.name, slug: m.slug, role: m.role, manifest: `${m.slug}/manifest.json` })),
  }, null, 2) + "\n");
  await writeAtomic(join(out, "index.html"), previewHtml(cast.title, manifests));
  return { out, manifests, missing };
}

/** Copies when the destination is missing or different. Returns true when it copied. */
async function copyIfChanged(src: string, dest: string): Promise<boolean> {
  if (existsSync(dest)) {
    const [a, b] = await Promise.all([readFile(src), readFile(dest)]);
    if (a.equals(b)) return false;
  }
  await copyFile(src, dest);
  return true;
}
