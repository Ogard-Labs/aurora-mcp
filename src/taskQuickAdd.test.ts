// Ported from Ogard-Labs/auroradocs packages/core/src/lib/taskQuickAdd.test.ts (main @ b0559e2).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { parseTaskQuickAdd, type QuickAddContext } from './taskQuickAdd.js'

/**
 * The quick-add grammar as a contract (#1145). Every accepted form is listed
 * here; anything not listed stays in the title.
 *
 * "Now" is Tuesday 2026-09-29, 12:00 in Oslo (10:00 UTC) unless a test says
 * otherwise.
 */
const NOW = new Date('2026-09-29T10:00:00Z')
const OSLO = 'Europe/Oslo'

const LISTS = [
  { id: 'list-home', name: 'Home renovation' },
  { id: 'list-work', name: 'Work' },
  { id: 'list-writing', name: 'Writing' },
]
const MEMBERS = [
  { userId: 'u-kari', name: 'Kari Nordmann', email: 'kari@example.com' },
  { userId: 'u-anna', name: 'Anna Berg', email: 'anna@example.com' },
  { userId: 'u-anders', name: 'Anders Lie', email: 'al@example.com' },
  { userId: 'u-me', name: 'Henrik', email: 'henrik@example.com' },
]
const STATUSES = [
  { id: 'Todo', labels: ['To do', 'Å gjøre'] },
  { id: 'In Progress', labels: ['Pågår'] },
  { id: 'Done', labels: ['Ferdig'] },
]

function en(input: string, extra: Partial<QuickAddContext> = {}) {
  return parseTaskQuickAdd(input, {
    now: NOW, timeZone: OSLO, locale: 'en', lists: LISTS, members: MEMBERS, statuses: STATUSES, currentUserId: 'u-me', ...extra,
  })
}
function nb(input: string, extra: Partial<QuickAddContext> = {}) {
  return en(input, { locale: 'nb', ...extra })
}

test('vendored quick-add records its auroradocs source path and commit', async () => {
  const source = await readFile(new URL('./taskQuickAdd.ts', import.meta.url), 'utf8')
  assert.match(source, /Ogard-Labs\/auroradocs packages\/core\/src\/lib\/taskQuickAdd\.ts \(main @ [0-9a-f]{7,40}\)/)
})

// ── Dates, English ────────────────────────────────────────────────────────────

test('en: relative days', () => {
  assert.deepEqual([en('Buy milk today').due_date, en('Buy milk today').title], ['2026-09-29', 'Buy milk'])
  assert.deepEqual([en('Buy milk tomorrow').due_date, en('Buy milk tomorrow').title], ['2026-09-30', 'Buy milk'])
  assert.equal(en('Buy milk tmrw').due_date, '2026-09-30')
  assert.equal(en('Plan the trip in 3 days').due_date, '2026-10-02')
  assert.equal(en('Plan the trip in 2 weeks').due_date, '2026-10-13')
  assert.equal(en('Plan the trip in a week').due_date, '2026-10-06')
})

test('en: weekdays are the next such day after today, "next" means next calendar week', () => {
  assert.equal(en('Call Ann fri').due_date, '2026-10-02')
  assert.equal(en('Call Ann on Friday').due_date, '2026-10-02')
  assert.equal(en('Call Ann on Friday').title, 'Call Ann')
  // Today is Tuesday: "tue" is a week from now, never today.
  assert.equal(en('Standup tue').due_date, '2026-10-06')
  assert.equal(en('Review next fri').due_date, '2026-10-09')
  assert.equal(en('Review next week').due_date, '2026-10-05')
  assert.equal(en('Review next week').title, 'Review')
  assert.equal(en('Brunch saturday').due_date, '2026-10-03')
})

test('en: explicit dates roll to next year once passed, invalid ones stay in the title', () => {
  assert.equal(en('Dentist oct 3').due_date, '2026-10-03')
  assert.equal(en('Dentist 3 October').due_date, '2026-10-03')
  assert.equal(en('Dentist on Oct 3rd').due_date, '2026-10-03')
  assert.equal(en('Dentist on Oct 3rd').title, 'Dentist')
  assert.equal(en('Taxes sep 1').due_date, '2027-09-01')
  assert.equal(en('Taxes 1 sep 2028').due_date, '2028-09-01')
  assert.equal(en('Launch 2026-12-24').due_date, '2026-12-24')
  const invalid = en('Party 31 feb')
  assert.equal(invalid.due_date, null)
  assert.equal(invalid.title, 'Party 31 feb')
})

