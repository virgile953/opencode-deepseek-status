/** @jsxImportSource @opentui/solid */
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import {
  deepSeekKeyFromCredentials,
  formatAmount,
  formatBalanceCompact,
  formatDuration,
  formatTokenCount,
  formatUsdCost,
  formatUtcMoment,
  isPeak,
  nextTransition,
  offPeakReason,
  offPeakReasonLabel,
  parseBalanceResponse,
  summarizeConversation,
  type Balance,
  type ConversationStats,
  type UsageMessage,
} from "./pricing.ts"

const BALANCE_URL = "https://api.deepseek.com/user/balance"
const BALANCE_REFRESH_MS = 60_000
const CLOCK_TICK_MS = 15_000
const AUTH_PATH = join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "opencode", "auth.json")

const charCols = (codePoint: number) =>
  codePoint >= 0x1100 &&
  (codePoint <= 0x115f ||
    codePoint === 0x2329 ||
    codePoint === 0x232a ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    codePoint >= 0x1f300)
    ? 2
    : 1

const colsOf = (value: string) => {
  let width = 0
  for (const char of value) width += charCols(char.codePointAt(0) ?? 0)
  return width
}

const cutCols = (value: string, max: number) => {
  if (colsOf(value) <= max) return value
  let output = ""
  let width = 0
  for (const char of value) {
    const charWidth = charCols(char.codePointAt(0) ?? 0)
    if (width + charWidth > max - 1) break
    output += char
    width += charWidth
  }
  return `${output}…`
}

const describeError = (error: unknown): string => {
  let message = "unknown error"
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") message = "request timed out"
    else message = error.message || message
  } else if (typeof error === "string" && error) {
    message = error
  }
  return message.length > 90 ? `${message.slice(0, 89)}…` : message
}

type ConversationState = {
  sessionID: string
  stats: ConversationStats | null
  error: string | null
  loading: boolean
}

type CredentialClient = {
  credential?: {
    list?: () => Promise<unknown>
  }
}

const readDeepSeekKey = async (client: CredentialClient): Promise<string | undefined> => {
  try {
    if (typeof client.credential?.list === "function") {
      const key = deepSeekKeyFromCredentials(await client.credential.list())
      if (key) return key
    }
  } catch {}
  try {
    const raw = await readFile(AUTH_PATH, "utf8")
    const auth: unknown = JSON.parse(raw)
    if (auth && typeof auth === "object") {
      const entry = (auth as Record<string, unknown>).deepseek
      if (entry && typeof entry === "object") {
        const key = (entry as Record<string, unknown>).key
        if (typeof key === "string" && key.trim()) return key.trim()
      }
    }
  } catch {}
  const envKey = process.env.DEEPSEEK_API_KEY?.trim()
  return envKey || undefined
}

