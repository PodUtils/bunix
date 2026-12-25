/* SPDX-License-Identifier: 0BSD */
/* What the user can choose, and the small pictures of the choices. */
#include "own.h"
#include "settings.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define N(a) (int)(sizeof(a) / sizeof *(a))
static const Choice modes[] = { { "0", "Light" }, { "1", "Dark" } };
static const Choice sets[] = { { "tela", "Tela" }, { "numix", "Numix" }, { "disc", "Woven" }, { "fluent", "Fluent" }, { "papirus", "Papirus" } };
static const Choice buttons[] = { { "0", "Plain" }, { "1", "Round and colored" } };
static const Choice forms[] = { { "1", "Floating dock" }, { "0", "Full bar" } };
static const Choice places[] = { { "1", "Centered" }, { "0", "On the left" } };
static const Choice yesno[] = { { "0", "Icons only" }, { "1", "Icons and names" } };
static const Choice words[] = { { "0", "Symbol only" }, { "1", "Symbol and \"Start\"" } };
static const Choice sizes[] = { { "100", "Normal (100%)" }, { "125", "Larger (125%)" }, { "150", "Very large (150%)" } };
static const Choice hands[] = { { "0", "Left button (right-handed)" }, { "1", "Right button (left-handed)" } };
static const Choice clicks[] = { { "900", "Slow" }, { "500", "Normal" }, { "300", "Fast" } };
static const Choice keyboards[] = { { "auto", "Same as this PC" }, { "us", "English (US)" }, { "gb", "English (UK)" }, { "de", "German" }, { "fr", "French" }, { "es", "Spanish" }, { "it", "Italian" }, { "br", "Portuguese (Brazil)" },
	{ "pt", "Portuguese" }, { "nl", "Dutch" }, { "pl", "Polish" }, { "cz", "Czech" }, { "se", "Swedish" }, { "no", "Norwegian" }, { "dk", "Danish" }, { "fi", "Finnish" }, { "gr", "Greek" }, { "tr", "Turkish" },
	{ "ru", "Russian" }, { "ua", "Ukrainian" }, { "ara", "Arabic" }, { "il", "Hebrew" }, { "in", "Hindi" }, { "np", "Nepali" }, { "jp", "Japanese" }, { "kr", "Korean" } };
static Choice walls[64];
static int nwalls, thumbs, samples[N(sets)];

static const Group g_look[] = {
	{ "dark", "0", "Light or dark", NULL, modes, N(modes), 2, 46, 0 },
	{ "icons", "tela", "Program icons", NULL, sets, N(sets), 5, 62, 0 },
	{ "round", "0", "Window buttons", NULL, buttons, N(buttons), 2, 24, 0 },
};
static Group g_wall[] = { { "wall", "system", "Choose a picture", "The first one switches with light and dark.", walls, 0, 3, 56, 0 } };
static const Group g_bar[] = {
	{ "island", "1", "Shape", "When a window fills the screen, the dock turns into a full bar.", forms, N(forms), 2, 34, 0 },
	{ "centre", "1", "Position", NULL, places, N(places), 2, 34, 0 },
	{ "labels", "0", "Open programs", NULL, yesno, N(yesno), 0, 0, 2 },
	{ "word", "0", "Start button", NULL, words, N(words), 0, 0, 2 },
};
static const Group g_size[] = { { "size", "100", "Size of everything", "Text, buttons, icons, and the taskbar. Reopen a program to see the change in it.", sizes, N(sizes), 3, 56, 0 } };
static const Group g_mouse[] = {
	{ "left_hand", "0", "Main button", NULL, hands, N(hands), 0, 0, 1 },
	{ "double_click", "500", "Double-click speed", "Choose \"Slow\" if double-clicks often fail.", clicks, N(clicks), 0, 0, 3 },
};
static const Group g_keys[] = { { "keyboard", "auto", "Keyboard language", NULL, keyboards, N(keyboards), 0, 0, 2 } };
Page pages[] = {
	{ "look", "Look", "s-sun", NULL, g_look, N(g_look) },
	{ "wallpaper", "Wallpaper", "s-image", NULL, g_wall, N(g_wall) },
	{ "taskbar", "Taskbar", "s-bar", NULL, g_bar, N(g_bar) },
	{ "size", "Size", "s-text", NULL, g_size, N(g_size) },
	{ "mouse", "Mouse", "s-mouse", "The pointer speed comes from Windows. You can change it there.", g_mouse, N(g_mouse) },
	{ "keyboard", "Keyboard", "s-keyboard", NULL, g_keys, N(g_keys) },
};
const int npages = N(pages);

