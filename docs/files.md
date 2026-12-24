# Keep a Linux machine

## Start without internet

Open **More** and look for “Your Linux also starts without internet.” You can use Linux while the rest of the system downloads. The prompt can appear before the offline copy is ready.

The browser keeps the read-only system image in pieces. If one piece fails, other pieces can still arrive. A program that needs the missing bytes waits. Leave the tab open to retry. You can also reopen the machine later. Verified pieces already on the drive can serve the next visit.

Two machines in the same browser profile can use the same system image. If the tab downloading it closes, the other machine can finish the download. It checks the pieces already on the drive and requests the missing ones. Each machine keeps its own files.

The offline message appears after the browser has saved the image data, its index, and their file names. The page also checks that its startup files are available. If the drive fills, you can free space and leave the tab open for another attempt.

## Keep a copy outside the browser

Choose **Save to a file**. Enter a name or keep the suggested one. Include the whole system if you want the file to carry its own image. This option becomes available when the image is complete. A smaller save needs the same image from the browser or the site when you open it.

Choose a folder when the browser asks. Bunix writes one new `.bunix` file there. If the name is taken, it tries `-2`, `-3`, and so on. The success message gives the name it used. Earlier backups stay in place, including when a new save fails its readback check.

The file contains the machine’s disk, including installed programs, passwords, and keys. Store it in a private place. Opening it creates another machine and starts Linux from that disk. Save open documents in their programs before you make the file.

For a whole-system save, the page checks the image against the machine’s image digest before it closes the file. If the image fails this check, the page aborts the write.

When the page writes directly to the chosen folder, it closes the new file and reads it back from start to end. It checks that every byte matches the save. It also checks the disk records before reporting success. Browsers without a folder picker use a download. If the browser asks for a download destination, choose a new file. Check that the download finished before you erase the machine or clear the browser’s storage.
