# Security

## Report a vulnerability

Do not open a public issue for a vulnerability. Use the private report of
GitHub: open <https://github.com/PodUtils/bunix/security/advisories/new>
and write these items:

* the component and its version (or the commit);
* the steps that show the fault;
* what an attacker can do, and what the attacker must have first.

If GitHub does not offer you the private report, open a public issue with
the title "Security: please contact me" and no detail. The maintainer then
opens a private way to you.

The maintainer replies in the report. A fix comes in a new release, and
the report becomes a public advisory after the release.

## Supported versions

Only the latest release and `main` get fixes.

## What protects what

* The guest runs in the sandbox of the browser tab. A program in the guest
  has the rights of the web page, and no more: it cannot read files of the
  PC or open a raw connection.
* The page keeps the disk and the memory of the guest in the storage of the
  browser for its own origin. Each script of that origin can read them. So
  a host must not put other pages on the origin of the site.
* The network of the guest leaves the PC through a relay when a site names
  one. The operator of a relay sees the addresses and the plain text of the
  traffic, but not the content of TLS.
* The guest kernel has no random placement of user memory by default
  (`kw.aslr=0`), because it makes a boot 28 to 59 percent slower. A guest
  program that reads hostile input is easier to attack. The sandbox of the
  browser does not change.
* A mirror (`config.json`) can only send content that has the hash that the
  site names. The page does not use other bytes.

## Files with a saved Linux

A file (`.bunix`, `app/src/envelope.ts`) can come from anybody.

* It has data only: the disk, and perhaps the base image. The page takes the
  scripts, the kernel, the command line and the hashes of an image from the
  releases that the site publishes (`releases.json`), and never from a file.
  So a file cannot run a script with the rights of the page.
* It becomes another machine. It cannot change or remove a machine that is
  in the browser. The page reads the disk and the image to their end, with
  their hashes, before it shows the machine.
* An image that the site does not know is used only when its bytes have the
  hash that the disk names. It is data for that one machine.
* **What it can do:** its programs run in that Linux, as `root` too. They can
  use its network: the relays of the site, and also a relay that the user
  set, with all that this relay can reach. They can show any text, also a
  false question for a password. The page says this before it opens a file.
* **What it cannot do:** read files of the PC, read or change other machines,
  or run when its machine does not run. A fault in the browser, or in the
  part of the page that serves the guest (disk, network, screen), can break
  this rule: report it.
* The file has all files of the machine, also its passwords and keys, and it
  is not encrypted. Handle it as a secret. Two copies of one file are one
  machine for a server: they have the same SSH keys.

## Dependencies

* Each input of a build is pinned (`docs/maintenance.md`, "Pins").
* The pinned kernel and the pinned Debian snapshot get old. A machine of a
  user gets security updates of Debian with `apt`, as on a PC. The kernel
  comes with the site.
