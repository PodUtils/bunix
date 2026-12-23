# Keep a Linux machine

## Start without internet

Open **More** and look for “It also starts without internet.” You can use Linux while the rest of the system downloads. The prompt can appear before the offline copy is ready.

The browser keeps the read-only system image in pieces. If one piece fails, other pieces can still arrive. A program that needs the missing bytes waits. Leave the tab open to retry. You can also reopen the machine later. Verified pieces already on the drive can serve the next visit.

Machines in the same browser profile can share the image. One worker writes it. A reader can use a piece as soon as it verifies the stored bytes. The offline message also requires the writer to finish saving the data, index, and file names. The page, kernel, and runtime files must be available too.

## Keep a copy outside the browser

Choose **Save to a file**. Include the whole system if you want the file to carry its own image. This option becomes available when the image is complete. A smaller save needs the same image from the browser or the site when you open it.

The file contains the machine’s disk, including installed programs, passwords, and keys. Store it in a private place. Opening it creates another machine and starts Linux from that disk. Save open documents in their programs before you make the file.

For a whole-system save, the page checks the image against the machine’s image digest before it closes the file. If the image fails this check, the page aborts the write.

When the page writes directly to a file you picked, it closes the file and reads it back from start to end. It checks that every byte matches the save. It also checks the disk records before reporting success. When the browser handles a download, check that the download finished before you erase the machine or clear the browser’s storage.
