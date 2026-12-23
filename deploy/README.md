# deploy/: the public site

<https://bunix.ajam.dev> is a Cloudflare Worker with static files. The Worker
answers one path, `/relay.json`: the relays of the site with a token that it
renews itself. All other paths are plain files, and requests for them cost
nothing.

```sh
sh scripts/publish-site.sh          # the newest green run of site.yml on main
sh scripts/publish-site.sh RUN      # or this run, for example the last good one
```

The script runs on a PC that `gh` and `wrangler` know. It takes the site that
`site.yml` built and tested. First `compare.yml` measures it against the site
that is up: the time of a new user to the first answered command at 20 Mbit/s
and 40 ms, and 20 new machines with no failed unit. If the new site is more
than 5 percent slower, the script stops. Then it compares each file with the
hashes of the release, scans it, publishes it, and opens the public address in
Chrome and Edge on Windows (`live.yml`).

* The host sends the headers of `_headers`. A file can have at most 25 MiB, so
  the build cuts large files in pieces of 1 MiB.
* It answers a range with the whole file, so the page loads whole pieces.
* The data of a user belongs to this address. It does not change.
* A machine stays with its release. deploy/kept on the PC collects the content
  of all releases, and each deployment has all of it. `--fresh` of
  `deploy/deploy.mjs` drops the old ones: then an older machine must start
  from what the browser kept.
* The credentials of Cloudflare are on the PC of the owner only.
