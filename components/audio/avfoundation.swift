import Foundation
import AVFoundation
import AudioToolbox
import CryptoKit
import IOKit
import Darwin

struct NativeFailure: Error {
    let message: String
}

func require(_ condition: Bool, _ message: String) throws {
    if !condition { throw NativeFailure(message: message) }
}

func line(_ maximum: Int) throws -> String {
    var bytes = [UInt8]()
    while bytes.count <= maximum {
        var byte: UInt8 = 0
        let count = Darwin.read(STDIN_FILENO, &byte, 1)
        if count == 0 { break }
        if count < 0 {
            if errno == EINTR { continue }
            throw NativeFailure(message: "Audio control input failed")
        }
        if byte == 10 { break }
        bytes.append(byte)
    }
    try require(bytes.count <= maximum, "Audio control input exceeds its bound")
    guard let value = String(bytes: bytes, encoding: .utf8) else { throw NativeFailure(message: "Audio control input is not UTF-8") }
    return value
}

func encoded(_ value: [String: Any]) throws -> Data {
    var bytes = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
    try require(bytes.count <= 2 * 1024 * 1024, "Audio reply exceeds its byte bound")
    bytes.append(10)
    return bytes
}

func hostScope() throws -> String {
    let service = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOPlatformExpertDevice"))
    try require(service != 0, "macOS host identity is unavailable")
    defer { IOObjectRelease(service) }
    guard let property = IORegistryEntryCreateCFProperty(service, "IOPlatformUUID" as CFString, kCFAllocatorDefault, 0),
          let uuid = property.takeRetainedValue() as? String, UUID(uuidString: uuid) != nil else {
        throw NativeFailure(message: "macOS platform UUID is unavailable")
    }
    let identity = "avfoundation-audio-v1\n" + uuid.lowercased() + "\n" + String(geteuid())
    return SHA256.hash(data: Data(identity.utf8)).map { String(format: "%02x", $0) }.joined()
}

func inputs() throws -> [AVCaptureDevice] {
    let types: [AVCaptureDevice.DeviceType]
    if #available(macOS 14.0, *) { types = [.microphone, .external] }
    else { types = [.builtInMicrophone, .externalUnknown] }
    let devices = AVCaptureDevice.DiscoverySession(deviceTypes: types, mediaType: .audio, position: .unspecified).devices
    try require(devices.count <= 128, "macOS input discovery exceeds its device bound")
    try require(Set(devices.map { $0.uniqueID }).count == devices.count, "macOS input discovery returned duplicate endpoints")
    for device in devices {
        try require(!device.uniqueID.isEmpty && device.uniqueID.utf8.count <= 2048 && !device.localizedName.isEmpty
            && device.localizedName.utf8.count <= 512, "macOS input description exceeds its bound")
    }
    return devices
}

// The acquisition/delegate queue never waits on stdout. Two pending frames,
// one writer frame and one terminal frame are the complete output allowance.
final class RecordingOutput {
    private let condition = NSCondition()
    private var frames = [Data]()
    private var terminal: Data?
    private var failed = false
    private let finished = DispatchSemaphore(value: 0)

    init() {
        Thread.detachNewThread { [self] in
            defer { finished.signal() }
            while true {
                condition.lock()
                while frames.isEmpty && terminal == nil && !failed { condition.wait() }
                if failed {
                    condition.unlock()
                    return
                }
                let last = frames.isEmpty
                let bytes = last ? terminal! : frames.removeFirst()
                condition.unlock()
                do { try FileHandle.standardOutput.write(contentsOf: bytes) }
                catch {
                    condition.lock()
                    failed = true
                    condition.unlock()
                    return
                }
                if last { return }
            }
        }
    }
    func publish(_ value: [String: Any]) throws {
        let bytes = try encoded(value)
        condition.lock()
        defer { condition.unlock() }
        try require(!failed && terminal == nil && frames.count < 2, "Native recording output queue is full or unavailable")
        frames.append(bytes)
        condition.signal()
    }
    func finish(_ value: [String: Any]) throws {
        let bytes = try encoded(value)
        condition.lock()
        terminal = bytes
        condition.signal()
        condition.unlock()
        try require(finished.wait(timeout: .now() + 3) == .success, "Native recording output did not finish")
        condition.lock()
        let fault = failed
        condition.unlock()
        try require(!fault, "Native recording output failed")
    }
}

