// Vendored subset from Ogard-Labs/auroradocs packages/core/src/lib/timezone.ts (main @ b0559e2).
// Keep in step with that file: quick-add and daily notes must compute local dates like the app.

const ZONE_CACHE_LIMIT = 256
const MAX_TIME_ZONE_LENGTH = 64

function remember<T>(cache: Map<string, T>, key: string, value: T): T {
  if (cache.size >= ZONE_CACHE_LIMIT) cache.clear()
  cache.set(key, value)
  return value
}

const dateFormatterCache = new Map<string, Intl.DateTimeFormat>()
const normalizedTimeZoneCache = new Map<string, string | null>()

function getDateFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = dateFormatterCache.get(timeZone)
  if (cached) return cached
  return remember(dateFormatterCache, timeZone, new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }))
}

/**
 * The IANA zone name, trimmed, if this runtime knows it, or null.
 */
export function normalizeTimeZone(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_TIME_ZONE_LENGTH) return null
  const cached = normalizedTimeZoneCache.get(trimmed)
  if (cached !== undefined) return cached
  let known: string | null
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed }).format(new Date())
    known = trimmed
  } catch {
    known = null
  }
  return remember(normalizedTimeZoneCache, trimmed, known)
}

/**
 * Format an instant as `YYYY-MM-DD` in `timeZone`, or in the local time zone
 * when `timeZone` is null, undefined, or unknown.
 */
export function formatDateKey(date: Date, timeZone?: string | null): string {
  const normalized = normalizeTimeZone(timeZone)
  if (!normalized) {
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
  }

  const formatter = getDateFormatter(normalized)
  const parts = formatter.formatToParts(date)
  const year = parts.find((part) => part.type === 'year')?.value
  const month = parts.find((part) => part.type === 'month')?.value
  const day = parts.find((part) => part.type === 'day')?.value
  if (!year || !month || !day) return formatDateKey(date, null)
  return `${year}-${month}-${day}`
}

export function todayDateKey(timeZone?: string | null, now: Date = new Date()): string {
  return formatDateKey(now, timeZone)
}
