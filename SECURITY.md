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
* A saved machine has the passwords and keys that were in its memory. Handle
  a file from "Save this Linux to a file" as a secret.

## Dependencies

* Each input of a build is pinned (`docs/maintenance.md`, "Pins").
* The pinned kernel and the pinned Debian snapshot get old. A machine of a
  user gets security updates of Debian with `apt`, as on a PC. The kernel
  comes with the site.
