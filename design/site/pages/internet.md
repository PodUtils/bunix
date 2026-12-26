# Internet and relays

There are two connections to check. Your Windows browser needs a connection to get Linux from the bunix site. Programs inside Linux may also need a relay to reach other sites.

## Read the bar under Linux

“Internet: off” means the browser is offline. Reconnect the PC if more system files are needed. Once the whole system is here, bunix can start that Linux offline.

“Internet: limited” means a few sites may work directly. Linux can look up addresses. Git and SSH need a relay. A site with a suitable package mirror can also let apt install programs.

If the relay is not responding, new connections through it cannot start. Linux tries again on its own. You can keep using local files.

## Use a relay you trust

1. Choose the internet status in the bar, or “More” and “Change internet settings”.
1. Check the status of the site’s relays and any relay you chose. If Linux tried to connect without a relay, the settings show how many attempts it made and the last destination. A background program can also make a connection attempt.
1. If you have a Wisp relay, enter its address starting with `wss://`. A local relay on this PC can use `ws://localhost`. Leave the field blank to leave out your own relay.
1. Choose “Apply settings”. Try the website again inside Linux.

The operator of a relay can see which servers you connect to and traffic sent without encryption. Read [Safety and privacy](/help/privacy/).
