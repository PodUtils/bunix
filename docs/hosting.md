# Hosts for the site

The site is a directory of static files (about 200 MB: the kernel 16 MB, the
Debian image 163 MB, the started machine 15 MB). Any host with https can
serve it. This page gives what a host must do, and compares free hosts. The
limits come from the documents of the hosts, read on 2026-12-23. "Measured"
means that a request of that date showed it.

## What a host must do

| Need | If the host cannot do it |
| --- | --- |
| https | No way round. The browser gives a page on http no worker for the kernel. `http://localhost` is allowed. |
| `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` on the page and on the scripts of workers | The service worker of the page adds them. The first visit then loads the page two times, and a browser that blocks service workers cannot start Linux. |
| Answers to range requests (206) | The page loads whole parts of 16 MiB. The first commands on a slow line wait longer. |
| A long cache time for files whose name comes from their content | The browser asks again after the cache time. It then gets a short answer (304) and no data. |
| No other pages on the same origin | The storage of the user is open to each script of the origin. |

The service worker does not answer for the kernel and the image. V8 keeps
the compiled code of a wasm file only when the file comes from the network
stack of the browser.

## Free hosts

| Host | Headers | Ranges | Size limits | Transfer | Cache time |
| --- | --- | --- | --- | --- | --- |
| GitHub Pages | no way to set them: service worker | yes (measured) | site 1 GB, deployment in 10 minutes | soft limit 100 GB a month | 10 minutes, fixed (measured) |
| Cloudflare Pages | file `_headers` | no: 200 with the whole file | 25 MiB a file, 20,000 files | no limit in the documents | free to set |
| Cloudflare Workers, static assets | file `_headers` | no; a Worker script can add them, and then the limits of Workers count | the same | requests to assets are free | free to set |
| Vercel | a file of settings; the page of unkernel uses it (measured) | not measured | not checked | not checked | free to set |
| Own server | free to set | yes | none | of the server | free to set |

## Result

* **GitHub Pages** is the first demo: it needs no account beside the one of
  the repository, and it answers ranges. It loses three things: the first
  visit loads the page two times, large files are checked again after 10
  minutes, and 100 GB a month are about 500 visits that load all of the
  image.
* **Cloudflare Pages** is the better host for many visitors: real headers and
  no transfer limit. It needs an account and an API token of the owner, and
  the page must load whole parts.
* A domain of its own is needed when a second page of `PodUtils` comes to
  the same host name, because both would share one storage.
