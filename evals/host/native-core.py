"""Read-only x86-64 Linux core evidence; load with GDB's `source` command.

Node re-raises unhandled SIGSEGV, replacing the core's siginfo with SI_TKILL.
Recover an earlier signal frame only when all 17 saved general registers match
the terminal context. Print no stack contents, strings, or application data.
"""
import json
import struct

import gdb

register_names = (
    "r8", "r9", "r10", "r11", "r12", "r13", "r14", "r15", "rdi",
    "rsi", "rbp", "rbx", "rdx", "rax", "rcx", "rsp", "rip",
)
if gdb.selected_frame().architecture().name() != "i386:x86-64":
    raise gdb.GdbError("This signal-frame reader requires an x86-64 Linux core")
registers = {name: int(gdb.parse_and_eval("$" + name)) for name in register_names}
inferior = gdb.selected_inferior()
signal = gdb.parse_and_eval("$_siginfo")
terminal_code = int(signal["si_code"])
sp = registers["rsp"]
lower = sp - 16384
# Direct kernel faults already retain the original address; only a re-raised
# signal needs the bounded search through an earlier handler's saved context.
stack = b""
read_error = None
if terminal_code == -6:
    # A core can retain only the top of a stack mapping. Preserve the registers
    # even when an older or incomplete dump cannot support frame recovery.
    for size in (16384, 12288, 8192, 4096, 2048, 1024):
        lower = sp - size
        try:
            stack = bytes(inferior.read_memory(lower, size))
            break
        except gdb.MemoryError as error:
            read_error = str(error)
saved_registers = struct.pack("<17Q", *registers.values())
frames = []
position = stack.find(saved_registers)
while position >= 0:
    # Linux x86-64: ucontext's gregset follows flags, link and stack (40 bytes).
    # siginfo follows the 304-byte kernel ucontext, including its 8-byte sigset.
    info = position - 40 + 304
    if position >= 40 and info + 128 <= len(stack):
        signo, error, code = struct.unpack_from("<iii", stack, info)
        address = struct.unpack_from("<Q", stack, info + 16)[0]
        fault = struct.unpack_from("<Q", stack, position + 22 * 8)[0]
        trap = struct.unpack_from("<Q", stack, position + 20 * 8)[0]
        page_error = struct.unpack_from("<Q", stack, position + 19 * 8)[0]
        if signo == 11 and error == 0 and code in (1, 2) and trap == 14 and address == fault:
            frames.append({"ucontext": hex(lower + position - 40), "signo": signo,
                           "code": code, "address": hex(address), "cr2": hex(fault),
                           "trap": trap, "pageError": page_error,
                           "matchingRegisters": len(register_names)})
    position = stack.find(saved_registers, position + 1)
record = {"registers": {name: hex(value) for name, value in registers.items()},
          "terminalSignalCode": terminal_code, "matchedSignalFrames": frames,
          "signalFrameSearchBytes": len(stack)}
if read_error:
    record["signalFrameSearchReadError"] = read_error
instruction = gdb.selected_frame().architecture().disassemble(registers["rip"], count=1)[0]
record["instruction"] = instruction["asm"]
record["instructionBytes"] = bytes(inferior.read_memory(
    registers["rip"], instruction["length"])).hex()
if terminal_code in (1, 2):
    record["terminalFaultAddress"] = str(signal["_sifields"]["_sigfault"]["si_addr"])
print("NATIVE_CORE " + json.dumps(record, sort_keys=True))
gdb.execute("x/4i $pc")
