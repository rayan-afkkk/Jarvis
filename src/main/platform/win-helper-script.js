'use strict';
// PowerShell helper that stays running and executes JSON commands from stdin.
// Uses SendInput for mouse/keyboard and Core Audio for volume. Written to a temp file at runtime.

module.exports = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Threading;

public static class JInput {
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public InputUnion U; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }

  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

  public static void Init() { try { SetProcessDPIAware(); } catch {} }

  static void Send(INPUT[] arr) { SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT))); }

  static INPUT Mouse(uint flags, uint data) {
    INPUT i = new INPUT(); i.type = 0; i.U.mi.dwFlags = flags; i.U.mi.mouseData = data; return i;
  }
  static INPUT Key(ushort vk, ushort scan, uint flags) {
    INPUT i = new INPUT(); i.type = 1; i.U.ki.wVk = vk; i.U.ki.wScan = scan; i.U.ki.dwFlags = flags; return i;
  }

  public static void Move(int x, int y) { SetCursorPos(x, y); }

  public static int[] Cursor() { POINT p; GetCursorPos(out p); return new int[] { p.X, p.Y }; }

  public static void Click(string button, int count) {
    uint down = 0x0002, up = 0x0004;
    if (button == "right") { down = 0x0008; up = 0x0010; }
    if (button == "middle") { down = 0x0020; up = 0x0040; }
    for (int c = 0; c < count; c++) {
      Send(new INPUT[] { Mouse(down, 0), Mouse(up, 0) });
      Thread.Sleep(60);
    }
  }

  public static void Scroll(int notches) {
    Send(new INPUT[] { Mouse(0x0800, unchecked((uint)(notches * 120))) });
  }

  // The ghost has its own pointer: borrow the real one for a few milliseconds, then put it back where the user left it.
  public static void Tap(int x, int y, string button, int count) {
    POINT old; GetCursorPos(out old);
    uint down = 0x0002, up = 0x0004;
    if (button == "right") { down = 0x0008; up = 0x0010; }
    SetCursorPos(x, y);
    Thread.Sleep(14);
    for (int c = 0; c < count; c++) {
      Send(new INPUT[] { Mouse(down, 0), Mouse(up, 0) });
      if (c + 1 < count) Thread.Sleep(45);
    }
    Thread.Sleep(12);
    SetCursorPos(old.X, old.Y);
  }

  public static void TapScroll(int x, int y, int notches) {
    POINT old; GetCursorPos(out old);
    SetCursorPos(x, y);
    Thread.Sleep(12);
    Send(new INPUT[] { Mouse(0x0800, unchecked((uint)(notches * 120))) });
    Thread.Sleep(12);
    SetCursorPos(old.X, old.Y);
  }

  // Types in small bursts: much faster than one key at a time, and apps still keep up.
  public static void Type(string text) {
    var batch = new System.Collections.Generic.List<INPUT>();
    foreach (char ch in text) {
      if (ch == '\r') continue;
      if (ch == '\n') {
        if (batch.Count > 0) { Send(batch.ToArray()); batch.Clear(); }
        Keys(new ushort[] { 0x0D });
        continue;
      }
      batch.Add(Key(0, ch, 0x0004));
      batch.Add(Key(0, ch, 0x0004 | 0x0002));
      if (batch.Count >= 32) { Send(batch.ToArray()); batch.Clear(); Thread.Sleep(6); }
    }
    if (batch.Count > 0) Send(batch.ToArray());
  }

  public static void Keys(ushort[] vks) {
    foreach (ushort vk in vks) { Send(new INPUT[] { Key(vk, 0, IsExt(vk) ? 0x0001u : 0u) }); Thread.Sleep(15); }
    for (int i = vks.Length - 1; i >= 0; i--) { Send(new INPUT[] { Key(vks[i], 0, (IsExt(vks[i]) ? 0x0001u : 0u) | 0x0002u) }); Thread.Sleep(15); }
  }

  static bool IsExt(ushort vk) {
    return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5C || (vk >= 0xA6 && vk <= 0xB7);
  }
}

