param([Parameter(Mandatory)][string]$Installer)
$ErrorActionPreference = 'Stop'
$project = Split-Path $PSScriptRoot -Parent
$package = Get-Content -LiteralPath (Join-Path $project 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$versionInfo = (Get-Item -LiteralPath $Installer).VersionInfo
if ($versionInfo.FileDescription -cne $package.description -or $versionInfo.ProductVersion -ne $package.version) {
  throw "Unexpected installer description or version: $($versionInfo.FileDescription) ($($versionInfo.ProductVersion))"
}

Add-Type -AssemblyName System.Drawing
function Get-ShellIconImage([string]$File) {
  $icon = [Drawing.Icon]::ExtractAssociatedIcon($File)
  $bitmap = $icon.ToBitmap()
  $stream = [IO.MemoryStream]::new()
  try {
    $bitmap.Save($stream, [Drawing.Imaging.ImageFormat]::Png)
    return [Convert]::ToBase64String($stream.ToArray())
  } finally {
    $stream.Dispose()
    $bitmap.Dispose()
    $icon.Dispose()
  }
}
if ((Get-ShellIconImage $Installer) -cne (Get-ShellIconImage (Join-Path $project 'assets/icon.ico'))) {
  throw 'Explorer shows a different installer icon from assets/icon.ico'
}
