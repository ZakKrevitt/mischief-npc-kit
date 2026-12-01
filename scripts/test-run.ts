/**
 * The smallest paid run that shows the kit working: the first character's portrait and one
 * neutral take (3 s at 480p), about $0.155. No dialogue or voice. Copies both into media/.
 *
 *   npm run test-run                        samples/saltglass.json, first character
 *   npm run test-run -- --mock              no key, no spend
 */
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadCast, moodsFor } from "../src/app/cast.ts";
import { makeTakes, planTakes } from "../src/app/loops.ts";
import { MOCK_CLIENT, MOCK_WORK, startMock } from "../src/app/mock.ts";
import { buildCharacter, readState, workDir } from "../src/app/npc.ts";

if (existsSync(".env")) process.loadEnvFile(".env");
const { values, positionals } = parseArgs({ allowPositionals: true, options: { mock: { type: "boolean", default: false } } });
const cast = await loadCast(positionals[0] ?? "samples/saltglass.json");
const ch = cast.characters[0]!;
if (values.mock) await startMock();
const work = values.mock ? MOCK_WORK : process.env.NPC_WORK_DIR || "work";
const client = values.mock ? MOCK_CLIENT : undefined;
const started = Date.now();

// Step 1: the portrait only (dialogue, voice and loops skipped).
const r = await buildCharacter(cast, ch, { work, takes: 1, skipDialogue: true, skipVoice: true, skipLoops: true, mock: values.mock, client });
const dir = workDir(work, r.slug);
const state = (await readState(dir))!;

// Step 2: one neutral take, through the same paid path as the full run.
const neutral = moodsFor(ch).filter((m) => m.id === "neutral");
const plan = planTakes(new Uint8Array(await readFile(join(dir, state.portrait))), neutral, 1, join(dir, "takes"), 3, "480p");
const [take] = await makeTakes(plan, { portraitPath: join(dir, state.portrait), bill: r.bill, log: join(work, "runs.jsonl"), client, onProgress: console.log });
if (!take?.clip) {
  console.error(`No clip: ${take?.error}. Bill: ${r.bill.describe()}`);
  process.exit(1);
}
if (!values.mock) {
  await mkdir("media", { recursive: true });
  await copyFile(join(dir, state.portrait), join("media", `${r.slug}-portrait.${state.portrait.split(".").pop()}`));
  await copyFile(take.clip, join("media", `${r.slug}-neutral.mp4`));
  if (take.loop && take.loop !== take.clip) await copyFile(take.loop, join("media", `${r.slug}-neutral-loop.mp4`));
}
console.log(`Bill: ${r.bill.describe()}, wall time ${((Date.now() - started) / 1000).toFixed(0)} s. Each call is logged in ${work}/runs.jsonl.`);
