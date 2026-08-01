import { embed } from './embeddings.js'
import { MemoryStore, type Memory } from './store.js'

// The relationships an agent can assert between thoughts. This is what turns a pile of
// facts into reasoning: not just "these are similar" but "this decision came from that one".
export type Relation = 'because' | 'builds_on' | 'part_of' | 'leads_to' | 'supports' | 'contradicts'
export const RELATIONS: Relation[] = ['because', 'builds_on', 'part_of', 'leads_to', 'supports', 'contradicts']

export interface Connection {
  to: number
  rel: Relation
}

export interface Scored {
  memory: Memory
  score: number
}

// One edge in the reconstructed thought-string.
export interface ReasoningEdge {
  from: number
  to: number
  rel: string
  fromContent: string
  toContent: string
}

export interface RecallResult {
  matches: Scored[] // best direct hits for the query (each carries its id)
  reasoning: ReasoningEdge[] // the explicit reasoning chain around the matches (the thought-string)
  related: Scored[] // similarity-linked context
}

const LINK_THRESHOLD = 0.35
const LINK_MAX = 6
const REASONING_DEPTH = 3 // how far to walk the reasoning graph out from a match

/**
 * Epiphany's core. Thoughts carry their reasoning; capture wires them into a directed graph;
 * recall walks that graph and returns the whole thought-string, not a lone bullet. All local.
 */
export class Brain {
  private store: MemoryStore

  constructor(dbPath: string) {
    this.store = new MemoryStore(dbPath)
  }

  /**
   * Capture a thought. Stores it, auto-links it to similar thoughts, and — the key part —
   * wires the explicit reasoning connections the agent asserts (this because that, etc.).
   */
  async remember(content: string, source = 'user', connections: Connection[] = []): Promise<Memory> {
    const embedding = await embed(content)
    const memory = this.store.add({ content, source, embedding })
    for (const link of this.topLinks(embedding, memory.id, this.store.all())) {
      this.store.addLink(memory.id, link.id, link.weight)
    }
    for (const c of connections) {
      if (this.store.getById(c.to)) this.store.addEdge(memory.id, c.to, c.rel)
    }
    return memory
  }

  /**
   * Recall by meaning, then reconstruct the thought-string: the best matches, the reasoning
   * chain that explains them (walked over explicit edges), and the similarity-linked context.
   */
  async recall(query: string, k = 4): Promise<RecallResult> {
    const q = await embed(query)
    const all = this.store.all()
    const byId = new Map(all.map(m => [m.id, m]))
    const scored = all
      .map(memory => ({ memory, score: dot(q, memory.embedding) }))
      .sort((a, b) => b.score - a.score)

    const matches = scored.slice(0, k)
    const matchIds = new Set(matches.map(m => m.memory.id))

    const reasoning = this.walkReasoning(matches.map(m => m.memory.id), byId)

    // Similarity-linked context (excluding the direct matches).
    const relatedMap = new Map<number, Scored>()
    for (const m of matches) {
      for (const nb of this.store.neighbors(m.memory.id)) {
        if (matchIds.has(nb.id) || relatedMap.has(nb.id)) continue
        const mem = byId.get(nb.id)
        if (mem) relatedMap.set(nb.id, { memory: mem, score: dot(q, mem.embedding) })
      }
    }
    const related = [...relatedMap.values()].sort((a, b) => b.score - a.score)

    return { matches, reasoning, related }
  }

  /** Breadth-first walk over explicit reasoning edges from the seed thoughts, bounded in depth. */
  private walkReasoning(seedIds: number[], byId: Map<number, Memory>): ReasoningEdge[] {
    const edges: ReasoningEdge[] = []
    const seenEdge = new Set<string>()
    const visited = new Set<number>(seedIds)
    let frontier = [...seedIds]

    const record = (from: number, to: number, rel: string): void => {
      const key = `${from}:${rel}:${to}`
      if (seenEdge.has(key)) return
      const f = byId.get(from)
      const t = byId.get(to)
      if (!f || !t) return
      seenEdge.add(key)
      edges.push({ from, to, rel, fromContent: f.content, toContent: t.content })
    }

    for (let depth = 0; depth < REASONING_DEPTH && frontier.length > 0; depth++) {
      const next: number[] = []
      for (const id of frontier) {
        for (const e of this.store.edgesFrom(id)) {
          record(id, e.dst, e.rel)
          if (!visited.has(e.dst)) {
            visited.add(e.dst)
            next.push(e.dst)
          }
        }
        for (const e of this.store.edgesTo(id)) {
          record(e.src, id, e.rel)
          if (!visited.has(e.src)) {
            visited.add(e.src)
            next.push(e.src)
          }
        }
      }
      frontier = next
    }
    return edges
  }

  count(): number {
    return this.store.count()
  }

  edgeCount(): number {
    return this.store.edgeCount()
  }

  sourceCounts(): Array<{ source: string; n: number }> {
    return this.store.sourceCounts()
  }

  // --- dashboard / curation helpers ---

  recent(limit = 10): Memory[] {
    return this.store.recent(limit)
  }

  all(): Memory[] {
    return this.store.all()
  }

  allEdges(): Array<{ src: number; dst: number; rel: string }> {
    return this.store.allEdges()
  }

  allLinks(): Array<{ a: number; b: number; weight: number }> {
    return this.store.allLinks()
  }

  get(id: number): Memory | undefined {
    return this.store.getById(id)
  }

  forget(id: number): boolean {
    return this.store.remove(id)
  }

  // Manually assert a reasoning connection between two existing memories.
  link(from: number, rel: Relation, to: number): boolean {
    if (from === to) return false
    if (!this.store.getById(from) || !this.store.getById(to)) return false
    this.store.addEdge(from, to, rel)
    return true
  }

  // The explicit reasoning edges into and out of a memory, with the other end's text.
  connectionsOf(id: number): {
    out: Array<{ rel: string; id: number; content: string }>
    in: Array<{ rel: string; id: number; content: string }>
  } {
    const out = this.store.edgesFrom(id).map(e => ({ rel: e.rel, id: e.dst, content: this.store.getById(e.dst)?.content ?? '(missing)' }))
    const inc = this.store.edgesTo(id).map(e => ({ rel: e.rel, id: e.src, content: this.store.getById(e.src)?.content ?? '(missing)' }))
    return { out, in: inc }
  }

  isIngested(key: string): boolean {
    return this.store.isIngested(key)
  }

  markIngested(key: string): void {
    this.store.markIngested(key)
  }

  close(): void {
    this.store.close()
  }

  private topLinks(embedding: number[], selfId: number, all: Memory[]): Array<{ id: number; weight: number }> {
    return all
      .filter(m => m.id !== selfId)
      .map(m => ({ id: m.id, weight: dot(embedding, m.embedding) }))
      .filter(x => x.weight >= LINK_THRESHOLD)
      .sort((a, b) => b.weight - a.weight)
      .slice(0, LINK_MAX)
  }
}

// Embeddings are normalized at creation, so cosine similarity is just the dot product.
function dot(a: number[], b: number[]): number {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i]
  return sum
}
