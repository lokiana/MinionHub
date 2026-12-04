param(
    [string]$AppDirectory = (Join-Path $PSScriptRoot '..\..\MinionHub-win-x64\MinionHub-win-x64\resources\app'),
    [switch]$Install,
    [switch]$Open,
    [ValidateRange(1, 3600)][int]$TimeoutSeconds = 30,
    [string]$SourceDirectory = (Join-Path $PSScriptRoot '..')
)
$ErrorActionPreference = 'Stop'
$directory = (Resolve-Path -LiteralPath $AppDirectory).Path
$exe = (Get-Item -LiteralPath (Join-Path $directory '..\..\MinionHub.exe')).FullName
$source = (Resolve-Path -LiteralPath $SourceDirectory).Path
$request = [guid]::NewGuid().ToString()
$marker = Join-Path $directory '.restart-request'
$ready = Join-Path $directory '.restart-ready'

function Publish-File([string]$Temporary, [string]$Target, [string]$Backup) {
    if ([IO.File]::Exists($Target)) {
        if ($Backup) { [IO.File]::Replace($Temporary, $Target, $Backup) }
        else { [IO.File]::Replace($Temporary, $Target, [System.Management.Automation.Language.NullString]::Value) }
    } else {
        [IO.File]::Move($Temporary, $Target)
    }
}

function Open-MinionHub {
    Start-Process -FilePath $exe -WorkingDirectory ([IO.Path]::GetDirectoryName($exe))
}

function Find-MinionHub {
    Get-Process -Name MinionHub -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -eq $exe }
}

function Test-InstalledFile($File) {
    $relative = $File.FullName.Substring($source.Length + 1)
    $target = Join-Path $directory $relative
    [IO.File]::Exists($target) -and ((Get-FileHash -LiteralPath $File.FullName).Hash -eq (Get-FileHash -LiteralPath $target).Hash)
}

if ($Install) {
    $sources = @(Get-Item -LiteralPath (Join-Path $source 'package.json'))
    $sources += Get-ChildItem -LiteralPath (Join-Path $source 'src') -File -Recurse
    if ($Open -and !($sources | Where-Object { !(Test-InstalledFile $_) } | Select-Object -First 1)) {
        if (!(Find-MinionHub)) {
            Open-MinionHub
            return
        }
    }
    Push-Location -LiteralPath $source
    try {
        Get-ChildItem -LiteralPath 'src' -Recurse -File | Where-Object Extension -in '.js', '.cjs' | ForEach-Object {
            & node --check $_.FullName
            if ($LASTEXITCODE -ne 0) { throw "Syntax check failed: $($_.Name)" }
        }
        & node --test --test-reporter=dot 'tests/*.test.cjs'
        if ($LASTEXITCODE -ne 0) { throw 'Tests failed. The installed app was not changed.' }
    } finally { Pop-Location }
}

try {
    $lock = [IO.File]::Open((Join-Path $directory '.preview-update.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
} catch {
    throw "Cannot lock the preview directory for update. $($_.Exception.Message)"
}
$temporary = "$marker.$request.tmp"
$changes = [Collections.Generic.List[object]]::new()
$published = $false
try {
    if ($Install) {
        foreach ($file in $sources) {
            $relative = $file.FullName.Substring($source.Length + 1)
            $target = Join-Path $directory $relative
            $hash = (Get-FileHash -LiteralPath $file.FullName).Hash
            $exists = [IO.File]::Exists($target)
            if ($exists -and (Get-FileHash -LiteralPath $target).Hash -eq $hash) { continue }
            $change = [pscustomobject]@{
                Target = $target
                Stage = "$target.$request.tmp"
                Backup = "$target.$request.bak"
                Replaced = $false
                Existed = $exists
            }
            $changes.Add($change)
            $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
            [IO.File]::Copy($file.FullName, $change.Stage)
            if ((Get-FileHash -LiteralPath $change.Stage).Hash -ne $hash) { throw "Copy verification failed: $relative" }
        }
        foreach ($change in $changes) {
            Publish-File $change.Stage $change.Target $change.Backup
            $change.Replaced = $true
        }
    }
    [IO.File]::WriteAllText($temporary, $request)
    Publish-File $temporary $marker
    $published = $true
} catch {
    foreach ($change in $changes) {
        if (!$change.Replaced) { continue }
        if ($change.Existed) { Publish-File $change.Backup $change.Target }
        else { [IO.File]::Delete($change.Target) }
    }
    throw
} finally {
    try {
        [IO.File]::Delete($temporary)
        foreach ($change in $changes) {
            [IO.File]::Delete($change.Stage)
            if ($published) { [IO.File]::Delete($change.Backup) }
        }
    } finally { $lock.Dispose() }
}
if ($Install) { Write-Output "Updated $($changes.Count) application files." }

if ($Open -and !(Find-MinionHub)) {
    Open-MinionHub
    return
}
if (!(Find-MinionHub)) {
    throw 'MinionHub is closed. The update is ready for the next launch in your Windows session.'
}

$deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
do {
    Start-Sleep -Milliseconds 300
    if (-not [IO.File]::Exists($ready)) { continue }
    try { $receipt = [IO.File]::ReadAllText($ready) | ConvertFrom-Json }
    catch { continue }
    if ($receipt.request -ne $request) { continue }
    $instance = Get-Process -Id $receipt.pid -ErrorAction SilentlyContinue
    if ($instance -and $instance.ProcessName -eq 'MinionHub' -and (!$instance.Path -or $instance.Path -eq $exe)) {
        Write-Output "MinionHub confirmed the update (PID $($receipt.pid))."
        return
    }
} while ([DateTime]::UtcNow -lt $deadline)
throw 'The running MinionHub has not confirmed this update. The restart request is still pending.'
