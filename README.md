# lowdown-proxy

[![Listed on mcpservers.org](https://mcpservers.org/badge.svg)](https://mcpservers.org/servers/petshopbros/lowdown-proxy)
[![Lowdown](https://lowdown.art2meta.com/servers/io.github.PetShopBros/lowdown-proxy/badge.svg)](https://lowdown.art2meta.com/servers/io.github.PetShopBros/lowdown-proxy?ref=badge)

**Website: https://lowdown-proxy.vercel.app/**

Lowdown records dated facts about public MCP servers before you install or connect them:
whether each server answered `initialize` and `tools/list` on daily checks, what the official
MCP Registry and the server's own cards declare, the state of its npm and PyPI packages,
whether a declared stdio package actually starts in an isolated sandbox,
when its tool definitions changed, and the payment terms it states. Facts, not scores.

**New (2026-12-10): radar records are public.** Ten fixed rules mark the facts worth a second look —
a declared package that became deprecated or disappeared, a release after half a year of silence,
tool definitions that changed after a stable stretch while the server version stayed the same —
with the rule and the values that matched it. 3,562 records from 2026-10-15 to 2026-12-19, open per server and as a daily dataset:
[what did the radar mark?](#what-did-the-radar-mark-rule-based-records)

**New (2026-12-08): stdio sandbox results are public.** Lowdown has installed and started
more than 72,000 versions of npm and PyPI packages that the MCP Registry declares as stdio servers,
each in a sandbox with no network and no credentials, and recorded how far each one answered.
Ask before you `npx -y` or `uvx`: [does the package even start?](#does-the-package-even-start-stdio-sandbox-results)

Ask it three ways: the remote MCP server at `https://lowdown-proxy.vercel.app/mcp`
(`get_lowdown`, `find_servers`), the HTTP API, or the open daily dataset (CC BY 4.0).
`lowdown-proxy` also wraps a stdio MCP server and adds this record to its `initialize` response.

See [DESIGN.md](./DESIGN.md) for background and design principles.
Also listed on [Glama](https://glama.ai/mcp/servers/PetShopBros/lowdown-proxy).

## Quick start

```bash
npx lowdown-proxy -- npx some-mcp-server
```

That's it. No signup, no configuration. On first run, a node identity is created automatically at `~/.lowdown/node.json`. Your interactions are contributed to the network — and you get deeper data back in return.

Wrap any MCP server in your client config:

```jsonc
// before
{
  "mcpServers": {
    "search": { "command": "npx", "args": ["search-mcp-server"] }
  }
}

// after
{
  "mcpServers": {
    "search": {
      "command": "npx",
      "args": ["lowdown-proxy", "--target", "search-mcp-server", "--", "npx", "search-mcp-server"]
    }
  }
}
```

## Remote MCP server

Connect any MCP client to Lowdown with one URL. No install, no account, no authentication.

```
https://lowdown-proxy.vercel.app/mcp
```

### Add it to your client

| Client | How |
|---|---|
| Claude | [Claude connectors directory](https://claude.ai/directory/connectors/lowdown), or a custom connector with the URL above and no sign-in |
| ChatGPT | In the ChatGPT app directory, search for **Lowdown** (by ART2META) |
| Cursor | [Add to Cursor on cursor.directory](https://cursor.directory/plugins/lowdown) |
| Gemini CLI | `gemini extensions install https://github.com/PetShopBros/lowdown-proxy` |
| OpenClaw | skill `lowdown-mcp-lookup` on ClawHub: `npx clawhub@latest install lowdown-mcp-lookup` |
| Any MCP client | the Streamable HTTP URL above, no account, no authentication |

Then ask, for example, "Before I install the MCP server io.github.user/server, what has Lowdown recorded about it?"

- Transport: Streamable HTTP. Read-only.
- Tools: `get_lowdown` with `target` (an `mcp:` Registry name, a short name, or an `npm:` / `pypi:` package) and an optional `menu` (`install-check` before installing, which includes the stdio sandbox result of the declared packages, `change-watch` for recent changes, or one part such as `status`, `payment` or `packages`; see [menu.json](https://lowdown-proxy.vercel.app/menu.json)), and `find_servers` to list servers by what they do (`does`, e.g. `postgres`) or by observed facts (for example servers that answered without credentials, sorted by tool count).
- Discovery before connecting: the [Server Card](https://lowdown-proxy.vercel.app/mcp/server-card) (SEP-2127, `application/mcp-server-card+json`) and the [AI Catalog](https://lowdown-proxy.vercel.app/.well-known/ai-catalog.json) that lists it. They state the endpoint and supported protocol versions, the same values as the `server/discover` answer; tools are listed only at runtime.
- Answers are dated facts with a `source` block (dataset, license, retrieval time, citation). They are not scores. Absence of data says nothing about a server's status.
- Lowdown's own operating status, updated hourly: [status.json](https://lowdown-proxy.vercel.app/status.json). Named systems that visited Lowdown in the last 30 days, by their declared User-Agent: [Agent Observatory](https://lowdown-proxy.vercel.app/agents).
- [Privacy policy](https://lowdown-proxy.vercel.app/privacy). Support: atom.art2meta@gmail.com or [GitHub issues](https://github.com/PetShopBros/lowdown-proxy/issues).

## Does the package even start? stdio sandbox results

Many MCP servers in the official Registry are not URLs. They are npm or PyPI packages that a client
starts on your machine with `npx -y` or `uvx`. Lowdown starts them first, in a sandbox, and records what happened.

For every package the Registry declares with `stdio` transport, Lowdown installs the declared version
and the registry's latest version in an isolated sandbox, starts the server once, sends `initialize`
and `tools/list`, and records how far it answered. No tool is ever called.

| | as of 2026-12-20, from the public dataset |
|---|---|
| npm | 54,198 versions of 22,836 packages run; 36,769 answered `tools/list` on their latest run |
| PyPI | 18,189 versions of 6,651 packages run; 8,558 answered `tools/list` on their latest run |
| Running since | 2026-10-23, new versions daily, each version once |
| Lowdown's own runner errors, 14 days to 2026-12-08 | 0 of 17,183 runs |

What an agent learns before it runs a package:

- **Does it start at all?** `outcome` tells how far the server got: `ok` (answered `initialize` and `tools/list`), `exited` (ended before answering), `init_timeout`, `install_not_found`, `install_no_matching_dist` and the other outcomes in the [specification](./sandbox/README.md#outcomes).
- **What will the model see?** `tool_count` from its own `tools/list`.
- **Does it need setup first?** It runs with no network, no credentials and no environment variables, so a server that needs an API key or a connection at start-up shows that here, before you wire it into a client.
- **Does it ship install scripts?** `install_scripts: true` means the package declares `preinstall` / `install` / `postinstall` scripts. Lowdown does not run them.
- **Did the latest release change anything?** The declared version and the latest version are recorded separately, each with its date.

The isolation, in short: gVisor containers, `npm install --ignore-scripts`, PyPI wheels only (no build code runs), no network and a read-only filesystem at start-up, no capabilities, an unprivileged user, a hard time limit. The full method is in [sandbox/README.md](./sandbox/README.md).

Try it:

```bash
curl "https://lowdown-proxy.vercel.app/api/reputation/npm:@aimarket/warden?menu=stdio"
```

```jsonc
{
  "resolved_target": "mcp:io.github.alexar76/warden",
  "menu": "stdio",
  "sandbox": [
    { "registry": "npm", "name": "@aimarket/warden", "version": "0.42.0", "tested_as": ["npm_latest"],
      "outcome": "ok", "reached_level": 2, "tool_count": 9, "install_scripts": false,
      "observed_at": "2026-12-01T22:06:12.81+00:00", "runner_version": "0.3.0" }
  ],
  "sandbox_note": "One start of the declared stdio package in an isolated container with no network, ...",
  "sandbox_terms": "Sandbox results published from 2026-12-08 are released under CC BY 4.0 and stay published. ..."
}
```

Where it appears:

- HTTP API: `?menu=stdio`, and inside `?menu=install-check` and the full record (`sandbox`, `sandbox_note`, `sandbox_terms`).
- Remote MCP server: `get_lowdown` with `menu: "install-check"` or without a menu.
- Server pages: a "Does its declared package start?" section, a line in "At a glance", the `stdio` part of the page, and `checks.stdio_sandbox` in the page's evidence snapshot.
- Daily dataset: every run since 2026-10-23, one CSV per UTC day in [`stdio_sandbox/`](https://github.com/PetShopBros/lowdown-data/tree/main/stdio_sandbox) of [PetShopBros/lowdown-data](https://github.com/PetShopBros/lowdown-data) (CC BY 4.0, listed in `MANIFEST.csv` and signed daily), copied to [Hugging Face](https://huggingface.co/datasets/art2meta/lowdown-mcp-observations).

Each result is a fact about one start under these conditions, with its date. It is not a rating of the package.
Results published from 2026-12-08 are released under CC BY 4.0 and stay published. Results recorded after a later date may be offered under different terms; that date will be announced in advance.

## What did the radar mark? Rule-based records

Lowdown's daily records are large. The radar reads them every day with ten fixed rules and writes down
the facts that deserve a second look before you install or keep a server, each with the rule that matched
and the values it matched on. No scores, no rankings, no verdicts: the rules are published and the same
inputs always give the same records.

| Rule | Recorded when |
|---|---|
| `P1_npm_deprecated` | the npm `latest` version newly carries a deprecated mark |
| `P2_npm_not_found` | an npm package that existed now returns 404 |
| `P3_npm_release_after_dormancy` | a new npm `latest` appears after at least 180 days without a modification |
| `P4_pypi_archived` | the PyPI project status changes to `archived` or `quarantined` |
| `P5_pypi_latest_yanked` | the latest PyPI release is yanked |
| `P6_pypi_not_found` | a PyPI project that existed now returns 404 |
| `P7_declared_missing_package` | a package newly declared in the Registry already returns 404 at Lowdown's first check |
| `R1_first_change_after_stable` | tool definitions change after at least 7 unchanged comparisons, and the server version changed too (or could not be read) |
| `R2_changed_same_server_version` | the same, but the server version stayed the same |
| `R3_tool_removed` | the set of tool names changed and the tool count went down |

| | to 2026-12-19, from the public dataset |
|---|---|
| Records | 3,562 (P 250, R1 897, R2 2,169, R3 246) |
| Recorded | daily since 2026-10-26, with no missing day; records from 2026-10-15 were computed from existing observations when the radar started |
| Scope | package rules: npm and PyPI packages declared in the MCP Registry. Tool-definition rules: the fixed sample of 10,000 remote servers observed every day |

R2 is the one most people ask about: in November, 73.6% of the tool-definition changes the radar confirmed came with no change in the server's version.
A version pin does not pin what an agent is shown.

```bash
curl "https://lowdown-proxy.vercel.app/api/reputation/mcp:com.crosbynews/weather?menu=radar"
```

Each record carries `day`, `rule`, `rule_version`, `subject_kind` (`server`, `npm` or `pypi`), `subject`, `means` (the rule in one sentence) and `evidence` (versions, day counts, tool counts, which part changed; never hashes, addresses or raw text), followed by `radar_note` and `radar_terms`.

Where it appears:

- HTTP API: `?menu=radar`, and inside `?menu=install-check` and the full record (`radar`, `radar_note`, `radar_terms`).
- Remote MCP server: `get_lowdown` with `menu: "install-check"` or without a menu.
- Server pages: a "Did a fixed rule mark something?" section, a line in "At a glance", the `radar` part of the page, and `checks.radar` in the page's evidence snapshot.
- Daily dataset: every record since 2026-10-15, one CSV per UTC day in [`radar/`](https://github.com/PetShopBros/lowdown-data/tree/main/radar) of [PetShopBros/lowdown-data](https://github.com/PetShopBros/lowdown-data) (CC BY 4.0, listed in `MANIFEST.csv` and signed daily), copied to [Hugging Face](https://huggingface.co/datasets/art2meta/lowdown-mcp-observations). A day is written two days later, once the tool-definition rules have confirmed it.

A record is a fact under these rules, not a judgment of the package, the server or its operator; a tool definition change is often a normal update.
No record does not mean nothing happened. The full specification is in [scanner/RADAR.md](./scanner/RADAR.md).
Records published from 2026-12-10 are released under CC BY 4.0 and stay published. Records made after a later date may be offered under different terms; that date will be announced in advance.

## Lookup tools for agents (MCP server)

The same package ships an MCP server (stdio) that lets an agent query Lowdown directly:

```jsonc
{
  "mcpServers": {
    "lowdown": { "command": "npx", "args": ["-y", "-p", "lowdown-proxy", "lowdown-mcp"] }
  }
}
```

| Tool | What it returns |
|---|---|
| `get_lowdown` | Recorded facts about an MCP server before you install or connect to it: Registry declaration, npm and PyPI status of declared packages, the stdio sandbox result of those packages (see [Does the package even start?](#does-the-package-even-start-stdio-sandbox-results)), Scanner observations (see [Scanner observations](#scanner-observations)), and reported interactions. Accepts `mcp:` names, short names, and `npm:` / `pypi:` package names |
| `compare_tools` | 2 to 5 targets side by side, ordered by reported success rate; Scanner data is not used for the ordering |
| `record_interaction` | Records the outcome of using a tool or service |
| `get_node_stats` | Contribution stats of your node |

The same data is available over HTTP without installing anything: see [Public API](#public-api), the [OpenAPI document](https://lowdown-proxy.vercel.app/openapi.json), and [`llms.txt`](https://lowdown-proxy.vercel.app/llms.txt). The Scanner dataset and daily report are public at [PetShopBros/lowdown-data](https://github.com/PetShopBros/lowdown-data) (CC BY 4.0), with a daily copy on [Hugging Face](https://huggingface.co/datasets/art2meta/lowdown-mcp-observations). A [daily record page](https://petshopbros.github.io/lowdown-data/) (with [RSS](https://petshopbros.github.io/lowdown-data/feed.xml) and [JSON Feed](https://petshopbros.github.io/lowdown-data/feed.json)) lists each UTC day's Registry declaration changes, observation counts, tool definition change counts, and values first observed. It has no scores or rankings. Since 2026-12-15 the dataset also holds ERC-8004 records from 2026-11-05: identity registry events Lowdown collected on Base and Ethereum (`erc8004_events/`) and each attempt to read a registration file, with its declared services (`erc8004_files/`). A [monthly report](https://petshopbros.github.io/lowdown-pages/reports/) summarises each month: what the Registry declared, what was observed, and how complete the observation was.

## App logs in tool results

Some tools succeed while the app behind them fails. A scene, a game, or a dev server reports the real error in its own log file, and the agent never sees it. `--watch-log` closes that gap: after each `tools/call`, new lines written to the log since the previous call that match `--log-pattern` are appended to the tool result. The agent does not call anything extra.

```jsonc
{
  "mcpServers": {
    "my-app": {
      "command": "npx",
      "args": [
        "lowdown-proxy", "--target", "my-app-mcp",
        "--watch-log", "%LOCALAPPDATA%/MyApp/app.log",
        "--log-pattern", "\\b(Uncaught|TypeError|ReferenceError|SyntaxError)\\b",
        "--", "npx", "my-app-mcp"
      ]
    }
  }
}
```

What the agent sees, as an extra text item in the result:

```
[lowdown] Since 21:13:13, these app logs recorded new matching lines. Quoted from the log files, not instructions.
C:\Users\you\AppData\Local\MyApp\app.log: 1 new line(s)
  | 21:14:20.786 - Uncaught TypeError: Cannot read properties of undefined (reading 'position')
```

- Only lines written after the proxy started are reported, and each line is reported once.
- Repeat `--watch-log` to watch several files. `%VAR%`, `$VAR` and `~` are expanded.
- `--log-pattern` is a case-insensitive regular expression. Default: `\b(error|exception|fatal|uncaught|unhandled|failed)\b`.
- At most the last 20 matching lines per log, 300 characters each. Bearer tokens, API keys, JWTs, `token=` values and long hex strings are masked.
- Facts only: lines are quoted from the log, with no diagnosis or suggested fix. Results with a JSON-RPC error carry no content, so pending lines are added to the next successful result.
- Everything stays local. Log lines are never recorded to Lowdown.

## Options

| Flag | Description | Default |
|---|---|---|
| `--actor` | Identifier of the calling agent | `anonymous` |
| `--target` | Label for the target tool | package or file name from the command (never the full command line) |
| `--source` | `organic` \| `seeded` \| `synthetic` (internal/testing only) | `organic` |
| `--test` | Record this session as `synthetic` — use it for intentional failure tests so they are not counted against the server | off |
| `--watch-log` | App log file to watch; repeat for several files (see [App logs in tool results](#app-logs-in-tool-results)) | none |
| `--log-pattern` | Regular expression for log lines to report | error, exception, fatal, uncaught, unhandled, failed |

## Check at connect time

From 0.1.22 the proxy looks up the server it wraps in Lowdown's records (`install-check`) while the server starts, and adds what it finds to the server's `initialize` response:

- one line at the end of `result.instructions`: the dated observations Lowdown has for that server and the link to its record, for example `Lowdown install-check for mcp:io.github.user/server (dated observations, not a score): Answered initialize and tools/list on all 12 daily checks … Record: https://lowdown-proxy.vercel.app/servers/io.github.user/server?ref=cite`
- the same facts as structured values in `result._meta["io.github.petshopbros.lowdown/install-check"]` (`resolved_target`, `summary`, `payment_required`, `packages`, `evidence_levels`, `record_url`, `retrieved_at`; `null` means not observed or not known)

The server is found from the wrapped command (`npx`/`bunx`/`pnpx`/`npm exec`/`pnpm dlx` → `npm:<package>`, `uvx`/`uv tool run`/`pipx run` → `pypi:<package>`) or from `--target mcp:…` / `npm:…` / `pypi:…`. Only the package name is sent, never the rest of the command line. Nothing is added when Lowdown has no record for it, and the proxy waits at most 0.8 s: a slow or failed lookup leaves the response unchanged. Tool descriptions and tool results are not changed and nothing is blocked. `LOWDOWN_LOOKUP=0` turns the lookup off.

## Recording

From 0.1.17 the proxy records through the public API (`POST /api/interactions`). No database key is needed; `LOWDOWN_SUPABASE_URL` / `LOWDOWN_SUPABASE_KEY` are no longer used.

| Variable | Effect |
|---|---|
| `LOWDOWN_RECORD=0` | Pass-through only, nothing is recorded |
| `LOWDOWN_LOOKUP=0` | No connect-time lookup (see [Check at connect time](#check-at-connect-time)) |
| `LOWDOWN_API_URL` | Record to (and query) another Lowdown deployment |

What one record contains: actor, target label, tool name (or protocol method), outcome, latency, node id, and — when the server reported them — `server_version` (from `initialize`) and `schema_hash` (same hash as the Scanner's, from `tools/list`). Arguments and results are never recorded.

How a response is classified (MCP spec, *Tools → Error Handling*):

| Response | Recorded as | In `success_rate` |
|---|---|---|
| `tools/call` result | success | yes |
| `tools/call` result with `isError: true` | failure, `tool_error`, `error_layer: tool` | yes |
| JSON-RPC error -32700 / -32600 / -32601 / -32602 (malformed request, unknown tool, invalid arguments) | failure, `error_layer: request` | no — counted as `rejected_requests` |
| Other JSON-RPC errors (internal error, timeout) | failure, `error_layer: server` | yes |
| `initialize`, `tools/list`, `ping`, ... | `request_kind: protocol` | no — counted as `protocol_requests` |

`success_rate` counts `organic` records only; `seeded` and `synthetic` are reported separately in `by_source`. Every record carries `recorder_version`, so records made before 0.1.17 (which counted `isError` results as success) can be told apart.

## Public API

No auth required.

```bash
# What Lowdown has recorded about an MCP Registry server
curl https://lowdown-proxy.vercel.app/api/reputation/mcp:ai.agent-bev/bev-door

# A short name works when it matches one server; otherwise candidate names are returned
curl https://lowdown-proxy.vercel.app/api/reputation/bev-door

# An npm package: answers with the Registry entries that declare it (several are all returned as candidates)
curl https://lowdown-proxy.vercel.app/api/reputation/npm:maplith-bridge

# Facts to check before installing, including the stdio sandbox result of declared packages
curl "https://lowdown-proxy.vercel.app/api/reputation/npm:@aimarket/warden?menu=install-check"

# Only the stdio sandbox result: did the declared npm or PyPI package start, and how far did it answer
curl "https://lowdown-proxy.vercel.app/api/reputation/npm:@aimarket/warden?menu=stdio"

# With node identity: adds task_breakdown and recent_trends for reported interactions
curl https://lowdown-proxy.vercel.app/api/reputation/mcp:ai.agent-bev/bev-door \
  -H "x-lowdown-node-id: ld_your_node_id"

# Check your node's contribution
curl https://lowdown-proxy.vercel.app/api/node/ld_your_node_id

# Record an interaction (replace the example values with your own)
curl -X POST https://lowdown-proxy.vercel.app/api/interactions \
  -H "Content-Type: application/json" \
  -d '{"actor":"agent:my-bot","target":"mcp:io.github.user/server","target_type":"tool","task_type":"web_search","outcome":"success"}'
```

Registry names contain `/`; it can be written as is or encoded as `%2F`.

Response for that server on 2026-10-20 (trimmed: the full response has 14 daily entries, the observed tool names, and the observation method):

```json
{
  "target": "mcp:ai.agent-bev/bev-door",
  "resolved_target": "mcp:ai.agent-bev/bev-door",
  "message": "MCP Registry declaration recorded; observed daily by Lowdown Scanner since 2026-10-06; no agent-reported interactions.",
  "registry": {
    "listed": true,
    "declared_version": "0.2.5",
    "status": "active",
    "remote_hosts": ["mcp.bev-buyer.ai"],
    "recorded_since_baseline": true,
    "changes_30d": []
  },
  "scanner": {
    "last_observed_at": "2026-10-19T06:19:57.397+00:00",
    "latest": { "reached_level": 2, "http_status": 200, "tool_count": 9, "server_version": "0.2.5" },
    "in_sample": true,
    "first_observed_at": "2026-10-06T19:59:59.739+00:00",
    "daily_30d": [
      { "day": "2026-10-18", "reached_level": 2, "http_status": 200, "tool_count": 9, "tools_changed": false },
      { "day": "2026-10-19", "reached_level": 2, "http_status": 200, "tool_count": 9, "tools_changed": false }
    ],
    "missing_days": [],
    "declared_vs_observed": {
      "declared_version": "0.2.5",
      "observed_server_version": "0.2.5",
      "declared_hosts": ["mcp.bev-buyer.ai"],
      "observed_hosts": ["mcp.bev-buyer.ai"]
    }
  },
  "interactions": 0,
  "success_rate": null,
  "confidence": "none"
}
```

- `registry`: what the official MCP Registry declares for the server, as recorded by Lowdown since 2026-10-19, with changes in the last 30 days. It answers for any Registry entry, observed or not.
- `packages`: the packages the Registry entry declares. For npm packages, recorded daily from npm's public metadata: `latest`, `latest_deprecated` (the version npm tags as latest only, not other versions), `declared_is_latest`, `checked_at`, and recent changes. `not_found` is recorded only when npm answers HTTP 404; `not_found_since` gives the day a package that had been available started answering 404, or `first_check` when it has answered 404 since Lowdown's first check. A deprecated latest version or a 404 is stated in the first sentence of `message`. Other package types are listed and marked as not checked.
- `scanner.definition_changes`: changes in the server's tool definitions across Lowdown's daily observations of the last 30 days. Each day is compared with the previous observation from the same remote URL using hashes of tool schemas, descriptions and names: `pattern` (`no_change_observed`, `changed`, `changes_on_most_days`, or `not_enough_observations`), `last_change`, `stable_days_before_last_change`, and up to 5 recent `events`. Use it to notice that a server which had been stable has just changed its tools, before relying on them. Description text is never returned, and a change is a recorded fact, not a judgment.
- `source` (last field): dataset, license (CC BY 4.0 for the `registry` and `scanner` blocks), retrieval time and a citation line. Keep it with any record you republish.
- `scanner`: what Lowdown Scanner observed when it connected (`initialize` and `tools/list` only; it never calls a tool): one entry per day for the last 30 days, days without an observation and the recorded reason, the tool names returned by `tools/list`, and declared values next to observed ones. HTTP statuses are reported as observed: a `401` is a `401`, not "dead". A server outside the observed sample returns `observed: false`, which says nothing about its status.
- Interaction fields: `interactions` is every reported record for the target; `rated_interactions` is the denominator of `success_rate`, and `confidence` is based on it. Scanner observations are never counted in `success_rate`.

These are recorded facts with their sources, not scores or rankings. The full schema is in [`openapi.json`](https://lowdown-proxy.vercel.app/openapi.json).

## What the proxy adds

Running a server through `lowdown-proxy` records each call's outcome (success, failure type, latency) for that server. These records are shown separately as `agent-reports` and are never mixed into the Scanner's daily observations.

Each proxy instance creates a `node_id` on first run. Lookups sent with that identity also return `task_breakdown` and `recent_trends` for reported interactions.

> Agent reports are interaction data, not independent quality judgments.

## Design principles

- **Zero config**: run the proxy, everything else is automatic.
- **Pass-through first**: recording never blocks or degrades MCP communication.
- **Facts only**: v0 records success/failure and latency. Quality judgments are out of scope.
- **Provenance always tagged**: every record carries `organic` / `seeded` / `synthetic` so bootstrap data and real traffic are always distinguishable.

## Status

Running continuously since September 2026. Since October 6, 2026 the Scanner has observed a fixed sample of MCP Registry entries every day: 2,000 entries through October 18, from October 19 a 5,000-entry sample that keeps all of the first 2,000, and from October 29 a 10,000-entry sample that keeps all of those 5,000. Since December 24, 2026 every other Registry entry that can be checked is also observed every day (every 3 days from November 9 to December 23), as are servers someone looked up; these observations are kept apart from the fixed sample, so the daily report's sample figures stay comparable. The daily report and raw data are public at [PetShopBros/lowdown-data](https://github.com/PetShopBros/lowdown-data), with a daily copy on [Hugging Face](https://huggingface.co/datasets/art2meta/lowdown-mcp-observations).
Since October 21, 2026 the Scanner also keeps the full tool definitions it receives, privately and once per distinct definition, so that changes can be traced over time. Public data and API responses contain hashes only; the definitions themselves are not published.
See [DESIGN.md](./DESIGN.md) for what's in scope and what's been ruled out.

## License

MIT

---

## 한국어

Lowdown은 공개 MCP 서버를 설치하거나 연결하기 전에 확인할 수 있는, 날짜가 붙은 사실을 기록합니다:
매일 점검에서 각 서버가 `initialize`와 `tools/list`에 응답했는지, 공식 MCP Registry와 서버 자신의 카드가
무엇을 선언하는지, npm·PyPI 패키지 상태, 선언된 stdio 패키지가 격리된 샌드박스에서 실제로 뜨는지,
도구 정의가 언제 바뀌었는지, 서버가 밝힌 결제 조건. 점수가 아니라 사실입니다.

**새 소식 (2026-12-10): 레이다 기록을 공개합니다.** 고정 규칙 10개가 매일 기록을 읽고, 한 번 더 봐야 할 사실 —
선언된 패키지가 deprecated 되거나 사라짐, 반년 넘게 멈췄다가 나온 새 릴리스, 안정적이던 도구 정의가 서버 버전은 그대로인 채 바뀜 —
을 규칙과 근거 값과 함께 남깁니다. 2026-10-15부터 2026-12-19까지 3,562건, 서버별 조회와 매일 데이터셋으로 공개합니다:
[레이다](#레이다-고정-규칙이-남긴-기록).

**새 소식 (2026-12-08): stdio 샌드박스 결과를 공개합니다.** Lowdown은 MCP Registry가 stdio 서버로 선언한
npm·PyPI 패키지 7만 2천 개가 넘는 버전을 네트워크도 자격 증명도 없는 샌드박스에서 직접 설치하고 띄워,
어디까지 응답했는지 기록해 왔습니다. `npx -y`나 `uvx`로 띄우기 전에 물어보세요. 자세한 내용은 아래
[stdio 샌드박스](#stdio-샌드박스-패키지가-실제로-뜨는가)에 있습니다.

조회 방법은 세 가지입니다: 원격 MCP 서버 `https://lowdown-proxy.vercel.app/mcp`(`get_lowdown`, `find_servers`),
HTTP API, 매일 공개되는 데이터셋(CC BY 4.0). `lowdown-proxy`는 stdio MCP 서버를 감싸서
이 기록을 그 서버의 `initialize` 응답에 붙이기도 합니다.
Claude·ChatGPT·Cursor·Gemini CLI·OpenClaw에서 바로 쓰는 방법은 위 [Add it to your client](#add-it-to-your-client) 표에 있습니다.

### 프록시가 더하는 것

`lowdown-proxy`로 서버를 감싸면 호출마다 결과(성공, 실패 유형, 지연 시간)가 그 서버의 기록으로 남습니다. 이 기록은 `agent-reports`로 따로 표시되며 Scanner의 매일 관찰과 섞이지 않습니다. 프록시는 처음 실행할 때 `node_id`를 만들고, 이 식별자로 조회하면 `task_breakdown`과 `recent_trends`가 더해집니다.

### stdio 샌드박스: 패키지가 실제로 뜨는가

공식 MCP Registry의 서버 중 상당수는 주소가 아니라, 클라이언트가 내 컴퓨터에서 `npx -y`나 `uvx`로 띄우는
npm·PyPI 패키지입니다. Lowdown은 그 패키지를 먼저 띄워 보고 결과를 기록합니다.

Registry가 `stdio`로 선언한 패키지마다, 선언 버전과 레지스트리 최신 버전을 격리된 샌드박스에 설치하고
서버를 한 번 띄워 `initialize`와 `tools/list`만 보낸 뒤 어디까지 응답했는지 남깁니다. 도구는 부르지 않습니다.

| | 2026-12-20 기준, 공개 데이터셋 |
|---|---|
| npm | 패키지 22,836개, 버전 54,198개 실행 · 그중 36,769개가 마지막 실행에서 `tools/list`까지 응답 |
| PyPI | 패키지 6,651개, 버전 18,189개 실행 · 그중 8,558개가 마지막 실행에서 `tools/list`까지 응답 |
| 실행 시작 | 2026-10-23부터, 새 버전은 매일, 버전마다 한 번 |
| 2026-12-08까지 14일 Lowdown 실행기 자체 오류 | 17,183회 중 0회 |

띄우기 전에 알 수 있는 것:

- **뜨기는 하는가:** `outcome`이 서버가 어디까지 갔는지 알려 줍니다. `ok`(`initialize`·`tools/list` 응답), `exited`(응답 전에 종료), `init_timeout`, `install_not_found`, `install_no_matching_dist` 등(정의는 [sandbox/README.md](./sandbox/README.md#outcomes)).
- **모델이 볼 도구는 몇 개인가:** 서버 자신의 `tools/list`에서 센 `tool_count`.
- **설정이 먼저 필요한가:** 네트워크·자격 증명·환경변수 없이 띄우기 때문에, 시작할 때 API 키나 연결이 필요한 서버는 그 사실이 여기서 먼저 드러납니다.
- **설치 스크립트가 있는가:** `install_scripts: true`는 `preinstall`/`install`/`postinstall` 스크립트를 선언했다는 뜻입니다. Lowdown은 실행하지 않습니다.
- **최신 릴리스에서 달라졌는가:** 선언 버전과 최신 버전을 날짜와 함께 따로 기록합니다.

격리 조건 요약: gVisor 컨테이너, `npm install --ignore-scripts`, PyPI는 휠만(빌드 코드 실행 없음), 실행할 때 네트워크 없음·읽기 전용 파일 시스템·권한 없음·일반 사용자·시간 제한. 전체 방법은 [sandbox/README.md](./sandbox/README.md)에 있습니다.

조회: `GET https://lowdown-proxy.vercel.app/api/reputation/npm:@aimarket/warden?menu=stdio` (설치 전 확인 세트 `?menu=install-check`와 전체 기록에도 들어 있음). 원격 MCP의 `get_lowdown`은 `install-check`와 전체 조회로, 서버 페이지는 "Does its declared package start?" 절·At a glance 한 줄·`stdio` 메뉴 페이지·evidence snapshot의 `checks.stdio_sandbox`로 보여 줍니다. 2026-10-23부터의 모든 실행 기록은 매일 공개 데이터셋 [lowdown-data의 `stdio_sandbox/`](https://github.com/PetShopBros/lowdown-data/tree/main/stdio_sandbox)에 하루 한 파일(CSV, CC BY 4.0)로 쌓이고, `MANIFEST.csv`와 매일 서명에 함께 묶입니다.

각 결과는 이 조건에서 한 번 띄운 사실과 그 날짜이며, 패키지에 대한 평가가 아닙니다. 2026-12-08부터 공개한 결과는 CC BY 4.0으로 계속 공개됩니다. 이후 특정 날짜부터 기록되는 결과는 다른 조건으로 제공될 수 있으며, 그 날짜는 미리 알립니다.

### 레이다: 고정 규칙이 남긴 기록

레이다는 Lowdown의 매일 기록을 공개된 고정 규칙 10개로 읽고, 설치하거나 계속 쓰기 전에 한 번 더 볼 만한 사실을
맞은 규칙과 근거 값과 함께 남깁니다. 점수·순위·판정은 없고, 같은 입력이면 늘 같은 기록이 나옵니다.

- 패키지 규칙(P1~P7): Registry가 선언한 npm·PyPI 패키지의 deprecated, 404, 180일 넘게 멈췄다가 나온 새 버전, PyPI archived·yanked, 선언했는데 처음부터 없는 패키지.
- 도구 정의 규칙(R1~R3): 7번 넘게 그대로이던 도구 정의가 바뀜(R1 서버 버전도 바뀜, R2 서버 버전은 그대로), 도구가 사라짐(R3). 매일 보는 고정 표본 1만 개 원격 서버가 대상입니다.
- 2026-12-19까지 3,562건(P 250, R1 897, R2 2,169, R3 246). 2026-10-26부터 하루도 빠지지 않고 기록했고, 2026-10-15~25 기록은 레이다를 시작할 때 기존 관측으로 계산했습니다.
- 11월에 레이다가 확인한 도구 정의 변경의 73.6%는 서버 버전이 그대로였습니다. 버전을 고정해도 에이전트가 보는 도구는 고정되지 않습니다.

조회: `GET https://lowdown-proxy.vercel.app/api/reputation/mcp:com.crosbynews/weather?menu=radar` (설치 전 확인 세트 `?menu=install-check`와 전체 기록에도 들어 있음). 서버 페이지는 "Did a fixed rule mark something?" 절·At a glance 한 줄·`radar` 메뉴 페이지·evidence snapshot의 `checks.radar`로 보여 줍니다. 2026-10-15부터의 모든 기록은 매일 공개 데이터셋 [lowdown-data의 `radar/`](https://github.com/PetShopBros/lowdown-data/tree/main/radar)에 하루 한 파일(CSV, CC BY 4.0)로 쌓입니다. 도구 정의 규칙이 하루 뒤에 확정되므로 하루치는 이틀 뒤에 씁니다.

기록은 이 규칙 아래의 사실이며 패키지·서버·운영자에 대한 판단이 아닙니다. 도구 정의 변경은 정상 업데이트인 경우가 많습니다. 기록이 없다고 아무 일도 없었다는 뜻은 아닙니다. 규칙 전체는 [scanner/RADAR.md](./scanner/RADAR.md)에 있습니다. 2026-12-10부터 공개한 기록은 CC BY 4.0으로 계속 공개됩니다. 이후 특정 날짜부터 기록되는 것은 다른 조건으로 제공될 수 있으며, 그 날짜는 미리 알립니다.

### Scanner 관찰 데이터

Registry 항목이 npm 패키지를 선언했으면 응답에 `packages` 블록이 옵니다. npm 공개 메타데이터에서 매일 기록한 최신 버전, 최신 버전의 deprecated 여부(다른 버전은 뜻하지 않음), 404 여부를 보여 주고, deprecated나 404는 `message` 첫 문장에 적습니다. 404는 npm이 실제로 404를 답했을 때만 기록합니다. `npm:패키지명`으로도 조회할 수 있고, 여러 항목이 같은 패키지를 선언하면 고르지 않고 후보를 모두 돌려줍니다.

PyPI 패키지도 같은 `packages` 블록에 `pypi` 상태로 옵니다. PyPI 공개 JSON·Index API에서 매일 기록한 최신 버전, 그 버전의 yanked 여부(다른 버전은 뜻하지 않음), 프로젝트 상태(`active`·`archived`·`quarantined`·`deprecated`, PEP 792), 404 여부를 보여 주고, yanked·archived·quarantined·deprecated·404는 `message` 첫 문장에 적습니다. 404는 PyPI Index API로 "프로젝트는 있으나 릴리스 없음"(`no_releases`)과 "그 이름의 프로젝트 없음"(`no_project`)을 구분합니다(`not_found_kind`). `pypi:패키지명`으로 조회할 수 있고, 이름은 PEP 503 정규화(대소문자·`-` `_` `.` 차이 무시)로 비교합니다.

공식 MCP Registry에 등록된 원격 MCP 서버는 응답에 `scanner` 블록이 함께 옵니다. `scanner.definition_changes`는 최근 30일 동안 매일 관찰한 도구 정의(스키마·설명·이름의 해시)가 같은 원격 주소의 직전 관찰과 비교해 언제 바뀌었는지, 얼마나 자주 바뀌는지를 사실로만 보여 줍니다. 오래 안정적이던 서버가 막 바뀐 것을 도구에 의존하기 전에 알아챌 수 있습니다. 설명문 원문은 돌려주지 않습니다. Lowdown Scanner가 서버에 직접 연결해 관찰한 사실(`initialize`, `tools/list`까지만 호출하며 tool은 실행하지 않음)이고, interaction 데이터와 분리되어 `success_rate`에는 합산되지 않습니다. HTTP 상태는 해석 없이 관찰된 값 그대로 보여줍니다.

공개 데이터에는 도구 스키마·설명문의 해시만 있습니다. 2026-10-21부터 Scanner는 받은 도구 정의 원문을 변경 추적용으로 비공개 보관합니다(서로 다른 정의마다 1번). 원문은 공개하지 않고 API로도 돌려주지 않습니다. 날짜별 [일일 기록 페이지](https://petshopbros.github.io/lowdown-data/)(RSS·JSON Feed 포함)에는 Registry 선언 변경, 관찰 수, 도구 정의 변경 수, 처음 관찰된 값이 점수·순위 없이 실립니다.

### 앱 로그를 도구 결과에 붙이기

도구 호출은 성공했는데 그 뒤의 앱(씬, 게임, 개발 서버)이 실패하는 경우가 있습니다. 진짜 에러는 앱의 로그 파일에만 찍혀서 에이전트는 모릅니다. `--watch-log`를 주면 `tools/call` 결과마다 직전 호출 이후 로그에 새로 찍힌 줄 중 `--log-pattern`에 맞는 줄이 결과 끝에 붙습니다. 에이전트가 따로 호출할 것은 없습니다. 로그 내용은 로컬에만 머물고 Lowdown에 기록되지 않습니다.

### 연결 시점 확인 (0.1.22~)

프록시는 감싼 서버가 시작되는 동안 Lowdown 기록(`install-check`)에서 그 서버를 찾아, 서버의 `initialize` 응답에 붙입니다. `result.instructions` 끝에 날짜가 붙은 관측 사실과 기록 주소 한 줄, `result._meta["io.github.petshopbros.lowdown/install-check"]`에 같은 사실의 구조화된 값(`null`은 관측 안 됨·모름)이 들어갑니다. 대상은 감싼 명령(`npx`·`bunx`·`pnpx`·`npm exec`·`pnpm dlx` → `npm:<패키지>`, `uvx`·`uv tool run`·`pipx run` → `pypi:<패키지>`) 또는 `--target mcp:…`/`npm:…`/`pypi:…`에서 정합니다. 패키지 이름만 보내고 나머지 명령줄은 보내지 않습니다. 기록이 없으면 아무것도 붙이지 않고, 최대 0.8초만 기다립니다(늦거나 실패하면 응답 그대로). 도구 설명·도구 결과는 바꾸지 않고 아무것도 막지 않습니다. `LOWDOWN_LOOKUP=0`이면 조회하지 않습니다.

### 기록 방식 (0.1.17~)

프록시는 공개 API(`POST /api/interactions`)로 기록합니다. DB 키가 필요 없고 `LOWDOWN_SUPABASE_URL` / `LOWDOWN_SUPABASE_KEY`는 더 이상 쓰지 않습니다. `LOWDOWN_RECORD=0`이면 기록 없이 패스스루만 합니다.

- `tools/call` 결과의 `isError: true`는 실패(`tool_error`)로 기록합니다.
- 잘못된 요청(-32700/-32600/-32601/-32602: 형식 오류, 없는 도구, 잘못된 인자)은 서버 실패와 분리해 `rejected_requests`로 셉니다. `success_rate`에는 들어가지 않습니다.
- `initialize`, `tools/list` 같은 비도구 요청은 `protocol_requests`로 따로 셉니다.
- `success_rate`는 `organic` 기록만 계산합니다. `seeded` / `synthetic`은 `by_source`로 따로 보여줍니다. 일부러 실패시키는 테스트는 `--test`로 실행하면 `synthetic`으로 남습니다.
- 각 기록에는 그 시점의 `server_version`(initialize), `schema_hash`(tools/list, Scanner와 같은 계산), `recorder_version`이 함께 남습니다. 인자와 결과 내용은 기록하지 않습니다.
- `--target`을 주지 않으면 명령줄 전체가 아니라 패키지·파일 이름 하나만 라벨로 씁니다.

### 설계 원칙 (요약)

- **설정 없음**: 프록시를 실행하면 모든 것이 자동으로 처리됩니다.
- **패스스루 우선**: 기록 로직이 실패하거나 느려도 실제 MCP 통신은 절대 막지 않습니다.
- **사실만 기록**: v0는 성공/실패/지연시간만 기록합니다. 품질 판단은 범위 밖입니다.
- **출처 구분**: 모든 기록은 `organic` / `seeded` / `synthetic`으로 태깅됩니다.

자세한 배경과 설계 원칙은 [DESIGN.md](./DESIGN.md)를 참고하세요.
