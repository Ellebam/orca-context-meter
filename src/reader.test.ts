// `orca plugin test .` runs this in Node. The sample logs in test-data/ copy each client's record
// shapes with invented numbers and a marker in place of message text.
import { assert, test } from 'orca/testing'
import { execFileSync, spawnSync } from 'node:child_process'
import fsp from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { mock } from 'node:test'
import { appendFileSync, chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { agentsFrom, hermesRows, hermesSessions, readLive, readRemote, readSessions, unmeasured } from './reader.mjs'

const SAMPLES = fileURLToPath(new URL('../test-data', import.meta.url))
const READER = fileURLToPath(new URL('./reader.mjs', import.meta.url))
const NEVER = 'MESSAGE-TEXT-NEVER-OUTPUT'

/** A fresh copy, so every log is inside the 24-hour window whenever the checkout was made. */
function samples() {
  const dir = mkdtempSync(join(tmpdir(), 'context-meter-'))
  cpSync(SAMPLES, dir, { recursive: true })
  return { claude: join(dir, 'claude'), codex: join(dir, 'codex'), antigravity: join(dir, 'antigravity') }
}

test('figures follow each client record and carry no message text', async () => {
  const answer = await readSessions({ roots: samples() })
  assert.ok(!JSON.stringify(answer).includes(NEVER), 'message text reached the output')
  assert.deepEqual([answer.schema, answer.complete, answer.malformed], [1, true, 1])
  const ids = answer.sessions.map((s) => s.sessionId).sort()
  assert.deepEqual(ids, ['claude-sample', 'codex-sample', 'codex-subagent'], 'one row per log file')
  const by = Object.fromEntries(answer.sessions.map((s) => [s.sessionId, s]))
  // A compaction replaces the context; subagent, placeholder, empty and half-written records never count.
  // A model name that is not a bare `claude-` name is a gateway's, so its window is 200k.
  assert.deepEqual(by['claude-sample'].context, { current: 800, peak: 6000, window: 200000, source: 'compaction' })
  assert.deepEqual(by['claude-sample'].compactions, { count: 1, auto: 1, manual: 0 })
  assert.equal(by['claude-sample'].lastActivity, '2026-01-01T00:00:05Z')
  assert.deepEqual([by['claude-sample'].workspace, by['claude-sample'].branch], ['sample-task', 'sample-branch'])
  // After a Codex compaction the input fields are 0 and total_tokens holds the new size.
  assert.deepEqual(by['codex-sample'].context, { current: 900, peak: 3000, window: 10000, source: 'request' })
  assert.deepEqual([by['codex-sample'].model, by['codex-sample'].compactions.count], ['model-codex', 1])
})

test('a refresh reads appended records once', async () => {
  const roots = samples()
  const log = join(roots.codex, '2026/01/01/rollout-2026-01-01T00-00-00-codex-sample.jsonl')
  // Clients only append, so the half-broken sample line is repaired before the first read.
  writeFileSync(log, readFileSync(log, 'utf8').replace(' BROKEN\n', '}}\n'))
  await readSessions({ roots })
  const usage = { type: 'token_count', info: { last_token_usage: { total_tokens: 4200 } } }
  const appended = [{ type: 'compacted', payload: {} }, { type: 'event_msg', payload: usage }]
  appendFileSync(log, appended.map((record) => `${JSON.stringify(record)}\n`).join(''))
  const second = await readSessions({ roots })
  const codex = second.sessions.find((s) => s.sessionId === 'codex-sample')
  assert.equal(codex.compactions.count, 2)
  assert.deepEqual([codex.context.current, codex.context.peak], [4200, 4200])
})

test('a remote host must be a plain name, and an unreachable one is unavailable, never empty', async () => {
  assert.deepEqual(await readRemote('-oProxyCommand=x'), {
    schema: 1, host: '-oProxyCommand=x', available: false, reason: 'not a host name', sessions: []
  })
  const dir = mkdtempSync(join(tmpdir(), 'context-meter-ssh-'))
  const sshConfig = join(dir, 'ssh.conf')
  writeFileSync(sshConfig, 'Host closed-port\n  HostName 127.0.0.1\n  Port 9\n')
  chmodSync(sshConfig, 0o600)
  const closed = await readRemote('closed-port', { sshConfig })
  assert.deepEqual([closed.available, closed.reason, closed.sessions], [false, 'ssh exit 255', []])
})

test("a remote reader's own reason survives its exit code 1", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'context-meter-fake-ssh-'))
  const answer = { schema: 1, host: 'local', available: false, reason: 'Orca did not list its agents', sessions: [], live: false }
  writeFileSync(join(dir, 'ssh'), `#!/bin/sh\ncat >/dev/null\necho '${JSON.stringify(answer)}'\nexit 1\n`)
  chmodSync(join(dir, 'ssh'), 0o755)
  const path = process.env.PATH
  process.env.PATH = `${dir}:${path}`
  try {
    const silent = await readRemote('paired', { live: true })
    assert.deepEqual([silent.host, silent.available, silent.reason, silent.sessions], ['paired', false, 'Orca did not list its agents', []])
  } finally {
    process.env.PATH = path
  }
})

