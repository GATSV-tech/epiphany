import { watch, existsSync } from 'node:fs'
import { runIngest, SOURCE_DIRS } from './ingest.js'

// The watcher: near-real-time capture. Instead of polling every 10 minutes, it watches the
// session-log directories and sweeps the instant a file changes (debounced), so a session is
// indexed seconds after it happens, even if you switch models mid-thought. A slow safety poll
// runs underneath in case the OS drops a file event or a watched directory appears later.

const DEBOUNCE_MS = 1500 // collapse a burst of writes into one sweep
const SAFETY_POLL_MS = 60_000 // backstop sweep, in case a filesystem event is missed

// Serialize sweeps: never run two at once; if a change lands mid-sweep, run exactly once more.
let running = false
let pending = false

async function sweep(reason: string): Promise<void> {
  if (running) {
    pending = true
    return
  }
  running = true
  try {
    const n = await runIngest({ quiet: true })
    if (n > 0) console.log(`[${new Date().toISOString()}] ${reason}: indexed ${n} new session(s)`)
  } catch (err) {
    console.error(`[${new Date().toISOString()}] sweep failed:`, err)
  } finally {
    running = false
    if (pending) {
      pending = false
      void sweep('follow-up')
    }
  }
}

export async function runWatch(): Promise<void> {
  console.log('Epiphany watcher started. Capturing sessions in near-real-time.')

  // Catch anything that landed while we were not running.
  await sweep('startup')

  let debounce: ReturnType<typeof setTimeout> | null = null
  const onChange = (): void => {
    if (debounce) clearTimeout(debounce)
    debounce = setTimeout(() => void sweep('file-change'), DEBOUNCE_MS)
  }

  for (const dir of SOURCE_DIRS) {
    if (!existsSync(dir)) {
      console.log(`  (not present yet, safety poll will still catch it): ${dir}`)
      continue
    }
    try {
      watch(dir, { recursive: true }, onChange)
      console.log(`  watching ${dir}`)
    } catch (err) {
      console.error(`  could not watch ${dir}:`, err)
    }
  }

  // Backstop: a low-frequency sweep that also picks up source dirs created after startup.
  setInterval(() => void sweep('safety-poll'), SAFETY_POLL_MS)

  // Keep the process alive (this runs as a long-lived launchd agent).
  await new Promise(() => {})
}
