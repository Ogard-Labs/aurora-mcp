// Vendored from Ogard-Labs/auroradocs packages/core/src/lib/taskQuickAdd.ts (main @ b0559e2).
// Keep in step with that file: the MCP must parse quick-add task lines exactly like the app.

import { normalizeTimeZone } from './timezone.js'

/** Task priority values (auroradocs `packages/core/src/types/tasks.ts` @ b0559e2). */
export const TASK_PRIORITIES = ['Low', 'Medium', 'High', 'Urgent'] as const
export type TaskPriority = (typeof TASK_PRIORITIES)[number]

/**
 * Quick add: one line of text read into a task's fields (#1145).
 *
 *   Call the plumber tomorrow 3pm #leak @kari !2 /Home renovation *in progress
 *
 * Grammar (the full contract is enumerated in `taskQuickAdd.test.ts`):
 *
 * - Date, in the UI language only: `today`, `tomorrow`, weekdays (`fri`,
 *   `friday`, `on friday`), `next week`, `next friday`, `in 3 days`,
 *   `oct 3`, `3 October 2027`, ISO `2026-10-03`; Norwegian `i dag`,
 *   `i morgen`, `i overmorgen`, `fredag`, `på fredag`, `neste uke`,
 *   `neste fredag`, `om 3 dager`, `3. okt`. A weekday is the next such day
 *   after today (never today); `next <weekday>` is that day in the next
 *   calendar week (weeks start on Monday). An explicit date that has passed
 *   this year means next year.
 * - Time: `15:00`, `3pm`, `3:30 pm`, `at 15:00`; Norwegian also `14.30` and
 *   `kl 15`. A time with no date is today while still ahead, else tomorrow.
 * - `#tag`, `@assignee` (`@me`/`@meg`, a name, an email name, or a prefix
 *   only one member has), `!priority` (`!1` most urgent to `!4`, or a word in
 *   either language), `/list` and `*status` (a name with or without spaces,
 *   or a prefix only one has). A sigil counts only at the start of a word.
 * - One date, time, priority, list and status each: the first one wins and
 *   later ones stay in the title. Tags and assignees can repeat.
 *
 * Anything that does not resolve (an unknown member, an ambiguous prefix, an
 * impossible date) stays in the title, and so does any token the user removed
 * (`ignored`). If nothing but tokens was typed, the typed text is the title,
 * so what was typed is never lost.
 *
 * Pure: "now" and the time zone come in through the context.
 */

export type QuickAddLocale = 'en' | 'nb'
export type QuickAddTokenKind = 'date' | 'time' | 'tag' | 'assignee' | 'priority' | 'list' | 'status'

export type QuickAddToken = {
  kind: QuickAddTokenKind
  /** The typed text, exactly as it appears in the input. */
  text: string
  start: number
  end: number
  /** `YYYY-MM-DD`, `HH:mm`, a tag, a user id, a priority, a list id or a status id. */
  value: string
  /** Identifies the token for removal: `kind:text`, lower-cased. */
  key: string
}

export type QuickAddContext = {
  now: Date
  timeZone?: string | null
  locale: QuickAddLocale
  lists?: readonly { id: string; name: string }[]
  members?: readonly { userId: string; name: string | null; email: string }[]
  currentUserId?: string | null
  /** Status ids, each with the names it is shown under (translations). */
  statuses?: readonly { id: string; labels?: readonly string[] }[]
  /** Keys of tokens the user removed; their text stays in the title. */
  ignored?: ReadonlySet<string> | readonly string[]
}

export type QuickAddResult = {
  title: string
  tokens: QuickAddToken[]
  /** `YYYY-MM-DD`, or `YYYY-MM-DDTHH:mm` with a time, in the context's time zone. */
  due_date: string | null
  priority: TaskPriority | null
  labels: string[]
  assignees: string[]
  task_list_id: string | null
  status: string | null
}

export function quickAddTokenKey(kind: QuickAddTokenKind, text: string): string {
  return `${kind}:${text.toLowerCase()}`
}

// ── Calendar arithmetic on plain dates ────────────────────────────────────────

type Ymd = { y: number; m: number; d: number }