test("Claude Code's window follows Orca's rule: [1m] or a bare first-party name is 1M, a gateway 200k", async () => {
  const roots = samples()
  const dir = join(roots.claude, '-work-window')
  mkdirSync(dir)
  const request = (model: string, input: number) =>
    JSON.stringify({ type: 'assistant', timestamp: '2026-01-01T00:00:00Z', message: { model, usage: { input_tokens: input } } })
  writeFileSync(join(dir, 'bare.jsonl'), `${request('claude-opus-9', 50000)}\n`)
  writeFileSync(join(dir, 'tagged.jsonl'), `${request('claude-opus-9[1m]', 50000)}\n`)
  writeFileSync(join(dir, 'gateway.jsonl'), `${request('eu.anthropic.claude-opus-9', 50000)}\n`)
  writeFileSync(join(dir, 'gateway-past-200k.jsonl'), `${request('eu.anthropic.claude-opus-9', 250000)}\n`)
  const by = Object.fromEntries((await readSessions({ roots })).sessions.map((s) => [s.sessionId, s.context.window]))
  assert.deepEqual([by.bare, by.tagged, by.gateway, by['gateway-past-200k']], [1000000, 1000000, 200000, 1000000])
})

test("Orca's sidebar gives one agent per live pane of a supported client, dispatched workers included, with the workspace name", () => {
  const pane = (agentType: string, extra = {}) => ({ agentType, hasLivePty: true, parentPaneKey: null, ...extra })
  const result = {
    worktrees: [
      // Orca sets parentPaneKey on a pane that a coordinator dispatched. That pane is an agent of its own, not a subagent.
      { path: '/w/api-12-fix', displayName: 'api-12-fix', agents: [pane('codex'), pane('codex', { parentPaneKey: 'structured-agent-session-c1:p1' })] },
      // A pane counts while it is open, working or not. A closed pane keeps its row in Orca but has no PTY.
      { path: '/w/main', displayName: 'main-dispatcher', agents: [pane('claude'), pane('claude', { hasLivePty: false }), pane('claude', { state: 'done', interrupted: true })] },
      { path: '/w/old', displayName: 'old', isArchived: true, agents: [pane('codex')] },
      { path: '/w/other', agents: [pane('gemini'), pane('claude'), pane('hermes')] },
      { path: '/w/site', displayName: 'site-5', agents: [pane('antigravity'), pane('antigravity', { parentPaneKey: 'p2' })] }
    ]
  }
  assert.deepEqual(agentsFrom(result)?.map(({ client, path, name }) => ({ client, path, name })), [
    { client: 'codex', path: '/w/api-12-fix', name: 'api-12-fix' },
    { client: 'codex', path: '/w/api-12-fix', name: 'api-12-fix' },
    { client: 'claude', path: '/w/main', name: 'main-dispatcher' },
    { client: 'claude', path: '/w/main', name: 'main-dispatcher' },
    { client: 'claude', path: '/w/other', name: 'other' },
    { client: 'hermes', path: '/w/other', name: 'other' },
    { client: 'antigravity', path: '/w/site', name: 'site-5' },
    { client: 'antigravity', path: '/w/site', name: 'site-5' }
  ])
  assert.deepEqual([agentsFrom(null), agentsFrom({}), agentsFrom({ worktrees: [] })], [null, null, []], 'no worktree list, no listing')
  const [row] = unmeasured([{ client: 'codex', path: '/w/api-12-fix', name: 'api-12-fix' }])
  assert.deepEqual([row.name, row.workspace, row.context.current, row.compactions.count], ['api-12-fix', 'api-12-fix', null, 0])
})

test('live mode shows each sidebar agent once, from its main session, never a subagent', async () => {
  const roots = samples()
  // The subagent log is the newest in the folder, so only the main-session rule keeps it out.
  const later = new Date(Date.now() + 60000)
  utimesSync(join(roots.codex, '2026/01/01/rollout-2026-01-01T00-00-01-codex-subagent.jsonl'), later, later)
  // A pane paused for weeks still shows, because an open pane has no age limit.
  const weeksAgo = new Date(Date.now() - 30 * 86400000)
  utimesSync(join(roots.claude, '-work-sample-task', 'claude-sample.jsonl'), weeksAgo, weeksAgo)
  const agents = [
    { client: 'codex', path: '/work/sample-codex', name: 'sample-codex' },
    { client: 'claude', path: '/work/sample-task', name: 'Sample task', seen: { reply: NEVER } },
    { client: 'codex', path: '/work/no-logs-yet', name: 'no-logs-yet' },
    { client: 'gemini', path: '/work/sample-codex', name: 'unsupported' }
  ]
  const answer = await readLive({ roots, agents })
  assert.deepEqual([answer.available, answer.live], [true, true])
  const rows = answer.sessions.map((s) => [s.client, s.sessionId, s.name, s.context.current]).sort()
  assert.deepEqual(rows, [
    ['claude', 'claude-sample', 'Sample task', 800],
    ['codex', 'codex-sample', 'sample-codex', 900],
    ['codex', 'no-logs-yet', 'no-logs-yet', null]
  ], 'a live agent without a log yet still has its row')
  assert.deepEqual((await readLive({ roots, agents: [] })).sessions, [], 'no live agent, no row')
  // Without Orca's sidebar no log can prove an open pane, so recent sessions never stand in for live agents.
  const silent = await readLive({ roots, agents: null })
  assert.deepEqual([silent.available, silent.live, silent.reason, silent.sessions], [false, false, 'Orca did not list its agents', []])
})