[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int f(); int g(); int h(); int i();
  int SetMasterVolumeLevelScalar(float fLevel, Guid pguidEventContext);
  int j();
  int GetMasterVolumeLevelScalar(out float pfLevel);
  int k(); int l(); int m(); int n();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, Guid pguidEventContext);
  int GetMute(out bool pbMute);
}
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref Guid id, int clsCtx, int activationParams, out IAudioEndpointVolume aev); }
[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int f(); int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorComObject { }

public static class JAudio {
  static IAudioEndpointVolume Vol() {
    var enumerator = new MMDeviceEnumeratorComObject() as IMMDeviceEnumerator;
    IMMDevice dev = null;
    Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(0, 1, out dev));
    IAudioEndpointVolume epv = null;
    var iid = typeof(IAudioEndpointVolume).GUID;
    Marshal.ThrowExceptionForHR(dev.Activate(ref iid, 23, 0, out epv));
    return epv;
  }
  public static float Get() { float v = 0; Marshal.ThrowExceptionForHR(Vol().GetMasterVolumeLevelScalar(out v)); return v; }
  public static void Set(float v) { Marshal.ThrowExceptionForHR(Vol().SetMasterVolumeLevelScalar(v, Guid.Empty)); }
  public static void Mute(bool m) { Marshal.ThrowExceptionForHR(Vol().SetMute(m, Guid.Empty)); }
}
"@

# UI Automation (optional): lists clickable elements of the foreground window so the ghost can click exactly.
$script:uia = $false
try {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  Add-Type -AssemblyName WindowsBase
  $refs = foreach ($n in 'UIAutomationClient', 'UIAutomationTypes', 'WindowsBase') {
    ([AppDomain]::CurrentDomain.GetAssemblies() | Where-Object { $_.GetName().Name -eq $n } | Select-Object -First 1).Location
  }
  Add-Type -ReferencedAssemblies $refs -TypeDefinition @"
using System;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;
using System.Windows.Automation;

public static class JUia {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  static System.Collections.Generic.List<AutomationElement> last = new System.Collections.Generic.List<AutomationElement>();

  // Act on an element from the last list without touching the mouse. Returns how, or "" when it has no usable pattern.
  public static string Act(int i, string action, int timeoutMs) {
    var list = last;
    if (i < 0 || i >= list.Count) return "";
    var e = list[i];
    string res = "";
    var t = new Thread(() => { try { res = DoAct(e, action); } catch { res = ""; } });
    t.IsBackground = true;
    t.Start();
    // Invoking a button that opens a modal dialog can block until the dialog closes: it did run.
    if (!t.Join(timeoutMs)) return "invoked";
    return res;
  }

  static string DoAct(AutomationElement e, string action) {
    object p;
    var ct = e.Current.ControlType;
    bool field = ct == ControlType.Edit || ct == ControlType.Document;
    if (action == "focus" || field) {
      if (!e.Current.IsKeyboardFocusable) return "";
      e.SetFocus();
      return "focused";
    }
    if (e.TryGetCurrentPattern(InvokePattern.Pattern, out p)) { ((InvokePattern)p).Invoke(); return "invoked"; }
    if (e.TryGetCurrentPattern(TogglePattern.Pattern, out p)) { ((TogglePattern)p).Toggle(); return "toggled"; }
    // Selecting a list row is not the same as clicking it (it would not open it), so rows fall back to a click.
    bool row = ct == ControlType.ListItem || ct == ControlType.TreeItem || ct == ControlType.DataItem;
    if (!row && e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p)) { ((SelectionItemPattern)p).Select(); return "selected"; }
    if (!row && e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out p)) {
      var ec = (ExpandCollapsePattern)p;
      if (ec.Current.ExpandCollapseState == ExpandCollapseState.Expanded) ec.Collapse(); else ec.Expand();
      return "expanded";
    }
    return "";
  }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);

  static string Esc(string s) {
    if (s == null) return "";
    var sb = new StringBuilder();
    foreach (char c in s) {
      if (c == '"' || c == '\\') { sb.Append('\\'); sb.Append(c); }
      else if (c < (char)32) sb.Append(' ');
      else sb.Append(c);
    }
    return sb.ToString();
  }

  public static string Elements(int max, int budgetMs) {
    IntPtr h = GetForegroundWindow();
    var title = new StringBuilder(512);
    string items = "[]";
    bool timedOut = false;
    if (h != IntPtr.Zero) {
      GetWindowText(h, title, 512);
      string res = null;
      var t = new Thread(() => { try { res = Collect(h, max); } catch { res = "[]"; } });
      t.IsBackground = true;
      t.Start();
      if (t.Join(budgetMs) && res != null) items = res; else timedOut = true;
    }
    string name = title.ToString();
    if (name.Length > 120) name = name.Substring(0, 120);
    return "{\"title\":\"" + Esc(name) + "\",\"timedOut\":" + (timedOut ? "true" : "false") + ",\"items\":" + items + "}";
  }

  static string Collect(IntPtr h, int max) {
    var root = AutomationElement.FromHandle(h);
    ControlType[] types = {
      ControlType.Button, ControlType.Edit, ControlType.Hyperlink, ControlType.MenuItem, ControlType.ListItem,
      ControlType.TabItem, ControlType.CheckBox, ControlType.RadioButton, ControlType.ComboBox, ControlType.TreeItem,
      ControlType.SplitButton, ControlType.DataItem, ControlType.Document
    };
    var conds = new Condition[types.Length];
    for (int i = 0; i < types.Length; i++) conds[i] = new PropertyCondition(AutomationElement.ControlTypeProperty, types[i]);
    var cond = new AndCondition(new OrCondition(conds), new PropertyCondition(AutomationElement.IsOffscreenProperty, false));
    var cr = new CacheRequest();
    cr.Add(AutomationElement.NameProperty);
    cr.Add(AutomationElement.ControlTypeProperty);
    cr.Add(AutomationElement.BoundingRectangleProperty);
    cr.Add(AutomationElement.IsEnabledProperty);
    cr.AutomationElementMode = AutomationElementMode.Full; // keep live references so the ghost can act on them
    AutomationElementCollection all;
    using (cr.Activate()) { all = root.FindAll(TreeScope.Descendants, cond); }
    var sb = new StringBuilder("[");
    var kept = new System.Collections.Generic.List<AutomationElement>();
    int n = 0;
    foreach (AutomationElement e in all) {
      if (n >= max) break;
      var c = e.Cached;
      if (!c.IsEnabled) continue;
      var r = c.BoundingRectangle;
      if (r.IsEmpty || r.Width < 4 || r.Height < 4) continue;
      var ct = c.ControlType;
      string nm = c.Name ?? "";
      if (nm.Length > 50) nm = nm.Substring(0, 50);
      bool field = ct == ControlType.Edit || ct == ControlType.Document || ct == ControlType.ComboBox;
      if (nm.Trim().Length == 0 && !field) continue;
      string type = ct.ProgrammaticName.Replace("ControlType.", "");
      if (n > 0) sb.Append(',');
      kept.Add(e);
      sb.Append("{\"i\":").Append(n).Append(",\"type\":\"").Append(type).Append("\",\"name\":\"").Append(Esc(nm))
        .Append("\",\"l\":").Append((int)r.Left).Append(",\"t\":").Append((int)r.Top)
        .Append(",\"w\":").Append((int)r.Width).Append(",\"h\":").Append((int)r.Height).Append('}');
      n++;
    }
    sb.Append(']');
    last = kept;
    return sb.ToString();
  }
}
"@
  $script:uia = $true
} catch { }

