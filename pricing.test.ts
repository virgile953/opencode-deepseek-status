import { describe, expect, test } from "bun:test"
import {
  costForTokens,
  deepSeekKeyFromCredentials,
  formatAmount,
  formatBalanceCompact,
  formatDuration,
  formatTokenCount,
  formatUsdCost,
  formatUsdRate,
  formatUtcMoment,
  isChinesePublicHoliday,
  isPeak,
  nextTransition,
  offPeakReason,
  parseBalanceResponse,
  pricingForModel,
  pricingPeriod,
  ratesForPeriod,
  summarizeConversation,
  summarizeConversationSessions,
  type UsageMessage,
  type UsageTokens,
} from "./pricing.ts"

function utc(year: number, month: number, day: number, hour = 0, minute = 0, second = 0) {
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second))
}

describe("DeepSeek peak schedule", () => {
  test("Monday peak windows are [01:00,04:00) and [06:00,10:00) UTC", () => {
    expect(isPeak(utc(2026, 12, 21, 0, 59, 59))).toBe(false)
    expect(isPeak(utc(2026, 12, 21, 1, 0, 0))).toBe(true)
    expect(isPeak(utc(2026, 12, 21, 3, 59, 59))).toBe(true)
    expect(isPeak(utc(2026, 12, 21, 4, 0, 0))).toBe(false)
    expect(isPeak(utc(2026, 12, 21, 5, 59, 59))).toBe(false)
    expect(isPeak(utc(2026, 12, 21, 6, 0, 0))).toBe(true)
    expect(isPeak(utc(2026, 12, 21, 9, 59, 59))).toBe(true)
    expect(isPeak(utc(2026, 12, 21, 10, 0, 0))).toBe(false)
  })

  test("weekends are off-peak all day", () => {
    expect(isPeak(utc(2026, 12, 19, 2, 0))).toBe(false)
    expect(isPeak(utc(2026, 12, 20, 7, 0))).toBe(false)
    expect(pricingPeriod(utc(2026, 12, 20, 7, 0))).toBe("off-peak")
  })

  test("Chinese public holidays are off-peak in full, including 2027 one-day holidays", () => {
    expect(isChinesePublicHoliday(utc(2026, 10, 1))).toBe(true)
    expect(isPeak(utc(2026, 10, 1, 2, 0))).toBe(false)
    expect(isPeak(utc(2026, 10, 8, 2, 0))).toBe(true)

    expect(isPeak(utc(2026, 2, 23, 2, 0))).toBe(false)
    expect(isPeak(utc(2026, 2, 24, 2, 0))).toBe(true)

    expect(isPeak(utc(2027, 6, 9, 2, 0))).toBe(false)
    expect(isPeak(utc(2027, 6, 10, 2, 0))).toBe(true)
    expect(isPeak(utc(2027, 9, 15, 2, 0))).toBe(false)
    expect(isPeak(utc(2027, 9, 16, 2, 0))).toBe(true)

    expect(isPeak(utc(2027, 2, 5, 2, 0))).toBe(false)
    expect(isPeak(utc(2027, 2, 15, 2, 0))).toBe(true)
    expect(isPeak(utc(2027, 1, 1, 2, 0))).toBe(false)
    expect(isPeak(utc(2027, 1, 4, 2, 0))).toBe(true)
  })

  test("weekend make-up workdays remain off-peak", () => {
    expect(isPeak(utc(2026, 2, 14, 2, 0))).toBe(false)
    expect(isPeak(utc(2026, 9, 20, 2, 0))).toBe(false)
    expect(isPeak(utc(2026, 10, 10, 2, 0))).toBe(false)
  })

  test("off-peak reason distinguishes weekends, holidays and outside hours", () => {
    expect(offPeakReason(utc(2026, 12, 21, 2, 0))).toBeNull()
    expect(offPeakReason(utc(2026, 12, 19, 2, 0))).toBe("weekend")
    expect(offPeakReason(utc(2026, 10, 1, 2, 0))).toBe("holiday")
    expect(offPeakReason(utc(2026, 12, 21, 5, 0))).toBe("outside-peak-hours")
  })

  test("next transition lands on the correct UTC hour", () => {
    expect(nextTransition(utc(2026, 12, 21, 0, 30)).toISOString()).toBe("2026-12-21T01:00:00.000Z")
    expect(nextTransition(utc(2026, 12, 21, 1, 30)).toISOString()).toBe("2026-12-21T04:00:00.000Z")
    expect(nextTransition(utc(2026, 12, 21, 4, 30)).toISOString()).toBe("2026-12-21T06:00:00.000Z")
    expect(nextTransition(utc(2026, 12, 21, 9, 59, 59)).toISOString()).toBe("2026-12-21T10:00:00.000Z")
    expect(nextTransition(utc(2026, 12, 18, 9, 0)).toISOString()).toBe("2026-12-18T10:00:00.000Z")
  })

  test("next transition skips weekends and holidays", () => {
    expect(nextTransition(utc(2026, 12, 18, 10, 0)).toISOString()).toBe("2026-12-21T01:00:00.000Z")
    expect(nextTransition(utc(2026, 9, 30, 10, 0)).toISOString()).toBe("2026-10-08T01:00:00.000Z")
    expect(nextTransition(utc(2026, 10, 2, 2, 0)).toISOString()).toBe("2026-10-08T01:00:00.000Z")
  })
})

