import Foundation
import Darwin

struct ObservationFailure: Error {}

do {
    // proc_listallpids returns a bounded current PID set. This is observation,
    // never authority to signal a process or a cryptographic code identity.
    alarm(3)
    let maximum = 65536
    var pids = [pid_t](repeating: 0, count: maximum)
    let count = pids.withUnsafeMutableBytes { buffer in
        proc_listallpids(buffer.baseAddress!, Int32(buffer.count))
    }
    guard count > 0 && Int(count) < maximum else { throw ObservationFailure() }
    var output = Data("berry-macos-processes-v1\0".utf8)
    for pid in pids.prefix(Int(count)) where pid > 0 {
        var path = [CChar](repeating: 0, count: Int(berry_process_path_capacity()))
        errno = 0
        let length = path.withUnsafeMutableBytes { buffer in
            proc_pidpath(pid, buffer.baseAddress!, UInt32(buffer.count))
        }
        if length == 0 && errno == ESRCH { continue }
        guard length >= 0 && Int(length) < path.count && path[Int(length)] == 0 else { throw ObservationFailure() }
        output.append(contentsOf: String(pid).utf8)
        output.append(0)
        // A live/possibly live PID whose path is unavailable remains an empty
        // observation. It cannot be mistaken for a confirmed terminated owner.
        if length > 0 {
            output.append(contentsOf: path.prefix(Int(length)).map { UInt8(bitPattern: $0) })
        }
        output.append(0)
        guard output.count <= 8 * 1024 * 1024 else { throw ObservationFailure() }
    }
    try FileHandle.standardOutput.write(contentsOf: output)
} catch {
    fputs("macOS process observation is incomplete\n", stderr)
    exit(1)
}
