param(
  [Parameter(Mandatory)][string]$Installer,
  [string]$ExpectedDescription = ''
)
$ErrorActionPreference = 'Stop'
$project = Split-Path $PSScriptRoot -Parent
$package = Get-Content -LiteralPath (Join-Path $project 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$tauri = Get-Content -LiteralPath (Join-Path $project 'src-tauri/tauri.conf.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$expected = if ($ExpectedDescription) { $ExpectedDescription } else { "$($tauri.productName) Setup" }
$versionInfo = (Get-Item -LiteralPath $Installer).VersionInfo
if ($versionInfo.FileDescription -cne $expected -or $versionInfo.ProductName -cne $tauri.productName -or $versionInfo.ProductVersion -ne $package.version) {
  throw "Unexpected installer branding: ProductName=$($versionInfo.ProductName), FileDescription=$($versionInfo.FileDescription) (expected $expected), ProductVersion=$($versionInfo.ProductVersion)"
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
