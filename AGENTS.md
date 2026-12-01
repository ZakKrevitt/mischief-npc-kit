# AGENTS.md

Notes for coding agents working in this repo or copying from it.

## What this repo is

A generator for game NPCs on one OpenRouter key. For each character in a cast file it makes a portrait, a dialogue set, a voiced file per line and mischief mood loops, then exports a manifest per character that maps every line to its audio and loop.

- `src/mischief.ts`: the shared mischief client from mischief-template, byte for byte. Change it there first, then copy it here.
- `src/app/npc.ts`: one character's four paid steps (portrait, dialogue, voice, loops), each cached.
- `src/app/loops.ts`: mood takes with hash names, resume, the `.unknown` block, `createBatchGuard`, ping-pong loops. Same file as mischief-character-voice.
- `src/app/openrouter.ts`: `chatJson`, `makeStill` and `speak`. One POST each, never retried.
- `src/app/export.ts` and `src/app/preview.ts`: free steps, files you already paid for.
- `src/app/fake-openrouter.ts`: a fake OpenRouter installed as global `fetch`. `--mock` and every test use it.

## Models and prices

Checked against the OpenRouter models API on 2026-12-01. Check again before you rely on them: `GET /api/v1/models?output_modalities=image`, `GET /api/v1/audio/speech/models`, `GET /api/v1/videos/models`.

| Job | Default model | Price | Status |
| --- | --- | --- | --- |
| Mood takes | `tbc/mischief-1` | 0.5 cents per second at 480p, 1 cent at 720p. A 3 s 480p take is $0.015 | Tested |
| Portrait | `google/gemini-3-pro-image` via `/api/v1/chat/completions`, `modalities: ["image","text"]`, `image_config.aspect_ratio: "16:9"` | about $0.14 | Tested 2026-12-01 here and in mischief-character-voice ($0.138) |
| Dialogue | `google/gemini-3.5-flash-lite` with `response_format: {type: "json_object"}` | $0.30 per million input tokens, $2.50 per million output | This model untested by us |
| Voice | `elevenlabs/eleven-v4-turbo`, `mp3` | listed as $0.00004 per input unit, read as per character | Tested 2026-12-01 with voice `charlie`: MP3 back, no cost reported. The voices in the sample cast (`alice`, `will`, `bill`) are untested |

Override them in `.env` with `CHAT_MODEL`, `IMAGE_MODEL` or `SPEECH_MODEL`, or per character with `voice.model` in the cast file. Voice ids differ by model: the speech models list shows each model's voices and formats.

## The speech call

`POST /api/v1/audio/speech` with `{ model, input, voice, response_format }`, OpenAI compatible, returns the audio bytes and no cost. Costs for voice are estimates from the listed price; check https://openrouter.ai/activity for the real number. The file is named by its first bytes; anything unrecognised is wrapped as 24 kHz mono 16-bit PCM WAV (fix the rate in `asPlayableAudio` if a model sends another).

## Rules for code here

- Every POST is a paid call. Never retry one automatically.
- Save a video job to `<take>.job.json` the moment `submit()` returns; the next run resumes it with `resume(job)`.
- A video submit that failed with a 5xx or network error may have started a paid job: count its estimate and write `<take>.unknown`, and do not submit that take again until the user deletes the file.
- Run at most 3 jobs at once. Stop the loop batch when `createBatchGuard().failed(err)` is true, and stop voicing when `isFatal(err)` is true (no key, 401, 402, 403).
- Validate the dialogue before voicing it: `parseDialogue` drops lines with an unknown situation, duplicate text or more than 200 characters, maps an unknown mood to neutral, and refuses a draft with fewer than 10 usable lines.
- Name every paid output by a hash of its inputs, so an unchanged input is never paid for twice.
- Show the cost and wall time of every call and the total, and say when a cost is estimated.
- The key comes from `OPENROUTER_API_KEY` in `.env`.
- Do not clone a real person's voice or animate a real person's face without their consent.

## mischief limits that shape this kit

- Image to video only: every take starts from the portrait. Frame the face in the middle third; other shapes are center-cropped to 16:9.
- No `last_frame`, so takes are ping-ponged (forward, then reversed) to loop. Keep mood prompts small and centred.
- 3 or 5 s, 16 fps, no audio. The seed is not repeatable: keep a take by keeping its MP4, which is why takes are starred.
- Outputs expire after 24 hours; takes are downloaded as soon as they finish. A take resumed after its link expired (410 on download of a completed job, or a download error after its `expires_at`; a bare 404 can be brief and keeps the job file) drops its job file and says so: the next run makes it again as a new paid take, never the same run.

## Extending

- More situations or moods: `SITUATIONS`, `MOOD_IDS` and `DEFAULT_MOOD_PROMPTS` in `cast.ts`. Dialogue is cached by the exact request sent (model, system and user prompt), so new situations or moods make a new draft, while a changed look, voice or mood animation keeps the old one.
- Engine formats: `export.ts` writes plain JSON. Write an adapter from the manifest (Godot resources, Unity ScriptableObjects, Ink tags) rather than changing the manifest shape.
- Mood-aware delivery: models with `instructions` (the Gemini TTS models) can take a per-line note such as "angry, clipped". Put it on the voice call, and include it in the speech cache key (it already is).
- Run `npm test` (offline) and `npm run typecheck` before pushing.

## What broke or surprised

- The speech endpoint reports no cost, unlike chat and image calls.
- First paid run (2026-12-01, `npm run test-run`): Oda Venn's portrait and one 3 s 480p neutral take, $0.154 in all. The take is a gentle push in with a slight head turn; the ping-ponged loop does not jump. Dialogue, voice and the full cast are not yet run with a key.
