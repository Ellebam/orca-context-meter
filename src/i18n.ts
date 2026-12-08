// The text the panel, the status bar and the worker's messages draw, in each panel language. Each dictionary is
// keyed by the English text, `{name}` marks a value, and a missing entry or an unknown language reads English.
// Tool names (Claude Code, Codex, Hermes, Antigravity), Orca, SSH and the plugin's name stay untranslated.

/** The `language` setting's values and the locale `Intl` formats their numbers with. */
const LOCALES = {
  en: 'en',
  de: 'de',
  it: 'it',
  fr: 'fr',
  es: 'es',
  pt: 'pt-BR',
  nl: 'nl',
  zh: 'zh-CN',
  // Latin digits keep counts and percentages beside workspace names readable in one script.
  ar: 'ar-u-nu-latn'
} as const

export type Language = keyof typeof LOCALES
export const LANGUAGE_SETTING = 'language'

/** Every text the code passes to `t`, the keys each language must have. */
export const ENGLISH = [
  'Refresh',
  'AGENT',
  'CONTEXT',
  'COMP.',
  'Reading sessions…',
  'No live agents',
  '{host}: unavailable, {reason}',
  '{host}: figures need SSH to {host} ({reason})',
  "{host}: Orca's live agents unknown, showing the last 24 hours",
  '{host}: incomplete scan',
  'not a host name',
  'ssh did not finish',
  'ssh exit {code}',
  'unexpected reader output',
  'unreadable reader output',
  'No agents',
  'Context Meter: no live agents',
  '{count} comp.'
] as const

