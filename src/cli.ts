import { runHub } from './hub.js'
import { runIngest } from './ingest.js'
import { runWatch } from './watch.js'
import { runSchedule } from './schedule.js'
import { runStatus } from './status.js'
import { runDash } from './dash.js'
import { runGraph } from './graph.js'
import { runWeave } from './weave.js'

// The single entry point for the Epiphany CLI.
//   epiphany connect <tool>   wire Epiphany into an AI tool (its MCP connector + standing rule)
//   epiphany rule <tool>      update just the standing rule for a tool
//   epiphany list             show supported tools
//   epiphany ingest           sweep your tools' session logs into the brain now
//   epiphany schedule         install background auto-ingest (runs every 10 minutes)

const HELP = [
  'Epiphany - one private, local memory your AI tools share.',
  '',
  'Usage: epiphany [command]   (no command opens the dashboard)',
  '',
  '  connect <tool>   wire Epiphany into an AI tool (writes its MCP connector + rule)',
  '  rule <tool>      update just the standing rule for a tool',
  '  list             show supported tools',
  '  dash             open the interactive dashboard (browse, search, curate)',
  '  graph            open your brain as a visual graph in the browser',
  '  weave            wire the reasoning connections between related memories (uses your LLM key)',
  '  status           show your brain size, connected tools, and auto-capture state',
  "  ingest           sweep your tools' session logs into the brain now (one-shot)",
  '  watch            run the near-real-time watcher in the foreground',
  '  schedule         install the background watcher (captures sessions as they happen)',
  '',
  'Tools: claude-desktop, claude-code, grok, gemini, cursor, antigravity, warp, hermes, perplexity',
].join('\n')

async function main(): Promise<void> {
  const sub = process.argv[2]
  if (sub === 'ingest') {
    await runIngest()
  } else if (sub === 'watch') {
    await runWatch()
  } else if (sub === 'schedule') {
    runSchedule()
  } else if (sub === 'status') {
    runStatus()
  } else if (sub === 'graph') {
    runGraph()
  } else if (sub === 'weave') {
    await runWeave()
  } else if (!sub || sub === 'dash' || sub === 'dashboard') {
    // Bare `epiphany` opens the dashboard — the fastest way in.
    await runDash()
  } else if (sub === 'help' || sub === '-h' || sub === '--help') {
    console.log(HELP)
  } else {
    runHub(process.argv.slice(2)) // connect / rule / list
  }
}

main().catch(e => {
  console.error(e)
  process.exit(1)
})