final class Capture: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate {
    let scope: String
    let endpoint: String
    let maximum: Int
    let segmentSamples: Int
    let publish: (([String: Any]) throws -> Void)?
    var name: String
    private let lock = NSLock()
    private var stopped = false
    private var failure: String?
    private var invalidated = false
    private var total = 0
    private var offset = 0
    private var sequence = 0
    private var bytes = Data()
    private var packets = [[String: Any]]()
    private var scale: CMTimeScale?
    private var epoch: CMTimeEpoch?
    private var nextTime: CMTime?
    private var discarded = 0

    init(scope: String, endpoint: String, maximum: Int, segmentSamples: Int, publish: (([String: Any]) throws -> Void)?) {
        self.scope = scope
        self.endpoint = endpoint
        self.maximum = maximum
        self.segmentSamples = segmentSamples
        self.publish = publish
        self.name = endpoint
    }
    func stop(_ reason: String? = nil, invalid: Bool = false) {
        lock.lock()
        defer { lock.unlock() }
        stopped = true
        if let reason = reason { failure = failure ?? String(reason.prefix(1024)) }
        invalidated = invalidated || invalid
    }
    var shouldStop: Bool {
        lock.lock()
        defer { lock.unlock() }
        return stopped || total >= maximum
    }
    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        do { try accept(sampleBuffer) }
        catch { stop((error as? NativeFailure)?.message ?? "macOS PCM delivery failed", invalid: true) }
    }
    // Synthetic native witnesses enter this same validation and framing path.
    func accept(_ buffer: CMSampleBuffer) throws {
        lock.lock()
        defer { lock.unlock() }
        let count = CMSampleBufferGetNumSamples(buffer)
        try require(count > 0 && count <= 16000, "macOS input packet exceeds one second")
        if stopped || total >= maximum {
            discarded += count
            return
        }
        guard let description = CMSampleBufferGetFormatDescription(buffer),
              let format = CMAudioFormatDescriptionGetStreamBasicDescription(description),
              let block = CMSampleBufferGetDataBuffer(buffer) else { throw NativeFailure(message: "macOS input has no PCM description or bytes") }
        let flags = format.pointee.mFormatFlags
        try require(format.pointee.mFormatID == kAudioFormatLinearPCM && format.pointee.mSampleRate == 16000
            && format.pointee.mChannelsPerFrame == 1 && format.pointee.mBitsPerChannel == 16
            && format.pointee.mBytesPerFrame == 2 && format.pointee.mBytesPerPacket == 2 && format.pointee.mFramesPerPacket == 1
            && flags & kAudioFormatFlagIsSignedInteger != 0 && flags & (kAudioFormatFlagIsFloat | kAudioFormatFlagIsBigEndian | kAudioFormatFlagIsNonInterleaved) == 0,
            "macOS delivered a format outside PCM16 little-endian mono 16000 Hz")
        try require(CMBlockBufferGetDataLength(block) == count * 2, "macOS PCM length contradicts its sample count")
        let time = CMSampleBufferGetPresentationTimeStamp(buffer)
        let valid = time.isValid && !time.isIndefinite && time.value >= 0 && time.timescale > 0
        if valid {
            try require(scale == nil || scale == time.timescale && epoch == time.epoch, "macOS capture timestamp clock changed")
            scale = time.timescale
            epoch = time.epoch
        }
        let gap = nextTime.map { previous in
            !valid || abs(CMTimeGetSeconds(CMTimeSubtract(time, previous))) > 1.0 / 16000
        } ?? false
        nextTime = valid ? CMTimeAdd(time, CMTime(value: Int64(count), timescale: 16000)) : nil
        let retained = min(count, maximum - total)
        var data = Data(count: retained * 2)
        let status = data.withUnsafeMutableBytes { pointer in
            CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: retained * 2, destination: pointer.baseAddress!)
        }
        try require(status == noErr, "macOS PCM copy failed")
        try require(packets.count < 4096 && bytes.count + data.count <= 480000, "macOS audio segment exceeds its bound")
        packets.append(["offset": bytes.count / 2, "samples": retained, "position": String(total),
            "timestamp": valid ? String(time.value) : "0", "timestampValid": valid, "discontinuity": gap,
            "silent": data.allSatisfy { $0 == 0 }])
        bytes.append(data)
        total += retained
        discarded += count - retained
        if segmentSamples > 0 && bytes.count / 2 >= segmentSamples && total < maximum {
            let value = result(started: true, stop: "unknown", drain: "unknown", reason: "Recording continues", complete: false)
            try publish!(["kind": "segment", "sequence": sequence, "offset": offset, "value": value])
            offset += bytes.count / 2
            sequence += 1
            bytes.removeAll(keepingCapacity: true)
            packets.removeAll(keepingCapacity: true)
        }
    }
    private func result(started: Bool, stop: String, drain: String, reason: String, complete: Bool) -> [String: Any] {
        return ["scope": scope, "endpoint": endpoint, "name": name, "status": !started ? "refused" : complete ? "complete" : "partial",
            "reason": String(reason.prefix(1024)), "stop": stop, "drain": drain, "invalidated": invalidated,
            "discardedTailSamples": discarded, "samples": bytes.count / 2, "pcm16": bytes.base64EncodedString(), "packets": packets,
            "bufferSamples": 16000,
            "conversion": "AVFoundation decoded PCM16 little-endian mono 16000 Hz; each delivered format is validated",
            "clocks": ["offset": "Retained PCM sample offset at 16000 Hz",
                "position": "Delivered decoded PCM sample count at 16000 Hz; not a hardware frame observation",
                "timestamp": "CoreMedia presentation ticks; timescale \(scale ?? 0), epoch \(epoch ?? 0). Missing/invalid timestamps are flagged. Silence is measured PCM zero; discontinuity detects timestamp gaps only."]]
    }
    func finish(started: Bool, confirmed: Bool) -> [String: Any] {
        lock.lock()
        defer { lock.unlock() }
        let complete = started && confirmed && total == maximum && failure == nil
        let value = result(started: started, stop: !started ? "not-started" : confirmed ? "confirmed" : "unknown",
            drain: !started ? "not-started" : confirmed ? "confirmed" : "unknown",
            reason: failure ?? (complete ? "Requested PCM retained; capture stopped and delivered callback queue drained" : "Original capture stopped before the requested PCM interval completed"), complete: complete)
        return segmentSamples > 0 ? ["kind": "end", "sequence": sequence, "offset": offset, "value": value] : value
    }
}

