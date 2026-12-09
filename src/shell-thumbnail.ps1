param(
  [Parameter(Mandatory=$true, ParameterSetName='Single')][string]$LiteralFile,
  [Parameter(Mandatory=$true, ParameterSetName='Batch')][switch]$Batch
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.IO;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
public static class ThumbnailReader {
  [StructLayout(LayoutKind.Sequential)] public struct Size { public int X; public int Y; }
  [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IImageFactory { [PreserveSig] int GetImage(Size size, uint flags, out IntPtr bitmap); }
  [DllImport("shell32.dll", CharSet=CharSet.Unicode, PreserveSig=false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr bind, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IImageFactory item);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
  public static string Read(string path) {
    IImageFactory factory = null;
    IntPtr handle = IntPtr.Zero;
    try {
      Guid iid = new Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b");
      SHCreateItemFromParsingName(path, IntPtr.Zero, ref iid, out factory);
      int hr = factory.GetImage(new Size { X = 800, Y = 800 }, 9, out handle);
      if (hr != 0 || handle == IntPtr.Zero) return "";
      using (var image = Image.FromHbitmap(handle)) using (var stream = new MemoryStream()) {
        image.Save(stream, ImageFormat.Png);
        return Convert.ToBase64String(stream.ToArray());
      }
    } catch { return ""; }
    finally { if (handle != IntPtr.Zero) DeleteObject(handle); if (factory != null) Marshal.ReleaseComObject(factory); }
  }
}
'@
if ($Batch) {
  [Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  while ($null -ne ($file = [Console]::ReadLine())) {
    try { $encoded = [ThumbnailReader]::Read($file) } catch { $encoded = '' }
    [Console]::WriteLine($encoded)
    [Console]::Out.Flush()
  }
} else {
  [Console]::Write([ThumbnailReader]::Read($LiteralFile))
}
