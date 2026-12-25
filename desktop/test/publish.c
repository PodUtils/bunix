// SPDX-License-Identifier: 0BSD
#define _GNU_SOURCE
#include "../guest/agent.h"
#include <assert.h>
#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

int page = 1;
static int named_only, written = -1, published;
static char path[512];

int __real_openat(int dir, const char *name, int flags, ...);
int __real_linkat(int from, const char *old, int to, const char *name, int flags);

int __wrap_openat(int dir, const char *name, int flags, ...)
{
	int create = (flags & O_CREAT) || (flags & O_TMPFILE) == O_TMPFILE;
	if (!create) return __real_openat(dir, name, flags);
	if (named_only && (flags & O_TMPFILE) == O_TMPFILE) {
		errno = EOPNOTSUPP;
		return -1;
	}
	va_list args;
	va_start(args, flags);
	mode_t mode = va_arg(args, mode_t);
	va_end(args);
	written = __real_openat(dir, name, flags, mode);
	return written;
}

/* Publication must name the descriptor that received and synced the bytes. */
int __wrap_linkat(int from, const char *old, int to, const char *name, int flags)
{
	struct stat st;
	assert(written >= 0 && fstat(written, &st) == 0 && S_ISREG(st.st_mode));
	if (*old) {
		char source[64];
		snprintf(source, sizeof source, "/proc/self/fd/%d", written);
		assert(!strcmp(old, source) && (flags & AT_SYMLINK_FOLLOW));
	} else assert(from == written && (flags & AT_EMPTY_PATH));
	return __real_linkat(from, old, to, name, flags);
}

void frame(char type, uint32_t id, const void *data, size_t size)
{
	assert(id == 1 && type != 'x');
	if (type == 'p') {
		assert(size < sizeof path);
		memcpy(path, data, size);
		path[size] = 0;
		published++;
	}
}

int main(void)
{
	for (int i = 0; i < 2; i++) {
		const char *value = i ? "second" : "first";
		named_only = i;
		file_begin(1, (const uint8_t *)"photo.bin", 9);
		file_data(1, (const uint8_t *)value, strlen(value));
		file_end(1);
		assert(published == i + 1);
		assert(!strcmp(strrchr(path, '/') + 1, i ? "photo (2).bin" : "photo.bin"));
		FILE *f = fopen(path, "rb");
		char bytes[16] = "";
		assert(f && fread(bytes, 1, sizeof bytes, f) == strlen(value));
		assert(!strcmp(bytes, value) && !fclose(f));
	}
	return 0;
}
