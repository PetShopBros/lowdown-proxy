# Lowdown stdio sandbox

Lowdown Scanner probes remote (`streamable-http`) servers. The sandbox covers the other half of the official MCP Registry: servers declared as **npm or PyPI packages with `stdio` transport**. It installs each package in an isolated container, starts it, and sends `initialize` and `tools/list` only. It never calls a tool.

It runs on a separate, disposable server. It does not run on GitHub Actions.

**Public since 2026-12-08.** Before an agent runs `npx -y <package>` or `uvx <package>`, it can ask Lowdown what happened when Lowdown started that exact version itself:

| | as of 2026-12-08 |
|---|---|
| npm | 45,931 versions of 20,958 packages run; 30,994 answered `tools/list` |
| PyPI | 14,682 versions of 6,011 packages run; 6,783 answered `tools/list` |
| Lowdown's own runner errors, last 14 days | 0 of 17,183 runs |

```bash
curl "https://lowdown-proxy.vercel.app/api/reputation/npm:@aimarket/warden?menu=stdio"
```

Each answer says how far the server got (`outcome`, `reached_level`), how many tools it listed, whether the package declares install scripts, which version was run (declared or latest) and when. A server that needs an API key or a network connection at start-up shows that here, before anyone wires it into a client. Where the results appear and under which terms: [Publication](#publication).

## Status

- First full pass completed on 2026-11-09. Runner 0.3.0 has run since 2026-10-25; the first runs on 2026-10-23 and 2026-10-24 used 0.1.0 to 0.2.1.
- Scope on 2026-11-09: 9,837 npm packages (18,101 package versions) and 1,763 PyPI packages (3,968 package versions) declared with `stdio` transport in the official MCP Registry. A package counts as two versions when its declared version and its latest release differ.
- After the first full pass, each daily batch runs new package versions and retries only.
- Scale on 2026-12-08 (`sandbox_summary`, latest run per `package@version`): 45,931 npm versions of 20,958 packages and 14,682 PyPI versions of 6,011 packages, including versions that are no longer the declared or latest version. 30,994 npm versions and 6,783 PyPI versions answered `tools/list` on their latest run.
- Since 2026-12-08 the results are public: the lookup API (`?menu=stdio`, and inside `install-check` and the full record), the remote MCP `get_lowdown` (`install-check` and the full record), the server pages, and the daily dataset files (`stdio_sandbox/`, one file per UTC day from 2026-10-23).
- Terms: results published from 2026-12-08 are released under CC BY 4.0 and stay published. Results recorded after a later date may be offered under different terms; that date will be announced in advance.

This page is the specification: what is run, under which conditions, and what each result means.

## What is recorded

For each `npm:<package>@<version>`:

- how far the server answered: `outcome` and `reached_level` (0 = no `initialize` answer, 1 = `initialize`, 2 = `tools/list`)
- exit code or signal when the process ended early, timings
- the same fields the remote Scanner records: capabilities, protocol version, server version, tool count, `schema_hash`, `desc_hash`, `names_hash`, `tool_set_hash`
- full tool definitions go to the same private tables as the Scanner (`scanner_tool_defs`, `scanner_tool_set_versions`)

Packages are installed with `--ignore-scripts`, so `preinstall`/`install`/`postinstall` scripts never run. When a package declares one, `metadata.install_scripts` is `true`; a package that downloads its binary in such a script will not start here, and the record says why it may not have.

Not recorded: stderr or log text (byte count only), anything the package prints that is not JSON-RPC (line count only).

The server is started the way its Registry entry says to start it: the fixed values of its declared `packageArguments` (for example `mcp` or `--stdio`) are passed. Secret arguments, template values and required arguments without a fixed value are not passed; their count is recorded (`args_unsatisfied`). It gets **no environment variables, no credentials, and no network**; the number of declared required and secret environment variables is recorded. A server that needs an API key or a network connection at startup records that fact (`exited`, `init_error`, ...). These are observations of one start under these conditions, not judgments. Each run row keeps the exact arguments used (`args`) and the Registry entry they came from (`registry_name`).

### Which versions

For every Registry entry whose package line is `npm <package> <version> stdio`:

1. the declared version, when it is an exact version (`declared`)
2. npm's current `latest` (`npm_latest`), which is what `npx -y <package>` would run

Equal versions are merged. Each `package@version` runs once (transient failures are retried; see below). Newest changes first.

### Outcomes

| outcome | meaning | retried |
|---|---|---|
| `ok` | answered `initialize` and `tools/list` | no |
| `install_not_found` | npm E404 | no |
| `install_version_not_found` | npm ETARGET / ENOVERSIONS, also after one more try with `--prefer-online` in the same run | no |
| `install_failed` | other npm error (`install_error_code`) | no |
| `install_timeout` | install over 180 s | 2 tries |
| `install_network` | network or registry error | 3 tries |
| `no_bin` | the package declares no executable | no |
| `bin_ambiguous` | several executables, none named like the package (npx can't choose either) | no |
| `exited` | process ended before answering `initialize` | no |
| `init_timeout` | no `initialize` answer in 30 s | 2 tries |
| `init_error` / `init_invalid` | JSON-RPC error / not a result object | no |
| `exited_after_init` | ended before answering `tools/list` | no |
| `list_timeout` / `list_error` / `list_invalid` | `tools/list` not answered in 15 s / error / no tools array | no |
| `output_limit` | stdout over 4 MB | no |
| `runner_error` | our side (Docker) | 3 tries |

## Isolation

| | install container | run container |
|---|---|---|
| runtime | gVisor (`runsc`) | gVisor (`runsc`) |
| network | bridge, egress limited (below) | none |
| package code executed | no (`npm install --ignore-scripts`) | yes |
| filesystem | read-only root, `/work` (this package only), `/cache` (npm cache) | read-only root, `/work` read-only, 64 MB `/tmp` |
| user | uid 10001, all capabilities dropped, `no-new-privileges` | same |
| limits | 1 GB memory, 1 CPU, 256 pids, 180 s | 512 MB memory, 1 CPU, 128 pids, `timeout -s KILL` inside the container |
| environment | `HOME=/tmp` and npm settings | `HOME=/tmp` only |
| arguments | package spec only | fixed values of declared `packageArguments` |

Egress from containers (`egress.sh`): DNS to the host's resolver is allowed; cloud metadata (169.254.0.0/16), private ranges and the host itself are dropped. `--self-test` checks all of this before the first run.

The database key lives only in `/etc/lowdown/sandbox.env` (root, 600) and in the runner process. Containers receive no key. Use a dedicated Supabase secret key for this server so it can be deleted alone. Supabase secret keys are not scoped (each has full access), so the key is kept out of every container.

## Server

Ubuntu 24.04, 2 GB RAM, 2 vCPU. Nothing on the server is state worth keeping: results are written to Supabase as they come in. To rebuild, create a new server, clone this repo and run `setup.sh`.

```bash
sudo git clone https://github.com/PetShopBros/lowdown-proxy /opt/lowdown/lowdown-proxy
sudo bash /opt/lowdown/lowdown-proxy/sandbox/setup.sh
```

`setup.sh` prints the remaining steps: key, SQL (`supabase/sandbox.sql`), `--self-test`, `--plan`, a first run of 10, then the daily timer (06:47 KST).

Defaults: 2 targets at a time, 4 h budget, up to 1,500 targets per day (the budget is the real limit: targets not reached roll over to the next day, newest first). Check that `/etc/lowdown/sandbox.env` does not still set `SANDBOX_MAX_TARGETS=400`. npm requests go through a shared cache with `--prefer-offline`. When an install answers ETARGET/ENOVERSIONS, the cached package information may predate the version, so the install is tried once more with `--prefer-online` and `metadata.install_retry` is `prefer_online`. Runs before runner 0.2.2 did not do this.

## Monitoring

- `sandbox_batches`: one row per run (start, end, outcome counts, note)
- `.github/workflows/sandbox-watchdog.yml`: opens an issue when no run started in 36 h
- AWS budget alert (USD 15/month)

Stop: `sudo systemctl disable --now lowdown-sandbox.timer`. Delete the server at any time; nothing is lost.

## On-time start of GitHub workflows

GitHub's scheduled runs (`schedule`) can start hours late or be dropped under load. This server also starts the daily `scanner`, `npm`, `pypi`, `smoke` and `ops-summary` workflows at their set times by calling GitHub's `workflow_dispatch` API with `daily=true`, the same as pressing **Run workflow**. The work still runs on GitHub Actions.

| timer | workflow | time |
|---|---|---|
| `lowdown-dispatch-scanner.timer` | `scanner.yml` | 01:17 UTC (10:17 KST) |
| `lowdown-dispatch-npm.timer` | `npm.yml` | 19:37 UTC (04:37 KST) |
| `lowdown-dispatch-pypi.timer` | `pypi.yml` | 20:37 UTC (05:37 KST) |
| `lowdown-dispatch-smoke.timer` | `smoke.yml` | 03:07 UTC (12:07 KST) |
| `lowdown-dispatch-ops-summary.timer` | `ops-summary.yml` | 03:37 UTC (12:37 KST) |
| `lowdown-dispatch-skills-collect.timer` | `PetShopBros/lowdown-skills` `collect.yml` | 05:37 UTC (14:37 KST) |
| `lowdown-dispatch-rgb-all.timer` | `PetShopBros/lowdown-rgb` `observe.yml` (scope all) | 02:41 UTC (11:41 KST) |
| `lowdown-dispatch-rgb-p1.timer` | `PetShopBros/lowdown-rgb` `observe.yml` (scope P1) | 08:41, 14:41, 20:41 UTC |

- The workflows keep their own schedules as a backup. A scheduled run does nothing when the day's work is already done (`scanner`: today's observations exist; `npm`/`pypi`/`smoke`/`ops-summary`: a `daily (dispatch)` run succeeded in the last 20 hours). If this server is down, the schedule runs as before.
- Tokens: one fine-grained token per repository, each with access to that repository only and **Actions: Read and write** (`GITHUB_DISPATCH_TOKEN` for this repository, `GITHUB_DISPATCH_TOKEN_SKILLS` for lowdown-skills, `GITHUB_DISPATCH_TOKEN_RGB` for lowdown-rgb), in `/etc/lowdown/dispatch.env` (root, 600). `dispatch.sh` uses only the token that matches the name it was given. It is read by systemd and used only by `dispatch.sh`, which runs as a temporary user; it never enters a container.
- Missed times are not caught up after a reboot (`Persistent=false`); the backup schedule covers that day.
- `sandbox-watchdog.yml` checks that each `daily (dispatch)` run was created within 5 minutes before to 60 minutes after its time, and opens an issue otherwise. It stays on GitHub's schedule only (independent of this server), twice a day since a whole scheduled day was dropped on 2026-12-02.

Install on an existing server: `sudo bash sandbox/dispatch-setup.sh` and follow its steps.

## PyPI (runner 0.3.0)

Same rules, different install step:

- install container: `pip install --target /work/site --only-binary=:all: <package>==<version>`. **Wheels only**: a source distribution would run the package's build code during install, so none is accepted, for the package or its dependencies. Wheel installation unpacks files; no package code runs. The image has no compiler.
- which versions: the declared version when it is exact (PEP 440 release, optional `aN`/`bN`/`rcN`/`.postN`/`.devN`), and PyPI's current latest (`pypi_latest`) unless that release is yanked or the project is quarantined. Names are matched after PEP 503 normalization.
- which executable: the package's **own** `[console_scripts]` (from its `dist-info/entry_points.txt`), not scripts installed by its dependencies. One script: that one. Several: the one named like the package. Otherwise `bin_ambiguous`; none: `no_bin`.
- run container: same as npm (gVisor, no network, read-only `/work`, 64 MB `/tmp`), plus `PYTHONPATH=/work/site`, `PYTHONDONTWRITEBYTECODE=1`, `PYTHONUNBUFFERED=1`.
- `install_no_matching_dist` (PyPI only): no wheel for this environment (Linux, Python 3.12) or no such version. With wheels only, pip cannot tell those apart.
- Packages that only work with another Python version, or only ship source, are recorded as such; that is a fact about this environment, not about the package.

If the Python image is not built on a server, PyPI targets are skipped (`note: pypi skipped: image ... not found`) and npm runs as before. `SANDBOX_PYPI=0` turns PyPI off.

## Behavior observation (`--observe`, private)

A second, separate pass over targets that reached `tools/list` (`ok`) in the regular run. It installs the same way and runs the same start-up (`initialize` + `tools/list`), with one difference: the run container uses the `runsc-observe` runtime, which is the same gVisor runtime with syscall tracing on (`execve, execveat, connect, socket, sendto, sendmsg, openat, open`). Isolation is unchanged: no network, read-only filesystem, no capabilities, uid 10001.

From the trace, `sandbox/observe-lib.ts` records what the server attempted, as facts with their result:

| kind | target | result |
|---|---|---|
| `exec` | program path; arguments in `detail` (secret-like values masked, 200 chars) | `ok` |
| `connect` | `address:port` or `unix:path` | `unreachable`, `not_found`, ... |
| `dns_attempt` | resolver `address:53` (the queried name is not in the trace) | `unreachable`, ... |
| `credential_open` | path matching a credential location (`.ssh/`, `.aws/credentials`, `.npmrc`, `.env`, `/proc/*/environ`, ...) | `opened`, `not_found`, `denied` |

Excluded: the harness's own start-up (entrypoint → `timeout` → bin → interpreter, matched by pid and exact arguments, not by name) and glibc address-sorting connects (`Port: 0`, `AF_UNSPEC`). Other file opens are counted, not listed. Environment variables are never parsed or stored.

No verdicts are made. Results go to `sandbox_observe_runs` / `sandbox_observe_events` (RLS on, no policies). The raw trace is read from `/var/log/lowdown-strace` (root:lowdown 770) and deleted right after parsing; leftovers are deleted at the start and end of each pass. The pass skips itself while the regular run is in progress and writes nothing to `sandbox_runs`, `sandbox_state` or `sandbox_batches`.

```bash
sudo systemd-run --uid=lowdown --gid=lowdown -p EnvironmentFile=/etc/lowdown/sandbox.env -p WorkingDirectory=/opt/lowdown/lowdown-proxy --wait --pipe /usr/local/bin/node /opt/lowdown/lowdown-proxy/sandbox/runner.ts --observe --limit=5
```

Daily: `lowdown-observe.timer`, 12:17 KST, up to 200 targets (`SANDBOX_OBSERVE_LIMIT`), 2 h budget (`SANDBOX_OBSERVE_BUDGET_MIN`).

## Publication

Published on 2026-12-08: a summary of the latest run per `package@version` (`sandbox_summary`: registry, package, version, which version it was run as, `outcome`, `reached_level`, `tool_count`, `install_scripts`, runner version, date). Tool names, tool definitions, hashes, arguments, environment variable names and stderr are not in the summary and are not published.

Where it appears:

- `GET /api/reputation/{target}`: the `sandbox`, `sandbox_note` and `sandbox_terms` fields, for the npm and PyPI packages the target's Registry entry declares. Each package shows up to two rows: the declared version and the registry's latest version, when those were run. A declared package without a row has not been run yet.
- `?menu=stdio`, and inside `?menu=install-check` and the full record.
- The remote MCP server: `get_lowdown` with `install-check` or without a menu.
- Server pages: a section and an "At a glance" line when there is a result, the `stdio` menu page, and `checks.stdio_sandbox` in the evidence snapshot.
- Daily dataset ([PetShopBros/lowdown-data](https://github.com/PetShopBros/lowdown-data), copied to Hugging Face): `stdio_sandbox/daily/YYYY/MM/YYYY-MM-DD.csv.gz`, one row per run, from 2026-10-23, written by the daily backup for each closed UTC day and listed in `MANIFEST.csv` (signed daily with the other archive files). Columns: `observed_at`, `registry_type`, `ident`, `version`, `registry_name`, `sources` (`;`-separated), `outcome`, `reached_level`, `tool_count`, `install_scripts`, `runner_version`. The lookup API shows the latest run per package version; the files keep every run.

Terms: results published from 2026-12-08 are released under CC BY 4.0 and stay published. Results recorded after a later date may be offered under different terms; that date will be announced in advance. Nothing published is withdrawn, and nothing is deleted.

How the terms can change: one setting, `SANDBOX_PUBLIC_UNTIL` (a UTC day, inclusive), used by both the lookup API and the daily backup. Empty means no cut-off, which is the case today. When a date is set, answers carry only results run up to that day and say so in `sandbox_public_until`, and the dataset gets no files after that day. Files and answers already published stay published. The date is announced before it is set.

Switch: the API reads `sandbox_summary` only when the Vercel environment variable `SANDBOX_PUBLIC=1` is set and the view is readable (`grant select on sandbox_summary to anon, authenticated;`). Without both, no `sandbox` field appears at all (not an empty list), so "not published" is never shown as "no result".

Checks made before publication (2026-12-08):

- `runner_error`: 0 of 17,183 runs in the 14 days before.
- Same version run more than once: 39 targets gave different outcomes, and every one is explained: 35 were first recorded as `install_version_not_found` by runner 0.2.1 from a stale npm cache (fixed in 0.2.2 with `--prefer-online`; the published row is the later run), and 4 changed when runner 0.2.0 began passing the declared `packageArguments`. No target changed outcome under the same conditions.
- Coverage is stated next to totals: on 2026-12-08 the summary held 45,931 npm package versions (20,958 packages) and 14,682 PyPI package versions (6,011 packages), including versions that are no longer the declared or latest version.
- The daily archive of `sandbox_runs` in `lowdown-private` (`scanner/private-archive-lib.ts`) runs with the daily backup.

Not published: the behavior observation pass (`sandbox_observe_runs`, `sandbox_observe_events`). Its publication is decided separately, after its records are added to the private archive and checked against the raw traces.
