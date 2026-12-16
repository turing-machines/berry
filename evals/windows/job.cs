using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Threading;
using System.IO;
using System.Globalization;

// The job handle is never inherited. Windows closes it if this supervisor dies.
// JOB_LIST assigns the child at creation, with no suspended-but-unowned interval.
public static class EvaluationJob {
  [StructLayout(LayoutKind.Sequential)] struct IO { public ulong reads, writes, others, readBytes, writeBytes, otherBytes; }
  [StructLayout(LayoutKind.Sequential)] struct Basic {
    public long processTime, jobTime; public uint flags; public UIntPtr min, max;
    public uint active; public UIntPtr affinity; public uint priority, scheduling;
  }
  [StructLayout(LayoutKind.Sequential)] struct Limits { public Basic basic; public IO io; public UIntPtr processMemory, jobMemory, peakProcessMemory, peakJobMemory; }
  [StructLayout(LayoutKind.Sequential)] struct Accounting {
    public long userTime, kernelTime, periodUserTime, periodKernelTime;
    public uint pageFaults, processes, active, terminated;
    public IO io;
  }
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
  [DllImport("kernel32", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, ref Accounting info, int size, IntPtr returned);
  [DllImport("kernel32", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, ref Limits info, int size, IntPtr returned);
  [DllImport("kernel32", SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, uint flags, ref IntPtr bytes);
  [DllImport("kernel32", SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr key, IntPtr value, IntPtr size, IntPtr previous, IntPtr returned);
  [DllImport("kernel32")] static extern void DeleteProcThreadAttributeList(IntPtr list);
  [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateProcess(string app, System.Text.StringBuilder command, IntPtr ps, IntPtr ts, bool inherit, uint flags, IntPtr env, string cwd, ref Extended startup, out ProcessInfo info);
  [DllImport("kernel32")] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32", SetLastError=true)] static extern bool SetHandleInformation(IntPtr h, uint mask, uint flags);
  [DllImport("kernel32")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32")] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
  [DllImport("kernel32")] static extern bool CloseHandle(IntPtr h);
  [DllImport("user32", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, uint flags, uint access, IntPtr security);
  [DllImport("user32", SetLastError=true)] static extern bool CloseDesktop(IntPtr desktop);
  static void Check(bool ok) { if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error()); }
  static void Observe(IntPtr job, System.Diagnostics.Stopwatch clock, bool final) {
    // Job accounting includes exited descendants. Process enumeration loses
    // their CPU and IO, and unrelated processes never belong in these totals.
    // The last sample precedes closing the lifetime handle; active descendants
    // can still consume resources between this observation and their termination.
    try {
      Accounting accounting = new Accounting(); Limits limits = new Limits();
      Check(QueryInformationJobObject(job, 8, ref accounting, Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero));
      Check(QueryInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(Limits)), IntPtr.Zero));
      Console.Error.WriteLine("[host] usage " + new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(new {
        schema = 1, unixMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), elapsedMs = clock.ElapsedMilliseconds,
        supervisorPid = System.Diagnostics.Process.GetCurrentProcess().Id, final = final,
        cpuUserSeconds = accounting.userTime / 10000000.0, cpuKernelSeconds = accounting.kernelTime / 10000000.0,
        peakCommittedBytes = limits.peakJobMemory.ToUInt64(), processes = accounting.processes, activeProcesses = accounting.active,
        ioReadBytes = accounting.io.readBytes, ioWriteBytes = accounting.io.writeBytes, ioOtherBytes = accounting.io.otherBytes
      }));
    } catch (Exception error) {
      // Observation cannot prevent the finally block from closing the job.
      try { Console.Error.WriteLine("[host] usage unavailable: " + error.GetType().Name); } catch {}
    }
  }
  // A fresh CPU reading at or below the configured boundary never reduces
  // work. Recovery has no historical temperature latch; lifetime checks remain.
  public sealed class CpuTemperature {
    public string Observe(double stamp, double cpu) {
      return cpu > HostPolicy.Current.N("temperature.backoffAboveC") ? "temperature-backoff" : null;
    }
  }
  // The same bounded availability policy as the Linux host. Repeated or
  // malformed receipts cannot move the original monotonic recovery deadline.
  public sealed class SensorAvailability {
    double? stamp, deadline;
    public void Resume(double now) {stamp=null;deadline=now+HostPolicy.Current.N("temperature.recoverySeconds");}
    public string Observe(double now, double sampleStamp, double age, bool valid) {
      var policy=HostPolicy.Current;
      if(valid) {
        if(!stamp.HasValue || sampleStamp>stamp.Value) {
          stamp=sampleStamp;
          deadline=now+policy.N("temperature.recoverySeconds")-age;
        }
        return null;
      }
      return deadline.HasValue && now<deadline.Value ? "sensor-recovering" : "temperature-unavailable";
    }
  }
  static string Temperature(string path, string session, CpuTemperature thermal, SensorAvailability sensor, double now) {
    var policy=HostPolicy.Current;
    double stamp=Double.NaN, cpu=Double.NaN, age=Double.NaN;
    bool valid=false;
    try {
      string text;
      using(var stream=new FileStream(Path.Combine(path,"guard.txt"),FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete))
      using(var reader=new StreamReader(stream))text=reader.ReadToEnd();
      string[] fields=text.Trim().Split(' ');
      if(fields.Length==4 && fields[3]==session &&
         Double.TryParse(fields[0],NumberStyles.Float,CultureInfo.InvariantCulture,out stamp) &&
         Double.TryParse(fields[1],NumberStyles.Float,CultureInfo.InvariantCulture,out cpu)) {
        age=(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()-stamp)/1000;
        bool fresh=age>=0 && age<=policy.N("temperature.freshSeconds");
        valid=fresh && cpu>=policy.N("temperature.minimumC") && cpu<=policy.N("temperature.maximumC");
      }
    } catch(IOException) {} catch(UnauthorizedAccessException) {}
    string reason=sensor.Observe(now,stamp/1000,age,valid);
    if(reason=="temperature-unavailable")
      throw new InvalidOperationException("temperature-unavailable: no fresh measurement within the recovery deadline; CPU="+cpu+", ageSeconds="+age+"; no automatic retry");
    return reason ?? thermal.Observe(stamp/1000,cpu);
  }
  static void ThermalRate(IntPtr job, string reason, bool unrestricted) {
    // This private job's rate is relative to the shared one-CPU parent.
    // Changing only our child avoids peers racing to reset a shared quota.
    // A full 100% allowance imposes no capacity restriction. Keep the existing
    // job hierarchy: Windows refuses disabling an unconfigured child rate.
    CpuRate rate = new CpuRate(); rate.flags = 0x1u | 0x4u; rate.rate = unrestricted ? 10000u : reason != null ? (uint)(HostPolicy.Current.N("windows.criticalShare")*10000) : 10000u;
    Check(SetInformationJobObject(job, 15, ref rate, Marshal.SizeOf(typeof(CpuRate))));
    Console.Error.WriteLine(unrestricted ? "[host] unrestricted; Windows CPU limits removed" : reason != null ? "[host] " + reason + "; continuing with " + (HostPolicy.Current.N("windows.criticalShare")*100).ToString(CultureInfo.InvariantCulture) + "% of the shared Windows CPU budget"
      : "[host] observation-recovered; continuing with the shared Windows CPU budget");
  }
  static void SharedRate(IntPtr budget, bool unrestricted) {
    CpuRate rate=new CpuRate();rate.flags=0x1u|0x4u;
    rate.rate=unrestricted ? 10000u : (uint)Math.Max(1,10000*HostPolicy.Current.N("windows.maximumCpus")/Environment.ProcessorCount);
    Check(SetInformationJobObject(budget,15,ref rate,Marshal.SizeOf(typeof(CpuRate))));
  }
  static string BudgetName(string directory) {
    using(var sha=System.Security.Cryptography.SHA256.Create())
      return "Local\\BerryEvaluationCpuBudget-"+BitConverter.ToString(sha.ComputeHash(System.Text.Encoding.UTF8.GetBytes(Path.GetFullPath(directory).TrimEnd('\\').ToUpperInvariant()))).Replace("-","");
  }
  public static int Main(string[] args) {
    IntPtr job = IntPtr.Zero, budget = IntPtr.Zero, list = IntPtr.Zero, handles = IntPtr.Zero, desktop = IntPtr.Zero;
    ProcessInfo child = new ProcessInfo();
    var clock = System.Diagnostics.Stopwatch.StartNew();
    try {
      bool isolated = args.Length > 0 && args[args.Length - 1] == "--isolated-desktop";
      int arguments = args.Length - (isolated ? 1 : 0);
      if (arguments != 3 && arguments != 5) throw new ArgumentException("Expected timeout, working directory, command line, optional telemetry directory/session and --isolated-desktop");
      bool guarded = arguments == 5;
      var selection = guarded ? new WorkloadMode(args[3]) : null;
      bool unrestricted = guarded && selection.Read()=="unrestricted";
      string backoff = null;
      string policyIdentity = null;
      var thermal = new CpuTemperature();
      var sensor = new SensorAvailability();
      // Zero delegates the deadline to the caller; lifetime-pipe loss always cancels.
      int timeout = int.Parse(args[0]); if (timeout < 0) throw new ArgumentException("Invalid deadline");
      if (guarded) {
        backoff = unrestricted ? null : Temperature(args[3], args[4], thermal, sensor, clock.Elapsed.TotalSeconds);
        policyIdentity = HostPolicy.Current.Sha256;
        // All overlapping guarded evaluations share this named parent. Linux
        // reserves one logical CPU for it outside the WSL slice's ceiling.
        budget = CreateJobObject(IntPtr.Zero, BudgetName(args[3])); Check(budget != IntPtr.Zero);
        SharedRate(budget, unrestricted);
      }
      job = CreateJobObject(IntPtr.Zero, null); Check(job != IntPtr.Zero);
      Limits limits = new Limits(); limits.basic.flags = 0x2000; // KILL_ON_JOB_CLOSE
      Check(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(Limits))));
      // Publish this owner's identity before any descendant can write usage.
      Observe(job, clock, false);
      IntPtr size = IntPtr.Zero; InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
      list = Marshal.AllocHGlobal(size); Check(InitializeProcThreadAttributeList(list, 1, 0, ref size));
      int count = guarded ? 2 : 1;
      handles = Marshal.AllocHGlobal(IntPtr.Size * count);
      if (guarded) Marshal.WriteIntPtr(handles, budget);
      Marshal.WriteIntPtr(handles, IntPtr.Size * (count - 1), job);
      Check(UpdateProcThreadAttribute(list, 0, new IntPtr(0x2000d), handles, new IntPtr(IntPtr.Size * count), IntPtr.Zero, IntPtr.Zero));
      Extended start = new Extended(); start.startup.cb = Marshal.SizeOf(typeof(Extended)); start.attributes = list;
      if (isolated) {
        // Native UI checks use a private desktop for their application windows.
        start.startup.desktop = "BerryCI-" + Guid.NewGuid().ToString("N");
        desktop = CreateDesktop(start.startup.desktop, IntPtr.Zero, IntPtr.Zero, 0, 0x1ff, IntPtr.Zero);
        Check(desktop != IntPtr.Zero);
        Console.Error.WriteLine("[host] isolated desktop " + start.startup.desktop);
      }
      start.startup.flags = 0x100; start.startup.output = GetStdHandle(-11); start.startup.error = GetStdHandle(-12);
      // Only the supervisor reads the lifetime pipe. The child has no stdin.
      Check(SetHandleInformation(start.startup.output, 1, 1)); Check(SetHandleInformation(start.startup.error, 1, 1));
      // The launcher has no console of its own. The child inherits the log pipes
      // and job assignment without creating a window on the caller's desktop.
      const uint ExtendedStartupInfoPresent = 0x00080000, CreateNoWindow = 0x08000000;
      Check(CreateProcess(null, new System.Text.StringBuilder(args[2]), IntPtr.Zero, IntPtr.Zero, true, ExtendedStartupInfoPresent | CreateNoWindow,
        IntPtr.Zero, args[1], ref start, out child));
      if (guarded && (backoff != null || unrestricted)) ThermalRate(job, backoff, unrestricted);
      var lost = new ManualResetEvent(false);
      var reader = new Thread(() => { try { while (Console.Read() != -1) {} } catch {} finally { lost.Set(); } });
      reader.IsBackground = true; reader.Start();
      double nextObservation = 0;
      while (WaitForSingleObject(child.process, 100) == 258) {
        if (guarded) {
          if (clock.Elapsed.TotalSeconds >= nextObservation) {
            Observe(job, clock, false);
            nextObservation = clock.Elapsed.TotalSeconds + HostPolicy.Current.N("lifecycle.sampleSeconds");
          }
          bool free = selection.Read()=="unrestricted";
          if(unrestricted && !free)sensor.Resume(clock.Elapsed.TotalSeconds);
          string next = free ? null : Temperature(args[3], args[4], thermal, sensor, clock.Elapsed.TotalSeconds);
          string identity = HostPolicy.Current.Sha256;
          if(identity != policyIdentity || free != unrestricted) SharedRate(budget,free);
          if (next != backoff || identity != policyIdentity || free != unrestricted) { ThermalRate(job, next, free); backoff = next; }
          unrestricted=free;
          policyIdentity = identity;
        }
        if (lost.WaitOne(0)) return 125;
        if (timeout > 0 && clock.ElapsedMilliseconds >= timeout) return 124;
      }
      uint code; Check(GetExitCodeProcess(child.process, out code)); return unchecked((int)code);
    } catch (Exception error) { Console.Error.WriteLine(error.ToString()); return 126; }
    finally {
      if (job != IntPtr.Zero) { Observe(job, clock, true); CloseHandle(job); }
      if (budget != IntPtr.Zero) CloseHandle(budget);
      if (child.thread != IntPtr.Zero) CloseHandle(child.thread);
      if (child.process != IntPtr.Zero) CloseHandle(child.process);
      if (desktop != IntPtr.Zero) CloseDesktop(desktop);
      if (list != IntPtr.Zero) { DeleteProcThreadAttributeList(list); Marshal.FreeHGlobal(list); }
      if (handles != IntPtr.Zero) Marshal.FreeHGlobal(handles);
    }
  }
}
