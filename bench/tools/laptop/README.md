# Test on a real laptop: 10 steps, 15 minutes

The numbers in this repository come from a server. This test shows what a person
with a real, weak Windows laptop (4 GB of memory) sees. It uses the installed
Edge or Chrome, it installs nothing, and it sends nothing.

1. Connect the laptop to its normal network. Write down if the power cable is in.
2. Restart the laptop, log in, and wait 3 minutes.
3. Open the programs that you use each day (for example a mail page and two other
   tabs). Do not start a video or a download.
4. Download `laptop.ps1` to the directory Downloads.
5. Press the Windows key, type `powershell`, and press Enter.
6. Type this line and press Enter:
   `powershell -ExecutionPolicy Bypass -File $HOME\Downloads\laptop.ps1`
7. A browser window opens. Do not touch the PC until the blue window shows
   "Nothing was sent". That is 5 to 12 minutes.
8. If you have 5 more minutes: pull the power cable, copy `bunix-laptop.json` to
   another name, and do step 6 again.
9. Look at the file `bunix-laptop.json` in Downloads. It has the type of the PC
   and the times. It has no names, paths or addresses.
10. Send the file, and say in one sentence what felt slow.

The options are in the head of `laptop.ps1`. A result with a line `WARNING` counts
only for what the line does not touch. One laptop shows what is possible there. It
does not give a number for all laptops.
