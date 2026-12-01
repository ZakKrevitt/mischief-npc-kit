/**
 * Builds the cast: per character a portrait, a dialogue set, voiced lines and mood loops,
 * then exports them. Paid. Rerunning pays only for what is missing.
 *
 *   npm run cast -- samples/saltglass.json --dry-run           prompts and the cost, nothing made
 *   npm run cast -- samples/saltglass.json --only oda-venn     one character first (recommended)
 *   npm run cast -- samples/saltglass.json                     the whole cast
 *   npm run cast -- samples/saltglass.json --mock              no key, no spend (work-mock/, export-mock/)
 *
 * Options: --takes 2 (per mood), --lines 24 (20 to 40), --duration 3, --resolution 480p,
 * --image art.png (with --only), --skip-voice, --skip-loops.
 */

import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { loadCast, slugify } from "../src/app/cast.ts";
import { exportCast } from "../src/app/export.ts";
import { Bill } from "../src/app/media.ts";
import { MOCK_CLIENT, MOCK_EXPORT, MOCK_WORK, startMock } from "../src/app/mock.ts";
import { buildCharacter } from "../src/app/npc.ts";
import type { Duration, Resolution } from "../src/mischief.ts";

if (existsSync(".env")) process.loadEnvFile(".env");

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    only: { type: "string" },
    takes: { type: "string" },
    lines: { type: "string" },
    duration: { type: "string" },
    resolution: { type: "string" },
    image: { type: "string" },
    "skip-voice": { type: "boolean", default: false },
    "skip-loops": { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
    mock: { type: "boolean", default: false },
  },
});

const cast = await loadCast(positionals[0] ?? "samples/saltglass.json");
const chosen = values.only ? cast.characters.filter((c) => slugify(c.name) === values.only || c.name === values.only) : cast.characters;
if (!chosen.length) throw new Error(`No character "${values.only}". Names: ${cast.characters.map((c) => slugify(c.name)).join(", ")}.`);
if (values.image && chosen.length !== 1) throw new Error("--image needs --only <character>.");

if (values.mock) await startMock();
const work = values.mock ? MOCK_WORK : process.env.NPC_WORK_DIR || "work";
const out = values.mock ? MOCK_EXPORT : process.env.NPC_EXPORT_DIR || "export";
const started = Date.now();
const total = new Bill();
let planned = 0;
let failed = 0;

for (const ch of chosen) {
  // Passed in, so what was paid is still counted when a later step throws.
  const bill = new Bill();
  try {
    const r = await buildCharacter(cast, ch, {
      bill,
      work,
      takes: values.takes ? Number(values.takes) : undefined,
      lines: values.lines ? Number(values.lines) : undefined,
      duration: values.duration ? (Number(values.duration) as Duration) : undefined,
      resolution: values.resolution as Resolution | undefined,
      image: values.image,
      skipVoice: values["skip-voice"],
      skipLoops: values["skip-loops"],
      dryRun: values["dry-run"],
      mock: values.mock,
      client: values.mock ? MOCK_CLIENT : undefined,
    });
    planned += r.plannedUsd;
    for (const f of r.failures) console.log(`  failed: ${f}`);
    failed += r.failures.length;
    if (!values["dry-run"] && !values.mock) console.log(`  ${ch.name}: ${r.bill.describe()}`);
  } catch (err) {
    failed++;
    console.error(`  ${ch.name} stopped: ${(err as Error).message}`);
    if (/OPENROUTER_API_KEY|401|402|403/.test((err as Error).message)) break;
  } finally {
    for (const l of bill.lines) total.add(l.what, l.estimated ? null : l.usd, l.usd, l.wallTimeMs);
  }
}

if (values["dry-run"]) {
  console.log(`\nEstimated total: $${planned.toFixed(3)}. Nothing was made.`);
} else {
  console.log("\nExporting...");
  const ex = await exportCast(cast, work, out);
  for (const m of ex.missing) console.log(`  missing: ${m}`);
  console.log(`\nBill: ${values.mock ? "$0 (mock: nothing was sent to OpenRouter)" : total.describe()}, wall time ${((Date.now() - started) / 1000).toFixed(0)} s${failed ? `, ${failed} failures (not retried)` : ""}.`);
  console.log(`Open ${out}/index.html to hear each line with its loop. Change a loop: npm run star -- <character> <mood> <take>`);
  if (failed) process.exitCode = 1;
}
