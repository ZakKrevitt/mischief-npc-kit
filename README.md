# mischief-npc-kit

Describe a cast of game characters; get for each one a set of voiced lines and mood portraits, exported as files a game engine can load. A chat model writes the dialogue, a speech model voices it in a fixed voice per character, and [tbc/mischief-1](https://openrouter.ai/tbc/mischief-1) animates the portrait for five moods. All on one OpenRouter key.

The sample cast is Saltglass Bazaar, a caravan market under a huge abandoned megastructure, drawn in a clean-line European sci-fi comic style: a water merchant, a courier robot and a gate marshal.

![Oda Venn, the water merchant, neutral loop](media/oda-venn-neutral.gif)

Oda Venn from the sample cast: portrait and one 3 s 480p neutral take from `npm run test-run`. Cost and time are in AGENTS.md.

## Copy for AI

```text
Build a game NPC kit generator in this project on OpenRouter: the user describes a cast of
characters (name, role, personality, look, voice id), and gets for each one a dialogue set,
voiced lines and tbc/mischief-1 mood portraits, plus a JSON manifest a game engine can load.
Use https://github.com/ZakKrevitt/mischief-npc-kit as the reference implementation, especially
src/mischief.ts (copy it in as-is), src/app/npc.ts, src/app/loops.ts, src/app/export.ts and AGENTS.md.
Per character:
1. Portrait: one 16:9 still from an image model with one shared style line for the whole cast
   (or the user's art padded to 16:9), face in the middle third.
2. Dialogue: a chat model writes 20 to 40 lines tagged by situation (greet, trade, quest,
   farewell, hurt) and mood (neutral, happy, angry, sad, surprised), as JSON. Validate it and
   refuse a draft with too few usable lines before anything is voiced.
3. Voice: keep one voice id per character from GET /api/v1/audio/speech/models; render every
   line with POST /api/v1/audio/speech. Cache by a hash of model, voice and text.
4. Loops: mischief takes for each mood, 2 each at 3 s 480p, ping-ponged into seamless loops;
   the user stars one per mood.
5. Export: a folder per character with audio, loops (MP4 and WebM), the portrait and a manifest
   mapping each line to its audio file and mood loop, plus a static preview page.
Mood loops are not lip sync: say so in the manifest and the preview.
Check current model ids and prices first (GET /api/v1/models?output_modalities=image,
GET /api/v1/audio/speech/models, GET /api/v1/videos/models); do not trust ids from memory.
mischief is image to video only: every clip needs a start image AND a prompt. 16:9 only, 3 or 5
s, 480p (832x480) or 720p, 16 fps, no audio, seed not repeatable. The video API is async: POST
/api/v1/videos, poll the polling_url until completed, download
/api/v1/videos/{id}/content?index=0 within 24 hours.
Read the key from OPENROUTER_API_KEY in .env and never hardcode it. Run at most 3 jobs at once
and stop a batch when createBatchGuard says so (or on a 401, 402 or 403 for speech). Save each
video job id as soon as it is submitted, and name every paid output by a hash of its inputs so a
rerun never pays twice. Show the cost and wall time of every call and the total. Never retry a
paid call automatically.
```

## Quickstart

Needs Node 20.12 or newer, and ffmpeg for the seamless loops, the WebM exports and padding your own art.

```bash
git clone https://github.com/ZakKrevitt/mischief-npc-kit && cd mischief-npc-kit
npm install
cp .env.example .env                                         # then paste your key from openrouter.ai/settings/keys
npm run cast -- samples/saltglass.json --dry-run             # every prompt and the cost, nothing made
npm run cast -- samples/saltglass.json --only oda-venn       # one character first, about $0.38
open export/index.html                                       # click a line to hear it with its loop
npm run cast -- samples/saltglass.json                       # the rest of the cast
```

Build one character first and check it before the whole cast: a dialogue draft or a voice you do not like costs less to fix on one.

No key yet? `npm run cast -- --mock` runs the whole pipeline against a fake OpenRouter (placeholder portraits, stock lines, a hum for a voice) into `work-mock/` and `export-mock/`. Nothing is billed.

Options: `--takes 2` per mood, `--lines 24` (20 to 40), `--duration 3`, `--resolution 480p`, `--image art.png` with `--only` to use your own art, `--skip-voice`, `--skip-loops`. Change which take a mood uses with `npm run star -- oda-venn angry 2`; it exports again. `npm run export` re-exports for free.

## What you get

```text
export/cast.json                         names, roles and where each manifest is
export/<character>/manifest.json         every line with its situation, mood, audio and loop
export/<character>/audio/greet-01.mp3   one file per line
export/<character>/loops/angry.mp4       the starred take of each mood as a seamless loop (and .webm)
export/<character>/portrait.png
export/index.html                        a static preview: open it from disk, no server
```

A manifest line looks like this:

```json
{ "id": "trade-02", "situation": "trade", "mood": "happy", "text": "That price holds until the wind changes.",
  "audio": "audio/trade-02.mp3", "loop": "loops/happy.mp4" }
```

In the game, play `audio` and loop `loop` while it plays, then go back to the neutral loop. The loops are mood loops, not lip sync: the mouth moves on its own and is not matched to the words. Each manifest carries that note.

## What it costs

| Per character | Cost |
| --- | --- |
| Portrait, google/gemini-3-pro-image | about $0.14 |
| Dialogue, 24 lines, google/gemini-3.5-flash-lite | under $0.01 |
| Voice, 24 lines, elevenlabs/eleven-v4-turbo | about $0.09 (estimated: the speech API reports no cost) |
| Loops, 5 moods x 2 takes at 3 s 480p | $0.15 |
| Total | about $0.38 |

Prices from the OpenRouter models API on 2026-12-01. Every call prints its cost and wall time, and `work/runs.jsonl` keeps a line per call. Exporting and starring are free.

## How it works

Everything paid is cached by a hash of its inputs: the dialogue by model, world and character; each voiced line by model, voice and text; each mood take by portrait, prompt, length, quality and take number. Change the personality and you get a new dialogue draft; change only the voice and the lines are voiced again but not rewritten. A video job is saved the moment it is submitted, so an interrupted run resumes it instead of paying again. [AGENTS.md](AGENTS.md) has the API facts and rules.

## When not to use it

- You need lip sync. Use a lip sync or avatar model, and keep this kit's dialogue and voice steps.
- You need hundreds of characters with no review. Build one, listen, then scale.
- Do not clone a real person's voice or animate a real person's face without their consent.

## Layout

```text
src/mischief.ts            the shared mischief client (from mischief-template, unchanged)
src/app/cast.ts            the cast file, moods, situations, prompts, dialogue checks
src/app/npc.ts             one character's four paid steps, each cached
src/app/loops.ts           mood takes: hash names, resume, batch guard, ping-pong loops
src/app/openrouter.ts      chat, still and speech calls, with cost and wall time
src/app/export.ts          manifests, audio, loops, cast.json
src/app/preview.ts         the static preview page
src/app/fake-openrouter.ts the fake API behind --mock and the tests
scripts/                   cast, export, star, test-run, check-keys
samples/saltglass.json     the sample cast
AGENTS.md                  for coding agents: API facts, rules, what is untested
PROMPT.md                  the Copy for AI prompt
DESIGN.md                  the preview page's design brief
```

## Keys

The key lives only in `.env`, which git ignores. `npm install` turns on a pre-push hook that refuses to push anything that looks like a key, in the files or in history. Run it by hand with `npm run check-keys`.

## License

MIT.
