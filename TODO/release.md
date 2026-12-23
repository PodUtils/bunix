The inputs from podos, the release, and the public sites.

# T-004: Kernel and image from podos at a pinned commit

**Source:** Skeleton (2026-12-23)
**Category:** release
**Milestone:** M1
**Priority:** P1
**Effort:** M
**Status:** partial

## Problem

The page needs a kernel bundle and a Debian image. `PodUtils/podos` owns both,
and its release has another kernel (commit `f06079e` of unkernel, without
the BPF system call and HID) and no image with systemd for the browser.

## Premise

* Built twice from nothing on a test host: the root archive and the image have
  the same bytes. Sizes: kernel 15.6 MB, image 163.5 MB.
* 12 of 13 checks of the system pass in Node and in Chromium. `IOWeight=` has
  no scheduler in this kernel.
* The work is in the draft pull request `PodUtils/podos#70`. The files and
  their source archive are in the release `testing` of this repository.
* Built: `inputs.lock.json` and `scripts/inputs.mjs` fetch and check them.
* Not measured: the time of both builds on a runner of GitHub.

## Approach

Take the files from the release `testing`. When podos has a release with them,
change the address in `inputs.lock.json`, name the commit of podos there, and
remove the release `testing`.

## Prove

```sh
node scripts/inputs.mjs get site
```

# T-005: Release workflow: the site as an archive, signed, with a check of the published files

**Source:** Skeleton (2026-12-23)
**Category:** release
**Milestone:** M1
**Priority:** P1
**Effort:** M
**Status:** open

## Problem

A person cannot get the product. A release must give one archive that works on
any host with static files, and on a PC with one small server script.

## Premise

* Read: `PodUtils/podos:.github/workflows/release.yml` and
  `PodUtils/podos:scripts/verify-release.sh`. Both bind the signature to the
  commit of the tag.
* Built and not run: `.github/workflows/release.yml`,
  `scripts/release-assets.sh`, `scripts/verify-release.sh`, and the servers
  `scripts/serve/serve.ps1` and `scripts/serve/serve.py`.
* The site has about 200 MB. The image does not become smaller in an
  archive, because it is compressed.
* The kernel, `kwemu` and the image need their source beside them
  (`THIRD_PARTY.md`).

## Approach

1. Build the site from the pinned inputs, and start it in Chromium from the
   unpacked archive.
2. Publish the archive, the packs, the source archives, the list of
   packages, `release-index.json`, `SHA256SUMS` and its cosign bundle, with
   build provenance.
3. scripts/verify-release.sh checks a published release from its public
   files, as in podos.

## Prove

```sh
sh scripts/verify-release.sh TAG
```

## Start condition

`T-003`, `T-004` and the rules `T-015` to `T-041` are done.

# T-006: The public test site

**Source:** The owner (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P1
**Effort:** S
**Status:** partial

## Problem

A new user must be able to open a page and have Linux.

## Premise

* The address is `https://bunix.ajam.dev` (the owner, 2026-12-23).
* Built: `scripts/publish-site.sh` publishes the site that `site.yml` built
  and tested. `.github/workflows/live.yml` opens the public site in Chrome and in
  Edge on Windows.
* Measured on 2026-12-23 with a test page on GitHub Pages: the isolation by
  the service worker, ranges and the relay work in Chrome and Edge 159 on
  Windows. GitHub Pages now holds a small page with the address.
* Not measured: the bytes and the time of a first visit on a slow line.

## Approach

Publish each tested build that changes something for a user, and run
`live.yml` after it. The page says that it is a test version until the beta.

## Prove

```sh
gh workflow run live.yml -R PodUtils/bunix --ref main
```

# T-007: Publish the site with no PC in between

**Source:** Skeleton (2026-12-23)
**Category:** feature
**Milestone:** M2
**Priority:** P2
**Effort:** S
**Status:** blocked

## Problem

A person publishes the site from a PC: 200 MB down from GitHub, then up to
Cloudflare. A forgotten step leaves an old site.

## Premise

* Read: wrangler sends only files that the host does not have.
* The ruling "Test accounts" allows no test account of Cloudflare as a secret
  of CI. A key for the deployment is a different case, and has no ruling.

## Approach

A key that can only publish this Worker goes into the environment of one
workflow, which runs by hand on `main`.

## Prove

```sh
gh workflow run deploy.yml -R PodUtils/bunix --ref main
```

## Blocker

The owner answers Q1 of `TODO/PROGRESS.md`.

# T-046: A part of the site answered HTTP 500 for each new user

**Source:** Measurement of the public site (2026-12-23)
**Category:** defect
**Milestone:** M1
**Priority:** P0
**Effort:** S
**Status:** partial

## Problem

From 08:08 to 08:26 UTC on 2026-12-23, one piece of the image (1024k-0078 of
2f9082ab7853) answered HTTP 500 in 10 of 10 first visits from one PC. A
machine that reads this piece gets a fault of its root disk.

## Premise

* Measured at 08:36: the same piece was good from the same PC, the same place
  of the host (PDX), and two other countries. At 08:50 all 218 files of all
  releases were good from two places, read to the end.
* The piece came with the first deployment of the day (07:46:39 UTC, 196 new
  files). The next deployment (08:35:26) did not send it again, and seconds
  after it the piece was good. So the fault was in the first deployment.
* A browser that loaded build dff98d5dfae0 in this time can have an
  incomplete copy of the image: the load in the background stopped at this
  piece (measured: 120.8 MB of 200.7 MB). To test: a new build completes it.
* The cause is not known. The logs of the Worker are off, and static files do
  not run the Worker.

## Approach

1. The content of a new version goes up before its page, and each part must
   arrive at several places (`scripts/publish-site.sh`).
2. A second source of the content (`deploy/worker.ts`). The page asks there
   after a fault, a wrong length or a wrong digest.
3. `watch.yml` asks for all files each 15 minutes.

## Prove

```sh
node scripts/check-live.mjs --all --full all
node scripts/check-live.mjs --from r/ --full all
gh run list -R PodUtils/bunix -w watch.yml -L 10
```
