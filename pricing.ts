/**
 * DeepSeek pricing schedule, balance parsing and display helpers.
 *
 * DeepSeek peak hours are 01:00-04:00 and 06:00-10:00 UTC, Monday through
 * Friday, excluding Chinese public holidays. All other times are off-peak.
 * During peak hours DeepSeek charges 2x the off-peak rates.
 */

export type PricingPeriod = "peak" | "off-peak"

export type OffPeakReason = "weekend" | "holiday" | "outside-peak-hours"

export type BalanceInfo = {
  currency: string
  total: number
  granted: number
  toppedUp: number
}

export type Balance = {
  available: boolean
  infos: BalanceInfo[]
}

export type TokenRates = {
  cacheHit: number
  cacheMiss: number
  output: number
}

export type UsageTokens = {
  input: number
  output: number
  reasoning: number
  cache: {
    read: number
    write: number
  }
}

export type UsageMessage = {
  modelID: string
  timestamp: number
  tokens: UsageTokens
}

export type ConversationStats = {
  messages: number
  unpricedMessages: number
  tokens: {
    cacheHit: number
    cacheMiss: number
    output: number
    reasoning: number
  }
  offPeakCost: number
  peakCost: number
  actualCost: number
}

export type ConversationSessionUsage = {
  sessionID: string
  agent?: string
  title?: string
  isRoot: boolean
  messages: readonly UsageMessage[]
}

export type ConversationSessionStats = ConversationStats & {
  sessionID: string
  agent?: string
  title?: string
  isRoot: boolean
}

export type ConversationSummary = {
  overall: ConversationStats
  sessions: ConversationSessionStats[]
}

export type ModelPricing = {
  tier: "flash" | "pro"
  label: string
  peak: TokenRates
  offPeak: TokenRates
}

// USD per 1M tokens. Off-peak rates are half of peak rates.
const MODEL_PRICING: Record<ModelPricing["tier"], ModelPricing> = {
  flash: {
    tier: "flash",
    label: "Flash",
    peak: { cacheHit: 0.006, cacheMiss: 0.3, output: 1.2 },
    offPeak: { cacheHit: 0.003, cacheMiss: 0.15, output: 0.6 },
  },
  pro: {
    tier: "pro",
    label: "Pro",
    peak: { cacheHit: 0.044, cacheMiss: 1.32, output: 3.96 },
    offPeak: { cacheHit: 0.022, cacheMiss: 0.66, output: 1.98 },
  },
}

export function pricingForModel(modelID: string): ModelPricing | null {
  const id = modelID.trim().toLowerCase()
  if (id.includes("pro")) return MODEL_PRICING.pro
  if (id.includes("flash")) return MODEL_PRICING.flash
  return null
}

export function ratesForPeriod(pricing: ModelPricing, period: PricingPeriod): TokenRates {
  return period === "peak" ? pricing.peak : pricing.offPeak
}

const PEAK_WINDOWS_UTC_MINUTES: ReadonlyArray<readonly [number, number]> = [
  [60, 240], // 01:00-04:00 UTC
  [360, 600], // 06:00-10:00 UTC
]

// Official State Council holiday arrangements (holiday dates only; make-up
// workdays on weekends are ignored because DeepSeek's schedule is Mon-Fri UTC
// excluding holidays, and weekends remain off-peak).
// Update this table when the next year's arrangement is published (2028+ not
// yet published as of December 2026).
const CHINESE_PUBLIC_HOLIDAY_RANGES: ReadonlyArray<readonly [string, string]> = [
  // 2026
  ["2026-01-01", "2026-01-03"], // New Year
  ["2026-02-15", "2026-02-23"], // Spring Festival
  ["2026-04-04", "2026-04-06"], // Qingming
  ["2026-05-01", "2026-05-05"], // Labour Day
  ["2026-06-19", "2026-06-21"], // Dragon Boat
  ["2026-09-25", "2026-09-27"], // Mid-Autumn
  ["2026-10-01", "2026-10-07"], // National Day

  // 2027
  ["2027-01-01", "2027-01-03"], // New Year
  ["2027-02-05", "2027-02-13"], // Spring Festival
  ["2027-04-03", "2027-04-05"], // Qingming
  ["2027-05-01", "2027-05-05"], // Labour Day
  ["2027-06-09", "2027-06-09"], // Dragon Boat
  ["2027-09-15", "2027-09-15"], // Mid-Autumn
  ["2027-10-01", "2027-10-07"], // National Day
]

function parseDateKey(key: string): Date {
  const [year, month, day] = key.split("-").map(Number)
  return new Date(Date.UTC(year, month - 1, day))
}

