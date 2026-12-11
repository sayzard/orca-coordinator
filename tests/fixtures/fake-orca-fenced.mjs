#!/usr/bin/env node
// Fake orca for board identity tests. FAKE_FENCED=1 refuses --from like Orca does for an
// attested caller; FAKE_LOG records each call. FAKE_TERMINALS (a JSON array) replaces the one
// default board terminal for `terminal list` and `terminal show`; `terminal create` answers with
// the handle term_created.
import { appendFileSync } from 'node:fs'
const args = process.argv.slice(2).filter((a) => a !== '--json')
if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, JSON.stringify(args) + '\n')
const ok = (result) => console.log(JSON.stringify({ ok: true, result }))
const terminals = process.env.FAKE_TERMINALS ? JSON.parse(process.env.FAKE_TERMINALS) : [{ handle: 'term_board', connected: true, orphaned: false, paneTitle: 'Coordinator Board' }]
if (args[0] === 'agent' && args[1] === 'list') {
  ok({ agents: [{ orcaSessionId: 'coord-open', kind: 'chat', state: 'done' }] })
} else if (args[0] === 'agent' && args[1] === 'read') {
  // A chat turn: a first text block, a tool call, then the final reply ending in a question.
  ok({ state: 'done', entries: [{ role: 'user', text: 'Tidy the tabs' }, { role: 'assistant', text: 'Looking at the panel first.' }, { kind: 'tool', role: null, text: '' }, { role: 'assistant', text: `Done for ${args[2]}.\n\nShall I commit and push it?` }] })
} else if (args[0] === 'terminal' && args[1] === 'show') {
  const terminal = terminals.find((t) => t.handle === args[args.indexOf('--terminal') + 1])
  if (terminal) ok({ terminal })
  else console.log(JSON.stringify({ ok: false, error: { code: 'terminal_handle_stale', message: 'No such terminal.' } }))
} else if (args[0] === 'terminal' && args[1] === 'list') ok({ terminals })
else if (args[0] === 'terminal' && args[1] === 'create') ok({ terminal: { handle: 'term_created' } })
else if (args[0] === 'orchestration' && args[1] === 'send' && args.includes('--from') && process.env.FAKE_FENCED === '1') {
  console.log(JSON.stringify({ ok: false, error: { code: 'consumer_fenced', message: 'This terminal is attested as term_bot and cannot act as term_board.' } }))
} else if (args[0] === 'orchestration' && args[1] === 'send') ok({ messageId: args.includes('--from') ? 'msg_board' : 'msg_self' })
else ok({})
