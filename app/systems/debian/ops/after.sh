# Only the programs of system-sleep: a unit that starts writes to the journal, and the save would be old at once.
for h in /usr/lib/systemd/system-sleep/* /etc/systemd/system-sleep/*; do [ ! -x "$h" ] || "$h" post hibernate; done
true