# The window the user is working in (kept separate so a failure here can't affect input).
try {
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class JWin {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);

  public static string Title() {
    IntPtr h = GetForegroundWindow();
    var sb = new StringBuilder(512);
    if (h != IntPtr.Zero) GetWindowText(h, sb, 512);
    return sb.ToString();
  }

  public static int Pid() {
    IntPtr h = GetForegroundWindow();
    uint pid = 0;
    if (h != IntPtr.Zero) GetWindowThreadProcessId(h, out pid);
    return (int)pid;
  }
}
"@
  $script:jwin = $true
} catch { }

# Open windows: list, focus, minimize, close (kept separate so a failure here can't affect input).
try {
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class JWins {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();

  static Dictionary<uint, string> names = new Dictionary<uint, string>();

  static string Esc(string s) {
    var sb = new StringBuilder();
    foreach (char ch in s) {
      if (ch == '"' || ch == '\\') sb.Append('\\').Append(ch);
      else if (ch < 0x20) sb.Append(' ');
      else sb.Append(ch);
    }
    return sb.ToString();
  }

  static string AppName(uint pid) {
    string n;
    if (names.TryGetValue(pid, out n)) return n;
    n = "";
    try {
      var p = System.Diagnostics.Process.GetProcessById((int)pid);
      n = p.ProcessName;
      try { var d = p.MainModule.FileVersionInfo.FileDescription; if (!String.IsNullOrEmpty(d)) n = d; } catch { }
    } catch { }
    names[pid] = n;
    return n;
  }

  public static string List() {
    var sb = new StringBuilder("[");
    IntPtr fg = GetForegroundWindow();
    int n = 0;
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      if (n >= 40 || !IsWindowVisible(h)) return true;
      if (GetWindow(h, 4) != IntPtr.Zero) return true;
      int ex = GetWindowLong(h, -20);
      if ((ex & 0x80) != 0 && (ex & 0x40000) == 0) return true;
      int cloaked = 0;
      try { DwmGetWindowAttribute(h, 14, out cloaked, 4); } catch { }
      if (cloaked != 0) return true;
      var t = new StringBuilder(512);
      GetWindowText(h, t, 512);
      string title = t.ToString();
      if (title.Trim().Length == 0 || title == "Program Manager") return true;
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      if (n > 0) sb.Append(',');
      sb.Append("{\"id\":\"").Append(h.ToInt64()).Append("\",\"title\":\"").Append(Esc(title))
        .Append("\",\"app\":\"").Append(Esc(AppName(pid))).Append("\",\"pid\":").Append(pid)
        .Append(",\"min\":").Append(IsIconic(h) ? "true" : "false")
        .Append(",\"active\":").Append(h == fg ? "true" : "false").Append('}');
      n++;
      return true;
    }, IntPtr.Zero);
    sb.Append(']');
    return sb.ToString();
  }

  public static bool Act(long id, string action) {
    IntPtr h = new IntPtr(id);
    if (action == "close") return PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero);
    if (action == "minimize") return ShowWindow(h, 6);
    if (IsIconic(h)) ShowWindow(h, 9);
    // Windows only lets the foreground app hand focus over; a tap of Alt and joining input queues gets around that.
    keybd_event(0x12, 0, 0, UIntPtr.Zero);
    keybd_event(0x12, 0, 2, UIntPtr.Zero);
    uint pid;
    uint fgThread = GetWindowThreadProcessId(GetForegroundWindow(), out pid);
    uint me = GetCurrentThreadId();
    bool joined = fgThread != me && AttachThreadInput(me, fgThread, true);
    BringWindowToTop(h);
    bool ok = SetForegroundWindow(h);
    if (joined) AttachThreadInput(me, fgThread, false);
    return ok;
  }
}
"@
  $script:jwins = $true
} catch { }

