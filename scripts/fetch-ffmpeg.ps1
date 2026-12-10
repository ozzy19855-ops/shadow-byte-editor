# Downloads a static GPL ffmpeg build (BtbN) and installs ffmpeg/ffprobe as
# Tauri sidecars in src-tauri/binaries with the target-triple suffix Tauri expects.
param([string]$Url)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$bin = Join-Path $root "src-tauri\binaries"
New-Item -ItemType Directory -Force -Path $bin | Out-Null

$triple = ((rustc -vV) | Select-String "^host:").ToString().Split(" ")[1].Trim()
if (-not $Url) {
  $rel = Invoke-RestMethod "https://api.github.com/repos/BtbN/FFmpeg-Builds/releases/latest" -Headers @{ "User-Agent" = "fetch-ffmpeg" }
  $asset = $rel.assets | Where-Object { $_.name -match '^ffmpeg-n[\d.]+-latest-win64-gpl-[\d.]+\.zip$' } | Sort-Object name -Descending | Select-Object -First 1
  if (-not $asset) { throw "No stable win64 GPL build found in the latest BtbN release" }
  $Url = $asset.browser_download_url
}

$tmp = Join-Path $env:TEMP ("ffmpeg-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
  Write-Host "Downloading $Url"
  Invoke-WebRequest $Url -OutFile "$tmp\ffmpeg.zip"
  Expand-Archive "$tmp\ffmpeg.zip" -DestinationPath $tmp
  foreach ($tool in "ffmpeg", "ffprobe") {
    $exe = Get-ChildItem $tmp -Recurse -Filter "$tool.exe" | Select-Object -First 1
    Copy-Item $exe.FullName (Join-Path $bin "$tool-$triple.exe") -Force
  }
  Write-Host "Installed sidecars for $triple in $bin"
  & (Join-Path $bin "ffmpeg-$triple.exe") -hide_banner -encoders | Select-String "nvenc|qsv|amf"
} finally {
  Remove-Item $tmp -Recurse -Force
}
