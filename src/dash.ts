import { createInterface, type Interface } from 'node:readline'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Brain } from './brain.js'
import { RELATIONS, type Relation } from './brain.js'

// `epiphany dash` — an interactive terminal window into your brain. Browse what's stored, search
// it by meaning, see the reasoning connections, hand-import a memory, wire two thoughts together,
// or forget one. The brain is normally invisible (your AI tools read and write it for you); this
// is the control surface for the times you want to look inside and curate it yourself.

const DB_PATH = process.env.EPIPHANY_DB_PATH ?? join(homedir(), '.epiphany', 'brain.db')

const DIM = '\x1b[2m'
const BOLD = '\x1b[1m'
const CYAN = '\x1b[36m'
const RESET = '\x1b[0m'

function snippet(text: string, n = 72): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > n ? `${flat.slice(0, n - 1)}…` : flat
}

function printHelp(): void {
  console.log(`
${BOLD}Commands${RESET}
  ${CYAN}list [n]${RESET}              show the n most recent memories (default 10)
  ${CYAN}search <query>${RESET}        recall by meaning, with the reasoning chain
  ${CYAN}view <id>${RESET}             show one memory and everything it connects to
  ${CYAN}add <text>${RESET}            hand-import a memory
  ${CYAN}link <id> <rel> <id>${RESET}  connect two memories (${RELATIONS.join(', ')})
  ${CYAN}forget <id>${RESET}           delete a memory (asks to confirm)
  ${CYAN}stats${RESET}                 brain size and sources
  ${CYAN}help${RESET}                  this list
  ${CYAN}quit${RESET}                  leave the dashboard
`)
}

function printStats(brain: Brain): void {
  const sources = brain.sourceCounts()
  console.log(
    `${BOLD}Epiphany${RESET} ${DIM}—${RESET} ${brain.count()} memories, ${brain.edgeCount()} reasoning connections`,
  )
  if (sources.length) {
    console.log(`${DIM}sources: ${sources.map(s => `${s.source} (${s.n})`).join(', ')}${RESET}`)
  }
}

