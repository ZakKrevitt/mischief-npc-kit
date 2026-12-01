# DESIGN.md

## Surface brief: the export preview (export/index.html)

- Visitor mode: Operate. A game developer checks each line with its loop before taking the files into the engine.
- Visual direction: a clean-line comic proof sheet. Bone paper, one even ink line weight for every border, coral for the mood tags, a single sky blue for focus. The bone ground is taken from the sample cast's own world (bleached bone megastructures) rather than reached for by default.
- Intensity: restrained. The portraits and loops carry the colour.
- Signature move: the line being played turns solid ink, like a panel being inked, and the stage swaps to its mood loop in place.

Chosen by the builder from the brief, not picked by the owner. Change them here first if the direction changes.

## System

| Token | Value | Use |
| --- | --- | --- |
| `--bone` | `#ece6da` | Page ground |
| `--bone-2` | `#e1d8c6` | Line hover |
| `--ink` | `#1d2226` | Text, borders, the playing line, the selected character |
| `--ink-2` | `#4f565b` | Secondary text |
| `--coral` | `#b4442c` | Mood tags, selection |
| `--sky` | `#2b6c9e` | Focus ring |

- Type: Bricolage Grotesque from Google Fonts with a system fallback (the page also works offline), upright only. Tabular numerals.
- Components: native buttons (`aria-pressed` for the character picker, `aria-current` for the playing line). No framework: the page is one static file with the data inlined, so it opens from disk.

## Screen spec

- Goal: hear any line with the loop it will play under in the game.
- Primary action: click a line.
- Decision order: character, then situation (greet, trade, quest, farewell, hurt), then line.
- States:
  - Nothing exported: says to run `npm run cast`, then `npm run export`.
  - No dialogue for a character: says so in the lines column.
  - Line not voiced: the line is disabled with "Not voiced yet" as its title.
  - Playing: the line turns ink, the stage shows its mood loop, the caption names the mood and line id; when the audio ends it returns to neutral.
  - Mood with no loop: the line plays over the neutral loop (the manifest says so too).
- On narrow screens the stage stays pinned at the top while the lines scroll.
- The header always says mood loops are not lip sync.
