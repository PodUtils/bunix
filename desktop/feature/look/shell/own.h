/* SPDX-License-Identifier: 0BSD */
/* own.c: the choices of the user, lines of "name value" in
 * ~/.config/bunix/look.conf, and what follows from them for other programs. */
#ifndef OWN_H
#define OWN_H
const char *own_get(const char *name, const char *otherwise);
int own_set(const char *name, const char *value); /* writes the file */
int own_load(void);
/* The shell calls it at each start: IceWM, the terminal and GTK programs get
 * the theme of the mode and of the size of text, if they have another one. */
void own_apply(void);
void own_tell(void); /* the shell takes the new settings */
#endif
