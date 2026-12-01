/**
 * Mock mode: the fake OpenRouter (src/app/fake-openrouter.ts) plus a stand-in dialogue writer,
 * so `--mock` runs the whole pipeline with no key and no spend. Mock output goes to work-mock/
 * and export-mock/, apart from real runs.
 */

import { MOOD_IDS, SITUATIONS } from "./cast.ts";
import { installFakeOpenRouter, type FakeOpenRouter } from "./fake-openrouter.ts";
import { hasFfmpeg } from "./media.ts";

export const MOCK_WORK = "work-mock";
export const MOCK_EXPORT = "export-mock";
export const MOCK_CLIENT = { pollIntervalMs: 20, retryBaseMs: 5 };

const STEMS: Record<string, string[]> = {
  greet: ["Well met, traveller.", "Another face off the dunes. Welcome.", "You look thirsty. Most people do, here."],
  trade: ["Water, cloth or parts. Pick one, pay in salt.", "That price holds until the wind changes.", "I don't haggle before noon."],
  quest: ["The east pylon went dark three nights ago. Someone should look.", "Bring back the courier's satchel and I'll owe you.", "Follow the glass road until it stops shining."],
  farewell: ["Keep the sun on your left.", "Come back with full canteens.", "Safe roads, mostly."],
  hurt: ["Hey! Hands off!", "That's how you treat a merchant?", "I'll remember that."],
};

/** Answers a dialogue request with the count it asked for, cycling through stock lines. */
export function mockDialogue(messages: { role: string; content: string }[]): string {
  const system = messages[0]?.content ?? "";
  const count = Number(system.match(/Write exactly (\d+)/)?.[1] ?? 20);
  const name = system.match(/short lines for ([^,]+),/)?.[1] ?? "the character";
  const lines = Array.from({ length: count }, (_, i) => {
    const situation = SITUATIONS[i % SITUATIONS.length]!;
    const stems = STEMS[situation]!;
    const round = Math.floor(i / SITUATIONS.length);
    return {
      situation,
      mood: situation === "hurt" ? "angry" : MOOD_IDS[(i * 3 + round) % MOOD_IDS.length],
      text: `${stems[round % stems.length]}${round >= stems.length ? ` (${name}, ${round + 1})` : ""}`,
    };
  });
  return JSON.stringify({ lines });
}

export async function startMock(): Promise<FakeOpenRouter> {
  process.env.OPENROUTER_API_KEY ||= "mock-key-not-sent-anywhere";
  return installFakeOpenRouter({ ffmpeg: await hasFfmpeg(), reply: mockDialogue });
}
