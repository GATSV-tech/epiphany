import { writeFileSync, mkdirSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

// Install a persistent background watcher that captures every session your tools write to disk
// as it happens (near-real-time), restarting itself if it ever dies. macOS (launchd) for now.

const HOME = homedir()
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CLI = join(REPO, 'dist', 'cli.mjs')
const NODE = process.execPath
const LABEL = 'com.epiphany.ingest'

export function runSchedule(): void {
  const logPath = join(HOME, '.epiphany', 'ingest.log')

  if (platform() !== 'darwin') {
    console.log('Background scheduling is macOS-only for now.')
    console.log(`On Linux, run the watcher under systemd or with:\n  nohup ${NODE} ${CLI} watch >> ${logPath} 2>&1 &`)
    return
  }

  const dir = join(HOME, 'Library', 'LaunchAgents')
  mkdirSync(dir, { recursive: true })
  mkdirSync(dirname(logPath), { recursive: true })
  const plistPath = join(dir, `${LABEL}.plist`)

  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE}</string>
    <string>${CLI}</string>
    <string>watch</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${logPath}</string>
  <key>StandardErrorPath</key><string>${logPath}</string>
</dict>
</plist>
`
  writeFileSync(plistPath, plist)
  try {
    execFileSync('launchctl', ['unload', plistPath], { stdio: 'ignore' })
  } catch {
    // wasn't loaded yet, fine
  }
  execFileSync('launchctl', ['load', '-w', plistPath], { stdio: 'ignore' })

  console.log('Scheduled. Epiphany now captures new sessions as they happen, and restarts itself if it dies.')
  console.log(`  plist:   ${plistPath}`)
  console.log(`  log:     ${logPath}`)
  console.log(`  disable: launchctl unload ${plistPath}`)
}
