/**
 * Picks the take a mood uses, then exports again.
 *
 *   npm run star -- oda-venn angry 2                 (add --mock for the mock cast)
 */
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { loadCast, type MoodId } from "../src/app/cast.ts";
import { exportCast } from "../src/app/export.ts";
import { MOCK_EXPORT, MOCK_WORK } from "../src/app/mock.ts";
import { starTake } from "../src/app/npc.ts";

// Speech cache keys depend on SPEECH_MODEL, so read .env exactly as npm run cast does.
if (existsSync(".env")) process.loadEnvFile(".env");

const { values, positionals } = parseArgs({ allowPositionals: true, options: { mock: { type: "boolean", default: false }, cast: { type: "string", default: "samples/saltglass.json" } } });
const [slug, mood, take] = positionals;
if (!slug || !mood || !take) throw new Error("Usage: npm run star -- <character> <mood> <take>");
const cast = await loadCast(values.cast);
const work = values.mock ? MOCK_WORK : process.env.NPC_WORK_DIR || "work";
const s = await starTake(work, cast, slug, mood as MoodId, Number(take));
console.log(`${s.name}: ${mood} now uses take ${take}.`);
await exportCast(cast, work, values.mock ? MOCK_EXPORT : process.env.NPC_EXPORT_DIR || "export", { say: () => {} });
console.log("Exported again.");
