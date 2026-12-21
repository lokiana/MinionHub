param(
  [string]$OutputDirectory,
  [switch]$KeepUnpacked
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$manifest = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$version = $manifest.version
if (!$OutputDirectory) { $OutputDirectory = Join-Path $root 'dist' }
$out = [IO.Directory]::CreateDirectory($OutputDirectory).FullName
$cache = [IO.Directory]::CreateDirectory((Join-Path $env:LOCALAPPDATA 'AgentOfficeBuildCache')).FullName
$electron = '45.5.0'
$codex = $manifest.codexVersion

function Get-Verified([string]$Name, [string]$Url, [string]$Sha, [string]$Algorithm = 'SHA256') {
  $target = Join-Path $cache $Name
  if ((Test-Path -LiteralPath $target) -and (Get-FileHash -LiteralPath $target -Algorithm $Algorithm).Hash -eq $Sha) { return $target }
  $temp = $target + '.' + [Guid]::NewGuid().ToString('N') + '.part'
  try {
    & curl.exe --fail --location --silent --show-error --retry 2 --max-time 900 $Url -o $temp
    if ($LASTEXITCODE -ne 0) { throw "Download failed: $Url" }
    if ((Get-FileHash -LiteralPath $temp -Algorithm $Algorithm).Hash -ne $Sha) { throw "Checksum mismatch: $Name" }
    Move-Item -LiteralPath $temp -Destination $target -Force
  } finally { if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Force } }
  return $target
}

$electronFile = "electron-v$electron-win32-x64.zip"
$engineFile = "codex-$codex-win32-x64.tgz"
$runtime = Get-Verified $electronFile "https://github.com/electron/electron/releases/download/v$electron/$electronFile" '20155C8B8AA5B1F575F3757BDF21490E0BAC2F19A65A26CE9BA99BCF9F2C69BD'
$engine = Get-Verified $engineFile "https://registry.npmjs.org/@openai/codex/-/$engineFile" 'FB93D6A12CDCCCFE29AB9222053492C9099ED246E9601458A8A6E967C971907DC89C46BDDD694785810027FC967A6D73136FD86E81DE178860A120BC023FA676' 'SHA512'
$license = Get-Verified 'codex-LICENSE' "https://raw.githubusercontent.com/openai/codex/rust-v$codex/LICENSE" 'D17F227E4DF5DA1600391338865CE0F3055211760A36688F816941D58232D8DC'
$notice = Get-Verified 'codex-NOTICE' "https://raw.githubusercontent.com/openai/codex/rust-v$codex/NOTICE" '9D71575ECFD9A843FC1677B0EFB08053C6BA9FD686A0DE1A6F5382FD3C220915'
$branding = Get-Verified 'rcedit-5.0.2.tgz' 'https://registry.npmjs.org/rcedit/-/rcedit-5.0.2.tgz' '760CACC5A797678B272E93E39FC695B47BD90C2C7E69172F65B696060975A6853A38FBACB4CBCE923F5AF59A80490EA2E58E6CCC9D772D2BE09443B0AE6814C4' 'SHA512'

$name = 'MinionHub-win-x64'
$target = Join-Path $out $name
if ($KeepUnpacked -and (Test-Path -LiteralPath $target)) { throw "Unpacked folder already exists: $target. Choose another OutputDirectory." }
$staging = [IO.Directory]::CreateDirectory((Join-Path $out ('.build-' + [Guid]::NewGuid().ToString('N')))).FullName
try {
  $bundle = [IO.Directory]::CreateDirectory((Join-Path $staging $name)).FullName
  & tar.exe -xf $runtime -C $bundle
  if ($LASTEXITCODE -ne 0) { throw 'Cannot unpack Electron' }
  Rename-Item -LiteralPath (Join-Path $bundle 'electron.exe') -NewName 'MinionHub.exe'
  & tar.exe -xzf $branding -C $staging 'package/bin/rcedit-x64.exe'
  if ($LASTEXITCODE -ne 0) { throw 'Cannot unpack rcedit' }
  $icon = Join-Path $staging 'office.ico'
  $png = [IO.File]::ReadAllBytes((Join-Path $root 'src/office.png'))
  $writer = [IO.BinaryWriter]::new([IO.File]::Create($icon))
  try {
    $writer.Write([byte[]](0,0,1,0,1,0,0,0,0,0,1,0,32,0))
    $writer.Write([uint32]$png.Length)
    $writer.Write([uint32]22)
    $writer.Write($png)
  } finally { $writer.Dispose() }
  & (Join-Path $staging 'package/bin/rcedit-x64.exe') (Join-Path $bundle 'MinionHub.exe') --set-icon $icon --set-version-string ProductName 'Minion hub' --set-version-string FileDescription 'Minion hub' --set-version-string OriginalFilename 'MinionHub.exe' --set-version-string CompanyName 'Minion hub' --set-product-version $version --set-file-version $version
  if ($LASTEXITCODE -ne 0) { throw 'Cannot brand Windows executable' }
  $appDir = [IO.Directory]::CreateDirectory((Join-Path $bundle 'resources/app')).FullName
  Copy-Item -LiteralPath (Join-Path $root 'package.json') -Destination $appDir
  Copy-Item -LiteralPath (Join-Path $root 'src') -Destination $appDir -Recurse
  Copy-Item -LiteralPath (Join-Path $root 'README.md') -Destination $bundle
  $defaultApp = Join-Path $bundle 'resources/default_app.asar'
  if (Test-Path -LiteralPath $defaultApp) { Remove-Item -LiteralPath $defaultApp }
  $engineDir = [IO.Directory]::CreateDirectory((Join-Path $bundle 'resources/codex')).FullName
  & tar.exe -xzf $engine -C $engineDir --strip-components 3 'package/vendor/x86_64-pc-windows-msvc'
  if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath (Join-Path $engineDir 'bin/codex.exe'))) { throw 'Cannot unpack Codex' }
  $actualCodex = & (Join-Path $engineDir 'bin/codex.exe') --version
  if ($LASTEXITCODE -ne 0 -or $actualCodex -ne "codex-cli $codex") { throw "Expected Codex $codex in the Windows bundle" }
  Copy-Item -LiteralPath $license -Destination (Join-Path $engineDir 'LICENSE')
  Copy-Item -LiteralPath $notice -Destination (Join-Path $engineDir 'NOTICE')
  $zip = Join-Path $staging "$name.zip"
  & tar.exe -a -cf $zip -C $staging $name
  if ($LASTEXITCODE -ne 0) { throw 'ZIP creation failed' }
  Move-Item -LiteralPath $zip -Destination (Join-Path $out "$name.zip") -Force
  if ($KeepUnpacked) {
    if ([IO.Path]::GetDirectoryName($bundle) -ne $staging -or [IO.Path]::GetDirectoryName($target) -ne $out) { throw 'Unexpected output path' }
    Move-Item -LiteralPath $bundle -Destination $target
  }
  Write-Output (Join-Path $out "$name.zip")
} finally {
  $resolved = (Resolve-Path -LiteralPath $staging).Path
  if ([IO.Path]::GetDirectoryName($resolved) -eq $out -and [IO.Path]::GetFileName($resolved) -match '^\.build-[0-9a-f]{32}$') {
    Remove-Item -LiteralPath $resolved -Recurse -Force
  }
}
