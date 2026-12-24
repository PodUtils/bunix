// SPDX-License-Identifier: 0BSD
// A script for the guest: the console gets a new login.

/**
 * Only the shell gets the signal. The login above it runs as root, and closes
 * the session as after an "exit". The screen is cleared when the old shell is
 * gone: it can still be at its greeting. The next one needs some time until it
 * writes. With no shell yet, the first login is on its way, and has the settings.
 */
export const NEW_LOGIN = `t=/dev/$(cat /sys/class/tty/console/active) old=
for p in /proc/[0-9]*; do
	[ "$(readlink "$p/fd/0")" != "$t" ] || [ "$(stat -c %u "$p")" = 0 ] || old="$old \${p#/proc/}"
done
[ -n "$old" ] || exit 0
kill -HUP $old
for i in $(seq 250); do kill -0 $old 2>/dev/null || break; sleep 0.02; done
printf '\\033c' >"$t"`;