function expandHolidayRanges(ranges: ReadonlyArray<readonly [string, string]>): ReadonlySet<string> {
  const days = new Set<string>()
  for (const [start, end] of ranges) {
    const cursor = parseDateKey(start)
    const last = parseDateKey(end)
    while (cursor <= last) {
      days.add(cursor.toISOString().slice(0, 10))
      cursor.setUTCDate(cursor.getUTCDate() + 1)
    }
  }
  return days
}

const CHINESE_PUBLIC_HOLIDAYS = expandHolidayRanges(CHINESE_PUBLIC_HOLIDAY_RANGES)

export function utcDateKey(date: Date): string {
  return date.toISOString().slice(0, 10)
}

export function isChinesePublicHoliday(date: Date): boolean {
  return CHINESE_PUBLIC_HOLIDAYS.has(utcDateKey(date))
}

export function isPeak(date: Date): boolean {
  const weekday = date.getUTCDay()
  if (weekday === 0 || weekday === 6) return false
  if (isChinesePublicHoliday(date)) return false

  const minutes = date.getUTCHours() * 60 + date.getUTCMinutes()
  return PEAK_WINDOWS_UTC_MINUTES.some(([start, end]) => minutes >= start && minutes < end)
}

export function pricingPeriod(date: Date): PricingPeriod {
  return isPeak(date) ? "peak" : "off-peak"
}

export function offPeakReason(date: Date): OffPeakReason | null {
  if (isPeak(date)) return null
  const weekday = date.getUTCDay()
  if (weekday === 0 || weekday === 6) return "weekend"
  if (isChinesePublicHoliday(date)) return "holiday"
  return "outside-peak-hours"
}

export function offPeakReasonLabel(reason: OffPeakReason | null): string {
  switch (reason) {
    case "weekend":
      return "weekend"
    case "holiday":
      return "Chinese public holiday"
    case "outside-peak-hours":
      return "outside peak hours"
    default:
      return ""
  }
}

/**
 * First instant after `date` at which the pricing period changes. The schedule
 * only changes on whole UTC hours, so scanning hourly boundaries is exact.
 */
export function nextTransition(date: Date): Date {
  const current = isPeak(date)
  const cursor = new Date(date.getTime())
  cursor.setUTCMinutes(0, 0, 0)
  cursor.setUTCHours(cursor.getUTCHours() + 1)

  // More than enough for the longest holiday/weekend gap.
  for (let i = 0; i < 24 * 370; i += 1) {
    if (isPeak(cursor) !== current) return cursor
    cursor.setUTCHours(cursor.getUTCHours() + 1)
  }
  throw new Error("Could not find next pricing transition")
}

