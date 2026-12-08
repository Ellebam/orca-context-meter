// One row per live agent, fullest context first. Orca strips the types and compiles the JSX when it loads.
import {
  atom,
  Box,
  Button,
  Heading,
  Image,
  plugin,
  read,
  Row,
  Separator,
  set,
  settings,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import { count, isRightToLeft, LANGUAGE_SETTING, languageOf, reasonText, t, type Language } from './i18n'
import { contextText, fullestFirst, shortName } from './rank'

const REFRESH_MS = 60000
// Fixed widths keep the numbers in columns down the list.
const CONTEXT_WIDTH = 96
const COMPACTIONS_WIDTH = 44
const LOGO_SIZE = 16

type Answer = Awaited<ReturnType<typeof plugin.request<'meter.read'>>>
const answer = atom<Answer | null>(null)
const failure = atom<string | null>(null)
const language = atom<Language>('en')

async function refresh(): Promise<void> {
  try {
    set(answer, await plugin.request('meter.read'))
    set(failure, null)
  } catch (error) {
    set(failure, error instanceof Error ? error.message : String(error))
  }
}

/** A setting Orca cannot read, or a value no language names, reads English. */
async function readLanguage(): Promise<void> {
  set(language, languageOf(await settings.get(LANGUAGE_SETTING).catch(() => null)))
}

export function setup(ctx: PanelContext): void {
  const timer = setInterval(() => void refresh(), REFRESH_MS)
  ctx.subscriptions.push({ dispose: () => clearInterval(timer) })
  ctx.subscriptions.push(
    settings.onDidChange(({ key }) => {
      if (key === LANGUAGE_SETTING) void readLanguage()
    })
  )
  void readLanguage()
  void refresh()
}

const LOGO: Record<string, { src: string; alt: string }> = {
  claude: { src: 'images/claude.png', alt: 'Claude Code' },
  codex: { src: 'images/openai.png', alt: 'Codex' },
  // Hermes has no published mark: the plugin's own gauge, so the row still reads at 16px.
  hermes: { src: 'images/icon.png', alt: 'Hermes' },
  antigravity: { src: 'images/icon.png', alt: 'Antigravity' }
}

/**
 * Orca's components take no `dir`, so a right-to-left language mirrors the columns itself, and `say` wraps its
 * text in a right-to-left isolate (U+2067 to U+2069): a sentence then reads from the right, while host names,
 * workspace names and numbers inside it stay left to right.
 */
function say(lang: Language, text: string): string {
  return isRightToLeft(lang) ? `\u2067${text}\u2069` : text
}

/** A value inside a sentence keeps its own direction (U+2068 to U+2069), so `10-build` never reads `build-10`. */
function part(lang: Language, value: string): string {
  return isRightToLeft(lang) ? `\u2068${value}\u2069` : value
}

/** A line of text, at the right edge in a right-to-left language. */
function Aligned(props: { lang: Language; children: unknown }) {
  return isRightToLeft(props.lang) ? (
    <Box direction="row" justify="end">
      {props.children}
    </Box>
  ) : (
    props.children
  )
}

function Line(props: { lang: Language; logo: unknown; name: unknown; context: unknown; compactions: unknown }) {
  const rtl = isRightToLeft(props.lang)
  const end = rtl ? 'start' : 'end'
  const cells = [
    props.logo,
    rtl ? (
      <Box grow shrink minWidth={0} direction="row" justify="end">
        {props.name}
      </Box>
    ) : (
      <Box grow shrink minWidth={0}>
        {props.name}
      </Box>
    ),
    <Box width={CONTEXT_WIDTH} shrink={false} justify={end} direction="row">
      {props.context}
    </Box>,
    <Box width={COMPACTIONS_WIDTH} shrink={false} justify={end} direction="row">
      {props.compactions}
    </Box>
  ]
  return (
    <Box direction="row" align="center" gap="sm">
      {rtl ? cells.reverse() : cells}
    </Box>
  )
}

export default function Panel() {
  const value = read(answer)
  const error = read(failure)
  const lang = read(language)
  const heading = <Heading>Context Meter</Heading>
  const refreshButton = (
    <Button variant="ghost" onPress={refresh}>
      {say(lang, t(lang, 'Refresh'))}
    </Button>
  )
  const hosts = value?.hosts ?? []
  const rows = hosts.flatMap((host) => host.sessions.map((s) => ({ host: host.host, s })))
  rows.sort((a, b) => fullestFirst(a.s, b.s))
  return (
    <Stack gap="sm">
      <Row justify="between">{isRightToLeft(lang) ? [refreshButton, heading] : [heading, refreshButton]}</Row>
      {error ? <Text tone="danger">{error}</Text> : null}
      {hosts
        .filter((host) => !host.available || host.complete === false || host.live === false || host.figures === false)
        .map((host) => (
          <Aligned lang={lang}>
            <Text tone="warning" size="sm">
              {say(
                lang,
                !host.available
                  ? t(lang, '{host}: unavailable, {reason}', { host: part(lang, host.host), reason: part(lang, reasonText(lang, host.reason)) })
                  : host.figures === false
                    ? t(lang, '{host}: figures need SSH to {host} ({reason})', { host: part(lang, host.host), reason: part(lang, reasonText(lang, host.reason)) })
                    : host.live === false
                      ? t(lang, "{host}: Orca's live agents unknown, showing the last 24 hours", { host: part(lang, host.host) })
                      : t(lang, '{host}: incomplete scan', { host: part(lang, host.host) })
              )}
            </Text>
          </Aligned>
        ))}
      <Line
        lang={lang}
        logo={<Box width={LOGO_SIZE} shrink={false} />}
        name={<Text size="xs" muted>{say(lang, t(lang, 'AGENT'))}</Text>}
        context={<Text size="xs" muted>{say(lang, t(lang, 'CONTEXT'))}</Text>}
        compactions={<Text size="xs" muted>{say(lang, t(lang, 'COMP.'))}</Text>}
      />
      <Separator />
      {value === null && error === null ? (
        <Aligned lang={lang}>
          <Text muted>{say(lang, t(lang, 'Reading sessions…'))}</Text>
        </Aligned>
      ) : null}
      {value !== null && rows.length === 0 ? (
        <Aligned lang={lang}>
          <Text muted>{say(lang, t(lang, 'No live agents'))}</Text>
        </Aligned>
      ) : null}
      {rows.map(({ host, s }) => (
        <Line
          lang={lang}
          logo={
            <Box width={LOGO_SIZE} height={LOGO_SIZE} shrink={false}>
              <Image src={LOGO[s.client]?.src ?? 'images/icon.png'} alt={LOGO[s.client]?.alt ?? s.client} size="full" fit="contain" />
            </Box>
          }
          name={
            <Text truncate>
              {shortName(s)}
              {host === 'local' ? null : <Text muted> · {host}</Text>}
            </Text>
          }
          context={<Text>{contextText(s, lang)}</Text>}
          compactions={<Text muted={s.compactions.count === 0}>{count(lang, s.compactions.count)}</Text>}
        />
      ))}
    </Stack>
  )
}
