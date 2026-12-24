/* SPDX-License-Identifier: 0BSD */
/* The programs that the user can start: the desktop entries of the system
 * (Desktop Entry Specification). Orders of the page, through windows.c:
 *
 *   apps ID          tell all programs
 *   icon NAME ID     tell the picture of the program with this entry
 *   run NAME TOKEN   start it, in the unit bunix-app-TOKEN of systemd: so the
 *                    page knows its window
 * To the page:
 *   app NAME ID / LABEL / WMCLASS / COMMAND / TYPES of files that it opens
 *   apps ID          these were all
 *   picture NAME ID png|svg, and the bytes of the file
 *   none NAME ID     there is no such program or picture */
#include "agent.h"

#include <dirent.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#define FIELD 1024
#define COMMAND_BYTES 4096
#define MAX_PICTURE (1 << 20)

struct entry { char label[256], exec[FIELD], icon[256], kind[128], try[256], types[FIELD]; int program, hidden, terminal; };

/* One of the directories with data, or NULL. The first one that has a file wins. */
static const char *data_dir(int i)
{
	static char home[256], dirs[1024];
	if (!i) {
		const char *h = getenv("XDG_DATA_HOME");
		snprintf(home, sizeof home, h ? "%s" : "%s/.local/share", h ? h : getenv("HOME") ? getenv("HOME") : "/");
		return home;
	}
	const char *d = getenv("XDG_DATA_DIRS");
	snprintf(dirs, sizeof dirs, "%s", d && *d ? d : "/usr/local/share:/usr/share");
	char *one = strtok(dirs, ":");
	while (one && --i) one = strtok(NULL, ":");
	return one;
}

