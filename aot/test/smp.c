// SPDX-License-Identifier: 0BSD
// Compare release and acquire operations on two guest CPUs.
#define _GNU_SOURCE
#include <pthread.h>
#include <sched.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { rounds = 50000 };
static _Atomic unsigned ready;
static _Atomic unsigned seen;
static _Atomic unsigned count;
static uint64_t payload;
static int consumer_cpu;

static void pin(int cpu) {
    cpu_set_t set;
    CPU_ZERO(&set);
    CPU_SET(cpu, &set);
    int error = pthread_setaffinity_np(pthread_self(), sizeof set, &set);
    if (error) {
        fprintf(stderr, "Cannot use CPU %d: %s\n", cpu, strerror(error));
        exit(1);
    }
}

static void wait_for(_Atomic unsigned *flag, unsigned value) {
    while (atomic_load_explicit(flag, memory_order_acquire) != value)
        sched_yield();
}

static uint64_t message(unsigned i) {
    return (uint64_t)i << 32 | (uint32_t)~i;
}

static void *consume(void *unused) {
    (void)unused;
    pin(consumer_cpu);
    for (unsigned i = 1; i <= rounds; ++i) {
        wait_for(&ready, i);
        if (payload != message(i)) {
            fprintf(stderr, "Wrong message at %u\n", i);
            exit(1);
        }
        atomic_fetch_add_explicit(&count, 1, memory_order_relaxed);
        atomic_store_explicit(&seen, i, memory_order_release);
    }
    return NULL;
}

int main(void) {
    cpu_set_t available;
    if (sched_getaffinity(0, sizeof available, &available) < 0) {
        perror("sched_getaffinity");
        return 1;
    }
    int first = -1;
    consumer_cpu = -1;
    for (int i = 0; i < CPU_SETSIZE; ++i) {
        if (!CPU_ISSET(i, &available)) continue;
        if (first < 0) first = i;
        else { consumer_cpu = i; break; }
    }
    if (consumer_cpu < 0) {
        fputs("Two guest CPUs are required\n", stderr);
        return 1;
    }

    pthread_t reader;
    int error = pthread_create(&reader, NULL, consume, NULL);
    if (error) {
        fprintf(stderr, "Cannot start reader: %s\n", strerror(error));
        return 1;
    }
    pin(first);
    for (unsigned i = 1; i <= rounds; ++i) {
        wait_for(&seen, i - 1);
        payload = message(i);
        atomic_store_explicit(&ready, i, memory_order_release);
        atomic_fetch_add_explicit(&count, 1, memory_order_relaxed);
    }
    error = pthread_join(reader, NULL);
    if (error) {
        fprintf(stderr, "Cannot join reader: %s\n", strerror(error));
        return 1;
    }
    unsigned total = atomic_load(&count);
    printf("%u messages, %u increments\n", rounds, total);
    return total != 2 * rounds;
}
