import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { deriveSessions, detectQuestion, detectStall, groupByProject, fingerprint, applyFinalReplies, turnKey, BACKGROUND_RUNNING_MS } from '../cli/lib/lanes.mjs'
import { autoCardFor } from '../cli/lib/decisions.mjs'

const ps = JSON.parse(readFileSync(new URL('./fixtures/worktree-ps.json', import.meta.url), 'utf8'))
const byId = (sessions) => Object.fromEntries(sessions.map((s) => [s.sessionId, s]))

test('detects English questions at the end of a reply', () => {
  assert.equal(detectQuestion('I listed two options.\nWhich one should I go with?'), 'Which one should I go with?')
  assert.equal(detectQuestion('Two drafts are ready.\nLet me know which one you prefer.'), 'Let me know which one you prefer.')
  assert.equal(detectQuestion('Fixed it. All tests pass.'), null)
})

// Korean request phrases are detected too (the board is used in Korean as well).
test('detects Korean questions at the end of a reply', () => {
  assert.equal(detectQuestion('정리했습니다.\n어느 쪽으로 진행할까요?'), '어느 쪽으로 진행할까요?')
  assert.equal(detectQuestion('Done.\nShall I open a PR'), 'Shall I open a PR')
  assert.equal(detectQuestion('배포 전에 승인해 주세요.'), '배포 전에 승인해 주세요.')
  assert.equal(detectQuestion('완료했습니다. 테스트 통과.'), null)
})

test('ignores questions inside code blocks and quotes', () => {
  assert.equal(detectQuestion('```\nconsole.log("why?")\n```\n완료했습니다.'), null)
  assert.equal(detectQuestion('> 원래 질문: 이렇게 할까요?\n반영했습니다.'), null)
})

const lines = (n) => Array.from({ length: n }, (_, i) => `note ${i + 1}`).join('\n')

test('a question high above the last lines is not a pending question', () => {
  assert.equal(detectQuestion(`이렇게 할까요?\n${lines(20)}`), null)
})

// Seen live: a reply flagged the decision as a section heading instead of asking a question.
test('a line flagging a decision for the person counts, unless it says none is needed', () => {
  assert.equal(detectQuestion('분석했습니다.\n\n**결정이 필요한 것: 배포 시점**\n배포 시점은 보류해 두신 결정입니다.\n\n보고서는 README.md입니다.'), '결정이 필요한 것: 배포 시점')
  assert.equal(detectQuestion('Analysis done.\n## Decision needed: release date\nThe report is in README.md.'), 'Decision needed: release date')
  assert.equal(detectQuestion('1. **바로 할 수 있는 것 (결정 불필요):** 로그 수준을 낮춥니다.'), null)
  assert.equal(detectQuestion('결정이 필요 없는 작업만 진행했습니다.'), null)
  assert.equal(detectQuestion('Applied the fix; no decision needed.'), null)
  // The question nearest the end still wins over the heading above it.
  assert.equal(detectQuestion('**결정이 필요한 것: 배포 시점**\n보류 중입니다.\n1번부터 시작할까요?\n보고서는 README.md입니다.'), '1번부터 시작할까요?')
})

// Agents often follow the question with notes (report paths, files to look at).
test('a question followed by up to 19 lines of notes is still pending', () => {
  assert.equal(detectQuestion(`보고서를 정리했습니다.\n1번부터 시작할까요?\n${lines(19)}`), '1번부터 시작할까요?')
})

test('lanes from the captured worktree ps shapes', () => {
  const s = byId(deriveSessions(ps))
  assert.equal(s['sess-menu'].lane, 'human')
  assert.equal(s['sess-menu'].attention.kind, 'menu')
  assert.equal(s['sess-menu'].attention.canReply, false)
  assert.match(s['sess-menu'].attention.text, /Fix it\?/)
  assert.equal(s['sess-question'].lane, 'human')
  assert.equal(s['sess-question'].attention.canReply, true)
  assert.equal(s['sess-question'].attention.text, 'Which one should I go with?')
  assert.equal(s['sess-done-unread'].lane, 'review')
  assert.equal(s['sess-working'].lane, 'running')
  assert.equal(s['sess-idle'].lane, 'idle')
  assert.equal(s['sess-chat'].kind, 'chat')
  assert.equal(s['sess-chat'].lane, 'human')
  assert.equal(s['sess-menu'].kind, 'terminal')
  assert.equal(s['sess-menu'].handle, 'term_menu-0001')
})

test('a working agent whose last tool was AskUserQuestion is running, not waiting', () => {
  // Seen live: after the person answers a menu, toolName stays AskUserQuestion while it works.
  const clone = structuredClone(ps)
  const a = clone.worktrees[0].agents[0]
  Object.assign(a, { state: 'working', mainAgent: { state: 'working', stateStartedAt: 1795426900000 }, agentWait: null, programStatus: { state: 'done' }, toolName: 'AskUserQuestion' })
  const s = byId(deriveSessions(clone))
  assert.equal(s['sess-menu'].lane, 'running')
  assert.equal(s['sess-menu'].attention, null)
})

test('archived workspaces, unmanaged projects and the coordinator are left out', () => {
  const all = deriveSessions(ps, { excludeSessions: ['sess-coordinator'] })
  assert.ok(!all.some((x) => x.sessionId === 'sess-coordinator'))
  assert.equal(all.filter((x) => x.sessionId === 'sess-idle').length, 1) // the archived copy is skipped
  const alphaOnly = deriveSessions(ps, { projects: ['repo-alpha'] })
  assert.deepEqual([...new Set(alphaOnly.map((x) => x.project))], ['alpha'])
})

