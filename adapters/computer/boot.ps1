$ErrorActionPreference = 'Stop'
# Query the kernel's boot GUID, not wall time minus uptime: clock corrections
# must never be interpreted as proof that another process has terminated.
# SYSTEM_BOOT_ENVIRONMENT_INFORMATION is declared by System Informer's phnt.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class BerryProcessBoot {
    [DllImport("ntdll.dll")]
    private static extern int NtQuerySystemInformation(int kind, [Out] byte[] data, int size, out int length);
    public static string Read() {
        var data = new byte[32];
        int length;
        if (NtQuerySystemInformation(90, data, data.Length, out length) != 0 || length < 16)
            throw new InvalidOperationException("Kernel boot identity is unavailable");
        var identity = new byte[16];
        Array.Copy(data, identity, identity.Length);
        return new Guid(identity).ToString("D");
    }
}
'@
$registry = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SOFTWARE\Microsoft\Cryptography')
try {
    @{host = [string]$registry.GetValue('MachineGuid'); boot = [BerryProcessBoot]::Read()} | ConvertTo-Json -Compress
} finally {
    if ($registry) { $registry.Dispose() }
}