describe("formatting", () => {
  test("formats durations compactly", () => {
    expect(formatDuration(0)).toBe("now")
    expect(formatDuration(30_000)).toBe("<1m")
    expect(formatDuration(60_000)).toBe("1m")
    expect(formatDuration(90_000)).toBe("1m")
    expect(formatDuration(3_600_000)).toBe("1h")
    expect(formatDuration(3_660_000)).toBe("1h 1m")
    expect(formatDuration(86_400_000)).toBe("1d")
    expect(formatDuration(90_000_000)).toBe("1d 1h")
  })

  test("formats UTC transition moments", () => {
    expect(formatUtcMoment(new Date("2026-12-21T10:00:00Z"))).toBe("Mon Dec 21 10:00 UTC")
    expect(formatUtcMoment(new Date("2027-02-05T06:00:00Z"))).toBe("Fri Feb 05 06:00 UTC")
  })
})

describe("model pricing", () => {
  test("maps active DeepSeek models and legacy aliases", () => {
    expect(pricingForModel("deepseek-flash")?.tier).toBe("flash")
    expect(pricingForModel("deepseek-v4-flash")?.tier).toBe("flash")
    expect(pricingForModel("deepseek-v4-flash-vision-exp")?.tier).toBe("flash")
    expect(pricingForModel("deepseek-v4-pro")?.tier).toBe("pro")
    expect(pricingForModel("deepseek-unknown")).toBeNull()
  })

  test("exposes peak and off-peak rates per 1M tokens", () => {
    const flash = pricingForModel("deepseek-flash")
    const pro = pricingForModel("deepseek-v4-pro")
    expect(flash?.offPeak).toEqual({ cacheHit: 0.003, cacheMiss: 0.15, output: 0.6 })
    expect(flash?.peak).toEqual({ cacheHit: 0.006, cacheMiss: 0.3, output: 1.2 })
    expect(pro?.offPeak).toEqual({ cacheHit: 0.022, cacheMiss: 0.66, output: 1.98 })
    expect(pro?.peak).toEqual({ cacheHit: 0.044, cacheMiss: 1.32, output: 3.96 })
  })

  test("returns rates matching the active period", () => {
    const flash = pricingForModel("deepseek-flash")!
    expect(ratesForPeriod(flash, "peak")).toEqual(flash.peak)
    expect(ratesForPeriod(flash, "off-peak")).toEqual(flash.offPeak)
  })

  test("formats USD rates compactly without losing precision", () => {
    expect(formatUsdRate(0.003)).toBe("$0.003")
    expect(formatUsdRate(0.006)).toBe("$0.006")
    expect(formatUsdRate(0.022)).toBe("$0.022")
    expect(formatUsdRate(0.044)).toBe("$0.044")
    expect(formatUsdRate(0.15)).toBe("$0.15")
    expect(formatUsdRate(0.3)).toBe("$0.30")
    expect(formatUsdRate(1.2)).toBe("$1.20")
    expect(formatUsdRate(3.96)).toBe("$3.96")
  })
})

