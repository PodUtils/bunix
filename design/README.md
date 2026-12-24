# The look of bunix

The picture beside setup uses photographs of the Linux desktop and terminal. It can show the selected system before installation, the arrival of its parts, a sleeping machine and the passage into Linux. Setup, keyboard navigation and Linux startup also work when every scene request fails.

## From the page to the picture

`app/src/scene.ts` holds the facts that setup publishes. `design/src/composition.ts` chooses a photograph set and positions its layers on an 800 × 500 screen. Files sits behind up to two selected program windows. The icons, dock and clock have their own space. Where a system has only terminal photographs, selecting it shows its terminal.

During the download the system layers share the fraction of bytes received. Each part contributes its byte share multiplied by its received fraction. A later installation step also confirms that the download finished. Firefox, Writer and the editor take colour when their feature appears in `done`. The ready picture uses the features setup actually installed. `programs.ts` also supplies the window choices for preload.

`app/src/look.ts` waits for idle time before importing `scene/stage.js`. On a saved start it waits 2.5 s, longer than a saved Linux needs to come back, and cancels the import if Linux already has the window. The first paint uses an embedded relief. The selected theme, resolution and windows determine which colour plates get a preload. All pictures have a low priority, and after the click on Install no colour is asked for until a fifth of Linux is here. Pictures with twice the pixels are only for sharp screens with the picture beside the text. `scene/build.ts` includes only photograph sets belonging to systems in the release. The service worker caches selected scene files on request. A missing colour plate falls back to its relief. A failed request can be retried when the browser comes online.

`design/src/stage.ts` follows the facts and the page theme. The renderer responds to layout changes and image decodes. The browser runs the animations. At rest there is no render loop. Once Linux takes the window the page releases images, nodes, observers and animations.

## Photograph a system

Use an ordinary account on a disposable test machine. Record a real session. Close notifications and remove any private paths, accounts or documents from the scene before capture. Keep the same window geometry at both densities and in both themes.

1. Put the separate wallpaper, icons, dock, clock and windows in `scene/photos/`. Use lossless WebP and name each file `SYSTEM-THEME-DENSITYx-PART.webp`. A set-specific prefix such as `debian-terminal` can distinguish two recordings of the same system. `DENSITY` is 1 or 2.
2. Add the logical bounds and a short description of each part to `scene/photos/parts.json`. Keep the wallpaper first. A terminal recording has a background and horizontal groups of lines. Window accessibility bounds can be saved as `PART.shapes.json` beside the photograph.
3. Keep illustrated content registered with its photograph. The balcony artwork in `scene/garden.svg` belongs inside the Firefox content area. The relief uses the visible crop.
4. Run `python3 design/scene/prepare.py design/scene/photos design/shots/relief` from the repository root. This preparation uses Pillow with WebP support, NumPy and SciPy. The site build uses the committed result. Commit the source photographs, metadata and generated files together.
5. Compare both themes at 100%, then replay an arrival and the final handoff. Inspect narrow screens, fractional device scaling, a missing plate, resize during motion and reduced motion.

## Verify

```sh
sh design/demo/build.sh /tmp/bunix-design
node --test design/test/*.test.ts app/test/unit/{look,relief}.test.ts
node design/test/budget.ts --shots /tmp/bunix-layout
PICTURES=/tmp/bunix-install node app/test/relief.ts
```

The demo uses the setup pages with an example release. The installation test uses the built product, a real kernel and the selected image. Set `CHROME`, `NODE_PATH_DIR`, `TEST_WORK`, `WORK` and `OUT` as for `app/test/setup.ts`. `RELIEF_QUOTA` can set a test profile's quota in bytes. `TERMINAL_PHOTOS` also records a Debian shell at both densities for new source pictures.

The browser budget covers 13 views at eight widths in light and dark. The limits are 20 KB of compressed scene code, 45 KB of inline relief, 400 KB of pictures for one choice at 1× and 1.2 MB at 2×. At 150 ms latency and 20 Mbit/s the colour must appear within 900 ms of first contentful paint. Layout shift must stay at or below 0.02.

## Other design files

`css/tokens.css` and `tokens.json` contain the shared colours. The page styles live in `css/`. `src/logos.ts` and `src/samples.ts` provide the system logos and chooser photographs. `mark/` contains the project mark and signs. `fonts/` contains the two page fonts and their licence.
