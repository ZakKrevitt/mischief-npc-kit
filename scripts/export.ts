/**
 * Exports what is built so far, free: copies and converts files you already paid for.
 *
 *   npm run export -- samples/saltglass.json          (add --mock for the mock cast)
 */
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { loadCast } from "../src/app/cast.ts";
import { exportCast } from "../src/app/export.ts";
import { MOCK_EXPORT, MOCK_WORK } from "../src/app/mock.ts";

// Speech cache keys depend on SPEECH_MODEL, so read .env exactly as npm run cast does.
if (existsSync(".env")) process.loadEnvFile(".env");

const { values, positionals } = parseArgs({ allowPositionals: true, options: { mock: { type: "boolean", default: false }, "no-webm": { type: "boolean", default: false } } });
const cast = await loadCast(positionals[0] ?? "samples/saltglass.json");
const out = values.mock ? MOCK_EXPORT : process.env.NPC_EXPORT_DIR || "export";
const ex = await exportCast(cast, values.mock ? MOCK_WORK : process.env.NPC_WORK_DIR || "work", out, { webm: !values["no-webm"] });
for (const m of ex.missing) console.log(`  missing: ${m}`);
console.log(`Wrote ${out}/cast.json, ${ex.manifests.length} manifests and ${out}/index.html.`);
