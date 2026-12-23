#!/bin/bash
# SPDX-License-Identifier: 0BSD
# A slow disk and a slow swap for the profiles P1 and P2: dm-delay (8 ms for
# each request) on loop devices.
#
#   slowdisk.sh run [--disk 8G] [--swap 4G|0] [--delay 8] -- COMMAND...
#                       set up, run COMMAND, always remove
#   slowdisk.sh up [OPTIONS]    set up only
#   slowdisk.sh down            remove all that the state file names
#   slowdisk.sh status          show what exists; exit code 1 when something exists
#
# COMMAND gets BENCH_SLOW_DIR (the directory on the slow disk) and
# BENCH_SLOW_LOOP (the loop device below it, for /sys/block/NAME/stat).
#
# The script writes each name to $BENCH_WORK/slow/state before it uses the
# device. It removes a loop device only when its backing file is in
# $BENCH_WORK/slow, and a dm device only when it has the name from the state
# file and lies on such a loop device. A new "up" first removes the remains of
# an earlier run that was killed.
#
# The swap is a swap of the whole host while it exists, with the highest
# priority: Linux has no swap for one control group. On a host that is short
# of memory, other programs would use it too.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
W=${BENCH_WORK:-$(cd "$here/../.." && pwd)/.work/web-bench}
S=$W/slow
STATE=$S/state
disk=8G swap=4G delay=8
# All CPUs but 0 and 2, which lib/profiles.mjs measures.
away=1,3-$(($(nproc --all) - 1))

die() { echo "slowdisk: $*" >&2; exit 1; }
note() { echo "$*" >>"$STATE"; }
# For the self-test: fail after the step with this number.
steps=0
step() { steps=$((steps + 1)); [ "${SLOWDISK_FAIL_AT:-0}" != "$steps" ] || die "planted fault after step $steps"; }

options() {
	while [ $# -gt 0 ]; do
		case $1 in
		--disk) disk=$2; shift 2 ;;
		--swap) swap=$2; shift 2 ;;
		--delay) delay=$2; shift 2 ;;
		--) shift; command=("$@"); return ;;
		*) die "unknown option $1" ;;
		esac
	done
}

delay_threads() { ps -eo pid=,comm= | awk '$2 ~ /^dm-delay/ { print $1 }'; }

loops_of() { sudo losetup -n -O NAME -j "$1" 2>/dev/null | awk '{ print $1 }'; }

# Make a loop device and a dm-delay device on it: device KIND SIZE
device() {
	local file=$S/$1.img name=podos-bench-$1-$$ loop sectors
	note "file $file"
	fallocate -l "$2" "$file"
	step
	loop=$(sudo losetup --find --show --direct-io=on "$file")
	step
	if [ "$1" = disk ]; then
		sudo mkfs.ext4 -q -m 0 -E lazy_itable_init=0,lazy_journal_init=0 "$loop"
	else
		sudo mkswap "$loop" >/dev/null
	fi
	sectors=$(sudo blockdev --getsz "$loop")
	note "dm $name"
	local before
	before=$(delay_threads)
	sudo dmsetup create "$name" --table "0 $sectors delay $loop 0 $delay"
	# Linux 6.7 and later: for a delay below 50 ms, a kernel thread polls while
	# a request waits. Keep the thread of this device away from the measured CPUs.
	for t in $(delay_threads); do
		case " $(echo $before) " in *" $t "*) ;; *) sudo taskset -c -p "$away" "$t" >/dev/null ;; esac
	done
	step
	device=/dev/mapper/$name
	device_loop=${loop#/dev/}
}

up() {
	[ ! -s "$STATE" ] || { echo "slowdisk: remove the remains of an earlier run" >&2; down; }
	mkdir -p "$S/mnt"
	: >"$STATE"
	sudo modprobe dm-delay
	device disk "$disk"
	note "mount $S/mnt"
	sudo mount "$device" "$S/mnt"
	step
	sudo chown "$(id -u):$(id -g)" "$S/mnt"
	note "env BENCH_SLOW_LOOP=$device_loop"
	if [ "$swap" != 0 ]; then
		device swap "$swap"
		note "swap $device"
		sudo swapon -p 1000 "$device"
		step
	fi
}

