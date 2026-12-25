# deploy/: the public site

<https://bunix.ajam.dev> is a Cloudflare Worker with static files. The Worker
answers `/relay.json` (the relays of the site with a token that it renews
itself) and `/r/c/` (the same content from a second source, for the case that a
static file fails). All other paths are plain files, and requests for them
cost nothing. `watch.yml` asks for all files each 15 minutes.

```sh
sh scripts/publish-site.sh          # the newest green run of site.yml on main
sh scripts/publish-site.sh RUN      # or this run
sh scripts/publish-site.sh --back RUN   # go back to a version that was public
```

The script runs on a PC that `gh` and `wrangler` know, and does this in order:

1. `compare.yml` measures the new site against the one that is up: later visits
   (time, and how many go on from the saved memory), and 20 new machines with
   no failed unit. If the new site is worse, the script stops. The first visit
   on a slow line is for information (the owner, 2026-12-23: a slow first visit
   is fine when later starts are quick).
2. `keep.yml` puts the content of the new site into the release `content` of
   this repository ([CONTENT.md](CONTENT.md)).
3. `deploy/deploy.mjs` compares each file with the hashes of the release, scans
   it, and adds the content of all earlier releases from the store. The files of
   the tested site do not change. The new content goes up first, beside the page
   that is up, and also into a second source: the R2 bucket `bunix-content`,
   which the Worker gives under `/r/c/`. `scripts/check-live.mjs` then asks for
   each part from several places. Only when all are good, the new page goes up.
4. `live.yml` opens the public address in Chrome and Edge on Windows.

* The host sends the headers of `_headers`. A file can have at most 25 MiB, so
  the build cuts large files in pieces of 1 MiB.
* It answers a range with the whole file, so the page loads whole pieces.
* The data of a user belongs to this address. It does not change.
* A machine stays with its release, and a deployment removes each file that it
  does not have. So the content of all releases goes up each time, from the
  release `content`, whoever publishes. If a part of an old release or the
  scripts of an old build are missing there, or another version came up in the
  meantime, nothing is published. `releases.json` on the host lists the
  releases that were ever public and the last 30 builds of the page. A release
  that is only in the store did not pass its last check, and stays there.
* Go back: the store has the tested page of each public version
  (`site-RUN.tar`), and its commit, its Worker and its version at Cloudflare
  (`site-RUN.json`). `--back RUN` has two steps. First Cloudflare gives that
  version again, the Worker and the files together, in some seconds
  (`deploy/back.mjs`). Then the same page and the same Worker go up again from
  the store, with the content of all newer releases beside them: a machine that
  was made with a newer release needs it, and the old version does not have it.
  Cloudflare keeps the last 100 versions; when it cannot give one, the second
  step is enough. To practise it at a test address, with a Worker of its own:
  `BUNIX_TEST=https://bunix-test….workers.dev/ sh scripts/publish-site.sh --back RUN`
* The credentials of Cloudflare are on the PC of the owner only.
