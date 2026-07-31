import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { Brain } from './brain.js'

// `epiphany status` — a quick, read-only health check: how big your brain is, which AI
// tools are actually wired in, and whether the background auto-ingest is running. It never
// loads the embedding model (all the counts are plain SQL), so it returns instantly.

const HOME = homedir()
const DB_PATH = process.env.EPIPHANY_DB_PATH ?? join(HOME, '.epiphany', 'brain.db')
const PLIST = join(HOME, 'Library', 'LaunchAgents', 'com.epiphany.ingest.plist')

// Where each tool records its MCP servers. If the file mentions "epiphany", it's connected.
const TOOL_CONFIGS: Array<{ tool: string; path: string }> = [
  { tool: 'claude-code', path: join(HOME, '.claude.json') },
  { tool: 'claude-desktop', path: join(HOME, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json') },
  { tool: 'grok', path: join(HOME, '.grok', 'config.toml') },
  { tool: 'gemini', path: join(HOME, '.gemini', 'settings.json') },
  { tool: 'cursor', path: join(HOME, '.cursor', 'mcp.json') },
  { tool: 'antigravity', path: join(HOME, '.gemini', 'config', 'mcp_config.json') },
  { tool: 'warp', path: join(HOME, '.warp', '.mcp.json') },
  { tool: 'hermes', path: join(HOME, '.hermes', 'config.yaml') },
]

function isConnected(configPath: string): boolean {
  if (!existsSync(configPath)) return false
  try {
    return readFileSync(configPath, 'utf8').includes('epiphany')
  } catch {
    return false
  }
}

// Is the launchd auto-ingest agent both installed (plist on disk) and loaded (registered)?
function schedulerState(): { installed: boolean; loaded: boolean } {
  const installed = existsSync(PLIST)
  let loaded = false
  try {
    loaded = execFileSync('launchctl', ['list'], { encoding: 'utf8' }).includes('com.epiphany.ingest')
  } catch {
    loaded = false
  }
  return { installed, loaded }
}

export function runStatus(): void {
  console.log('Epiphany status\n')

  // --- the brain ---
  if (!existsSync(DB_PATH)) {
    console.log(`Brain:      not created yet (will appear at ${DB_PATH} on first memory)`)
  } else {
    const brain = new Brain(DB_PATH)
    const memories = brain.count()
    const connections = brain.edgeCount()
    const sources = brain.sourceCounts()
    brain.close()
    const updated = new Date(statSync(DB_PATH).mtime).toLocaleString()
    console.log(`Brain:      ${DB_PATH}`)
    console.log(`            ${memories} memories, ${connections} reasoning connections`)
    if (sources.length) {
      console.log(`            by source: ${sources.map(s => `${s.source} (${s.n})`).join(', ')}`)
    }
    console.log(`            last updated ${updated}`)
  }

  // --- connected tools ---
  console.log('\nConnected tools:')
  for (const { tool, path } of TOOL_CONFIGS) {
    const mark = isConnected(path) ? '[connected]' : '[  -  ]    '
    console.log(`  ${mark} ${tool}`)
  }
  console.log('  (connect more with: epiphany connect <tool>)')

  // --- auto-ingest scheduler ---
  const sched = schedulerState()
  const state = sched.installed && sched.loaded ? 'watching (real-time)' : sched.installed ? 'installed but not loaded' : 'not installed'
  console.log(`\nAuto-capture: ${state}`)
  if (!sched.installed) console.log('              turn it on with: epiphany schedule')
}
