<!-- SPDX-License-Identifier: 0BSD -->

# Folders and copies

| Choice | What you get | Where Linux writes |
| --- | --- | --- |
| Add a folder of the PC | Ordinary files that Windows and Linux can both open | The selected folder |
| Keep a copy in a folder | A checkpoint of the Linux disk and its system image | Linux keeps running in the browser. The page updates the copy separately. |
| Run from a saved file | A Linux disk that stays in its `.bunix` file | Changes stay in this browser. Linux still needs the original file. |

## Share a folder

Open **More**, then **Folders and copies**. Pick the folder and grant access. Select the read-only option if Linux only needs to read it. In Debian, open `~/PC` and choose the folder by name.

On another visit the browser may ask for permission again. Use **Connect** in the folder dialog. Removing a folder from this dialog disconnects it from Linux. Its files stay on the PC.

The folder option requires a kernel that can report a failed file close to Linux. Some browsers also lack a folder picker. The page explains when the option is unavailable.

Close a document in one program before editing it in the other. If Linux detects a PC edit during a complete rewrite, it saves and checks a sibling such as `report (from this PC).txt` before it publishes the Linux version. An existing sibling keeps its contents. A partial Linux write that depends on the old bytes fails when it detects a change. The browser checks the original and replaces it in separate operations. A PC edit during the final close can still escape detection.

Windows filename rules apply. The browser keeps some editor backup files, such as `report.txt~`, in its own storage. Shared PC folders are outside the Linux disk checkpoint. Back up those folders separately.

## Keep a folder copy

Choose a folder on the other drive. The page creates a `bunix-…` subfolder for the machine. Keep that subfolder together. Manual and automatic updates copy the disk. The browser keeps saved program memory separately.

The first copy includes the system image and can take time. Later copies can reuse verified image and disk files. A first copy that stops before its index is complete has no restore point. Keep the source machine while the first copy is in progress.

Use the operating system’s eject command before removing the drive. A successful update includes a read-back check, but the drive can still have pending writes. A cloud service can deliver related files in a different order.

**Keep another verified backup.** Until the folder reader and extra recovery index land together, restore can still ask the site for the system image, and damage after replacing a different machine’s copy can select that other machine. Before erasing the source browser, restore in a separate profile. Open your recent files and check their contents.

## Run from a file

This option is currently withheld from the normal open dialog. A file-backed machine reads unchanged blocks from its `.bunix` file and keeps its changes in this browser. Clearing browser storage can lose those changes.

The first open checks the allocated disk contents. On later visits, the browser can use its local table of checksums and verify data as Linux reads it. If that table is unavailable, the browser checks the source again.

If the drive is disconnected, reads that need it wait. Reconnect it or use **Pick the file** if you moved the original. If a part is damaged, select a good copy or choose **Go on without it**. In that mode, programs get a read error for damaged parts. Save the files you can still read to a separate destination.

When exporting, **choose a new filename**. Keep the attached file as it is. The layer writer refuses to save over a native base because even an exclusive browser writer can overwrite a simultaneous PC edit. Verify the new export by opening it in a separate profile before relying on it.

## Drive limits

The drive limit covers Linux disk changes, the system image and saved memory. The storage dialog reserves room for the complete image and memory snapshot. Use that dialog for the total. Before the matching status update lands, the status line can show a smaller number.

When Linux reaches the limit, programs can report “No space left on device”. Remove files or raise the limit in **Memory and storage**. A higher drive limit applies while Linux runs. Changing guest memory or increasing the size Linux sees requires a restart.