// One typed command. Returns false only for `quit`.
async function handle(brain: Brain, line: string, state: { confirmForget: number | null }): Promise<boolean> {
  const raw = line.trim()
  if (!raw) return true

  // Resolve a pending "forget" confirmation before anything else.
  if (state.confirmForget !== null) {
    const id = state.confirmForget
    state.confirmForget = null
    if (raw.toLowerCase() === 'yes') {
      console.log(brain.forget(id) ? `Forgot #${id}.` : `#${id} was already gone.`)
    } else {
      console.log('Cancelled.')
    }
    return true
  }

  const [cmd, ...rest] = raw.split(/\s+/)
  const arg = rest.join(' ')

  switch (cmd.toLowerCase()) {
    case 'quit':
    case 'exit':
    case 'q':
      return false

    case 'help':
    case '?':
      printHelp()
      return true

    case 'stats':
      printStats(brain)
      return true

    case 'list': {
      const n = Math.max(1, Math.min(50, Number(rest[0]) || 10))
      const rows = brain.recent(n)
      if (!rows.length) {
        console.log('Nothing stored yet.')
        return true
      }
      for (const m of rows) console.log(`  ${CYAN}#${m.id}${RESET} ${DIM}(${m.source})${RESET} ${snippet(m.content)}`)
      return true
    }

    case 'search': {
      if (!arg) {
        console.log('Usage: search <query>')
        return true
      }
      console.log(`${DIM}searching…${RESET}`)
      const { matches, reasoning, related } = await brain.recall(arg, 5)
      if (!matches.length) {
        console.log('No matches.')
        return true
      }
      console.log(`${BOLD}Matches${RESET}`)
      for (const m of matches) console.log(`  ${CYAN}#${m.memory.id}${RESET} ${snippet(m.memory.content)}`)
      if (reasoning.length) {
        console.log(`${BOLD}Reasoning chain${RESET}`)
        for (const e of reasoning) {
          console.log(`  ${DIM}#${e.from}${RESET} ${snippet(e.fromContent, 32)} ${CYAN}--${e.rel}-->${RESET} ${DIM}#${e.to}${RESET} ${snippet(e.toContent, 32)}`)
        }
      }
      if (related.length) {
        console.log(`${BOLD}Related${RESET}`)
        for (const r of related.slice(0, 5)) console.log(`  ${DIM}#${r.memory.id}${RESET} ${snippet(r.memory.content)}`)
      }
      return true
    }

    case 'view': {
      const id = Number(rest[0])
      const mem = id ? brain.get(id) : undefined
      if (!mem) {
        console.log(`No memory #${rest[0] ?? ''}.`)
        return true
      }
      console.log(`${CYAN}#${mem.id}${RESET} ${DIM}(${mem.source}, ${mem.createdAt.slice(0, 10)})${RESET}`)
      console.log(`  ${mem.content}`)
      const { out, in: inc } = brain.connectionsOf(mem.id)
      for (const e of out) console.log(`  ${CYAN}--${e.rel}-->${RESET} ${DIM}#${e.id}${RESET} ${snippet(e.content, 56)}`)
      for (const e of inc) console.log(`  ${DIM}#${e.id}${RESET} ${snippet(e.content, 56)} ${CYAN}--${e.rel}-->${RESET} this`)
      return true
    }

    case 'add': {
      if (!arg) {
        console.log('Usage: add <text>')
        return true
      }
      const mem = await brain.remember(arg, 'dashboard')
      console.log(`Saved ${CYAN}#${mem.id}${RESET}.`)
      return true
    }

    case 'link': {
      const from = Number(rest[0])
      const rel = rest[1] as Relation
      const to = Number(rest[2])
      if (!from || !to || !RELATIONS.includes(rel)) {
        console.log(`Usage: link <id> <rel> <id>   rel = ${RELATIONS.join(' | ')}`)
        return true
      }
      console.log(brain.link(from, rel, to) ? `Linked #${from} --${rel}--> #${to}.` : `Could not link (check both ids exist and differ).`)
      return true
    }

    case 'forget': {
      const id = Number(rest[0])
      if (!id || !brain.get(id)) {
        console.log(`No memory #${rest[0] ?? ''}.`)
        return true
      }
      state.confirmForget = id
      console.log(`Type ${BOLD}yes${RESET} to permanently forget #${id}, anything else cancels.`)
      return true
    }

    default:
      console.log(`Unknown command "${cmd}". Type ${CYAN}help${RESET}.`)
      return true
  }
}

export async function runDash(): Promise<void> {
  const brain = new Brain(DB_PATH)
  printStats(brain)
  console.log(`${DIM}Type ${RESET}${CYAN}help${RESET}${DIM} for commands, ${RESET}${CYAN}quit${RESET}${DIM} to leave.${RESET}`)

  const rl: Interface = createInterface({ input: process.stdin, output: process.stdout, prompt: 'epiphany> ' })
  const state = { confirmForget: null as number | null }
  let done = false
  // Serialize commands: one runs fully before the next starts, and nothing runs after quit.
  // This keeps fast or piped input from overlapping or touching the brain after it closes.
  let chain: Promise<void> = Promise.resolve()
  rl.prompt()

  await new Promise<void>(resolve => {
    rl.on('line', line => {
      if (done) return
      chain = chain.then(async () => {
        if (done) return
        const keepGoing = await handle(brain, line, state).catch(err => {
          console.error(err)
          return true
        })
        if (!keepGoing) {
          done = true
          rl.close()
          return
        }
        rl.prompt()
      })
    })
    rl.on('close', () => {
      // Do NOT set `done` here: end-of-input is not "quit". Let every queued command finish
      // (matters for piped input, where all lines arrive before EOF), then close the brain
      // under nothing. Only the explicit `quit` command sets `done` to stop further commands.
      void chain.finally(() => {
        brain.close()
        console.log('Bye.')
        resolve()
      })
    })
  })
}
