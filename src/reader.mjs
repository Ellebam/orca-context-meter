// Reads current and peak context and compactions from Claude Code, Codex and Antigravity (agy) session logs.
// Totals stay with Orca's own usage view, so nothing here sums tokens or stores anything.
// Dependency-free so the same file runs in the plugin worker, as a command and over SSH.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { open, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const SCHEMA = 1
const DAY_SECONDS = 86400
const CHUNK_BYTES = 1 << 20
const SCAN_DEADLINE_MS = 20000
// Below Orca's 30 s panel request limit, so a stalled host shows as unavailable, not a failed panel.
const SSH_DEADLINE_MS = 20000
const ORCA_DEADLINE_MS = 10000
const FIRST_LINE_LIMIT = 1 << 20
// Where each platform's Orca keeps its command line. On Linux `orca` is the GNOME screen reader.
const ORCA_CLI = {
  darwin: ['/Applications/Orca.app/Contents/Resources/bin/orca', join(homedir(), 'Applications/Orca.app/Contents/Resources/bin/orca')],
  // Orca's settings register the command line in the home folder, the only place an AppImage has it.
  linux: ['/usr/bin/orca-ide', '/usr/local/bin/orca-ide', join(homedir(), '.local/bin/orca-ide')]
}
// Never prompt, never trust a new host key, never forward anything. Keys come from the user's file.
const SSH_OPTIONS = [
  'BatchMode=yes', 'StrictHostKeyChecking=yes', 'PasswordAuthentication=no',
  'KbdInteractiveAuthentication=no', 'ForwardAgent=no', 'ForwardX11=no', 'ClearAllForwardings=yes',
  'RequestTTY=no', 'ConnectTimeout=8', 'ServerAliveInterval=5', 'ServerAliveCountMax=2'
]
// An SSH host or Orca environment name; never an option, never a path.
const HOST = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const CLAUDE_LONG = 1000000
const CLAUDE_SHORT = 200000
// Only lines that can carry a figure or tell a session apart are parsed; message text never leaves this file.
const CLAUDE_HINTS = ['"usage"', 'compact_boundary', '"human"', '"queue-operation"', '"ai-title"', '"custom-title"']
// Below the 200 characters after which Orca cuts a prompt, so both sides compare the same start.
const CLUE_CHARS = 160
// Holds Orca's task ID and the tags of a slash command. A longer message is not searched further.
const CLUE_SCAN_CHARS = 5000
// A pane writes to its log within moments of each state change. Only while a tool runs that the user allowed can the log
// stay as old as the question, because older Claude Code versions do not log the answer.
const CLAUDE_SLACK_MS = 5000
const CLAUDE_ALLOW_MS = 86400000
const CODEX_HINTS = ['"token_count"', '"compacted"', '"session_meta"', '"turn_context"']
// Rough characters per token for the estimated size of a conversation; the source says `estimate`.
const HERMES_CHARS_PER_TOKEN = 4
// A pane's session is its newest one inside that worktree, so the window is generous on purpose.
const HERMES_SINCE_SECONDS = 30 * DAY_SECONDS
const HERMES_ROWS = 400
const AGY_HINTS = ['"input_tokens"', '"CHECKPOINT"']
// agy names a conversation by its brain folder, the path Orca's agy history scanner reads.
const AGY_LOG = /\/brain\/([^/]+)\/\.system_generated\/logs\/transcript(?:_full)?\.jsonl$/
// Orca's safe agy conversation ID, so an index entry can never name a path.
const AGY_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/
const AGY_INDEX_LIMIT = 1 << 20
// agy's ACP usage_update reports `size: 1048576` (Orca's recorded agy fixture, and live for its default
// gemini-4-neon-high), and its Gemini sessions compact past 512k. The Gemini models seen in agy transcripts are
// listed; any other model keeps its window unknown.
const AGY_WINDOW = 1048576
const AGY_WINDOW_MODELS = new Set([
  'gemini-4-neon-high', 'gemini-4-neon-low', 'gemini-4-hydrogen-high', 'gemini-4-carbon-low', 'gemini-4-carbon-medium',
  'gemini-pro-orchestrator-neon'
])

export function defaultRoots(home = homedir()) {
  return {
    claude: join(home, '.claude', 'projects'),
    codex: join(home, '.codex', 'sessions'),
    hermes: join(home, '.hermes'),
    antigravity: join(home, '.gemini', 'antigravity-cli')
  }
}

function fresh(client, path) {
  return {
    client, sessionId: AGY_LOG.exec(path)?.[1] ?? basename(path, '.jsonl'), model: null, workspace: null, branch: null,
    lastActivity: null, context: { current: null, peak: null, window: null, source: null },
    compactions: { count: 0, auto: 0, manual: 0 }
  }
}

function observe(session, tokens, source) {
  if (!Number.isFinite(tokens)) return
  session.context.current = tokens
  session.context.source = source
  session.context.peak = Math.max(session.context.peak ?? 0, tokens)
}

function count(value) {
  return Number.isFinite(value) && value >= 0 ? value : null
}

function where(session, cwd, branch) {
  if (typeof cwd === 'string' && cwd) session.workspace = basename(cwd)
  if (typeof branch === 'string' && branch) session.branch = branch
}

