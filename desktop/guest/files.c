/* SPDX-License-Identifier: 0BSD */
/* Files of the page into ~/Downloads, and files of programs to the page. A
 * file has its name only when all of it is there. */
#define _GNU_SOURCE
#include "agent.h"

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

#define PART 65536

/* --- in ------------------------------------------------------------------- */

static struct { int fd, dir; uint32_t id; char part[64], name[256]; } in = { .fd = -1, .dir = -1 };

static void remove_part(void)
{
	struct stat opened, named;
	if (in.part[0] && in.fd >= 0 && !fstat(in.fd, &opened) &&
	    !fstatat(in.dir, in.part, &named, AT_SYMLINK_NOFOLLOW) &&
	    opened.st_dev == named.st_dev && opened.st_ino == named.st_ino)
		unlinkat(in.dir, in.part, 0);
	in.part[0] = 0;
}

static void in_end(void)
{
	remove_part();
	if (in.fd >= 0) close(in.fd);
	if (in.dir >= 0) close(in.dir);
	in.fd = in.dir = -1;
}

static void fail(uint32_t id, const char *why)
{
	in_end();
	frame('x', id, why, strlen(why));
}

static const char *downloads(void)
{
	static char path[512];
	const char *home = getenv("HOME");
	snprintf(path, sizeof path, "%s/Downloads", home ? home : "/tmp");
	return path;
}

void file_begin(uint32_t id, const uint8_t *d, size_t n)
{
	static unsigned count;
	size_t k = 0;
	/* A page that begins another file gave the last one up. */
	in_end();
	in.id = id;
	for (size_t i = 0; i < n && k < 200; i++)
		if (d[i] >= 32 && d[i] != '/' && d[i] != 127) in.name[k++] = d[i];
	/* Do not cut a character of UTF-8 in two. */
	while (n > 200 && k && (in.name[k - 1] & 0x80)) if ((in.name[--k] & 0xc0) == 0xc0) break;
	in.name[k] = 0;
	if (!k || in.name[0] == '.') snprintf(in.name, sizeof in.name, "file");
	mkdir(downloads(), 0755);
	in.dir = open(downloads(), O_RDONLY | O_DIRECTORY | O_CLOEXEC);
	if (in.dir < 0) return fail(id, strerror(errno));
	/* An unfinished file needs no directory entry. Some filesystems require one. */
	in.fd = openat(in.dir, ".", O_WRONLY | O_TMPFILE | O_CLOEXEC, 0644);
	if (in.fd >= 0) return;
	if (errno != EOPNOTSUPP && errno != EINVAL && errno != EISDIR) return fail(id, strerror(errno));
	for (int i = 0; i < 100 && in.fd < 0; i++) {
		snprintf(in.part, sizeof in.part, ".web-%d-%u.part", getpid(), ++count);
		in.fd = openat(in.dir, in.part, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644);
		if (in.fd < 0 && errno != EEXIST) break;
	}
	if (in.fd < 0) fail(id, strerror(errno));
}

void file_data(uint32_t id, const uint8_t *d, size_t n)
{
	if (in.fd < 0 || id != in.id) return;
	for (size_t at = 0; at < n;) {
		ssize_t r = write(in.fd, d + at, n - at);
		if (r < 0 && errno == EINTR) continue;
		if (r < 0) return fail(id, strerror(errno));
		at += r;
	}
	frame('a', id, NULL, 0);
}

void file_end(uint32_t id)
{
	char name[300], path[900], source[64];
	int made = 0;
	if (in.fd < 0 || id != in.id) return;
	/* A late error of the disk shows here. */
	int bad = fsync(in.fd) ? errno : 0;
	/* Publish the inode we wrote, also when the staging directory entry has changed. */
	snprintf(source, sizeof source, "/proc/self/fd/%d", in.fd);
	const char *dot = strrchr(in.name, '.');
	int stem = dot && dot != in.name ? (int)(dot - in.name) : (int)strlen(in.name);
	for (int i = 1; !bad && i < 1000 && !made; i++) {
		if (i == 1) snprintf(name, sizeof name, "%s", in.name);
		else snprintf(name, sizeof name, "%.*s (%d)%s", stem, in.name, i, in.name + stem);
		made = !linkat(AT_FDCWD, source, in.dir, name, AT_SYMLINK_FOLLOW);
		if (!made && errno != EEXIST) bad = errno;
	}
	if (!made) return fail(id, bad ? strerror(bad) : "too many files of this name");
	remove_part();
	if (close(in.fd)) bad = errno;
	in.fd = -1;
	if (fsync(in.dir) && !bad) bad = errno;
	if (bad) return fail(id, strerror(bad));
	in_end();
	snprintf(path, sizeof path, "%s/%s", downloads(), name);
	frame('p', id, path, strlen(path));
}

