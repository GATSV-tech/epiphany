import Database from 'better-sqlite3'

export interface Memory {
  id: number
  content: string
  source: string
  createdAt: string
  embedding: number[]
}

export interface NewMemory {
  content: string
  source: string
  embedding: number[]
}

interface MemoryRow {
  id: number
  content: string
  source: string
  created_at: string
  embedding: string
}

/**
 * Local memory store on disk. Three tables:
 *  - memories: the thoughts themselves (content carries the reasoning, not just a fact).
 *  - links:    automatic similarity edges (undirected, weighted) — the "related" web.
 *  - edges:    explicit, directed, typed reasoning edges an agent asserts (this because that,
 *              this builds_on that, this part_of that) — the thought-strings.
 */
export class MemoryStore {
  private db: Database.Database

  constructor(dbPath: string) {
    this.db = new Database(dbPath)
    this.db.pragma('journal_mode = WAL')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        content TEXT NOT NULL,
        source TEXT NOT NULL,
        created_at TEXT NOT NULL,
        embedding TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS links (
        a INTEGER NOT NULL,
        b INTEGER NOT NULL,
        weight REAL NOT NULL,
        PRIMARY KEY (a, b)
      );
      CREATE TABLE IF NOT EXISTS edges (
        src INTEGER NOT NULL,
        dst INTEGER NOT NULL,
        rel TEXT NOT NULL,
        PRIMARY KEY (src, dst, rel)
      );
      CREATE TABLE IF NOT EXISTS ingested (
        key TEXT PRIMARY KEY,
        at TEXT NOT NULL
      );
    `)
  }

  add(memory: NewMemory): Memory {
    const createdAt = new Date().toISOString()
    const info = this.db
      .prepare('INSERT INTO memories (content, source, created_at, embedding) VALUES (?, ?, ?, ?)')
      .run(memory.content, memory.source, createdAt, JSON.stringify(memory.embedding))
    return {
      id: Number(info.lastInsertRowid),
      content: memory.content,
      source: memory.source,
      createdAt,
      embedding: memory.embedding,
    }
  }

  all(): Memory[] {
    const rows = this.db
      .prepare('SELECT id, content, source, created_at, embedding FROM memories')
      .all() as MemoryRow[]
    return rows.map(this.hydrate)
  }

  getById(id: number): Memory | undefined {
    const row = this.db
      .prepare('SELECT id, content, source, created_at, embedding FROM memories WHERE id = ?')
      .get(id) as MemoryRow | undefined
    return row ? this.hydrate(row) : undefined
  }

  recent(limit: number): Memory[] {
    const rows = this.db
      .prepare('SELECT id, content, source, created_at, embedding FROM memories ORDER BY id DESC LIMIT ?')
      .all(limit) as MemoryRow[]
    return rows.map(this.hydrate)
  }

  // Curation: forget a memory and every connection touching it.
  remove(id: number): boolean {
    const info = this.db.prepare('DELETE FROM memories WHERE id = ?').run(id)
    this.db.prepare('DELETE FROM links WHERE a = ? OR b = ?').run(id, id)
    this.db.prepare('DELETE FROM edges WHERE src = ? OR dst = ?').run(id, id)
    return info.changes > 0
  }

  count(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM memories').get() as { n: number }
    return row.n
  }

  edgeCount(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM edges').get() as { n: number }
    return row.n
  }

  // How many memories came from each source (user, ingested sessions, etc.).
  sourceCounts(): Array<{ source: string; n: number }> {
    return this.db
      .prepare('SELECT source, COUNT(*) AS n FROM memories GROUP BY source ORDER BY n DESC')
      .all() as Array<{ source: string; n: number }>
  }

  private hydrate(row: MemoryRow): Memory {
    return {
      id: row.id,
      content: row.content,
      source: row.source,
      createdAt: row.created_at,
      embedding: JSON.parse(row.embedding) as number[],
    }
  }

  // --- similarity links (auto "related" web) ---

  addLink(x: number, y: number, weight: number): void {
    if (x === y) return
    const a = Math.min(x, y)
    const b = Math.max(x, y)
    this.db.prepare('INSERT OR REPLACE INTO links (a, b, weight) VALUES (?, ?, ?)').run(a, b, weight)
  }

  neighbors(id: number): Array<{ id: number; weight: number }> {
    const rows = this.db
      .prepare('SELECT a, b, weight FROM links WHERE a = ? OR b = ?')
      .all(id, id) as Array<{ a: number; b: number; weight: number }>
    return rows.map(r => ({ id: r.a === id ? r.b : r.a, weight: r.weight }))
  }

  clearLinks(): void {
    this.db.exec('DELETE FROM links')
  }

  // --- explicit reasoning edges (directed, typed — the thought-strings) ---

  addEdge(src: number, dst: number, rel: string): void {
    if (src === dst) return
    this.db.prepare('INSERT OR IGNORE INTO edges (src, dst, rel) VALUES (?, ?, ?)').run(src, dst, rel)
  }

  edgesFrom(id: number): Array<{ dst: number; rel: string }> {
    return this.db.prepare('SELECT dst, rel FROM edges WHERE src = ?').all(id) as Array<{ dst: number; rel: string }>
  }

  edgesTo(id: number): Array<{ src: number; rel: string }> {
    return this.db.prepare('SELECT src, rel FROM edges WHERE dst = ?').all(id) as Array<{ src: number; rel: string }>
  }

  // --- whole-graph reads (for the visual graph view) ---

  allEdges(): Array<{ src: number; dst: number; rel: string }> {
    return this.db.prepare('SELECT src, dst, rel FROM edges').all() as Array<{ src: number; dst: number; rel: string }>
  }

  allLinks(): Array<{ a: number; b: number; weight: number }> {
    return this.db.prepare('SELECT a, b, weight FROM links').all() as Array<{ a: number; b: number; weight: number }>
  }

  // --- ingest dedup: which external session logs we've already indexed ---

  isIngested(key: string): boolean {
    return this.db.prepare('SELECT 1 FROM ingested WHERE key = ?').get(key) !== undefined
  }

  markIngested(key: string): void {
    this.db.prepare('INSERT OR IGNORE INTO ingested (key, at) VALUES (?, ?)').run(key, new Date().toISOString())
  }

  close(): void {
    this.db.close()
  }
}