/** The start of a text on one line, the way Orca lists it. */
function clue(content) {
  let text = Array.isArray(content) ? content.map((block) => (block?.type === 'text' ? block.text : '')).join('\n') : content
  if (typeof text !== 'string') return ''
  text = text.slice(0, CLUE_SCAN_CHARS)
  // Orca shortens the brief of a dispatched worker but keeps its task ID.
  const task = /You are working inside Orca, a multi-agent IDE\.[^]*?Your task ID is:\s*(\S+)/.exec(text)
  if (task) return task[1]
  const command = /^\s*<command-(?:message|name)>[^]*?<command-args>/.test(text)
  if (command) text = ['name', 'args'].map((tag) => text.split(`<command-${tag}>`)[1]?.split('</command-')[0]).join(' ')
  return text.trim().replace(/[\r\n\u2028\u2029]+/g, ' ').slice(0, CLUE_CHARS).trim()
}

// The last prompt, last reply and titles of each Claude session. Kept beside the session, so they never reach an answer.
const claudeClues = new WeakMap()

function keepClues(session, record) {
  const known = claudeClues.get(session) ?? {}
  claudeClues.set(session, known)
  if (record.type === 'custom-title') known.userTitle = record.customTitle
  else if (record.type === 'ai-title') known.madeTitle = record.aiTitle
  else if (record.type === 'assistant') {
    const content = record.message?.content
    known.reply = clue(content) || known.reply
    known.calling = Array.isArray(content) && content.some((block) => block?.type === 'tool_use')
  }
  // Orca lists a prompt sent during a turn at once, while it still waits in Claude's queue.
  else if (record.type === 'queue-operation') known.waiting = clue(record.content) || known.waiting
  // Claude then takes it up as an attachment or, after the turn, as a user record like any other prompt.
  else if ((record.origin ?? record.attachment?.origin)?.kind === 'human') {
    known.prompt = clue(record.attachment?.prompt ?? record.message?.content)
    known.waiting = null
  }
}

function claudeRecord(session, record) {
  if (record.isSidechain) return
  keepClues(session, record)
  if (record.type === 'system' && record.subtype === 'compact_boundary') {
    const meta = record.compactMetadata ?? {}
    session.compactions.count += 1
    if (meta.trigger === 'auto' || meta.trigger === 'manual') session.compactions[meta.trigger] += 1
    const before = count(meta.preTokens)
    if (before !== null) session.context.peak = Math.max(session.context.peak ?? 0, before)
    const after = count(meta.postTokens)
    if (after !== null) observe(session, after, 'compaction')
    else session.context.current = null
    return
  }
  if (record.type !== 'assistant') return
  const message = record.message ?? {}
  if (message.model === '<synthetic>') return
  const usage = message.usage ?? {}
  const parts = [usage.input_tokens, usage.cache_read_input_tokens, usage.cache_creation_input_tokens]
  // Cache fields may be absent and then mean 0. Without an input count the size is unknown.
  if (count(usage.input_tokens) === null || parts.some((part) => count(part ?? 0) === null)) return
  if (typeof message.model === 'string') session.model = message.model
  where(session, record.cwd, record.gitBranch)
  observe(session, parts.reduce((sum, part) => sum + (part ?? 0), 0), 'request')
}

// A subagent's log starts with its own session_meta and then copies its parent's, so the first wins.
const named = new WeakSet()

function codexRecord(session, record) {
  const payload = record.payload ?? {}
  if (record.type === 'session_meta') {
    if (named.has(session)) return
    named.add(session)
    if (typeof payload.id === 'string') session.sessionId = payload.id
    where(session, payload.cwd, payload.git?.branch)
  } else if (record.type === 'turn_context') {
    if (typeof payload.model === 'string') session.model = payload.model
    where(session, payload.cwd, null)
  } else if (record.type === 'compacted') {
    session.compactions.count += 1
    session.context.current = null
  } else if (record.type === 'event_msg' && payload.type === 'token_count' && payload.info) {
    // After a compaction every input field is 0 and total_tokens holds the new size.
    observe(session, count(payload.info.last_token_usage?.total_tokens), 'request')
    const window = count(payload.info.model_context_window)
    if (window !== null) session.context.window = window
  }
}

// agy's input_tokens is the uncached part, so the context is input plus cache read.
function agySize(record) {
  const input = count(record.input_tokens)
  const cached = count(record.cache_read_tokens ?? 0)
  return input === null || cached === null ? null : input + cached
}

function agyRecord(session, record) {
  if (typeof record.created_at === 'string') session.lastActivity = record.created_at
  if (record.source === 'SYSTEM' && record.type === 'CHECKPOINT') {
    // The summarizing call carries the size before the compaction, a peak and not the new size.
    session.compactions.count += 1
    const before = agySize(record)
    if (before !== null) session.context.peak = Math.max(session.context.peak ?? 0, before)
    session.context.current = null
    return
  }
  // In plan mode a `-worker-` model runs beside the pane's model in the same log with its own context.
  if (record.source !== 'MODEL' || typeof record.model !== 'string' || record.model.includes('-worker-')) return
  const size = agySize(record)
  if (size === null) return
  session.model = record.model
  observe(session, size, 'request')
}