func acquire(_ capture: Capture, deadline: UInt64) -> [String: Any] {
    let session = AVCaptureSession(), output = AVCaptureAudioDataOutput()
    let queue = DispatchQueue(label: "ai.strawberry.berry.audio.capture")
    var started = false
    var observations = [NSObjectProtocol]()
    defer { for observation in observations { NotificationCenter.default.removeObserver(observation) } }
    do {
        guard let device = try inputs().first(where: { $0.uniqueID == capture.endpoint && $0.isConnected }) else {
            capture.stop("Selected logical macOS input disappeared", invalid: true)
            throw NativeFailure(message: "Selected logical macOS input is absent; no default or replacement was opened")
        }
        capture.name = device.localizedName
        if AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined {
            let permission = DispatchSemaphore(value: 0)
            AVCaptureDevice.requestAccess(for: .audio) { _ in permission.signal() }
            try require(permission.wait(timeout: .now() + 5) == .success, "macOS microphone consent is pending; capture was not started")
        }
        try require(AVCaptureDevice.authorizationStatus(for: .audio) == .authorized, "macOS microphone access is denied or restricted")
        try require(!capture.shouldStop, "Capture was cancelled before opening")
        let input = try AVCaptureDeviceInput(device: device)
        output.audioSettings = [AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 16000, AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false, AVLinearPCMIsNonInterleaved: false]
        output.setSampleBufferDelegate(capture, queue: queue)
        session.beginConfiguration()
        guard session.canAddInput(input), session.canAddOutput(output) else {
            session.commitConfiguration()
            throw NativeFailure(message: "Selected macOS input cannot supply the admitted audio profile")
        }
        session.addInput(input)
        session.addOutput(output)
        session.commitConfiguration()
        observations.append(NotificationCenter.default.addObserver(forName: AVCaptureSession.runtimeErrorNotification, object: session, queue: nil) { _ in
            capture.stop("macOS capture session reported a native error", invalid: true)
        })
        observations.append(NotificationCenter.default.addObserver(forName: AVCaptureDevice.wasDisconnectedNotification, object: device, queue: nil) { _ in
            capture.stop("Selected macOS input disconnected", invalid: true)
        })
        // Stop/teardown runs on this owner thread, never inside a native callback.
        started = true
        session.startRunning()
        try require(session.isRunning, "macOS capture did not confirm startup")
        while !capture.shouldStop && DispatchTime.now().uptimeNanoseconds < deadline { usleep(10000) }
    } catch {
        capture.stop((error as? NativeFailure)?.message ?? "macOS capture setup failed")
    }
    if started { session.stopRunning() }
    // stopRunning is synchronous. Join the serial delivered callback queue after
    // stop, including callbacks which observed cancellation and counted tail.
    queue.sync {}
    output.setSampleBufferDelegate(nil, queue: nil)
    return capture.finish(started: started, confirmed: !session.isRunning)
}

