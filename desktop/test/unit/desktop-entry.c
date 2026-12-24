/* SPDX-License-Identifier: 0BSD */
/* Run with LC_ALL=fr_CA.UTF-8 and the desktop entry path as the argument. */
#include "../../guest/apps.c"
#include <assert.h>

void frame(char type, uint32_t id, const void *d, size_t n)
{
	(void)type; (void)id; (void)d; (void)n;
}

void *must(void *p) { assert(p); return p; }

int main(int argc, char **argv)
{
	struct entry entry;
	char buf[COMMAND_BYTES], *v[33];
	assert(argc == 2 && read_entry(argv[1], &entry));
	assert(!strcmp(entry.label, "Écrire un %F"));
	assert(command(&entry, buf, v, 32) == 5);
	assert(!strcmp(v[0], "editor"));
	assert(!strcmp(v[1], "--title"));
	assert(!strcmp(v[2], "Écrire un %F"));
	assert(!strcmp(v[3], "--label=Écrire un %F"));
	assert(!strcmp(v[4], "%"));
	assert(v[5] == NULL);
	return 0;
}
