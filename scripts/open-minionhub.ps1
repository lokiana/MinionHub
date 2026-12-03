$ErrorActionPreference = 'Stop'
try {
    & (Join-Path $PSScriptRoot 'restart-preview.ps1') -Install -Open
} catch {
    Add-Type -AssemblyName PresentationFramework
    [System.Windows.MessageBox]::Show($_.Exception.Message, 'MinionHub', 'OK', 'Error') | Out-Null
    exit 1
}
