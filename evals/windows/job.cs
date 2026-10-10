using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Threading;
using System.IO;
using System.Globalization;

// The job handle is never inherited. Windows closes it if this supervisor dies.
// JOB_LIST assigns the child at creation, with no suspended-but-unowned interval.
public static class EvaluationJob {
  [StructLayout(LayoutKind.Sequential)] struct IO { public ulong a, b, c, d, e, f; }
  [StructLayout(LayoutKind.Sequential)] struct Basic {
    public long processTime, jobTime; public uint flags; public UIntPtr min, max;
    public uint active; public UIntPtr affinity; public uint priority, scheduling;
  }
  [StructLayout(LayoutKind.Sequential)] struct Limits { public Basic basic; public IO io; public UIntPtr a, b, c, d; }
  [StructLayout(LayoutKind.Sequential)] struct CpuRate { public uint flags, rate; }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct Startup {
    public int cb; public string reserved, desktop, title; public uint x,y,cx,cy,charsX,charsY,fill,flags;
    public ushort show, reservedSize; public IntPtr reservedBytes, input, output, error;
  }
  [StructLayout(LayoutKind.Sequential)] struct Extended { public Startup startup; public IntPtr attributes; }
  [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process, thread; public uint pid, tid; }
  [DllImport("kernel32", SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr security, string name);
  [DllImport("kernel32", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits info, int size);
  [DllImport("kernel32", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref CpuRate info, int size);
  [DllImport("kernel32", SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, uint flags, ref IntPtr bytes);
  [DllImport("kernel32", SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr key, IntPtr value, IntPtr size, IntPtr previous, IntPtr returned);
  [DllImport("kernel32")] static extern void DeleteProcThreadAttributeList(IntPtr list);
  [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateProcess(string app, System.Text.StringBuilder command, IntPtr ps, IntPtr ts, bool inherit, uint flags, IntPtr env, string cwd, ref Extended startup, out ProcessInfo info);
  [DllImport("kernel32")] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32", SetLastError=true)] static extern bool SetHandleInformation(IntPtr h, uint mask, uint flags);
  [DllImport("kernel32")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32")] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
  [DllImport("kernel32")] static extern bool CloseHandle(IntPtr h);
  static void Check(bool ok) { if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error()); }
  // Same CPU cancellation policy as evals/host/policy.py. A repeated read of
  // one receipt does not count as another measurement or extend hot duration.
  public sealed class CpuTemperature {
    double? previous, criticalSince;
    public string Observe(double stamp, double cpu) {
      if (!previous.HasValue || stamp < previous.Value || stamp - previous.Value > 6) criticalSince = null;
      previous = stamp;
      if (cpu >= 103) return "temperature-emergency";
      if (cpu > 100) {
        if (!criticalSince.HasValue) criticalSince = stamp;
        if (stamp - criticalSince.Value >= 15) return "temperature-critical-sustained";
      } else criticalSince = null;
      return null;
    }
  }
  static void Temperature(string path, string session, CpuTemperature thermal) {
    string text = null;
    for (int attempt = 0; attempt < 3; attempt++) {
      try {
        using (var stream = new FileStream(Path.Combine(path, "guard.txt"), FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
        using (var reader = new StreamReader(stream)) text = reader.ReadToEnd();
        break;
      } catch (IOException) { if (attempt == 2) throw; Thread.Sleep(20); }
    }
    string[] fields = text.Trim().Split(' ');
    if (fields.Length != 4) throw new InvalidOperationException("Invalid temperature receipt");
    double stamp = double.Parse(fields[0], CultureInfo.InvariantCulture);
    double age = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - stamp;
    double cpu = double.Parse(fields[1], CultureInfo.InvariantCulture);
    double gpu = double.Parse(fields[2], CultureInfo.InvariantCulture);
    if (double.IsNaN(cpu) || double.IsNaN(gpu) || double.IsNaN(age) || fields[3] != session || age < 0 || age > 6000 || cpu < 10 || cpu > 125 || gpu < 0 || gpu >= 78)
      throw new InvalidOperationException("Invalid workload temperature receipt: CPU=" + cpu + ", GPU=" + gpu + ", ageMs=" + age + "; no automatic retry");
    string stop = thermal.Observe(stamp / 1000, cpu);
    if (stop != null) throw new InvalidOperationException(stop + "; no automatic retry");
  }
  public static int Main(string[] args) {
    IntPtr job = IntPtr.Zero, budget = IntPtr.Zero, list = IntPtr.Zero, handles = IntPtr.Zero;
    ProcessInfo child = new ProcessInfo();
    try {
      if (args.Length != 3 && args.Length != 5) throw new ArgumentException("Expected timeout, working directory, command line and optional telemetry directory/session");
      bool guarded = args.Length == 5;
      var thermal = new CpuTemperature();
      int timeout = int.Parse(args[0]); if (timeout <= 0) throw new ArgumentException("Invalid deadline");
      if (guarded) {
        Temperature(args[3], args[4], thermal);
        // All overlapping guarded evaluations share this named parent. Linux
        // reserves one logical CPU for it outside the WSL slice's ceiling.
        budget = CreateJobObject(IntPtr.Zero, "Local\\BerryEvaluationCpuBudget-v1"); Check(budget != IntPtr.Zero);
        CpuRate rate = new CpuRate(); rate.flags = 0x1 | 0x4; rate.rate = (uint)Math.Max(1, 10000 / Environment.ProcessorCount);
        Check(SetInformationJobObject(budget, 15, ref rate, Marshal.SizeOf(typeof(CpuRate))));
      }
      job = CreateJobObject(IntPtr.Zero, null); Check(job != IntPtr.Zero);
      Limits limits = new Limits(); limits.basic.flags = 0x2000; // KILL_ON_JOB_CLOSE
      Check(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(Limits))));
      IntPtr size = IntPtr.Zero; InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
      list = Marshal.AllocHGlobal(size); Check(InitializeProcThreadAttributeList(list, 1, 0, ref size));
      int count = guarded ? 2 : 1;
      handles = Marshal.AllocHGlobal(IntPtr.Size * count);
      if (guarded) Marshal.WriteIntPtr(handles, budget);
      Marshal.WriteIntPtr(handles, IntPtr.Size * (count - 1), job);
      Check(UpdateProcThreadAttribute(list, 0, new IntPtr(0x2000d), handles, new IntPtr(IntPtr.Size * count), IntPtr.Zero, IntPtr.Zero));
      Extended start = new Extended(); start.startup.cb = Marshal.SizeOf(typeof(Extended)); start.attributes = list;
      start.startup.flags = 0x100; start.startup.output = GetStdHandle(-11); start.startup.error = GetStdHandle(-12);
      // Only the supervisor reads the lifetime pipe. The child has no stdin.
      Check(SetHandleInformation(start.startup.output, 1, 1)); Check(SetHandleInformation(start.startup.error, 1, 1));
      Check(CreateProcess(null, new System.Text.StringBuilder(args[2]), IntPtr.Zero, IntPtr.Zero, true, 0x80000 | 0x8000000,
        IntPtr.Zero, args[1], ref start, out child));
      var lost = new ManualResetEvent(false);
      var reader = new Thread(() => { try { while (Console.Read() != -1) {} } catch {} finally { lost.Set(); } });
      reader.IsBackground = true; reader.Start();
      var clock = System.Diagnostics.Stopwatch.StartNew();
      while (WaitForSingleObject(child.process, 100) == 258) {
        if (guarded) Temperature(args[3], args[4], thermal);
        if (lost.WaitOne(0)) return 125;
        if (clock.ElapsedMilliseconds >= timeout) return 124;
      }
      uint code; Check(GetExitCodeProcess(child.process, out code)); return unchecked((int)code);
    } catch (Exception error) { Console.Error.WriteLine(error.ToString()); return 126; }
    finally {
      if (job != IntPtr.Zero) CloseHandle(job);
      if (budget != IntPtr.Zero) CloseHandle(budget);
      if (child.thread != IntPtr.Zero) CloseHandle(child.thread);
      if (child.process != IntPtr.Zero) CloseHandle(child.process);
      if (list != IntPtr.Zero) { DeleteProcThreadAttributeList(list); Marshal.FreeHGlobal(list); }
      if (handles != IntPtr.Zero) Marshal.FreeHGlobal(handles);
    }
  }
}