func syntheticBuffer(_ count: Int, at: Int64 = 0, rate: Double = 16000) throws -> CMSampleBuffer {
    var format = AudioStreamBasicDescription(mSampleRate: rate, mFormatID: kAudioFormatLinearPCM,
        mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked, mBytesPerPacket: 2,
        mFramesPerPacket: 1, mBytesPerFrame: 2, mChannelsPerFrame: 1, mBitsPerChannel: 16, mReserved: 0)
    var description: CMAudioFormatDescription?
    try require(CMAudioFormatDescriptionCreate(allocator: kCFAllocatorDefault, asbd: &format, layoutSize: 0,
        layout: nil, magicCookieSize: 0, magicCookie: nil, extensions: nil, formatDescriptionOut: &description) == noErr,
        "Synthetic PCM description failed")
    var block: CMBlockBuffer?
    try require(CMBlockBufferCreateWithMemoryBlock(allocator: kCFAllocatorDefault, memoryBlock: nil,
        blockLength: count * 2, blockAllocator: kCFAllocatorDefault, customBlockSource: nil, offsetToData: 0,
        dataLength: count * 2, flags: 0, blockBufferOut: &block) == noErr, "Synthetic PCM allocation failed")
    let samples = [Int16](repeating: 42, count: count)
    let copied = samples.withUnsafeBytes { pointer in
        CMBlockBufferReplaceDataBytes(with: pointer.baseAddress!, blockBuffer: block!, offsetIntoDestination: 0, dataLength: count * 2)
    }
    try require(copied == noErr, "Synthetic PCM copy failed")
    var timing = CMSampleTimingInfo(duration: CMTime(value: 1, timescale: 16000),
        presentationTimeStamp: CMTime(value: at, timescale: 16000), decodeTimeStamp: .invalid)
    var size = 2
    var buffer: CMSampleBuffer?
    try require(CMSampleBufferCreateReady(allocator: kCFAllocatorDefault, dataBuffer: block, formatDescription: description,
        sampleCount: count, sampleTimingEntryCount: 1, sampleTimingArray: &timing, sampleSizeEntryCount: 1,
        sampleSizeArray: &size, sampleBufferOut: &buffer) == noErr, "Synthetic sample buffer failed")
    return buffer!
}

