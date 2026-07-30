import { mkdirSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Brain } from '../src/brain.js'

const DB = fileURLToPath(new URL('../.epiphany/thread-test.db', import.meta.url))

async function main(): Promise<void> {
  mkdirSync(dirname(DB), { recursive: true })
  for (const s of ['', '-wal', '-shm']) {
    try {
      rmSync(DB + s)
    } catch {
      // not there, fine
    }
  }
  const brain = new Brain(DB)

  console.log('Capturing a real reasoning thread, each thought wired to the one it came from...\n')
  const root = await brain.remember("Epiphany must be a memory the user truly owns, private and local, not a company's.")
  const local = await brain.remember(
    "Epiphany is built local-first: it runs on the user's own machine, not as a hosted web app.",
    'seed',
    [{ to: root.id, rel: 'because' }],
  )
  const onDevice = await brain.remember(
    'Epiphany embeds and stores everything on-device with a local model, so no memory ever leaves the machine.',
    'seed',
    [{ to: local.id, rel: 'because' }],
  )
  await brain.remember('The user had a burrito for lunch.') // unrelated noise

  console.log(`thread: #${root.id} (owned) <-because- #${local.id} (local-first) <-because- #${onDevice.id} (on-device)\n`)

  const q = 'why does Epiphany keep everything on the local machine?'
  console.log(`Ask a "why" question: "${q}"\n`)

  const { matches, reasoning } = await brain.recall(q, 1)

  console.log('Top match (the surface answer):')
  for (const m of matches) console.log(`  [#${m.memory.id}] ${m.memory.content}`)

  console.log('\nReasoning chain recall reconstructed (the WHY behind the answer):')
  for (const e of reasoning) {
    console.log(`  [#${e.from}] "${e.fromContent.slice(0, 48)}..."  --${e.rel}-->  [#${e.to}] "${e.toContent.slice(0, 48)}..."`)
  }

  const reachedRoot = reasoning.some(e => e.to === root.id || e.from === root.id)
  const noNoise = !reasoning.some(e => /burrito/i.test(e.fromContent) || /burrito/i.test(e.toContent))
  const pass = reachedRoot && noNoise

  console.log(
    `\nTHREAD TEST: ${pass ? 'PASS' : 'FAIL'} - recall ${
      reachedRoot ? 'walked the full why-chain back to the root reason' : 'did NOT reach the root reason'
    }${noNoise ? '' : ', and pulled unrelated noise'}.`,
  )

  brain.close()
  process.exit(pass ? 0 : 1)
}

main().catch(e => {
  console.error(e)
  process.exit(1)
})