const CLIENTS = {
  claude: { hints: CLAUDE_HINTS, apply: claudeRecord },
  codex: { hints: CODEX_HINTS, apply: codexRecord },
  antigravity: { hints: AGY_HINTS, apply: agyRecord }
}
// Hermes keeps no per-turn log — its own store holds the figures — so it is a client without a parser.
const SUPPORTED = new Set([...Object.keys(CLIENTS), 'hermes'])

function applyLine(entry, line) {
  const { hints, apply } = CLIENTS[entry.session.client]
  if (!hints.some((hint) => line.includes(hint))) return
  let record
  try {
    record = JSON.parse(line)
  } catch {
    entry.malformed += 1
    return
  }
  if (record && typeof record === 'object') {
    if (typeof record.timestamp === 'string') entry.session.lastActivity = record.timestamp
    apply(entry.session, record)
  }
}

// Per file: byte offset and figures so far, so a refresh reads only appended bytes.
const cache = new Map()

async function readFileFrom(client, path, info, deadline) {
  let entry = cache.get(path)
  const rewritten = !entry || info.ino !== entry.ino || info.size < entry.offset ||
    (info.size === entry.size && info.mtimeMs !== entry.mtimeMs)
  if (rewritten) entry = { ino: info.ino, offset: 0, malformed: 0, session: fresh(client, path) }
  entry.size = info.size
  entry.mtimeMs = info.mtimeMs
  const handle = await open(path, 'r')
  try {
    let rest = Buffer.alloc(0)
    let position = entry.offset
    const buffer = Buffer.alloc(CHUNK_BYTES)
    while (position < info.size) {
      if (Date.now() > deadline) return { entry, complete: false }
      const { bytesRead } = await handle.read(buffer, 0, CHUNK_BYTES, position)
      if (!bytesRead) break
      position += bytesRead
      let data = Buffer.concat([rest, buffer.subarray(0, bytesRead)])
      let newline
      while ((newline = data.indexOf(10)) !== -1) {
        applyLine(entry, data.subarray(0, newline).toString('utf8'))
        entry.offset += newline + 1
        data = data.subarray(newline + 1)
      }
      rest = data
    }
  } finally {
    await handle.close()
  }
  // A partial last line stays unread until the client finishes writing it.
  cache.set(path, entry)
  return { entry, complete: true }
}

async function claudeFiles(root) {
  const projects = await readdir(root, { withFileTypes: true }).catch(() => [])
  const lists = await Promise.all(projects.filter((p) => p.isDirectory()).map(async (project) => {
    const names = await readdir(join(root, project.name)).catch(() => [])
    return names.filter((name) => name.endsWith('.jsonl')).map((name) => join(root, project.name, name))
  }))
  return lists.flat()
}

async function codexFiles(root) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => [])
  return entries
    .filter((e) => e.isFile() && e.name.startsWith('rollout-') && e.name.endsWith('.jsonl'))
    .map((e) => join(e.parentPath ?? e.path, e.name))
}

/** Sessions whose log changed within `sinceSeconds`, newest first. */
export async function readSessions({ sinceSeconds = DAY_SECONDS, roots = defaultRoots() } = {}) {
  const deadline = Date.now() + SCAN_DEADLINE_MS
  const cutoff = Date.now() - sinceSeconds * 1000
  const files = [
    ...(await claudeFiles(roots.claude)).map((path) => ['claude', path]),
    ...(await codexFiles(roots.codex)).map((path) => ['codex', path])
  ]
  const recent = []
  for (const [client, log] of files) {
    const info = await stat(log).catch(() => null)
    // A pipe or device would block the read past every deadline.
    if (info?.isFile() && info.mtimeMs >= cutoff) recent.push({ client, log, info })
  }
  const answer = await readLogs(recent, deadline)
  const store = await hermesStore(roots.hermes, sinceSeconds, deadline)
  answer.complete &&= store.complete
  const catalog = await byDeadline(modelCatalog(roots.hermes), deadline)
  answer.complete &&= catalog !== LATE
  for (const row of store.rows) answer.sessions.push(hermesSession(row, null, catalog === LATE ? null : catalog))
  answer.sessions.sort((a, b) => String(b.lastActivity).localeCompare(String(a.lastActivity)))
  return answer
}

/** One row per log, until the deadline; `complete` is false when it ran out. A live agent without a log yet still gets its row. */
async function readLogs(logs, deadline) {
  const answer = { schema: SCHEMA, host: 'local', generatedAt: new Date().toISOString(), complete: true, malformed: 0, sessions: [] }
  for (const { client, log, info, worktree, name } of logs) {
    // Past the deadline no log is read: a live agent keeps its row with unknown figures, a past session has none.
    const result = log && answer.complete ? await readFileFrom(client, log, info, deadline).catch(() => null) : null
    if (result) {
      answer.complete &&= result.complete
      answer.malformed += result.entry.malformed
    }
    const session = result?.entry.session ?? (name ? fresh(client, name) : null)
    if (!session) continue
    answer.sessions.push(withWindow({ ...session, ...(worktree && { workspace: basename(worktree) }), ...(name && { name }) }))
  }
  return answer
}

/**
 * Claude Code logs carry no window. Orca's rule: a `[1m]` name or a bare first-party `claude-` name runs 1M,
 * a gateway name 200k. A context already past 200k settles it.
 */
