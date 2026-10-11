// Bounded x86-64 Linux witness for the store instructions found in Node cores.
// One owned page, one thread, no JIT or language runtime, no signal handler.
// Compile with gcc -O2 -Wall -Wextra -Werror and run through the workload guard.
#define _POSIX_C_SOURCE 200809L
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>

__attribute__((noinline)) static void stores(void *page) {
    __asm__ volatile(
        "push %%r13\n\t"
        "mov %[page], %%r13\n\t"
        "mov $100000, %%ecx\n\t"
        "1:\n\t"
        "mov %%rax, 0xa0(%%r13)\n\t"
        "mov %%rbp, 0xa8(%%r13)\n\t"
        "addl $1, 0x1c0(%%r13)\n\t"
        "subl $1, 0x1c0(%%r13)\n\t"
        "dec %%ecx\n\t"
        "jnz 1b\n\t"
        "pop %%r13\n\t"
        : : [page] "D" (page), "a" (UINT64_C(0x123456789abcdef))
        : "rcx", "memory", "cc");
}

int main(void) {
    void *page = calloc(1, 4096);
    if (!page) return 2;
    printf("native-store start page=%p batches=500 storesPerBatch=100000\n", page);
    fflush(stdout);
    const struct timespec delay = {.tv_nsec = 1000000};
    for (unsigned batch = 0; batch < 500; batch++) {
        stores(page);
        if (*(uint32_t *)((char *)page + 0x1c0) != 0 ||
            *(uint64_t *)((char *)page + 0xa0) != UINT64_C(0x123456789abcdef)) {
            fputs("native-store mismatch\n", stderr);
            free(page);
            return 1;
        }
        nanosleep(&delay, NULL);
    }
    free(page);
    puts("native-store complete");
    return 0;
}
