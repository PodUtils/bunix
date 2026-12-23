uname -r
nproc
awk '/^MemTotal/ { print int($2 / 1024) }' /proc/meminfo
