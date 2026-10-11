using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
public static class CloseWidget {
  delegate bool Visitor(IntPtr window,IntPtr state);
  [DllImport("user32.dll")] static extern bool EnumWindows(Visitor visit,IntPtr state);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window,out uint pid);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window,StringBuilder text,int size);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window,uint message,IntPtr w,IntPtr l);
  public static int Main(string[] args) {
    if(args.Length!=1 || Path.GetFileName(args[0])!="BerryTemperature.exe")return 2;
    foreach(var process in Process.GetProcessesByName("BerryTemperature"))using(process) {
      if(!String.Equals(process.MainModule.FileName,Path.GetFullPath(args[0]),StringComparison.OrdinalIgnoreCase))continue;
      int id=process.Id;
      EnumWindows(delegate(IntPtr window,IntPtr state) {
        uint owner;GetWindowThreadProcessId(window,out owner);
        var text=new StringBuilder(256);GetWindowText(window,text,text.Capacity);
        if(owner==id && text.ToString()=="Температура · Berry")PostMessage(window,0x0010,IntPtr.Zero,IntPtr.Zero);
        return true;
      },IntPtr.Zero);
      if(!process.WaitForExit(5000))return 1;
    }
    return 0;
  }
}