// Seen live: a plan approved in the terminal kept Orca's wait (state waiting, agentWait) for
// minutes while the terminal showed the agent working, so the board kept asking for the approval.
test('a wait the terminal has moved past is running, not a card', () => {
  const clone = structuredClone(ps)
  const menu = clone.worktrees.flatMap((w) => w.agents || []).find((a) => a.orcaSessionId === 'sess-menu')
  menu.toolName = 'ExitPlanMode'
  menu.programStatus = { state: 'working', message: 'View phone mockups', observedAt: menu.agentWait.since + 300_000 }
  let s = byId(deriveSessions(clone))['sess-menu']
  assert.equal(s.lane, 'running')
  assert.equal(s.attention, null)
  // Working seen right as the prompt opened is not an answer.
  menu.programStatus.observedAt = menu.agentWait.since + 1000
  s = byId(deriveSessions(clone))['sess-menu']
  assert.equal(s.lane, 'human')
  // Neither is a blocked status, however recent.
  menu.programStatus = { state: 'blocked', kind: 'permission', message: 'Allow Bash?', observedAt: menu.agentWait.since + 300_000 }
  assert.equal(byId(deriveSessions(clone))['sess-menu'].lane, 'human')
})

test('agent list kinds override the address heuristic', () => {
  const s = byId(deriveSessions(ps, { agentList: { agents: [{ orcaSessionId: 'sess-question', kind: 'chat' }] } }))
  assert.equal(s['sess-question'].kind, 'chat')
})

test('a terminal agent whose pane is gone (no term_ address) is left out', () => {
  const clone = structuredClone(ps)
  const menu = clone.worktrees.flatMap((w) => w.agents || []).find((a) => a.orcaSessionId === 'sess-menu')
  menu.address = null
  const s = byId(deriveSessions(clone, { agentList: { agents: [{ orcaSessionId: 'sess-menu', kind: 'terminal' }] } }))
  assert.equal(s['sess-menu'], undefined)
  // A chat session has an orca_session_id: address and stays.
  assert.ok(s['sess-chat'])
})

test('fingerprint changes when the session moves on', () => {
  const a = ps.worktrees[0].agents[2]
  const before = fingerprint(a)
  assert.equal(before, fingerprint({ ...a }))
  assert.notEqual(before, fingerprint({ ...a, lastAssistantMessage: a.lastAssistantMessage + ' more' }))
  assert.notEqual(before, fingerprint({ ...a, state: 'working' }))
})

test('projects are grouped with the ones needing the person first', () => {
  const groups = groupByProject(deriveSessions(ps, { excludeSessions: ['sess-coordinator'] }))
  assert.equal(groups[0].project, 'alpha')
  assert.equal(groups[0].counts.human, 2)
  assert.equal(groups[1].counts.running, 1)
})

// Seen live: for a chat session Orca reported the first text block of the turn, so a question in
// the real final reply was missed and the session showed as idle instead of "Needs you".
test('a question in the final reply counts even when Orca reports an earlier text block', () => {
  const clone = structuredClone(ps)
  const chat = clone.worktrees[1].agents[2]
  Object.assign(chat, { state: 'done', lastAssistantMessage: 'Looking at the panel first.', activity: { ...chat.activity, unread: false } })
  assert.equal(byId(deriveSessions(clone))['sess-chat'].lane, 'idle')
  const finals = { 'sess-chat': { key: turnKey(chat), text: 'Done.\n\nShall I commit and push it?' } }
  const s = byId(deriveSessions(applyFinalReplies(clone, finals)))['sess-chat']
  assert.equal(s.lane, 'human')
  assert.equal(s.attention.text, 'Shall I commit and push it?')
  // The card fingerprint does not move when the transcript reading arrives.
  assert.equal(s.fingerprint, byId(deriveSessions(clone))['sess-chat'].fingerprint)
})

// Seen live: a long reply ending "1번부터 시작할까요? … 알려 주세요." showed as idle, because the
// transcript reading was cut off mid-reply and replaced the full message Orca reported.
test('a cut-off transcript reading does not hide the question at the end of the reply', () => {
  const clone = structuredClone(ps)
  const chat = clone.worktrees[1].agents[2]
  Object.assign(chat, { state: 'done', lastAssistantMessage: 'Long report.\n\nShall I start with step 1?\n\nThe report is in Reports/README.md.', activity: { ...chat.activity, unread: false } })
  const finals = { 'sess-chat': { key: turnKey(chat), text: 'Long report.\n\nThe remaining work is in the second section, which\n… (truncated)' } }
  const s = byId(deriveSessions(applyFinalReplies(clone, finals)))['sess-chat']
  assert.equal(s.lane, 'human')
  assert.equal(s.attention.text, 'Shall I start with step 1?')
})

test('a final reply from an earlier turn is ignored', () => {
  const clone = structuredClone(ps)
  const chat = clone.worktrees[1].agents[2]
  Object.assign(chat, { state: 'done', lastAssistantMessage: 'Looking at the panel first.', activity: { ...chat.activity, unread: false } })
  const finals = { 'sess-chat': { key: 'done:1', text: 'Shall I push?' } }
  assert.equal(byId(deriveSessions(applyFinalReplies(clone, finals)))['sess-chat'].lane, 'idle')
})

