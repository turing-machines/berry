# Native crash investigation

Status on 2026-10-11: **unresolved; no repair or stability claim**. Original
Node and Python cores show the same address discrepancy. A passing retry cannot
replace these failures. Evidence is in `artifacts/native-runtime-2026-10-11/`.
The user subsequently required continuation **without reboot**; offline checks
and activation of a different WSL kernel remain deferred.

Crash retention changed by explicit user instruction on 2026-10-12: delete
memory dumps instead of compressing them. Automatic storage maintenance now
removes Windows WSL dumps and old compressed copies after five minutes, without
reading or compressing their contents. Two retained Linux ELF cores were also
removed. Earlier compression receipts and the textual analysis below remain as
historical evidence; referenced raw/core/archive files are no longer available.
This supersedes earlier raw-dump retention instructions, not the unresolved crash
finding. See `artifacts/storage-deletion-2026-10-12/` and `storage-files.ts`.

## Confirmed observations

The original `tests/packages.test.ts` process failed during the frozen full
qualification with 2,209 passing tests. Its instruction was
`mov %r10,0xa0(%r13)`, with `r13 = 0xe0ed080`. Its expected write address was
`0xe0ed120`, inside a read/write mapping. The original signal reported
`0x4000e0ed120`, outside the process's mappings. XOR is `0x40000000000` (bit 42).

A separate Python 3.10 process failed in libc's small-copy implementation while
decoding JSON. The instruction was `mov %ecx,-0x4(%rdi,%rdx,1)`;
`rdi = 0x7961eeb09b20` and `rdx = 4`. The expected address `0x7961eeb09b20`
was inside a read/write mapping, but the kernel reported `0x7d61eeb09b20`.
The XOR is the same bit 42. Python's original `SEGV_MAPERR` is retained directly
in the core and in the kernel log. It does not depend on V8, a JavaScript worker,
Berry's test runner, or an injected diagnostic signal handler.

The kernel log independently records Python's instruction bytes `89 4c 17 fc`,
RDI, RDX, RIP, RSP and fault address before `CaptureCrash` starts. Node's log
records `4d 89 95 a0 00 00 00` and the same R13/RIP/RSP as its core. These match
the disassembly; the discrepancy is not introduced solely by GDB or by writing
the core file. Executable file-backed pages are not assumed to be embedded in
the cores: their ELF `PT_LOAD` file size can be zero.

This is evidence of an inconsistency between the saved instruction/registers and
the reported fault address. It strongly points below the application runtime,
but does not distinguish hardware, firmware, the hypervisor, the guest kernel,
or corruption of the recorded exception context. It does not prove defective
RAM, a defective CPU, overheating, or one named processor erratum.

Previously retained Windows kernel dumps also show failures in scheduling,
page-table teardown and NTFS, but the inspected contexts do **not** establish
this same bit-42 signature. In particular, the NTFS general-protection exception's
`ffffffffffffffff` address is not an independently measured page-fault address.
Keep those incidents distinct; naming the current process `vmmemWSL` does not
identify the component that corrupted memory.

The installed Node 24.21.0 and diagnostic Node 26.11.1 binaries are byte-identical
to the binaries in their official archives; both archive hashes match the
official Node release manifests. The user reports stock CPU/RAM settings with
no manual overclock or undervolt. The observed host is a Lenovo 83NX with Core
Ultra 9 275HX, BIOS Q6CN79WW, microcode 0x121, Windows 26200.9457, WSL 2.6.3.0
and WSL kernel 6.6.87.2-1. No WHEA records were found in the inspected seven-day
window; absence of those events does not exclude hardware failure.

## Why the Node core initially hid the address

