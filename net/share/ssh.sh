#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Log in to a bunix from a Mac or a Linux PC. `bunix-share ssh` in bunix prints
# the code. This installs nothing: it needs ssh, perl and openssl, which are
# there already, and it leaves no file behind.
#
#   curl -fsSL https://bunix.ajam.dev/ssh.sh | sh
#   curl -fsSL https://bunix.ajam.dev/ssh.sh | sh -s -- COMMAND    one command in bunix
#
# BUNIX_CODE gives the code to a script. The code holds the key of the login and
# the key of the server, so ssh asks nothing, and the relay in between sees only
# the bytes of ssh.
set -eu

main() {
    client=ssh
    batch=
    if [ "${1:-}" = --sftp ]; then
        [ "$#" -le 2 ] || { echo "Use --sftp [batch-file]." >&2; exit 64; }
        client=sftp
        batch=${2:-}
        shift "$#"
    fi
    for p in "$client" perl openssl; do
        command -v "$p" > /dev/null || { echo "This needs the program $p, and it is not here." >&2; exit 69; }
    done
    # In no environment of another program.
    code=${BUNIX_CODE:-}
    unset BUNIX_CODE
    if [ -z "$code" ]; then
        (: < /dev/tty) 2> /dev/null || { echo "There is no terminal here. Give the code in BUNIX_CODE." >&2; exit 64; }
        saved=$(stty -g < /dev/tty)
        # shellcheck disable=SC2064
        trap "stty $saved < /dev/tty" EXIT
        trap 'exit 130' INT TERM HUP
        printf 'Paste the code from bunix, then Enter (it does not show): ' > /dev/tty
        stty -echo < /dev/tty
        IFS= read -r code < /dev/tty || true
        stty "$saved" < /dev/tty
        echo > /dev/tty
    fi
    umask 077
    # Not TMPDIR: the path goes to a shell in ProxyCommand.
    dir=$(mktemp -d /tmp/bunix.XXXXXX)
    trap 'rm -rf "$dir"' EXIT
    trap 'exit 130' INT TERM HUP
    road > "$dir/road"
    user=$(printf '%s' "$code" | perl "$dir/road" open "$dir")
    code=
    # The end of a link shows after 5 minutes; a silent one stays (the relay ends it after 3).
    set -- -F none -i "$dir/key" -o IdentitiesOnly=yes -o IdentityAgent=none -o UserKnownHostsFile="$dir/known" \
        -o BatchMode=yes -o PreferredAuthentications=publickey -o ConnectTimeout=30 -o GlobalKnownHostsFile=/dev/null -o HostKeyAlias=bunix -o StrictHostKeyChecking=yes -o LogLevel=ERROR \
        -o ServerAliveInterval=150 -o ServerAliveCountMax=2 -o ProxyCommand="perl '$dir/road' go '$dir'" "$user@bunix" "$@"
    if [ "$client" = sftp ]; then
        # Four reads of 32 KiB leave room in the relay for SSH records and replies.
        set -- -R 4 -B 32768 "$@"
        if [ -n "$batch" ]; then set -- -b "$batch" "$@"; fi
    fi
    status=0
    # With `curl | sh` the input is this script, so the keyboard comes from the terminal.
    if [ -n "${BUNIX_STDIN:-}" ] || [ -t 0 ] || ! (: < /dev/tty) 2> /dev/null; then
        "$client" "$@" || status=$?
    else
        "$client" "$@" < /dev/tty || status=$?
    fi
    exit "$status"
}