test('en: times, alone and with a date', () => {
  assert.equal(en('Call Ann fri 3pm').due_date, '2026-10-02T15:00')
  assert.equal(en('Call Ann fri 3pm').title, 'Call Ann')
  assert.equal(en('Report today at 15:00').due_date, '2026-09-29T15:00')
  assert.equal(en('Report today at 15:00').title, 'Report')
  assert.equal(en('Lunch tomorrow 12:30 pm').due_date, '2026-09-30T12:30')
  assert.equal(en('Night job tomorrow 12am').due_date, '2026-09-30T00:00')
  assert.equal(en('Noon call tomorrow 12pm').due_date, '2026-09-30T12:00')
  // A time alone is today while it is still ahead (it is 12:00), otherwise tomorrow.
  assert.equal(en('Sync 13:30').due_date, '2026-09-29T13:30')
  assert.equal(en('Standup 9am').due_date, '2026-09-30T09:00')
  assert.equal(en('Standup 9am').title, 'Standup')
})

test('en: words that only look like dates stay in the title', () => {
  // "sat" and "sun" are ordinary words too often to be read as weekdays; the full names still are.
  for (const input of ['Buy fries', 'Sat down with the Sun team', 'Read chapter 3', 'May the best win', 'Wednesdays are for review']) {
    const result = en(input)
    assert.equal(result.due_date, null, input)
    assert.equal(result.title, input)
  }
  // Norwegian words are not read in English.
  assert.equal(en('Møte i morgen').due_date, null)
  assert.equal(en('Dentist 3 okt').due_date, null)
})

// ── Dates, Norwegian ──────────────────────────────────────────────────────────

test('nb: relative days', () => {
  assert.deepEqual([nb('Kjøp melk i dag').due_date, nb('Kjøp melk i dag').title], ['2026-09-29', 'Kjøp melk'])
  assert.equal(nb('Kjøp melk idag').due_date, '2026-09-29')
  assert.deepEqual([nb('Kjøp melk i morgen').due_date, nb('Kjøp melk i morgen').title], ['2026-09-30', 'Kjøp melk'])
  assert.equal(nb('Kjøp melk imorgen').due_date, '2026-09-30')
  assert.equal(nb('Kjøp melk i overmorgen').due_date, '2026-10-01')
  assert.equal(nb('Planlegg om 3 dager').due_date, '2026-10-02')
  assert.equal(nb('Planlegg om to uker').due_date, '2026-10-13')
})

test('nb: weekdays, "neste uke" and "neste fredag"', () => {
  assert.equal(nb('Ring Ola fredag').due_date, '2026-10-02')
  assert.equal(nb('Ring Ola på fredag').title, 'Ring Ola')
  assert.equal(nb('Ring Ola fre').due_date, '2026-10-02')
  assert.equal(nb('Ring Ola lørdag').due_date, '2026-10-03')
  assert.equal(nb('Gjennomgang neste uke').due_date, '2026-10-05')
  assert.equal(nb('Gjennomgang neste fredag').due_date, '2026-10-09')
})

test('nb: explicit dates and times', () => {
  assert.equal(nb('Tannlege 3 okt').due_date, '2026-10-03')
  assert.equal(nb('Tannlege 3. oktober').due_date, '2026-10-03')
  assert.equal(nb('Tannlege 3. oktober').title, 'Tannlege')
  assert.equal(nb('Skatt 1. sep').due_date, '2027-09-01')
  assert.equal(nb('Møte 3 okt 14.30').due_date, '2026-10-03T14:30')
  assert.equal(nb('Møte fredag kl 15').due_date, '2026-10-02T15:00')
  assert.equal(nb('Møte fredag kl. 9:15').due_date, '2026-10-02T09:15')
  assert.equal(nb('Møte fredag kl 15').title, 'Møte')
  assert.equal(nb('Møte 15:00').due_date, '2026-09-29T15:00')
})

