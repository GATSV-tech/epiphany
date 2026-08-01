import { homedir } from 'node:os'
import { join } from 'node:path'
import { Brain, RELATIONS, type Relation } from './brain.js'

// `epiphany weave` — fill in the reasoning graph. The brain auto-links memories by similarity,
// but the *typed* threads (because / builds_on / contradicts ...) are what make recall walk a
// reasoning chain, and agents rarely wire them. This reads your similar-but-unconnected pairs
// and asks an LLM which ones have a real, specific relationship, then wires the confident ones.
//
// This is the one optional step that leaves your machine: it uses YOUR Anthropic API key.
// Recall, remember, and the embeddings stay fully local. Enrichment only.

const DB_PATH = process.env.EPIPHANY_DB_PATH ?? join(homedir(), '.epiphany', 'brain.db')
const MODEL = process.env.EPIPHANY_WEAVE_MODEL ?? 'claude-haiku-4-5-20251001'
const MAX_PAIRS = 160
const BATCH = 12

const REL_DEFS = [
  '- because: the first memory holds/was decided BECAUSE of the second (the second is its reason)',
  '- builds_on: the first extends or develops the second',
  '- part_of: the first is a component or sub-part of the second',
  '- leads_to: the first causes or results in the second',
  '- supports: the first is evidence or support for the second',
  '- contradicts: the first conflicts with the second',
].join('\n')

interface Verdict {
  from: number
  to: number
  rel: Relation
}

function short(s: string, n = 280): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}

// Ask the model to classify a batch of candidate pairs. Returns only confident, typed verdicts.
async function classify(key: string, pairs: Array<{ aId: number; aContent: string; bId: number; bContent: string }>): Promise<Verdict[]> {
  const list = pairs
    .map((p, i) => `Pair ${i + 1}:\n  #${p.aId}: ${short(p.aContent)}\n  #${p.bId}: ${short(p.bContent)}`)
    .join('\n\n')

  const prompt = `You are wiring a reasoning graph between a person's memories. For each pair, decide whether there is a REAL, specific reasoning relationship, its direction, and its type. Prefer "none" unless the relationship is genuinely clear and specific — sharing a topic is NOT a relationship.

Relation types (directional, from the first id to the second id):
${REL_DEFS}

Pairs:
${list}

Respond with ONLY a JSON array, one object per pair, in order:
[{"pair":1,"from":<memory id>,"to":<memory id>,"rel":"because|builds_on|part_of|leads_to|supports|contradicts|none"}]
"from" and "to" are the two memory ids in the direction the relation runs. Use "none" liberally.`

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: MODEL, max_tokens: 1500, messages: [{ role: 'user', content: prompt }] }),
  })
  if (!res.ok) throw new Error(`Anthropic API ${res.status}: ${(await res.text()).slice(0, 200)}`)

  const body = (await res.json()) as { content?: Array<{ text?: string }> }
  const text = body.content?.[0]?.text ?? ''
  const match = text.match(/\[[\s\S]*\]/)
  if (!match) return []
  let parsed: Array<{ from?: unknown; to?: unknown; rel?: unknown }>
  try {
    parsed = JSON.parse(match[0])
  } catch {
    return []
  }
  return parsed
    .filter(
      v =>
        typeof v.rel === 'string' &&
        (RELATIONS as string[]).includes(v.rel) &&
        Number.isInteger(v.from) &&
        Number.isInteger(v.to) &&
        v.from !== v.to,
    )
    .map(v => ({ from: v.from as number, to: v.to as number, rel: v.rel as Relation }))
}

export async function runWeave(): Promise<void> {
  const key = process.env.ANTHROPIC_API_KEY
  if (!key) {
    console.log('`epiphany weave` reads your memories and wires the reasoning connections between them, using an LLM.')
    console.log('It is the one optional step that leaves your machine — via YOUR own Anthropic API key.')
    console.log('Recall, remember, and the embeddings all stay fully local.\n')
    console.log('Set your key and re-run:')
    console.log('  export ANTHROPIC_API_KEY=sk-ant-...')
    console.log('  epiphany weave')
    return
  }

  const brain = new Brain(DB_PATH)
  const memories = brain.all()
  const byId = new Map(memories.map(m => [m.id, m]))
  const pairKey = (a: number, b: number): string => `${Math.min(a, b)}-${Math.max(a, b)}`
  const existing = new Set(brain.allEdges().map(e => pairKey(e.src, e.dst)))

  // Candidates: similar pairs that aren't already typed-connected, strongest similarity first.
  const candidates = brain
    .allLinks()
    .filter(l => !existing.has(pairKey(l.a, l.b)) && byId.has(l.a) && byId.has(l.b))
    .sort((x, y) => y.weight - x.weight)
    .slice(0, MAX_PAIRS)

  if (candidates.length === 0) {
    console.log('Nothing to weave: every related pair is already connected, or the brain is too small yet.')
    brain.close()
    return
  }

  console.log(`Examining ${candidates.length} related memory pairs for real reasoning connections...\n`)
  let added = 0
  for (let i = 0; i < candidates.length; i += BATCH) {
    const batch = candidates.slice(i, i + BATCH).map(l => {
      const a = byId.get(l.a)!
      const b = byId.get(l.b)!
      return { aId: a.id, aContent: a.content, bId: b.id, bContent: b.content }
    })
    let verdicts: Verdict[] = []
    try {
      verdicts = await classify(key, batch)
    } catch (e) {
      console.error(`  (batch ${Math.floor(i / BATCH) + 1} skipped: ${(e as Error).message})`)
      continue
    }
    for (const v of verdicts) {
      if (brain.link(v.from, v.rel, v.to)) {
        console.log(`  wired #${v.from} --${v.rel}--> #${v.to}`)
        added++
      }
    }
  }

  console.log(`\nDone. Wired ${added} reasoning connection(s). See them: epiphany graph`)
  brain.close()
}