export const TRANSLATIONS: Record<Exclude<Language, 'en'>, Record<string, string>> = {
  de: {
    Refresh: 'Aktualisieren',
    AGENT: 'AGENT',
    CONTEXT: 'KONTEXT',
    'COMP.': 'KOMP.',
    'Reading sessions…': 'Sitzungen werden gelesen…',
    'No live agents': 'Keine aktiven Agenten',
    '{host}: unavailable, {reason}': '{host}: nicht verfügbar, {reason}',
    '{host}: figures need SSH to {host} ({reason})': '{host}: Werte brauchen SSH zu {host} ({reason})',
    "{host}: Orca's live agents unknown, showing the last 24 hours":
      '{host}: aktive Agenten von Orca unbekannt, die letzten 24 Stunden werden angezeigt',
    '{host}: incomplete scan': '{host}: Suche unvollständig',
    'not a host name': 'kein Hostname',
    'ssh did not finish': 'ssh wurde nicht fertig',
    'ssh exit {code}': 'ssh endete mit Code {code}',
    'unexpected reader output': 'unerwartete Ausgabe des Lesers',
    'unreadable reader output': 'unlesbare Ausgabe des Lesers',
    'No agents': 'Keine Agenten',
    'Context Meter: no live agents': 'Context Meter: keine aktiven Agenten',
    '{count} comp.': '{count} Komp.'
  },
  it: {
    Refresh: 'Aggiorna',
    AGENT: 'AGENTE',
    CONTEXT: 'CONTESTO',
    'COMP.': 'COMP.',
    'Reading sessions…': 'Lettura delle sessioni…',
    'No live agents': 'Nessun agente attivo',
    '{host}: unavailable, {reason}': '{host}: non disponibile, {reason}',
    '{host}: figures need SSH to {host} ({reason})': '{host}: i valori richiedono SSH verso {host} ({reason})',
    "{host}: Orca's live agents unknown, showing the last 24 hours":
      '{host}: agenti attivi di Orca sconosciuti, mostrate le ultime 24 ore',
    '{host}: incomplete scan': '{host}: scansione incompleta',
    'not a host name': 'non è un nome host',
    'ssh did not finish': 'ssh non è terminato',
    'ssh exit {code}': 'ssh terminato con codice {code}',
    'unexpected reader output': 'output del lettore inatteso',
    'unreadable reader output': 'output del lettore illeggibile',
    'No agents': 'Nessun agente',
    'Context Meter: no live agents': 'Context Meter: nessun agente attivo',
    '{count} comp.': '{count} comp.'
  },
  fr: {
    Refresh: 'Actualiser',
    AGENT: 'AGENT',
    CONTEXT: 'CONTEXTE',
    'COMP.': 'COMP.',
    'Reading sessions…': 'Lecture des sessions…',
    'No live agents': 'Aucun agent actif',
    '{host}: unavailable, {reason}': '{host} : indisponible, {reason}',
    '{host}: figures need SSH to {host} ({reason})': '{host} : les valeurs nécessitent SSH vers {host} ({reason})',
    "{host}: Orca's live agents unknown, showing the last 24 hours":
      '{host} : agents actifs d’Orca inconnus, affichage des dernières 24 heures',
    '{host}: incomplete scan': '{host} : analyse incomplète',
    'not a host name': 'pas un nom d’hôte',
    'ssh did not finish': 'ssh ne s’est pas terminé',
    'ssh exit {code}': 'ssh terminé avec le code {code}',
    'unexpected reader output': 'sortie du lecteur inattendue',
    'unreadable reader output': 'sortie du lecteur illisible',
    'No agents': 'Aucun agent',
    'Context Meter: no live agents': 'Context Meter : aucun agent actif',
    '{count} comp.': '{count} comp.'
  },
  es: {
    Refresh: 'Actualizar',
    AGENT: 'AGENTE',
    CONTEXT: 'CONTEXTO',
    'COMP.': 'COMP.',
    'Reading sessions…': 'Leyendo sesiones…',
    'No live agents': 'Sin agentes activos',
    '{host}: unavailable, {reason}': '{host}: no disponible, {reason}',
    '{host}: figures need SSH to {host} ({reason})': '{host}: los datos necesitan SSH a {host} ({reason})',
    "{host}: Orca's live agents unknown, showing the last 24 hours":
      '{host}: agentes activos de Orca desconocidos, se muestran las últimas 24 horas',
    '{host}: incomplete scan': '{host}: escaneo incompleto',
    'not a host name': 'no es un nombre de host',
    'ssh did not finish': 'ssh no terminó',
    'ssh exit {code}': 'ssh terminó con código {code}',
    'unexpected reader output': 'salida inesperada del lector',
    'unreadable reader output': 'salida del lector ilegible',
    'No agents': 'Sin agentes',
    'Context Meter: no live agents': 'Context Meter: sin agentes activos',
    '{count} comp.': '{count} comp.'
  },
  pt: {
    Refresh: 'Atualizar',
    AGENT: 'AGENTE',
    CONTEXT: 'CONTEXTO',
    'COMP.': 'COMP.',
    'Reading sessions…': 'Lendo sessões…',
    'No live agents': 'Nenhum agente ativo',
    '{host}: unavailable, {reason}': '{host}: indisponível, {reason}',
    '{host}: figures need SSH to {host} ({reason})': '{host}: os valores precisam de SSH para {host} ({reason})',
    "{host}: Orca's live agents unknown, showing the last 24 hours":
      '{host}: agentes ativos do Orca desconhecidos, mostrando as últimas 24 horas',
    '{host}: incomplete scan': '{host}: varredura incompleta',
    'not a host name': 'não é um nome de host',
    'ssh did not finish': 'o ssh não terminou',
    'ssh exit {code}': 'ssh saiu com o código {code}',
    'unexpected reader output': 'saída inesperada do leitor',
    'unreadable reader output': 'saída ilegível do leitor',
    'No agents': 'Nenhum agente',
    'Context Meter: no live agents': 'Context Meter: nenhum agente ativo',
    '{count} comp.': '{count} comp.'
  },
  nl: {
    Refresh: 'Vernieuwen',
    AGENT: 'AGENT',
    CONTEXT: 'CONTEXT',
    'COMP.': 'COMP.',
    'Reading sessions…': 'Sessies worden gelezen…',
    'No live agents': 'Geen actieve agents',
    '{host}: unavailable, {reason}': '{host}: niet beschikbaar, {reason}',
    '{host}: figures need SSH to {host} ({reason})': '{host}: waarden vereisen SSH naar {host} ({reason})',
    "{host}: Orca's live agents unknown, showing the last 24 hours":
      '{host}: actieve agents van Orca onbekend, de laatste 24 uur worden getoond',
    '{host}: incomplete scan': '{host}: onvolledige scan',
    'not a host name': 'geen hostnaam',
    'ssh did not finish': 'ssh is niet klaar',
    'ssh exit {code}': 'ssh gestopt met code {code}',
    'unexpected reader output': 'onverwachte uitvoer van de lezer',
    'unreadable reader output': 'onleesbare uitvoer van de lezer',
    'No agents': 'Geen agents',
    'Context Meter: no live agents': 'Context Meter: geen actieve agents',
    '{count} comp.': '{count} comp.'
  },
  zh: {
    Refresh: '刷新',
    AGENT: '智能体',
    CONTEXT: '上下文',
    'COMP.': '压缩',
    'Reading sessions…': '正在读取会话…',
    'No live agents': '没有活动的智能体',
    '{host}: unavailable, {reason}': '{host}：无法获取，{reason}',
    '{host}: figures need SSH to {host} ({reason})': '{host}：数值需要通过 SSH 连接 {host}（{reason}）',
    "{host}: Orca's live agents unknown, showing the last 24 hours": '{host}：Orca 的活动智能体未知，显示最近 24 小时',
    '{host}: incomplete scan': '{host}：扫描不完整',
    'not a host name': '不是主机名',
    'ssh did not finish': 'ssh 未完成',
    'ssh exit {code}': 'ssh 退出，代码 {code}',
    'unexpected reader output': '读取器输出异常',
    'unreadable reader output': '读取器输出无法解析',
    'No agents': '无智能体',
    'Context Meter: no live agents': 'Context Meter：没有活动的智能体',
    '{count} comp.': '{count} 次压缩'
  },
  ar: {
    Refresh: 'تحديث',
    AGENT: 'الوكيل',
    CONTEXT: 'السياق',
    'COMP.': 'الضغط',
    'Reading sessions…': 'جارٍ قراءة الجلسات…',
    'No live agents': 'لا يوجد وكلاء نشطون',
    '{host}: unavailable, {reason}': '{host}: غير متاح، {reason}',
    '{host}: figures need SSH to {host} ({reason})': '{host}: تحتاج القيم إلى SSH إلى {host} ({reason})',
    "{host}: Orca's live agents unknown, showing the last 24 hours":
      '{host}: وكلاء Orca النشطون غير معروفين، تُعرض آخر 24 ساعة',
    '{host}: incomplete scan': '{host}: فحص غير مكتمل',
    'not a host name': 'ليس اسم مضيف',
    'ssh did not finish': 'لم ينتهِ ssh',
    'ssh exit {code}': 'انتهى ssh بالرمز {code}',
    'unexpected reader output': 'مخرجات غير متوقعة من القارئ',
    'unreadable reader output': 'مخرجات القارئ غير مقروءة',
    'No agents': 'لا يوجد وكلاء',
    'Context Meter: no live agents': 'Context Meter: لا يوجد وكلاء نشطون',
    '{count} comp.': 'مرات الضغط: {count}'
  }
}

