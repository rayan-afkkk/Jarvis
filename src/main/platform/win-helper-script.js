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

  public static void Type(string text) {
    foreach (char ch in text) {
      if (ch == '\n') { Keys(new ushort[] { 0x0D }); continue; }
      if (ch == '\r') continue;
      Send(new INPUT[] { Key(0, ch, 0x0004), Key(0, ch, 0x0004 | 0x0002) });
      Thread.Sleep(8);
    }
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
      'type'   { [JInput]::Type([string]$c.text) }
      'keys'   { [JInput]::Keys([uint16[]]$c.vks) }
      'cursor' { $result = [JInput]::Cursor() }
      'getvol' { $result = [math]::Round([JAudio]::Get() * 100) }
      'setvol' { [JAudio]::Set([float]([math]::Max(0, [math]::Min(100, [double]$c.level)) / 100)) }
      'mute'   { [JAudio]::Mute([bool]$c.on) }
      'apps'   { $result = @(Get-StartApps | Select-Object Name, AppID) }
      default  { throw "unknown op $($c.op)" }
    }
    [Console]::Out.WriteLine((@{ id = $id; ok = $true; result = $result } | ConvertTo-Json -Compress -Depth 4))
  } catch {
    [Console]::Out.WriteLine((@{ id = $id; ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress))
  }
  [Console]::Out.Flush()
}
`;
