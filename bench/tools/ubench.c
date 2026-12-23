/* SPDX-License-Identifier: 0BSD */
/* ubench OP COUNT: do one kernel operation COUNT times.
 *
 * It prints no time. The harness measures the time from outside the guest,
 * because a guest clock can be wrong. The harness subtracts the time of
 * "ubench null 0", which has the same start cost. */
#define _GNU_SOURCE
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>

static void die(const char *what)
{
	perror(what);
	exit(1);
}

static void op_getppid(long n)
{
	long want = syscall(SYS_getppid);
	for (long i = 0; i < n; i++)
		if (syscall(SYS_getppid) != want)
			die("getppid");
}

static void op_read(long n)
{
	char b[64];
	int fd = open("/dev/zero", O_RDONLY);
	if (fd < 0)
		die("/dev/zero");
	for (long i = 0; i < n; i++)
		if (read(fd, b, sizeof b) != sizeof b)
			die("read");
	close(fd);
}

static void op_open(long n)
{
	for (long i = 0; i < n; i++) {
		int fd = open("/dev/null", O_RDONLY);
		if (fd < 0 || close(fd))
			die("open");
	}
}

static void reap(pid_t p)
{
	int st;
	if (waitpid(p, &st, 0) != p || !WIFEXITED(st) || WEXITSTATUS(st))
		die("child");
}

static void op_fork(long n, char *exe)
{
	for (long i = 0; i < n; i++) {
		pid_t p = fork();
		if (p < 0)
			die("fork");
		if (!p) {
			if (exe)
				execl(exe, exe, "null", "0", "quiet", (char *)0);
			_exit(exe ? 127 : 0);
		}
		reap(p);
	}
}

/* One round trip of one byte between two processes: two switches. */
static void op_pipe(long n)
{
	int a[2], b[2];
	char c = 0;
	if (pipe(a) || pipe(b))
		die("pipe");
	pid_t p = fork();
	if (p < 0)
		die("fork");
	if (!p) {
		for (long i = 0; i < n; i++)
			if (read(a[0], &c, 1) != 1 || write(b[1], &c, 1) != 1)
				_exit(1);
		_exit(0);
	}
	for (long i = 0; i < n; i++)
		if (write(a[1], &c, 1) != 1 || read(b[0], &c, 1) != 1)
			die("round trip");
	reap(p);
}

/* COUNT page faults, in regions of 256 pages. */
static void op_fault(long n)
{
	long pg = sysconf(_SC_PAGESIZE), len = 256 * pg;
	for (long i = 0; i < n; i += 256) {
		char *m = mmap(0, len, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
		if (m == MAP_FAILED)
			die("mmap");
		madvise(m, len, MADV_NOHUGEPAGE);
		for (long o = 0; o < len; o += pg)
			m[o] = 1;
		if (munmap(m, len))
			die("munmap");
	}
}

int main(int argc, char **argv)
{
	if (argc < 3) {
		fprintf(stderr, "usage: ubench null|getppid|read|open|fork|exec|pipe|fault COUNT\n");
		return 64;
	}
	const char *op = argv[1];
	long n = atol(argv[2]);
	if (!strcmp(op, "null"))
		;
	else if (!strcmp(op, "getppid"))
		op_getppid(n);
	else if (!strcmp(op, "read"))
		op_read(n);
	else if (!strcmp(op, "open"))
		op_open(n);
	else if (!strcmp(op, "fork"))
		op_fork(n, 0);
	else if (!strcmp(op, "exec"))
		op_fork(n, argv[0]);
	else if (!strcmp(op, "pipe"))
		op_pipe(n);
	else if (!strcmp(op, "fault"))
		op_fault(n);
	else
		return 64;
	if (argc < 4)
		printf("%s %ld done\n", op, n);
	return 0;
}