test('more ways of asking the person to decide are detected', () => {
  assert.equal(detectQuestion('Two options above.\nWhich would you prefer.'), 'Which would you prefer.')
  assert.equal(detectQuestion('Done.\nTell me whether to keep the old flag.'), 'Tell me whether to keep the old flag.')
  assert.equal(detectQuestion('정리했습니다.\n어느 쪽으로 할지 정해 주시면 이어서 작업하겠습니다.\n\n보고서는 Reports/README.md에 저장했습니다.'), '어느 쪽으로 할지 정해 주시면 이어서 작업하겠습니다.')
  assert.equal(detectQuestion('테스트를 모두 통과했고 커밋했습니다.'), null)
})

// Detection round 2026-11-24: causes found in the labeled turns, with synthetic text.
// Optional follow-ups are offers; the person decided offers stay out of "Needs you".
test('an optional follow-up is not a pending question', () => {
  assert.equal(detectQuestion('Done.\nLet me know if you want the migration too.'), null)
  assert.equal(detectQuestion('Migration is done.\nIf you would like, I can also add a rollback script.'), null)
  assert.equal(detectQuestion('필요하면 말씀해 주세요'), null)
  assert.equal(detectQuestion('정리를 마쳤습니다.\n원하시면 요약본도 만들어 두겠습니다.'), null)
  assert.equal(detectQuestion('변경은 작업 폴더에만 있습니다. 병합이 필요하면 말씀해 주세요.'), null)
  assert.equal(detectQuestion('글자를 더 크게 하고 싶으면 알려 주세요.'), null)
  // A direct question or a request to choose still counts, with or without "if you want".
  assert.equal(detectQuestion('검증을 마쳤습니다.\n원하시면 지금 배포할까요?'), '원하시면 지금 배포할까요?')
  assert.equal(detectQuestion('두 안을 만들었습니다.\n어느 쪽을 원하시는지 알려 주세요.'), '어느 쪽을 원하시는지 알려 주세요.')
  assert.equal(detectQuestion('문서는 원하시면 나중에 고치겠습니다. 먼저 배포 시점을 정해 주세요.'), '문서는 원하시면 나중에 고치겠습니다. 먼저 배포 시점을 정해 주세요.')
})

test('a Korean question followed by notes on the same line is detected', () => {
  assert.equal(detectQuestion('시험은 모두 통과했습니다.\n설정 파일만 먼저 넣을까요? 나머지는 내일 봐도 됩니다.'), '설정 파일만 먼저 넣을까요? 나머지는 내일 봐도 됩니다.')
  assert.equal(detectQuestion('staging-2는 이제 꺼도 되는 장비인가요? 그렇다면 목록에서 빼겠습니다.'), 'staging-2는 이제 꺼도 되는 장비인가요? 그렇다면 목록에서 빼겠습니다.')
  // A question the agent answers itself is not an ask.
  assert.equal(detectQuestion('왜 빌드가 실패했을까요? 캐시 키가 잠금 파일을 무시했기 때문입니다. 키를 고쳤습니다.'), null)
})

test('requests for something only the person can do are detected', () => {
  assert.equal(detectQuestion('빌드를 올려 두었습니다.\n확인이 끝나면 `make release`를 실행해 주세요.'), '확인이 끝나면 `make release`를 실행해 주세요.')
  assert.equal(detectQuestion('이어서 하려면 배포 창에 관리자 암호를 넣어 주십시오.'), '이어서 하려면 배포 창에 관리자 암호를 넣어 주십시오.')
  assert.equal(detectQuestion('로그인 창에 인증 코드를 적고 확인 단추를 눌러 주세요.'), '로그인 창에 인증 코드를 적고 확인 단추를 눌러 주세요.')
  assert.equal(detectQuestion('이어 가려면 브라우저에서 카메라 사용을 허용해 주세요.'), '이어 가려면 브라우저에서 카메라 사용을 허용해 주세요.')
  assert.equal(detectQuestion('준비되면 "시작"이라고 해 주세요.'), '준비되면 "시작"이라고 해 주세요.')
  assert.equal(detectQuestion('로그 파일을 보내 주시면 원인을 찾아보겠습니다.'), '로그 파일을 보내 주시면 원인을 찾아보겠습니다.')
  assert.equal(detectQuestion('결과를 채널에 보냈습니다. 로그는 logs/에 넣어 두었습니다.'), null)
})

test('more lines that leave a choice with the person are detected', () => {
  assert.equal(detectQuestion('작업에 앞서 정해 주실 것이 두 가지 있습니다.\n캐시와 보관 기간입니다.'), '작업에 앞서 정해 주실 것이 두 가지 있습니다.')
  assert.equal(detectQuestion('자동으로는 고를 수 없어서, 표를 나눌지 한 장으로 둘지 정하셔야 합니다.'), '자동으로는 고를 수 없어서, 표를 나눌지 한 장으로 둘지 정하셔야 합니다.')
  assert.equal(detectQuestion('아직 남은 결정이 있습니다.\n보관 기간입니다.'), '아직 남은 결정이 있습니다.')
  assert.equal(detectQuestion('글꼴은 아래 셋 가운데 고르시면 됩니다.\n- 고딕\n- 명조\n- 둥근 글꼴'), '글꼴은 아래 셋 가운데 고르시면 됩니다.')
  assert.equal(detectQuestion('처리할 항목은 모두 끝났고 남은 결정도 없습니다.'), null)
  assert.equal(detectQuestion('번역 파일이 비어 있어 검사가 멈춥니다. 언어를 고르시면 다시 돕니다.'), null)
  assert.equal(detectQuestion('방침을 정하실 때까지는 기존 값을 그대로 씁니다.'), null)
})

