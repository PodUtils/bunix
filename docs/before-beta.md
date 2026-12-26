# Before the first beta

The owner had the first beta published on 2026-12-26 with some of these entries
open. From now on a user can have data in a machine, so a path, name or format
changes only with a way for such a machine, or with a clear refusal that changes
nothing. Reviews of the
design and of the code from outside found these points on 2026-12-23. Each one
is an entry of the record. Defects are in it too.

| Entry | Part | Rule |
| --- | --- | --- |
| `T-015` | disk | Disk: versions and feature flags that an old program cannot misread. |
| `T-016` | app, disk | Machines have an id, and one origin can hold several. |
| `T-017` | app, scripts | One release manifest that the build writes and the page reads. |
| `T-018` | mem | The hash is the name of an image and of a pack. |
| `T-019` | mem | One id for all that a snapshot depends on. |
| `T-020` | aot, app | One id for all that a pack depends on. |
| `T-021` | app | Updates keep the machine of a user as it is. |
| `T-022` | net | A relay never sends the data of the guest two times. |
| `T-023` | all parts | The parts give codes, and only the page has sentences. |
| `T-024` | app | Named boot profiles. |
| `T-025` | app | Four operations on the guest, with a result. |
| `T-026` | app, disk | An export that can start later and elsewhere. |
| `T-027` | disk, app | Copies of a machine are different machines. |
| `T-028` | net | Uplinks have names. |
| `T-029` | desktop | Desktop protocol: version, abilities, display id. |
| `T-030` | app | The controller of a machine does not know the page. |
| `T-031` | app, systems | A system is a package, not a set of names in the page. |
| `T-032` | app, systems | The page talks to the guest through one small contract. |
| `T-033` | app | The page asks for abilities, not for Linux. |
| `T-034` | app, disk | Devices have roles. |
| `T-035` | disk, app | The host does not know the file system. |
| `T-036` | systems | Checks that each system must pass. |
| `T-037` | disk, app | An import destroys the machine before the file is read to its end. |
| `T-038` | disk | Two small writes at the same time in one block: one is lost. |
| `T-039` | disk | Faults of the log and of the match with a snapshot. |
| `T-040` | app | Faults of the page: parts, erase, copies of packs. |
| `T-041` | aot, desktop | Faults of the pack builder and of the clipboard of the desktop. |

## What stays fixed

* One writer for each disk.
* The exact match of the disk generation and the snapshot.
* Blocks of 4 KiB, and two check points inside version 1 of the disk.
* systemd, the account `user` and the console inside the Debian image. The page
  does not name them (`T-032`).
* Checks of memory addresses in translated code.
* One connection stays on one uplink.

## The address

The site is at <https://bunix.ajam.dev> (the owner, 2026-12-23). The data of a
user belongs to the address of a site, so this address stays. The beta is still
marked as a test version, and the page says that a later version might not open
a machine of this one.
