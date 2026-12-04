param([Parameter(Mandatory)][int]$OwnerProcessId)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class MinionProcessSnapshot {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct Entry {
        public uint Size, Usage, Pid;
        public UIntPtr Heap;
        public uint Module, Threads, Parent;
        public int Priority;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
    }
    public class ProcessInfo {
        public uint Pid, Parent;
        public string Name;
    }
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool Process32FirstW(IntPtr snapshot, ref Entry entry);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool Process32NextW(IntPtr snapshot, ref Entry entry);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    public static ProcessInfo[] Read() {
        IntPtr handle = CreateToolhelp32Snapshot(2, 0);
        if (handle == new IntPtr(-1)) throw new System.ComponentModel.Win32Exception();
        try {
            var entry = new Entry { Size = (uint)Marshal.SizeOf(typeof(Entry)) };
            if (!Process32FirstW(handle, ref entry)) throw new System.ComponentModel.Win32Exception();
            var entries = new List<ProcessInfo>();
            do {
                entries.Add(new ProcessInfo { Pid = entry.Pid, Parent = entry.Parent, Name = entry.Name });
            } while (Process32NextW(handle, ref entry));
            return entries.ToArray();
        } finally { CloseHandle(handle); }
    }
}
'@

$owner = [Diagnostics.Process]::GetProcessById($OwnerProcessId)
$sessionId = $owner.SessionId
$previous = @{}
$observed = @{}
$initial = $true
'{"event":"browser-watch-ready"}'
while (!$owner.HasExited) {
    $current = @{}
    foreach ($entry in [MinionProcessSnapshot]::Read()) { $current[$entry.Pid] = $entry }
    foreach ($entry in $current.Values) {
        if ($entry.Name -notmatch '^(msedge|chrome|WerFault|WerFaultSecure)\.exe$' -or $observed.ContainsKey($entry.Pid)) { continue }
        try {
            $process = [Diagnostics.Process]::GetProcessById([int]$entry.Pid)
            if ($process.SessionId -ne $sessionId) { $process.Dispose(); continue }
        } catch { continue }
        try { $null = $process.Handle } catch {}
        $parents = @()
        $parentId = $entry.Parent
        while ($parentId -and $parents.Count -lt 12) {
            $parent = $current[$parentId]
            if (!$parent) { $parent = $previous[$parentId] }
            $parents += @{ pid = $parentId; name = $parent.Name }
            if (!$parent -or $parent.Parent -eq $parentId) { break }
            $parentId = $parent.Parent
        }
        $observed[$entry.Pid] = @{ Name = $entry.Name; Process = $process }
        @{ event = 'browser-process-seen'; processId = $entry.Pid; name = $entry.Name; ancestors = $parents; alreadyRunning = $initial } | ConvertTo-Json -Compress -Depth 4
    }
    foreach ($observedId in @($observed.Keys)) {
        if ($current.ContainsKey($observedId) -and $current[$observedId].Name -eq $observed[$observedId].Name) { continue }
        $record = $observed[$observedId]
        $exitCode = $null
        try { $exitCode = $record.Process.ExitCode } catch {}
        $record.Process.Dispose()
        @{ event = 'browser-process-gone'; processId = $observedId; name = $record.Name; exitCode = $exitCode } | ConvertTo-Json -Compress
        $observed.Remove($observedId)
    }
    $initial = $false
    $previous = $current
    Start-Sleep -Milliseconds 500
}
