import { readFileSync, writeFileSync, existsSync, copyFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

// The hub connects Epiphany to any local AI tool by doing the two things each tool needs:
// (1) register the MCP connector in that tool's config, (2) install the standing rule in
// that tool's rules file. Formats differ per tool; the adapters below encode the verified
// specifics. Everything points at the compiled, fast-booting server.

const HOME = homedir()
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SERVER = join(REPO, 'dist', 'mcp-server.mjs')
const NODE = process.execPath
const NAME = 'epiphany'

// The standing auto-remember + recall policy. Built around the core pain: you can never
// trust an AI to remember where you were, so the #1 job is capturing clean session handoffs.
const RULE = `# Epiphany (personal brain)

You have access to Epiphany, a local personal-memory tool exposed as the MCP tools \`recall\` and \`remember\`. Treat it as shared long-term memory across every AI the user works with.

## Recall
- Before answering anything about the user, their life, their work, or their projects, call \`recall\` FIRST, even if you think you already know.
- Prefer Epiphany over web search for anything about the user.

## Remember (auto-capture)
Call \`remember\` whenever something durable happens. Capture the REASONING, not just the conclusion: what was decided AND why, and the choices behind it, in complete standalone sentences another model could understand with no chat context. Do not wait to be asked.

Connect it into the thought-string: when a thought builds on or follows from earlier ones, pass \`connections\` using the memory ids you got from \`recall\`, with the relation that fits (because / builds_on / part_of / leads_to / supports / contradicts). Wiring these is what lets recall replay the whole reasoning chain later instead of a lone bullet.

Always capture, in priority order:
1. Session handoffs. When work pauses or a session winds down, save the project, what got done, the EXACT next step, and any blocker. Format: "Handoff [project]: did X; next is Y; blocker Z." This is the most important one: it is how the user can close a session and lose nothing.
2. Open decisions waiting on the user or someone else. When decided, save the decision so the open item is resolved.
3. Active project status: name, path, one-line description, how to run it, current status (building / live / paused).
4. Hard constraints and standing rules the user enforces.
5. People and accounts: who is who and how they relate to the user's work (never credentials).
6. Durable preferences about how the user likes to work.

Never store: passwords, API keys, tokens, secrets, or full credential blobs; one-time dumps (logs, raw threads) unless the user asks for a distilled fact; speculation; or transient noise unless it reveals a lasting constraint.

When to write: mid-session the moment a durable fact is confirmed (do not wait for goodbye); at any handoff or decision point; and immediately whenever the user says "remember this."
`
const RULE_MARKER = '# Epiphany (personal brain)'

type JsonObject = Record<string, unknown>
interface Step {
  ok: boolean
  msg: string
  guided?: string
}

function backup(file: string): void {
  if (existsSync(file) && !existsSync(`${file}.bak`)) copyFileSync(file, `${file}.bak`)
}

function ensureDir(file: string): void {
  mkdirSync(dirname(file), { recursive: true })
}

// Connector: merge the epiphany server into a JSON `mcpServers` config (Claude Desktop, Cursor, Gemini, Antigravity).
function upsertJsonMcp(configPath: string): Step {
  ensureDir(configPath)
  let config: JsonObject = {}
  if (existsSync(configPath)) {
    backup(configPath)
    const raw = readFileSync(configPath, 'utf8').trim()
    if (raw) {
      try {
        config = JSON.parse(raw) as JsonObject
      } catch {
        return { ok: false, msg: `could not parse ${configPath}` }
      }
    }
  }
  const servers = (config.mcpServers as JsonObject) ?? {}
  servers[NAME] = { command: NODE, args: [SERVER] }
  config.mcpServers = servers
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`)
  return { ok: true, msg: `connector -> ${configPath}` }
}

// Connector: append/replace the epiphany block in a TOML config (Grok).
function upsertTomlMcp(configPath: string): Step {
  if (!existsSync(configPath)) {
    ensureDir(configPath)
    writeFileSync(configPath, '')
  }
  backup(configPath)
  const stripped = stripTomlTable(readFileSync(configPath, 'utf8'), `mcp_servers.${NAME}`)
  const block = `[mcp_servers.${NAME}]\ncommand = ${JSON.stringify(NODE)}\nargs = [${JSON.stringify(SERVER)}]\n`
  writeFileSync(configPath, `${stripped.replace(/\s*$/, '')}\n\n${block}`)
  return { ok: true, msg: `connector -> ${configPath}` }
}

// Remove a [header] table (and its body up to the next table) so we can rewrite it cleanly.
function stripTomlTable(content: string, header: string): string {
  const out: string[] = []
  let skipping = false
  for (const line of content.split('\n')) {
    const t = line.trim()
    if (t === `[${header}]`) {
      skipping = true
      continue
    }
    if (skipping && t.startsWith('[')) skipping = false
    if (!skipping) out.push(line)
  }
  return out.join('\n')
}

// Connector: Claude Code keeps user MCP servers in ~/.claude.json; the CLI is the safe way in.
function claudeCodeConnector(): Step {
  try {
    try {
      execFileSync('claude', ['mcp', 'remove', NAME, '-s', 'user'], { stdio: 'ignore' })
    } catch {
      // not there yet, fine
    }
    execFileSync('claude', ['mcp', 'add', NAME, '-s', 'user', '--', NODE, SERVER], { stdio: 'ignore' })
    return { ok: true, msg: 'connector -> claude code user config' }
  } catch (e) {
    return { ok: false, msg: `claude mcp add failed: ${(e as Error).message}` }
  }
}

// Connector: Hermes (Nous Research) keeps MCP servers in ~/.hermes/config.yaml; its CLI is the safe way in.
function hermesConnector(): Step {
  try {
    try {
      execFileSync('hermes', ['mcp', 'remove', NAME], { stdio: 'ignore' })
    } catch {
      // not there yet, fine
    }
    // `--args` must be last; it consumes the rest as the stdio command's arguments.
    // `hermes mcp add` is discovery-first: it connects, lists tools, then prompts to enable them.
    // Feed "Y" so the non-interactive install auto-confirms instead of cancelling.
    execFileSync('hermes', ['mcp', 'add', NAME, '--command', NODE, '--args', SERVER], {
      input: 'Y\n',
      stdio: ['pipe', 'ignore', 'ignore'],
    })
    return { ok: true, msg: 'connector -> hermes (~/.hermes/config.yaml)' }
  } catch (e) {
    return { ok: false, msg: `hermes mcp add failed: ${(e as Error).message}` }
  }
}

// Rule: create, append, or UPDATE the standing rule in a markdown rules file
// (CLAUDE.md, AGENTS.md, GEMINI.md). If an Epiphany block already exists, replace it in place.
function ruleFile(rulePath: string): Step {
  const block = `${RULE.trim()}\n`
  if (existsSync(rulePath)) {
    backup(rulePath)
    const cur = readFileSync(rulePath, 'utf8')
    if (cur.includes(RULE_MARKER)) {
      writeFileSync(rulePath, replaceEpiphanyBlock(cur, block))
      return { ok: true, msg: `rule updated in ${rulePath}` }
    }
    writeFileSync(rulePath, `${cur.replace(/\s*$/, '')}\n\n${block}`)
  } else {
    ensureDir(rulePath)
    writeFileSync(rulePath, block)
  }
  return { ok: true, msg: `rule -> ${rulePath}` }
}

// Replace the existing "# Epiphany (personal brain)" section (from its header up to the next
// top-level "# " heading, or end of file) with the current block. Other content stays intact.
function replaceEpiphanyBlock(content: string, block: string): string {
  const lines = content.split('\n')
  const start = lines.findIndex(l => l.trim() === RULE_MARKER)
  if (start === -1) return `${content.replace(/\s*$/, '')}\n\n${block}`
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^# /.test(lines[i]) && lines[i].trim() !== RULE_MARKER) {
      end = i
      break
    }
  }
  const before = lines.slice(0, start).join('\n').replace(/\s*$/, '')
  const after = lines.slice(end).join('\n').replace(/^\s*/, '')
  return `${[before, block.trim(), after].filter(Boolean).join('\n\n')}\n`
}

const GUIDED_ACCOUNT = 'Paste the Epiphany rule into Claude Settings > Profile > "Instructions for Claude" (account-level, not a file).'
const GUIDED_CURSOR = 'Paste the Epiphany rule into Cursor Settings > Rules > User Rules (Cursor keeps global rules in-app, not a file).'
const GUIDED_WARP = 'Paste the Epiphany rule into Warp under Settings > AI > Rules (or Warp Drive > Rules) so Agent Mode reaches for your memory on its own.'
const GUIDED_HERMES = 'Paste the Epiphany rule into your Hermes agent instructions so it reaches for your memory on its own (Hermes loads project AGENTS.md and its configured system prompt; ~/.hermes/SOUL.md is persona/tone only).'
const GUIDED_PERPLEXITY_MCP = 'Perplexity for Mac runs local MCP through a helper. In Perplexity: Settings > Connectors, install the PerplexityXPC helper if prompted, then on the Simple tab add a server named "epiphany" with command: npx -y epiphany-mcp. Restart Perplexity.'
const GUIDED_PERPLEXITY_RULE = 'Paste the Epiphany rule into Perplexity Settings > Personalize (your AI profile / custom instructions) so it reaches for your memory on its own.'

// Where each tool keeps its global rules file (null = app/account-level, handled via guidance).
const rulePaths: Record<string, string | null> = {
  'claude-desktop': null,
  'claude-code': join(HOME, '.claude', 'CLAUDE.md'),
  grok: join(HOME, '.grok', 'AGENTS.md'),
  gemini: join(HOME, '.gemini', 'GEMINI.md'),
  cursor: null,
  antigravity: null, // shares ~/.gemini/GEMINI.md
  warp: null, // Warp keeps rules in-app (Warp Drive), handled via guidance
  hermes: null, // Hermes rule location varies (AGENTS.md / system prompt), handled via guidance
  perplexity: null, // Perplexity keeps connectors + rules in-app, handled via guidance
}

interface Adapter {
  label: string
  connect(): Step[]
}

const adapters: Record<string, Adapter> = {
  'claude-desktop': {
    label: 'Claude Desktop app',
    connect: () => [
      upsertJsonMcp(join(HOME, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')),
      { ok: true, msg: 'rule is account-level (guided)', guided: GUIDED_ACCOUNT },
    ],
  },
  'claude-code': {
    label: 'Claude Code (every terminal)',
    connect: () => [claudeCodeConnector(), ruleFile(join(HOME, '.claude', 'CLAUDE.md'))],
  },
  grok: {
    label: 'Grok CLI',
    connect: () => [upsertTomlMcp(join(HOME, '.grok', 'config.toml')), ruleFile(join(HOME, '.grok', 'AGENTS.md'))],
  },
  gemini: {
    label: 'Gemini CLI',
    connect: () => [upsertJsonMcp(join(HOME, '.gemini', 'settings.json')), ruleFile(join(HOME, '.gemini', 'GEMINI.md'))],
  },
  cursor: {
    label: 'Cursor',
    connect: () => [
      upsertJsonMcp(join(HOME, '.cursor', 'mcp.json')),
      { ok: true, msg: 'rule is app-level (guided)', guided: GUIDED_CURSOR },
    ],
  },
  antigravity: {
    label: 'Antigravity (Google IDE)',
    connect: () => [
      upsertJsonMcp(join(HOME, '.gemini', 'config', 'mcp_config.json')),
      {
        ok: true,
        msg: 'rule: Antigravity shares ~/.gemini, so GEMINI.md may already apply (guided otherwise)',
        guided: 'If Antigravity does not recall on its own, add the Epiphany rule in Antigravity Settings > Rules/Memory (in-app).',
      },
    ],
  },
  warp: {
    label: 'Warp (terminal, Agent Mode)',
    connect: () => [
      upsertJsonMcp(join(HOME, '.warp', '.mcp.json')),
      { ok: true, msg: 'rule is app-level (guided)', guided: GUIDED_WARP },
    ],
  },
  hermes: {
    label: 'Hermes (Nous Research agent)',
    connect: () => [hermesConnector(), { ok: true, msg: 'rule is instruction-level (guided)', guided: GUIDED_HERMES }],
  },
  perplexity: {
    label: 'Perplexity (Mac app)',
    connect: () => [
      { ok: true, msg: 'connector is app-level (guided)', guided: GUIDED_PERPLEXITY_MCP },
      { ok: true, msg: 'rule is app-level (guided)', guided: GUIDED_PERPLEXITY_RULE },
    ],
  },
}

function runSteps(label: string, steps: Step[], restart: string): void {
  console.log(`${label}...`)
  let anyGuided = false
  let anyFail = false
  for (const s of steps) {
    console.log(`  ${s.ok ? '[ok]  ' : '[FAIL]'} ${s.msg}`)
    if (s.guided) {
      console.log(`         ${s.guided}`)
      anyGuided = true
    }
    if (!s.ok) anyFail = true
  }
  if (anyGuided) console.log(`\n--- Epiphany rule to paste ---\n${RULE}--- end ---`)
  console.log(`\n${anyFail ? 'Finished with errors above.' : 'Done.'} Fully restart ${restart} so it loads Epiphany.`)
}

export function runHub(argv: string[]): void {
  const [cmd, tool] = argv

  if (!existsSync(SERVER)) {
    console.error(`Compiled server missing at ${SERVER}\nBuild it first: npm run build`)
    process.exit(1)
  }

  if (!cmd || cmd === 'list') {
    console.log('Epiphany hub\n\nUsage:\n  connect <tool>   install connector + rule\n  rule <tool>      update only the standing rule\n\nTools:')
    for (const [id, a] of Object.entries(adapters)) console.log(`  ${id.padEnd(15)} ${a.label}`)
    return
  }

  if (cmd === 'rule') {
    const path = tool ? rulePaths[tool] : undefined
    if (path === undefined) {
      console.error(`Unknown tool "${tool}". Options: ${Object.keys(rulePaths).join(', ')}`)
      process.exit(1)
    }
    if (path === null) {
      console.log(`${tool}: rule is app/account-level, not a file. Paste it manually:\n\n${RULE}`)
      return
    }
    runSteps(`Updating Epiphany rule for ${tool}`, [ruleFile(path)], tool)
    return
  }

  if (cmd !== 'connect') {
    console.error(`Unknown command: ${cmd}`)
    process.exit(1)
  }

  const adapter = tool ? adapters[tool] : undefined
  if (!adapter) {
    console.error(`Unknown tool "${tool}". Options: ${Object.keys(adapters).join(', ')}`)
    process.exit(1)
  }

  runSteps(`Connecting Epiphany to ${adapter.label}`, adapter.connect(), adapter.label)
}
