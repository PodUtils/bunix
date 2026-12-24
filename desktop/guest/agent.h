/* SPDX-License-Identifier: 0BSD */
#ifndef PODOS_AGENT_H
#define PODOS_AGENT_H

#include <stddef.h>
#include <stdint.h>

#include "x11.h"

#define VERSION "3"
/* The longest frame, without its length field. */
#define MAX_FRAME (16 << 20)
/* A frame after its length: type, number of the request, data. */
#define HEAD 5

/* page.c: the stream to the page. Nothing in it waits: a frame goes into a
 * buffer, and the poll loop sends it. */
extern int page;
/* Queue a frame for the page. Without a page it is dropped. */
void frame(char type, uint32_t id, const void *d, size_t n);
/* A new page, or none (-1): what belongs to the last one ends. */
void page_set(int fd);
void page_drop(void);
/* The page can be read, or takes more. */
void page_read(void);
void page_write(void);
/* Bytes that wait for the page. */
size_t page_waiting(void);
/* True when the page took nothing for too long. */
int page_stuck(void);
/* An order of the page, after its greeting. */
void order(char type, uint32_t id, const uint8_t *d, size_t n);

/* files.c: files into ~/Downloads and out. */
void file_begin(uint32_t id, const uint8_t *d, size_t n);
void file_data(uint32_t id, const uint8_t *d, size_t n);
void file_end(uint32_t id);
/* The page is gone. */
void files_reset(void);
/* The socket for programs of this user, and the client that is served. */
int local_listen(void);
int local_client(void);
int local_accept(int s);
void local_read(void);
/* A file on its way out has more for the page. */
int file_active(void);
/* All of it was sent, and the page has not answered yet. */
int file_waits(void);
void file_answer(uint32_t id, int taken);
void file_more(void);
int client(int argc, char **argv);
/* Tell a new page the volume. */
void volume_send(void);

/* hid.c: the devices for touch and pen, in a service of the system. */
int hid_serve(void);
/* fingers.c: the way to them. */
int fingers_can(void);
int fingers_fd(void);
void fingers_read(void);
void fingers_order(const uint8_t *d, size_t n);
void fingers_tell(void);

/* windows.c: programs with a browser window of their own. Returns whether X has displays for them. */
int windows_start(void);
int windows_fd(void);
void windows_read(void);
/* Events that came while it waited for an answer of X. */
void windows_events(void);
void windows_order(const uint8_t *d, size_t n);
/* The menu of the desktop asks for a browser window for this window, 0: the active one. */
int windows_wish(uint32_t id);
int windows_menu(void);
/* apps.c: the programs that can be started. Returns whether the order was for it. */
int apps_order(char *s);

/* Whether a program must have taken the input too: the one that got the click, or the active one. */
enum client { NO_CLIENT, AFTER_CLICK, AFTER_PASTE };

/* clip.c: the clipboard of X. */
void clip_start(struct x11 *x);
void clip_own(uint32_t id, const uint8_t *d, size_t n);
/* The clipboard of X has a text of the page, of now or of an earlier one. */
int clip_holds(void);
/* Ask the window manager for a sign; the answer goes to the page. 0: there is
 * none that can. */
int wm_ask(uint32_t id, enum client client);
void pointer_start(struct x11 *x);
void pointer_reset(void);
int pointer_wait(uint32_t id, uint8_t button, uint8_t down);
int pointer_event(const uint8_t e[32], uint32_t *id);
void paste_start(struct x11 *x);
void paste_reset(void);
void paste_wait(uint32_t id, int click);
void paste_escape(const uint8_t *d, size_t n);
void paste_replied(uint32_t window);
int paste_event(const uint8_t e[32], uint32_t streaming);
/* Returns whether the event was for this file. */
int clip_event(const uint8_t e[32]);

void *must(void *p);

#endif