/** One Claude folder with a log per entry, oldest first and a minute apart, each given as its records. */
function claudeFolder(logs: Record<string, object[]>) {
  const claude = mkdtempSync(join(tmpdir(), 'context-meter-claude-'))
  mkdirSync(join(claude, '-work-shared'))
  const start = Date.now() - 3600000
  Object.entries(logs).forEach(([id, records], i) => {
    const file = join(claude, '-work-shared', `${id}.jsonl`)
    writeFileSync(file, records.map((record) => `${JSON.stringify(record)}\n`).join(''))
    utimesSync(file, new Date(start + i * 60000), new Date(start + i * 60000))
  })
  return { roots: { ...samples(), claude }, writtenAt: (id: string) => start + Object.keys(logs).indexOf(id) * 60000 }
}
const human = { origin: { kind: 'human' } }
const typed = (content: unknown) => ({ type: 'user', ...human, message: { content } })
const queued = (prompt: string) => ({ type: 'attachment', attachment: { type: 'queued_command', prompt, ...human } })
const waiting = (content: string) => ({ type: 'queue-operation', operation: 'enqueue', content })
const titled = (aiTitle: string) => ({ type: 'ai-title', aiTitle })
const answered = (tokens: number, text = 'done') =>
  ({ type: 'assistant', message: { model: 'claude-model', content: [{ type: 'text', text }], usage: { input_tokens: tokens } } })

const calling = (tokens: number) =>
  ({ type: 'assistant', message: { model: 'claude-model', content: [{ type: 'tool_use', name: 'Bash', input: {} }], usage: { input_tokens: tokens } } })

test('Claude panes of two workspaces in one folder each keep their name and their own session, whatever else ran there', async () => {
  const { roots, writtenAt } = claudeFolder({
    alpha: [typed('Plan the\n\ngarden'), titled('Garden plan'), answered(100)],
    beta: [typed('Paint the fence'), answered(200)],
    closed: [typed('Count the birds'), answered(900000)]
  })
  const pane = (prompt: string, id: string) => ({ agentType: 'claude', hasLivePty: true, prompt, stateStartedAt: writtenAt(id) })
  const shared = { path: '/work/shared' }
  const agents = agentsFrom({
    worktrees: [
      { ...shared, displayName: 'alpha', agents: [pane('Plan the garden', 'alpha')] },
      { ...shared, displayName: 'beta', agents: [pane('Paint the fence', 'beta')] }
    ]
  })
  const answer = await readLive({ roots, agents })
  assert.deepEqual(answer.sessions.map((s) => [s.name, s.sessionId, s.context.current]), [['alpha', 'alpha', 100], ['beta', 'beta', 200]])
  assert.ok(!/garden|fence|birds/i.test(JSON.stringify(answer)), 'prompt or title text reached the output')
  assert.ok(!/garden|fence|birds/i.test(JSON.stringify(await readSessions({ roots }))), 'prompt or title text reached the 24-hour output')
  // A new pane whose prompt is not in its log yet matches the other pane's log, so neither shows a figure.
  const twice = await readLive({ roots, agents: [agents?.[0], { ...agents?.[0], name: 'gamma' }] })
  assert.deepEqual(twice.sessions.map((s) => [s.name, s.context.current]), [['alpha', null], ['gamma', null]], 'one log never serves two panes')
  const alone = await readLive({ roots, agents: agents?.slice(0, 1) })
  assert.deepEqual(alone.sessions.map((s) => [s.name, s.context.current]), [['alpha', 100]], 'a newer log in the folder is not the pane')
})