# Now playing (Spotify or any app that shows media controls), through Windows' media session API.
$script:mediaReady = $null
function JAwait($op, [Type]$type) {
  $t = $script:asTask.MakeGenericMethod($type).Invoke($null, @($op))
  $null = $t.Wait(5000)
  return $t.Result
}
function JMediaInit {
  if ($null -ne $script:mediaReady) { return $script:mediaReady }
  try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $script:asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq ('IAsyncOperation' + [char]96 + '1') })[0]
    $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
    $null = [Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType = WindowsRuntime]
    $script:mediaMgr = JAwait ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
    $script:mediaReady = $null -ne $script:mediaMgr
  } catch { $script:mediaReady = $false }
  return $script:mediaReady
}
function JMediaSession {
  $all = @($script:mediaMgr.GetSessions())
  if ($all.Count -eq 0) { return $null }
  $playing = @($all | Where-Object { [int]$_.GetPlaybackInfo().PlaybackStatus -eq 4 })
  $spotify = @($all | Where-Object { $_.SourceAppUserModelId -match 'spotify' })
  if (($playing | Where-Object { $_.SourceAppUserModelId -match 'spotify' })) { return @($playing | Where-Object { $_.SourceAppUserModelId -match 'spotify' })[0] }
  if ($playing.Count) { return $playing[0] }
  $cur = $script:mediaMgr.GetCurrentSession()
  if ($cur) { return $cur }
  if ($spotify.Count) { return $spotify[0] }
  return $all[0]
}
$script:artKey = ''
$script:art = $null

