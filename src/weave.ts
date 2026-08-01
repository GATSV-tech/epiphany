import { homedir } from 'node:os'
import { join } from 'node:path'
import { Brain, RELATIONS, type Relation } from './brain.js'

// `epiphany weave` — fill in the reasoning graph. The brain auto-links memories by similarity,
// but the *typed* threads (because / builds_on / contradicts ...) are what make recall walk a
// reasoning chain, and agents rarely wire them. This reads your similar-but-unconnected pairs
// and asks an LLM which ones have a real, specific relationship, then wires the confident ones.
//
// It uses whichever LLM key you have set — Gemini (has a free tier), OpenAI, or Anthropic. This
// is the one optional step that leaves your machine, via your own key. Recall, remember, and the
// embeddings stay fully local. Enrichment only.

const DB_PATH = process.env.EPIPHANY_DB_PATH ?? join(homedir(), '.epiphany', 'brain.db')
const OVERRIDE_MODEL = process.env.EPIPHANY_WEAVE_MODEL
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

interface Provider {
  label: string
  ask(prompt: string): Promise<string>
}

function short(s: string, n = 280): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}

// Pick a provider from whatever key is present. Gemini first: it has a free tier.
function pickProvider(): Provider | null {
  const gemini = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY
  const openai = process.env.OPENAI_API_KEY
  const anthropic = process.env.ANTHROPIC_API_KEY

  if (gemini) {
    const model = OVERRIDE_MODEL ?? 'gemini-2.0-flash'
    return {
      label: `Gemini (${model})`,
      async ask(prompt) {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${gemini}`
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
        })
        if (!res.ok) throw new Error(`Gemini API ${res.status}: ${(await res.text()).slice(0, 200)}`)
        const body = (await res.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> }
        return body.candidates?.[0]?.content?.parts?.[0]?.text ?? ''
      },
    }
  }

  if (openai) {
    const model = OVERRIDE_MODEL ?? 'gpt-4o-mini'
    return {
      label: `OpenAI (${model})`,
      async ask(prompt) {
        const res = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${openai}` },
          body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }] }),
        })
        if (!res.ok) throw new Error(`OpenAI API ${res.status}: ${(await res.text()).slice(0, 200)}`)
        const body = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> }
        return body.choices?.[0]?.message?.content ?? ''
      },
    }
  }

  if (anthropic) {
    const model = OVERRIDE_MODEL ?? 'claude-haiku-4-5-20251001'
    return {
      label: `Anthropic (${model})`,
      async ask(prompt) {
        const res = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': anthropic, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({ model, max_tokens: 1500, messages: [{ role: 'user', content: prompt }] }),
        })
        if (!res.ok) throw new Error(`Anthropic API ${res.status}: ${(await res.text()).slice(0, 200)}`)
        const body = (await res.json()) as { content?: Array<{ text?: string }> }
        return body.content?.[0]?.text ?? ''
      },
    }
  }

  return null
}

async function classify(provider: Provider, pairs: Array<{ aId: number; aContent: string; bId: number; bContent: string }>): Promise<Verdict[]> {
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

  const text = await provider.ask(prompt)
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
  const provider = pickProvider()
  if (!provider) {
    console.log('`epiphany weave` reads your memories and wires the reasoning connections between them, using an LLM.')
    console.log('Set ONE of these keys (whichever you have) and re-run. Recall, remember, and embeddings all stay local.\n')
    console.log('  Gemini (has a FREE tier — get a key at aistudio.google.com):')
    console.log('    export GEMINI_API_KEY=...')
    console.log('  OpenAI:')
    console.log('    export OPENAI_API_KEY=...')
    console.log('  Anthropic (needs API credits):')
    console.log('    export ANTHROPIC_API_KEY=...')
    console.log('\nThen: epiphany weave')
    return
  }

  const brain = new Brain(DB_PATH)
  const memories = brain.all()
  const byId = new Map(memories.map(m => [m.id, m]))
  const pairKey = (a: number, b: number): string => `${Math.min(a, b)}-${Math.max(a, b)}`
  const existing = new Set(brain.allEdges().map(e => pairKey(e.src, e.dst)))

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

  console.log(`Using ${provider.label}. Examining ${candidates.length} related memory pairs for real reasoning connections...\n`)
  let added = 0
  let failed = 0
  for (let i = 0; i < candidates.length; i += BATCH) {
    const batch = candidates.slice(i, i + BATCH).map(l => {
      const a = byId.get(l.a)!
      const b = byId.get(l.b)!
      return { aId: a.id, aContent: a.content, bId: b.id, bContent: b.content }
    })
    let verdicts: Verdict[] = []
    try {
      verdicts = await classify(provider, batch)
    } catch (e) {
      failed++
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

  console.log(`\nDone. Wired ${added} reasoning connection(s)${failed ? ` (${failed} batch(es) failed)` : ''}. See them: epiphany graph`)
  brain.close()
}
