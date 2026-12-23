#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Run a command in a root file system, in new namespaces. Only root can do it.
#
#   sh enter.sh ROOT QEMU TOOLS COMMAND...
#
#   QEMU   "-", or a static qemu-aarch64 for a root of arm64 programs. The
#          registration of the interpreter is in a new user namespace (Linux
#          6.7 and later), so the host does not change.
#   TOOLS  "-", or the directory that appears at /mnt/bench
#
# /tmp, /run and /dev/shm are in memory, as in the guest.
set -eu
root=$1 qemu=$2 tools=$3
shift 3

if [ "${PODOS_BENCH_INSIDE:-}" != 1 ]; then
	export PODOS_BENCH_INSIDE=1
	set -- "$0" "$root" "$qemu" "$tools" "$@"
	new="--mount --pid --ipc --uts --net --fork --kill-child"
	# shellcheck disable=SC2086
	[ "$qemu" != - ] || exec unshare $new sh "$@"
	# The new user namespace gets the users of the host, not only root: the
	# directories on the path to ROOT can belong to another user. unshare
	# cannot write such a map, so this shell writes it.
	exec 3<&0
	# shellcheck disable=SC2086
	unshare --user $new sh -c 'until [ -n "$(cat /proc/self/gid_map)" ]; do sleep 0.01; done; exec sh "$@" <&3 3<&-' sh "$@" &
	pid=$!
	while [ "$(readlink /proc/$pid/ns/user)" = "$(readlink /proc/self/ns/user)" ]; do sleep 0.01; done
	echo "0 0 65536" >/proc/$pid/uid_map
	echo "0 0 65536" >/proc/$pid/gid_map
	exec 3<&-
	wait $pid
	exit $?
fi

mount --bind "$root" "$root"
mkdir -p "$root/proc" "$root/mnt/bench"
mount -t proc proc "$root/proc"
if [ "$qemu" != - ]; then
	mount -t binfmt_misc binfmt_misc "$root/proc/sys/fs/binfmt_misc"
	# F: the kernel opens QEMU now, so the path need not exist in the root.
	# P: the program keeps its own argv[0]. The entry lives as long as the mount.
	printf '%s' ":podos-bench:M::\\x7fELF\\x02\\x01\\x01\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x02\\x00\\xb7\\x00:\\xff\\xff\\xff\\xff\\xff\\xff\\xff\\x00\\xff\\xff\\xff\\xff\\xff\\xff\\xff\\xff\\xfe\\xff\\xff\\xff:$qemu:FP" >"$root/proc/sys/fs/binfmt_misc/register"
fi
for n in null zero random urandom; do
	[ -e "$root/dev/$n" ] || : >"$root/dev/$n"
	mount --bind "/dev/$n" "$root/dev/$n"
done
for d in tmp run dev/shm; do
	mkdir -p "$root/$d"
	mount -t tmpfs -o mode=1777 tmpfs "$root/$d"
done
# Terminals of its own, for the editor of the set "work".
mkdir -p "$root/dev/pts"
mount -t devpts -o newinstance,ptmxmode=0666,mode=620 devpts "$root/dev/pts"
ln -sf pts/ptmx "$root/dev/ptmx"
[ "$tools" = - ] || mount --bind "$tools" "$root/mnt/bench"
exec chroot "$root" /usr/bin/env -i HOME=/root LC_ALL=C \
	PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin "$@"