function withWindow(s) {
  if (s.client === 'antigravity') {
    return AGY_WINDOW_MODELS.has(s.model) ? { ...s, context: { ...s.context, window: AGY_WINDOW } } : s
  }
  if (s.client !== 'claude' || s.context.window !== null || (!s.model && s.context.peak === null)) return s
  const model = s.model ?? ''
  const long = /\[1m\]$/i.test(model) || /^claude-[a-z0-9.-]+$/i.test(model) || (s.context.peak ?? 0) > CLAUDE_SHORT
  return { ...s, context: { ...s.context, window: long ? CLAUDE_LONG : CLAUDE_SHORT } }
}

/** Runs Orca's command line on this machine and answers its `result`, or null when it cannot. */
export async function orca(args) {
  const cli = (ORCA_CLI[process.platform] ?? []).find((path) => existsSync(path))
  if (!cli) return null
  const env = { ...process.env }
  // A preset target would answer for a paired machine. A caller that wants one passes `--environment`.
  for (const name of ['ORCA_ENVIRONMENT', 'ORCA_PAIRING_CODE', 'ORCA_REMOTE_PAIRING']) delete env[name]
  if (process.platform === 'linux' && !env.XDG_RUNTIME_DIR) env.XDG_RUNTIME_DIR = `/run/user/${process.getuid()}`
  const { code, stdout } = await run(cli, [...args, '--json'], { env, deadlineMs: ORCA_DEADLINE_MS })
  if (code !== 0) return null
  try {
    return JSON.parse(stdout)?.result ?? null
  } catch {
    return null
  }
}

/**
 * The agents of Orca's sidebar: each live pane of a supported client, with its workspace's name and what Orca last saw
 * in it, which finds a Claude pane's log and never reaches an answer. Orca lists subagents
 * inside their parent's row, and `parentPaneKey` only names the coordinator that dispatched a pane, so it filters nothing.
 * Null without a worktree list, because then Orca listed nothing.
 */
export function agentsFrom(result) {
  if (!Array.isArray(result?.worktrees)) return null
  return result.worktrees
    .filter((w) => w.isArchived !== true && typeof w.path === 'string' && w.path)
    .flatMap((w) => (Array.isArray(w.agents) ? w.agents : [])
      .filter((agent) => SUPPORTED.has(agent.agentType) && agent.hasLivePty === true)
      .map((agent) => ({
        client: agent.agentType,
        path: w.path,
        name: typeof w.displayName === 'string' && w.displayName ? w.displayName : basename(w.path),
        seen: { prompt: agent.prompt, reply: agent.lastAssistantMessage, title: agent.conversationName, since: agent.stateStartedAt }
      })))
}

/** Orca's sidebar agents on this machine, or on a paired Orca named by `environment`; null when Orca cannot say. */
export async function liveAgents(environment) {
  const result = await orca(['worktree', 'ps', '--limit', '1000', ...(environment ? ['--environment', environment] : [])])
  return agentsFrom(result)
}

/** The names of the Orca servers this Orca is paired with. */
export async function pairedHosts() {
  const result = await orca(['environment', 'list'])
  const list = Array.isArray(result) ? result : Array.isArray(result?.environments) ? result.environments : []
  return list.map((environment) => environment?.name).filter((name) => typeof name === 'string' && HOST.test(name))
}

/** Rows for agents whose logs cannot be read here, so they still show, with unknown figures. */
export function unmeasured(agents) {
  return agents.map(({ client, path, name }) => ({ ...fresh(client, name), workspace: basename(path), name }))
}

/** The id without the aggregator prefix or the routing suffix: neither is part of the model's name. */
function plainModel(model) {
  return model.toLowerCase().split('/').pop().replace(/:[a-z0-9-]+$/, '')
}

const catalogs = new Map()
const NO_CATALOG = { models: [], windows: new Map() }

/** Hermes' models.dev cache, reread when its size or time changes, so a cache Hermes writes later is seen. */
export async function modelCatalog(root) {
  if (!root) return NO_CATALOG
  const path = join(root, 'models_dev_cache.json')
  const info = await stat(path).catch(() => null)
  if (!info?.isFile()) return NO_CATALOG
  const known = catalogs.get(path)
  if (known && known.size === info.size && known.mtimeMs === info.mtimeMs) return known
  let models = []
  try {
    const cache = JSON.parse(await readFile(path, 'utf8'))
    models = Object.values(cache ?? {}).flatMap((provider) => Object.entries(provider?.models ?? {}))
  } catch {
    // A read during Hermes' write fails, and the file can then keep that size and time, so nothing is kept.
    return NO_CATALOG
  }
  const catalog = { size: info.size, mtimeMs: info.mtimeMs, models, windows: new Map() }
  catalogs.set(path, catalog)
  return catalog
}

/** The published window of a model id in that catalog; null when it carries none. */
function publishedWindow(model, catalog) {
  if (!model || !catalog) return null
  if (catalog.windows.has(model)) return catalog.windows.get(model)
  const { models } = catalog
  const exact = models.find(([id, entry]) => id === model && Number.isFinite(entry?.limit?.context))
  let window = exact ? exact[1].limit.context : null
  if (window === null) {
    // Providers publish the same model under a prefix or a suffix and disagree on the number:
    // the value most of them carry is the safest of the published ones.
    const wanted = plainModel(model)
    const counts = new Map()
    for (const [id, entry] of models) {
      const found = entry?.limit?.context
      if (Number.isFinite(found) && plainModel(id) === wanted) counts.set(found, (counts.get(found) ?? 0) + 1)
    }
    window = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
  }
  catalog.windows.set(model, window)
  return window
}