// Detection round 2026-11-26: causes found in the labeled turns, with synthetic text.
test('a next step that waits for approval of the result is a pending question', () => {
  assert.equal(detectQuestion('표지 시안을 올렸습니다.\n살펴보시고 괜찮으면 인쇄용 파일로 넘어가겠습니다.'), '살펴보시고 괜찮으면 인쇄용 파일로 넘어가겠습니다.')
  assert.equal(detectQuestion('목차 초안을 올렸습니다. 이 구성이 좋으시면 본문에 반영할게요.'), '목차 초안을 올렸습니다. 이 구성이 좋으시면 본문에 반영할게요.')
  assert.equal(detectQuestion('괜찮으시면 이 번역본을 교정에 넘기겠습니다.\n파일은 out/ 폴더에 있습니다.'), '괜찮으시면 이 번역본을 교정에 넘기겠습니다.')
  // No step of the agent's own hangs on it, or the step only depends on the person's wish.
  assert.equal(detectQuestion('색 대비가 괜찮으면 검사에서 통과로 표시됩니다.'), null)
  assert.equal(detectQuestion('표지 시안을 올렸습니다.\n원하시면 뒤표지 시안도 만들겠습니다.'), null)
})

test('a closer asking for the next task is an offer, not a pending question', () => {
  assert.equal(detectQuestion('색인을 다시 만들었습니다.\n다음 작업을 알려 주세요.'), null)
  assert.equal(detectQuestion('요금표 갱신까지 끝냈습니다. 다음에 처리할 일을 알려 주시면 그것부터 보겠습니다.'), null)
  assert.equal(detectQuestion('열린 항목을 모두 닫았습니다.\n다음 과제가 생기면 말씀해 주세요.'), null)
  assert.equal(detectQuestion('All done.\nLet me know what to work on next.'), null)
  // Choosing among listed things, or settling something specific, is still an ask.
  assert.equal(detectQuestion('다음 셋 중 어느 글꼴로 갈지 알려 주세요.'), '다음 셋 중 어느 글꼴로 갈지 알려 주세요.')
  assert.equal(detectQuestion('다음 배포 시점을 정해 주세요.'), '다음 배포 시점을 정해 주세요.')
  assert.equal(detectQuestion('Two drafts are ready.\nLet me know which one to send next.'), 'Let me know which one to send next.')
})

test('a request that only applies if a problem comes back is an offer', () => {
  assert.equal(detectQuestion('재시도 간격을 늘렸고 지금은 정상입니다.\n시간 초과가 또 생기면 그때의 요청 번호를 알려 주세요.'), null)
  assert.equal(detectQuestion('데스크톱 화면을 기준으로 맞췄습니다. 모바일을 두고 하신 말씀인 거라면 말씀해 주세요.'), null)
  // Waiting for the person to finish something is still an ask.
  assert.equal(detectQuestion('펌웨어를 올려 두었습니다.\n기기 재부팅이 끝나면 알려 주세요.'), '기기 재부팅이 끝나면 알려 주세요.')
})

test('emphasis marks do not hide a request that an offer follows on the same line', () => {
  assert.equal(detectQuestion('**점검 창을 닫을 시각을 알려 주세요.** 요약본이 필요하시면 따로 만들겠습니다.'), '점검 창을 닫을 시각을 알려 주세요. 요약본이 필요하시면 따로 만들겠습니다.')
  // An emphasized heading the agent answers itself stays quiet.
  assert.equal(detectQuestion('**캐시는 제대로 비워졌나?**\n네, 남은 항목이 0개인 것을 확인했습니다.'), null)
})

test('a stalled turn can announce its step with a plain present-tense verb', () => {
  assert.equal(detectStall('색인 형식을 바꿨습니다. 먼저 검색 벤치마크를 한 번 돌립니다.'), '먼저 검색 벤치마크를 한 번 돌립니다.')
  assert.equal(detectStall('단위 표기가 섞여 있습니다. 이제 요금표의 단위 표기를 고칩니다.'), '이제 요금표의 단위 표기를 고칩니다.')
  // What the program does, with no immediate step of the agent's own.
  assert.equal(detectStall('배포 스크립트는 실패하면 이전 판으로 되돌립니다.'), null)
  assert.equal(detectStall('저장할 때마다 먼저 형식을 맞춥니다.'), null)
})

// Detection round 2026-11-27: causes found in the labeled turns, with synthetic text.
test('a plain "말해 주세요" asks like "말씀해 주세요"', () => {
  assert.equal(detectQuestion('자막 파일을 새로 뽑았고, 업로드는 아직 하지 않았습니다.\n재생해 보고 싱크가 맞으면 말해 주세요.'), '재생해 보고 싱크가 맞으면 말해 주세요.')
  // An optional follow-up stays an offer in the plain form too.
  assert.equal(detectQuestion('자막 파일을 새로 뽑았습니다.\n다른 언어도 필요하면 말해 주세요.'), null)
})

test('a check handed to the person with "봐 주세요" is a pending question', () => {
  assert.equal(detectQuestion('안내 방송 음량을 낮췄습니다.\n스피커로는 제가 들을 수 없으니 현장에서 한 번 들어 봐 주세요.'), '스피커로는 제가 들을 수 없으니 현장에서 한 번 들어 봐 주세요.')
  assert.equal(detectQuestion('달력 칸 간격을 넓혔습니다. 태블릿에서 줄이 넘치지 않는지 봐 주세요.\n변경 파일은 calendar.css 하나입니다.'), '달력 칸 간격을 넓혔습니다. 태블릿에서 줄이 넘치지 않는지 봐 주세요.')
  // A report of what the agent itself looked at asks nothing.
  assert.equal(detectQuestion('태블릿 화면도 봐 두었습니다. 줄이 넘치지 않습니다.'), null)
})