/* walls.txt: an id and a title in each line. walls.bico has their pictures. */
void pages_open(void) {
	char file[400], id[40], title[80];
	snprintf(file, sizeof file, "%s/walls.bico", look.dir);
	thumbs = icons_open(file);
	snprintf(file, sizeof file, "%s/walls.txt", look.dir);
	FILE *f = fopen(file, "re");
	while (f && nwalls < N(walls) && fscanf(f, "%39s %79[^\n]", id, title) == 2) walls[nwalls].value = strdup(id), walls[nwalls++].text = strdup(title);
	if (f) fclose(f);
	g_wall[0].n = nwalls;
	for (int i = 0; i < N(sets); i++) snprintf(file, sizeof file, "%s/programs/%s-%d.bico", look.dir, sets[i].value, look.dpi), samples[i] = icons_open(file);
}
/* A screen in small: the ground, a window, the taskbar. */
static void small_screen(Canvas *c, Rect r, int dark, int island, int centre) {
	u32 ground = dark ? 0xff24211e : 0xffeeefea, pane = dark ? 0xff38332e : 0xfffbfbf8, line = dark ? 0xff4a443d : 0xffcfd0c7, ink = dark ? 0xffb5ac9d : 0xff525b5b, dye = dark ? 0xff568c89 : 0xff487f80;
	draw_round(c, r, S(4), ground);
	draw_fill(c, (Rect){ r.x + r.w * 66 / 100, r.y, r.w * 26 / 100, r.h * 62 / 100 }, dye);
	Rect w = { r.x + r.w * 16 / 100, r.y + r.h * 14 / 100, r.w * 56 / 100, r.h * 52 / 100 };
	draw_round(c, w, S(3), pane), draw_ring(c, w, S(3), line);
	draw_fill(c, (Rect){ w.x + S(8), w.y + S(8), w.w / 3, S(3) }, ink);
	for (int i = 0; i < 3; i++) draw_fill(c, (Rect){ w.x + S(8), w.y + S(20) + i * S(9), w.w * (70 - i * 14) / 100, S(3) }, line);
	int h = S(14), n = 4, bw = n * S(12) + S(8), y = r.y + r.h - h - (island ? S(4) : 0), x = centre ? r.x + (r.w - bw) / 2 : r.x + S(4);
	Rect b = island ? (Rect){ x, y, bw, h } : (Rect){ r.x, y, r.w, h };
	island ? draw_round(c, b, h / 2, pane) : draw_fill(c, b, line);
	for (int i = 0; i < n; i++) draw_round(c, (Rect){ x + S(5) + i * S(12), y + S(3), S(8), S(8) }, S(4), i ? ink : dye);
}
void page_picture(Canvas *c, const Group *g, int i, Rect r) {
	if (!strcmp(g->key, "dark")) {
		small_screen(c, r, i, look.island, look.centre);
	} else if (!strcmp(g->key, "icons")) {
		static const char *const names[] = { "firefox-esr", "pcmanfm", "libreoffice-writer", "vlc" };
		for (int k = 0; k < 4; k++) {
			Icon ic = icon_in(samples[i], names[k], S(24));
			if (ic.px) draw_image(c, ic.px, ic.w, ic.h, r.x + r.w / 2 + (k % 2 ? S(3) : -S(3) - ic.w), r.y + r.h / 2 + (k / 2 ? S(2) : -S(2) - ic.h));
		}
	} else if (!strcmp(g->key, "round")) {
		static const u32 dyes[] = { 0xffd1b56e, 0xff487f80, 0xff914746 };
		static const char *const signs[] = { "s-minus", "s-square", "s-close" };
		for (int k = 0; k < 3; k++) {
			int x = r.x + r.w / 2 + (k - 1) * S(34), y = r.y + r.h / 2;
			if (i) draw_round(c, (Rect){ x - S(9), y - S(9), S(18), S(18) }, S(9), dyes[k]);
			else draw_icon(c, signs[k], S(18), x - S(9), y, look.text);
		}
	} else if (!strcmp(g->key, "island")) {
		small_screen(c, r, look.dark, !i, 1);
	} else if (!strcmp(g->key, "centre")) {
		small_screen(c, r, look.dark, look.island, !i);
	} else if (!strcmp(g->key, "size")) {
		int px = 22 + i * 7;
		draw_round(c, r, S(4), look.field);
		text_draw(c, REGULAR, S(px), r.x + (r.w - text_width(REGULAR, S(px), "Aa")) / 2, r.y + r.h / 2, 0, look.text, "Aa");
	} else if (!strcmp(g->key, "wall")) {
		Icon t = icon_in(thumbs, g->choices[i].value, S(120));
		if (t.px) draw_image(c, t.px, t.w, t.h, r.x + (r.w - t.w) / 2, r.y + (r.h - t.h) / 2);
		else draw_round(c, r, S(4), look.field);
	}
}
int page_choose(const Group *g, int i) {
	char line[300];
	const char *v = g->choices[i].value;
	if (own_set(g->key, v)) return -1;
	/* What the shell does not do itself, the scripts of the desktop do. */
	if (!strcmp(g->key, "size") || !strcmp(g->key, "keyboard")) return app_run("/usr/lib/podos/web-desktop-set again"), 1;
	if (!strcmp(g->key, "left_hand")) return snprintf(line, sizeof line, "xinput set-prop 'kwinput tablet' 'libinput Left Handed Enabled' %s", v), app_run(line), 1;
	snprintf(line, sizeof line, "%s/wall/%s.bwa", look.dir, v);
	if (!strcmp(g->key, "wall") && strcmp(v, "system") && access(line, R_OK)) return snprintf(line, sizeof line, "/usr/lib/podos/web-desktop-look wall %s", v), app_run(line), 1;
	return 0;
}