export function formatDuration(ms: number): string {
  if (ms <= 0) return "now"
  const totalMinutes = Math.floor(ms / 60_000)
  if (totalMinutes < 1) return "<1m"

  const days = Math.floor(totalMinutes / 1440)
  const hours = Math.floor((totalMinutes % 1440) / 60)
  const minutes = totalMinutes % 60

  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`
  return `${minutes}m`
}

const UTC_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const
const UTC_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const

export function formatUtcMoment(date: Date): string {
  const weekday = UTC_WEEKDAYS[date.getUTCDay()]
  const month = UTC_MONTHS[date.getUTCMonth()]
  const day = String(date.getUTCDate()).padStart(2, "0")
  const hour = String(date.getUTCHours()).padStart(2, "0")
  const minute = String(date.getUTCMinutes()).padStart(2, "0")
  return `${weekday} ${month} ${day} ${hour}:${minute} UTC`
}

function toFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function parseBalanceResponse(input: unknown): Balance {
  if (!isRecord(input) || !Array.isArray(input.balance_infos)) {
    throw new Error("Unexpected balance response")
  }

  const infos: BalanceInfo[] = []
  for (const raw of input.balance_infos) {
    if (!isRecord(raw)) continue
    const currency = typeof raw.currency === "string" && raw.currency.trim() ? raw.currency.trim() : undefined
    const total = toFiniteNumber(raw.total_balance)
    const granted = toFiniteNumber(raw.granted_balance)
    const toppedUp = toFiniteNumber(raw.topped_up_balance)
    if (!currency || total === undefined || granted === undefined || toppedUp === undefined) continue
    infos.push({ currency, total, granted, toppedUp })
  }

  if (infos.length === 0) throw new Error("Unexpected balance response")
  return { available: input.is_available !== false, infos }
}

export function formatAmount(currency: string, amount: number): string {
  const digits = amount !== 0 && Math.abs(amount) < 0.01 ? 4 : 2
  const fixed = amount.toFixed(digits)
  if (currency === "USD") return `$${fixed}`
  if (currency === "CNY") return `¥${fixed}`
  return `${currency} ${fixed}`
}

export function formatBalanceCompact(infos: readonly BalanceInfo[]): string {
  if (infos.length === 0) return "—"
  return infos.map((info) => formatAmount(info.currency, info.total)).join(" · ")
}

export function deepSeekKeyFromCredentials(payload: unknown): string | undefined {
  const entries = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object" && Array.isArray((payload as { data?: unknown }).data)
      ? (payload as { data: unknown[] }).data
      : []

  let fallback: string | undefined
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue
    const record = entry as Record<string, unknown>
    if (record.integrationID !== "deepseek" || record.active === false) continue
    const value = record.value
    if (!value || typeof value !== "object") continue
    const credential = value as Record<string, unknown>
    if (credential.type !== "key" || typeof credential.key !== "string") continue
    const key = credential.key.trim()
    if (!key) continue
    if (record.active === true) return key
    if (!fallback) fallback = key
  }
  return fallback
}

export function formatUsdRate(amount: number): string {
  const fixed = amount.toFixed(4)
  const trimmed = fixed.replace(/0+$/, "").replace(/\.$/, "")
  const [whole, fraction = ""] = trimmed.split(".")
  return `$${whole}.${fraction.padEnd(2, "0")}`
}

export function costForTokens(tokens: UsageTokens, rates: TokenRates): number {
  return (
    tokens.input * rates.cacheMiss +
    (tokens.output + tokens.reasoning) * rates.output +
    tokens.cache.read * rates.cacheHit
  ) / 1_000_000
}

function emptyConversationStats(): ConversationStats {
  return {
    messages: 0,
    unpricedMessages: 0,
    tokens: { cacheHit: 0, cacheMiss: 0, output: 0, reasoning: 0 },
    offPeakCost: 0,
    peakCost: 0,
    actualCost: 0,
  }
}

function addConversationStats(target: ConversationStats, source: ConversationStats): void {
  target.messages += source.messages
  target.unpricedMessages += source.unpricedMessages
  target.tokens.cacheHit += source.tokens.cacheHit
  target.tokens.cacheMiss += source.tokens.cacheMiss
  target.tokens.output += source.tokens.output
  target.tokens.reasoning += source.tokens.reasoning
  target.offPeakCost += source.offPeakCost
  target.peakCost += source.peakCost
  target.actualCost += source.actualCost
}

export function summarizeConversation(messages: readonly UsageMessage[]): ConversationStats {
  const stats = emptyConversationStats()

  for (const message of messages) {
    const pricing = pricingForModel(message.modelID)
    if (!pricing) {
      stats.unpricedMessages += 1
      continue
    }

    stats.messages += 1
    stats.tokens.cacheMiss += message.tokens.input
    stats.tokens.cacheHit += message.tokens.cache.read
    stats.tokens.output += message.tokens.output
    stats.tokens.reasoning += message.tokens.reasoning

    const offPeak = costForTokens(message.tokens, pricing.offPeak)
    const peak = costForTokens(message.tokens, pricing.peak)
    stats.offPeakCost += offPeak
    stats.peakCost += peak
    const period = isPeak(new Date(message.timestamp)) ? "peak" : "off-peak"
    stats.actualCost += period === "peak" ? peak : offPeak
  }

  return stats
}

export function summarizeConversationSessions(
  sessions: readonly ConversationSessionUsage[],
): ConversationSummary {
  const overall = emptyConversationStats()
  const breakdown: ConversationSessionStats[] = []

  for (const session of sessions) {
    const stats = summarizeConversation(session.messages)
    addConversationStats(overall, stats)
    breakdown.push({
      ...stats,
      sessionID: session.sessionID,
      agent: session.agent,
      title: session.title,
      isRoot: session.isRoot,
    })
  }

  return { overall, sessions: breakdown }
}

function trimDecimal(value: number, digits: number): string {
  return value.toFixed(digits).replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1")
}

export function formatTokenCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0"
  if (value < 1000) return String(Math.round(value))
  if (value < 999_500) {
    const thousands = value / 1000
    return `${trimDecimal(thousands, thousands < 10 ? 2 : 1)}k`
  }
  return `${trimDecimal(value / 1_000_000, 2)}M`
}

export function formatUsdCost(amount: number): string {
  if (!Number.isFinite(amount)) return "$—"
  if (amount === 0) return "$0.00"
  if (Math.abs(amount) >= 1) return `$${amount.toFixed(2)}`
  if (Math.abs(amount) >= 0.0001) return `$${amount.toFixed(4)}`
  return "<$0.0001"
}