# The road to bunix: one WebSocket to the relay (podcrates, docs/wire.md, section 4).
road() {
    cat << 'PERL'
use strict; use warnings; use IO::Handle; use MIME::Base64; use Digest::SHA qw(sha256); use IPC::Open2; use IO::Select; use JSON::PP ();
my ($what, $dir) = @ARGV;
sub stop { print STDERR "$_[0]\n"; exit($_[1] // 69) }
sub put { open(my $f, '>', "$dir/$_[0]") or stop("cannot write to $dir"); binmode $f; print $f $_[1]; close $f or stop("cannot write to $dir") }
sub str { pack('N/a*', $_[0]) }
if ($what eq 'open') {
	(my $c = join '', <STDIN>) =~ tr{-_ \t\r\n}{+/}d;
	my $b = decode_base64($c . '=' x (-length($c) % 4));
	my $n = length $b;
	stop('This is not a complete code. Copy all of it: it is one long word.', 65) if $n < 120 || substr(sha256(substr $b, 0, $n - 4), 0, 4) ne substr($b, $n - 4);
	my ($v, $pair, $server, $secret, $public, $token, $relay, $user) = unpack('C a16 a32 a32 a32 C/a C/a C/a', substr($b, 0, $n - 4));
	stop('This code is of a newer bunix. Load the line again from the site.', 65) if $v != 1;
	# Each of them goes into a command line, or into the head of a request.
	stop('This code has wrong names.', 65) if ($relay // '') !~ /\A[a-z0-9][a-z0-9.-]*(:\d+)?\z/i || ($user // '') !~ /\A[a-z_][a-z0-9_-]*\z/i || ($token // '') !~ m{\A[A-Za-z0-9._~+/=-]{8,}\z} || $n != 120 + length($token) + length($relay) + length($user);
	my $type = 'ssh-ed25519';
	my $blob = str($type) . str($public);
	my $inner = "bunxbunx" . $blob . str($secret . $public) . str('bunix');
	$inner .= join '', map { chr } 1 .. (-length($inner) % 8);
	my $kind = 'OPENSSH PRIVATE KEY';
	put('key', "-----BEGIN $kind-----\n" . encode_base64("openssh-key-v1\0" . str('none') . str('none') . str('') . pack('N', 1) . str($blob) . str($inner), "\n") . "-----END $kind-----\n");
	put('known', "bunix $type " . encode_base64(str($type) . str($server), '') . "\n");
	put('road.txt', join("\n", $relay, 'p-' . unpack('H*', $pair), $token) . "\n");
	print $user;
	exit 0;
}
open(my $f, '<', "$dir/road.txt") or stop('no road'); chomp(my ($relay, $pair, $token) = <$f>); close $f;
my ($host, $port) = $relay =~ /^(.*?)(?::(\d+))?$/; $port ||= 443;
$SIG{PIPE} = 'IGNORE';
# A wrong certificate costs the token, but not the login: ssh knows both keys.
open(my $say, '>&', \*STDERR); $say->autoflush(1);
open(STDERR, '>', '/dev/null') if !$ENV{BUNIX_DEBUG};
my @name = `openssl s_client -help 2>&1` =~ /-verify_hostname/ ? ('-verify_hostname', $host) : ();
my $pid = open2(my $in, my $out, 'openssl', 's_client', '-quiet', '-nbio', '-verify_return_error', @name, '-connect', "$host:$port", '-servername', $host);
binmode $_ for $in, $out, *STDIN, *STDOUT;
sub all { my ($h, $d) = @_; while (length $d) { my $n = syswrite $h, $d; next if !defined($n) && $!{EINTR}; $n or end_with('The link is lost.'); substr($d, 0, $n) = '' } }
sub end_with { print $say "$_[0]\r\n"; kill 'TERM', $pid; exit 69 }
open(my $r, '<', '/dev/urandom') or stop('no random numbers'); binmode $r;
sub random { my $d; read($r, $d, $_[0]) == $_[0] or stop('no random numbers'); $d }
sub frame { my ($op, $d) = @_; my ($n, $m) = (length $d, random(4));
	pack('C', 0x80 | $op) . ($n < 126 ? pack('C', 0x80 | $n) : $n < 65536 ? pack('Cn', 0xfe, $n) : pack('CQ>', 0xff, $n)) . $m . ($d ^ substr($m x ($n / 4 + 1), 0, $n)) }
# From here to the server of bunix. A silent relay has no more time than this.
$SIG{ALRM} = sub { end_with('The relay does not answer.') };
alarm 25;
my $key = encode_base64(random(16), '');
all($out, "GET /v1/connect/$pair HTTP/1.1\r\nHost: $relay\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: $key\r\nX-Relay-Token: $token\r\n\r\n");
my $buf = '';
until ($buf =~ /\r\n\r\n/) { sysread($in, $buf, 65536, length $buf) or end_with('The relay does not answer. Is there a network?'); end_with('This is no relay.') if length $buf > 16384 && $buf !~ /\r\n\r\n/ }
my ($status) = $buf =~ m{^HTTP/1\.1 (\d+)};
end_with($status && $status == 403 ? 'This code has ended. Make a new one in bunix: bunix-share ssh' : 'The relay refused the connection (' . ($status // '?') . ').') if ($status // 0) != 101;
$buf =~ s/^.*?\r\n\r\n//s;
my ($ready, $kind, $ended, $up, $down, $text, $size) = (0, 0, 0, '', '', '', 0);
sub leave {
	$SIG{ALRM} = sub { end_with('The local SSH client stopped reading.') };
	alarm 300;
	STDOUT->blocking(1); all(\*STDOUT, $down);
	kill 'TERM', $pid; exit $_[0];
}
$_->blocking(0) for $out, \*STDOUT;
# This never waits for a write: the relay ends a session that has 1 MiB waiting for us, and does not wait itself.
sub some { my ($h, $d) = @_; my $n = syswrite $h, $$d; if (defined $n) { substr($$d, 0, $n) = '' } elsif (!$!{EAGAIN} && !$!{EINTR}) { end_with('The link is lost.') } }
while (1) {
	while (length $buf >= 2) {
		my ($a, $n) = unpack('CC', $buf); my $at = 2;
		end_with('This is no relay.') if $n > 127;
		if ($n == 126) { last if length $buf < 4; $n = unpack('x2 n', $buf); $at = 4 } elsif ($n == 127) { last if length $buf < 10; $n = unpack('x2 Q>', $buf); $at = 10 }
		end_with('This is no relay.') if $n > 65536 || ($a & 0x70);
		last if length $buf < $at + $n;
		my $d = substr($buf, $at, $n); substr($buf, 0, $at + $n) = '';
		my ($op, $fin) = ($a & 15, $a & 128);
		if ($op < 8) {
			if ($op == 0) { $kind or end_with('Unexpected continuation.'); $op = $kind }
			else {
				end_with('Unexpected message.') if $kind || ($op != 1 && $op != 2);
				$kind = $op; $size = 0; $text = '';
			}
			$size += $n;
			end_with('The relay message is too large.') if $size > ($op == 1 ? 4096 : 65536);
			$kind = 0 if $fin;
		} elsif (!$fin || $n > 125 || $op > 10) { end_with('Unexpected control frame.') }
		print $say "frame $op, $n bytes\r\n" if $ENV{BUNIX_DEBUG};
		if ($op == 8) {
			my $why = $n > 2 ? substr($d, 2) : '';
			end_with('bunix is not reachable now. Is its tab open?') if !$ready;
			my $status = $n >= 2 ? unpack('n', $d) : 1005;
			my $lost = $kind || $status != 1000 || $why =~ /cap|lost|disconnect|timeout|pressure/;
			print $say "The relay ended the link (WebSocket $status).\r\n" if $lost;
			leave($lost ? 69 : 0);
		} elsif ($op == 9) { $up .= frame(10, $d) }
		elsif ($op == 1) {
			$text .= $d;
			next unless $fin;
			my $msg = eval { JSON::PP::decode_json($text) };
			end_with('Unexpected relay message.') unless ref($msg) eq 'HASH';
			my $type = $msg->{type} // '';
			if ($type eq 'ready' && !$ready) { $ready = 1; alarm 0 }
			elsif ($type eq 'reject') { end_with('bunix does not take the connection. Is its tab open?') }
			elsif ($type eq 'close') { leave($ready ? 0 : 69) }
		}
		elsif ($op == 2) {
			end_with('The relay sent data before it was ready.') unless $ready;
			$down .= $d; alarm 60 if $ended;
		}
	}
	my $read = IO::Select->new, my $write = IO::Select->new;
	# Stop reading the TLS pipe when SSH or the relay stops taking our bytes.
	$read->add($in) if length($down) < 131072 && length($up) < 65536;
	$read->add(\*STDIN) if $ready && !$ended && length $up < 1 << 16;
	$write->add($out) if length $up;
	$write->add(\*STDOUT) if length $down;
	my ($r, $w) = IO::Select->select($read, $write, undef, 300);
	unless ($r) { next if $!{EINTR}; end_with('The connection stopped making progress.') }
	for my $h (@$w) { some($h, $h == $out ? \$up : \$down) }
	for my $h (@$r) {
		if ($h == $in) {
			my $n = sysread($in, $buf, 65536, length $buf);
			next if !defined($n) && $!{EINTR};
			unless ($n) { print $say "The relay disappeared before Close.\r\n"; leave(69) }
		} else {
			my $n = sysread(STDIN, my $d, 32768);
			next if !defined($n) && $!{EINTR};
			defined $n or end_with('Cannot read the local SSH stream.');
			if ($n) { $up .= frame(2, $d) }
			else { $up .= frame(8, pack('n', 1000)); $ended = 1; alarm 60 }
		}
	}
}
PERL
}

main "$@"