test('nb: ambiguous short words are not weekdays', () => {
  // "man" (one) and "tor" (dares) are ordinary words, so only the long names count for Monday and Thursday.
  assert.equal(nb('Man må ringe banken').due_date, null)
  assert.equal(nb('Man må ringe banken').title, 'Man må ringe banken')
  assert.equal(nb('Hvem tor å spørre').due_date, null)
  assert.equal(nb('Ring mandag').due_date, '2026-10-05')
  assert.equal(nb('Ring torsdag').due_date, '2026-10-01')
  // English words are not read in Norwegian.
  assert.equal(nb('Ring tomorrow').due_date, null)
})

// ── Time zones ────────────────────────────────────────────────────────────────

test('"today" and "tomorrow" are counted in the given time zone', () => {
  const lateUtc = new Date('2026-09-29T23:30:00Z')
  // 01:30 on the 30th in Oslo, 19:30 on the 29th in New York.
  assert.equal(en('x tomorrow', { now: lateUtc, timeZone: OSLO }).due_date, '2026-10-01')
  assert.equal(en('x tomorrow', { now: lateUtc, timeZone: 'America/New_York' }).due_date, '2026-09-30')
  assert.equal(en('x today', { now: lateUtc, timeZone: 'America/New_York' }).due_date, '2026-09-29')
  // 20:00 is still ahead in New York (19:30); 1am has passed in Oslo (01:30), so it is tomorrow there.
  assert.equal(en('x 20:00', { now: lateUtc, timeZone: 'America/New_York' }).due_date, '2026-09-29T20:00')
  assert.equal(en('x 1am', { now: lateUtc, timeZone: OSLO }).due_date, '2026-10-01T01:00')
  // Weekdays follow the local day: it is already Wednesday in Oslo.
  assert.equal(en('x wed', { now: lateUtc, timeZone: OSLO }).due_date, '2026-10-07')
  assert.equal(en('x wed', { now: lateUtc, timeZone: 'America/New_York' }).due_date, '2026-09-30')
})

// ── Tags, assignees, priority, list, status ───────────────────────────────────

test('#tags: any number, deduplicated', () => {
  const result = en('Fix leak #home #plumbing-urgent #home')
  assert.deepEqual(result.labels, ['home', 'plumbing-urgent'])
  assert.equal(result.title, 'Fix leak')
  assert.deepEqual(nb('Vask #kjøkken').labels, ['kjøkken'])
  // Not a tag unless it starts a word.
  assert.deepEqual(en('See issue#12').labels, [])
})

test('@assignees: me, full or first name, email name, unique prefix; unknown and ambiguous stay', () => {
  assert.deepEqual(en('Review @me').assignees, ['u-me'])
  assert.deepEqual(nb('Review @meg').assignees, ['u-me'])
  assert.deepEqual(en('Review @kari').assignees, ['u-kari'])
  assert.deepEqual(en('Review @Kari Nordmann today').assignees, ['u-kari'])
  assert.equal(en('Review @Kari Nordmann today').title, 'Review')
  assert.deepEqual(en('Review @al').assignees, ['u-anders'])
  assert.deepEqual(en('Review @ann').assignees, ['u-anna'])
  assert.deepEqual(en('Review @kari @anna').assignees, ['u-kari', 'u-anna'])
  const ambiguous = en('Review @an')
  assert.deepEqual(ambiguous.assignees, [])
  assert.equal(ambiguous.title, 'Review @an')
  assert.equal(en('Review @nobody').title, 'Review @nobody')
  assert.deepEqual(en('Mail kari@example.com').assignees, [])
  assert.deepEqual(en('Review @me', { currentUserId: null }).assignees, [])
})

test('!priority: numbers (1 is most urgent), words in both languages', () => {
  assert.equal(en('Ship it !1').priority, 'Urgent')
  assert.equal(en('Ship it !p2').priority, 'High')
  assert.equal(en('Ship it !3').priority, 'Medium')
  assert.equal(en('Ship it !4').priority, 'Low')
  assert.equal(en('Ship it !high').priority, 'High')
  assert.equal(en('Ship it !urgent').priority, 'Urgent')
  assert.equal(nb('Send det !høy').priority, 'High')
  assert.equal(nb('Send det !lav').priority, 'Low')
  assert.equal(nb('Send det !haster').priority, 'Urgent')
  assert.equal(en('Ship it !1').title, 'Ship it')
  assert.equal(en('Ship it !9').priority, null)
  assert.equal(en('Ship it !9').title, 'Ship it !9')
  assert.equal(en('Wow!').priority, null)
})