test('"what should I do next" with candidates named is an offer too', () => {
  assert.equal(detectQuestion('백업 점검을 마쳤습니다. 다음에는 무엇을 진행할지 알려 주세요. 후보는 로그 정리와 인증서 갱신입니다.'), null)
  assert.equal(detectQuestion('백업 점검을 마쳤습니다.\n다음으로 뭘 진행할지 말씀해 주세요.'), null)
  // Something specific left to settle is still an ask.
  assert.equal(detectQuestion('백업 점검을 마쳤습니다.\n다음 점검에서 무엇을 뺄지 알려 주세요.'), '다음 점검에서 무엇을 뺄지 알려 주세요.')
})

test('quoted text in inline code is not the agent asking', () => {
  // A UI string or a label the reply quotes can contain words that mark a decision.
  assert.equal(detectQuestion('배지 뜻을 정리했습니다.\n- 노란 배지 (`!`): `결제 승인 필요 — 주문마다 확인 창 표시`\n- 회색 배지: `읽기 전용`'), null)
  assert.equal(detectQuestion('버튼 문구를 `계속할까요?`에서 `다음`으로 줄였고, 화면 시험은 통과했습니다.'), null)
  // The agent's own request around the code still counts.
  assert.equal(detectQuestion('토큰이 만료됐습니다.\n`.env`의 `API_TOKEN` 값을 새로 넣어 주세요.'), '`.env`의 `API_TOKEN` 값을 새로 넣어 주세요.')
})

test('a command the person has to run, named in inline code, is a pending question', () => {
  assert.equal(detectQuestion('재시작 준비를 마쳤습니다.\n`빌드 서버` 탭으로 돌아가 `sudo -v` 해 주세요.'), '`빌드 서버` 탭으로 돌아가 `sudo -v` 해 주세요.')
  assert.equal(detectQuestion('권한이 없어 여기서는 실행하지 못했습니다. 터미널에서 `gh auth login`을 한 번 해 주시면 이어서 올리겠습니다.'), '권한이 없어 여기서는 실행하지 못했습니다. 터미널에서 `gh auth login`을 한 번 해 주시면 이어서 올리겠습니다.')
  // A report of what the agent ran asks nothing.
  assert.equal(detectQuestion('`npm test`를 다시 해 보았고 모두 통과했습니다.'), null)
})

// Seen live: a background shell kept the session "working" (monitoring) after the agent's turn
// ended with a question, so the board showed it as running instead of "Needs you".
test('a next step that waits for the person to try the result and say it is fine is a pending question', () => {
  const line = '들어 보시고 좋다고 하시면 다음 곡으로 넘어가겠습니다.'
  assert.equal(detectQuestion(`녹음 파일 두 개를 만들었습니다.\n${line}`), line)
  const said = '시식해 보시고 괜찮다고 말씀하시면 나머지 스무 개도 굽겠습니다.'
  assert.equal(detectQuestion(`견본 쿠키를 구웠습니다.\n${said}`), said)
  // A description of how something behaves is a report.
  assert.equal(detectQuestion('검수자가 좋다고 하시면 상태가 자동으로 바뀝니다.'), null)
})

test('a choice the next step waits for is a pending question', () => {
  const line = '좌석을 고르시고 결제까지 마치시면 일정표를 만들겠습니다.'
  assert.equal(detectQuestion(`좌석 배치안 두 가지를 그렸습니다.\n${line}`), line)
  assert.equal(detectQuestion('손님이 좌석을 고르시고 결제하시면 일정표가 자동으로 만들어집니다.'), null)
})

test('a request that only applies if the agent guessed wrong is an offer', () => {
  assert.equal(detectQuestion('표는 docs/table.md에 있습니다.\n찾으시던 자료가 이 표가 아니었다면 어느 달 자료인지 알려 주세요.'), null)
  assert.equal(detectQuestion('견본은 3번 색으로 뽑았습니다.\n주문하신 색이 이 견본과 달랐다면(더 어둡거나 붉은 쪽), 번호를 알려 주세요.'), null)
  assert.equal(detectQuestion('혹시 보신 것이 다른 화면이었다면 메뉴 이름을 말씀해 주세요.'), null)
  // The agent waits here: the person has to say when it is done.
  assert.ok(detectQuestion('재부팅이 끝났다면 알려 주세요.'))
  assert.ok(detectQuestion('다른 서버에서 재부팅이 끝났다면 알려 주세요.'))
})

// Detection round 2026-12-11: causes found in the labeled turns, with synthetic text.
test('a start that waits for the person to say the word is a pending question', () => {
  const line = '말씀하시면 목차 번역부터 바로 시작합니다.'
  assert.equal(detectQuestion(`번역할 장을 순서대로 적어 두었습니다.\n${line}`), line)
  assert.equal(detectQuestion('지시하시면 표지 시안부터 진행하겠습니다.'), '지시하시면 표지 시안부터 진행하겠습니다.')
  // A single follow-up left to the person's word stays an offer.
  assert.equal(detectQuestion('수정은 아직 커밋하지 않았습니다.\n말씀하시면 커밋하고 푸시하겠습니다.'), null)
})