# Is this dm device ours, by name and by the loop device below it?
own_dm() {
	local number loop
	number=$(sudo dmsetup table "$1" 2>/dev/null | awk '$3 == "delay" { print $4 }') || return 1
	[ -n "$number" ] || return 1
	loop=$(readlink -f "/dev/block/$number")
	case $(sudo losetup -n -O BACK-FILE "$loop" 2>/dev/null) in
	"$S"/*) return 0 ;;
	esac
	return 1
}

# Remove a dm device that is ours. The last user can need a moment to close it.
drop_dm() {
	own_dm "$1" || { echo "slowdisk: $1 is not a device of this script" >&2; return 1; }
	for _ in $(seq 50); do
		sudo dmsetup remove "$1" 2>/dev/null && return 0
		sleep 0.2
	done
	echo "slowdisk: $1 stays busy. Processes that have its mount:" >&2
	sudo grep -l "/dev/mapper/$1 " /proc/[0-9]*/mountinfo 2>/dev/null | head -n 5 >&2 || true
	return 1
}

# Only the harness has files on this disk, so each process that uses it is
# ours: a browser, a shell, or a copy that still runs. -M: do nothing when the
# directory is not a mount point, else fuser would find the users of the disk
# of the host.
drop_mount() {
	mountpoint -q "$1" || return 0
	for _ in $(seq 50); do
		sudo umount "$1" 2>/dev/null && return 0
		sudo fuser -s -k -M -m "$1" || true
		sleep 0.2
	done
	return 1
}

down() {
	[ -s "$STATE" ] || return 0
	local rc=0 kind name loop
	sudo systemctl stop 'podos-bench-slow-*.scope' 2>/dev/null || true
	while read -r kind name; do
		case $kind in
		swap) ! grep -q "^$(readlink -f "$name") " /proc/swaps || sudo swapoff "$name" || rc=1 ;;
		mount) drop_mount "$name" || rc=1 ;;
		dm) ! sudo dmsetup info "$name" >/dev/null 2>&1 || drop_dm "$name" || rc=1 ;;
		file)
			for loop in $(loops_of "$name"); do sudo losetup -d "$loop" || rc=1; done
			for _ in $(seq 20); do [ -n "$(loops_of "$name")" ] || break; sleep 0.2; done
			if [ -z "$(loops_of "$name")" ]; then rm -f "$name"; else rc=1; fi
			;;
		esac
	done < <(tac "$STATE")
	if [ $rc = 0 ]; then rm -f "$STATE"; else echo "slowdisk: something remains; see $STATE" >&2; fi
	return $rc
}

status() {
	local found=0
	[ ! -s "$STATE" ] || { found=1; echo "state:"; sed 's/^/  /' "$STATE"; }
	! sudo dmsetup ls 2>/dev/null | grep '^podos-bench-' || found=1
	! sudo losetup -n -O NAME,BACK-FILE | grep -F "$S/" || found=1
	[ $found = 1 ] || echo "slowdisk: nothing exists"
	return $found
}

action=${1:-}
[ $# = 0 ] || shift
case $action in
run)
	command=()
	options "$@"
	[ ${#command[@]} -gt 0 ] || die "run needs a command after --"
	trap 'rc=$?; trap - EXIT; down || rc=1; exit $rc' EXIT
	trap 'exit 1' INT TERM HUP
	up
	BENCH_SLOW_LOOP=$(sed -n 's/^env BENCH_SLOW_LOOP=//p' "$STATE")
	export BENCH_SLOW_DIR=$S/mnt BENCH_SLOW_LOOP BENCH_UNIT=podos-bench-slow
	"${command[@]}" &
	child=$!
	# The command gets the signal; wait for its end, then remove the devices.
	trap 'kill -TERM $child 2>/dev/null || true' INT TERM HUP
	rc=0
	while kill -0 $child 2>/dev/null; do rc=0; wait $child || rc=$?; done
	exit $rc
	;;
up)
	options "$@"
	trap 'rc=$?; trap - EXIT; [ $rc = 0 ] || down; exit $rc' EXIT
	trap 'exit 1' INT TERM HUP
	up
	;;
down) down ;;
status) status ;;
*) sed -n '3,14p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 64 ;;
esac
