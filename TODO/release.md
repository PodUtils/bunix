The inputs from podos, the release, and the public sites.

# T-004: Kernel and image from podos at a pinned commit

**Source:** Skeleton (2026-12-23)
**Category:** release
**Milestone:** M1
**Priority:** P1
**Effort:** M
**Status:** blocked

## Problem

The page needs a kernel bundle and a Debian image. `PodUtils/podos` owns both,
and its release has another kernel (commit `f06079e` of unkernel, without
the BPF system call and HID) and no image with systemd for the browser.

## Premise

* Built twice from nothing on a test host: the root archive and the image have
  the same bytes. Sizes: kernel 15.6 MB, image 163.5 MB.
* 12 of 13 checks of the system pass in Node and in Chromium. `IOWeight=` has
  no scheduler in this kernel.
* The work is on a branch of podos that is not published.
* Not measured: the time of both builds on a runner of GitHub.

## Approach

Pin a commit of podos. A workflow builds the kernel and the image from it, and
keeps both by their hashes, so that a push that changes only the page builds
none of them. When podos has a release with these files, take them by URL and
SHA-256, and remove the build.

## Prove

```sh
gh workflow run build.yml --ref main
sha256sum --check SHA256SUMS
```

## Blocker

The session that owns the system part publishes its branch in `PodUtils/podos`
(a pull request). The entry goes on when the commit is there.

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

`T-003` and `T-004` are done.

# T-006: A public demo site on GitHub Pages

**Source:** The owner (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P1
**Effort:** S
**Status:** partial

## Problem

A new user must be able to open a page and have Linux. No page exists.

## Premise

* Measured: GitHub Pages answers range requests with 206, and sends
  `Cache-Control: max-age=600`. It cannot send the headers for isolation.
* The service worker of the page adds these headers. The first visit loads
  the page two times.
* Limits: 1 GB for the site, 100 GB of transfer a month (`docs/hosting.md`).
* Built: a test page (`scripts/host-test/index.html`) and its workflow
  (`.github/workflows/pages.yml`). It checks isolation, JSPI, a worker with
  files, ranges, a part of 16 MiB and the relay, in Chrome and in Edge on
  Windows.
* Not measured: the page of the product on GitHub Pages.

## Approach

Publish the site of the tested build with a workflow. Then open it in Chrome
and in Edge on Windows with an empty profile: start, a file, a reload, a
second visit, and the count of bytes. `docs/hosting.md` gets the numbers.

## Prove

```sh
curl -fsSI https://podutils.github.io/bunix/
```

## Start condition

`T-003` and `T-004` are done.

# T-007: A host with real headers and a domain of its own

**Source:** Skeleton (2026-12-23)
**Category:** feature
**Milestone:** M2
**Priority:** P2
**Effort:** S
**Status:** blocked

## Problem

GitHub Pages cannot send the headers, has a soft limit of 100 GB a month, and
shares its host name with other pages of `PodUtils`. The storage of a user
belongs to the host name: a later change of the domain leaves the machines of
the users behind.

## Premise

* Read: Cloudflare Pages takes files of 25 MiB at most, reads `_headers`, and
  has no limit of transfer in its documents. It does not answer ranges.
* The site already cuts large files in parts of 16 MiB.

## Approach

Choose the domain before many users come. Publish the same build there, and
let the page on GitHub Pages say how to move a machine (save to a file, open
the file).

## Prove

```sh
curl -fsSI https://DOMAIN/ | grep -i cross-origin
```

## Blocker

The owner answers Q1 of `TODO/PROGRESS.md`: the domain and the account.
