# design: the look of bunix

A computer of bunix is a cloth. The parts of Linux are woven into it, row by
row, with the real bytes of the installation. A page shows the cloth of the
machine that it is about.

| What a person sees | What it is |
| --- | --- |
| The weave and the stripes | The system: Debian plain weave, Ubuntu twill, Arch Linux herringbone, Alpine Linux waffle |
| A band near the end | A program that the user picked. Each has its own dye and its own small weave |
| The dark hem | The name of the machine in ones and zeros, one tile for each letter |
| The label | The logo of the system |
| Bare warp threads | The part of the installation that is still to come |
| Rolled up | Linux is asleep or off |
| Missing rows and a red thread | A fault |
| The cloth over the whole window | The way into Linux, and back |

## Files

| Path | What it has |
| --- | --- |
| css/ | `tokens.css` (all colours, sizes and times), `base.css`, `setup.css`, `machine.css` |
| tokens.json | The same colours for programs that are not web pages: the desktop in Linux, the terminal |
| src/draft.ts | The draft of a cloth: threads, weaves, parts, icon. No DOM |
| src/flat.ts, src/samples.ts | Flat pieces of a cloth on a 2D canvas: samples, bands, the hem, the icon |
| src/scene/ | The cloth in WebGL2: path and camera (`geometry.ts`), shaders, buffers (`gl.ts`), poses and time (`scene.ts`) |
| src/still.ts | The same cloth on a 2D canvas, for a browser without a graphics card that it trusts |
| src/stage.ts | The part that the page loads. It listens to `app/src/scene.ts` |
| mark/, fonts/ | The mark, the name, the signs, the icons; two fonts with their licence |
| demo/ | A page to click through, with a made-up release. No Linux runs in it |
| tools/ | Pictures that need a graphics card: the wallpapers |

## Rules

* The page works without the cloth. `app/src/look.ts` loads it when the
  browser is idle. A start of Linux never waits for it.
* The cloth is drawn only while something moves. When Linux has the window,
  the WebGL context and all memory are given back.
* No library. three.js alone, with only the parts that a scene needs, is
  114 KB compressed (release 0.188, measured with esbuild and brotli); the
  whole look with its scene is 12 KB.
* A colour or a size is a custom property of `tokens.css`. Code has none.
* One picture shows one cloth: each picture uses `clothOf()`.
* A new system needs a plan in `SYSTEMS`, a new program a line in `FEATURES`
  (`src/draft.ts`). Without them they get the plan of Debian and a plain band.

## Commands

```sh
design/demo/build.sh OUT              # the page to click through
node --test design/test/*.test.ts     # colours, contrast, weaves
CHROME=... node design/test/budget.ts # size, rest, memory, widths, in a browser
```

For the wallpapers, build `tools/pictures.ts` with esbuild beside the demo,
open `tools/pictures.html` in a browser with a graphics card, and call
`wallpaper(system, theme, width, height)` in its console.
