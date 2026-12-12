// Simployees box: runs one program inside a Windows AppContainer (no capabilities: no network, no access to the user's
// files unless granted) inside a Job Object (memory and process limits; every descendant dies with the box).
// Built by the Simployees server with the .NET Framework csc.exe that ships with Windows. No installation.
//
// Usage: simployees-box.exe --name <container> --grant <dir> [--grant-read <dir>]... --timeout-ms <n> --mem-mb <n>
//                      --procs <n> [--env K=V]... -- <absolute program> [args...]
// Exit codes: the program's own; 124 timeout; 125 the box itself failed (message on stderr).
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;

static class SimployeesBox
{
    [StructLayout(LayoutKind.Sequential)] struct SECURITY_CAPABILITIES { public IntPtr AppContainerSid; public IntPtr Capabilities; public uint CapabilityCount; public uint Reserved; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct STARTUPINFO {
        public int cb; public string lpReserved; public string lpDesktop; public string lpTitle; public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError; }
    [StructLayout(LayoutKind.Sequential)] struct STARTUPINFOEX { public STARTUPINFO StartupInfo; public IntPtr lpAttributeList; }
    [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
    [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public uint LimitFlags; public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
        public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass, SchedulingClass; }
    [StructLayout(LayoutKind.Sequential)] struct IO_COUNTERS { public ulong a, b, c, d, e, f; }
    [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation; public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed; }

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)] static extern int CreateAppContainerProfile(string name, string display, string desc, IntPtr caps, uint count, out IntPtr sid);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode)] static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool ConvertSidToStringSid(IntPtr sid, out string s);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attr, IntPtr value, IntPtr size, IntPtr prev, IntPtr ret);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcess(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFOEX si, out PROCESS_INFORMATION pi);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr a, string name);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int cls, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, int size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr proc);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr t);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr h, uint ms);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr GetStdHandle(int n);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int cls, IntPtr info, int len, IntPtr ret);
    static string JobPids(IntPtr job)
    {
        IntPtr buf = Marshal.AllocHGlobal(8 + 8 * 256);
        try
        {
            if (!QueryInformationJobObject(job, 3, buf, 8 + 8 * 256, IntPtr.Zero)) return "?";
            int n = Marshal.ReadInt32(buf, 4); var sb = new StringBuilder();
            for (int k = 0; k < n; k++) sb.Append(Marshal.ReadInt64(buf, 8 + 8 * k)).Append(' ');
            return sb.ToString();
        }
        finally { Marshal.FreeHGlobal(buf); }
    }

    const uint EXTENDED_STARTUPINFO_PRESENT = 0x80000, CREATE_SUSPENDED = 0x4, CREATE_UNICODE_ENVIRONMENT = 0x400, CREATE_NO_WINDOW = 0x08000000;
    const int STARTF_USESTDHANDLES = 0x100;
    const int SECURITY_CAPABILITIES_ATTR = 0x00020009;
    const uint KILL_ON_JOB_CLOSE = 0x2000, ACTIVE_PROCESS = 0x8, PROCESS_MEMORY = 0x100, JOB_MEMORY = 0x200, DIE_ON_UNHANDLED = 0x400;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct PROCESSENTRY32 {
        public int dwSize, cntUsage, th32ProcessID; public IntPtr th32DefaultHeapID; public int th32ModuleID, cntThreads, th32ParentProcessID, pcPriClassBase, dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile; }
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, int pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32First(IntPtr snap, ref PROCESSENTRY32 e);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32Next(IntPtr snap, ref PROCESSENTRY32 e);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr h, uint code);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetProcessTimes(IntPtr h, out long create, out long exit, out long kernel, out long user);

    // Descendants of the program, found by parent process id and kept only if they started after the box (so a reused
    // process id is never mistaken for one). Children can leave a job on Windows; they cannot leave this list.
    static readonly HashSet<int> tree = new HashSet<int>();
    static long boxStart;
    static long Started(int pid)
    {
        IntPtr h = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
        if (h == IntPtr.Zero) return 0;
        long c, e, k, u; bool ok = GetProcessTimes(h, out c, out e, out k, out u); CloseHandle(h);
        return ok ? c : 0;
    }
    static void Track()
    {
        IntPtr snap = CreateToolhelp32Snapshot(2, 0);
        if (snap == (IntPtr)(-1)) return;
        var all = new List<PROCESSENTRY32>();
        var e = new PROCESSENTRY32 { dwSize = Marshal.SizeOf(typeof(PROCESSENTRY32)) };
        if (Process32First(snap, ref e)) do { all.Add(e); } while (Process32Next(snap, ref e));
        CloseHandle(snap);
        bool grew = true;
        lock (tree) while (grew)
        {
            grew = false;
            foreach (var p in all)
            {
                if (tree.Contains(p.th32ProcessID) || !tree.Contains(p.th32ParentProcessID)) continue;
                long st = Started(p.th32ProcessID);
                if (Environment.GetEnvironmentVariable("SIMPLOYEES_BOX_DEBUG") == "1") Console.Error.WriteLine("simployees-box: candidate " + p.th32ProcessID + " " + p.szExeFile + " parent " + p.th32ParentProcessID + " started " + st + " box " + boxStart);
                if (st >= boxStart) { tree.Add(p.th32ProcessID); grew = true; }
            }
        }
    }
    static void KillTree()
    {
        for (int round = 0; round < 3; round++)
        {
            Track();
            lock (tree) foreach (int pid in tree)
            {
                IntPtr h = OpenProcess(0x0001, false, pid); // PROCESS_TERMINATE
                bool ok = h != IntPtr.Zero && TerminateProcess(h, 137);
                int err = Marshal.GetLastWin32Error();
                if (h != IntPtr.Zero) CloseHandle(h);
                if (Environment.GetEnvironmentVariable("SIMPLOYEES_BOX_DEBUG") == "1") Console.Error.WriteLine("simployees-box: kill " + pid + (ok ? " ok" : " FAILED " + err));
            }
        }
    }

    static int Fail(string m) { Console.Error.WriteLine("simployees-box: " + m); return 125; }

    static string Quote(string a)
    {
        if (a.Length > 0 && a.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return a;
        var sb = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in a)
        {
            if (c == '\\') { slashes++; continue; }
            if (c == '"') { sb.Append('\\', slashes * 2 + 1); sb.Append('"'); }
            else { sb.Append('\\', slashes); sb.Append(c); }
            slashes = 0;
        }
        sb.Append('\\', slashes * 2).Append('"');
        return sb.ToString();
    }

    static void Grant(string dir, SecurityIdentifier sid, FileSystemRights rights)
    {
        var di = new DirectoryInfo(dir);
        var acl = di.GetAccessControl();
        acl.AddAccessRule(new FileSystemAccessRule(sid, rights, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
        di.SetAccessControl(acl);
    }

    static int Main(string[] argv)
    {
        string name = null; var grants = new List<string>(); var reads = new List<string>(); var env = new List<string>();
        uint timeout = 120000; ulong memMb = 1024; uint procs = 32; int i = 0;
        for (; i < argv.Length && argv[i] != "--"; i++)
        {
            string v = i + 1 < argv.Length ? argv[i + 1] : null;
            switch (argv[i])
            {
                case "--name": name = v; i++; break;
                case "--grant": grants.Add(v); i++; break;
                case "--grant-read": reads.Add(v); i++; break;
                case "--env": env.Add(v); i++; break;
                case "--timeout-ms": timeout = uint.Parse(v); i++; break;
                case "--mem-mb": memMb = ulong.Parse(v); i++; break;
                case "--procs": procs = uint.Parse(v); i++; break;
                default: return Fail("unknown option " + argv[i]);
            }
        }
        if (name == null || grants.Count == 0 || i + 1 >= argv.Length) return Fail("usage: --name N --grant DIR ... -- PROGRAM [ARGS]");
        string program = argv[i + 1];
        if (!Path.IsPathRooted(program)) return Fail("the program must be an absolute path");
        var cmd = new StringBuilder(Quote(program));
        for (int k = i + 2; k < argv.Length; k++) cmd.Append(' ').Append(Quote(argv[k]));

        IntPtr sid;
        int hr = CreateAppContainerProfile(name, name, "Simployees employee sandbox", IntPtr.Zero, 0, out sid);
        if (hr == unchecked((int)0x800700B7)) hr = DeriveAppContainerSidFromAppContainerName(name, out sid);
        if (hr != 0) return Fail("could not create the AppContainer (0x" + hr.ToString("x8") + ")");
        string sidStr;
        if (!ConvertSidToStringSid(sid, out sidStr)) return Fail("bad container SID");
        var sec = new SecurityIdentifier(sidStr);
        try
        {
            foreach (var g in grants) Grant(g, sec, FileSystemRights.Modify | FileSystemRights.Synchronize);
            foreach (var r in reads) Grant(r, sec, FileSystemRights.ReadAndExecute | FileSystemRights.Synchronize);
        }
        catch (Exception e) { return Fail("could not grant the workspace: " + e.Message); }

        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        var lim = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        lim.BasicLimitInformation.LimitFlags = KILL_ON_JOB_CLOSE | ACTIVE_PROCESS | PROCESS_MEMORY | JOB_MEMORY | DIE_ON_UNHANDLED;
        lim.BasicLimitInformation.ActiveProcessLimit = procs;
        lim.ProcessMemoryLimit = (UIntPtr)(memMb * 1024 * 1024);
        lim.JobMemoryLimit = (UIntPtr)(memMb * 1024 * 1024);
        if (job == IntPtr.Zero || !SetInformationJobObject(job, 9, ref lim, Marshal.SizeOf(lim))) return Fail("could not set up the job object: " + new Win32Exception().Message);

        var caps = new SECURITY_CAPABILITIES { AppContainerSid = sid, Capabilities = IntPtr.Zero, CapabilityCount = 0, Reserved = 0 };
        IntPtr capsPtr = Marshal.AllocHGlobal(Marshal.SizeOf(caps));
        Marshal.StructureToPtr(caps, capsPtr, false);
        IntPtr size = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
        IntPtr list = Marshal.AllocHGlobal(size);
        if (!InitializeProcThreadAttributeList(list, 1, 0, ref size)) return Fail("attribute list: " + new Win32Exception().Message);
        if (!UpdateProcThreadAttribute(list, 0, (IntPtr)SECURITY_CAPABILITIES_ATTR, capsPtr, (IntPtr)Marshal.SizeOf(caps), IntPtr.Zero, IntPtr.Zero))
            return Fail("security capabilities: " + new Win32Exception().Message);

        var si = new STARTUPINFOEX();
        si.StartupInfo.cb = Marshal.SizeOf(si);
        si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        si.StartupInfo.hStdInput = GetStdHandle(-10); si.StartupInfo.hStdOutput = GetStdHandle(-11); si.StartupInfo.hStdError = GetStdHandle(-12);
        si.lpAttributeList = list;

        var block = new StringBuilder();
        foreach (var e in env) block.Append(e).Append('\0');
        block.Append('\0');
        // a UTF-16 block of NAME=VALUE\0 ... \0, sorted by name as CreateProcess expects
        env.Sort(StringComparer.OrdinalIgnoreCase);
        block.Clear();
        foreach (var e in env) block.Append(e).Append('\0');
        block.Append('\0');
        byte[] bytes = Encoding.Unicode.GetBytes(block.ToString());
        IntPtr envPtr = Marshal.AllocHGlobal(bytes.Length + 2);
        Marshal.Copy(bytes, 0, envPtr, bytes.Length);
        Marshal.WriteInt16(envPtr, bytes.Length, 0);

        PROCESS_INFORMATION pi;
        if (!CreateProcess(program, cmd, IntPtr.Zero, IntPtr.Zero, true, EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW,
                envPtr, grants[0], ref si, out pi))
        { int err = Marshal.GetLastWin32Error(); return Fail("could not start " + program + ": " + new Win32Exception(err).Message + " (" + err + ")"); }
        if (!AssignProcessToJobObject(job, pi.hProcess)) { TerminateJobObject(job, 125); return Fail("could not assign the job: " + new Win32Exception().Message); }
        long c0, e0, k0, u0; GetProcessTimes(pi.hProcess, out c0, out e0, out k0, out u0);
        boxStart = c0; lock (tree) tree.Add(pi.dwProcessId);
        ResumeThread(pi.hThread);
        var watch = new System.Threading.Thread(() => { for (;;) { Track(); System.Threading.Thread.Sleep(200); } }) { IsBackground = true };
        watch.Start();
        uint w = WaitForSingleObject(pi.hProcess, timeout);
        if (w != 0 && Environment.GetEnvironmentVariable("SIMPLOYEES_BOX_DEBUG") == "1") Console.Error.WriteLine("simployees-box: job pids " + JobPids(job));
        if (w != 0) { KillTree(); TerminateJobObject(job, 124); Console.Error.WriteLine("simployees-box: timed out after " + timeout + " ms; every process in the box was stopped"); return 124; }
        uint code;
        GetExitCodeProcess(pi.hProcess, out code);
        KillTree(); // descendants never outlive the program, inside the job or not
        TerminateJobObject(job, code);
        return (int)code;
    }
}