test('a Claude pane finds its log by its last prompt, else its last reply, then the title, and shows no figure when that is not one log', async () => {
  const brief = (id: string) => `You are working inside Orca, a multi-agent IDE.\n\nMany lines.\n\nYour task ID is: ${id}\n\n=== TASK ===\nBuild it`
  const { roots, writtenAt } = claudeFolder({
    old: [typed('stop'), answered(1)],
    queued: [typed('start'), queued('and the shed'), answered(2)],
    waiting: [typed('start slowly'), waiting('and the gate'), { type: 'queue-operation', operation: 'dequeue' }, answered(14)],
    asked: [typed('start slowly'), waiting('and the well'), typed('and the well'), typed('then rest'), answered(15)],
    command: [typed('start'), typed('<command-message>greet</command-message>\n<command-name>/greet</command-name>\n<command-args>my friend</command-args>'), answered(3)],
    worker: [typed(brief('task_b')), answered(4)],
    header: [typed('You are working inside Orca, a multi-agent IDE. '.repeat(50000)), answered(16)],
    long: [typed(`${'word '.repeat(100)}end`), answered(5)],
    replied: [typed('first'), answered(6, 'The roof\n\nis dry')],
    red: [typed('continue'), titled('Red'), answered(7)],
    blue: [typed([{ type: 'text', text: 'continue' }]), titled('Blue'), { type: 'custom-title', customTitle: 'Navy' }, titled('Blue'), answered(8)],
    unnamed: [typed('retry'), answered(12)],
    named: [typed('retry'), titled('Green'), answered(13)],
    twinA: [typed('again'), titled('Twin'), answered(9)],
    twinB: [typed('again'), titled('Twin'), answered(10)],
    allowed: [typed('go on'), titled('Rose'), calling(17)],
    allowedTwin: [typed('build'), titled('Oak'), calling(18)],
    ended: [typed('go on'), titled('Rose'), answered(19)],
    newer: [typed('go on'), titled('Lily'), answered(20)],
    newerTwin: [typed('build'), titled('Oak'), answered(21)],
    subagent: [typed('mine'), { ...typed('helper task'), isSidechain: true }, answered(11)]
  })
  const figure = async (seen: object) =>
    (await readLive({ roots, agents: [{ client: 'claude', path: '/work/shared', name: 'pane', seen }] })).sessions.map((s) => s.context.current)
  assert.deepEqual(await figure({ prompt: 'and the shed' }), [2], 'a prompt sent during a turn')
  assert.deepEqual(await figure({ prompt: 'and the gate' }), [14], 'a prompt still waiting for the turn to end')
  assert.deepEqual(await figure({ prompt: 'start slowly' }), [14], 'the prompt of the running turn while another waits')
  assert.deepEqual(await figure({ prompt: 'and the well' }), [null], 'a prompt that is no longer the last')
  assert.deepEqual(await figure({ prompt: '/greet my friend' }), [3], 'a slash command')
  assert.deepEqual(await figure({ prompt: 'You are working inside Orca, a multi-agent IDE. Your task ID is: task_b === TASK === Build it' }), [4], 'a dispatched worker')
  assert.deepEqual(await figure({ prompt: 'You are working inside Orca, a multi-agent IDE. '.repeat(4) }), [16], 'a brief without a task ID')
  assert.deepEqual(await figure({ prompt: 'word '.repeat(40) }), [5], "Orca's cut at 200 characters")
  assert.deepEqual(await figure({ prompt: '', reply: 'The roof\n\nis dry' }), [6], 'no prompt known')
  assert.deepEqual(await figure({ prompt: 'continue', title: 'Red' }), [7], 'the title decides between equal prompts')
  assert.deepEqual(await figure({ prompt: 'continue', title: 'Navy' }), [8], "a user's title wins over a generated one")
  assert.deepEqual(await figure({ prompt: 'helper task' }), [null], 'a subagent prompt')
  assert.deepEqual(await figure({ prompt: 'continue', title: 'Renamed tab' }), [null], 'equal prompts and an unknown title')
  assert.deepEqual(await figure({ prompt: 'again', title: 'Twin' }), [null], 'equal prompts and equal titles')
  assert.deepEqual(await figure({ prompt: 'retry' }), [null], 'equal prompts and no title to decide')
  assert.deepEqual(await figure({ prompt: 'again', title: 'Twin', since: writtenAt('twinB') }), [10], 'the same prompt and title in a session closed just before')
  assert.deepEqual(await figure({ prompt: 'continue', title: 'Red', since: writtenAt('red') + 3000 }), [7], 'an approved tool still runs, so the log is a little older, and a newer session has the same prompt')
  // Older Claude Code versions write nothing when the user allows a tool, however long that took.
  const allowedAt = writtenAt('newer') - 10000
  assert.deepEqual(await figure({ prompt: 'go on', title: 'Rose', since: allowedAt }), [17], 'an allowed tool still runs, and a newer session has the same prompt')
  assert.deepEqual(await figure({ prompt: 'build', title: 'Oak', since: writtenAt('newerTwin') - 10000 }), [null], 'the same, with equal titles')
  assert.deepEqual(await figure({ prompt: '', title: 'Red' }), [null], 'a title alone')
  assert.deepEqual(await figure({ prompt: 'stop', since: writtenAt('worker') }), [null], 'a log older than the last change of the pane')
  assert.deepEqual(await figure({}), [null], 'a pane that Orca knows nothing about yet')
  // From the third clock read on, the scan deadline has passed, so the folder is not known in full.
  const now = Date.now
  let reads = 0
  Date.now = () => now() + (reads++ > 1 ? 1e9 : 0)
  try {
    const { roots: unread } = claudeFolder({ one: [typed('stop'), answered(1)], two: [typed('stop'), answered(2)] })
    reads = 0
    const late = await readLive({ roots: unread, agents: [{ client: 'claude', path: '/work/shared', name: 'pane', seen: { prompt: 'stop' } }] })
    assert.deepEqual([late.complete, late.sessions.map((s) => [s.name, s.context.current])], [false, [['pane', null]]])
  } finally {
    Date.now = now
  }
})

