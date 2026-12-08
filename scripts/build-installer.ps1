param(
  [string]$Compiler,
  [string]$OutputDirectory,
  [string]$PayloadDirectory
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
if (!$Compiler) {
  $Compiler = (Get-Command makensis.exe -ErrorAction Stop).Source
}
if (!$OutputDirectory) { $OutputDirectory = Join-Path $root 'dist' }
$out = [IO.Directory]::CreateDirectory($OutputDirectory).FullName
if (!$PayloadDirectory) {
  & (Join-Path $PSScriptRoot 'build.ps1') -OutputDirectory $out -KeepUnpacked
  $PayloadDirectory = Join-Path $out 'MinionHub-win-x64'
}
$payload = (Resolve-Path -LiteralPath $PayloadDirectory).Path
$files = @(Get-ChildItem -LiteralPath $payload -File -Recurse)
foreach ($file in $files) {
  $relative = $file.FullName.Substring($payload.Length + 1)
  if ($relative -match '(?i)(^|[\\/])(data|\.codex|auth\.json|office\.json|projects\.json)([\\/]|$)') {
    throw "User data cannot be packaged: $relative"
  }
}
if (!(Test-Path -LiteralPath (Join-Path $payload 'MinionHub.exe'))) { throw 'Application executable is missing.' }
$manifest = Join-Path $out ('.uninstall-' + [guid]::NewGuid().ToString('N') + '.nsh')
try {
  $lines = @($files | ForEach-Object {
    $relative = $_.FullName.Substring($payload.Length + 1).Replace('$', '$$')
    'Delete "$INSTDIR\' + $relative + '"'
  })
  $lines += @(Get-ChildItem -LiteralPath $payload -Directory -Recurse |
    Sort-Object { $_.FullName.Length } -Descending | ForEach-Object {
      'RMDir "$INSTDIR\' + $_.FullName.Substring($payload.Length + 1).Replace('$', '$$') + '"'
    })
  [IO.File]::WriteAllLines($manifest, $lines, [Text.UTF8Encoding]::new($false))
  $setup = Join-Path $out "MinionHub-Setup-$version-x64.exe"
  & $Compiler /INPUTCHARSET UTF8 "/DPAYLOAD_DIRECTORY=$payload" "/DOUTPUT_FILE=$setup" "/DAPP_VERSION=$version" "/DUNINSTALL_MANIFEST=$manifest" (Join-Path $PSScriptRoot 'installer.nsi')
  if ($LASTEXITCODE -ne 0) { throw 'Installer compilation failed.' }
  Write-Output $setup
} finally {
  Remove-Item -LiteralPath $manifest -ErrorAction SilentlyContinue
}
