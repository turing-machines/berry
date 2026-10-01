using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Threading;

// The job handle is never inherited. Windows closes it if this supervisor dies.
// JOB_LIST assigns the child at creation, with no suspended-but-unowned interval.
public static class EvaluationJob {
  [StructLayout(LayoutKind.Sequential)] struct IO { public ulong a, b, c, d, e, f; }
  [StructLayout(LayoutKind.Sequential)] struct Basic {
    public long processTime, jobTime; public uint flags; public UIntPtr min, max;
    public uint active; public UIntPtr affinity; public uint priority, scheduling;
  }
  [StructLayout(LayoutKind.Sequential)] struct Limits { public Basic basic; public IO io; public UIntPtr a, b, c, d; }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct Startup {
    public int cb; public string reserved, desktop, title; public uint x,y,cx,cy,charsX,charsY,fill,flags;
    public ushort show, reservedSize; public IntPtr reservedBytes, input, output, error;
  }
  [StructLayout(LayoutKind.Sequential)] struct Extended { public Startup startup; public IntPtr attributes; }
  [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process, thread; public uint pid, tid; }
  [DllImport("kernel32", SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr security, string name);
  [DllImport("kernel32", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits info, int size);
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
  public static int Main(string[] args) {
    IntPtr job = IntPtr.Zero, list = IntPtr.Zero, handles = IntPtr.Zero;
    ProcessInfo child = new ProcessInfo();
    try {
      if (args.Length != 3) throw new ArgumentException("Expected timeout, working directory and command line");
      int timeout = int.Parse(args[0]); if (timeout <= 0) throw new ArgumentException("Invalid deadline");
      job = CreateJobObject(IntPtr.Zero, null); Check(job != IntPtr.Zero);
      Limits limits = new Limits(); limits.basic.flags = 0x2000; // KILL_ON_JOB_CLOSE
      Check(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(Limits))));
      IntPtr size = IntPtr.Zero; InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
      list = Marshal.AllocHGlobal(size); Check(InitializeProcThreadAttributeList(list, 1, 0, ref size));
      handles = Marshal.AllocHGlobal(IntPtr.Size); Marshal.WriteIntPtr(handles, job);
      Check(UpdateProcThreadAttribute(list, 0, new IntPtr(0x2000d), handles, new IntPtr(IntPtr.Size), IntPtr.Zero, IntPtr.Zero));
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
        if (lost.WaitOne(0)) return 125;
        if (clock.ElapsedMilliseconds >= timeout) return 124;
      }
      uint code; Check(GetExitCodeProcess(child.process, out code)); return unchecked((int)code);
    } catch (Exception error) { Console.Error.WriteLine(error.ToString()); return 126; }
    finally {
      if (job != IntPtr.Zero) CloseHandle(job);
      if (child.thread != IntPtr.Zero) CloseHandle(child.thread);
      if (child.process != IntPtr.Zero) CloseHandle(child.process);
      if (list != IntPtr.Zero) { DeleteProcThreadAttributeList(list); Marshal.FreeHGlobal(list); }
      if (handles != IntPtr.Zero) Marshal.FreeHGlobal(handles);
    }
  }
}
