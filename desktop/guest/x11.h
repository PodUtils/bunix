/* SPDX-License-Identifier: 0BSD */
/* The few requests of the X11 protocol that the desktop agent needs, with no
 * library: a static program of some 60 KB instead of libX11 and its locale
 * files. Little endian only, as arm64 and x86-64 are. */
#ifndef PODOS_X11_H
#define PODOS_X11_H

#include <stddef.h>
#include <stdint.h>

struct x11 {
	int fd;
	uint32_t root, id_base, id_mask, next_id;
	uint16_t seq;
	uint8_t xfixes_event, randr_event;
	/* The first screen as the server described it at the start. */
	uint8_t *screen;
	size_t screen_len;
	/* Bytes of the server that no one has read yet. */
	uint8_t *buf;
	size_t len, cap;
};

/* Connects to $DISPLAY (":N" only). Returns 0, or -1 with a message. */
int x11_open(struct x11 *x);
/* Reads what the server has sent. Returns -1 when it is gone. */
int x11_read(struct x11 *x);
/* Takes one event (32 bytes) out of the buffer. Returns 0 when there is none. */
int x11_event(struct x11 *x, uint8_t ev[32]);
/* Sends a request: its length field is set here. n is a multiple of 4. */
void x11_send(struct x11 *x, void *req, size_t n);
/* Sends a request with data behind it, padded to 4 bytes. */
void x11_send2(struct x11 *x, void *req, size_t n, const void *data, size_t len);
/* Waits for the reply of the last request. *reply is malloc'ed (32 bytes and
 * more). Events that come first stay for x11_event. Returns its size, or 0
 * for an error. */
size_t x11_reply(struct x11 *x, uint8_t **reply);
/* The depth of a visual of that screen, or 0. */
int x11_depth(struct x11 *x, uint32_t visual);
uint32_t x11_atom(struct x11 *x, const char *name);
/* The first event of an extension, or 0. */
uint8_t x11_extension(struct x11 *x, const char *name, uint8_t *major);

static inline void p16(uint8_t *b, uint16_t v) { __builtin_memcpy(b, &v, 2); }
static inline void p32(uint8_t *b, uint32_t v) { __builtin_memcpy(b, &v, 4); }
static inline uint16_t g16(const uint8_t *b) { uint16_t v; __builtin_memcpy(&v, b, 2); return v; }
static inline uint32_t g32(const uint8_t *b) { uint32_t v; __builtin_memcpy(&v, b, 4); return v; }

#endif
