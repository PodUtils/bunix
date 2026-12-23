# app/systems: what the page starts

Each directory is one system. The build puts them in the release, and the
page shows a list when there is more than one. The page itself knows no path,
no unit, no user and no device of a guest.

| File | What it is |
| --- | --- |
| `system.json` | Title, family, processor, sizes, disks, abilities. `image` and `kernel` are paths (or the variables `IMAGE_ID`, `IMAGE`, `KERNEL_ID`, `UNKERNEL_WASM`) |
| `ops/about.sh` | Prints three lines: the kernel, the count of processors, the memory in MiB |
| `ops/before.sh` | Runs before each save. If it fails, the machine is not saved |
| `ops/after.sh` | Runs after a save that the machine goes on from. It must not write to the disk, or the save is old at once |
| `ops/restored.sh` | Runs after a start from a saved machine in another page: the network is new |
| `ops/identity.sh` | Runs once in a copy of the golden machine: a new name and new keys. `MAC` has the new network address. The user sees the machine after exit 0 |
| `ops/off.sh`, `ops/restart.sh` | End as a real PC does. They return at once |
| `ops/agent.sh` | Not needed on Linux: a script that stays and answers the lines `m`, `d` and `s` (`mem/src/agent.ts`) |
| `build/settled.sh` | For the golden machine: waits for the end of the boot, and prints `ready` |
| `build/strip.sh` | For the golden machine: removes the identity, and leaves nothing that knows it |
| `build/cached.sh`, `build/warm.sh` | For the golden machine: print the pages of files that a start read (`FILE FIRST COUNT`), and load such a list from the input into the page cache |

Only `about`, `off` and `restart` must be there. A system without
`identity.sh` or without `build/strip.sh` gets no golden machine and boots
cold. A system without the ability `save` always boots from its disk.

The base image needs its kernel command line next to it (`NAME.cmdline`) and
its name (`NAME.id`). The guest finds its disks by their labels, because the
host promises only the order in `disks`.