export default {
  id: "deepseek.status",
  setup(ctx) {
    const [now, setNow] = createSignal(new Date())
    const [balance, setBalance] = createSignal<Balance | null>(null)
    const [balanceError, setBalanceError] = createSignal<string | null>(null)
    const [loading, setLoading] = createSignal(true)
    const [sidebarOpen, setSidebarOpen] = createSignal(false)
    const [conversationState, setConversationState] = createSignal<ConversationState | null>(null)
    const [activeConversationSession, setActiveConversationSession] = createSignal("")
    const [conversationVersion, setConversationVersion] = createSignal(0)

    let disposed = false
    let inflight: Promise<void> | null = null
    let conversationRequest = 0

    const fetchConversationUsage = async (sessionID: string): Promise<UsageMessage[]> => {
      const usage: UsageMessage[] = []
      const seen = new Set<string>()
      let cursor: string | undefined

      for (let page = 0; page < 500; page += 1) {
        const response = await ctx.client.message.list({
          sessionID,
          type: "assistant",
          limit: 100,
          ...(cursor ? { cursor } : { order: "desc" as const }),
        })
        const batch = response.data
        let added = 0
        for (const message of batch) {
          if (message.type !== "assistant" || seen.has(message.id)) continue
          seen.add(message.id)
          added += 1
          if (message.model?.providerID !== "deepseek" || !message.tokens) continue
          usage.push({
            modelID: message.model.id,
            timestamp: message.time.created,
            tokens: message.tokens,
          })
        }
        const next = response.cursor.next ?? undefined
        if (!next || next === cursor || batch.length === 0 || added === 0) break
        cursor = next
      }

      return usage
    }

    const loadConversationStats = async (sessionID: string) => {
      const request = ++conversationRequest
      setConversationState((current) =>
        current?.sessionID === sessionID
          ? { ...current, loading: true, error: null }
          : { sessionID, stats: null, error: null, loading: true },
      )
      try {
        const messages = await fetchConversationUsage(sessionID)
        if (disposed || request !== conversationRequest) return
        setConversationState({
          sessionID,
          stats: summarizeConversation(messages),
          error: null,
          loading: false,
        })
      } catch (error) {
        if (disposed || request !== conversationRequest) return
        setConversationState((current) => ({
          sessionID,
          stats: current?.sessionID === sessionID ? current.stats : null,
          error: describeError(error),
          loading: false,
        }))
      }
    }

    const isDeepSeekSelected = () => ctx.ui.model.current()?.providerID === "deepseek"
    const peakNow = () => isPeak(now())
    const accent = () => (peakNow() ? ctx.theme.text.feedback.warning.base : ctx.theme.text.feedback.success.base)

    const compactBalance = () => {
      const data = balance()
      if (data) return formatBalanceCompact(data.infos)
      return loading() ? "…" : "n/a"
    }

    const statusDetail = () => {
      if (peakNow()) return "PEAK · 2× rates"
      return `OFF-PEAK · ${offPeakReasonLabel(offPeakReason(now()))}`
    }

    const transitionHeading = () => {
      const current = now()
      const at = nextTransition(current)
      const remaining = formatDuration(at.getTime() - current.getTime())
      return `${isPeak(current) ? "Peak ends" : "Peak starts"} in ${remaining}`
    }

    const transitionAt = () => `at ${formatUtcMoment(nextTransition(now()))}`

    const refreshBalance = (): Promise<void> => {
      if (inflight) return inflight
      inflight = (async () => {
        if (!disposed) setLoading(true)
        try {
          const key = await readDeepSeekKey(ctx.client)
          if (!key) throw new Error("No DeepSeek API key in OpenCode credentials")
          const response = await fetch(BALANCE_URL, {
            headers: {
              Authorization: `Bearer ${key}`,
              Accept: "application/json",
            },
            signal: AbortSignal.timeout(8_000),
          })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          const parsed = parseBalanceResponse(await response.json())
          if (disposed) return
          setBalance(parsed)
          setBalanceError(null)
        } catch (error) {
          if (!disposed) setBalanceError(describeError(error))
        } finally {
          if (!disposed) setLoading(false)
          inflight = null
        }
      })()
      return inflight
    }

    const refreshAndNotify = async () => {
      await refreshBalance()
      if (disposed) return
      const data = balance()
      const error = balanceError()
      if (error || !data) {
        ctx.ui.toast.show({
          title: "DeepSeek",
          message: `Balance refresh failed: ${error ?? "unavailable"}`,
          variant: "error",
          duration: 5000,
        })
        return
      }
      ctx.ui.toast.show({
        title: "DeepSeek",
        message: `${peakNow() ? "PEAK 2×" : "off-peak"} · balance ${formatBalanceCompact(data.infos)}`,
        variant: peakNow() ? "warning" : "success",
        duration: 4000,
      })
    }

    const CompactStatus = () => (
      <Show when={isDeepSeekSelected()}>
        <box flexDirection="row" flexShrink={0}>
          <text fg={ctx.theme.text.muted} wrapMode="none">DeepSeek </text>
          <text fg={accent()} wrapMode="none">{peakNow() ? "PEAK 2×" : "off-peak"}</text>
          <text fg={ctx.theme.text.muted} wrapMode="none"> · {compactBalance()}</text>
        </box>
      </Show>
    )

    const BalanceLines = () => {
      const data = () => balance()
      const error = () => balanceError()
      return (
        <box flexDirection="column">
          <Show
            when={data()}
            fallback={
              <text fg={ctx.theme.text.muted} wrapMode="none">
                {cutCols(`Balance: ${loading() ? "loading…" : "unavailable"}`, 36)}
              </text>
            }
          >
            <For each={data()?.infos ?? []}>
              {(info) => (
                <text fg={ctx.theme.text.muted} wrapMode="none">
                  {cutCols(
                    `Balance: ${formatAmount(info.currency, info.total)} ${info.currency}${error() ? " (stale)" : ""}`,
                    36,
                  )}
                </text>
              )}
            </For>
          </Show>
          <Show when={error()}>
            <text fg={ctx.theme.text.feedback.error.muted} wrapMode="none">
              {cutCols(error() ?? "", 36)}
            </text>
          </Show>
        </box>
      )
    }

    const conversationLine = (label: string, value: string) => `${label.padEnd(11)} ${value}`

    const ConversationLines = (props: { sessionID: string }) => {
      const state = () => {
        const current = conversationState()
        return current && current.sessionID === props.sessionID ? current : null
      }
      const stats = () => state()?.stats ?? null
      const error = () => state()?.error
      const loading = () => state()?.loading ?? true
      return (
        <box flexDirection="column">
          <Show
            when={stats()}
            fallback={
              <text fg={ctx.theme.text.muted} wrapMode="none">
                {cutCols(
                  error()
                    ? `Conversation error: ${error()}`
                    : loading()
                      ? "Conversation: loading…"
                      : "Conversation: no usage yet",
                  36,
                )}
              </text>
            }
          >
            {(current) => (
              <box flexDirection="column">
                <text fg={ctx.theme.text.muted} wrapMode="none">
                  {cutCols(`Conversation · ${current().messages} msgs`, 36)}
                </text>
                <Show when={current().messages > 0}>
                  <text fg={ctx.theme.text.muted} wrapMode="none">
                    {cutCols(conversationLine("cache hit", formatTokenCount(current().tokens.cacheHit)), 36)}
                  </text>
                  <text fg={ctx.theme.text.muted} wrapMode="none">
                    {cutCols(conversationLine("cache miss", formatTokenCount(current().tokens.cacheMiss)), 36)}
                  </text>
                  <text fg={ctx.theme.text.muted} wrapMode="none">
                    {cutCols(
                      conversationLine(
                        "output",
                        `${formatTokenCount(current().tokens.output + current().tokens.reasoning)}${
                          current().tokens.reasoning > 0
                            ? ` (${formatTokenCount(current().tokens.reasoning)} reasoning)`
                            : ""
                        }`,
                      ),
                      36,
                    )}
                  </text>
                  <text fg={ctx.theme.text.muted} wrapMode="none">
                    {cutCols(conversationLine("all off-peak", formatUsdCost(current().offPeakCost)), 36)}
                  </text>
                  <text fg={ctx.theme.text.muted} wrapMode="none">
                    {cutCols(conversationLine("all peak", formatUsdCost(current().peakCost)), 36)}
                  </text>
                  <text fg={ctx.theme.text.base} wrapMode="none">
                    {cutCols(conversationLine("actual", formatUsdCost(current().actualCost)), 36)}
                  </text>
                </Show>
                <Show when={current().messages === 0}>
                  <text fg={ctx.theme.text.muted} wrapMode="none">No usage yet</text>
                </Show>
                <Show when={current().unpricedMessages > 0}>
                  <text fg={ctx.theme.text.feedback.warning.base} wrapMode="none">
                    {cutCols(`+${current().unpricedMessages} unpriced msgs`, 36)}
                  </text>
                </Show>
                <Show when={error()}>
                  <text fg={ctx.theme.text.feedback.error.muted} wrapMode="none">
                    {cutCols(`stats stale: ${error() ?? ""}`, 36)}
                  </text>
                </Show>
              </box>
            )}
          </Show>
        </box>
      )
    }

    const DetailCard = (props: { sessionID: string }) => (
      <Show when={isDeepSeekSelected()}>
        <box flexDirection="column">
          <text fg={ctx.theme.text.base} wrapMode="none">
            <b>DeepSeek</b>
          </text>
          <text fg={accent()} wrapMode="none">{cutCols(statusDetail(), 36)}</text>
          <text fg={ctx.theme.text.muted} wrapMode="none">{cutCols(transitionHeading(), 36)}</text>
          <text fg={ctx.theme.text.muted} wrapMode="none">{cutCols(transitionAt(), 36)}</text>
          <text fg={ctx.theme.text.muted} wrapMode="none">Peak 01-04 &amp; 06-10 UTC Mon-Fri</text>
          <BalanceLines />
          <ConversationLines sessionID={props.sessionID} />
        </box>
      </Show>
    )

    const refreshActiveConversation = (event: { data: { sessionID: string } }) => {
      if (event.data.sessionID === activeConversationSession()) {
        setConversationVersion((value) => value + 1)
      }
    }
    const eventOffs = [
      ctx.data.on("session.step.ended", refreshActiveConversation),
      ctx.data.on("session.execution.succeeded", refreshActiveConversation),
      ctx.data.on("session.execution.failed", refreshActiveConversation),
      ctx.data.on("session.execution.interrupted", refreshActiveConversation),
    ]

    const offs = [
      ctx.ui.slot({
        append: "home.footer.status",
        render: () => <CompactStatus />,
      }),
      ctx.ui.slot({
        append: "prompt.footer.status",
        render: (input) => (
          <Show when={Boolean(input.sessionID) && !sidebarOpen()}>
            <CompactStatus />
          </Show>
        ),
      }),
      ctx.ui.slot({
        append: "sidebar.content",
        render: (input) => {
          setSidebarOpen(true)
          onCleanup(() => {
            setSidebarOpen(false)
            setActiveConversationSession("")
          })
          createEffect(() => {
            const sessionID = input.sessionID || ""
            setActiveConversationSession(sessionID)
            now()
            conversationVersion()
            if (sessionID) void loadConversationStats(sessionID)
          })
          return <DetailCard sessionID={input.sessionID} />
        },
      }),
    ]

    ctx.keymap.layer(() => ({
      mode: "global",
      priority: 10,
      commands: [
        {
          id: "deepseek.balance.refresh",
          title: "DeepSeek: Refresh balance",
          description: "Refresh DeepSeek account balance and pricing status",
          group: "DeepSeek",
          palette: true,
          slash: { name: "deepseek" },
          run: refreshAndNotify,
        },
      ],
    }))

    const clockTimer = setInterval(() => setNow(new Date()), CLOCK_TICK_MS)
    const balanceTimer = setInterval(() => void refreshBalance(), BALANCE_REFRESH_MS)

    let boundaryTimer: ReturnType<typeof setTimeout> | undefined
    const scheduleBoundary = () => {
      const current = new Date()
      const next = nextTransition(current)
      const delay = Math.max(100, Math.min(next.getTime() - current.getTime() + 100, 6 * 60 * 60 * 1000))
      boundaryTimer = setTimeout(() => {
        setNow(new Date())
        if (!disposed) scheduleBoundary()
      }, delay)
    }

    scheduleBoundary()
    void refreshBalance()

    return () => {
      disposed = true
      clearInterval(clockTimer)
      clearInterval(balanceTimer)
      if (boundaryTimer !== undefined) clearTimeout(boundaryTimer)
      eventOffs.forEach((off) => off())
      offs.forEach((off) => off())
    }
  },
}
