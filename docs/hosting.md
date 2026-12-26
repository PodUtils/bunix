# Hosts for the site

The site is a directory of static files: about 200 MB for text only (the
kernel 16 MB, the Debian image 163 MB, the started machine about 28 MB), and
about 1 GB with the layers of all programs. Any host with https can
serve it. This page gives what a host must do, and compares free hosts. The
limits come from the documents of the hosts, read on 2026-12-23. "Measured"
means that a request of that date showed it.

A test page on GitHub Pages passed in
Chrome 159 and Edge 159 on Windows Server 2025 on 2026-12-23: isolation by the
service worker after a second load, a worker with shared memory and files,
ranges, a part of 16 MiB at 26 to 107 MB/s, and a connection through the
relay.

## What a host must do

| Need | If the host cannot do it |
| --- | --- |
| https | No way round. The browser gives a page on http no worker for the kernel. `http://localhost` is allowed. |
| `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` on the page and on the scripts of workers | The service worker of the page adds them. The first visit then loads the page two times, and a browser that blocks service workers cannot start Linux. |
| Answers to range requests (206) | The page loads whole pieces of 1 MiB. |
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

* The site is at **<https://bunix.ajam.dev>**: Cloudflare Workers with static
  assets (the owner, 2026-12-23). It has real headers and no limit of
  transfer. It answers no ranges, so the page loads whole pieces of 1 MiB.
  `deploy/README.md` gives the procedure.
* GitHub Pages works too (measured), with three losses: the first visit loads
  the page two times, large files are checked again after 10 minutes, and
  100 GB a month are about 500 visits that load all of the image. It holds
  only a small page that names the address of the site.
* The address does not change: the machines of the users belong to it.