// Only a session a person types into owns a pane: not a cron, a chat adapter, a one-shot run or a subagent.
const INTERACTIVE = ['local', 'cli', 'tui', 'desktop', 'gui']
const FORK_MARKERS = ['_delegate_from', '_branched_from', '_reset_from']

/** Columns that newer Hermes versions add; an older store is read without them. */
const HERMES_PROBE = [
  "select 'messages.' || name as name from pragma_table_info('messages')",
  "union all select 'sessions.' || name from pragma_table_info('sessions')",
  "union all select 'table.' || name from sqlite_master where type = 'table' and name = 'system_prompts'"
].join('\n')

/** One sqlite3 query, read-only, as JSON rows, within the time left; `complete` is false when it ran out. */
async function hermesQuery(dbPath, sql, deadline) {
  const budget = deadline - Date.now()
  if (budget <= 0) return { rows: [], complete: false }
  // The path is absolute, so sqlite3 never reads it as an option.
  const { code, stdout, timedOut } = await run('sqlite3', ['-readonly', '-json', dbPath, sql], { deadlineMs: budget })
  if (timedOut) return { rows: [], complete: false }
  if (code !== 0 || !stdout.trim()) return { rows: [], complete: true }
  try {
    const rows = JSON.parse(stdout)
    return { rows: Array.isArray(rows) ? rows : [], complete: true }
  } catch {
    return { rows: [], complete: true }
  }
}

/**
 * Hermes' session store, read-only: the figures and the title, never message text.
 * `chars` is the system prompt plus the active messages and their tool calls, which is what the model is carrying.
 */
async function hermesStore(root, sinceSeconds, deadline) {
  if (!root) return { rows: [], complete: true }
  const dbPath = resolve(root, 'state.db')
  const info = await byDeadline(stat(dbPath).catch(() => null), deadline)
  if (info === LATE) return { rows: [], complete: false }
  if (!info?.isFile()) return { rows: [], complete: true }
  const probe = await hermesQuery(dbPath, HERMES_PROBE, deadline)
  if (probe.rows.length === 0) return probe
  const has = new Set(probe.rows.map((row) => row.name))
  // An assistant turn can carry its whole message as tool-call arguments.
  const sent = `length(coalesce(m.content, ''))${has.has('messages.tool_calls') ? " + length(coalesce(m.tool_calls, ''))" : ''}`
  // A rewind marks rows inactive and /compress keeps a protected head before its summary. Without the
  // column, the summary row is the best known start of the context.
  const carried = has.has('messages.active')
    ? 'm.active = 1'
    : 'm.id >= coalesce((select max(id) from messages where session_id = s.id and _compressed_summary = 1), 0)'
  const prompts = [
    ...(has.has('table.system_prompts') && has.has('sessions.system_prompt_hash') ? ['sp.prompt'] : []),
    ...(has.has('sessions.system_prompt') ? ['s.system_prompt'] : [])
  ]
  const promptChars = prompts.length > 0 ? `length(coalesce(${prompts.join(', ')}, ''))` : '0'
  const prompt = prompts.includes('sp.prompt') ? 'left join system_prompts sp on sp.hash = s.system_prompt_hash' : ''
  // A rotating compaction ends its segment with 'compression' and goes on in a child that keeps the source.
  // A delegated, branched or reset child names its parent in a marker instead and owns no pane.
  const config = "case when json_valid(s.model_config) then s.model_config else '{}' end"
  const unmarked = has.has('sessions.model_config')
    ? FORK_MARKERS.map((marker) => ` and json_extract(${config}, '$.${marker}') is null`).join('')
    : ''
  const lineage = has.has('sessions.end_reason')
    ? [
        "coalesce(s.end_reason, '') != 'compression'",
        `(s.parent_session_id is null or (exists (select 1 from sessions p where p.id = s.parent_session_id and p.end_reason = 'compression')${unmarked}))`
      ]
    : ['s.parent_session_id is null']
  // A session opened before its first turn has no activity yet, only its start.
  const activity = 'coalesce(s.last_activity_at, s.started_at)'
  const since = Math.floor(Date.now() / 1000 - sinceSeconds)
  const sql = [
    `select s.id, s.model, s.cwd, s.git_branch, s.title, ${activity} as last_activity_at,`,
    `  ${promptChars} + coalesce((select sum(${sent})`,
    `    from messages m where m.session_id = s.id and ${carried}), 0) as chars,`,
    '  (select count(*) from messages m where m.session_id = s.id and m._compressed_summary = 1) as compactions',
    `from sessions s ${prompt}`,
    `where ${activity} >= ${since} and s.archived = 0 and s.source in (${INTERACTIVE.map((source) => `'${source}'`).join(', ')})`,
    ...lineage.map((clause) => `  and ${clause}`),
    `order by ${activity} desc limit ${HERMES_ROWS}`
  ].join('\n')
  return hermesQuery(dbPath, sql, deadline)
}