describe("balance", () => {
  test("parses the DeepSeek balance response", () => {
    const parsed = parseBalanceResponse({
      is_available: true,
      balance_infos: [
        {
          currency: "USD",
          total_balance: "3.34",
          granted_balance: "0.00",
          topped_up_balance: "3.34",
        },
      ],
    })
    expect(parsed).toEqual({
      available: true,
      infos: [{ currency: "USD", total: 3.34, granted: 0, toppedUp: 3.34 }],
    })
  })

  test("accepts numbers and flags unavailable accounts", () => {
    const parsed = parseBalanceResponse({
      is_available: false,
      balance_infos: [
        { currency: "CNY", total_balance: 0, granted_balance: 0, topped_up_balance: 0 },
      ],
    })
    expect(parsed).toEqual({
      available: false,
      infos: [{ currency: "CNY", total: 0, granted: 0, toppedUp: 0 }],
    })
  })

  test("rejects malformed responses", () => {
    expect(() => parseBalanceResponse(null)).toThrow()
    expect(() => parseBalanceResponse({})).toThrow()
    expect(() => parseBalanceResponse({ balance_infos: [] })).toThrow()
    expect(() =>
      parseBalanceResponse({ balance_infos: [{ currency: "USD", total_balance: "bad" }] }),
    ).toThrow()
  })

  test("formats amounts and compact balances", () => {
    expect(formatAmount("USD", 3.34)).toBe("$3.34")
    expect(formatAmount("USD", 0.0012)).toBe("$0.0012")
    expect(formatAmount("CNY", 24)).toBe("¥24.00")
    expect(formatAmount("EUR", 5)).toBe("EUR 5.00")
    expect(
      formatBalanceCompact([
        { currency: "USD", total: 3.34, granted: 0, toppedUp: 3.34 },
        { currency: "CNY", total: 10, granted: 0, toppedUp: 10 },
      ]),
    ).toBe("$3.34 · ¥10.00")
  })
})

describe("OpenCode credentials", () => {
  test("extracts the active DeepSeek API key from credential entries", () => {
    expect(
      deepSeekKeyFromCredentials({
        data: [
          { integrationID: "deepseek", active: false, value: { type: "key", key: "old-key" } },
          { integrationID: "deepseek", active: true, value: { type: "key", key: " active-key " } },
          { integrationID: "openai", active: true, value: { type: "key", key: "other-key" } },
        ],
      }),
    ).toBe("active-key")
    expect(
      deepSeekKeyFromCredentials([
        { integrationID: "deepseek", active: true, value: { type: "oauth", access: "token" } },
        { integrationID: "deepseek", value: { type: "key", key: "fallback-key" } },
      ]),
    ).toBe("fallback-key")
    expect(
      deepSeekKeyFromCredentials([
        { integrationID: "deepseek", active: false, value: { type: "key", key: "inactive-key" } },
      ]),
    ).toBeUndefined()
  })
})