/* --- out ------------------------------------------------------------------ */

static int peer = -1;
/* When the program said something last, in ms. */
static int64_t peer_at;
static int64_t ms(void)
{
	struct timespec t;
	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec * 1000LL + t.tv_nsec / 1000000;
}
/* A file on its way out: open while there is more of it, then `sent` until the page answers. */
static struct { int fd, sent; uint32_t id; } out = { .fd = -1 };

static void peer_end(void)
{
	if (peer >= 0) close(peer);
	peer = -1;
}

/* Tell the program: 'y' the page has all of it and offers it to the user, 'n' it has not. */
static void say(char c)
{
	if (peer >= 0 && send(peer, &c, 1, MSG_NOSIGNAL | MSG_DONTWAIT) != 1) peer_end();
}

static void out_end(char result)
{
	if (out.fd < 0 && !out.sent) return;
	if (out.fd >= 0) close(out.fd);
	out.fd = -1;
	out.sent = 0;
	peer_at = ms();
	say(result);
}

void files_reset(void)
{
	in_end();
	out_end('n');
}

int file_active(void) { return out.fd >= 0; }
int file_waits(void) { return out.sent; }

void file_answer(uint32_t id, int taken)
{
	/* A page that does not want it can say so before the end. */
	if (id == out.id && (out.sent || !taken)) out_end(taken ? 'y' : 'n');
}

void file_more(void)
{
	static char b[PART];
	ssize_t r = read(out.fd, b, sizeof b);
	if (r < 0 && errno == EINTR) return;
	if (r > 0) return frame('d', out.id, b, r);
	/* 'e': all of it was sent. 'z': the file cannot be read, throw the parts away. */
	frame(r ? 'z' : 'e', out.id, NULL, 0);
	if (r) return out_end('n');
	if (out.fd < 0) return; /* The page went away in frame(). */
	close(out.fd);
	out.fd = -1, out.sent = 1;
}

static struct sockaddr_un local(void)
{
	struct sockaddr_un a = { .sun_family = AF_UNIX };
	const char *d = getenv("XDG_RUNTIME_DIR");
	snprintf(a.sun_path, sizeof a.sun_path, "%s/web-desktop.sock", d ? d : "/tmp");
	return a;
}