/** A store row as a session; the title is the name, because a folder repeats itself down the list. */
function hermesSession(row, name, catalog) {
  const chars = Number.isFinite(row.chars) ? row.chars : null
  const current = chars === null ? null : Math.round(chars / HERMES_CHARS_PER_TOKEN)
  const title = typeof row.title === 'string' && row.title.trim() ? row.title.trim() : null
  return {
    client: 'hermes',
    sessionId: typeof row.id === 'string' && row.id ? row.id : (name ?? 'hermes'),
    model: typeof row.model === 'string' && row.model ? row.model : null,
    ...((title ?? name) && { name: title ?? name }),
    workspace: typeof row.cwd === 'string' && row.cwd ? basename(row.cwd) : null,
    branch: typeof row.git_branch === 'string' && row.git_branch ? row.git_branch : null,
    lastActivity: Number.isFinite(row.last_activity_at) ? new Date(row.last_activity_at * 1000).toISOString() : null,
    context: { current, peak: current, window: publishedWindow(row.model, catalog), source: current === null ? null : 'estimate' },
    compactions: { count: Number.isFinite(row.compactions) ? row.compactions : 0, auto: 0, manual: 0 }
  }
}

/**
 * One row per Hermes pane: the newest session inside that worktree, taken, so no two panes share one.
 */
export function hermesSessions(rows, agents, catalog) {
  const panes = agents.filter((agent) => agent.client === 'hermes')
  if (panes.length === 0) return []
  const roots = panes.map((pane) => pane.real ?? pane.path)
  const taken = new Set()
  return panes.map(({ path, name }, index) => {
    const root = roots[index]
    // A session in a worktree nested inside this checkout, as Orca lays them out, belongs to that worktree's pane.
    const nested = roots.filter((other) => other !== root && inside(other, root))
    const row = rows.find(
      (candidate) => !taken.has(candidate.id) && inside(candidate.cwd, root) && !nested.some((other) => inside(candidate.cwd, other))
    )
    if (!row) return unmeasured([{ client: 'hermes', path, name }])[0]
    taken.add(row.id)
    return hermesSession(row, name, catalog)
  })
}

/** The same rows for the panes Orca lists, read from the store this machine keeps. `complete` is false when it ran out of time. */
export async function hermesRows(agents, root, { sinceSeconds = HERMES_SINCE_SECONDS, deadline = Date.now() + SCAN_DEADLINE_MS } = {}) {
  const panes = agents.filter((agent) => agent.client === 'hermes')
  if (panes.length === 0) return { sessions: [], complete: true }
  const store = await hermesStore(root, sinceSeconds, deadline)
  if (store.rows.length === 0) return { sessions: unmeasured(panes), complete: store.complete }
  // Both sides compare as real paths, so a pane under a symlink such as macOS /var still finds its session.
  const real = (path) => (typeof path === 'string' ? realpath(path).catch(() => path) : path)
  const paths = await byDeadline(
    Promise.all([
      Promise.all(store.rows.map(async (row) => ({ ...row, cwd: await real(row.cwd) }))),
      Promise.all(panes.map(async (pane) => ({ ...pane, real: await real(pane.path) })))
    ]),
    deadline
  )
  if (paths === LATE) return { sessions: unmeasured(panes), complete: false }
  // A late model cache leaves the totals without a window.
  const catalog = await byDeadline(modelCatalog(root), deadline)
  return { sessions: hermesSessions(...paths, catalog === LATE ? null : catalog), complete: store.complete && catalog !== LATE }
}

const LATE = Symbol('late')

/** The value of `work`, or LATE when the deadline passes first. */
async function byDeadline(work, deadline) {
  let timer
  const late = new Promise((done) => {
    timer = setTimeout(done, Math.max(0, deadline - Date.now()), LATE)
  })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}

/** The first record of a log, which names its folder and whether it is a subagent. Never changes. */
const firstRecords = new Map()

async function firstRecord(path) {
  if (firstRecords.has(path)) return firstRecords.get(path)
  const handle = await open(path, 'r')
  let record = null
  try {
    const buffer = Buffer.alloc(FIRST_LINE_LIMIT)
    const { bytesRead } = await handle.read(buffer, 0, FIRST_LINE_LIMIT, 0)
    const end = buffer.subarray(0, bytesRead).indexOf(10)
    if (end !== -1) record = JSON.parse(buffer.subarray(0, end).toString('utf8'))
  } catch {
    record = null
  } finally {
    await handle.close()
  }
  const payload = record?.type === 'session_meta' ? record.payload ?? {} : {}
  // Subagents and review threads run inside a main session and are not agents of their own.
  const main = !payload.thread_source || payload.thread_source === 'user'
  const result = { cwd: typeof payload.cwd === 'string' ? payload.cwd : null, main }
  firstRecords.set(path, result)
  return result
}

const inside = (cwd, path) => cwd === path || (cwd ?? '').startsWith(`${path}/`)

async function newestFirst(paths) {
  const infos = await Promise.all(paths.map(async (path) => ({ path, info: await stat(path).catch(() => null) })))
  return infos.filter(({ info }) => info?.isFile()).sort((a, b) => b.info.mtimeMs - a.info.mtimeMs)
}

