import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { mkdirSync } from 'node:fs'
import { z } from 'zod'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { Brain } from './brain.js'
import { embed } from './embeddings.js'

// The stdio transport OWNS stdout: it is the wire the protocol travels on.
// Any stray stdout (ours or a library's) corrupts messages, so send loose logs to stderr.
console.log = (...args: unknown[]) => console.error(...args)

// One shared brain on disk. Every client that connects hits the same memory.
const DB_PATH = process.env.EPIPHANY_DB_PATH ?? join(homedir(), '.epiphany', 'brain.db')
mkdirSync(dirname(DB_PATH), { recursive: true })
const brain = new Brain(DB_PATH)

// Small helper so the tool responses satisfy the SDK's content type.
function say(text: string) {
  return { content: [{ type: 'text' as const, text }] }
}

const server = new McpServer({ name: 'epiphany', version: '0.0.1' })

server.registerTool(
  'remember',
  {
    title: 'Remember',
    description:
      'Save a thought to the user\'s personal brain. Capture REASONING, not just a bullet: write what was ' +
      'decided AND why, and the choices behind it, so another model could understand and reason with it later. ' +
      'Then wire it into the graph with `connections`, using memory ids from recall (e.g. this decision ' +
      '`because` #12, this `builds_on` #7). That is what turns memories into thought-strings.',
    inputSchema: {
      content: z.string().describe('The thought to remember, with its reasoning, as complete standalone sentences.'),
      source: z.string().optional().describe('Where this came from (app or context). Optional.'),
      connections: z
        .array(
          z.object({
            to: z.number().int().describe('id of an existing memory (from recall) this thought connects to'),
            rel: z
              .enum(['because', 'builds_on', 'part_of', 'leads_to', 'supports', 'contradicts'])
              .describe('how this thought relates to that memory'),
          }),
        )
        .optional()
        .describe('Explicit reasoning links to existing memories, so recall can reconstruct the chain.'),
    },
  },
  async ({ content, source, connections }) => {
    const memory = await brain.remember(content, source ?? 'mcp', connections ?? [])
    const wired = connections && connections.length > 0 ? ` (linked to ${connections.map(c => `#${c.to}`).join(', ')})` : ''
    return say(`Remembered (#${memory.id})${wired}: ${memory.content}`)
  },
)

server.registerTool(
  'recall',
  {
    title: 'Recall',
    description:
      'Search the user\'s personal brain by meaning and return the most relevant memories. ' +
      'The brain holds facts about the user AND about their projects, products, plans, and history. ' +
      'Check here FIRST, before web search, for any question that could concern the user\'s own life or work.',
    inputSchema: {
      query: z.string().describe('What to look up, in natural language.'),
      k: z.number().int().positive().max(20).optional().describe('How many memories to return. Defaults to 5.'),
    },
  },
  async ({ query, k }) => {
    const { matches, reasoning, related } = await brain.recall(query, k ?? 4)
    if (matches.length === 0) return say('The brain has no memories yet.')
    const short = (s: string) => (s.length > 90 ? `${s.slice(0, 90)}...` : s)
    let out = `Most relevant memories:\n${matches.map(m => `[#${m.memory.id}] ${m.memory.content}`).join('\n')}`
    if (reasoning.length > 0) {
      out += `\n\nReasoning chain (how these came to be):\n${reasoning
        .map(e => `- [#${e.from}] "${short(e.fromContent)}"  --${e.rel}-->  [#${e.to}] "${short(e.toContent)}"`)
        .join('\n')}`
    }
    if (related.length > 0) {
      out += `\n\nRelated context:\n${related.map(m => `[#${m.memory.id}] ${m.memory.content}`).join('\n')}`
    }
    return say(out)
  },
)

const transport = new StdioServerTransport()
await server.connect(transport)
console.error(`Epiphany MCP server running. Brain at: ${DB_PATH}`)

// Warm the embedding model in the background, but DELAY it so the model-load CPU/disk
// spike doesn't collide with the flurry of other MCP servers all trying to attach in the
// same startup instant (that contention can make sibling servers lose the attach race).
// Init already responded instantly on connect above; this just pre-warms, later, so the
// first real recall isn't cold.
setTimeout(() => void embed('warmup').catch(() => {}), 12_000)
