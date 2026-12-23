ip link set dev eth0 down
ip link set dev eth0 address "$MAC" && /usr/lib/podos/web-snapshot new
