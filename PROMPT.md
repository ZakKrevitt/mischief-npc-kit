# Copy for AI

Paste this into your coding agent.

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
