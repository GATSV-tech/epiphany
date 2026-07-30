import { fileURLToPath } from 'node:url'
import { rmSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

// Run the server through the locally installed tsx, in its own process, like a real client would.
const SERVER = fileURLToPath(new URL('../src/mcp-server.ts', import.meta.url))
const TSX_BIN = fileURLToPath(new URL('../node_modules/.bin/tsx', import.meta.url))
const TEST_DB = fileURLToPath(new URL('../.epiphany/mcp-test.db', import.meta.url))

interface ToolResult {
  content?: Array<{ type: string; text?: string }>
}

function textOf(result: ToolResult): string {
  return (result.content ?? [])
    .filter(c => c.type === 'text')
    .map(c => c.text ?? '')
    .join('\n')
}

async function main(): Promise<void> {
  // Fresh brain each run so the test is deterministic.
  mkdirSync(dirname(TEST_DB), { recursive: true })
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      rmSync(TEST_DB + suffix)
    } catch {
      // not there yet, fine
    }
  }

  const transport = new StdioClientTransport({
    command: TSX_BIN,
    args: [SERVER],
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', EPIPHANY_DB_PATH: TEST_DB },
  })
  const client = new Client({ name: 'epiphany-test', version: '0.0.1' })
  await client.connect(transport)

  const tools = await client.listTools()
  console.log('Connected to Epiphany over MCP. Tools it exposes:', tools.tools.map(t => t.name).join(', '))

  console.log('\nWriting memories THROUGH the remember tool (as a client, not a script)...')
  await client.callTool({ name: 'remember', arguments: { content: 'I had pasta for lunch today', source: 'mcp-test' } })
  await client.callTool({ name: 'remember', arguments: { content: 'The weekly planning meeting is on Thursday', source: 'mcp-test' } })
  await client.callTool({ name: 'remember', arguments: { content: 'The new landing page should use a dark theme', source: 'mcp-test' } })

  const question = 'what did I eat earlier?'
  console.log(`\nAsking THROUGH the recall tool, in different words: "${question}"`)
  const res = (await client.callTool({ name: 'recall', arguments: { query: question, k: 3 } })) as ToolResult
  const text = textOf(res)
  console.log('\nEpiphany replied over the protocol:\n' + text)

  const matchLines = text.split('\n').filter(l => l.startsWith('[#'))
  const passed = matchLines.length > 0 && /pasta/i.test(matchLines[0])
  console.log(`\nMCP PASTA TEST: ${passed ? 'PASS' : 'FAIL'} - recall over the protocol ${passed ? 'returned' : 'did NOT return'} pasta as the top memory.`)

  await client.close()
  process.exit(passed ? 0 : 1)
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
