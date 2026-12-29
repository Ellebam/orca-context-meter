// Answers the panel and keeps the status bar current from src/reader.mjs: this machine's sidebar agents,
// then each paired Orca's.
import type { OrcaWorkerApi } from 'orca/worker'
import { liveAgents, orca as orcaCli, pairedHosts, readLive, readRemote, unmeasured } from './reader.mjs'
import { count, LANGUAGE_SETTING, languageOf, percent, t, type Language } from './i18n'
import { contextText, fullestFirst, share, shortName } from './rank'

type Answer = { hosts: { host: string; sessions: Parameters<typeof share>[0][] }[] }

const REFRESH_MS = 60000
const WARNING_SHARE = 0.7
const DANGER_SHARE = 0.9
const STATUS_ITEMS = 3
const TOOLTIP_LIMIT = 256
// The status bar items' command. Its id predates showing the panel; people's own shortcuts hang on it.
const SHOW_COMMAND = 'toggle-sidebar'
// Installed from the repository, or loaded from a folder. Another publisher's plugin may carry the same id.
const OWN_KEYS = ['ellebam.context-meter', 'local.context-meter']
const PANEL_ID = 'context-meter'

/**
 * A paired machine's figures come over SSH under its Orca name. Without SSH its agents still show, from Orca's
 * pairing, with unknown figures and the reason.
 */
async function readPaired(host: string): Promise<unknown> {
  const measured = await readRemote(host, { live: true })
  if (measured.available) return measured
  const agents = await liveAgents(host)
  if (!agents) return measured
  return { schema: 1, host, available: true, live: true, figures: false, reason: measured.reason, sessions: unmeasured(agents) }
}

async function readAll(): Promise<Answer> {
  const local = readLive()
  const paired = (await pairedHosts()).map(readPaired)
  return { hosts: (await Promise.all([local, ...paired])) as Answer['hosts'] }
}

/** Hovering any entry lists the fullest agents, as many as Orca's 256 tooltip characters hold. */
function rankingOf(rows: { host: string; s: Parameters<typeof share>[0] }[], language: Language): string {
  const lines: string[] = []
  for (const { host, s } of rows) {
    const where = host === 'local' ? '' : ` · ${host}`
    const compactions = s.compactions.count ? `, ${t(language, '{count} comp.', { count: count(language, s.compactions.count) })}` : ''
    const line = `${contextText(s, language)}  ${shortName(s)}${where}${compactions}`
    if ([...lines, line].join('\n').length > TOOLTIP_LIMIT) break
    lines.push(line)
  }
  return lines.join('\n')
}

/** Three status bar entries, the three fullest agents, each coloured by its own share. Missing ones hide. */
export function statusOf(answer: Answer, language: Language = 'en') {
  const rows = answer.hosts.flatMap((h) => h.sessions.map((s) => ({ host: h.host, s })))
  rows.sort((a, b) => fullestFirst(a.s, b.s))
  if (rows.length === 0) {
    return [{ text: t(language, 'No agents'), tone: 'neutral', tooltip: t(language, 'Context Meter: no live agents'), visible: true }]
  }
  const tooltip = rankingOf(rows, language)
  return rows.slice(0, STATUS_ITEMS).map(({ s }) => {
    const fraction = share(s)
    const tone = (fraction ?? 0) >= DANGER_SHARE ? 'danger' : (fraction ?? 0) >= WARNING_SHARE ? 'warning' : 'neutral'
    const text = `${fraction === null ? contextText(s, language) : percent(language, Math.round(fraction * 100))} ${shortName(s)}`
    return { text: text.slice(0, 64), tone, tooltip, visible: true }
  })
}

/**
 * Shows this plugin's panel in the right sidebar. No built-in action does that for a plugin's own panel, only Orca's
 * command line. It takes the plugin's key, whose publisher depends on where this copy was installed from.
 */
async function showPanel(): Promise<void> {
  const plugins: { pluginKey: string; status: string }[] = (await orcaCli(['plugin', 'list']))?.plugins ?? []
  const own = plugins.find(({ pluginKey, status }) => OWN_KEYS.includes(pluginKey) && status === 'running')
  if (!own || !(await orcaCli(['plugin', 'open', own.pluginKey, '--panel', PANEL_ID]))) {
    throw new Error('Orca did not show the Context Meter panel')
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  // One scan at a time: the panel and the status bar share each answer.
  let inflight: Promise<Answer> | null = null
  const read = () => {
    inflight ??= readAll().finally(() => {
      inflight = null
    })
    return inflight
  }
  const refreshStatus = async () => {
    // A setting Orca cannot read, or a value no language names, reads English.
    const language = languageOf(await orca.settings.get(LANGUAGE_SETTING).catch(() => null))
    const items = statusOf(await read(), language)
    for (let i = 0; i < STATUS_ITEMS; i += 1) {
      const item = items[i] ?? { visible: false }
      await orca.host.call('statusBar.update', { id: `agent-${i + 1}`, icon: 'gauge', ...item } as never)
    }
  }
  orca.commands.register(SHOW_COMMAND, showPanel)
  orca.panels.handle('meter.read', () => read() as never)
  // Orca keeps this worker running while the plugin is enabled, because it has a status bar item.
  setInterval(() => void refreshStatus().catch(() => {}), REFRESH_MS)
  orca.settings.onDidChange(({ key }) => {
    if (key === LANGUAGE_SETTING) void refreshStatus().catch(() => {})
  })
  void refreshStatus().catch(() => {})
}