test('a Hermes pane takes the newest session in its worktree that no other pane took, a nested worktree first', () => {
  const row = (id: string, source: string, minutesAgo: number, extra = {}) => ({
    id,
    source,
    cwd: '/work/app',
    git_branch: null,
    title: id,
    last_activity_at: 1000 - minutesAgo * 60,
    chars: 4000,
    compactions: 0,
    ...extra
  })
  const rows = [
    row('h-main', 'local', 2, { git_branch: 'feat/1', title: 'Refactor the checkout', chars: 6000, compactions: 1 }),
    row('h-second', 'local', 3, { title: null, chars: null })
  ]
  const panes = [
    { client: 'hermes', path: '/work/app', name: 'app' },
    { client: 'hermes', path: '/work/app', name: 'app' },
    { client: 'hermes', path: '/work/elsewhere', name: 'elsewhere' }
  ]
  const sessions = hermesSessions(rows, panes, null)
  // A fresh Hermes session has no title yet, so it keeps the pane's name.
  assert.deepEqual(sessions.map((s) => s.name), ['Refactor the checkout', 'app', 'elsewhere'])
  assert.deepEqual(sessions.map((s) => s.sessionId), ['h-main', 'h-second', 'elsewhere'])
  // About four characters per token, counted from the last compaction, and flagged as an estimate.
  assert.deepEqual(sessions[0].context, { current: 1500, peak: 1500, window: null, source: 'estimate' })
  assert.deepEqual([sessions[0].branch, sessions[0].compactions.count], ['feat/1', 1])
  assert.deepEqual(sessions[1].context, { current: null, peak: null, window: null, source: null }, 'no size, no estimate')
  assert.deepEqual([sessions[2].context.current, sessions[2].compactions.count], [null, 0])
  assert.deepEqual(hermesSessions(rows, [], null), [], 'no pane, no row')
  // The checkout pane comes first, but the newer sessions belong to the worktree inside it.
  const feat = [row('h-feat', 'cli', 1, { cwd: '/repo/.worktrees/feat' }), row('h-feat-old', 'cli', 2, { cwd: '/repo/.worktrees/feat' })]
  const nestedPanes = [{ client: 'hermes', path: '/repo', name: 'repo' }, { client: 'hermes', path: '/repo/.worktrees/feat', name: 'feat' }]
  const nested = (list: typeof rows) => hermesSessions(list, nestedPanes, null).map((s) => s.sessionId)
  assert.deepEqual(nested([...feat, row('h-repo', 'cli', 5, { cwd: '/repo' })]), ['h-repo', 'h-feat'])
  assert.deepEqual(nested(feat), ['repo', 'h-feat'], 'the checkout without its own session stays unmeasured')
})

const NOW = Math.floor(Date.now() / 1000)
type Row = Record<string, string | number | null>
const sql = (value: string | number | null) =>
  value === null ? 'null' : typeof value === 'number' ? String(value) : `'${value.replace(/'/g, "''")}'`
const insert = (table: string, row: Row) =>
  `insert into ${table} (${Object.keys(row).join(', ')}) values (${Object.values(row).map(sql).join(', ')});`

/** A Hermes home with the store columns the reader uses; `legacy` leaves out those newer Hermes versions add. */
function hermesHome(sessions: Row[], messages: Row[] = [], { legacy = false, prompts = [] as Row[], root = mkdtempSync(join(tmpdir(), 'context-meter-hermes-')) } = {}) {
  mkdirSync(root, { recursive: true })
  const statements = [
    `create table sessions (id text primary key, source text not null, model text, system_prompt text,${legacy ? '' : ' system_prompt_hash text,'}
      parent_session_id text, started_at real not null, cwd text, git_branch text, title text, last_activity_at real,
      archived integer not null default 0${legacy ? '' : ', end_reason text, model_config text'});`,
    `create table messages (id integer primary key autoincrement, session_id text not null, role text not null default 'user',
      content text, _compressed_summary integer not null default 0${legacy ? '' : ', tool_calls text, active integer not null default 1'});`,
    ...(legacy ? [] : ['create table system_prompts (hash text primary key, prompt text not null);']),
    ...prompts.map((row) => insert('system_prompts', row)),
    ...sessions.map((row) => insert('sessions', { source: 'cli', started_at: NOW, last_activity_at: NOW, cwd: '/work/app', ...row })),
    ...messages.map((row) => insert('messages', row))
  ]
  execFileSync('sqlite3', [join(root, 'state.db')], { input: statements.join('\n') })
  return root
}

const none = join(tmpdir(), 'context-meter-no-logs')