[JInput]::Init()
[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line.Trim() -eq '') { continue }
  $id = $null
  try {
    $c = $line | ConvertFrom-Json
    $id = $c.id
    $result = $null
    switch ($c.op) {
      'move'   { [JInput]::Move([int]$c.x, [int]$c.y) }
      'click'  { if ($null -ne $c.x) { [JInput]::Move([int]$c.x, [int]$c.y); Start-Sleep -Milliseconds 40 }; [JInput]::Click([string]$c.button, [int]$c.count) }
      'scroll' { [JInput]::Scroll([int]$c.notches) }
      'tap'    { [JInput]::Tap([int]$c.x, [int]$c.y, [string]$c.button, [int]$c.count) }
      'tapscroll' { [JInput]::TapScroll([int]$c.x, [int]$c.y, [int]$c.notches) }
      'uiact'  { if ($script:uia) { $result = [JUia]::Act([int]$c.i, [string]$c.action, 1500) } else { $result = '' } }
      'type'   { [JInput]::Type([string]$c.text) }
      'keys'   { [JInput]::Keys([uint16[]]$c.vks) }
      'cursor' { $result = [JInput]::Cursor() }
      'getvol' { $result = [math]::Round([JAudio]::Get() * 100) }
      'setvol' { [JAudio]::Set([float]([math]::Max(0, [math]::Min(100, [double]$c.level)) / 100)) }
      'mute'   { [JAudio]::Mute([bool]$c.on) }
      'apps'   { $result = @(Get-StartApps | Select-Object Name, AppID) }
      'elements' { if ($script:uia) { $result = [JUia]::Elements([int]$c.max, [int]$c.budget) } }
      'window' {
        if (-not $script:jwin) { throw 'window info unavailable' }
        $fgTitle = [JWin]::Title()
        $fgPid = [JWin]::Pid()
        $name = ''
        try {
          $p = Get-Process -Id $fgPid -ErrorAction Stop
          $name = $p.ProcessName
          try { if ($p.MainModule.FileVersionInfo.FileDescription) { $name = $p.MainModule.FileVersionInfo.FileDescription } } catch { }
        } catch { }
        $result = @{ title = [string]$fgTitle; app = $name; pid = [int]$fgPid }
      }
      'wins' {
        if (-not $script:jwins) { throw 'window list unavailable' }
        $result = [JWins]::List()
      }
      'winact' {
        if (-not $script:jwins) { throw 'window control unavailable' }
        $result = [JWins]::Act([long]$c.hwnd, [string]$c.action)
      }
      'media' {
        if (-not (JMediaInit)) { $result = $null; break }
        $s = JMediaSession
        if ($null -eq $s) { $result = $null; break }
        $p = JAwait ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
        $pi = $s.GetPlaybackInfo()
        $tl = $s.GetTimelineProperties()
        $key = "$($s.SourceAppUserModelId)|$($p.Title)|$($p.Artist)"
        if ($key -ne $script:artKey) {
          $script:artKey = $key
          $script:art = $null
          try {
            if ($p.Thumbnail) {
              $st = JAwait ($p.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
              $size = [uint32]$st.Size
              if ($size -gt 0 -and $size -lt 4000000) {
                $rd = [Windows.Storage.Streams.DataReader]::new($st.GetInputStreamAt(0))
                $null = JAwait ($rd.LoadAsync($size)) ([uint32])
                $bytes = New-Object byte[] $size
                $rd.ReadBytes($bytes)
                $script:art = "data:$($st.ContentType);base64," + [Convert]::ToBase64String($bytes)
              }
            }
          } catch { }
        }
        $age = 0
        try { $age = ([DateTimeOffset]::Now - $tl.LastUpdatedTime).TotalSeconds } catch { }
        $result = @{
          app = [string]$s.SourceAppUserModelId
          title = [string]$p.Title
          artist = [string]$p.Artist
          album = [string]$p.AlbumTitle
          status = [int]$pi.PlaybackStatus
          position = $tl.Position.TotalSeconds
          duration = ($tl.EndTime - $tl.StartTime).TotalSeconds
          age = $age
          shuffle = $pi.IsShuffleActive
          repeat = if ($null -ne $pi.AutoRepeatMode) { [int]$pi.AutoRepeatMode } else { $null }
          canSeek = [bool]$pi.Controls.IsPlaybackPositionEnabled
          art = $script:art
        }
      }
      'mediacmd' {
        if (-not (JMediaInit)) { throw 'media controls unavailable' }
        $s = JMediaSession
        if ($null -eq $s) { throw 'nothing is playing' }
        $pi = $s.GetPlaybackInfo()
        $op = switch ([string]$c.action) {
          'play' { $s.TryPlayAsync() }
          'pause' { $s.TryPauseAsync() }
          'next' { $s.TrySkipNextAsync() }
          'previous' { $s.TrySkipPreviousAsync() }
          'shuffle' { $s.TryChangeShuffleActiveAsync(-not [bool]$pi.IsShuffleActive) }
          'repeat' { $m = 0; if ($null -ne $pi.AutoRepeatMode) { $m = ([int]$pi.AutoRepeatMode + 1) % 3 }; $s.TryChangeAutoRepeatModeAsync($m) }
          'seek' { $s.TryChangePlaybackPositionAsync([long]([double]$c.value * 10000000)) }
          default { $s.TryTogglePlayPauseAsync() }
        }
        $result = JAwait $op ([bool])
      }
      'ping'   { $result = @{ uia = $script:uia; wins = $script:jwins } }
      default  { throw "unknown op $($c.op)" }
    }
    [Console]::Out.WriteLine((@{ id = $id; ok = $true; result = $result } | ConvertTo-Json -Compress -Depth 4))
  } catch {
    [Console]::Out.WriteLine((@{ id = $id; ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress))
  }
  [Console]::Out.Flush()
}
`;
