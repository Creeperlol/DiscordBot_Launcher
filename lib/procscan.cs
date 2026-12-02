// Lists running processes with their parent PID, start time, working directory and command line.
// server.js compiles this once (with the csc.exe that ships with Windows) and uses it to find
// bots that were started outside the launcher, e.g. with `npm start` in a VS Code terminal.
// Output: one line per process, tab-separated: pid, parentPid, startTimeMs, name, cwd, commandLine
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

static class ProcScan {
  [StructLayout(LayoutKind.Sequential)]
  struct ProcessBasicInformation {
    public IntPtr ExitStatus, PebBaseAddress, AffinityMask, BasePriority, UniqueProcessId, InheritedFromUniqueProcessId;
  }

  [DllImport("ntdll.dll")]
  static extern int NtQueryInformationProcess(IntPtr process, int infoClass, ref ProcessBasicInformation info, int size, out int returned);
  [DllImport("kernel32.dll")]
  static extern IntPtr OpenProcess(int access, bool inherit, int pid);
  [DllImport("kernel32.dll")]
  static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")]
  static extern bool ReadProcessMemory(IntPtr process, IntPtr address, byte[] buffer, IntPtr size, out IntPtr read);

  const int PROCESS_QUERY_INFORMATION = 0x0400, PROCESS_VM_READ = 0x0010;

  static byte[] Read(IntPtr h, IntPtr address, int size) {
    byte[] buf = new byte[size];
    IntPtr read;
    if (!ReadProcessMemory(h, address, buf, (IntPtr)size, out read) || (int)read != size) throw new Exception();
    return buf;
  }

  // Reads a UNICODE_STRING (64-bit layout) from the target process
  static string ReadUnicodeString(IntPtr h, IntPtr address) {
    byte[] us = Read(h, address, 16);
    int length = BitConverter.ToUInt16(us, 0);
    IntPtr buffer = (IntPtr)BitConverter.ToInt64(us, 8);
    if (length == 0 || buffer == IntPtr.Zero) return "";
    return Encoding.Unicode.GetString(Read(h, buffer, length));
  }

  static string Clean(string s) {
    return (s ?? "").Replace('\t', ' ').Replace('\r', ' ').Replace('\n', ' ');
  }

  static void Main(string[] args) {
    var names = new System.Collections.Generic.HashSet<string>(StringComparer.OrdinalIgnoreCase);
    foreach (string a in args) names.Add(a);
    var output = new StringBuilder();

    foreach (Process p in Process.GetProcesses()) {
      try {
        if (names.Count > 0 && !names.Contains(p.ProcessName)) continue;
        IntPtr h = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, false, p.Id);
        if (h == IntPtr.Zero) continue;
        try {
          var pbi = new ProcessBasicInformation();
          int ret;
          if (NtQueryInformationProcess(h, 0, ref pbi, Marshal.SizeOf(pbi), out ret) != 0) continue;
          // PEB.ProcessParameters is at 0x20; in RTL_USER_PROCESS_PARAMETERS the current
          // directory is at 0x38 and the command line at 0x70 (64-bit layouts)
          IntPtr parameters = (IntPtr)BitConverter.ToInt64(Read(h, pbi.PebBaseAddress + 0x20, 8), 0);
          string cwd = ReadUnicodeString(h, parameters + 0x38);
          string cmd = ReadUnicodeString(h, parameters + 0x70);
          long started = 0;
          try { started = (long)(p.StartTime.ToUniversalTime() - new DateTime(1970, 1, 1)).TotalMilliseconds; } catch { }
          output.Append(p.Id).Append('\t')
                .Append((long)pbi.InheritedFromUniqueProcessId).Append('\t')
                .Append(started).Append('\t')
                .Append(Clean(p.ProcessName)).Append('\t')
                .Append(Clean(cwd)).Append('\t')
                .Append(Clean(cmd)).Append('\n');
        } finally {
          CloseHandle(h);
        }
      } catch {
        // process exited, access denied, 32-bit process, ... - skip it
      }
    }
    var stdout = Console.OpenStandardOutput();
    byte[] bytes = new UTF8Encoding(false).GetBytes(output.ToString());
    stdout.Write(bytes, 0, bytes.Length);
  }
}
