# Set up Linux from a file

A setup file saves the choices for creating another Linux computer. To back up your work, save your open documents in their programs, then choose **Save to a file** in the bar below Linux. That file contains the Linux disk. When you open the copy, Linux starts from that disk.

Save a UTF-8 JSON file named `NAME.bunix.json`. Only `"bunix": 1` is required. Choices you leave out use the defaults for the selected system and the PC opening the file. An empty `features` array selects the basic system.

```json
{
  "bunix": 1,
  "system": "debian",
  "features": [],
  "settings": { "title": "Work" },
  "packages": ["git"],
  "commands": ["mkdir -p projects"]
}
```

Choose **Use a setup file** on the welcome page or drop the file there. Read the full commands, settings, features and additional packages before choosing **Install from this file**. Only use commands you understand and trust. The file limit is 1 MiB. Unknown fields and invalid entries are reported with their location.

`features` contains program IDs offered for the selected system. `settings` accepts `name`, `title`, `language`, `keyboard`, `zone`, `memoryMiB` and `diskGiB`. `packages` contains package-manager names. Setup installs these after the selected features. After checking Linux, setup runs each entry in `commands` as a separate shell invocation under the Linux user, starting in that user’s home directory. **A command can run twice** if it changes files and setup stops before recording completion. Write commands that are safe to repeat.

To export, open the running machine and choose **More → Save the setup file**. The download includes its recorded recipe and current feature selection. When the system advertises manual package inventory, the download also includes those package names. The menu tells you when that inventory is unavailable.
