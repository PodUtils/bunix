# How bunix works

The Linux kernel is compiled to WebAssembly with a real memory management unit. The guest runs normal distribution programs. kwemu emulates their arm64 instructions. Debian runs systemd and its package manager inside the guest.

## From a new identity to a saved session

A new computer can start from a prepared machine. It gets its own name, machine ID and keys before the user sees it. If the prepared state is unavailable or does not match, Linux boots from disk.

The disk uses a compressed log with two checkpoints in a fixed pool of files. A memory snapshot is valid for its matching disk generation. When that condition fails, the guest boots from disk. A quiet guest can release memory by saving a snapshot and ending the kernel worker.

## Ownership and network

One tab owns a machine. Separate locks protect the machine, its files and short record updates. A tab rechecks ownership before changing or deleting data. A transfer that loses unsaved program state needs the user’s decision.

The guest has a network card. The browser has no raw TCP socket for guest programs. Traffic can go through a Wisp relay, with direct web requests for hosts that allow them.

Read the [design document](https://github.com/PodUtils/bunix/blob/main/docs/design.md).
