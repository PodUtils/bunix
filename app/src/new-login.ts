// SPDX-License-Identifier: 0BSD
// A script for the guest: the console gets a new login.

/**
 * Only the shell gets the signal. The login above it runs as root, and closes
 * the session as after an "exit". The screen is cleared when the old shell is
 * gone: it can still be at its greeting. It ends with 0 when a new shell is
 * there: what the user types from then on goes to that one. A shell can need
 * long for its end, for example when a piece of its files is still on its way.
 * After 5 s it is killed: nobody has worked in it. 1: it lives all the same.
 * 2: no new shell came.
 */
export const NEW_LOGIN = `t=/dev/$(cat /sys/class/tty/console/active)
shells() {
	for p in /proc/[0-9]*; do
		[ "$(readlink "$p/fd/0" 2>/dev/null)" != "$t" ] || [ "$(stat -c %u "$p" 2>/dev/null || echo 0)" = 0 ] || echo "\${p#/proc/}"
	done
}
gone() {
	for i in $(seq $1); do
		left=
		for p in $old; do [ ! -d /proc/$p ] || left=1; done
		[ -n "$left" ] || return 0
		sleep 0.1
	done
	return 1
}
old=$(shells)
if [ -n "$old" ]; then
	kill -HUP $old
	gone 50 || { kill -KILL $old 2>/dev/null; gone 100; } || exit 1
	printf '\\033c' >"$t"
fi
for i in $(seq 100); do
	[ -z "$(shells)" ] || exit 0
	sleep 0.2
done
exit 2`;
