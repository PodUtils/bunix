systemctl --failed --no-legend | grep . && exit 1
[ "$(ls /var/log/journal)" = "$(cat /etc/machine-id)" ] || { echo "journals: $(ls /var/log/journal | tr '\n' ' ')"; exit 1; }
[ "$(systemctl is-active systemd-networkd.service systemd-networkd.socket | sort -u)" = active ] || { echo "the network is not active"; exit 1; }
