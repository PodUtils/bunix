/* SPDX-License-Identifier: 0BSD */
/* A plugin of qemu-user: counts the instructions of the guest. The sum is in
 * the file COUNT, a shared mapping that others read at any time. At the end,
 * COUNT.map has the memory map and COUNT.hot the sum for each block, for
 * hot.py, which knows the names of the functions. */
#include <fcntl.h>
#include <glib.h>
#include <inttypes.h>
#include <qemu-plugin.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <unistd.h>

QEMU_PLUGIN_EXPORT int qemu_plugin_version = QEMU_PLUGIN_VERSION;
struct block { uint64_t at, n, sum; };
static uint64_t *total;
static GHashTable *blocks;
static GMutex lock;
static const char *name;

static void ran(unsigned int cpu, void *p) {
	struct block *b = p;
	(void)cpu;
	__atomic_fetch_add(total, b->n, __ATOMIC_RELAXED);
	__atomic_fetch_add(&b->sum, b->n, __ATOMIC_RELAXED);
}
static void translated(qemu_plugin_id_t id, struct qemu_plugin_tb *tb) {
	uint64_t at = qemu_plugin_tb_vaddr(tb), n = qemu_plugin_tb_n_insns(tb), key = at << 8 | (n & 255);
	(void)id;
	g_mutex_lock(&lock);
	struct block *b = g_hash_table_lookup(blocks, &key);
	if (!b) {
		uint64_t *k = g_memdup2(&key, sizeof key);
		b = g_new0(struct block, 1);
		b->at = at, b->n = n;
		g_hash_table_insert(blocks, k, b);
	}
	g_mutex_unlock(&lock);
	qemu_plugin_register_vcpu_tb_exec_cb(tb, ran, QEMU_PLUGIN_CB_NO_REGS, b);
}
static void finish(qemu_plugin_id_t id, void *p) {
	char path[300], line[600];
	GHashTableIter i;
	gpointer k, v;
	(void)id, (void)p;
	snprintf(path, sizeof path, "%s.map", name);
	FILE *in = fopen("/proc/self/maps", "r"), *to = fopen(path, "w");
	while (in && to && fgets(line, sizeof line, in)) fputs(line, to);
	if (to) fclose(to);
	snprintf(path, sizeof path, "%s.hot", name);
	if (!(to = fopen(path, "w"))) return;
	g_hash_table_iter_init(&i, blocks);
	while (g_hash_table_iter_next(&i, &k, &v)) fprintf(to, "%" PRIx64 " %" PRIu64 "\n", ((struct block *)v)->at, ((struct block *)v)->sum);
	fclose(to);
}
QEMU_PLUGIN_EXPORT int qemu_plugin_install(qemu_plugin_id_t id, const qemu_info_t *info, int argc, char **argv) {
	(void)info, (void)argc, (void)argv;
	name = getenv("COUNT") ? getenv("COUNT") : "/tmp/count";
	int fd = open(name, O_RDWR | O_CREAT, 0644);
	if (fd < 0 || ftruncate(fd, 8)) return -1;
	total = mmap(NULL, 8, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
	close(fd);
	if (total == MAP_FAILED) return -1;
	blocks = g_hash_table_new(g_int64_hash, g_int64_equal);
	qemu_plugin_register_vcpu_tb_trans_cb(id, translated);
	qemu_plugin_register_atexit_cb(id, finish, NULL);
	return 0;
}
