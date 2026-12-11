# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- A small clock (⏱) after "Running" marks a session whose agent ended its turn and waits for a
  background job to wake it (a check scheduled for later, a test run), in the progress list and
  the kanban. Session rows carry it as `backgroundWait`.
- Turn classification, off by default and chosen in the Settings tab (or
  `coord setup --classifier claude|jev|off`): each finished turn without a menu or permission
  prompt is classified once (cached) as a decision for the person, an optional offer, or a report.
  Two classifiers: Claude Haiku through the local `claude` CLI, or Jev, TypeSafe AI's decision
  model, with an API key entered in Settings and kept in Orca's encrypted plugin secrets
  (`secrets:own`). Decisions become cards with the question to answer; offers and reports no
  longer show under "Needs you". The rules remain the fallback. On a first set of 300 turns
  labeled by a model judge (not yet checked by a person) Haiku found 97% of decisions where the
  rules found 76–78%, at 93–97% precision (tune / holdout split).
- Quick-reply buttons on "My decisions" cards: when a short answer settles the question (yes/no,
  one of the listed options, the agent's recommendation), the classifier adds up to four buttons
  that send the reply at once. Haiku writes them; Jev picks them from the options the reply lists
  plus yes / as recommended / no.
- A way to measure and tune question detection on real turns:
  `scripts/detection-eval.mjs` builds a private corpus of finished turns (Claude Code and Codex
  transcripts plus board signals) under the coordinator home, hands out items to label, and
  reports decision recall, precision, offers flagged and false alarms on tune and holdout splits.
  Labels follow [docs/detection-rubric.md](docs/detection-rubric.md).
- The board records evidence while it is used (dismissed cards, answered cards, and replies to
  turns it did not flag) in `eval/signals.jsonl` under the coordinator home.
- [docs/detection-round.md](docs/detection-round.md): a daily improvement round the Orca bot
  hands to the coordinator.
- Stalled turns show under "Needs you". A finished turn whose last sentence announces the step
  the agent is about to take ("I'll go in this order and start with step 2 now", "다음으로
  …하겠습니다"), with nothing still running, waits until the person says "go ahead"; the board
  showed it as idle. The card asks whether to proceed and has a one-tap "Go ahead." / "진행해
  주세요." reply. A narrow rule finds such turns, also when the classifier calls the turn a
  report or an offer. Left alone: a session
  whose background job or subagent is still running, a reply that says it resumes when a job
  reports, work listed for later or for someone else, and standing promises. The rubric's rule 3
  (docs/detection-rubric.md) now says so; it used to call "I will do X next" an offer.

### Changed

- In the Progress list, the lane word of a running session ("Running") is semibold and green,
  and "Needs you" semibold in the warning color, so they stand apart from the muted "Idle". The
  same styling applies to the lane counts under each project name, which stay visible when the
  project is folded (the project header is built by the panel, since Orca's Collapsible takes its
  description as plain text), and to the header's "Running" count while sessions run.
- Session rows in the Progress list are indented under their project.

### Fixed

- A session whose agent ended its turn while a background job (tests, a build) runs on now shows
  as running instead of idle or to review; the job wakes the agent when it finishes. A question or
  decision at the end of such a turn still goes to "Needs you"; once that card is answered or
  dismissed, the session shows as running. A job still going 6 hours after the turn ended
  (`mainAgent.stateStartedAt`) is taken for one that never ends, such as a dev server, and the
  session goes back to idle or to review.
- A plan or permission approved in the terminal no longer stays under "Needs you". Orca keeps the
  hook's wait until the agent's next hook, sometimes for minutes, while the terminal already shows
  it working; a `working` program status seen more than 5 s after the wait began now counts as
  running. A prompt still open shows as `blocked` there and keeps its card.
- Sessions on paired Orca servers (`--environment`) now show on the board. A local
  `orca worktree ps` lists them only as omitted hosts, so the board asks each server in parallel
  and skips the ones it cannot reach. Their projects are labeled `name @ server`, and their
  questions are answered in the session (the board cannot send to a remote session). Pressing a
  remote row says to open it from the Orca sidebar: Orca's `workspace.list` does not list paired
  servers' workspaces yet, `worktree activate --environment` opens the worktree on the server
  rather than in this window, and `terminal switch --environment` brings a shell terminal forward
  rather than the agent's chat tab. Session rows also show why an open failed instead of doing
  nothing.
- Kanban "Follow-up" rows can be cleared from the board with their own × button, and open their
  session with an open button while it is on the board. A row whose session has left the board
  (closed chat, released worker) says "session closed" instead of being a dead, unpressable row.
  Clearing only hides the row in the panel; `coord history` keeps the record.
- A terminal agent whose pane was closed no longer lingers on the board: Orca keeps listing it
  without a `term_` address, and nothing can be read or answered there any more.
- A session whose subagent is still working stays under "Running" with newer Orca builds, which
  report subagents under `children` (kind `agent`) instead of `subagents`.
- [Open session] on a worker's question card opens its workspace (the card keeps the workspace
  path), and is hidden once the card's session is gone, instead of opening an empty workspace in
  a new, unrelated tab.
- A long final reply ending with a question shows under "Needs you" again. `orca agent read` cuts
  long entries off ("… (truncated)"), and that partial reading replaced the full message Orca
  reported, so the question at the end was lost; cut-off readings are now ignored.
- A question is found within the last 20 lines of a reply (was 4), since agents often follow it
  with notes such as report paths and files to look at.
- Lines that flag a decision for the person count as a pending question too, e.g. a heading
  "결정이 필요한 것: …" or "Decision needed: …", but not "결정 불필요" or "no decision needed".
  Card text drops Markdown bold and heading marks.
- The rules (used when the classifier is off or its answer is pending) no longer put optional
  follow-ups under "Needs you": "원하시면 …하겠습니다", "필요하면 말씀해 주세요", "let me know if
  you want …". A direct question in the same sentence still counts.
- The rules find more turns that wait for the person: a Korean question with notes after it on
  the same line ("…넣을까요? 나머지는 내일 봐도 됩니다."), requests for something only the person
  can do ("…실행해 주세요", "암호를 넣어 주십시오", '"시작"이라고 해 주세요'), and more lines that
  leave a choice ("정해 주실 것이 있습니다", "정하셔야 합니다", "…가운데 고르시면 됩니다").
- The rules also find a next step that waits for the person's approval of the result
  ("괜찮으시면 …하겠습니다", "이 구성이 좋으시면 …할게요") and a request that an offer follows on
  the same line inside bold marks. They keep two more kinds of closers out of "Needs you": asking
  for the next task ("다음 작업을 알려 주세요", "let me know what to work on next") and requests
  that only apply if a problem comes back ("…또 생기면 알려 주세요").
- The stalled-turn rule also reads a step announced with a plain present-tense verb
  ("먼저 검색 벤치마크를 한 번 돌립니다").
- The rules find a check handed to the person in plain words ("태블릿에서 한 번 봐 주세요",
  "…맞으면 말해 주세요"), and keep "다음에는 무엇을 진행할지 알려 주세요" with candidates named
  after it out of "Needs you", like the other next-task closers.
- The rules no longer read quoted text in inline code as the agent asking (a UI string such as
  `승인 필요` in a list of badge meanings), and they find a command the person has to run when it
  is named in inline code ("서버 탭에서 `sudo -v` 해 주세요").
- Quick-reply buttons written by the Claude classifier are dropped when they speak for something
  only the person can do ("…실행했습니다. 계속해 주세요", "I ran it, continue") or end where
  the person would have to type ("…은 아래와 같습니다:"); the card then takes a typed reply.
- Quick-reply buttons written by the Claude classifier are also dropped when they only promise
  what the person would then have to type ("고칠 곳을 먼저 알려 드리겠습니다"). A plain "not
  yet" stays ("내일 들어 보고 알려 드리겠습니다").
- The rules find a next step that waits for the person to try the result and say it is fine
  ("들어 보시고 좋다고 하시면 다음 곡으로 넘어가겠습니다") or to make a choice first ("좌석을
  고르시고 결제까지 마치시면 일정표를 만들겠습니다").
- The rules keep two more optional endings out of "Needs you": a request that only applies if the
  agent guessed wrong ("찾으시던 자료가 이 표가 아니었다면 알려 주세요"), and a step announced
  right after an offer on the same line, which the stalled-turn rule no longer flags ("표로도 받고
  싶으시면 말씀해 주세요. 다만 먼저 열 이름부터 정리하겠습니다.").
- Quick-reply buttons are dropped as well when they report what only the person can do or check
  ("등록했어. 이어서 해 줘", "테스트 괜찮습니다. 올려 주세요") or promise more typing with a
  topic particle ("바꿀 내용은 제가 따로 말씀드리겠습니다").
- The rules find a start that waits for the person's word ("말씀하시면 목차 번역부터 바로
  시작합니다"), a confirmation asked as "… 확인 부탁드립니다", and a heading that marks the listed
  ways as a pick-one ("… 방법 (택 1)").
- A session whose turn has ended while a subagent is still working stays under "Running": the
  agent carries on when the subagent reports back. Only a background shell on its own lets the
  finished turn count.
- A dismissed or answered card also takes its session out of "Needs you" in Progress and Kanban
  until the session moves on, and closing a coordinator card no longer brings back the automatic
  card for the same question.
- A session whose turn has ended while a background shell keeps running ("monitoring") is no
  longer shown as running: the board uses the main agent's state, so a question at the end of
  that turn appears under "Needs you".
- More ways of asking the person to decide are detected, e.g. Korean "정해/골라/알려/말씀해 …
  주시면 · 주세요 · 주십시오" and English "tell me whether…", "which would you prefer".
- Panel buttons ([Send], [Open session], [Dismiss] and others) no longer show "<action> answered
  with a non-JSON value" after they worked: worker results leave out empty fields instead of
  sending `undefined`, which the Orca host rejects, and coord error envelopes are coerced to
  strings.

## 0.3.4 - 2026-11-23 (not released)

### Added

- Animated marks so running work and pending decisions stand out: a spinner before running
  sessions and a pulsing red dot before sessions that need you, in the header counts, the Progress
  list and the Kanban columns. Orca refuses animated images, so the dot cycles still frames
  (`scripts/make-lane-marks.py`) only while the panel is visible.

### Changed

- The kanban board moved to its own Kanban tab, next to Progress. Progress shows the per-project
  list again, and the project filter lives on the Kanban tab.

### Fixed

- [Open session] works for chats in folder workspaces, such as Orca Bot chats. The Orca CLI
  cannot activate folder workspaces, so the board opens them through the plugin host API, matched
  by folder path, and shows a clear message if that fails too.
- The board refreshes every 10 seconds while any session is running (45 seconds otherwise). Chat
  sessions send no agent status events, so a finished chat turn used to wait for the slow poll.
- A closed coordinator chat is detected: the board says so and offers to start a new one, requests
  are kept queued instead of being mailed to a chat nobody reads, and digests and delegated
  answers are refused with `coordinator_closed`.
- A chat session whose final reply ends with a question now shows up under "Needs you". Orca
  reports the first text block of a chat turn as its last message, so the board now reads the
  final reply from the transcript (`orca agent read`), once per turn and at most eight sessions
  per refresh, most recent first. Card fingerprints still use Orca's own value, so cards don't go
  stale when the reading arrives.

## 0.3.0 - 2026-11-23 (not released)

### Added

- Kanban view in the Progress tab, as on the Paseo board: Running, To review, Needs you,
  Follow-up (answered decisions and where their session is now), Idle, Done (verified requests) and
  Unknown columns. Empty columns are hidden; columns sit side by side when the sidebar is wide and
  wrap when it is narrow; a project filter narrows every column. The per-project list stays as the
  "By project" view.

### Changed

- Temp files for mail bodies and worker specs (`~/.orca-coordinator/tmp/`) older than a day are
  removed automatically instead of piling up.

### Fixed

- The status bar and notifications follow the board language (`coord setup --language`) when the
  plugin's language setting is `auto`, instead of the system locale.

## 0.2.0 - 2026-11-23 (not released)

First public release.

### Added

- `coord` CLI: status snapshot with session lanes, work requests, grade-based routing with usage
  reserve, worker assignment through `orca orchestration worker-start`, decision cards with
  guarded delivery, digests, history, and a `watch` view for a terminal.
- Coordinator skill: charter, intake/assignment/verification/digest procedures, grade criteria
  and card-writing guide.
- Orca plugin "Coordinator Board": Decisions, Progress, Requests and Settings tabs, status bar
  badge, desktop notifications for urgent cards, English and Korean UI.
- Orca Bot handoff rules and automation examples.
- Worker questions (`orca orchestration ask`) become cards answered through the coordinator.
- Closing a request releases its workers so they stop showing as "to review".
- Board mailbox terminal so processes without an Orca identity can send mail; attested callers
  fall back to their own identity.

[Unreleased]: https://github.com/sayzard/orca-coordinator/commits/main