test('a confirmation asked with "확인 부탁드립니다" is a pending question', () => {
  const line = '금요일 3시 예약이 맞는지 확인 부탁드립니다.'
  assert.equal(detectQuestion(`회의실 예약 두 건을 옮겼습니다.\n${line}\n변경 내역은 달력에 적었습니다.`), line)
  // A report that the agent asked someone else is not an ask.
  assert.equal(detectQuestion('담당자에게 확인을 부탁드렸습니다. 답은 아직 없습니다.'), null)
})

test('a heading that marks the listed ways as a pick-one is a pending question', () => {
  assert.equal(detectQuestion('### 자동 잠금을 푸는 방법 (택 1)\n- 설정 앱에서 끄기\n- 터미널 명령으로 끄기'), '자동 잠금을 푸는 방법 (택 1)')
  assert.equal(detectQuestion('자동 잠금을 푸는 방법은 두 가지이고, 둘 다 적용해 두었습니다.\n- 설정 앱에서 끄기\n- 터미널 명령으로 끄기'), null)
})

test('a step announced right after an offer belongs to the offer, not a stalled turn', () => {
  const step = '다만 먼저 열 이름부터 정리하겠습니다.'
  assert.equal(detectStall(`보고서를 저장했습니다. ${step}`), step)
  const reply = `요약은 docs/summary.md에 있습니다.\n표로도 받고 싶으시면 말씀해 주세요. ${step}`
  assert.equal(detectStall(reply), null)
  assert.equal(detectQuestion(reply), null)
  assert.equal(detectStall(`Let me know if you want the chart as well. I'll start with the axis labels now.`), null)
  assert.ok(detectStall(`The summary is saved. I'll start with the axis labels now.`))
})

test('a finished turn with a background shell still running counts as done', () => {
  const clone = structuredClone(ps)
  const a = clone.worktrees[1].agents[0]
  Object.assign(a, {
    state: 'working',
    stateStartedAt: 1795426800000,
    mainAgent: { state: 'done', stateStartedAt: 1795435535871 },
    programStatus: { state: 'done' },
    lastAssistantMessage: 'Two next steps.\n\nTell me whether to start with the generator or the layout copy, and I will continue.\n\nThe full report is in Reports/README.md.'
  })
  const s = byId(deriveSessions(clone))['sess-working']
  assert.equal(s.lane, 'human')
  assert.equal(s.background, true)
  assert.match(s.attention.text, /^Tell me whether/)
  assert.equal(turnKey(a), 'done:1795435535871')
})

// Seen live: the turn ended with "the analysis is running in the background" while a subagent
// worked on; the board showed it as idle, but the agent carries on when the subagent reports back.
test('a finished turn with a working subagent stays running', () => {
  const clone = structuredClone(ps)
  const a = clone.worktrees[1].agents[0]
  Object.assign(a, {
    state: 'working',
    stateStartedAt: 1795427463942,
    mainAgent: { state: 'done', stateStartedAt: 1795436202351 },
    programStatus: { state: 'working' },
    subagents: [{ id: 'a1', state: 'working', startedAt: 1795436182566, agentType: 'general-purpose', description: 'Face analysis' }],
    lastAssistantMessage: 'I handed the analysis to a background agent; I will summarize when it finishes.'
  })
  let s = byId(deriveSessions(clone))['sess-working']
  assert.equal(s.lane, 'running')
  assert.equal(s.background, false)
  // Once the subagent is done, the finished turn is read again; Orca still reports the session as
  // working, so a background job runs on and the session stays running.
  a.subagents[0].state = 'done'
  s = byId(deriveSessions(clone, { now: 1795436202351 + 60_000 }))['sess-working']
  assert.equal(s.lane, 'running')
  assert.equal(s.state, 'done')
  assert.equal(s.background, true)
  // When nothing runs any more Orca reports the session as done (unread output: to review).
  a.state = 'done'
  s = byId(deriveSessions(clone))['sess-working']
  assert.equal(s.lane, a.activity?.unread ? 'review' : 'idle')
  assert.equal(s.background, false)
})

// Seen live: newer Orca builds list the subagent under `children` with kind `agent`.
test('a working subagent reported under children keeps the session running', () => {
  const clone = structuredClone(ps)
  const a = clone.worktrees[1].agents[0]
  Object.assign(a, {
    state: 'working',
    mainAgent: { state: 'done', outcome: 'success', stateStartedAt: 1795436202351 },
    children: [{ id: 'c1', kind: 'agent', name: 'general-purpose', state: 'working', membership: 'live' }],
    lastAssistantMessage: 'I asked a reviewer for the direction; I will apply it when it answers.'
  })
  let s = byId(deriveSessions(clone))['sess-working']
  assert.equal(s.lane, 'running')
  a.children[0].state = 'done'
  s = byId(deriveSessions(clone))['sess-working']
  assert.equal(s.background, true)
  a.state = 'done'
  s = byId(deriveSessions(clone))['sess-working']
  assert.notEqual(s.lane, 'running')
})