int local_listen(void)
{
	struct sockaddr_un a = local();
	int s = socket(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
	unlink(a.sun_path);
	if (s < 0 || bind(s, (void *)&a, sizeof a) || listen(s, 8)) return -1;
	return s;
}

int local_client(void) { return peer; }

/* Another program waits. One that says nothing loses its place after a
 * second. Returns how many ms are left until then. */
int local_accept(int s)
{
	int64_t left = peer < 0 ? 0 : peer_at + 1000 - ms();
	if (left > 0) return left;
	peer_end();
	peer = accept4(s, NULL, NULL, SOCK_CLOEXEC | SOCK_NONBLOCK);
	peer_at = ms();
	return 0;
}

/* The volume that a program of the guest set last. The page has the knob. */
static int volume = 100;
void volume_send(void)
{
	char s[8];
	frame('v', 0, s, snprintf(s, sizeof s, "%d", volume));
}

/* A record: a name with one open descriptor, or the words "settings",
 * "window N", "volume" and "volume N". */
void local_read(void)
{
	static uint32_t id;
	char name[1024], ctl[CMSG_SPACE(8 * sizeof(int))];
	struct iovec v = { name, sizeof name - 1 };
	struct msghdr m = { .msg_iov = &v, .msg_iovlen = 1, .msg_control = ctl, .msg_controllen = sizeof ctl };
	ssize_t r = recvmsg(peer, &m, MSG_CMSG_CLOEXEC | MSG_DONTWAIT);
	int fds[8], n = 0;
	struct stat st;
	if (r < 0 && (errno == EAGAIN || errno == EINTR)) return;
	peer_at = ms();
	for (struct cmsghdr *h = r > 0 ? CMSG_FIRSTHDR(&m) : NULL; h; h = CMSG_NXTHDR(&m, h))
		if (h->cmsg_level == SOL_SOCKET && h->cmsg_type == SCM_RIGHTS)
			for (size_t i = 0; CMSG_LEN((i + 1) * sizeof(int)) <= h->cmsg_len && n < 8; i++) memcpy(&fds[n++], CMSG_DATA(h) + i * sizeof(int), sizeof(int));
	int good = r > 0 && !(m.msg_flags & (MSG_TRUNC | MSG_CTRUNC));
	name[r > 0 ? r : 0] = 0;
	if (good && n == 0 && !strcmp(name, "settings")) {
		frame('s', 0, NULL, 0);
		return say(page >= 0 ? 'y' : 'n');
	}
	if (good && n == 0 && !strncmp(name, "window", 6)) return say(page >= 0 && windows_wish(strtoul(name + 6, NULL, 10)) ? 'y' : 'n');
	if (good && n == 0 && !strncmp(name, "volume", 6)) {
		char s[8], *end;
		long v = strtol(name + 6, &end, 10);
		if (end != name + 6 && !*end && v >= 0 && v <= 100) volume = v, volume_send();
		snprintf(s, sizeof s, "%d", volume);
		if (send(peer, s, strlen(s), MSG_NOSIGNAL | MSG_DONTWAIT) < 0) peer_end();
		return;
	}
	if (good && n == 1 && page >= 0 && out.fd < 0 && !out.sent && !fstat(fds[0], &st) && S_ISREG(st.st_mode)) {
		const char *base = strrchr(name, '/');
		base = base ? base + 1 : name;
		out.fd = fds[0], out.id = ++id;
		return frame('f', out.id, base, strlen(base));
	}
	while (n) close(fds[--n]);
	if (good) say('n');
	else peer_end();
}

/* --- the client ------------------------------------------------------------ */

static int ask(int s, const char *what, int fd)
{
	char ctl[CMSG_SPACE(sizeof(int))] = { 0 }, ok = 'n';
	struct iovec v = { (char *)what, strlen(what) };
	struct msghdr m = { .msg_iov = &v, .msg_iovlen = 1 };
	if (fd >= 0) {
		m.msg_control = ctl, m.msg_controllen = sizeof ctl;
		struct cmsghdr *h = CMSG_FIRSTHDR(&m);
		h->cmsg_level = SOL_SOCKET, h->cmsg_type = SCM_RIGHTS, h->cmsg_len = CMSG_LEN(sizeof(int));
		memcpy(CMSG_DATA(h), &fd, sizeof fd);
	}
	return sendmsg(s, &m, MSG_NOSIGNAL) >= 0 && recv(s, &ok, 1, 0) == 1 && ok == 'y';
}

int client(int argc, char **argv)
{
	struct sockaddr_un a = local();
	int s = socket(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0), rc = 0;
	if (connect(s, (void *)&a, sizeof a)) return fprintf(stderr, "web-desktop-agent: the desktop does not run\n"), 1;
	if (!strcmp(argv[0], "volume")) {
		char word[32], r[8] = "";
		snprintf(word, sizeof word, "volume%s%s", argc > 1 ? " " : "", argc > 1 ? argv[1] : "");
		if (send(s, word, strlen(word), MSG_NOSIGNAL) < 0 || recv(s, r, sizeof r - 1, 0) <= 0) return fprintf(stderr, "web-desktop-agent: no answer\n"), 1;
		puts(r);
		return argc > 1 && strcmp(r, argv[1]);
	}
	if (!strcmp(argv[0], "window")) {
		char word[32];
		snprintf(word, sizeof word, "window %s", argc > 1 ? argv[1] : "0");
		return ask(s, word, -1) ? 0 : (fprintf(stderr, "web-desktop-agent: no page can show it\n"), 1);
	}
	if (argc == 1) return ask(s, argv[0], -1) ? 0 : (fprintf(stderr, "web-desktop-agent: no page shows this desktop\n"), 1);
	for (int i = 1; i < argc; i++) {
		struct stat st;
		int fd = open(argv[i], O_RDONLY | O_CLOEXEC);
		if (fd < 0 || fstat(fd, &st) || !S_ISREG(st.st_mode) || strlen(argv[i]) > 1000) {
			fprintf(stderr, "web-desktop-agent: %s: %s\n", argv[i], fd < 0 ? strerror(errno) : "not a file");
			rc = 1;
		} else if (!ask(s, argv[i], fd)) {
			fprintf(stderr, "web-desktop-agent: %s: the page did not take it\n", argv[i]);
			rc = 1;
		}
		if (fd >= 0) close(fd);
	}
	return rc;
}
