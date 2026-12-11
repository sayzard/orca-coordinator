// The board sends mail as its own terminal; an attested caller (a bot chat) falls back to itself.
// The board tab is found by its pane title or its tab title, so it is not created twice.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const home = mkdtempSync(join(tmpdir(), 'coord-board-'))
process.env.COORD_HOME = home
process.env.COORD_ORCA_BIN = fileURLToPath(new URL('./fixtures/fake-orca-fenced.mjs', import.meta.url))
const log = join(home, 'calls.log')
process.env.FAKE_LOG = log
const { ensureBoardHandle, sendAsBoard } = await import('../cli/lib/board.mjs')
const config = { coordinatorWorkspace: '/work/orca-coordinator' }
const body = join(home, 'body.txt')
writeFileSync(body, 'hi')
const calls = () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
const sends = () => calls().filter((a) => a[1] === 'send')
const BOARD = 'Coordinator Board'
const cacheFile = join(home, 'cache', 'board.json')
const cachedHandle = () => JSON.parse(readFileSync(cacheFile, 'utf8')).handle

/** Runs ensureBoardHandle against the given terminals and returns the handle and the orca calls it made. */
async function ensureWith(terminals, { cached = null } = {}) {
  rmSync(cacheFile, { force: true })
  if (cached) {
    mkdirSync(join(home, 'cache'), { recursive: true })
    writeFileSync(cacheFile, JSON.stringify({ handle: cached, at: 1 }))
  }
  process.env.FAKE_TERMINALS = JSON.stringify(terminals)
  const before = calls().length
  try {
    const handle = await ensureBoardHandle(config)
    const made = calls().slice(before)
    return { handle, made, created: made.filter((a) => a[1] === 'create'), retitled: made.filter((a) => a[1] === 'set-pane-title').map((a) => a[a.indexOf('--terminal') + 1]) }
  } finally {
    delete process.env.FAKE_TERMINALS
  }
}

test('sends as the board terminal when allowed', async () => {
  process.env.FAKE_FENCED = '0'
  const r = await sendAsBoard(config, { to: 'orca_session_id:c', type: 'dispatch', subject: 's', bodyFile: body })
  assert.equal(r.sender, 'board')
  assert.equal(r.messageId, 'msg_board')
  assert.ok(sends().at(-1).includes('term_board'))
})

test('an attested caller that may not speak for the board sends as itself', async () => {
  process.env.FAKE_FENCED = '1'
  const r = await sendAsBoard(config, { to: 'orca_session_id:c', type: 'dispatch', subject: 's', bodyFile: body })
  assert.equal(r.sender, 'self')
  assert.equal(r.messageId, 'msg_self')
  assert.ok(!sends().at(-1).includes('--from'))
})

test('a tab that kept only its tab title is reused, not created again', async () => {
  const r = await ensureWith([
    { handle: 'term_shell', title: 'zsh', connected: true, orphaned: false },
    { handle: 'term_titled', title: BOARD, connected: true, orphaned: false },
  ])
  assert.equal(r.handle, 'term_titled')
  assert.equal(r.created.length, 0)
  assert.deepEqual(r.retitled, ['term_titled'], 'the lost pane title is set again')
  assert.equal(cachedHandle(), 'term_titled')
})

test('a cached tab that kept only its tab title is still the board tab', async () => {
  const r = await ensureWith([{ handle: 'term_cached', title: BOARD, connected: true, orphaned: false }], { cached: 'term_cached' })
  assert.equal(r.handle, 'term_cached')
  assert.equal(r.created.length, 0)
  assert.ok(!r.made.some((a) => a[1] === 'list'), 'the cached handle is enough')
  assert.deepEqual(r.retitled, ['term_cached'])
})

test('of several board tabs, the cached one wins, then one with its pane title, then the first', async () => {
  const tabs = [
    { handle: 'term_a', title: BOARD, connected: true, orphaned: false },
    { handle: 'term_b', title: BOARD, connected: true, orphaned: false },
    { handle: 'term_c', title: BOARD, paneTitle: BOARD, connected: true, orphaned: false },
  ]
  const cached = await ensureWith(tabs, { cached: 'term_b' })
  assert.equal(cached.handle, 'term_b')
  const paneTitled = await ensureWith(tabs)
  assert.equal(paneTitled.handle, 'term_c')
  assert.deepEqual(paneTitled.retitled, [], 'a tab with its pane title needs no new one')
  const stale = await ensureWith(tabs, { cached: 'term_gone' })
  assert.equal(stale.handle, 'term_c')
  const first = await ensureWith(tabs.slice(0, 2))
  assert.equal(first.handle, 'term_a')
  for (const r of [cached, paneTitled, stale, first]) assert.equal(r.created.length, 0)
})

test('with no board tab, one is created and titled', async () => {
  const r = await ensureWith([{ handle: 'term_shell', title: 'zsh', connected: true, orphaned: false }])
  assert.equal(r.handle, 'term_created')
  assert.equal(r.created.length, 1)
  assert.ok(r.created[0].includes(BOARD))
  assert.deepEqual(r.retitled, ['term_created'])
  assert.equal(cachedHandle(), 'term_created')
})

test('an orphaned or disconnected board tab is not reused', async () => {
  const r = await ensureWith(
    [
      { handle: 'term_orphan', title: BOARD, paneTitle: BOARD, connected: true, orphaned: true },
      { handle: 'term_down', title: BOARD, connected: false, orphaned: false },
    ],
    { cached: 'term_orphan' },
  )
  assert.equal(r.handle, 'term_created')
  assert.equal(r.created.length, 1)
})
