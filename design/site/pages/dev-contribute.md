# Contribute to bunix

Read the [project progress list](https://github.com/PodUtils/bunix/blob/main/TODO/PROGRESS.md) to see the order of work. The site carries a test version. Names, paths and formats can change before the first beta.

## Work in the part that owns the behaviour

The app handles the browser page, sessions and user actions. Disk persistence lives in disk, memory and snapshot policy in mem, and network transport in net. Each part has its own README. The guest runtime uses interfaces for disk, network, memory and devices.

Upstream changes live as patches against pinned commits. Trace the input in the lock file before changing a build. Keep data formats and session ownership in mind when changing the page.

## Check the change

Start with [the build and test instructions](/help/developers/build/). For a page change, try a first visit and a return to an existing machine. For storage work, the project includes tests for interrupted writes and browser shutdown. Report the environment alongside timings.

The project uses 0BSD. Dependencies retain their own licences. See [third-party notices](https://github.com/PodUtils/bunix/blob/main/THIRD_PARTY.md).