func selfTest(_ scope: String) throws -> [String: Any] {
    let finite = Capture(scope: scope, endpoint: "synthetic", maximum: 1000, segmentSamples: 0, publish: nil)
    try finite.accept(syntheticBuffer(1024))
    let result = finite.finish(started: true, confirmed: true)
    try require(result["status"] as? String == "complete" && result["samples"] as? Int == 1000
        && result["discardedTailSamples"] as? Int == 24, "Finite native framing failed")
    let cancelled = Capture(scope: scope, endpoint: "synthetic", maximum: 1000, segmentSamples: 0, publish: nil)
    cancelled.stop()
    try cancelled.accept(syntheticBuffer(1024))
    let stopped = cancelled.finish(started: true, confirmed: true)
    try require(stopped["status"] as? String == "partial" && stopped["samples"] as? Int == 0, "Native cancellation framing failed")
    let wrong = Capture(scope: scope, endpoint: "synthetic", maximum: 1000, segmentSamples: 0, publish: nil)
    var rejected = false
    do { try wrong.accept(syntheticBuffer(1024, rate: 48000)) } catch { rejected = true }
    try require(rejected, "Native format validation did not reject another sample rate")
    var frames = [[String: Any]]()
    let recording = Capture(scope: scope, endpoint: "synthetic", maximum: 48000, segmentSamples: 16000, publish: { frame in
        try require(frames.count < 2, "Synthetic recording frame bound failed")
        frames.append(frame)
    })
    for index in 0..<6 { try recording.accept(syntheticBuffer(8000, at: Int64(index * 8000))) }
    frames.append(recording.finish(started: true, confirmed: true))
    try require(frames.count == 3 && frames[2]["sequence"] as? Int == 2 && frames[2]["offset"] as? Int == 32000,
        "Native recording sequence failed")
    let ending = frames[2]["value"] as? [String: Any]
    try require(ending?["status"] as? String == "complete" && ending?["samples"] as? Int == 16000, "Native recording completion failed")
    return ["selfTest": true, "finite": result, "cancelled": stopped, "recording": frames, "invalidFormatRefused": rejected]
}

do {
    let scope = try hostScope()
    if CommandLine.arguments.dropFirst().first == "scope" {
        print(scope)
        exit(0)
    }
    if CommandLine.arguments.dropFirst().first == "self-test" {
        try FileHandle.standardOutput.write(contentsOf: encoded(selfTest(scope)))
        exit(0)
    }
    let request = try JSONSerialization.jsonObject(with: Data(try line(16384).utf8)) as? [String: Any]
    guard let request = request, request["scope"] as? String == scope, let operation = request["operation"] as? String else {
        throw NativeFailure(message: "Audio request requires the original host scope")
    }
    if operation == "sources" {
        let sources = try inputs().map { ["endpoint": $0.uniqueID, "name": $0.localizedName] }
        try FileHandle.standardOutput.write(contentsOf: encoded(["scope": scope, "sources": sources, "complete": true]))
        exit(0)
    }
    guard let endpoint = request["endpoint"] as? String, !endpoint.isEmpty, endpoint.utf8.count <= 2048,
          let maximum = request["samples"] as? Int, maximum >= 1, ["capture", "record"].contains(operation) else {
        throw NativeFailure(message: "Invalid macOS capture request")
    }
    let segment = operation == "record" ? request["segmentSamples"] as? Int ?? 0 : 0
    try require(operation == "capture" ? maximum <= 240000 : maximum <= 57600000 && segment >= 16000 && segment <= 224000,
        "macOS capture exceeds its sample or segment bound")
    let seconds = Double(maximum) / 16000
    let deadline = DispatchTime.now().uptimeNanoseconds + UInt64((seconds + 3) * 1_000_000_000)
    // Terminal bounds also cover synchronous native setup/teardown and a blocked
    // writer. Missing terminal output remains uncertain at the host boundary.
    alarm(UInt32(ceil(seconds)) + 5)
    let output = operation == "record" ? RecordingOutput() : nil
    let capture = Capture(scope: scope, endpoint: endpoint, maximum: maximum, segmentSamples: segment,
        publish: output.map { writer in { value in try writer.publish(value) } })
    Thread.detachNewThread {
        while let value = try? line(32), !value.isEmpty {
            if value == "stop" {
                capture.stop()
                return
            }
            capture.stop("Invalid recording control input")
            return
        }
        capture.stop()
    }
    let result = acquire(capture, deadline: deadline)
    if let output = output { try output.finish(result) }
    else { try FileHandle.standardOutput.write(contentsOf: encoded(result)) }
} catch {
    // Diagnostics never include endpoint data, native exception text or secrets.
    fputs("macOS audio helper failed to produce a confirmed reply\n", stderr)
    exit(1)
}