/* The name of an entry goes into addresses of the page. */
static int good(const char *s)
{
	size_t n = strspn(s, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-.");
	return n && n <= 64 && !s[n] && s[0] != '.' && s[0] != '-';
}

static void keep(char *to, size_t size, const char *from) { snprintf(to, size, "%s", from); }

static int read_entry(const char *path, struct entry *e)
{
	char line[2048], lang[32], full[48] = "", brief[16] = "";
	int in = 0, best = 0;
	FILE *f = fopen(path, "r");
	memset(e, 0, sizeof *e);
	if (!f) return 0;
	const char *l = getenv("LC_ALL");
	if (!l || !*l) l = getenv("LC_MESSAGES");
	if (!l || !*l) l = getenv("LANG");
	keep(lang, sizeof lang, l ? l : "");
	lang[strcspn(lang, ".@")] = 0;
	if (*lang) {
		snprintf(full, sizeof full, "Name[%s]", lang);
		lang[strcspn(lang, "_")] = 0;
		snprintf(brief, sizeof brief, "Name[%.8s]", lang);
	}
	while (fgets(line, sizeof line, f)) {
		line[strcspn(line, "\r\n")] = 0;
		if (line[0] == '[') { in = !strcmp(line, "[Desktop Entry]"); continue; }
		char *v = in ? strchr(line, '=') : NULL;
		if (!v || line[0] == '#') continue;
		char *k = v++;
		while (k > line && k[-1] == ' ') k--;
		*k = 0;
		v += strspn(v, " \t");
		int rank = !strcmp(line, "Name") ? 1 : *brief && !strcmp(line, brief) ? 2 : *full && !strcmp(line, full) ? 3 : 0;
		if (rank > best) best = rank, keep(e->label, sizeof e->label, v);
		else if (!strcmp(line, "Type")) e->program = !strcmp(v, "Application");
		else if (!strcmp(line, "Exec")) keep(e->exec, sizeof e->exec, v);
		else if (!strcmp(line, "Icon")) keep(e->icon, sizeof e->icon, v);
		else if (!strcmp(line, "TryExec")) keep(e->try, sizeof e->try, v);
		else if (!strcmp(line, "StartupWMClass")) keep(e->kind, sizeof e->kind, v);
		else if (!strcmp(line, "MimeType")) keep(e->types, sizeof e->types, v);
		else if (!strcmp(line, "Terminal")) e->terminal = !strcmp(v, "true");
		else if (!strcmp(line, "NoDisplay") || !strcmp(line, "Hidden")) e->hidden |= !strcmp(v, "true");
		else if (!strcmp(line, "OnlyShowIn")) e->hidden = 1;
	}
	fclose(f);
	return e->program && *e->exec && *e->label;
}

static int find_entry(const char *name, struct entry *e)
{
	char path[512];
	const char *d;
	for (int i = 0; good(name) && (d = data_dir(i)); i++) {
		snprintf(path, sizeof path, "%s/applications/%s.desktop", d, name);
		if (!access(path, R_OK)) return read_entry(path, e);
	}
	return 0;
}

static int runs(const char *program)
{
	char path[512], dirs[512];
	if (!*program) return 1;
	if (*program == '/') return !access(program, X_OK);
	keep(dirs, sizeof dirs, getenv("PATH") ? getenv("PATH") : "/usr/bin:/bin");
	for (char *d = strtok(dirs, ":"); d; d = strtok(NULL, ":")) {
		snprintf(path, sizeof path, "%s/%s", d, program);
		if (!access(path, X_OK)) return 1;
	}
	return 0;
}

/* The words of an Exec line. Its fields for files go away: this start has none. */
static int command(const struct entry *e, char *buf, char **v, int max)
{
	int n = 0, in = 0, quoted = 0;
	char *out = buf, *limit = buf + COMMAND_BYTES;
	for (const char *s = e->exec;; s++) {
		int end = !*s || (!quoted && (*s == ' ' || *s == '\t'));
		if (end) {
			if (in) *out++ = 0;
			in = 0;
			if (!*s) break;
			continue;
		}
		int label = 0;
		if (!quoted && *s == '%' && s[1]) {
			s++;
			label = *s == 'c';
			if (*s != '%' && !label) continue;
		}
		if (!in) {
			if (n == max || out == limit) return 0;
			v[n++] = out;
			in = 1;
		}
		if (label) {
			size_t bytes = strlen(e->label);
			if ((size_t)(limit - out) <= bytes) return 0;
			memcpy(out, e->label, bytes);
			out += bytes;
			continue;
		}
		if (*s == '"') { quoted = !quoted; continue; }
		if (quoted && *s == '\\' && s[1]) s++;
		if (limit - out < 2) return 0;
		*out++ = *s;
	}
	v[n] = NULL;
	return n;
}

static void tell_apps(const char *id)
{
	static struct entry e;
	char had[256][65], path[512], s[3200], words[COMMAND_BYTES], *v[33];
	const char *d;
	int count = 0;
	for (int i = 0; (d = data_dir(i)); i++) {
		snprintf(path, sizeof path, "%s/applications", d);
		DIR *all = opendir(path);
		if (!all) continue;
		for (struct dirent *f; (f = readdir(all)) && count < 256; ) {
			size_t n = strlen(f->d_name);
			char name[256];
			if (n < 9 || strcmp(f->d_name + n - 8, ".desktop")) continue;
			keep(name, sizeof name, f->d_name);
			name[n - 8] = 0;
			int known = !good(name);
			for (int k = 0; k < count && !known; k++) known = !strcmp(had[k], name);
			if (known) continue;
			strcpy(had[count++], name);
			snprintf(path, sizeof path, "%s/applications/%s", d, f->d_name);
			if (!read_entry(path, &e) || e.hidden || !runs(e.try) || !command(&e, words, v, 32) || !runs(v[0])) continue;
			char *base = strrchr(v[0], '/');
			int k = snprintf(s, sizeof s, "app %s %s\n%s\n%s\n%s\n%s", name, id, e.label, e.kind, base ? base + 1 : v[0], e.types);
			frame('w', 0, s, k < (int)sizeof s ? k : (int)sizeof s - 1);
		}
		closedir(all);
	}
	frame('w', 0, s, snprintf(s, sizeof s, "apps %s", id));
}

static int send_picture(const char *name, const char *id, const char *path)
{
	struct stat st;
	const char *kind = strrchr(path, '.');
	FILE *f;
	if (!kind || (strcmp(kind, ".png") && strcmp(kind, ".svg")) || stat(path, &st) || !S_ISREG(st.st_mode) || st.st_size <= 0 || st.st_size > MAX_PICTURE || !(f = fopen(path, "r"))) return 0;
	char *m = must(malloc(128 + st.st_size));
	int k = snprintf(m, 128, "picture %s %s %s\n", name, id, kind + 1);
	size_t n = fread(m + k, 1, st.st_size, f);
	fclose(f);
	if (n == (size_t)st.st_size) frame('w', 0, m, k + n);
	free(m);
	return n == (size_t)st.st_size;
}

/* The largest picture that the usual themes have. */
static void tell_icon(const char *name, const char *id)
{
	static const char *const places[] = { "icons/hicolor/512x512/apps", "icons/hicolor/256x256/apps", "icons/hicolor/scalable/apps", "icons/hicolor/128x128/apps", "icons/Adwaita/scalable/apps",
		"icons/hicolor/96x96/apps", "icons/hicolor/64x64/apps", "pixmaps", "icons/hicolor/48x48/apps", "icons/Adwaita/48x48/apps", "icons/hicolor/32x32/apps" };
	struct entry e;
	char path[640], s[96];
	const char *d;
	if (find_entry(name, &e) && *e.icon) {
		if (*e.icon == '/' && send_picture(name, id, e.icon)) return;
		for (size_t p = 0; *e.icon != '/' && p < sizeof places / sizeof *places; p++)
			for (int i = 0; (d = data_dir(i)); i++)
				for (int k = 0; k < 3; k++) {
					/* Some entries name the file with its ending. */
					snprintf(path, sizeof path, "%s/%s/%s%s", d, places[p], e.icon, k == 0 ? ".png" : k == 1 ? ".svg" : "");
					if (send_picture(name, id, path)) return;
				}
	}
	frame('w', 0, s, snprintf(s, sizeof s, "none %.64s %.16s", name, id));
}

static void run_app(const char *name, const char *token)
{
	struct entry e;
	char words[COMMAND_BYTES], unit[100], s[96], *v[48] = { "systemd-run", "--user", "--quiet", "--collect", "--slice=app.slice", "--property=PartOf=graphical-session.target", unit, "--" };
	int n = 8;
	if (!good(token) || !find_entry(name, &e)) {
		frame('w', 0, s, snprintf(s, sizeof s, "none %.64s", name));
		return;
	}
	snprintf(unit, sizeof unit, "--unit=bunix-app-%s", token);
	if (e.terminal) v[n++] = "lxterminal", v[n++] = "-e";
	if (!command(&e, words, v + n, 32)) return;
	if (fork()) return;
	signal(SIGCHLD, SIG_DFL);
	setsid();
	execvp(v[0], v);
	_exit(127);
}

int apps_order(char *s)
{
	char verb[16] = "", name[80] = "", token[80] = "";
	int k = sscanf(s, "%15s %79s %79s", verb, name, token);
	if (k == 2 && !strcmp(verb, "apps") && strlen(name) <= 16 && strspn(name, "0123456789") == strlen(name)) tell_apps(name);
	else if (k == 3 && !strcmp(verb, "icon") && good(name) && strlen(token) <= 16 && strspn(token, "0123456789") == strlen(token)) tell_icon(name, token);
	else if (k == 3 && !strcmp(verb, "run")) run_app(name, token);
	else return 0;
	return 1;
}