/**
 * agy's own index of the current conversation per workspace, as `{ workspace, path, info }` newest transcript first.
 * Orca exposes no conversation per pane, so this index is the only link from a pane to its log.
 */
async function agyLogs(root) {
  // Every read stays inside agy's own folder, also when a link in it points elsewhere.
  const base = await realpath(root).catch(() => null)
  if (!base) return []
  const own = async (path) => {
    const real = await realpath(path).catch(() => null)
    return real?.startsWith(`${base}/`) ? [real] : []
  }
  const [index] = await own(join(root, 'cache', 'last_conversations.json'))
  if (!index) return []
  const info = await stat(index).catch(() => null)
  if (!info?.isFile() || info.size > AGY_INDEX_LIMIT) return []
  let map
  try {
    map = JSON.parse(await readFile(index, 'utf8'))
  } catch {
    return []
  }
  if (!map || typeof map !== 'object' || Array.isArray(map)) return []
  const logs = []
  for (const [workspace, id] of Object.entries(map)) {
    if (typeof id !== 'string' || !AGY_ID.test(id)) continue
    const dir = join(root, 'brain', id, '.system_generated', 'logs')
    const [log] = await newestFirst(await own(join(dir, 'transcript_full.jsonl')))
    const found = log ?? (await newestFirst(await own(join(dir, 'transcript.jsonl'))))[0]
    if (found) logs.push({ workspace, ...found })
  }
  return logs.sort((a, b) => b.info.mtimeMs - a.info.mtimeMs)
}

/**
 * The log of a Claude pane: the one in its folder that holds the last prompt Orca saw there, else the last reply. The
 * title only decides between several, because a tab can be renamed and a name used again. Null when that leaves none or
 * more than one, so a pane never shows another session's figures.
 */
async function claudeLog(path, seen = {}, root, deadline) {
  // Claude Code keeps one folder per launch folder, named with every other character as `-`.
  const dir = join(root, path.replace(/[^a-zA-Z0-9]/g, '-'))
  const names = await readdir(dir).catch(() => [])
  const logs = []
  for (const log of await newestFirst(names.filter((n) => n.endsWith('.jsonl')).map((n) => join(dir, n)))) {
    if (log.info.mtimeMs < seen.since - CLAUDE_ALLOW_MS) break
    const result = await readFileFrom('claude', log.path, log.info, deadline).catch(() => null)
    if (result && !result.complete) return null
    const clues = result && claudeClues.get(result.entry.session)
    // An older log that does not end in a tool call belongs to a closed session.
    if (clues && (clues.calling || !(log.info.mtimeMs < seen.since - CLAUDE_SLACK_MS))) logs.push({ ...log, ...clues })
  }
  const [prompt, reply] = [clue(seen.prompt), clue(seen.reply)]
  const prompted = logs.filter((log) => prompt && [log.prompt, log.waiting].includes(prompt))
  const found = prompted.length ? prompted : logs.filter((log) => reply && log.reply === reply)
  const own = found.length > 1 ? found.filter((log) => seen.title && (log.userTitle ?? log.madeTitle) === seen.title) : found
  return own.length === 1 ? own[0] : null
}

/** For each live agent, the log of its session, or none yet: a Claude pane's own, else the client's newest in the worktree. */
async function liveFiles(agents, roots, deadline) {
  const wanted = new Map()
  const picked = []
  for (const { client, path, name, seen } of agents) {
    if (client === 'claude') {
      const log = await claudeLog(path, seen, roots.claude, deadline)
      picked.push({ client, worktree: path, name, log: log?.path ?? null, info: log?.info ?? null })
      continue
    }
    const key = `${client}\n${path}`
    wanted.set(key, { client, path, name, count: (wanted.get(key)?.count ?? 0) + 1 })
  }
  // Two panes on one log means that one of them has not written yet, and nothing says which.
  for (const pick of picked.filter(({ log }) => log && picked.filter((other) => other.log === log).length > 1)) {
    Object.assign(pick, { log: null, info: null })
  }
  const wants = (client) => [...wanted.values()].some((w) => w.client === client)
  const codexLogs = wants('codex') ? await newestFirst(await codexFiles(roots.codex)) : []
  const agyIndex = wants('antigravity') && roots.antigravity ? await agyLogs(roots.antigravity) : []
  for (const { client, path, name, count } of wanted.values()) {
    const logs = []
    if (client === 'antigravity') {
      // A conversation started in the worktree itself wins. Orca nests worktrees inside their checkout, so a
      // conversation from below it counts only without one, and then belongs to the deepest live worktree around it.
      const exact = agyIndex.filter((log) => log.workspace === path)
      const deeper = [...wanted.values()].filter((w) => w.path !== path && inside(w.path, path))
      logs.push(...(exact.length ? exact : agyIndex.filter((log) => inside(log.workspace, path) && !deeper.some((w) => inside(log.workspace, w.path)))))
    } else {
      for (const log of codexLogs) {
        if (logs.length === count) break
        const first = await firstRecord(log.path).catch(() => null)
        if (first?.main && inside(first.cwd, path)) logs.push(log)
      }
    }
    for (let i = 0; i < count; i += 1) {
      picked.push({ client, worktree: path, name, log: logs[i]?.path ?? null, info: logs[i]?.info ?? null })
    }
  }
  return picked
}

