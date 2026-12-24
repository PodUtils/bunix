/* SPDX-License-Identifier: 0BSD */
#include "look.h"
#include <ctype.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

App *apps;
int napps;

/* One line for each program: id, name, about, words, exec, icon, category and
 * window class, with a tab between them, in the order of the names. */
int apps_open(const char *file) {
	FILE *f = fopen(file, "re");
	char *line = NULL;
	size_t cap = 0;
	if (!f) return -1;
	for (ssize_t n; (n = getline(&line, &cap, f)) > 0;) {
		char *s, *field[8] = { 0 };
		if (line[n - 1] == '\n') line[n - 1] = 0;
		if (!(s = strdup(line)) || !(apps = realloc(apps, (napps + 1) * sizeof *apps))) abort();
		for (int i = 0; i < 8 && s; i++) field[i] = strsep(&s, "\t");
		if (!field[7]) continue;
		memcpy(&apps[napps++], field, sizeof *apps);
	}
	free(line);
	fclose(f);
	return 0;
}
int app_find(const char *id) {
	for (int i = 0; i < napps; i++) if (!strcmp(apps[i].id, id)) return i;
	return -1;
}
/* One of the words of `list`, whatever the case of the letters. */
static int is_word(const char *list, const char *word) {
	size_t n = strlen(word);
	for (const char *p = list; n && *p; p += strcspn(p, " "), p += *p == ' ')
		if (strcspn(p, " ") == n && !strncasecmp(p, word, n)) return 1;
	return 0;
}
int app_of_class(const char *cls, const char *name) {
	for (int i = 0; i < napps; i++) if (is_word(apps[i].cls, cls) || is_word(apps[i].cls, name)) return i;
	for (int i = 0; i < napps; i++) if (!strcasecmp(apps[i].id, cls) || !strcasecmp(apps[i].id, name)) return i;
	return -1;
}
/* 3: a word starts with it, 1: it is inside, 0: no */
static int hit(const char *text, const char *word) {
	size_t n = strlen(word);
	int best = 0;
	for (const char *p = text; *p; p++)
		if (!strncasecmp(p, word, n)) {
			if (p == text || !isalnum((unsigned char)p[-1])) return 3;
			best = 1;
		}
	return best;
}
int apps_search(const char *words, int *out, int max) {
	int n = 0;
	while (*words == ' ') words++;
	for (int want = 7; want > 0; want--)
		for (int i = 0; i < napps && n < max; i++) {
			int name = hit(apps[i].name, words), other = hit(apps[i].words, words), about = hit(apps[i].about, words);
			int score = !strncasecmp(apps[i].name, words, strlen(words)) ? 7 : name == 3 ? 6 : other == 3 ? 5 : about == 3 ? 4 : name ? 3 : other ? 2 : 0;
			if (score == want) out[n++] = i;
		}
	return n;
}
/* Like a line of a terminal, in a session of its own. */
void app_run(const char *exec) {
	if (fork()) return;
	setsid();
	signal(SIGCHLD, SIG_DFL);
	sigset_t none;
	sigemptyset(&none), sigprocmask(SIG_SETMASK, &none, NULL);
	int fd = open("/dev/null", O_RDWR);
	if (fd >= 0) dup2(fd, 0);
	execl("/bin/sh", "sh", "-c", exec, (char *)NULL);
	_exit(127);
}