/** The language a setting value names, English for anything else. */
export function languageOf(value: unknown): Language {
  return typeof value === 'string' && Object.hasOwn(LOCALES, value) ? (value as Language) : 'en'
}

/** `text` in `language` with its `{name}` values filled in, or in English when the dictionary lacks it. */
export function t(language: Language, text: string, values: Record<string, string | number> = {}): string {
  // Own keys only: a reason from another machine may be any string, `constructor` included.
  const dictionary = language === 'en' ? {} : TRANSLATIONS[language]
  const template = Object.hasOwn(dictionary, text) ? dictionary[text] : text
  return template.replace(/\{(\w+)\}/g, (marker, name: string) => (Object.hasOwn(values, name) ? String(values[name]) : marker))
}

/** A reason from src/reader.mjs in `language`. A reason it does not know stays as it came. */
export function reasonText(language: Language, reason: unknown): string {
  // A paired machine sends the reason as any JSON value, and an object's own `toString` can make String() throw.
  const text = ['string', 'number', 'boolean'].includes(typeof reason) ? String(reason) : ''
  const exit = /^ssh exit (\d+)$/.exec(text)
  return exit ? t(language, 'ssh exit {code}', { code: exit[1] }) : t(language, text)
}

/** A whole number without grouping, so `1000k` reads the same in every language. */
export function count(language: Language, value: number): string {
  return new Intl.NumberFormat(LOCALES[language], { useGrouping: false }).format(value)
}

/** A whole percent as the language writes it, such as `72%` or `72 %`. */
export function percent(language: Language, value: number): string {
  return new Intl.NumberFormat(LOCALES[language], { style: 'unit', unit: 'percent', useGrouping: false }).format(value)
}

export function isRightToLeft(language: Language): boolean {
  return language === 'ar'
}
