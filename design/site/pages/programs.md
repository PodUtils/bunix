# Add or remove programs

[Check whether this setup offers Firefox](/help/first-steps/). If it does, choose the desktop and web browser when you set up Linux. Choose any office, picture, music or video programs you want from the same list. On a computer you already use, check “Add or remove programs” to see which choices you can change there.

## Change programs in this computer

If you changed a file that belongs to a program you plan to remove, copy that file to your home folder first. Linux can delete the program’s files during removal. It can also remove other packages that need the program.

1. In the bar below a running Linux, choose “More”. Choose “Add or remove programs” if it appears.
1. Tick the programs to add. Clear the tick beside a program to remove it. Read the list of changes and the download size before choosing “Apply”.
1. To work while the programs change, choose “Back to Linux, keep going”. Open “Add or remove programs” again to check progress.
1. When you see “Program changes finished”, check whether any program failed its test. Choose “Back to Linux”.

If a program you want is unavailable here, you can keep this computer and [set up another one](/help/computers/).

## If the tab closed while removing a program

Keep the bunix tab open until the removal finishes. You can use another tab while you wait.

If the tab closed or the browser stopped during removal, return to the same computer and choose “Continue” when offered. Your documents stay on the Linux disk. Even if the page says “Program changes finished”, parts of the program may still be installed.

On Debian, if removal stopped halfway, open the Linux terminal. These commands finish pending package changes, including removals. Type the first command and press Enter. When it finishes without an error, run the second command.

```
sudo dpkg --configure -a
sudo dpkg --purge --pending
```

## Install a package by name

A package manager installs programs from a collection for your system. If you know a package name, type the command for your system, a space and that name in a terminal. Press Enter.

- Debian and Ubuntu use `sudo apt install`.
- Arch uses `sudo pacman -S`.
- Alpine uses `sudo apk add`.

A name that works on one system may differ on another. If the download stops, check [Internet and relays](/help/internet/).
