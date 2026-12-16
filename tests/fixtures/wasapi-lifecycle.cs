// Controlled COM replies exercise the shipped finite algorithm. No audio device
// is enumerated or opened. The fake implements the native interfaces directly.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Threading;

internal static class AudioLifecycleTest {
    sealed class BlockedWriter : System.IO.TextWriter {
        internal readonly ManualResetEvent Entered = new ManualResetEvent(false), Released = new ManualResetEvent(false);
        internal int Writes;
        public override System.Text.Encoding Encoding { get { return System.Text.Encoding.UTF8; } }
        public override void WriteLine(string value) { Entered.Set(); if (!Released.WaitOne(5000)) throw new Exception("Controlled writer timed out"); Writes++; }
    }
    sealed class Native : AudioProgram.IMMDeviceEnumerator, AudioProgram.IMMDevice,
        AudioProgram.IPropertyStore, AudioProgram.IAudioClient, AudioProgram.IAudioCaptureClient, IDisposable {
        internal readonly string Mode;
        internal int Starts, Stops, Reads, Releases, Selections;
        bool stopped;
        readonly IntPtr bytes = Marshal.AllocHGlobal(640);
        internal Native(string mode) { Mode = mode; Marshal.Copy(new byte[640], 0, bytes, 640); }
        public void Dispose() { Marshal.FreeHGlobal(bytes); }
        public int GetDevice(string id, out AudioProgram.IMMDevice device) { Selections++; device = this; return 0; }
        public int EnumAudioEndpoints(int flow, uint state, out AudioProgram.IMMDeviceCollection devices) { throw new Exception("Unexpected enumeration"); }
        public int GetDefaultAudioEndpoint(int flow, int role, out AudioProgram.IMMDevice device) { throw new Exception("Unexpected default replacement"); }
        public int RegisterEndpointNotificationCallback(IntPtr callback) { throw new Exception("Unexpected watch"); }
        public int UnregisterEndpointNotificationCallback(IntPtr callback) { throw new Exception("Unexpected watch"); }
        public int Activate(ref Guid iid, uint context, IntPtr parameters, out object value) { value = this; return 0; }
        public int OpenPropertyStore(uint access, out AudioProgram.IPropertyStore properties) { properties = this; return 0; }
        public int GetId(out string id) { id = "controlled"; return 0; }
        public int GetState(out uint state) { state = Mode == "inactive" ? 4u : 1u; return 0; }
        public int GetCount(out uint count) { count = 0; return 0; }
        public int GetAt(uint index, out AudioProgram.PropertyKey key) { throw new Exception("Unexpected property access"); }
        public int GetValue(ref AudioProgram.PropertyKey key, out AudioProgram.PropVariant value) { value = new AudioProgram.PropVariant(); return 0; }
        public int SetValue(ref AudioProgram.PropertyKey key, ref AudioProgram.PropVariant value) { throw new Exception("Unexpected property mutation"); }
        public int Commit() { throw new Exception("Unexpected property mutation"); }
        public int Initialize(int share, uint flags, long duration, long periodicity, ref AudioProgram.WaveFormat format, IntPtr session) {
            Require(share == 0 && format.channels == 1 && format.rate == 16000 && format.bits == 16, "Actual requested profile");
            return Mode == "denied" ? unchecked((int)0x80070005) : 0;
        }
        public int GetBufferSize(out uint frames) { frames = 320; return 0; }
        public int GetStreamLatency(out long latency) { throw new Exception("Unexpected latency request"); }
        public int GetCurrentPadding(out uint frames) { throw new Exception("Unexpected padding request"); }
        public int IsFormatSupported(int share, IntPtr format, out IntPtr closest) { throw new Exception("Unexpected negotiation"); }
        public int GetMixFormat(out IntPtr format) {
            format = Marshal.AllocCoTaskMem(Marshal.SizeOf(typeof(AudioProgram.WaveFormat)));
            Marshal.StructureToPtr(new AudioProgram.WaveFormat { rate = 48000, channels = 2, bits = 32 }, format, false); return 0;
        }
        public int GetDevicePeriod(out long normal, out long minimum) { throw new Exception("Unexpected timing request"); }
        public int Start() { Starts++; return Mode == "start" ? unchecked((int)0x80004005) : 0; }
        public int Stop() { Stops++; if (Mode == "stop") return unchecked((int)0x80004005); stopped = true; return 0; }
        public int Reset() { throw new Exception("Unexpected reset/replay"); }
        public int SetEventHandle(IntPtr handle) { throw new Exception("Unexpected event"); }
        public int GetService(ref Guid iid, out object value) { value = this; return 0; }
        public int GetNextPacketSize(out uint frames) {
            frames = stopped ? (Mode.StartsWith("tail") ? 320u : 0u) : Mode.StartsWith("record") ? 320u : 2u; return 0;
        }
        public int GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong position, out ulong qpc) {
            data = bytes; position = (ulong)(Reads * 2); qpc = 123456; flags = Mode == "flags" ? 7u : 0u;
            frames = Mode == "oversized" || Mode == "tail-size" && stopped ? 321u : stopped || Mode.StartsWith("record") ? 320u : 2u;
            Reads++;
            if (Mode == "invalidated" && Reads == 2) return unchecked((int)0x88890004);
            if (Mode == "flags") data = IntPtr.Zero;
            return 0;
        }
        public int ReleaseBuffer(uint frames) { Releases++; return Mode == "release" ? unchecked((int)0x80004005) : 0; }
    }
    static void Require(bool value, string message) { if (!value) throw new Exception(message); }
    static bool Is(Dictionary<string, object> value, string key, object expected) { return value[key].Equals(expected); }
    public static int Main() {
        var json = new JavaScriptSerializer(); var observations = new List<object>();
        foreach (var mode in new[] { "complete", "denied", "inactive", "start", "invalidated", "release", "stop", "oversized", "tail-size", "tail-bound", "flags" }) {
            using (var native = new Native(mode)) {
                var value = json.Deserialize<Dictionary<string, object>>(json.Serialize(AudioProgram.Capture("scope", "controlled", 3, native)));
                Require(native.Selections == 1 && native.Starts <= 1, mode + ": no reacquisition or replay");
                if (mode == "denied" || mode == "inactive") {
                    Require(Is(value, "status", "refused") && Is(value, "stop", "not-started") && native.Starts == 0, mode + ": refusal before start");
                    Require(Is(value, "invalidated", mode == "inactive"), mode + ": distinguish denial and invalidation");
                } else if (mode == "complete" || mode == "flags") {
                    Require(Is(value, "status", "complete") && Is(value, "samples", 3) && Is(value, "stop", "confirmed") && Is(value, "drain", "confirmed"), mode + ": complete evidence");
                    Require(Is(value, "discardedTailSamples", 1) && native.Releases == 2 && native.Stops == 1, mode + ": packet release and bounded prefix");
                    var packets = (System.Collections.ArrayList)value["packets"];
                    var packet = (Dictionary<string, object>)packets[0];
                    Require(Is(packet, "silent", mode == "flags") && Is(packet, "discontinuity", mode == "flags") && Is(packet, "timestampValid", mode != "flags"), mode + ": original flags");
                } else {
                    Require(Is(value, "status", "partial") && Is(value, "drain", "unknown"), mode + ": no invented completion");
                    Require(Is(value, "stop", mode == "stop" ? "unknown" : "confirmed"), mode + ": observed stop");
                    if (mode == "invalidated" || mode == "release") {
                        Require(Is(value, "samples", 2) && native.Releases == 1, mode + ": copied prefix retained");
                        Require(Is(value, "invalidated", mode == "invalidated"), mode + ": explicit loss");
                    }
                    if (mode == "oversized") Require(Is(value, "samples", 0) && native.Releases == 1, "Malformed packet released without copy");
                    if (mode == "stop") Require(native.Stops == 2 && native.Reads == 2, "Failed stop never drains a running producer");
                    if (mode.StartsWith("tail")) Require(native.Reads <= 4 && native.Releases == native.Reads, "Bounded tail releases each acquired packet");
                }
                Require(Convert.FromBase64String((string)value["pcm16"]).Length == (int)value["samples"] * 2, mode + ": exact byte count");
                observations.Add(new { mode = mode, outcome = value, starts = native.Starts, stops = native.Stops, reads = native.Reads, releases = native.Releases });
            }
        }
        foreach (var mode in new[] {"record", "record-overflow"}) {
            using (var native = new Native(mode)) {
                var chunks = new List<object>();
                var ended = json.Deserialize<Dictionary<string, object>>(json.Serialize(AudioProgram.Capture("scope", "controlled", 50000, native, 16000, value => {
                    if (mode == "record-overflow" && chunks.Count == 1) throw new AudioProgram.RecordingOverflow();
                    chunks.Add(value);
                })));
                var final = (Dictionary<string, object>)ended["value"];
                Require(native.Selections == 1 && native.Starts == 1 && native.Stops == 1, "One native open/start/stop for all recording segments");
                int offset = 0, sequence = 0;
                foreach (var item in chunks) {
                    var frame = json.Deserialize<Dictionary<string, object>>(json.Serialize(item));
                    var segment = (Dictionary<string, object>)frame["value"];
                    Require(Is(frame, "offset", offset) && Is(frame, "sequence", sequence++), "Ordered recording segments");
                    Require(((System.Collections.ArrayList)segment["packets"]).Count == 50, "Packet arrays survive reuse of native buffer");
                    offset += (int)segment["samples"];
                }
                Require(Is(ended, "offset", offset) && Is(final, "stop", "confirmed"), "Original prefix and stop retained");
                Require(mode == "record" ? Is(final, "status", "complete") && offset + (int)final["samples"] == 50000
                    : Is(final, "status", "partial") && Is(final, "samples", 16000) && Is(final, "drain", "unknown"), "Bounded overflow retains copied prefix without completion");
                observations.Add(new {mode = mode});
            }
        }
        var originalOutput = Console.Out; var blocked = new BlockedWriter();
        Console.SetOut(blocked);
        var output = new AudioProgram.RecordingOutput();
        try {
            output.Publish("in-flight"); Require(blocked.Entered.WaitOne(1000), "Writer owns output independently");
            output.Publish("queued-one"); output.Publish("queued-two");
            bool refused = false;
            try { output.Publish("overflow"); } catch (AudioProgram.RecordingOverflow) { refused = true; }
            Require(refused, "The actual native output owner must refuse a full queue without blocking acquisition");
        } finally { blocked.Released.Set(); Require(output.Finish("terminal"), "Bounded writer terminates"); Console.SetOut(originalOutput); }
        Require(blocked.Writes == 4, "Accepted frames and the terminal each appear once");
        observations.Add(new {mode = "record-output-bound"});
        Console.Write(json.Serialize(observations)); return 0;
    }
}
