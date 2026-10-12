param([string]$Installation = 'C:\Berry', [string]$Arguments = '')
$ErrorActionPreference = 'Stop'
# Ask Windows for this user's normal environment. npm/WSL's temporary PATH,
# HOME and toolchain variables are not application configuration.
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
public static class DesktopLaunch {
    [DllImport("userenv.dll", SetLastError = true)]
    static extern bool CreateEnvironmentBlock(out IntPtr block, IntPtr token, bool inherit);
    [DllImport("userenv.dll")]
    static extern bool DestroyEnvironmentBlock(IntPtr block);
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct StartupInfo {
        public int size; public string reserved, desktop, title;
        public int x, y, width, height, columns, rows, fill, flags;
        public short show, reservedSize; public IntPtr reservedBytes, input, output, error;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo { public IntPtr process, thread; public int processId, threadId; }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcess(string executable, StringBuilder commandLine,
        IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles,
        int flags, IntPtr environment, string directory, ref StartupInfo startup, out ProcessInfo process);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);
    public static int Start(string executable, string directory, string arguments) {
        using (var user = WindowsIdentity.GetCurrent()) {
            IntPtr block;
            if (!CreateEnvironmentBlock(out block, user.Token, false)) throw new Win32Exception();
            try {
                var startup = new StartupInfo { size = Marshal.SizeOf(typeof(StartupInfo)) };
                ProcessInfo child;
                // DETACHED_PROCESS | CREATE_UNICODE_ENVIRONMENT. No console or
                // inherited pipe handles may keep the npm/WSL updater alive.
                if (!CreateProcess(executable, new StringBuilder("\"" + executable + "\" " + arguments),
                    IntPtr.Zero, IntPtr.Zero, false, 0x8 | 0x400, block, directory, ref startup, out child))
                    throw new Win32Exception();
                CloseHandle(child.thread); CloseHandle(child.process);
                return child.processId;
            } finally { DestroyEnvironmentBlock(block); }
        }
    }
}
'@
$directory = [IO.Path]::GetFullPath($Installation)
$child = [DesktopLaunch]::Start((Join-Path $directory 'Berry.exe'), $directory, $Arguments)
@{action = 'Launch Berry'; installation = $directory; pid = $child; environment = 'Windows user'} | ConvertTo-Json -Compress
