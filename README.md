# OpenCode DeepSeek Status

An OpenCode V2 TUI plugin that shows DeepSeek peak/off-peak pricing status, your DeepSeek account balance, and a cost breakdown for the current conversation.

## Features

- **Peak / off-peak indicator** in the footer whenever the active model uses the `deepseek` provider.
- **Sidebar card** with:
  - current pricing period and the next peak/off-peak transition;
  - DeepSeek account balance;
  - current conversation tokens and costs, including subagent sessions:
    - **all off-peak** — OpenCode's own spend calculation (all usage at off-peak rates);
    - **all peak** — the same usage at peak rates;
    - **actual** — each assistant message rated using its timestamp and model (supports mixed Flash/Pro usage), including subagents;
    - **subagents** — count and combined actual cost of subagent sessions;
    - hovering **actual** or **subagents** shows a per-session breakdown (main + each subagent, message count and actual cost).
- Refreshes balance every 60 seconds and conversation usage as the session and its subagents run.
- Palette command and slash command: **DeepSeek: Refresh balance** / `/deepseek`.

## Pricing schedule

Peak hours are `01:00–04:00` and `06:00–10:00` UTC, Monday through Friday, excluding Chinese public holidays. All other hours are off-peak, including weekends and Chinese public holidays. Make-up weekend workdays are not treated as peak days.

Chinese public holiday dates for 2026 and 2027 are embedded. Update `CHINESE_PUBLIC_HOLIDAY_RANGES` in `pricing.ts` when later years are announced.

## Installation

Install the published plugin with OpenCode:

```sh
opencode plugin add opencode-deepseek-status
```

Alternatively install directly from GitHub:

```sh
opencode plugin add github:virgile953/opencode-deepseek-status
```

Or clone this repository as a local OpenCode plugin directory:

```sh
git clone https://github.com/virgile953/opencode-deepseek-status.git \
  ~/.config/opencode/plugins/deepseek-status
```

Or add the package to your OpenCode V2 configuration in `~/.config/opencode/opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-deepseek-status"]
}
```

OpenCode discovers directories under `~/.config/opencode/plugins/` automatically. Use `/reload` or restart OpenCode if the new plugin is not picked up immediately.

## Authentication

The plugin reads your DeepSeek API key from:

1. the active DeepSeek credential stored in OpenCode (the same credential used by OpenCode V2, via its credential API),
2. `~/.local/share/opencode/auth.json` (`deepseek.key`) as a legacy fallback, or
3. the `DEEPSEEK_API_KEY` environment variable.

The key is only used for requests to `https://api.deepseek.com/user/balance` and is never logged or displayed.

Conversation costs are only shown for assistant messages from the `deepseek` provider, across the current session and its descendant subagent sessions. The free `opencode/deepseek-v4.1-flash-free` model is intentionally ignored because it is not billed to your DeepSeek account.

## Development

```sh
cd ~/.config/opencode/plugins/deepseek-status
bun test pricing.test.ts
```

Files:

- `tui.tsx` — OpenCode TUI plugin (Solid/OpenTUI components, slots, polling, fetch)
- `pricing.ts` — pure pricing schedule, holiday calendar, cost and formatting helpers
- `pricing.test.ts` — unit tests for schedule, pricing, balance parsing and conversation cost calculations
