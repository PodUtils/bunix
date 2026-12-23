/* SPDX-License-Identifier: 0BSD */
/* fbench OP PATH COUNT: a fixed amount of file work, with a checksum.
 *
 *   write PATH MIB    write MIB MiB of a fixed pattern, then fsync
 *   read PATH 0       read the whole file in blocks of 1 MiB
 *   rand PATH OPS     read OPS different blocks of 4 KiB in a fixed random order
 *   sync PATH OPS     write OPS blocks of 4 KiB, with fdatasync after each one
 *   files DIR N       create, read and remove N files of 1 KiB
 *
 * It prints no time. The harness measures the time from outside the guest.
 * The checksum proves that the data came back, and is equal on each CPU. */
#define _GNU_SOURCE
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

enum { MIB = 1 << 20, BLK = 4096 };
static uint64_t buf[MIB / 8];
static uint64_t hash = 0xcbf29ce484222325u;

static void die(const char *what)
{
	perror(what);
	exit(1);
}

static void fill(uint64_t *p, size_t bytes, uint64_t seed)
{
	uint64_t x = seed * 0x9e3779b97f4a7c15u + 1;
	for (size_t i = 0; i < bytes / 8; i++) {
		x ^= x << 13;
		x ^= x >> 7;
		x ^= x << 17;
		p[i] = x;
	}
}

static void mix(const uint64_t *p, size_t bytes)
{
	for (size_t i = 0; i < bytes / 8; i++)
		hash = (hash ^ p[i]) * 0x100000001b3u;
}

static int xopen(const char *path, int flags)
{
	int fd = open(path, flags, 0644);
	if (fd < 0)
		die(path);
	return fd;
}

static void do_write(const char *path, long mib)
{
	int fd = xopen(path, O_WRONLY | O_CREAT | O_TRUNC);
	for (long i = 0; i < mib; i++) {
		fill(buf, MIB, i + 1);
		mix(buf, BLK);
		if (write(fd, buf, MIB) != MIB)
			die("write");
	}
	if (fsync(fd) || close(fd))
		die("fsync");
}

static void do_read(const char *path)
{
	int fd = xopen(path, O_RDONLY);
	ssize_t r;
	while ((r = read(fd, buf, MIB)) > 0)
		mix(buf, r);
	if (r < 0)
		die("read");
}

/* The step is odd and the number of blocks is a power of two, so the order
 * visits each block one time at most. */
static off_t block(long i, long blocks)
{
	return (off_t)(((uint64_t)i * 40503u + 12345u) & (uint64_t)(blocks - 1)) * BLK;
}

static long pow2_blocks(int fd)
{
	struct stat st;
	long b = 1;
	if (fstat(fd, &st) || st.st_size < BLK)
		die("stat");
	while (b * 2 * BLK <= st.st_size)
		b *= 2;
	return b;
}

static void do_rand(const char *path, long ops)
{
	int fd = xopen(path, O_RDONLY);
	long blocks = pow2_blocks(fd);
	posix_fadvise(fd, 0, 0, POSIX_FADV_RANDOM);
	for (long i = 0; i < ops; i++) {
		if (pread(fd, buf, BLK, block(i, blocks)) != BLK)
			die("pread");
		mix(buf, BLK);
	}
}

static void do_sync(const char *path, long ops)
{
	int fd = xopen(path, O_RDWR);
	long blocks = pow2_blocks(fd);
	for (long i = 0; i < ops; i++) {
		fill(buf, BLK, i + 77);
		mix(buf, BLK);
		if (pwrite(fd, buf, BLK, block(i, blocks)) != BLK || fdatasync(fd))
			die("fdatasync");
	}
}

static void do_files(const char *dir, long n)
{
	char p[512];
	if (mkdir(dir, 0755))
		die(dir);
	for (int pass = 0; pass < 3; pass++)
		for (long i = 0; i < n; i++) {
			snprintf(p, sizeof p, "%s/f%ld", dir, i);
			if (pass == 2) {
				if (unlink(p))
					die("unlink");
				continue;
			}
			int fd = xopen(p, pass ? O_RDONLY : O_WRONLY | O_CREAT | O_EXCL);
			if (!pass)
				fill(buf, 1024, i + 5);
			if ((pass ? read(fd, buf, 1024) : write(fd, buf, 1024)) != 1024)
				die(p);
			mix(buf, 1024);
			close(fd);
		}
	if (rmdir(dir))
		die("rmdir");
}

int main(int argc, char **argv)
{
	if (argc != 4) {
		fprintf(stderr, "usage: fbench write|read|rand|sync|files PATH COUNT\n");
		return 64;
	}
	const char *op = argv[1], *path = argv[2];
	long n = atol(argv[3]);
	if (!strcmp(op, "write"))
		do_write(path, n);
	else if (!strcmp(op, "read"))
		do_read(path);
	else if (!strcmp(op, "rand"))
		do_rand(path, n);
	else if (!strcmp(op, "sync"))
		do_sync(path, n);
	else if (!strcmp(op, "files"))
		do_files(path, n);
	else
		return 64;
	printf("%s %ld %016llx\n", op, n, (unsigned long long)hash);
	return 0;
}