// Reported by the person: a turn ended with "the tests are still running; a background task will
// wake me when they finish" and the board put the session under Idle. The agent is still at work.
test('a finished turn with a background job and no question stays running', () => {
  const clone = structuredClone(ps)
  const a = clone.worktrees[1].agents[0]
  Object.assign(a, {
    state: 'working',
    stateStartedAt: 1795426800000,
    mainAgent: { state: 'done', outcome: 'success', stateStartedAt: 1795435535871 },
    workingMode: 'monitoring',
    programStatus: null,
    children: [],
    activity: { ...(a.activity || {}), unread: true },
    lastAssistantMessage: 'The full test run is still going. A background task will wake me when it finishes, and I will report the result then.'
  })
  const now = 1795435535871 + 60_000
  let s = byId(deriveSessions(clone, { now }))['sess-working']
  assert.equal(s.lane, 'running')
  assert.equal(s.attention, null)
  assert.equal(s.background, true)
  // The finished turn is still read: its key and state are the main agent's.
  assert.equal(s.state, 'done')
  assert.equal(turnKey(a), 'done:1795435535871')
  // The same in Korean, and with the classifier calling it a report.
  a.lastAssistantMessage = '전체 테스트가 아직 돌고 있습니다. 끝나면 백그라운드 작업이 알려 주니 그때 결과를 정리하겠습니다.'
  a.turnClass = { label: 'none', question: '', options: [] }
  s = byId(deriveSessions(clone, { now }))['sess-working']
  assert.equal(s.lane, 'running')
  assert.equal(s.attention, null)
})

// Decided by the person: a background job still going 6 hours after the turn ended is taken for
// one that never ends (seen live: a codex session "monitoring" for days after its deploy report),
// so the session goes back to To review / Idle. The age counts from mainAgent.stateStartedAt.
test('a background job running 6 hours after the turn ended no longer keeps the session running', () => {
  const clone = structuredClone(ps)
  const a = clone.worktrees[1].agents[0]
  const ended = 1795435535871
  Object.assign(a, {
    state: 'working',
    stateStartedAt: ended - 3_600_000,
    mainAgent: { state: 'done', outcome: 'success', stateStartedAt: ended },
    workingMode: 'monitoring',
    children: [],
    activity: { ...(a.activity || {}), unread: true },
    lastAssistantMessage: 'Deployed to production. The dev server keeps running in the background.'
  })
  const at = (ms) => byId(deriveSessions(clone, { now: ended + ms }))['sess-working']
  assert.equal(BACKGROUND_RUNNING_MS, 6 * 60 * 60 * 1000)
  assert.equal(at(BACKGROUND_RUNNING_MS - 1).lane, 'running')
  // Running because of the job, not the agent: the panel marks the row with a clock.
  assert.equal(at(BACKGROUND_RUNNING_MS - 1).backgroundWait, true)
  let s = at(BACKGROUND_RUNNING_MS)
  assert.equal(s.lane, 'review')
  assert.equal(s.backgroundWait, false)
  assert.equal(s.background, true)
  a.activity.unread = false
  assert.equal(at(BACKGROUND_RUNNING_MS + 1).lane, 'idle')
  // A question in that turn still needs the person, however old.
  a.lastAssistantMessage = 'Deployed to staging; the dev server is still up.\nShould I promote it to production?'
  assert.equal(at(3 * BACKGROUND_RUNNING_MS).lane, 'human')
  assert.equal(at(60_000).backgroundWait, false)
  // A working subagent is not a background job: the session stays running.
  a.lastAssistantMessage = 'The review is with a subagent; I will apply it when it reports.'
  a.children = [{ id: 'c1', kind: 'agent', state: 'working', membership: 'live' }]
  assert.equal(at(3 * BACKGROUND_RUNNING_MS).lane, 'running')
  assert.equal(at(3 * BACKGROUND_RUNNING_MS).backgroundWait, false)
})

test('a question at the end of a turn with a background job still needs the person', () => {
  const clone = structuredClone(ps)
  const a = clone.worktrees[1].agents[0]
  Object.assign(a, {
    state: 'working',
    mainAgent: { state: 'done', stateStartedAt: 1795435535871 },
    children: [],
    lastAssistantMessage: 'The dev server is running in the background.\nShould I deploy to staging or production?'
  })
  let s = byId(deriveSessions(clone))['sess-working']
  assert.equal(s.lane, 'human')
  assert.equal(s.attention.text, 'Should I deploy to staging or production?')
  // A decision from the classifier wins the same way.
  a.lastAssistantMessage = 'The dev server is running in the background. Pick the region and I will deploy.'
  a.turnClass = { label: 'decision', question: 'Which region should I deploy to?', options: [] }
  s = byId(deriveSessions(clone))['sess-working']
  assert.equal(s.lane, 'human')
  assert.equal(s.attention.text, 'Which region should I deploy to?')
  // The main agent waiting (a question asked through the hook) is attention as well.
  delete a.turnClass
  a.mainAgent = { state: 'waiting', stateStartedAt: 1795435535871 }
  s = byId(deriveSessions(clone))['sess-working']
  assert.equal(s.lane, 'human')
  assert.equal(s.background, true)
})

// Reported by the person: a turn ended with a plan and "I'll go in this order, starting with
// step 2 now", with nothing running. Nothing happens until the person says "go ahead", yet the
// board showed the session as idle.
test('a turn that stops right after announcing its next step is flagged as stalled', () => {
  assert.equal(detectStall('Plan:\n1. Move the parser into its own module\n2. Add the retry test\nI\'ll go in this order and start with step 1 now.'), "I'll go in this order and start with step 1 now.")
  assert.equal(detectStall('작업을 셋으로 나눴습니다.\n1. 파서 분리\n2. 캐시 비우기\n3. 문서 갱신\n위 차례대로 곧바로 착수하겠습니다. 2단계 캐시 비우기부터 시작합니다.'), '2단계 캐시 비우기부터 시작합니다.')
  assert.equal(detectStall('다음으로 로그 수준을 낮추고 재시작하겠습니다.'), '다음으로 로그 수준을 낮추고 재시작하겠습니다.')
  assert.equal(detectStall('빌드 캐시가 비어 있습니다. 설정 파일부터 점검합니다.'), '설정 파일부터 점검합니다.')
  assert.equal(detectStall("The schema is ready. Next, I'll add the retry test."), "Next, I'll add the retry test.")
  // "Unless you object" still stops the turn: the work waits for the person.
  assert.ok(detectStall("I'll proceed with the migration next unless you object."))
  // The card asks whether to proceed.
  assert.equal(detectQuestion('다음으로 로그 수준을 낮추고 재시작하겠습니다.'), '진행할까요? “다음으로 로그 수준을 낮추고 재시작하겠습니다.”')
  assert.equal(detectQuestion("The schema is ready. Next, I'll add the retry test."), "Go ahead? “Next, I'll add the retry test.”")
  // A real question near the end wins over the announcement.
  assert.equal(detectQuestion('배포를 오늘 할까요, 내일 할까요?\n답을 주시기 전에 먼저 릴리스 노트부터 다듬겠습니다.'), '배포를 오늘 할까요, 내일 할까요?')
})