function localNow(now: Date, timeZone: string | null | undefined): Ymd & { minutes: number } {
  const zone = normalizeTimeZone(timeZone)
  if (!zone) {
    return { y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate(), minutes: now.getHours() * 60 + now.getMinutes() }
  }
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now)
  const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value ?? 0)
  return { y: part('year'), m: part('month'), d: part('day'), minutes: part('hour') * 60 + part('minute') }
}

function toUtc(date: Ymd): Date {
  return new Date(Date.UTC(date.y, date.m - 1, date.d))
}

function fromUtc(date: Date): Ymd {
  return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() }
}

function addDays(date: Ymd, days: number): Ymd {
  const next = toUtc(date)
  next.setUTCDate(next.getUTCDate() + days)
  return fromUtc(next)
}

/** 0 = Monday … 6 = Sunday. */
function weekdayIndex(date: Ymd): number {
  return (toUtc(date).getUTCDay() + 6) % 7
}

function isValidDate(date: Ymd): boolean {
  const check = fromUtc(toUtc(date))
  return check.y === date.y && check.m === date.m && check.d === date.d
}

function compareYmd(a: Ymd, b: Ymd): number {
  return (a.y - b.y) || (a.m - b.m) || (a.d - b.d)
}

function formatYmd(date: Ymd): string {
  return `${date.y}-${String(date.m).padStart(2, '0')}-${String(date.d).padStart(2, '0')}`
}

// ── Vocabulary ────────────────────────────────────────────────────────────────

/** Weekday words by index (0 = Monday). Short words that are also common words are left out. */
const WEEKDAYS: Record<QuickAddLocale, readonly (readonly string[])[]> = {
  en: [
    ['monday', 'mon'], ['tuesday', 'tues', 'tue'], ['wednesday', 'wed'], ['thursday', 'thurs', 'thur', 'thu'],
    ['friday', 'fri'], ['saturday'], ['sunday'],
  ],
  nb: [
    ['mandag'], ['tirsdag', 'tir'], ['onsdag', 'ons'], ['torsdag'], ['fredag', 'fre'], ['lørdag', 'lør'], ['søndag', 'søn'],
  ],
}

const MONTHS: Record<QuickAddLocale, readonly (readonly string[])[]> = {
  en: [
    ['january', 'jan'], ['february', 'feb'], ['march', 'mar'], ['april', 'apr'], ['may'], ['june', 'jun'],
    ['july', 'jul'], ['august', 'aug'], ['september', 'sept', 'sep'], ['october', 'oct'], ['november', 'nov'], ['december', 'dec'],
  ],
  nb: [
    ['januar', 'jan'], ['februar', 'feb'], ['mars', 'mar'], ['april', 'apr'], ['mai'], ['juni', 'jun'],
    ['juli', 'jul'], ['august', 'aug'], ['september', 'sept', 'sep'], ['oktober', 'okt'], ['november', 'nov'], ['desember', 'des'],
  ],
}

type Phrases = {
  today: string
  tomorrow: string
  dayAfterTomorrow: string | null
  nextWeek: string
  next: string
  on: string
  inCount: string
  day: string
  week: string
  counts: Record<string, number>
  at: string
}

const PHRASES: Record<QuickAddLocale, Phrases> = {
  en: {
    today: 'today|tod',
    tomorrow: 'tomorrow|tmrw|tmr',
    dayAfterTomorrow: null,
    nextWeek: 'next\\s+week',
    next: 'next',
    on: 'on',
    inCount: 'in',
    day: 'days?',
    week: 'weeks?',
    counts: { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5 },
    at: 'at',
  },
  nb: {
    today: 'i\\s+dag|idag',
    tomorrow: 'i\\s+morgen|imorgen',
    dayAfterTomorrow: 'i\\s+overmorgen|overmorgen',
    nextWeek: 'neste\\s+uke',
    next: 'neste',
    on: 'på',
    inCount: 'om',
    day: 'dager|dag',
    week: 'uker|uke',
    counts: { en: 1, ett: 1, én: 1, to: 2, tre: 3, fire: 4, fem: 5 },
    at: 'kl\\.?',
  },
}

