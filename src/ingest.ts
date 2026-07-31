import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Brain } from './brain.js'

// The backstop: read the session transcripts tools already write to disk and index each one
// into the brain, so no session is ever lost, even one that crashed before any agent saved it.
// It stores a compact, findable record that points at the full transcript on disk (recoverable).

const DB_PATH = process.env.EPIPHANY_DB_PATH ?? join(homedir(), '.epiphany', 'brain.db')

// The on-disk roots where tools write their session logs. The watcher (src/watch.ts) watches
// these for changes; the sweep below reads them. Keep both fed from this one list.
export const SOURCE_DIRS: string[] = [join(homedir(), '.grok', 'sessions')]

interface SessionRecord {
  tool: string
  sessionId: string
  title: string
  messages: number
  updatedAt: string
  cwd: string
  logPath: string
}

interface GrokSummary {
  session_summary?: string
  num_messages?: number
  updated_at?: string
  created_at?: string
  info?: { cwd?: string }
}

function safeIsDir(p: string): boolean {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

// Grok writes each session to ~/.grok/sessions/<encoded-cwd>/<session-id>/ with a summary.json.
function grokSessions(): SessionRecord[] {
  const base = SOURCE_DIRS[0]
  if (!existsSync(base)) return []
  const records: SessionRecord[] = []
  for (const cwdDir of readdirSync(base)) {
    const cwdPath = join(base, cwdDir)
    if (!safeIsDir(cwdPath)) continue
    for (const sid of readdirSync(cwdPath)) {
      const sdir = join(cwdPath, sid)
      if (!safeIsDir(sdir)) continue
      const summaryPath = join(sdir, 'summary.json')
      if (!existsSync(summaryPath)) continue
      let summary: GrokSummary
      try {
        summary = JSON.parse(readFileSync(summaryPath, 'utf8')) as GrokSummary
      } catch {
        continue
      }
      const chatPath = join(sdir, 'chat_history.jsonl')
      records.push({
        tool: 'grok',
        sessionId: sid,
        title: (summary.session_summary ?? '').trim() || '(untitled session)',
        messages: Number(summary.num_messages ?? 0),
        updatedAt: summary.updated_at ?? summary.created_at ?? '',
        cwd: summary.info?.cwd ?? decode(cwdDir),
        logPath: existsSync(chatPath) ? chatPath : sdir,
      })
    }
  }
  return records
}

const SOURCES: Array<() => SessionRecord[]> = [grokSessions]

export async function runIngest(opts: { quiet?: boolean } = {}): Promise<number> {
  const brain = new Brain(DB_PATH)

  // Collect only sessions we have not indexed yet, so an empty run never loads the model.
  const fresh: SessionRecord[] = []
  for (const source of SOURCES) {
    for (const rec of source()) {
      if (!brain.isIngested(`${rec.tool}:${rec.sessionId}`)) fresh.push(rec)
    }
  }

  if (fresh.length === 0) {
    if (!opts.quiet) console.log('No new sessions to index.')
    brain.close()
    return 0
  }

  for (const rec of fresh) {
    const date = rec.updatedAt ? rec.updatedAt.slice(0, 10) : 'unknown date'
    const content =
      `Session log [${rec.tool}, ${date}]: ${rec.title}. ${rec.messages} messages, in ${rec.cwd}. ` +
      `Full transcript is recoverable on disk at ${rec.logPath}.`
    await brain.remember(content, `session-index:${rec.tool}`)
    brain.markIngested(`${rec.tool}:${rec.sessionId}`)
    console.log(`indexed [${rec.tool}] ${rec.title.slice(0, 60)} (${rec.messages} msgs)`)
  }

  console.log(`\nDone. Indexed ${fresh.length} new session(s).`)
  brain.close()
  return fresh.length
}
