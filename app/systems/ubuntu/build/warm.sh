# The shell of the base initramfs is in RAM, so it adds nothing to the page cache.
set -e
ra=/sys/block/$(basename "$(findmnt -nro SOURCE -t erofs | head -n 1)")/queue/read_ahead_kb
old=$(cat "$ra")
cat >/run/warm.list
echo 0 >"$ra"
sync
echo 3 >/proc/sys/vm/drop_caches
/run/kw-lower/bin/busybox sh -c 'while read -r f s n; do dd if="$f" of=/dev/null bs=4096 skip="$s" count="$n" 2>/dev/null || :; done </run/warm.list'
echo "$old" >"$ra"
rm /run/warm.list
