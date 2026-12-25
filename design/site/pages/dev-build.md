# Build and test bunix

Use x86-64 Linux with git, Node 24 and patch. Start in a checkout of the [bunix repository](https://github.com/PodUtils/bunix). The setup script retrieves pinned inputs, including the compiler.

## Build the static site

```
sh scripts/setup.sh npm unkernel zig site chromium
. ./scripts/cloud-env.sh
sh app/build.sh all
node app/serve.ts
```

Open `http://localhost:8080/`. The build writes to `app/dist`. Build in a working directory. The `all` target starts the content directory again, so directing it at a public deployment would remove content older machines need.

## Run the checks

```
sh scripts/test.sh all
node scripts/live-test.mjs http://localhost:8080/ "$CHROME"
```

The first command runs tests that need no kernel. Run the second against the local server with the Chromium selected by the setup environment. The app also has tests for files, interrupted sessions, updates, memory and network limits.

External inputs are listed in [inputs.lock.json](https://github.com/PodUtils/bunix/blob/main/inputs.lock.json).
