<!-- SPDX-License-Identifier: 0BSD -->

# Folders and copies

A shared folder, a folder copy and a saved Linux file have different uses.

| Choice | What it contains | Where Linux writes |
| --- | --- | --- |
| Add a folder of the PC | Ordinary files that Windows and Linux can both open | The selected folder |
| Keep a copy in a folder | A checkpoint of the Linux disk and the system image | Linux keeps running in the browser. The page updates the copy separately. |
| Run from a saved file | The original Linux disk, and possibly its system image | Changes stay in this browser. Linux still needs the original file. |

## Share a folder

Open **More**, then **Folders and copies**. Pick the folder and grant access. For a folder that Linux only needs to read, select the read-only option. In Debian, open `~/PC` and choose the folder by name.

The browser can ask for permission again on another visit. Use **Connect** in the folder dialog. Removing a shared folder disconnects it from Linux. Its files stay on the PC.

The folder option requires a kernel that can report a failed file close to Linux. Some browsers also lack a folder picker. The page explains when the option is unavailable.

Close a document in one program before editing it in the other. If Linux detects a PC edit during a complete rewrite, it first saves and checks a sibling such as `report (from this PC).txt`. An existing sibling keeps its contents. A partial Linux write that depends on the old bytes fails when it detects a change. Native filesystems and browsers do not offer the page an atomic check-and-replace operation. A change during the final close can still escape detection.

Windows filename rules apply. The browser keeps some editor backup files, such as `report.txt~`, in its own storage. A copy of the Linux disk does not include the contents of shared PC folders. Back up those folders separately.

## Keep a folder copy

Choose a folder on the other drive. The page creates a `bunix-…` subfolder for the machine. Keep that subfolder together. Manual updates and automatic updates write a checkpoint. Programs that were open are saved separately in browser memory snapshots.

The first copy can be large because it includes the system image. Later copies can reuse verified image and disk files. An interrupted first copy has no restore point until its index is complete. Keep the source machine while the first copy is in progress. When an update finishes, use the operating system’s eject command before removing the drive. Reading the files back confirms their contents as seen by the browser. A drive can still have pending writes.

**Keep another verified backup.** The current restore path can still ask the site for the system image even when the folder contains it. After replacing a different machine’s copy, a damaged recent checkpoint can also select a checkpoint of that other machine. Before erasing the source browser, restore on a separate profile and open the files you need. A cloud-synced folder can deliver related files in a different order.

## Run from a file

This option is currently withheld from the normal open dialog. A file-backed machine keeps its changes in the browser and reads unchanged blocks from its `.bunix` file. Clearing browser storage can lose those changes. Keep the original file and its browser profile together.

If the drive is disconnected, reads that need the file wait. Reconnect the drive or use **Pick the file** if you moved it. If a part is damaged, choose a good copy or use **Go on without it**. In that mode programs get a read error for damaged parts. Save the files you can read to a separate destination.

To export, choose a **new filename**. Keep the attached file as it is. An exclusive browser writer can still overwrite a change made by a Windows program. The layer writer refuses to save over a native base. Verify a new export in a separate profile before relying on it.

## Drive limits

The drive limit includes Linux disk changes, the system image and saved memory. The storage dialog reserves space for the complete image and memory snapshot. Use that dialog for the total. The status line can show a smaller number.

When Linux reaches the limit, programs can report “No space left on device”. Remove files or raise the limit in **Memory and storage**. A higher drive limit applies while Linux runs. Changing guest memory or increasing the size Linux sees requires a restart.
