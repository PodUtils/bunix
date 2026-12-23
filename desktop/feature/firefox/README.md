# Feature firefox

Firefox ESR as Debian builds it. The package and its files are not changed, and
the image has no settings for it: the rules of Mozilla for the name "Firefox"
count changed default settings as a change of the software
(https://www.mozilla.org/foundation/trademarks/distribution-policy/).

## "Lighter Firefox": a choice of the user

`web-desktop firefox-light on` copies `/usr/share/web-desktop/firefox-light.json`
to `/etc/firefox/policies/policies.json`, the place for the administrator of a
computer. The user of this Linux is its administrator, and only the user turns it
on. Firefox shows the list in `about:policies` and says in its settings that such
a list exists. Each value has the status "default", so the user can still change
it in `about:config`. `web-desktop firefox-light off` removes the file. A policy
file that somebody else wrote stays: the command refuses.

| Setting | Value | Reason |
| --- | --- | --- |
| `gfx.webrender.software` | true | There is no GPU in the guest. Firefox does not try one first |
| `layers.gpu-process.enabled` | false | No process for a GPU that is not there |
| `dom.ipc.processPrelaunch.enabled` | false | No process before a page needs it |
| `layout.frame_rate` | 30 | Half of the drawings while something moves |
| `general.smoothScroll` | false | One drawing for a turn of the wheel, not ten |
| `ui.prefersReducedMotion` | 1 | No movement for decoration, also in pages that ask for this |

Not in the list, on purpose: the start page, the search, add-ons, reports to
Mozilla, checks of downloads, and the separation of web sites into processes.
What the list gains: research/B8-desktop.md.