const PRIORITY_WORDS: Record<string, TaskPriority> = {
  '1': 'Urgent', p1: 'Urgent', urgent: 'Urgent', haster: 'Urgent', kritisk: 'Urgent',
  '2': 'High', p2: 'High', high: 'High', høy: 'High', hoy: 'High',
  '3': 'Medium', p3: 'Medium', medium: 'Medium', med: 'Medium', middels: 'Medium',
  '4': 'Low', p4: 'Low', low: 'Low', lav: 'Low',
}

// A word boundary that knows about letters outside ASCII (ø, å, é).
const B = '(?<![\\p{L}\\p{N}])'
const E = '(?![\\p{L}\\p{N}])'

function alt(words: readonly string[]): string {
  return [...words].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|')
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// ── Candidates ────────────────────────────────────────────────────────────────

type Candidate = Omit<QuickAddToken, 'key'>

function allMatches(input: string, pattern: string, onMatch: (match: RegExpExecArray) => Candidate | null, out: Candidate[]) {
  const regex = new RegExp(pattern, 'giu')
  let match: RegExpExecArray | null
  while ((match = regex.exec(input))) {
    const candidate = onMatch(match)
    if (candidate) out.push(candidate)
    if (match[0].length === 0) regex.lastIndex += 1
  }
}

function dateCandidates(input: string, locale: QuickAddLocale, today: Ymd): Candidate[] {
  const p = PHRASES[locale]
  const out: Candidate[] = []
  const found = (match: RegExpExecArray, date: Ymd | null): Candidate | null => (
    date && isValidDate(date)
      ? { kind: 'date', text: match[0], start: match.index, end: match.index + match[0].length, value: formatYmd(date) }
      : null
  )
  const relative: Array<[string | null, number]> = [[p.today, 0], [p.tomorrow, 1], [p.dayAfterTomorrow, 2]]
  for (const [words, days] of relative) {
    if (words) allMatches(input, `${B}(?:${words})${E}`, (match) => found(match, addDays(today, days)), out)
  }
  // Next week: the Monday of the next calendar week.
  allMatches(input, `${B}(?:${p.nextWeek})${E}`, (match) => found(match, addDays(today, 7 - weekdayIndex(today))), out)

  const weekdayWords = WEEKDAYS[locale].flat()
  allMatches(input, `${B}(?:(${p.next})\\s+|${p.on}\\s+)?(${alt(weekdayWords)})${E}`, (match) => {
    const target = WEEKDAYS[locale].findIndex((words) => words.includes(match[2].toLowerCase()))
    const current = weekdayIndex(today)
    const days = match[1]
      ? 7 - current + target
      : ((target - current + 7) % 7) || 7
    return found(match, addDays(today, days))
  }, out)

  const countWords = Object.keys(p.counts)
  allMatches(input, `${B}${p.inCount}\\s+(\\d{1,3}|${alt(countWords)})\\s+(${p.day}|${p.week})${E}`, (match) => {
    const count = /^\d+$/.test(match[1]) ? Number(match[1]) : p.counts[match[1].toLowerCase()]
    const isWeek = new RegExp(`^(?:${p.week})$`, 'iu').test(match[2])
    return found(match, addDays(today, count * (isWeek ? 7 : 1)))
  }, out)

  const monthPattern = `(${alt(MONTHS[locale].flat())})`
  const monthIndex = (word: string) => MONTHS[locale].findIndex((words) => words.includes(word.toLowerCase())) + 1
  const explicit = (day: string, month: string, year: string | undefined): Ymd | null => {
    const date = { y: year ? Number(year) : today.y, m: monthIndex(month), d: Number(day) }
    if (!isValidDate(date)) return null
    if (!year && compareYmd(date, today) < 0) date.y += 1
    return isValidDate(date) ? date : null
  }
  const onPrefix = `(?:${p.on}\\s+)?`
  // 3 okt, 3. oktober, 3rd October, 3 Oct 2027
  allMatches(input, `${B}${onPrefix}(\\d{1,2})(?:\\.|st|nd|rd|th)?\\s*${monthPattern}\\.?(?:\\s+(\\d{4}))?${E}`, (match) => (
    found(match, explicit(match[1], match[2], match[3]))
  ), out)
  if (locale === 'en') {
    // Oct 3, October 3rd, Oct 3 2027
    allMatches(input, `${B}${onPrefix}${monthPattern}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?${E}`, (match) => (
      found(match, explicit(match[2], match[1], match[3]))
    ), out)
  }
  allMatches(input, `${B}${onPrefix}(\\d{4})-(\\d{2})-(\\d{2})${E}`, (match) => (
    found(match, { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) })
  ), out)
  return out
}