test('a Hermes estimate counts the prompt and the active messages of the current segment, an older store those since its last compaction', async () => {
  const text = (char: string, length: number) => char.repeat(length)
  // /compress keeps a protected head before its summary, and a rewind marks later rows inactive.
  const root = hermesHome(
    [
      { id: 'current', system_prompt_hash: 'p1', title: 'Current' },
      { id: 'opened', title: null, last_activity_at: null },
      { id: 'nightly', source: 'cron', title: 'Nightly' },
      { id: 'quick', source: 'oneshot', title: 'Quick' },
      { id: 'old', title: 'Old', last_activity_at: NOW - 7200, started_at: NOW - 7200 },
      // A rotating compaction ends the segment and goes on in a child. A delegated child names its parent.
      { id: 'rotated', title: 'Rotated', end_reason: 'compression', last_activity_at: NOW - 60 },
      { id: 'segment', title: 'Rotated', parent_session_id: 'rotated' },
      { id: 'worker', title: 'Worker', parent_session_id: 'rotated', model_config: '{"_delegate_from": "rotated"}' }
    ],
    [
      { session_id: 'rotated', content: text('o', 8000) },
      { session_id: 'segment', content: text('s', 400) },
      { session_id: 'segment', content: null, tool_calls: text('c', 400) },
      { session_id: 'current', content: text('h', 400) },
      { session_id: 'current', content: text('s', 400), _compressed_summary: 1 },
      { session_id: 'current', content: text('a', 800) },
      { session_id: 'current', content: text('r', 4000), active: 0 }
    ],
    { prompts: [{ hash: 'p1', prompt: text('p', 400) }] }
  )
  const answer = await readSessions({ roots: { claude: none, codex: none, hermes: root }, sinceSeconds: 3600 })
  assert.equal(answer.complete, true)
  const by = Object.fromEntries(answer.sessions.map((s) => [s.sessionId, s]))
  assert.deepEqual(Object.keys(by).sort(), ['current', 'opened', 'segment'], 'a cron, a one-shot run, a worker, an ended segment and an old session stay out')
  assert.deepEqual([by.current.context.current, by.current.compactions.count], [500, 1])
  assert.equal(by.segment.context.current, 200, 'tool-call arguments count')
  assert.deepEqual([by.opened.context.current, by.opened.lastActivity], [0, new Date(NOW * 1000).toISOString()])

  const legacy = hermesHome(
    [{ id: 'legacy', system_prompt: text('p', 400) }],
    [
      { session_id: 'legacy', content: text('o', 4000) },
      { session_id: 'legacy', content: text('s', 400), _compressed_summary: 1 },
      { session_id: 'legacy', content: text('a', 800) }
    ],
    { legacy: true }
  )
  const older = await readSessions({ roots: { claude: none, codex: none, hermes: legacy }, sinceSeconds: 3600 })
  assert.deepEqual(older.sessions.map((s) => [s.sessionId, s.context.current]), [['legacy', 400]])

  const bare = hermesHome([{ id: 'bare' }], [{ session_id: 'bare', content: text('a', 400) }], { legacy: true })
  execFileSync('sqlite3', [join(bare, 'state.db'), 'alter table sessions drop column system_prompt'])
  const promptless = await readSessions({ roots: { claude: none, codex: none, hermes: bare }, sinceSeconds: 3600 })
  assert.deepEqual(promptless.sessions.map((s) => [s.sessionId, s.context.current]), [['bare', 100]], 'a store without a prompt column')
})

test('a Hermes pane finds its session through a symlink past newer crons and one-shot runs, and a spent deadline leaves it unmeasured', async () => {
  const work = mkdtempSync(join(tmpdir(), 'context-meter-pane-'))
  mkdirSync(join(work, 'app'))
  mkdirSync(join(work, 'cron-only'))
  symlinkSync(join(work, 'app'), join(work, 'linked'))
  const real = realpathSync(work)
  const root = hermesHome(
    [
      { id: 'main', cwd: join(real, 'app'), title: null, model: 'vendor/model-x', last_activity_at: NOW - 60 },
      { id: 'quick', source: 'oneshot', cwd: join(real, 'app') },
      // More newer cron runs than one query returns.
      ...Array.from({ length: 400 }, (_, i) => ({ id: `nightly-${i}`, source: 'cron', cwd: join(real, 'cron-only') }))
    ],
    [{ session_id: 'main', content: 'x'.repeat(4000) }]
  )
  const panes = [
    { client: 'hermes', path: join(work, 'linked'), name: 'linked-pane' },
    { client: 'hermes', path: join(work, 'cron-only'), name: 'cron-pane' }
  ]
  const first = await hermesRows(panes, root)
  assert.equal(first.complete, true)
  assert.deepEqual(first.sessions.map((s) => [s.sessionId, s.name, s.context.current, s.context.window]), [
    ['main', 'linked-pane', 1000, null],
    ['cron-pane', 'cron-pane', null, null]
  ])

  // Hermes writes its models.dev cache after the worker started, then updates it.
  const cache = (context: number) => JSON.stringify({ vendor: { models: { 'model-x': { limit: { context } } } } })
  writeFileSync(join(root, 'models_dev_cache.json'), cache(64000))
  assert.equal((await hermesRows(panes, root)).sessions[0].context.window, 64000)
  writeFileSync(join(root, 'models_dev_cache.json'), cache(1048576))
  assert.equal((await hermesRows(panes, root)).sessions[0].context.window, 1048576)

  const late = await hermesRows(panes, root, { deadline: Date.now() - 1 })
  assert.equal(late.complete, false)
  assert.deepEqual(late.sessions.map((s) => [s.name, s.context.current]), [['linked-pane', null], ['cron-pane', null]])
})

