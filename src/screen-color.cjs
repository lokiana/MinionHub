const {execFile} = require('node:child_process')
const path = require('node:path')
const {promisify} = require('node:util')

const run = promisify(execFile)
const command = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -Path (Join-Path (Get-Location) 'ScreenColorLens.cs') -ReferencedAssemblies System.Drawing,System.Windows.Forms",
  '[ScreenColorLens]::Pick()'
].join('\n')

let sampling = false
async function pickScreenColor(owner, sender) {
  if (sampling) return null
  sampling = true
  const controller = new AbortController()
  const cancel = () => controller.abort()
  owner.once('closed', cancel)
  sender.once('destroyed', cancel)
  try {
    const executable = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
    const {stdout} = await run(executable, ['-NoProfile','-NonInteractive','-STA','-Command',command], {
      cwd: __dirname, windowsHide: true, signal: controller.signal
    })
    const color = stdout.trim()
    if (color && !/^#[a-f\d]{6}$/i.test(color)) throw Error('Не удалось прочитать цвет.')
    return color || null
  } finally {
    owner.removeListener('closed', cancel)
    sender.removeListener('destroyed', cancel)
    sampling = false
  }
}
module.exports = {pickScreenColor}
