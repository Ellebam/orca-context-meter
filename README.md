# Context Meter

[![Validate](https://github.com/Ellebam/orca-context-meter/actions/workflows/validate.yml/badge.svg)](https://github.com/Ellebam/orca-context-meter/actions/workflows/validate.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Orca 1.4.248 or later](https://img.shields.io/badge/Orca-1.4.248%2B-5b5bd6.svg)](https://onorca.dev)

![Context Meter showing live context share, compactions, and status bar indicators across Claude Code, Codex, Hermes, and Antigravity agents](images/cover.png)

An [Orca](https://onorca.dev) plugin that shows live context usage and compaction counts for every open coding agent pane in your sidebar, on this machine and on paired Orcas, in nine languages.

## What it shows

- **One row per open agent pane.** Every live agent pane in Orca's sidebar, working or idle and dispatched worker panes included, appears in the right sidebar panel with its context share, token count in brackets (`51% (512k)`), and compaction count beside it.
- **Fullest first.** Rows sort by context share descending, then by more compactions on a tie, then by more tokens. Agents with an unknown share stay at the bottom.
- **Always visible in the status bar.** Orca's status bar shows the three fullest agents, such as `73% infra-31`, turning yellow at 70% and red at 90%. Hover any entry for the full ranking (up to Orca's 256-character tooltip limit) and click to show the Context Meter panel in the right sidebar, whatever was open there.
- **Read-only and zero setup.** While enabled, the plugin refreshes once a minute and reads only appended log bytes after the first pass. It stores nothing, keeps message text inside the parser, and leaves cumulative token totals to Orca's usage view.

## Supported agents

Context Meter tracks every live pane of **Claude Code**, **Codex**, **Hermes**, and **Antigravity (`agy`)**, including dispatched worker panes. Closed panes, archived worktrees, review threads, and non-interactive Hermes runs (cron, chat adapter, one-shot, delegated, branched, or reset sessions) stay out. Orca shows subagents inside their parent row rather than as separate rows.

Claude Code, Codex, and Antigravity rows use Orca's workspace name up to the first number, so `api-142-rate-limits` reads `api-142`. Hermes rows keep their session title whole. Claude Code and Codex carry their own logos, while Hermes and Antigravity use the plugin's gauge icon.

## Languages

Change the **Panel language** setting (`language`) under Settings → Plugins → Context Meter to switch the panel, warnings, status bar, tooltip, and number formatting between nine languages:

| Code | Language | Notes |
|---|---|---|
| `en` | English | Default and fallback for unset or unknown values |
| `de` | German | Locale number formatting (for example `23 %`) |
| `it` | Italian | |
| `fr` | French | |
| `es` | Spanish | |
| `pt` | Portuguese (Brazil) | Matches Orca's Brazilian Portuguese |
| `nl` | Dutch | |
| `zh` | Chinese (Simplified) | |
| `ar` | Arabic | Mirrored panel layout with Latin digits |

Plugin manifest labels (plugin name, command title, settings, and catalog description) and agent tool names stay in English.

## Install

Requires Orca 1.4.248 or later.

Search for **Context Meter** in Orca's community plugins, or install from a terminal:

```sh
orca plugin install Ellebam/orca-context-meter
```

You can also install directly inside Orca under Settings → Plugins → **Add plugin** → **From a Git URL…** using `https://github.com/Ellebam/orca-context-meter`, then press **Continue** and **Install**. Orca installs the latest release tag. Enable the plugin and approve its access (see [Permissions](#permissions)), then check the status bar or open the Context Meter panel in the right sidebar.

### Paired machines

Agents from every Orca paired with this machine appear in the same list, tagged with the pairing name from Orca itself. Context Meter fetches their figures by running `ssh <pairing name>` with your own SSH configuration and piping `src/reader.mjs` into Node on standard input, so nothing needs to be installed on remote hosts. Remote figures load when:

- your SSH configuration has a `Host` entry matching the pairing's name,
- that host's key is already in your known hosts,
- login needs no interactive prompt, using a passphrase-free `IdentityFile` or an `IdentityAgent` in that `Host` entry because the plugin worker does not see your SSH agent,
- the remote machine has Node.js 20 or later.

If SSH cannot connect, paired agents still appear in the list with `–` for their figures and the reason shown above the table.

## How sizes are measured

The plugin asks Orca for its live sidebar (`orca worktree ps`, `orca-ide` on Linux, and `--environment` for each pairing) and reads each agent's newest main session in that worktree. A Claude Code pane instead gets the session that holds the last prompt or reply Orca saw in it, so panes and workspaces that share a folder keep their own figures. If Orca cannot list its agents, that host shows as unavailable (`Orca did not list its agents`) with no rows. Only numbers, names, and timestamps leave the parser.

| Agent | Source | Context and window | Compactions |
|---|---|---|---|
| Claude Code | `~/.claude/projects/*/*.jsonl` | Input, cache read, and cache creation tokens of the latest main-chain request (after a compaction, `postTokens` until the next request). Follows Orca's window rule: `[1m]` or bare first-party `claude-` models use 1M, gateway models use 200k, and a peak past 200k uses 1M. | `compact_boundary` records, with auto or manual trigger |
| Codex | `~/.codex/sessions/**/rollout-*.jsonl` | `total_tokens` of the latest `token_count` event against `model_context_window`. | `compacted` records |
| Hermes | `~/.hermes/state.db` (`sqlite3 -readonly`) | Estimated from the system prompt and active messages with their tool calls (about four characters per token) against `~/.hermes/models_dev_cache.json`. After a rotating compaction, the newest segment counts. | Compression summary messages |
| Antigravity (`agy`) | `~/.gemini/antigravity-cli/brain/<conversation>/.system_generated/logs/transcript_full.jsonl` (or `transcript.jsonl`), matched via `cache/last_conversations.json` | `input_tokens` plus `cache_read_tokens` of the latest model request, skipping plan-mode `-worker-` models. Uses 1,048,576 (1M) for Gemini models seen in `agy` transcripts. Other models show tokens only. | `CHECKPOINT` records |

Subagent records never count toward their parent. In `--since` mode, each Codex subagent log gets its own row.

### From a terminal

The same standalone reader runs without Orca for scripts and agents:

```sh
node src/reader.mjs --json --live                    # agents in this machine's Orca sidebar
node src/reader.mjs --json --since 604800            # sessions from the last 7 days
node src/reader.mjs --json --live --host build-box   # another machine via your SSH config
```

It prints one JSON document with `"schema": 1`, a `sessions` array, and for remote hosts `available` with a `reason` when it could not answer.

## Limits

- Unknown values stay `–` (or show the token count alone when a model's window is unknown) rather than zero or a guessed percentage.
- A Claude Code pane shows `–` until its first prompt, after `/clear` or `--resume` until the next one, and while two sessions in its folder have the same last prompt and title.
- Codex and Antigravity panes that share a folder all show the name of one of their workspaces, and their figures are not matched to a pane.
- Hermes figures are character-based estimates rather than provider-reported token counts, and reading them requires `sqlite3` on the machine running Hermes. Without `sqlite3`, Hermes rows appear with `–` and no reason banner.
- Antigravity rows come only from Orca's live sidebar, so `--since` covers Claude Code, Codex, and Hermes. A pane that starts a new conversation shows its previous one until `agy` updates `last_conversations.json`.
- Arabic uses a mirrored panel layout and Unicode isolates because Orca's panel components lack a right-to-left setting and Orca strips direction marks from status bar text. Long warnings that wrap to a second line align left, and the status bar renders Arabic as a single left-to-right line.
- Local scans and SSH calls enforce a 20-second deadline so a slow disk or host cannot stall the panel. Live agents not yet read keep their rows with `–` alongside an incomplete-scan notice.

## Permissions

- **Trusted worker process.** Context Meter runs in a separate Node.js process with your user account's access so it can read agent logs, query Orca's CLI, run `ssh` for paired hosts, and open Hermes' SQLite store with `sqlite3 -readonly`.
- **Own plugin settings (`settings:own`).** Context Meter reads the `Panel language` setting you choose in Orca Settings and refreshes when it changes. It requests no other capabilities.

## Contributing

`src/reader.mjs` has zero runtime dependencies so the same file runs in the plugin worker, from a terminal, and over SSH. Keep it dependency-free and verify changes with Orca's plugin CLI:

```sh
orca plugin validate .
orca plugin test .            # tests the reader on test-data/, i18n, and the panel (Hermes tests need sqlite3)
orca plugin check .           # renders the panel from the sample sessions in src/panel.check.ts
orca plugin dev watch .       # loads this folder into Orca and reloads on save
```

## Credits

Thanks to Yunior González Santana ([YuniorGlez](https://github.com/YuniorGlez)) for contributing Hermes session-store support in [PR #3](https://github.com/Ellebam/orca-context-meter/pull/3), and for proposing multilingual support in [issue #1](https://github.com/Ellebam/orca-context-meter/issues/1) based on the work in their [fork](https://github.com/YuniorGlez/orca-context-meter).

## License

[MIT](LICENSE)