function timeCandidates(input: string, locale: QuickAddLocale): Candidate[] {
  const p = PHRASES[locale]
  const out: Candidate[] = []
  const found = (match: RegExpExecArray, hours: number, minutes: number): Candidate | null => (
    hours <= 23 && minutes <= 59
      ? {
        kind: 'time', text: match[0], start: match.index, end: match.index + match[0].length,
        value: `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`,
      }
      : null
  )
  const at = `(?:${p.at}\\s*)?`
  // 3pm, 3:30 pm, 12am
  allMatches(input, `${B}${at}(\\d{1,2})(?:[:.](\\d{2}))?\\s?([ap])\\.?m\\.?${E}`, (match) => {
    const hour = Number(match[1])
    if (hour < 1 || hour > 12) return null
    const pm = match[3].toLowerCase() === 'p'
    return found(match, (hour % 12) + (pm ? 12 : 0), Number(match[2] ?? 0))
  }, out)
  // 15:00, and in Norwegian 14.30
  const separator = locale === 'nb' ? '[:.]' : ':'
  allMatches(input, `${B}${at}(\\d{1,2})${separator}(\\d{2})${E}(?![:.]\\d)`, (match) => (
    found(match, Number(match[1]), Number(match[2]))
  ), out)
  // kl 15
  if (locale === 'nb') {
    allMatches(input, `${B}${p.at}\\s*(\\d{1,2})${E}(?![:.]\\d)`, (match) => found(match, Number(match[1]), 0), out)
  }
  return out
}

/** A name as a pattern that also accepts its words joined or hyphenated. */
function namePattern(name: string): string | null {
  const words = name.trim().split(/[\s_-]+/u).filter(Boolean).map(escapeRegExp)
  return words.length ? words.join('[\\s_-]?') : null
}

function compact(text: string): string {
  return text.toLowerCase().replace(/[\s_-]+/gu, '')
}

type Named = { id: string; names: readonly string[] }

/**
 * After a sigil: the longest full name that matches, else a single word that
 * is a whole name or the start of exactly one entry's name.
 */
function matchNamed(rest: string, entries: readonly Named[]): { id: string; length: number } | null {
  let best: { id: string; length: number } | null = null
  for (const entry of entries) {
    for (const name of entry.names) {
      const pattern = namePattern(name)
      if (!pattern) continue
      const match = new RegExp(`^(?:${pattern})${E}`, 'iu').exec(rest)
      if (match && (!best || match[0].length > best.length)) best = { id: entry.id, length: match[0].length }
    }
  }
  if (best) return best
  const word = /^[\p{L}\p{N}_-]+/u.exec(rest)?.[0]
  if (!word || word.length < 2) return null
  const typed = compact(word)
  const exact = entries.filter((entry) => entry.names.some((name) => compact(name) === typed))
  const prefixed = entries.filter((entry) => entry.names.some((name) => compact(name).startsWith(typed)))
  const hits = exact.length ? exact : prefixed
  const ids = new Set(hits.map((entry) => entry.id))
  return ids.size === 1 ? { id: hits[0].id, length: word.length } : null
}

