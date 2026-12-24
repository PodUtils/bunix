# Feature firefox

Firefox ESR of Debian, with other default settings for a slow CPU without a
GPU: `files/usr/share/firefox-esr/browser/defaults/preferences/web-desktop.js`.
Each one is a default, so the user can change it in `about:config`. The groups:

| Group | Why |
| --- | --- |
| Drawing (`gfx`, `layers`, `ui`, `layout`, `general.smoothScroll`) | No search for a GPU, no movement for decoration, 30 pictures each second, one drawing for a turn of the wheel |
| Processes (`dom.ipc.processPrelaunch`) | No process starts before a page needs it. All others are as in Firefox: each web site has a process of its own (site isolation) |
| Work in the background | Reports, studies, suggestions, translations and checks of a new profile |
| Start page | `start.html`: a search field and a few links, without a script |

In a machine with less than 1 GB for Linux, `web-desktop start` turns site
isolation off (`MOZ_FORCE_DISABLE_FISSION`), and the settings of the page say
so. `desktop/test/sites.ts` checks both and measures what isolation costs.

What each group gains: research/B8-desktop.md. `desktop/test/firefox.ts` measures
it: `STOCK=1` runs without this file.
