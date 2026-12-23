# Test on a real laptop: 10 steps, about 15 minutes

The numbers in this repository come from a server. This test shows what a person
with a real, weak Windows laptop (4 GB of memory) sees. It uses the installed
Edge or Chrome and an empty profile. It installs nothing, and it sends no result.

1. Connect the laptop to its normal network and to the power cable. Leave the lid
   open.
2. Restart the laptop, log in, and wait 3 minutes.
3. Open the programs that you use each day, for example a mail page and two other
   tabs. Do not start a video or a download.
4. Download `laptop.ps1` into a directory, and open this directory in the
   Explorer.
5. Click the address bar of the Explorer, type `powershell`, and press Enter. A
   blue window opens.
6. Type this line and press Enter:
   `powershell -NoProfile -ExecutionPolicy Bypass -File .\laptop.ps1`
7. A browser window opens and works alone. Leave it in front, and do not use the
   PC. A slow PC can need more than 15 minutes.
8. Wait until the blue window shows "The test is complete". If it shows FAULT or
   WARNING, the test still helps: go on.
9. Open the new file `bunix-laptop.json` with the Notepad. It has the type of the
   PC, the versions and the times. It has no names, paths or addresses.
10. Send the file, and say in one sentence what felt slow. If you have 15 more
    minutes, pull out the power cable, give the file another name, and do step 6
    again.

One laptop shows what is possible there. It does not give a number for all
laptops.
