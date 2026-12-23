<!-- SPDX-License-Identifier: 0BSD -->
# Copy files and reach a server in bunix

## Copy a file you want to keep

Run `bunix-share ssh` in the Linux terminal. Keep the tab open. The command prints a share code. Anyone with the code can log in as you until the share ends. Run `bunix-share off` to close it.

If your guest image lacks `bunix-share`, download it from the bunix site you use. For the standard site, run these commands in the guest. Keep this terminal so you can end the share with `"$share_dir/bunix-share" off`.

```sh
share_dir=$(mktemp -d)
curl -fsSL https://bunix.ajam.dev/bunix-share -o "$share_dir/bunix-share" &&
	chmod 700 "$share_dir/bunix-share" &&
	"$share_dir/bunix-share" ssh
```

On the other PC, save `copy.py` and the host script from the same bunix release in one folder. Windows uses `ssh.ps1` with the Windows OpenSSH Client. Linux and macOS use `ssh.sh`, OpenSSH, Perl and OpenSSL. The checked copy command uses Python 3.8 or later with its standard library. [Get the host scripts](../net/share/)

Run the command on the PC. It prompts for the share code with input hidden. Guest paths are relative to the Linux user's home unless they start with `/`. PC paths are relative to the current directory.

```powershell
py -3 .\copy.py get 'project/results.zip' '.\results.zip'
py -3 .\copy.py put '.\input.csv' 'project/input.csv'
```

On Linux or macOS, use `python3 ./copy.py` in place of `py -3 .\copy.py`. Choose a new destination name in an existing directory. The copy creates the final file only after the receiver's SHA-256 matches the source. Publication uses a hard link and preserves any file that already occupies the name. Use a destination filesystem that supports hard links, such as NTFS or ext4.

**If the connection breaks, keep the directory printed by the command.** Reopen the tab or make a fresh share of the same guest if needed. Pass the printed directory to `resume`. For example, if it printed `C:\Work\.bunix-copy-abcd`, run the following command.

```powershell
py -3 .\copy.py resume 'C:\Work\.bunix-copy-abcd'
```

The helper checks the saved bytes against the source before continuing. A damaged prefix starts again from byte zero. A changed source requires a new copy unless the receiver already has the complete file with the original digest. If the connection broke after the last write, the helper can verify and publish the staged file without another data transfer.

For an upload, the helper flushes the file in Linux, publishes its name and flushes the containing directory before reporting success. If a flush fails, keep the transfer directory and use `resume`. For a download interrupted during cleanup, `resume` checks the published file's identity and digest. It leaves a replacement file alone. Success prints `Verified SHA-256` and the digest.

Allow space for one copy on the destination filesystem. A download keeps its partial file beside the requested destination, in the private `.bunix-copy-…` directory. An upload keeps its partial file in the guest beside the requested destination and its transfer record in the PC's working directory. Keep both until `resume` succeeds. The record contains file names and the expected digest. The code is requested again for each invocation.

## Use SFTP directly

With the matching host script, start an interactive file session on the PC. On Windows use PowerShell.

```powershell
$env:BUNIX_SFTP = '1'
try { & .\ssh.ps1 } finally { Remove-Item Env:BUNIX_SFTP }
```

On Linux or macOS run `sh ./ssh.sh --sftp`. At the `sftp>` prompt, `get` downloads and `put` uploads. `reget` and `reput` resume by offset. For manual resume, use a separate partial file, check the source and destination digests yourself, and give the result its final name after they match. A raw SFTP resume trusts the existing prefix.

Both host scripts request four 32 KiB blocks at a time. A slow receiver therefore has at most 128 KiB of **SFTP file requests** outstanding. SSH records, WebSocket framing and operating-system buffers add bytes. An ordinary SSH command producing a large stream still has OpenSSH's larger channel window. Use the checked file command for a large copy.

## Open a development server

Start a private HTTP server in a directory you intend to serve.

```sh
python3 -m http.server 8000 --bind 127.0.0.1
```

The guest's `127.0.0.1` belongs to Linux in the tab. Typing `localhost:8000` into a Windows browser contacts Windows. Today `bunix-share web 8000` offers a public tunnel URL. Anyone who receives that URL can reach the service. Close it with `bunix-share off`.

**Browser-only trial.** The SDK's `KernelHandle.fetch()` reaches guest loopback through the guest agent. Chromium on Linux rendered a guest Python HTTP response in a second window. On Windows, one click in Edge rendered the guest heading in a sandboxed frame on the trial page. Both trials used a Debian guest without an Ethernet device. Each preview displayed one static response. Relative asset requests, scripts, forms, WebSockets, streaming applications and the product button still need integration tests. [Browser trial](../net/bench/localhost.ts)

For the product button, the machine worker must accept a request for a user-selected port and call `KernelHandle.fetch()` on its running instance. Bind the preview to that machine and revoke it on replacement or close. Guest HTML must run outside the trusted application's origin so it cannot access saved machines. A separate preview origin and a service worker can route navigation and HTTP subresources through a limited message port. A service worker cannot bind a Windows TCP port or proxy a WebSocket upgrade through its fetch handler.

**Native programs.** An SSH local forward gives other programs a real PC loopback port. With the Unix host script, leave the first command running and use the second in another terminal.

```sh
sh ./ssh.sh -L127.0.0.1:18080:127.0.0.1:8000 -N
curl http://127.0.0.1:18080/
```

The test ran native `curl` through this kind of OpenSSH forward, the reverse relay double and the guest's share sshd to Python HTTP. This path uses the relay, works below HTTP and binds only loopback. Stop the SSH command to release the PC port.

For Windows acceptance, use the checkout's PowerShell script in one terminal and `curl.exe` in another. The Windows command below requests the same loopback forward and opens the guest login. Keep the login open during the test. This sequence still needs an end-to-end Windows run.

```powershell
$env:BUNIX_RUN = '-L127.0.0.1:18080:127.0.0.1:8000'
try { & .\ssh.ps1 } finally { Remove-Item Env:BUNIX_RUN }
```

```powershell
curl.exe --fail --max-time 15 http://127.0.0.1:18080/
```

**VS Code.** A guest installation with `code serve-web` can serve the browser editor on guest loopback. Use a TCP forward for its HTTP and WebSocket traffic. `code tunnel` is a separate option that needs outbound connectivity and interactive sign-in to the tunnel provider. The supplied Debian image had Python and OpenSSH but neither `code` nor `code-server`. The editor, its terminal, file saving and reconnection are pending acceptance checks on an image with the editor installed.
