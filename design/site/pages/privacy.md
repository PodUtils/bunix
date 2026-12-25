# Safety, privacy and where things stay

Linux runs inside the browser tab’s sandbox. Its disk and saved memory are stored by this browser for this site. You do not need an account.

## On this PC

Linux programs cannot read arbitrary PC files. The scripts served by the bunix site can read the site’s Linux storage. Use a site you trust. Clearing the site’s data removes its Linux computers.

A browser can clear site storage when space is short. Installing bunix as an app does not guarantee that the browser will keep the data. Save a copy of important work.

## Across the network

Linux can connect to other servers through a relay. The relay operator sees the destinations and unencrypted traffic. TLS protects the content of encrypted connections from the relay operator.

## A computer someone sends you

A .bunix file is data. The site supplies the page scripts and kernel. Opening the file makes another Linux computer. Its programs can run as root inside it and use its network, including anything reachable through your own relay.

A program inside that computer can show a false password question. Keep your passwords out of a copy from someone else. Treat your own saved files as secrets too. They contain the Linux disk without encryption.

Report a security fault through the [private reporting channel](https://github.com/PodUtils/bunix/security/advisories/new).