test('the command line refuses an endless window and reads a Hermes root that looks like an option as a path', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'context-meter-cwd-'))
  hermesHome([{ id: 'dashed', last_activity_at: Date.now() / 1000 }], [{ session_id: 'dashed', content: 'x'.repeat(400) }], { root: join(cwd, '-store') })
  const reader = (...args: string[]) => spawnSync(process.execPath, [READER, '--json', ...args], { encoding: 'utf8', cwd })
  const endless = reader('--since', 'Infinity')
  assert.deepEqual([endless.status, endless.stderr], [2, 'reader: --since needs a positive number of seconds\n'])
  const option = reader('--since', '60', '--claude-root', none, '--codex-root', none, '--hermes-root', '-store')
  assert.equal(option.status, 0)
  assert.deepEqual(JSON.parse(option.stdout).sessions.map((s: { sessionId: string; context: { current: number } }) => [s.sessionId, s.context.current]), [['dashed', 100]])
})

test('the command line exits 1 in live mode when Orca cannot list its agents', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'context-meter-no-orca-'))
  const preload = join(cwd, 'no-orca.mjs')
  writeFileSync(preload, [
    "import fs from 'node:fs'",
    "import { syncBuiltinESMExports } from 'node:module'",
    'const real = fs.existsSync',
    "fs.existsSync = (path) => (/Orca\\.app|orca-ide/.test(String(path)) ? false : real(path))",
    'syncBuiltinESMExports()'
  ].join('\n'))
  const silent = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, READER, '--json', '--live'], { encoding: 'utf8', cwd })
  const answer = JSON.parse(silent.stdout)
  assert.deepEqual([silent.status, answer.available, answer.live, answer.reason, answer.sessions], [1, false, false, 'Orca did not list its agents', []])
})

test('a Hermes scan keeps to its deadline while it checks the store, resolves paths and reads the model cache, and rereads a cache it failed to read', async () => {
  const root = hermesHome([{ id: 'main', model: 'vendor/model-x' }], [{ session_id: 'main', content: 'x'.repeat(4000) }])
  writeFileSync(join(root, 'models_dev_cache.json'), JSON.stringify({ vendor: { models: { 'model-x': { limit: { context: 64000 } } } } }))
  const panes = [{ client: 'hermes', path: '/work/app', name: 'app' }]
  // A slow network mount answers long after the panel gave up.
  const hang = (name: 'stat' | 'realpath' | 'readFile') => {
    mock.restoreAll()
    mock.method(fsp, name, (path: string) => new Promise((done) => setTimeout(done, 5000, name === 'realpath' ? path : '{}').unref()))
    syncBuiltinESMExports()
  }
  try {
    hang('stat')
    const store = await hermesRows(panes, root, { deadline: Date.now() + 1000 })
    assert.deepEqual([store.complete, store.sessions[0].context.current], [false, null])
    hang('realpath')
    const started = Date.now()
    const paths = await hermesRows(panes, root, { deadline: started + 1000 })
    assert.ok(Date.now() - started < 3000, 'returns at the deadline')
    assert.deepEqual([paths.complete, paths.sessions[0].context.current], [false, null])
    hang('readFile')
    const cache = await hermesRows(panes, root, { deadline: Date.now() + 1000 })
    assert.deepEqual([cache.complete, cache.sessions[0].context.current, cache.sessions[0].context.window], [false, 1000, null], 'totals without a window')
    // A read that fails while Hermes writes the cache is tried again, even when the file keeps its size and time.
    mock.restoreAll()
    mock.method(fsp, 'readFile', async () => {
      throw new Error('busy')
    })
    syncBuiltinESMExports()
    writeFileSync(join(root, 'models_dev_cache.json'), JSON.stringify({ vendor: { models: { 'model-x': { limit: { context: 128000 } } } } }))
    assert.equal((await hermesRows(panes, root)).sessions[0].context.window, null)
    mock.restoreAll()
    syncBuiltinESMExports()
    assert.equal((await hermesRows(panes, root)).sessions[0].context.window, 128000)
  } finally {
    mock.restoreAll()
    syncBuiltinESMExports()
  }
})

