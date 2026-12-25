# Host bunix yourself

Serve the built site as static files over HTTPS. Local development can use HTTP on localhost. Give bunix its own origin. Each script on that origin can read the Linux storage belonging to it.

## Deliver a matching build

Keep `index.html`, `sw.js`, `site.json`, `config.json` and `releases.json` available for revalidation. Files under `p/BUILD/` belong to one build. Content under `c/HASH/` is immutable and can have a long cache time.

Keep old content and releases on the host. Each computer uses the system it was made with. Keep the files of earlier page builds for tabs that are still open.

Serve the guide directories under `help/` with revalidation. Their styles, search index and pictures have versioned addresses under `p/BUILD/`. After the Linux page has installed its worker, a reader can open a guide for the first time without a connection. Opening a guide directly does not install Linux or register that worker.

## Workers and large files

Send these response headers on the page and worker scripts.

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

The supplied _headers file works on hosts that read it. Otherwise the service worker can add the headers, which requires another page load on first visit. With no isolation the page can report a one-processor limit.

Range responses let the browser fetch a part of a file. If the host returns the whole file, the build’s pieces limit each download. Keep the site owner’s relay and mirror settings in `config.json`.

Read the [hosting notes](https://github.com/PodUtils/bunix/blob/main/docs/hosting.md).
