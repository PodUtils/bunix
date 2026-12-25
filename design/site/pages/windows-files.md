# Files between Windows and Linux

To move one document, use the Linux desktop. To move a computer with its programs and files, [save a .bunix copy](/help/saving/).

## Open a Windows folder in Linux

1. Choose “More” in the bar below Linux, then “Folders and copies”.
1. If you only want Linux to read the files, tick “Let your Linux read the next folder you add without changing its files”.
1. Choose “Add a folder”. Pick the Windows folder and allow access when the browser asks.
1. In Debian, open the PC folder in your Linux home folder (`~/PC`). Inside it, open the folder you chose.

With write access, saving a document here changes the file on Windows. Close the document in one program before editing it in the other. Back up the Windows folder separately. “Save to a file” keeps the Linux disk and leaves shared folders out.

If a folder stops opening, check that its drive is connected. Open “Folders and copies” and choose “Connect” if the browser asks for permission again. If a save fails, keep the document open and save a copy in your Linux home folder.

## Copy a Windows file into Linux

1. Open the Linux desktop in bunix. Open File Explorer on Windows.
1. Drag the file from File Explorer onto the Linux desktop. Wait for the message that it is in Downloads.
1. Inside Linux, open your home folder and then Downloads. If a file there already has that name, look for a numbered copy.

The original stays on Windows. If bunix says the file did not arrive, check the space on the Linux disk before trying again.

## Copy a Linux document onto the PC

1. Save the document inside its Linux program.
1. Open a terminal inside the running Linux desktop. For a file named `letter.txt` in Documents, type the command below. Replace the path with the location of your own file.
1. When the page offers the file, check its name and choose “Save it on this PC”. Check that the browser finished the download.

```
/usr/lib/podos/web-desktop-agent send "$HOME/Documents/letter.txt"
```

To decline a file offered by Linux, choose “No”. To take all your files to another PC, use “Save to a file” in the bunix bar.