test('work that resumes by itself, waits for later or is a promise is not a stalled turn', () => {
  // A job is still going and the agent carries on when it reports.
  assert.equal(detectStall('색인을 새로 만들고 있습니다. 작업이 완료되면 건수를 비교해 보고하겠습니다.'), null)
  assert.equal(detectStall("The import is running in the background. When it finishes I'll compare the row counts and report."), null)
  assert.equal(detectStall('렌더 작업이 백그라운드에서 실행 중입니다.\n다음으로 README를 고치겠습니다.'), null)
  assert.equal(detectStall("The reviewer subagent is still working.\nNext, I'll apply its notes."), null)
  // Remaining work for later, for someone else, or behind an outside event.
  assert.equal(detectStall('Deployed to staging.\nRemaining: update the changelog and tag the release after QA.'), null)
  assert.equal(detectStall('리뷰가 승인되면 배포 태그를 먼저 붙이겠습니다.'), null)
  assert.equal(detectStall("I'll rebase once the PR is merged."), null)
  assert.equal(detectStall('릴리스 태그는 내일 오전에 먼저 붙이겠습니다.'), null)
  // Standing promises, refusals and offers.
  assert.equal(detectStall('앞으로는 마이그레이션을 먼저 검증하겠습니다.'), null)
  assert.equal(detectStall("From now on I'll batch the deploys first."), null)
  assert.equal(detectStall('태그는 붙이지 않고 우선 초안으로만 남겨 두겠습니다.'), null)
  assert.equal(detectStall('원하시면 지금 바로 스키마를 옮기겠습니다.'), null)
  assert.equal(detectStall("If you want, I'll start with step 1 now."), null)
  // A report of what was done, including a step announced earlier in the same turn.
  assert.equal(detectStall('먼저 파서를 떼어 내겠습니다.\n파서를 떼어 냈고 단위 테스트 12개가 통과합니다.'), null)
  assert.equal(detectStall("First I'll split the parser.\nDone: the parser is split and all tests pass."), null)
  assert.equal(detectQuestion('일정은 문서 갱신을 우선으로 짜겠습니다.'), null)
})

test('a stalled turn shows under "Needs you" with a go-ahead button, unless something still runs', () => {
  const reply = '작업을 셋으로 나눴습니다.\n위 차례대로 곧바로 착수하겠습니다. 2단계 캐시 비우기부터 시작합니다.'
  const clone = structuredClone(ps)
  const a = clone.worktrees[1].agents[0]
  Object.assign(a, { state: 'done', stateStartedAt: 1795435535871, programStatus: { state: 'done' }, toolName: null, lastAssistantMessage: reply })
  let s = byId(deriveSessions(clone))['sess-working']
  assert.equal(s.lane, 'human')
  assert.equal(s.attention.text, '진행할까요? “2단계 캐시 비우기부터 시작합니다.”')
  assert.equal(s.attention.stalled, true)
  assert.deepEqual(autoCardFor(s).options, [{ label: '진행', reply: '진행해 주세요.', send: true }])
  assert.equal(autoCardFor(s).reasonKey, 'auto.stalled')
  // A background shell is still running: it wakes the agent, so the person is not needed.
  Object.assign(a, { state: 'working', mainAgent: { state: 'done', stateStartedAt: 1795435535871 } })
  s = byId(deriveSessions(clone))['sess-working']
  assert.equal(s.background, true)
  assert.equal(s.attention, null)
  assert.notEqual(s.lane, 'human')
  // The classifier's stalled decision is dropped the same way; its other decisions are not.
  a.turnClass = { label: 'decision', question: '진행할까요?', options: [{ label: '진행', reply: '진행해 주세요.' }], stalled: true }
  assert.equal(byId(deriveSessions(clone))['sess-working'].attention, null)
  a.turnClass = { label: 'decision', question: '어느 리전에 배포할까요?', options: [] }
  assert.equal(byId(deriveSessions(clone))['sess-working'].lane, 'human')
  // A working subagent keeps the session running.
  delete a.turnClass
  a.subagents = [{ id: 'a1', state: 'working' }]
  assert.equal(byId(deriveSessions(clone))['sess-working'].lane, 'running')
  // Remaining work for later is a report, with or without anything running.
  Object.assign(a, { state: 'done', mainAgent: undefined, subagents: [], lastAssistantMessage: 'Deployed to staging.\nRemaining: update the changelog and tag the release after QA.' })
  s = byId(deriveSessions(clone))['sess-working']
  assert.equal(s.attention, null)
  assert.notEqual(s.lane, 'human')
})
