# design: the look of bunix

Colours, type, words in a calm column, and the mark: two threads over two
threads, a woven "#", the prompt of root.

## Files

| Path | What it has |
| --- | --- |
| css/ | `tokens.css` (all colours, sizes and times), `base.css`, `setup.css`, `machine.css` |
| tokens.json | The same colours for programs that are not web pages: the desktop in Linux, the terminal |
| src/samples.ts, src/logos.ts | The logo of a system, and a real picture of it |
| src/stage.ts | What the page asks of the scene beside the text |
| shots/ | Real pictures of the systems, light and dark, cut from a run |
| mark/, fonts/ | The mark, the name, the signs, the icons; two fonts with their licence |
| demo/ | A page to click through, with a made-up release. No Linux runs in it |

## Rules

* The page is complete without a scene. `app/src/look.ts` is the only place
  that loads one, when the browser is idle. A start of Linux never waits for it.
* Now there is no scene: it is being made new. `SCENE` in `app/src/look.ts` is
  false, `app/build.sh` makes no `stage.js`, and the body has no `data-stage`,
  so the text stands in one column in the middle.
* A picture of a system is real. No drawing takes its place. A list shows
  pictures for all its systems, or for none.
* A colour or a size is a custom property of `tokens.css`. Code has none.

## Commands

```sh
design/demo/build.sh OUT              # the page to click through
node --test design/test/*.test.ts     # colours, contrast
CHROME=... node design/test/budget.ts # size, layout, widths, in a browser
```