/**
 * Sessions of the agents in Orca's sidebar, `agents` when given. When Orca cannot list them the host is unavailable,
 * because a recent log does not prove an open pane.
 */
export async function readLive({ roots = defaultRoots(), agents } = {}) {
  const live = agents === undefined ? await liveAgents() : agents
  if (!live) return { ...unavailable('local', 'Orca did not list its agents'), live: false }
  const deadline = Date.now() + SCAN_DEADLINE_MS
  const answer = await readLogs(await liveFiles(live.filter((agent) => Boolean(CLIENTS[agent.client])), roots, deadline), deadline)
  // A folder that was not read in full leaves its panes without a log.
  answer.complete &&= Date.now() <= deadline
  const hermes = await hermesRows(live, roots.hermes, { deadline })
  answer.complete &&= hermes.complete
  answer.sessions.push(...hermes.sessions)
  return { ...answer, available: true, live: true }
}

/** `~` and `~/...` are in the home folder. */
export function expandHome(path, home = homedir()) {
  if (path === '~') return home
  return path.startsWith('~/') ? join(home, path.slice(2)) : path
}

/** Runs a command with a hard deadline; `code` is null when it was killed or could not start, `timedOut` when killed. */
function run(command, args, { input = '', env = process.env, deadlineMs }) {
  const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'], env })
  const chunks = []
  child.stdout.on('data', (chunk) => chunks.push(chunk))
  child.stdin.on('error', () => {})
  child.stdin.end(input)
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    child.kill('SIGKILL')
  }, deadlineMs)
  return new Promise((resolve) => {
    const done = (code) => {
      clearTimeout(timer)
      resolve({ code, stdout: Buffer.concat(chunks).toString('utf8'), timedOut })
    }
    child.on('error', () => done(null))
    child.on('close', done)
  })
}

function unavailable(host, reason) {
  return { schema: SCHEMA, host, available: false, reason, sessions: [] }
}

/**
 * Runs this file on `host` over SSH, with its source on stdin, so nothing is installed there. The user's own SSH
 * configuration decides how `host` is reached.
 */
export async function readRemote(host, { sinceSeconds = DAY_SECONDS, sshConfig = '', live = false } = {}) {
  if (!HOST.test(host)) return unavailable(host, 'not a host name')
  const source = await readFile(fileURLToPath(import.meta.url))
  const mode = live ? '--live' : `--since ${Math.floor(sinceSeconds)}`
  const command = `node --input-type=module - --json ${mode}`
  const options = SSH_OPTIONS.flatMap((option) => ['-o', option])
  const remote = ['/bin/zsh', '-lc', command].map((part) => `'${part.replace(/'/g, `'\\''`)}'`).join(' ')
  const args = [...(sshConfig ? ['-F', expandHome(sshConfig)] : []), ...options, '--', host, remote]
  const { code, stdout } = await run('ssh', args, { input: source, deadlineMs: SSH_DEADLINE_MS })
  if (code === null) return unavailable(host, 'ssh did not finish')
  let answer = null
  try {
    answer = JSON.parse(stdout)
  } catch {}
  const valid = answer?.schema === SCHEMA && Array.isArray(answer.sessions)
  // The reader exits 1 with its own reason when it cannot answer, such as when that host's Orca lists no agents.
  if (code === 1 && valid && answer.available === false && typeof answer.reason === 'string') {
    return unavailable(host, answer.reason)
  }
  if (code !== 0) return unavailable(host, `ssh exit ${code}`)
  if (!valid) return unavailable(host, answer === null ? 'unreadable reader output' : 'unexpected reader output')
  return { ...answer, host, available: true }
}

function parseArgs(argv) {
  const args = { sinceSeconds: DAY_SECONDS, live: false, host: null, sshConfig: '', roots: defaultRoots() }
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    if (flag === '--json') continue
    if (flag === '--live') {
      args.live = true
      continue
    }
    const value = argv[++i]
    if (value === undefined) throw new Error(`${flag} needs a value`)
    if (flag === '--since') args.sinceSeconds = Number(value)
    else if (flag === '--host') args.host = value
    else if (flag === '--ssh-config') args.sshConfig = value
    else if (flag === '--claude-root') args.roots.claude = value
    else if (flag === '--codex-root') args.roots.codex = value
    else if (flag === '--hermes-root') args.roots.hermes = value
    else if (flag === '--antigravity-root') args.roots.antigravity = value
    else throw new Error(`unknown option ${flag}`)
  }
  if (!(Number.isFinite(args.sinceSeconds) && args.sinceSeconds > 0)) throw new Error('--since needs a positive number of seconds')
  return args
}

async function main(argv) {
  const args = parseArgs(argv)
  const answer = args.host
    ? await readRemote(args.host, args)
    : args.live
      ? await readLive(args)
      : { available: true, ...(await readSessions(args)) }
  process.stdout.write(`${JSON.stringify(answer)}\n`)
  return answer.available ? 0 : 1
}

const entry = process.argv[1]
if (entry === '-' || (entry && fileURLToPath(import.meta.url) === entry)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code }, (error) => {
    process.stderr.write(`reader: ${error.message}\n`)
    process.exitCode = 2
  })
}