test('an agy pane reads the conversation agy names for its worktree, and its figures follow the pane model', async () => {
  const roots = samples()
  // The unlisted conversation is the newest on disk, so only agy's own index keeps it out.
  const later = new Date(Date.now() + 60000)
  utimesSync(join(roots.antigravity, 'brain/agy-newer/.system_generated/logs/transcript_full.jsonl'), later, later)
  // A worktree inside agy-task has the newer conversation, so only the deeper worktree keeps it.
  const index = join(roots.antigravity, 'cache/last_conversations.json')
  writeFileSync(index, JSON.stringify({ ...JSON.parse(readFileSync(index, 'utf8')), '/work/agy-task/inner': 'agy-inner' }))
  utimesSync(join(roots.antigravity, 'brain/agy-inner/.system_generated/logs/transcript.jsonl'), later, later)
  const pane = (name: string) => ({ client: 'antigravity', path: `/work/${name}`, name })
  // Two panes share one worktree, one worktree sits inside another, one index entry names a path instead of a
  // conversation, one worktree has none.
  const inner = { client: 'antigravity', path: '/work/agy-task/inner', name: 'inner' }
  const agents = [pane('agy-task'), pane('agy-task'), inner, pane('agy-other'), pane('agy-escape'), pane('agy-none')]
  const answer = await readLive({ roots, agents })
  assert.ok(!JSON.stringify(answer).includes(NEVER), 'message text reached the output')
  const rows = answer.sessions.map((s) => [s.name, s.sessionId, s.model, s.context.current, s.context.peak, s.context.window, s.compactions.count])
  // A plan-mode worker request never replaces the pane's figure, a compaction raises the peak and leaves the
  // size unknown until the next request, and a model outside the window table keeps its window unknown.
  assert.deepEqual(rows, [
    ['agy-task', 'agy-sample', 'gemini-4-neon-high', 1500, 8000, 1048576, 1],
    ['agy-task', 'agy-task', null, null, null, null, 0],
    ['inner', 'agy-inner', 'gemini-4-neon-high', 2000, 2000, 1048576, 0],
    ['agy-other', 'agy-other', 'model-agy-other', null, 3000, null, 1],
    ['agy-escape', 'agy-escape', null, null, null, null, 0],
    ['agy-none', 'agy-none', null, null, null, null, 0]
  ])
  assert.equal(answer.sessions[0].lastActivity, '2026-01-01T00:00:05Z')
  // With the inner worktree closed, agy-task still has its own conversation. A worktree with no conversation of its
  // own takes the newest one below it that no live worktree inside it holds.
  const closed = await readLive({ roots, agents: [pane('agy-task'), pane('agy-task'), { client: 'antigravity', path: '/work', name: 'work' }] })
  assert.deepEqual(closed.sessions.map((s) => [s.name, s.sessionId, s.context.current]),
    [['agy-task', 'agy-sample', 1500], ['agy-task', 'agy-task', null], ['work', 'agy-other', null]], 'own conversation first')
  const missing = await readLive({ roots: { ...roots, antigravity: join(roots.antigravity, 'missing') }, agents: [pane('agy-task')] })
  assert.deepEqual(missing.sessions.map((s) => [s.name, s.context.current]), [['agy-task', null]], 'no agy data keeps the row')
  // A link inside agy's folder that leads out of it is never followed, for the transcripts and for the index.
  const linked = samples()
  const outside = mkdtempSync(join(tmpdir(), 'context-meter-outside-'))
  cpSync(join(linked.antigravity, 'brain'), join(outside, 'brain'), { recursive: true })
  rmSync(join(linked.antigravity, 'brain'), { recursive: true })
  symlinkSync(join(outside, 'brain'), join(linked.antigravity, 'brain'))
  const escaped = await readLive({ roots: linked, agents: [pane('agy-task')] })
  assert.deepEqual(escaped.sessions.map((s) => [s.name, s.context.current]), [['agy-task', null]], 'a transcript outside agy stays unread')
  const index2 = join(linked.antigravity, 'cache/last_conversations.json')
  cpSync(index2, join(outside, 'index.json'))
  rmSync(join(linked.antigravity, 'brain'))
  cpSync(join(outside, 'brain'), join(linked.antigravity, 'brain'), { recursive: true })
  rmSync(index2)
  symlinkSync(join(outside, 'index.json'), index2)
  const relinked = await readLive({ roots: linked, agents: [pane('agy-task')] })
  assert.deepEqual(relinked.sessions.map((s) => [s.name, s.context.current]), [['agy-task', null]], 'an index outside agy stays unread')
  // From the third clock read on, the scan deadline has passed: the live scan reads one log, the 24-hour scan none.
  const now = Date.now
  let reads = 0
  Date.now = () => now() + (reads++ > 1 ? 1e9 : 0)
  try {
    const late = await readLive({ roots: samples(), agents: [pane('agy-task'), pane('agy-other'), pane('agy-none')] })
    assert.deepEqual([late.complete, late.sessions.map((s) => [s.name, s.context.current])],
      [false, [['agy-task', 1500], ['agy-other', null], ['agy-none', null]]], 'a scan out of time keeps every live row')
    reads = 0
    const past = await readSessions({ roots: samples() })
    assert.deepEqual([past.complete, past.sessions.length], [false, 1], 'a scan out of time adds no unread past session')
  } finally {
    Date.now = now
  }
})
