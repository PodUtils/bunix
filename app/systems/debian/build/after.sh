# A message on the system bus can start networkd again after the operation
# template has stopped it. In a copy it then has the wrong identity, and the
# start of its socket fails.
systemctl stop systemd-networkd.socket systemd-networkd.service
sleep 2
fstrim /data || true
sync
for u in systemd-networkd.service systemd-networkd.socket systemd-journald.service; do
	[ "$(systemctl is-active $u)" != active ] || { echo "$u is active"; exit 1; }
done
systemctl --failed --no-legend | grep . && exit 1
exit 0
