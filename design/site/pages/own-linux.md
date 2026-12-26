# Bring your own Linux

If the welcome page offers “Use my own Linux”, you can make a computer from a Linux system you already have. For a saved `.bunix` file, follow [Open the copy on the other PC](/help/saving/#s2). For a `.bunix.json` file, follow [Use a setup file](/help/setup-file/).

## Choose the source

Choose “Use my own Linux”. The system you bring must be for 64-bit ARM. Its processor type may be called `arm64` or `aarch64`.

- For a file, choose “Choose a file”. Select a tar archive of the whole Linux system or a file made with `docker save`. Setup reads your file and leaves it on this PC.
- For a public container image, enter its name under “From a container image”. Choose “Get this image”.

## While setup makes the computer

Keep this tab open while it says “Making a computer from your Linux”. You can use other tabs. If you close this one during that step, open bunix again and choose the file or image again.

If setup cannot find the image, check its name and whether it is public. If setup runs out of room while reading the file, keep the file and this site's data. Make room on the PC before trying again.
