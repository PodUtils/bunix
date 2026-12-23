# deploy/: the public site

<https://bunix.ajam.dev> is a Cloudflare Worker with static files. The Worker
answers one path, `/relay.json`: the relays of the site with a token that it
renews itself. All other paths are plain files, and requests for them cost
nothing.

```sh
gh run download RUN -R PodUtils/bunix -n site -D /tmp/site      # the site that site.yml built and tested
node deploy/deploy.mjs /tmp/site/site.tar --check               # unpack and check only
node deploy/deploy.mjs /tmp/site/site.tar                       # and publish
```

* The host sends the headers of `_headers`. A file can have at most 25 MiB, so
  the build cuts large files in pieces of 1 MiB.
* It answers a range with the whole file, so the page loads whole pieces.
* The data of a user belongs to this address. It does not change.
* A machine stays with its release. Give `--keep` with the site of the last
  deployment, or a machine of an older release cannot start.
* The credentials of Cloudflare are on the PC of the owner only.