function sigilCandidates(input: string, context: QuickAddContext): Candidate[] {
  const out: Candidate[] = []
  const lists: Named[] = (context.lists ?? []).map((list) => ({ id: list.id, names: [list.name] }))
  const statuses: Named[] = (context.statuses ?? []).map((status) => ({ id: status.id, names: [status.id, ...(status.labels ?? [])] }))
  const members: Named[] = (context.members ?? []).map((member) => {
    const fullName = member.name?.trim() ?? ''
    const names = [fullName, fullName.split(/\s+/u)[0] ?? '', member.email.split('@')[0] ?? ''].filter(Boolean)
    return { id: member.userId, names }
  })
  const regex = /(?<!\S)([#@!/*])/gu
  let match: RegExpExecArray | null
  while ((match = regex.exec(input))) {
    const start = match.index
    const rest = input.slice(start + 1)
    const sigil = match[1]
    const token = (kind: QuickAddTokenKind, length: number, value: string) => {
      out.push({ kind, text: input.slice(start, start + 1 + length), start, end: start + 1 + length, value })
    }
    if (sigil === '#') {
      const tag = /^[\p{L}\p{N}_-]*[\p{L}\p{N}_]/u.exec(rest)?.[0]
      if (tag) token('tag', tag.length, tag)
    } else if (sigil === '!') {
      const word = /^[\p{L}\p{N}]+/u.exec(rest)?.[0]
      const priority = word ? PRIORITY_WORDS[word.toLowerCase()] : undefined
      if (word && priority && new RegExp(`^${escapeRegExp(word)}${E}`, 'u').test(rest)) token('priority', word.length, priority)
    } else if (sigil === '@') {
      const me = /^(me|meg)(?![\p{L}\p{N}_-])/iu.exec(rest)
      if (me && context.currentUserId) token('assignee', me[0].length, context.currentUserId)
      else if (!me) {
        const hit = matchNamed(rest, members)
        if (hit) token('assignee', hit.length, hit.id)
      }
    } else if (sigil === '/') {
      const hit = matchNamed(rest, lists)
      if (hit) token('list', hit.length, hit.id)
    } else if (sigil === '*') {
      const hit = matchNamed(rest, statuses)
      if (hit) token('status', hit.length, hit.id)
    }
  }
  return out
}

// ── Parse ─────────────────────────────────────────────────────────────────────

const SINGLE_KINDS = new Set<QuickAddTokenKind>(['date', 'time', 'priority', 'list', 'status'])

export function parseTaskQuickAdd(input: string, context: QuickAddContext): QuickAddResult {
  const now = localNow(context.now, context.timeZone)
  const today: Ymd = { y: now.y, m: now.m, d: now.d }
  const ignored = new Set(context.ignored ?? [])

  // Sigils first, so a date word inside a list or member name belongs to that name.
  const candidates = [
    ...sigilCandidates(input, context),
    ...dateCandidates(input, context.locale, today),
    ...timeCandidates(input, context.locale),
  ]
  const taken: QuickAddToken[] = []
  const seenKinds = new Set<QuickAddTokenKind>()
  for (const candidate of candidates) {
    const key = quickAddTokenKey(candidate.kind, candidate.text)
    if (ignored.has(key)) continue
    if (taken.some((token) => candidate.start < token.end && token.start < candidate.end)) continue
    taken.push({ ...candidate, key })
  }
  taken.sort((a, b) => a.start - b.start)
  // The first of each single-valued kind counts; later ones go back to the title.
  const tokens = taken.filter((token) => {
    if (!SINGLE_KINDS.has(token.kind)) return true
    if (seenKinds.has(token.kind)) return false
    seenKinds.add(token.kind)
    return true
  })

  let title = ''
  let cursor = 0
  for (const token of tokens) {
    title += `${input.slice(cursor, token.start)} `
    cursor = token.end
  }
  title = (title + input.slice(cursor)).replace(/\s+/gu, ' ').trim().replace(/^[,;]\s*|\s*[,;]$/gu, '')
  if (!title) title = input.replace(/\s+/gu, ' ').trim()

  const first = (kind: QuickAddTokenKind) => tokens.find((token) => token.kind === kind)?.value ?? null
  const all = (kind: QuickAddTokenKind) => Array.from(new Set(tokens.filter((token) => token.kind === kind).map((token) => token.value)))

  const date = first('date')
  const time = first('time')
  let due: string | null = date
  if (time) {
    const [hours, minutes] = time.split(':').map(Number)
    const day = date ?? formatYmd(hours * 60 + minutes > now.minutes ? today : addDays(today, 1))
    due = `${day}T${time}`
  }

  return {
    title,
    tokens,
    due_date: due,
    priority: first('priority') as TaskPriority | null,
    labels: all('tag'),
    assignees: all('assignee'),
    task_list_id: first('list'),
    status: first('status'),
  }
}