describe("conversation usage and costs", () => {
  const tokens = (input: number, output: number, reasoning: number, cacheHit: number): UsageTokens => ({
    input,
    output,
    reasoning,
    cache: { read: cacheHit, write: 0 },
  })
  const message = (modelID: string, date: string, usage: UsageTokens): UsageMessage => ({
    modelID,
    timestamp: Date.parse(date),
    tokens: usage,
  })

  test("prices cache misses, cache hits, output and reasoning", () => {
    const flash = pricingForModel("deepseek-flash")!
    const cost = costForTokens(tokens(1_000_000, 1_000_000, 1_000_000, 1_000_000), flash.offPeak)
    expect(cost).toBeCloseTo(1.353, 10)
  })

  test("computes all off-peak, all peak and time-based actual costs", () => {
    const messages: UsageMessage[] = [
      // Peak Flash: input cache miss at peak should cost 2x off-peak.
      message("deepseek-flash", "2026-12-21T02:00:00Z", tokens(1_000_000, 0, 0, 0)),
      // Off-peak Pro: Monday outside peak windows.
      message("deepseek-v4-pro", "2026-12-21T05:00:00Z", tokens(1_000_000, 0, 0, 0)),
      // Weekend Flash is off-peak even inside a nominal peak window.
      message("deepseek-flash", "2026-12-19T02:00:00Z", tokens(0, 1_000_000, 1_000_000, 0)),
    ]

    const stats = summarizeConversation(messages)
    expect(stats.messages).toBe(3)
    expect(stats.unpricedMessages).toBe(0)
    expect(stats.tokens).toEqual({
      cacheHit: 0,
      cacheMiss: 2_000_000,
      output: 1_000_000,
      reasoning: 1_000_000,
    })
    // Off-peak: Flash 0.15 + Pro 0.66 + Flash output/reasoning 1.2
    expect(stats.offPeakCost).toBeCloseTo(2.01, 10)
    // Peak: Flash 0.30 + Pro 1.32 + Flash output/reasoning 2.4
    expect(stats.peakCost).toBeCloseTo(4.02, 10)
    // Actual: peak Flash 0.30 + off-peak Pro 0.66 + off-peak Flash 1.2
    expect(stats.actualCost).toBeCloseTo(2.16, 10)
  })

  test("tracks unpriced messages separately", () => {
    const stats = summarizeConversation([
      message("deepseek-flash", "2026-12-21T05:00:00Z", tokens(1000, 500, 250, 4000)),
      message("other-model", "2026-12-21T05:00:00Z", tokens(1000, 500, 250, 4000)),
    ])
    expect(stats.messages).toBe(1)
    expect(stats.unpricedMessages).toBe(1)
  })

  test("combines root and subagent sessions with a per-session breakdown", () => {
    const summary = summarizeConversationSessions([
      {
        sessionID: "root",
        agent: "build",
        title: "Main conversation",
        isRoot: true,
        messages: [message("deepseek-flash", "2026-12-21T02:00:00Z", tokens(1_000_000, 0, 0, 0))],
      },
      {
        sessionID: "child-flash",
        agent: "explore",
        title: "Explore code",
        isRoot: false,
        messages: [message("deepseek-flash", "2026-12-19T02:00:00Z", tokens(0, 1_000_000, 1_000_000, 0))],
      },
      {
        sessionID: "child-pro",
        agent: "general",
        title: "Pro work",
        isRoot: false,
        messages: [message("deepseek-v4-pro", "2026-12-21T05:00:00Z", tokens(1_000_000, 0, 0, 0))],
      },
      {
        sessionID: "child-unpriced",
        agent: "general",
        title: "Unpriced work",
        isRoot: false,
        messages: [message("other-model", "2026-12-21T05:00:00Z", tokens(1_000_000, 0, 0, 0))],
      },
    ])

    expect(summary.sessions).toHaveLength(4)
    expect(summary.sessions[0]).toMatchObject({
      sessionID: "root",
      agent: "build",
      title: "Main conversation",
      isRoot: true,
    })
    expect(summary.sessions[1]).toMatchObject({
      sessionID: "child-flash",
      agent: "explore",
      title: "Explore code",
      isRoot: false,
      messages: 1,
      actualCost: 1.2,
    })
    expect(summary.sessions[3].unpricedMessages).toBe(1)

    expect(summary.overall.messages).toBe(3)
    expect(summary.overall.unpricedMessages).toBe(1)
    expect(summary.overall.tokens).toEqual({
      cacheHit: 0,
      cacheMiss: 2_000_000,
      output: 1_000_000,
      reasoning: 1_000_000,
    })
    // Off-peak: root Flash 0.15 + child Flash output/reasoning 1.2 + Pro 0.66
    expect(summary.overall.offPeakCost).toBeCloseTo(2.01, 10)
    // Peak: root Flash 0.30 + child Flash output/reasoning 2.4 + Pro 1.32
    expect(summary.overall.peakCost).toBeCloseTo(4.02, 10)
    // Actual: peak root Flash 0.30 + off-peak child Flash 1.2 + off-peak Pro 0.66
    expect(summary.overall.actualCost).toBeCloseTo(2.16, 10)
  })

  test("formats token counts and USD costs compactly", () => {
    expect(formatTokenCount(0)).toBe("0")
    expect(formatTokenCount(999)).toBe("999")
    expect(formatTokenCount(1000)).toBe("1k")
    expect(formatTokenCount(1234)).toBe("1.23k")
    expect(formatTokenCount(343_500)).toBe("343.5k")
    expect(formatTokenCount(5_550_720)).toBe("5.55M")

    expect(formatUsdCost(0)).toBe("$0.00")
    expect(formatUsdCost(0.00003)).toBe("<$0.0001")
    expect(formatUsdCost(0.0034)).toBe("$0.0034")
    expect(formatUsdCost(0.1274)).toBe("$0.1274")
    expect(formatUsdCost(2.5)).toBe("$2.50")
  })
})
