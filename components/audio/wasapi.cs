// Native implementation of one bounded capture. No source is opened by scope
// or sources. A lost parent closes stdin; the owned use then stops and releases.
using System;
using System.Collections.Generic;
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
            else if (operation == "capture") {
                var endpoint = (string)request["endpoint"];
                var samples = Convert.ToInt32(request["samples"], CultureInfo.InvariantCulture);
                if (String.IsNullOrEmpty(endpoint) || endpoint.Length > 2048 || samples < 1 || samples > 240000) return 2;
                var watcher = new Thread(delegate() { Console.ReadLine(); cancelled = true; });
                watcher.IsBackground = true; watcher.Start();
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
    static object Capture(string scope, string endpoint, int maximum) {
        IMMDeviceEnumerator enumerator = null; IMMDevice device = null;
        IAudioClient audio = null; IAudioCaptureClient capture = null;
        var pcm = new byte[maximum * 2]; var packets = new List<object>();
        int samples = 0, tail = 0; uint bufferSamples = 0; bool attempted = false;
        string status = "refused", reason = "Capture was not started", stop = "not-started", drain = "not-started", name = endpoint;
        string conversion = "Windows audio engine: PCM16 mono 16000 Hz; source mix format not observed";
        try {
            enumerator = Enumerator(); Check(enumerator.GetDevice(endpoint, out device));
            string actual; Check(device.GetId(out actual));
            if (actual != endpoint) throw new InvalidOperationException("Endpoint identity changed");
            name = Name(device, endpoint);
            uint state; Check(device.GetState(out state));
            if (state != 1) throw new InvalidOperationException("Selected endpoint is not active");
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
            if (cancelled) { reason = "Capture cancelled before start"; return Result(scope, endpoint, name, status, reason, stop, drain, tail, samples, pcm, packets, conversion, bufferSamples); }
            attempted = true; stop = "unknown"; drain = "unknown"; Check(audio.Start());
            status = "partial";
            var watch = Stopwatch.StartNew();
            var duration = maximum * 1000L / 16000 + 3000;
            while (samples < maximum && !cancelled && watch.ElapsedMilliseconds <= duration) {
                uint size; Check(capture.GetNextPacketSize(out size));
                if (size == 0) { Thread.Sleep(5); continue; }
                if (packets.Count >= 4096) { reason = "Packet observation allowance exceeded"; break; }
                IntPtr data; uint frames, flags; ulong position, qpc;
                Check(capture.GetBuffer(out data, out frames, out flags, out position, out qpc));
                try {
                    if (frames > 16000 || (flags & ~7u) != 0) throw new InvalidOperationException("Unexpected audio packet format");
                    int retained = Math.Min((int)frames, maximum - samples);
                    if ((flags & 2) == 0 && retained > 0) Marshal.Copy(data, pcm, samples * 2, retained * 2);
                    if (retained > 0) packets.Add(new { offset = samples, samples = retained, position = position.ToString(CultureInfo.InvariantCulture), timestamp = qpc.ToString(CultureInfo.InvariantCulture),
                        discontinuity = (flags & 1) != 0, silent = (flags & 2) != 0, timestampValid = (flags & 4) == 0 });
                    samples += retained; tail += (int)frames - retained;
                } finally { Check(capture.ReleaseBuffer(frames)); }
            }
            reason = samples == maximum ? "Requested sample bound reached" : cancelled ? "Capture cancelled; retained prefix only" : "Capture ended before the requested sample bound";
            Check(audio.Stop()); stop = "confirmed";
            // Drain only this stopped client's remaining packets. They are not
            // retained beyond the admitted sample bound; report the discarded tail.
            for (int index = 0; index < 4096; index++) {
                uint remaining; Check(capture.GetNextPacketSize(out remaining));
                if (remaining == 0) { drain = "confirmed"; break; }
                IntPtr data; uint frames, flags; ulong position, qpc;
                Check(capture.GetBuffer(out data, out frames, out flags, out position, out qpc));
                tail += checked((int)frames); Check(capture.ReleaseBuffer(frames));
                if (index == 4095) throw new InvalidOperationException("Stopped capture did not drain within allowance");
            }
            if (samples == maximum && drain == "confirmed") status = "complete";
        } catch (Exception error) {
            status = attempted ? "partial" : "refused";
            reason = "WASAPI failure 0x" + error.HResult.ToString("X8", CultureInfo.InvariantCulture) + "; original use was not reopened";
        } finally {
            if (attempted && stop != "confirmed" && audio != null) { try { Check(audio.Stop()); stop = "confirmed"; } catch { stop = "unknown"; } }
            Release(capture); Release(audio); Release(device); Release(enumerator);
        }
        return Result(scope, endpoint, name, status, reason, stop, drain, tail, samples, pcm, packets, conversion, bufferSamples);
    }
    static object Result(string scope, string endpoint, string name, string status, string reason, string stop, string drain, int tail, int samples, byte[] pcm, List<object> packets, string conversion, uint bufferSamples) {
        return new { scope = scope, endpoint = endpoint, name = name, status = status, reason = reason, stop = stop, drain = drain,
            discardedTailSamples = tail, samples = samples, pcm16 = Convert.ToBase64String(pcm, 0, samples * 2), packets = packets, conversion = conversion, bufferSamples = bufferSamples,
            clocks = new { offset = "Retained PCM sample offset at 16000 Hz", position = "WASAPI capture-client frame position from stream start; not a physical-device clock",
                timestamp = "Windows performance counter converted by WASAPI to 100-nanosecond units; timestampValid also governs frame-position validity" } };
    }
    [DllImport("ole32.dll")] static extern int PropVariantClear(ref PropVariant value);
    [StructLayout(LayoutKind.Sequential, Pack = 2)] struct WaveFormat { public ushort tag, channels; public uint rate, average; public ushort alignment, bits, extra; }
    [StructLayout(LayoutKind.Sequential)] struct PropertyKey { public Guid format; public uint id; }
    [StructLayout(LayoutKind.Explicit, Size = 24)] struct PropVariant { [FieldOffset(0)] public ushort type; [FieldOffset(8)] public IntPtr pointer; }
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator { }
    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IMMDeviceEnumerator {
        [PreserveSig] int EnumAudioEndpoints(int flow, uint state, out IMMDeviceCollection devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
        [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
        [PreserveSig] int RegisterEndpointNotificationCallback(IntPtr callback);
        [PreserveSig] int UnregisterEndpointNotificationCallback(IntPtr callback);
    }
    [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IMMDeviceCollection {
        [PreserveSig] int GetCount(out uint count); [PreserveSig] int Item(uint index, out IMMDevice device);
    }
    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IMMDevice {
        [PreserveSig] int Activate(ref Guid iid, uint context, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object value);
        [PreserveSig] int OpenPropertyStore(uint access, out IPropertyStore properties);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
        [PreserveSig] int GetState(out uint state);
    }
    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IPropertyStore {
        [PreserveSig] int GetCount(out uint count); [PreserveSig] int GetAt(uint index, out PropertyKey key);
        [PreserveSig] int GetValue(ref PropertyKey key, out PropVariant value);
        [PreserveSig] int SetValue(ref PropertyKey key, ref PropVariant value); [PreserveSig] int Commit();
    }
    [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IAudioClient {
        [PreserveSig] int Initialize(int share, uint flags, long duration, long periodicity, ref WaveFormat format, IntPtr session);
        [PreserveSig] int GetBufferSize(out uint frames); [PreserveSig] int GetStreamLatency(out long latency);
        [PreserveSig] int GetCurrentPadding(out uint frames); [PreserveSig] int IsFormatSupported(int share, IntPtr format, out IntPtr closest);
        [PreserveSig] int GetMixFormat(out IntPtr format); [PreserveSig] int GetDevicePeriod(out long normal, out long minimum);
        [PreserveSig] int Start(); [PreserveSig] int Stop(); [PreserveSig] int Reset(); [PreserveSig] int SetEventHandle(IntPtr handle);
        [PreserveSig] int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object value);
    }
    [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IAudioCaptureClient {
        [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong position, out ulong qpc);
        [PreserveSig] int ReleaseBuffer(uint frames); [PreserveSig] int GetNextPacketSize(out uint frames);
    }
}