test('/list: full name with spaces, joined or hyphenated, or a unique prefix', () => {
  assert.equal(en('Paint /Home renovation walls').task_list_id, 'list-home')
  assert.equal(en('Paint /Home renovation walls').title, 'Paint walls')
  assert.equal(en('Paint /home-renovation').task_list_id, 'list-home')
  assert.equal(en('Paint /homerenovation').task_list_id, 'list-home')
  assert.equal(en('Paint /home').task_list_id, 'list-home')
  assert.equal(en('Draft /work').task_list_id, 'list-work')
  // "w" is the start of two lists.
  assert.equal(en('Draft /w').task_list_id, null)
  assert.equal(en('Draft /w').title, 'Draft /w')
  assert.equal(en('Pros and/or cons').task_list_id, null)
  assert.equal(en('Pros and/or cons').title, 'Pros and/or cons')
})

test('*status: id or translated label, with or without spaces', () => {
  assert.equal(en('Refactor *in progress').status, 'In Progress')
  assert.equal(en('Refactor *inprogress').status, 'In Progress')
  assert.equal(en('Refactor *in-progress').title, 'Refactor')
  assert.equal(nb('Refaktorer *pågår').status, 'In Progress')
  assert.equal(nb('Refaktorer *ferdig').status, 'Done')
  assert.equal(en('Refactor *done').status, 'Done')
  assert.equal(en('Refactor *nope').status, null)
  assert.equal(en('Refactor *nope').title, 'Refactor *nope')
})

test('everything at once, in any order', () => {
  const result = en('!2 Call the plumber /home tomorrow 3pm @kari #leak *in progress')
  assert.equal(result.title, 'Call the plumber')
  assert.equal(result.due_date, '2026-09-30T15:00')
  assert.equal(result.priority, 'High')
  assert.equal(result.task_list_id, 'list-home')
  assert.deepEqual(result.assignees, ['u-kari'])
  assert.deepEqual(result.labels, ['leak'])
  assert.equal(result.status, 'In Progress')
  assert.deepEqual(result.tokens.map((token) => token.kind), ['priority', 'list', 'date', 'time', 'assignee', 'tag', 'status'])
})

// ── Tokens, removal, and never losing the title ───────────────────────────────

test('tokens report the text they came from and where it is', () => {
  const input = 'Call Ann fri 3pm #calls'
  const result = en(input)
  for (const token of result.tokens) assert.equal(input.slice(token.start, token.end), token.text)
  assert.deepEqual(result.tokens.map((token) => [token.kind, token.text]), [['date', 'fri'], ['time', '3pm'], ['tag', '#calls']])
})

test('only the first date, time, priority, list and status count; later ones stay in the title', () => {
  const result = en('Choose fri or mon !1 !4')
  assert.equal(result.due_date, '2026-10-02')
  assert.equal(result.priority, 'Urgent')
  assert.equal(result.title, 'Choose or mon !4')
})

test('a removed token is read as title text again', () => {
  const kept = en('Buy milk tomorrow #shop', { ignored: ['date:tomorrow'] })
  assert.equal(kept.due_date, null)
  assert.equal(kept.title, 'Buy milk tomorrow')
  assert.deepEqual(kept.labels, ['shop'])
  const noTag = en('Buy milk #shop', { ignored: new Set(['tag:#shop']) })
  assert.equal(noTag.title, 'Buy milk #shop')
  assert.deepEqual(noTag.labels, [])
})

test('the typed text is never lost', () => {
  // All tokens and no title: the typed text becomes the title rather than an empty one.
  const onlyTokens = en('tomorrow #shop')
  assert.equal(onlyTokens.title, 'tomorrow #shop')
  assert.equal(onlyTokens.due_date, '2026-09-30')
  assert.equal(en('   ').title, '')
  assert.equal(en('Plain title, nothing else').title, 'Plain title, nothing else')
})

test('without lists, members or statuses the sigils are plain text', () => {
  const result = parseTaskQuickAdd('Draft /work @kari *done', { now: NOW, timeZone: OSLO, locale: 'en' })
  assert.equal(result.title, 'Draft /work @kari *done')
  assert.equal(result.task_list_id, null)
  assert.deepEqual(result.assignees, [])
  assert.equal(result.status, null)
})
