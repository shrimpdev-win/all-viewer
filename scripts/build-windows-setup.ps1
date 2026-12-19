# Run after Tauri bundling (npm run build:setup). The public setup is the modern custom
# WebView2 UI from installer/, never its inner NSIS package. Keep this file ASCII-only:
# Windows PowerShell 5.1 reads a script without a BOM in the system code page.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$config = Get-Content -LiteralPath "$root\src-tauri\tauri.conf.json" -Raw -Encoding UTF8 | ConvertFrom-Json
$version = $config.version
$name = $config.productName
$setup = "$root\src-tauri\target\release\bundle\nsis\" + $name + '_' + $version + '_x64-setup.exe'
$release = "$root\installer\target\release"
$payload = "$release\payload\all-viewer-$version.exe"
# src-tauri/installer/branding.nsh stamps this FileDescription on the raw NSIS package.
$innerDesc = 'All Viewer Desktop File Previewer'
$header = "$name Setup"

function Assert-Product([string]$File, [string[]]$Descriptions) {
    if (-not (Test-Path -LiteralPath $File)) {
        throw "Setup file not found: $File"
    }
    $info = (Get-Item -LiteralPath $File).VersionInfo
    if ($info.ProductVersion -cne $version -or $info.ProductName -cne $name -or $Descriptions -cnotcontains $info.FileDescription) {
        throw "Unexpected product, version, or setup type in $File (got ProductName=$($info.ProductName), ProductVersion=$($info.ProductVersion), FileDescription=$($info.FileDescription))"
    }
}

$manifest = "$root\installer\Cargo.toml"
if (-not (Select-String -LiteralPath $manifest -SimpleMatch ('version = "' + $version + '"') -Quiet)) {
    throw "Update installer/Cargo.toml to $version before building."
}
if (-not (Test-Path -LiteralPath $setup)) {
    throw "NSIS bundle not found: $setup. Run 'tauri build --bundles nsis' (npm run build:installer) first."
}
# A fresh Tauri bundle is the raw NSIS package: keep it as the payload. When the bundle is
# already the wrapped setup (this script ran before), reuse the payload saved by that run.
if ((Get-Item -LiteralPath $setup).VersionInfo.FileDescription -cne $header) {
    Assert-Product $setup @($innerDesc, $name)
    New-Item -ItemType Directory -Path "$release\payload" -Force | Out-Null
    Copy-Item -LiteralPath $setup -Destination $payload -Force
}
Assert-Product $payload @($innerDesc, $name)

$previous = $env:ALL_VIEWER_NSIS_PAYLOAD
try {
    $env:ALL_VIEWER_NSIS_PAYLOAD = $payload
    & cargo build --locked --manifest-path $manifest --target-dir "$root\installer\target" --release
    if ($LASTEXITCODE -ne 0) { throw "Custom setup build failed with exit code $LASTEXITCODE" }
} finally {
    $env:ALL_VIEWER_NSIS_PAYLOAD = $previous
}

$launcher = "$release\all-viewer-setup.exe"
Assert-Product $launcher @($header)
$hash = (Get-FileHash -LiteralPath $payload -Algorithm SHA256).Hash.ToLowerInvariant()
if (-not [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($launcher)).Contains($hash)) {
    throw "Setup is missing the verified NSIS payload digest."
}
Copy-Item -LiteralPath $launcher -Destination $setup -Force
Assert-Product $setup @($header)
Write-Output "Custom WebView2 setup ready at $setup"
Write-Output "Inner NSIS payload ($hash) kept at $payload"