[Node's unhandled Wasm trap path](https://github.com/nodejs/node/blob/v24.21.0/src/node.cc)
restores the default handler and raises the signal again. Consequently its core
has `SI_TKILL`, which is not the original memory-fault address. This is not evidence
that an external process killed Node.

[`native-core.py`](native-core.py) is a read-only GDB command file. It searches a
bounded stack region for a saved context matching **all 17 general registers**,
then validates the Linux x86-64 signal, trap and CR2 fields. In the packages core
the original context has trap 14, page-fault error 6, and identical `si_addr`/CR2.
Layout references: Linux's [signal frame](https://github.com/torvalds/linux/blob/v6.6/arch/x86/include/asm/sigframe.h),
[signal context](https://github.com/torvalds/linux/blob/v6.6/arch/x86/include/uapi/asm/sigcontext.h)
and [ucontext](https://github.com/torvalds/linux/blob/v6.6/include/uapi/asm-generic/ucontext.h).
The script prints registers and instructions, never application strings or whole
stack contents. Original core files can contain private data and stay local.

Two additional original Node contexts have the same fully matched signal-frame
signature, including an earlier `addl` instruction rather than the adjacent
`mov` instructions. Four confirmed cases are:

| Core case | Calculated address | Original fault address | XOR |
| --- | --- | --- | --- |
| Packages test | `0xe0ed120` | `0x4000e0ed120` | `0x40000000000` |
| Python JSON/libc | `0x7961eeb09b20` | `0x7d61eeb09b20` | `0x40000000000` |
| Routing process | `0x39a3c128` | `0x40039a3c128` | `0x40000000000` |
| Earlier Node process | `0x45921240` | `0x40045921240` | `0x40000000000` |

Two other inspected Node cores lack the required readable stack region; their
original fault addresses could not be recovered. They are not counted as matches.
An initial reader failure on one of these cores is retained separately; the
reader now reports unavailable stack evidence while retaining readable registers.

Use the matching executable and retain the output:

```sh
npm run workload -- gdb -nx -nh -batch -iex 'set auto-load off' \
  -ex 'source evals/host/native-core.py' /path/to/node /path/to/core
```

Read-only ELF program-header observations are retained separately; their
`PT_LOAD` ranges confirm the expected addresses were writable and the reported
addresses were not mapped. Do not infer write permissions merely from GDB being
able to read a core address.

## Bounded witnesses

[`native-runtime.mjs`](native-runtime.mjs) exercises only standard Node APIs:
dynamic data-URL imports, UTF-8 encoding and `util.types.isPromise`. It imports
no Berry code, third-party addon, worker or diagnostic signal handler. The round
count is bounded; each round performs 1,000 encodes. A completed run establishes
only that finite observation, not that intermittent native faults are repaired.

This investigation completed 10,000,000 encodes each on Linux Node 24.21.0,
Linux Node 26.11.1 and a separate Windows Node 24.21.0 process. All completed
normally. The C witness completed 50,000,000 loop iterations, also normally.
Linux runs used the shared workload guard; the Windows child additionally used
the existing private Job and common Windows CPU budget. No new fault was captured.
The two GDB live commands returned 1 only because subsequent register queries
ran after their targets had already exited normally; keep those debugger errors
distinct from the observed target exit code 0.

```sh
npm run workload -- timeout --signal=TERM --kill-after=5s 40s \
  node evals/host/native-runtime.mjs 10000
```

[`native-store.c`](native-store.c) is a bounded x86-64 witness for the store forms
seen in the cores. It uses one owned allocation, one thread and no signal handler
or JIT. Build to an artifact directory and run under the same workload guard:

```sh
npm run workload -- sh -c 'gcc -O2 -Wall -Wextra -Werror -g \
  evals/host/native-store.c -o artifacts/native-runtime-2026-10-11/native-store && \
  timeout --signal=TERM --kill-after=2s 15s artifacts/native-runtime-2026-10-11/native-store'
```

Do not loop the root suite until it passes, inject a handler that changes V8's
trap behavior, or silently retry a crashed production operation. Earlier probes
with the third-party `segfault-handler` addon are retained as historical evidence;
they are not equivalent to unmodified-runtime reproduction.

## Remaining discrimination and repair

There is no established Berry source correction for this signature. A fresh
first-chance capture and comparison outside this WSL environment can narrow the
fault further. Firmware/kernel changes and hardware diagnostics require a
controlled comparison; changing several layers together loses that evidence.

The installed BIOS matches Lenovo's currently published
[Q6CN79WW release](https://support.lenovo.com/gb/en/downloads/ds575556).
Intel's [processor errata](https://edc.intel.com/content/www/us/en/design/products/platforms/details/arrow-lake-s/core-ultra-200s-series-processors-specification-update/errata-details/)
include incorrect data around core sleep transitions and virtualization issues,
but no exact match has been established for these dumps. The published
[microcode release notes](https://github.com/intel/Intel-Linux-Processor-Microcode-Data-Files/blob/main/releasenote.md)
list a newer ARL-S/HX revision; that fact does not establish a Lenovo-supported
deployment path or a fix for this fault. WSL's
[newer release](https://github.com/microsoft/WSL/releases/tag/3.0.1) also does not
identify this exact failure in its published changes.

An offline memory/CPU diagnostic or WSL/kernel activation interrupts current
work and must be scheduled explicitly. Preserve accepted work and original crash
evidence; do not restart the user's WSL, Windows or Berry merely to obtain a
different test outcome. This investigation has not changed firmware, kernel,
Node selection, workload limits, the installed desktop or accepted conversations.

The concrete next offline check is available without downloading software:
`C:\Windows\System32\MdSched.exe` and the UEFI memory diagnostic
`C:\Windows\Boot\EFI\memtest.efi` were observed locally. At an explicitly agreed
maintenance window, save active work, run Windows Memory Diagnostic and select
its Extended test, then retain the `Microsoft-Windows-MemoryDiagnostics-Results`
events after returning to Windows. This is a diagnostic, not a repair, and a clean
memory result does not rule out a CPU/firmware/hypervisor fault. Microsoft's
[instructions](https://support.microsoft.com/en-us/windows/experience/performance-optimization/how-to-fix-error-0xa-irql-not-less-or-equal)
describe the restart and test selection. For an independent CPU test, Lenovo's
[UEFI diagnostic procedure](https://support.lenovo.com/ee/en/solutions/YTV104507)
also requires leaving the running OS. Neither diagnostic has been scheduled or
started by this investigation.
