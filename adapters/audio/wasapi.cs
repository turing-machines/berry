// Native implementation of one bounded capture. No source is opened by scope
// or sources. A lost parent closes stdin; the owned use then stops and releases.
using System;
using System.Collections.Generic;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using Microsoft.Win32;

internal static class AudioProgram {
    static volatile bool cancelled;
    static readonly Guid AudioClient = new Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2");
    static readonly Guid CaptureClient = new Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317");
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 2097152 };
    static void Check(int result) { if (result < 0) Marshal.ThrowExceptionForHR(result); }
    static void Release(object value) { if (value != null && Marshal.IsComObject(value)) Marshal.ReleaseComObject(value); }
    static string Scope() {
        using (var key = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64).OpenSubKey(@"SOFTWARE\Microsoft\Cryptography")) {
            var value = key == null ? null : key.GetValue("MachineGuid") as string;
            if (String.IsNullOrWhiteSpace(value)) throw new InvalidOperationException("Host identity unavailable");
            using (var hash = SHA256.Create()) return BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(value))).Replace("-", "").ToLowerInvariant();
        }
    }
    static IMMDeviceEnumerator Enumerator() { return (IMMDeviceEnumerator)new MMDeviceEnumerator(); }
    [STAThread]
    public static int Main(string[] args) {
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        try {
            var scope = Scope();
            if (args.Length == 1 && args[0] == "scope") { Console.Write(scope); return 0; }
            var line = Console.ReadLine();
            if (line == null || line.Length > 16384) return 2;
            var request = Json.Deserialize<Dictionary<string, object>>(line);
            if ((string)request["scope"] != scope) return 3;
            var operation = (string)request["operation"];
            object result;
            if (operation == "sources") result = Sources(scope);
            else if (operation == "capture" || operation == "record") {
                var endpoint = (string)request["endpoint"];
                var samples = Convert.ToInt32(request["samples"], CultureInfo.InvariantCulture);
                bool recording = operation == "record";
                int segmentSamples = recording ? Convert.ToInt32(request["segmentSamples"], CultureInfo.InvariantCulture) : 0;
                if (String.IsNullOrEmpty(endpoint) || endpoint.Length > 2048 || samples < 1 || samples > (recording ? 57600000 : 240000)
                    || recording && (segmentSamples < 16000 || segmentSamples > 224000)) return 2;
                var watcher = new Thread(delegate() { Console.ReadLine(); cancelled = true; });
                watcher.IsBackground = true; watcher.Start();
                if (recording) {
                    var output = new RecordingOutput();
                    result = Capture(scope, endpoint, samples, null, segmentSamples, output.Publish);
                    return output.Finish(result) ? 0 : 1;
                }
                result = Capture(scope, endpoint, samples);
            } else return 2;
            Console.Write(Json.Serialize(result));
            return 0;
        } catch (Exception error) { Console.Error.Write("Audio helper failure 0x" + error.HResult.ToString("X8", CultureInfo.InvariantCulture)); return 1; }
    }
    static object Sources(string scope) {
        IMMDeviceEnumerator enumerator = null;
        IMMDeviceCollection devices = null;
        var sources = new List<object>();
        try {
            enumerator = Enumerator(); Check(enumerator.EnumAudioEndpoints(1, 1, out devices));
            uint count; Check(devices.GetCount(out count));
            if (count > 128) throw new InvalidOperationException("Too many audio endpoints");
            for (uint index = 0; index < count; index++) {
                IMMDevice device = null;
                try {
                    Check(devices.Item(index, out device));
                    string endpoint; Check(device.GetId(out endpoint));
                    sources.Add(new { endpoint = endpoint, name = Name(device, endpoint) });
                } finally { Release(device); }
            }
            return new { scope = scope, sources = sources, complete = true };
        } finally { Release(devices); Release(enumerator); }
    }
    static string Name(IMMDevice device, string endpoint) {
        IPropertyStore properties = null;
        try {
            Check(device.OpenPropertyStore(0, out properties));
            var key = new PropertyKey { format = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), id = 14 };
            PropVariant value; Check(properties.GetValue(ref key, out value));
            try { return (value.type == 31 ? Marshal.PtrToStringUni(value.pointer) : endpoint) ?? endpoint; }
            finally { PropVariantClear(ref value); }
        } finally { Release(properties); }
    }
    // This operation owns its native enumerator. Tests may supply the same COM
    // interfaces without opening devices; initialization failures stay refusals.
    internal static object Capture(string scope, string endpoint, int maximum, IMMDeviceEnumerator enumerator = null,
        int segmentSamples = 0, Action<object> publish = null) {
        IMMDevice device = null;
        IAudioClient audio = null; IAudioCaptureClient capture = null;
        var pcm = new byte[(publish == null ? maximum : Math.Min(maximum, segmentSamples + 16000)) * 2]; var packets = new List<object>();
        int emitted = 0, sequence = 0;
        int samples = 0, tail = 0; uint bufferSamples = 0; bool attempted = false, invalidated = false;
        string status = "refused", reason = "Capture was not started", stop = "not-started", drain = "not-started", name = endpoint;
        string conversion = "Windows audio engine: PCM16 mono 16000 Hz; source mix format not observed";
        try {
            if (enumerator == null) enumerator = Enumerator();
            int selected = enumerator.GetDevice(endpoint, out device);
            if (selected == unchecked((int)0x80070490)) invalidated = true;
            Check(selected);
            string actual; Check(device.GetId(out actual));
            if (actual != endpoint) throw new InvalidOperationException("Endpoint identity changed");
            name = Name(device, endpoint);
            uint state; Check(device.GetState(out state));
            if (state != 1) { invalidated = true; throw new InvalidOperationException("Selected endpoint is not active"); }
            object activated; var iid = AudioClient; Check(device.Activate(ref iid, 23, IntPtr.Zero, out activated));
            audio = (IAudioClient)activated;
            IntPtr mix; Check(audio.GetMixFormat(out mix));
            try {
                var format = (WaveFormat)Marshal.PtrToStructure(mix, typeof(WaveFormat));
                conversion = "Windows audio engine: mix " + format.rate + " Hz/" + format.channels + " channels/" + format.bits + " bits/tag " + format.tag + " to PCM16 mono 16000 Hz";
            } finally { Marshal.FreeCoTaskMem(mix); }
            var requested = new WaveFormat { tag = 1, channels = 1, rate = 16000, average = 32000, alignment = 2, bits = 16, extra = 0 };
            // Shared mode with an explicit OS conversion. No default device is
            // resolved here; this exact IMMDevice is the whole opened use.
            Check(audio.Initialize(0, 0x88080000u, 1000000, 0, ref requested, IntPtr.Zero));
            Check(audio.GetBufferSize(out bufferSamples));
            if (bufferSamples < 1 || bufferSamples > 16000) throw new InvalidOperationException("Native buffer exceeds one second allowance");
            object service; iid = CaptureClient; Check(audio.GetService(ref iid, out service)); capture = (IAudioCaptureClient)service;
            if (cancelled) { reason = "Capture cancelled before start"; return Result(scope, endpoint, name, status, reason, stop, drain, tail, samples, pcm, packets, conversion, bufferSamples, invalidated, publish == null ? -1 : emitted, sequence); }
            attempted = true; stop = "unknown"; drain = "unknown"; Check(audio.Start());
            status = "partial";
            var watch = Stopwatch.StartNew();
            var duration = maximum * 1000L / 16000 + 3000;
            while (emitted + samples < maximum && !cancelled && watch.ElapsedMilliseconds <= duration) {
                uint size; Check(capture.GetNextPacketSize(out size));
                if (size == 0) { Thread.Sleep(5); continue; }
                if (packets.Count >= 4096) { reason = "Packet observation allowance exceeded"; break; }
                IntPtr data; uint frames, flags; ulong position, qpc;
                Check(capture.GetBuffer(out data, out frames, out flags, out position, out qpc));
                try {
                    if (frames > bufferSamples || (flags & ~7u) != 0) throw new InvalidOperationException("Unexpected audio packet format");
                    int retained = Math.Min((int)frames, maximum - emitted - samples);
                    if ((flags & 2) == 0 && retained > 0) Marshal.Copy(data, pcm, samples * 2, retained * 2);
                    if (retained > 0) packets.Add(new { offset = samples, samples = retained, position = position.ToString(CultureInfo.InvariantCulture), timestamp = qpc.ToString(CultureInfo.InvariantCulture),
                        discontinuity = (flags & 1) != 0, silent = (flags & 2) != 0, timestampValid = (flags & 4) == 0 });
                    samples += retained; tail += (int)frames - retained;
                } finally { Check(capture.ReleaseBuffer(frames)); }
                if (publish != null && samples >= segmentSamples) {
                    // Finish the native packet before publishing; native positions
                    // and flags remain original, with no invented resampling map.
                    publish(new { kind = "segment", offset = emitted, sequence = sequence,
                        value = Result(scope, endpoint, name, status, "Recording remains active", stop, drain, 0, samples, pcm, packets, conversion, bufferSamples, false) });
                    emitted += samples; sequence++; samples = 0; packets.Clear(); Array.Clear(pcm, 0, pcm.Length);
                }
            }
            reason = emitted + samples == maximum ? "Requested sample bound reached" : cancelled ? "Capture cancelled; retained prefix only" : "Capture ended before the requested sample bound";
            Check(audio.Stop()); stop = "confirmed";
            // Drain only this stopped client's remaining packets. They are not
            // retained beyond the admitted sample bound; report the discarded tail.
            for (int index = 0; index < 4096; index++) {
                uint remaining; Check(capture.GetNextPacketSize(out remaining));
                if (remaining == 0) { drain = "confirmed"; break; }
                IntPtr data; uint frames, flags; ulong position, qpc;
                Check(capture.GetBuffer(out data, out frames, out flags, out position, out qpc));
                try {
                    if (frames > bufferSamples || tail + frames > 2 * bufferSamples)
                        throw new InvalidOperationException("Stopped capture exceeds its bounded tail allowance");
                    tail += checked((int)frames);
                } finally { Check(capture.ReleaseBuffer(frames)); }
                if (index == 4095) throw new InvalidOperationException("Stopped capture did not drain within allowance");
            }
            if (emitted + samples == maximum && drain == "confirmed") status = "complete";
        } catch (Exception error) {
            invalidated |= error.HResult == unchecked((int)0x88890004);
            status = attempted ? "partial" : "refused";
            reason = error is RecordingOverflow ? "Native recording output queue is full; original use stopped without reopening"
                : "WASAPI failure 0x" + error.HResult.ToString("X8", CultureInfo.InvariantCulture) + "; original use was not reopened";
        } finally {
            if (attempted && stop != "confirmed" && audio != null) { try { Check(audio.Stop()); stop = "confirmed"; }
                catch (Exception error) { stop = "unknown"; invalidated |= error.HResult == unchecked((int)0x88890004); } }
            Release(capture); Release(audio); Release(device); Release(enumerator);
        }
        return Result(scope, endpoint, name, status, reason, stop, drain, tail, samples, pcm, packets, conversion, bufferSamples, invalidated, publish == null ? -1 : emitted, sequence);
    }
    static object Result(string scope, string endpoint, string name, string status, string reason, string stop, string drain, int tail, int samples, byte[] pcm, List<object> packets, string conversion, uint bufferSamples, bool invalidated, int emitted = -1, int sequence = 0) {
        var value = new { scope = scope, endpoint = endpoint, name = name, status = status, reason = reason, stop = stop, drain = drain, invalidated = invalidated,
            discardedTailSamples = tail, samples = samples, pcm16 = Convert.ToBase64String(pcm, 0, samples * 2), packets = packets.ToArray(), conversion = conversion, bufferSamples = bufferSamples,
            clocks = new { offset = "Retained PCM sample offset at 16000 Hz", position = "WASAPI-reported device position; native frame units may differ from retained PCM after OS conversion; no rate mapping is attested",
                timestamp = "Windows performance counter converted by WASAPI to 100-nanosecond units; timestampValid also governs frame-position validity" } };
        if (emitted < 0) return value;
        return new {kind = "end", offset = emitted, sequence = sequence, value = value};
    }
    internal sealed class RecordingOverflow : Exception { }
    // Only this output worker can block on stdout. Acquisition uses nonblocking
    // admission and stops on overflow. Final metadata has one separate slot.
    internal sealed class RecordingOutput {
        readonly BlockingCollection<object> queue = new BlockingCollection<object>(2);
        readonly Thread worker;
        object terminal;
        volatile bool failed;
        internal RecordingOutput() {
            worker = new Thread(delegate() {
                try {
                    foreach (var value in queue.GetConsumingEnumerable()) Console.WriteLine(Json.Serialize(value));
                    Console.WriteLine(Json.Serialize(terminal)); Console.Out.Flush();
                } catch { failed = true; cancelled = true; }
            });
            worker.IsBackground = true; worker.Start();
        }
        internal void Publish(object value) { if (failed || !queue.TryAdd(value)) throw new RecordingOverflow(); }
        internal bool Finish(object value) { terminal = value; queue.CompleteAdding(); return worker.Join(3000) && !failed; }
    }
    [DllImport("ole32.dll")] static extern int PropVariantClear(ref PropVariant value);
    [StructLayout(LayoutKind.Sequential, Pack = 2)] internal struct WaveFormat { public ushort tag, channels; public uint rate, average; public ushort alignment, bits, extra; }
    [StructLayout(LayoutKind.Sequential)] internal struct PropertyKey { public Guid format; public uint id; }
    [StructLayout(LayoutKind.Explicit, Size = 24)] internal struct PropVariant { [FieldOffset(0)] public ushort type; [FieldOffset(8)] public IntPtr pointer; }
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator { }
    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] internal interface IMMDeviceEnumerator {
        [PreserveSig] int EnumAudioEndpoints(int flow, uint state, out IMMDeviceCollection devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
        [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
        [PreserveSig] int RegisterEndpointNotificationCallback(IntPtr callback);
        [PreserveSig] int UnregisterEndpointNotificationCallback(IntPtr callback);
    }
    [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] internal interface IMMDeviceCollection {
        [PreserveSig] int GetCount(out uint count); [PreserveSig] int Item(uint index, out IMMDevice device);
    }
    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] internal interface IMMDevice {
        [PreserveSig] int Activate(ref Guid iid, uint context, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object value);
        [PreserveSig] int OpenPropertyStore(uint access, out IPropertyStore properties);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
        [PreserveSig] int GetState(out uint state);
    }
    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] internal interface IPropertyStore {
        [PreserveSig] int GetCount(out uint count); [PreserveSig] int GetAt(uint index, out PropertyKey key);
        [PreserveSig] int GetValue(ref PropertyKey key, out PropVariant value);
        [PreserveSig] int SetValue(ref PropertyKey key, ref PropVariant value); [PreserveSig] int Commit();
    }
    [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] internal interface IAudioClient {
        [PreserveSig] int Initialize(int share, uint flags, long duration, long periodicity, ref WaveFormat format, IntPtr session);
        [PreserveSig] int GetBufferSize(out uint frames); [PreserveSig] int GetStreamLatency(out long latency);
        [PreserveSig] int GetCurrentPadding(out uint frames); [PreserveSig] int IsFormatSupported(int share, IntPtr format, out IntPtr closest);
        [PreserveSig] int GetMixFormat(out IntPtr format); [PreserveSig] int GetDevicePeriod(out long normal, out long minimum);
        [PreserveSig] int Start(); [PreserveSig] int Stop(); [PreserveSig] int Reset(); [PreserveSig] int SetEventHandle(IntPtr handle);
        [PreserveSig] int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object value);
    }
    [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] internal interface IAudioCaptureClient {
        [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong position, out ulong qpc);
        [PreserveSig] int ReleaseBuffer(uint frames); [PreserveSig] int GetNextPacketSize(out uint frames);
    }
}
