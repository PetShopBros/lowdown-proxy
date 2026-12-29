import type { VercelRequest, VercelResponse } from "@vercel/node";
import { createClient } from "@supabase/supabase-js";

// 사람·검색 봇이 읽는 서버 기록 페이지 (vercel.json rewrites → /api/page?kind=...)
//   /servers/{ns}/{name}  kind=server  서버 1개: GET /api/reputation/mcp:{ns}/{name} 응답을 HTML 로 (판정 로직을 다시 만들지 않는다)
//   /servers              kind=index   관찰 중인 서버 목록 (target_status_summary)
//   /sitemap.xml          kind=sitemap 같은 목록 + 마지막 점검일
// 방문은 discovery_hits 에 경로·User-Agent 로 남긴다(검색·AI 사용자 봇이 페이지를 읽었는지 측정). IP 는 저장하지 않는다.
// API 호출에는 방문자의 User-Agent 를 그대로 넘기고 ref=page 를 붙인다 → 조회 기록에서 봇 분류와 페이지 경유가 구분된다.
// 원격 서버가 보낸 문자열은 API 가 이미 형식 검사를 했고, 여기서도 모든 값을 HTML 이스케이프한다.

export const SITE = "https://lowdown-proxy.vercel.app";
// 대량 사용 안내 (2026-10-30): 전체가 필요한 수집기는 페이지를 하나씩 열지 말고 하루치 파일로 → Vercel 사용량과 무관.
// Link 헤더 값은 api/reputation/[target].ts 의 BULK_DATA_LINK 와 같아야 한다(그 모듈을 불러오면 함수가 커져서 복사해 둔다).
export const BULK_DATA_LINK = '<https://github.com/PetShopBros/lowdown-data>; rel="related"; title="Daily dataset for bulk use (CC BY 4.0)"';
// 진입 경로 (2026-12-03, C): 홈·/servers·서버 페이지에서 /check 로. 링크만, 스크립트 없음.
const CHECK_LINE = `<p><strong>Several servers, or an MCP config file?</strong> <a href="/check">Check them on one page</a>: recorded facts for up to 25 servers, in your order.</p>`;
export const checkServerLine = (name: string) =>
  `<p class="muted"><a rel="nofollow" href="${esc(checkUrl([name]))}">Check this server together with others</a> on one page.</p>`;

const BULK_LINE =
  `<p><strong>All servers at once:</strong> download the daily files instead of opening every page or calling the API once per server (CC BY 4.0, updated daily): ` +
  `<a href="https://petshopbros.github.io/lowdown-data/days/latest.json">latest day (JSON)</a> · ` +
  `<a href="https://github.com/PetShopBros/lowdown-data/tree/main/scanner_observations">raw observations (CSV, Parquet)</a> · ` +
  `<a href="https://github.com/PetShopBros/lowdown-data/blob/main/MANIFEST.csv">file list</a> · ` +
  `<a href="https://huggingface.co/datasets/art2meta/lowdown-mcp-observations">Hugging Face copy</a></p>`;
const NAME_RE = /^[A-Za-z0-9._~-]{1,200}\/[A-Za-z0-9._~-]{1,200}$/;
const MAX_LIST = 10_000;

function getSupabase() {
  const url = process.env.LOWDOWN_SUPABASE_URL;
  const key = process.env.LOWDOWN_SUPABASE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

function header(req: VercelRequest, name: string, max: number): string | null {
  const v = req.headers[name];
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === "string" && s.length > 0 ? s.slice(0, max) : null;
}

export const esc = (v: unknown): string =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const int = (v: unknown): number | null => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : null);
const day = (v: unknown): string | null => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
export const pagePath = (name: string) => `/servers/${name}`;

// ── 그날 이후 바뀐 것 (?since=, 2026-12-10 이반 승인) ─────────────────────
// 조회 API 의 ?since= 를 그대로 넘기고, 받은 changes_since 를 그리기만 한다(계산은 api/reputation/[target].ts parseSince·changesSince).
// 관측이 하루 단위라 날짜만(시간 없음). 달력은 브라우저 기본 <input type="date">, 스크립트 없음.
export const SINCE_FLOOR_DAY = "2026-10-21"; // [target].ts SINCE_FLOOR 와 같은 값
const SINCE_PRESETS: Array<[string, string]> = [["7d", "Last 7 days"], ["30d", "Last 30 days"], ["first", "From the first comparison"]];
/** 쿼리 값 → API 에 넘길 since(형식만 거른다). 없거나 모양이 틀리면 null. */
export function sinceOf(raw: unknown): string | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  return /^(\d{4}-\d{2}-\d{2}|7d|30d|90d|first)$/.test(s) ? s : null;
}
/** 서버 페이지의 "Changed since" 줄: 버튼 셋 + 날짜 고르기. 고른 값이 있으면 그 단추를 표시. */
export function sinceControls(action: string, current: string | null, today: string): string {
  const btn = ([v, label]: [string, string]) =>
    v === current ? `<strong>${esc(label)}</strong>` : `<a href="${esc(`${action}?since=${v}`)}#changed-since">${esc(label)}</a>`;
  const dateVal = current && /^\d{4}-\d{2}-\d{2}$/.test(current) ? current : "";
  return (
    `<form class="since" action="${esc(action)}" method="get">` +
    `<p><span>Changed since:</span> ${SINCE_PRESETS.map(btn).join(" · ")} · ` +
    `<label for="since-day">or a day</label> <input id="since-day" name="since" type="date" min="${SINCE_FLOOR_DAY}" max="${esc(today)}" value="${esc(dateVal)}"> ` +
    `<button type="submit">Show</button></p>` +
    `<p class="muted">Observed once a day (UTC), so there is no time of day. Tool definitions are compared from ${SINCE_FLOOR_DAY}.</p></form>`
  );
}
/** changes_since 블록 → HTML. 블록이 없으면 빈 문자열. */
export function sinceResult(cs: unknown): string {
  if (!cs || typeof cs !== "object") return "";
  const c = cs as Record<string, any>;
  const since = day(c.since);
  if (!since) return "";
  const out: string[] = [`<h3>What changed since ${esc(since)}?</h3>`];
  if (typeof c.since_note === "string") out.push(`<p class="muted">${esc(c.since_note)}</p>`);
  if (typeof c.message === "string") out.push(`<p><strong>${esc(c.message)}</strong></p>`);
  const events = Array.isArray(c.events) ? c.events : [];
  if (events.length > 0) {
    const items = events.map((e: any) => {
      const kinds = (Array.isArray(e.kinds) ? e.kinds : []).map((k: string) => KIND_TEXT[k]).filter(Boolean).join(", ");
      const added = Array.isArray(e.names_added) && e.names_added.length ? `; added ${e.names_added.map((n: unknown) => `<code>${esc(n)}</code>`).join(", ")}` : "";
      const removed = Array.isArray(e.names_removed) && e.names_removed.length ? `; removed ${e.names_removed.map((n: unknown) => `<code>${esc(n)}</code>`).join(", ")}` : "";
      const tc = e.tool_count && int(e.tool_count.from) !== null ? `; tool count ${esc(int(e.tool_count.from))} → ${esc(int(e.tool_count.to))}` : "";
      const v = e.server_version === "same" ? "server version unchanged" : e.server_version === "unknown" ? "server version not readable" : e.server_version && typeof e.server_version === "object" ? `server version ${esc(e.server_version.from)} → ${esc(e.server_version.to)}` : "";
      const host = typeof e.remote_host === "string" ? ` (${esc(e.remote_host)})` : "";
      return `<li><strong>${esc(day(e.day))}</strong>${host}: ${esc(kinds || "changed")}${added}${removed}${tc}${v ? `; ${v}` : ""}</li>`;
    });
    out.push(`<ul>${items.join("")}</ul>`);
  }
  if (typeof c.note === "string") out.push(`<p class="muted">${esc(c.note)}</p>`);
  return out.join("");
}

// README 배지 주소는 전용 도메인(2026-11-24 이반 결정). api/badge.ts 의 BADGE_SITE 와 같은 값.
export const BADGE_SITE = "https://lowdown.art2meta.com";
// 운영자 리포트 요청 창구(2026-11-25). 이슈 템플릿은 lowdown-proxy 저장소(.github/ISSUE_TEMPLATE/operator-report.yml).
export const OPERATOR_REPORT_URL = "https://github.com/PetShopBros/lowdown-proxy/issues/new?template=operator-report.yml";

const KIND_TEXT: Record<string, string> = {
  schema_changed: "input or output schemas changed",
  description_changed: "descriptions changed",
  tool_names_changed: "tool names changed",
  server_version_changed: "server version changed",
};
const FLAG_TEXT: Record<string, string> = {
  description_url: "a tool description with a URL appeared",
  hidden_direction_controls: "a definition with text-direction control characters appeared",
  hidden_tag_characters: "a definition with Unicode tag characters appeared",
  hidden_zero_width: "a definition with zero-width characters appeared",
  hidden_joiners: "a definition with joiner characters appeared (these are normal in Persian, Arabic and Indic text and in emoji)",
};
const STATE_TEXT: Record<string, string> = {
  answered: "answered initialize and tools/list",
  auth_required: "required authentication (HTTP 401/403)",
  payment_required: "required payment (HTTP 402)",
  list_failed: "answered initialize but not tools/list",
  no_response: "did not respond",
  invalid_response: "did not answer as an MCP server",
  mixed: "its remotes gave different results",
};

// 머리·바닥·색 (2026-12-29): api/face.ts 의 같은 부분과 글자까지 같아야 한다(scanner/face.test.ts 가 비교).
const MARK = `<img src="/public/logo-144.png" width="40" height="40" alt="" style="background:#fff;border-radius:9px">`;
export const SITE_HEADER =
  `<header class="top"><div class="w"><a class="logo" href="/">${MARK}Lowdown</a><nav aria-label="Lowdown"><a href="/check">Check my servers</a><a href="/servers">Servers</a>` +
  `<a href="https://petshopbros.github.io/lowdown-pages/reports/">Reports</a><a href="/operators">For operators</a><a href="/data">Data</a></nav></div></header>`;
export const SITE_FOOTER =
  `<div class="end"><div class="w"><span>Lowdown is made by <a href="https://art2meta.com/">ART2META</a>. Data under CC BY 4.0.</span>` +
  `<a href="/status">Status</a><a href="https://github.com/PetShopBros/lowdown-proxy">GitHub</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a></div></div>`;
export const PALETTE_LIGHT = `--bg:#fff;--fg:#0a1a38;--muted:#4c5d7a;--line:#d0dbec;--link:#0a50c8;--band:#edf4fe;--red:#c2281a;--redband:#fdecea;--on:#fff`;
export const PALETTE_DARK = `--bg:#0c1220;--fg:#e6edf8;--muted:#9fb0ca;--line:#27354e;--link:#7db0ff;--band:#141e31;--red:#ff8a7a;--redband:#34201d;--on:#0a1a38`;
export const FRAME_CSS = `@font-face{font-family:"Schibsted Grotesk";src:url(/fonts/schibsted-grotesk.woff2) format("woff2");font-weight:400 900;font-display:swap}
.w{max-width:1120px;margin:0 auto;padding:0 32px;box-sizing:border-box}
.top .w{display:flex;align-items:center;gap:8px 32px;min-height:76px;flex-wrap:wrap}.logo{font-weight:800;font-size:23px;letter-spacing:-.02em;color:var(--fg);text-decoration:none;display:flex;align-items:center;gap:10px}
.top nav{display:flex;flex-wrap:wrap;gap:4px 26px;margin-left:auto}.top nav a{color:var(--fg);text-decoration:none;font-size:16px;font-weight:500;padding:6px 0;border-bottom:2px solid transparent}.top nav a:hover{border-color:var(--link)}
.end{border-top:1px solid var(--line);margin-top:56px;padding:28px 0 44px;font-size:15px;color:var(--muted)}.end .w{display:flex;gap:10px 24px;flex-wrap:wrap}.end span{margin-right:auto}.end a{color:var(--muted)}
a:focus-visible,button:focus-visible,input:focus-visible,textarea:focus-visible{outline:3px solid var(--link);outline-offset:3px}
@media (max-width:860px){.w{padding:0 20px}.top .w{padding-top:16px;padding-bottom:10px}.top nav{margin:0;gap:4px 18px;width:100%}}`;

const STYLE = `:root{${PALETTE_LIGHT}}
@media (prefers-color-scheme:dark){:root{${PALETTE_DARK}}}
${FRAME_CSS}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 "Schibsted Grotesk",system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:1120px;margin:0 auto;padding:32px 32px 0;box-sizing:border-box}main>*{max-width:52rem;box-sizing:border-box}@media (max-width:860px){main{padding:24px 20px 0}}
h1{font-size:clamp(1.7rem,3.4vw,2.4rem);line-height:1.15;letter-spacing:-.02em;font-weight:750;word-break:break-word;margin:.2em 0 .5em}h2{font-size:1.3rem;line-height:1.3;letter-spacing:-.01em;margin:2em 0 .5em}
tbody tr:nth-child(odd) td{background:var(--band)}.hit{color:var(--red);font-weight:650}
a{color:var(--link)}.lead{font-size:1.05rem}.muted{color:var(--muted);font-size:.9rem}
ul{padding-left:1.2em}li{margin:.2em 0}code{font-size:.9em;word-break:break-all}
footer{margin-top:2.5em;border-top:1px solid var(--line);padding-top:1em}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:.9rem}
th,td{text-align:left;padding:.35em .45em;border-bottom:1px solid var(--line);vertical-align:top}
.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.tiles{display:flex;flex-wrap:wrap;gap:12px;margin:1em 0}
.tile{border:1px solid var(--line);border-radius:8px;padding:.6em .9em;min-width:9em}.tile b{display:block;font-size:1.4rem}
.bar{display:inline-block;height:.7em;background:var(--link);opacity:.55;vertical-align:middle}
.search{display:flex;flex-wrap:wrap;gap:.5em;align-items:center;margin:1em 0 .3em}
.search input{flex:1 1 18em;font:inherit;padding:.4em .6em;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg)}
.search button{font:inherit;font-weight:650;padding:.6em 1.3em;border:2px solid var(--link);border-radius:6px;background:var(--link);color:var(--on);cursor:pointer}
.menu{display:flex;flex-wrap:wrap;gap:.3em .9em;margin:.6em 0 1em;padding:.5em 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line);font-size:.92rem}
.menu a[aria-current]{color:var(--fg);font-weight:600;text-decoration:none}
.chk{border-bottom:1px solid var(--line);padding:.5em 0}.chk p{margin:.2em 0}.chk ul{margin:.2em 0;font-size:.92rem}
.op{border:1px solid var(--line);border-radius:8px;padding:.7em .9em;margin:1em 0}.op p{margin:.2em 0 .5em}
.op textarea,.op input[type=text]{display:block;width:100%;box-sizing:border-box;font:inherit;padding:.4em .6em;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg);margin:.2em 0 .5em}
.op label{font-size:.92rem}.op button{font:inherit;padding:.4em 1em;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--link);cursor:pointer}
.hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
.pick{display:block;user-select:all;-webkit-user-select:all;border:1px solid var(--line);border-radius:6px;padding:.5em .7em;margin:.3em 0 .8em;font-size:.88rem;word-break:break-all}`;

function shell(o: { title: string; description: string; canonical: string; noindex: boolean; body: string; feed?: string }): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" type="image/png" href="/public/logo-144.png">
<title>${esc(o.title)}</title>
<meta name="description" content="${esc(o.description.slice(0, 300))}">
${o.noindex ? '<meta name="robots" content="noindex">\n' : ""}<link rel="canonical" href="${esc(o.canonical)}">${o.feed ? `\n<link rel="alternate" type="application/rss+xml" title="Changes to this server (RSS)" href="${esc(o.feed)}">` : ""}
<meta property="og:site_name" content="Lowdown">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(o.title)}">
<meta property="og:description" content="${esc(o.description.slice(0, 300))}">
<meta property="og:url" content="${esc(o.canonical)}">
<style>${STYLE}</style></head>
<body>${SITE_HEADER}<main>
${o.body}
</main>${SITE_FOOTER}</body></html>`;
}

/** GET /api/reputation 응답(JSON) → 서버 기록 페이지. 응답이 페이지를 만들 만하지 않으면 null(404). */
// 인용 문구(2026-11-14): 조회 응답의 source.cite 가 이 서버 페이지의 ?ref=cite 주소를 담고 있을 때만 글자로 보여 준다.
//   링크(<a>)로 걸지 않는다 — 크롤러가 따라가 인용 링크 접근이 부풀지 않게. 옛 형식(카드가 다시 만들어지기 전)이면 줄을 넣지 않는다.
function citeText(name: string, j: Record<string, any>): string | null {
  const cite = j.source && typeof j.source === "object" ? j.source.cite : null;
  const prefix = `Lowdown, ${SITE}${pagePath(name)}?ref=cite, retrieved `;
  if (typeof cite !== "string" || !cite.startsWith(prefix) || cite.length > 400) return null;
  return cite;
}
export function citeLine(name: string, j: Record<string, any>): string {
  const cite = citeText(name, j);
  return cite ? `<p class="muted">Cite this record: <code>${esc(cite)}</code></p>` : "";
}
// 출처 줄 (2026-12-05, 이반 승인): 제목·첫 문장 바로 아래에 항상. 사람·AI 모두에게 보이는 사실 문장(누가 기록했나·라이선스·인용 형식).
//   AI 에게 지시하는 문장은 넣지 않는다 — Lowdown 은 도구 설명 안의 지시문을 콘텐츠 표시로 기록하므로 같은 일을 하지 않는다.
//   인용 형식은 citeLine 과 같은 규칙(새 형식 source.cite 일 때만). 바닥글의 인용 줄은 이 줄로 옮겼다.
export function sourceLine(name: string, j: Record<string, any>): string {
  const cite = citeText(name, j);
  return (
    `<p class="muted" id="source">Source: Lowdown's dated record of its own observations of this server (not the server's official page). ` +
    `Data under <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>.` +
    (cite ? ` Cite this record: <code>${esc(cite)}</code>` : "") +
    `</p>`
  );
}

// ── Evidence Snapshot (2026-11-14): install-check 값을 표준 JSON 으로 페이지에 심는다 ──
// 값은 조회 응답에서 그대로 복사한다(요약 라벨 없음). 기록 없는 항목은 빼지 않고 result: "not_checked".
// response.result 는 "HTTP 로 응답했는가"만 뜻한다: 401·402 도 responsive. 원래 state 를 항상 같이 싣는다.
export const EVIDENCE_SCHEMA = "lowdown.evidence-snapshot";
export const EVIDENCE_SCHEMA_VERSION = 1;
const RESPONSIVE_STATES = new Set(["answered", "auth_required", "payment_required", "list_failed", "mixed"]);
const FAILED_STATES = new Set(["no_response", "invalid_response"]);
export const EVIDENCE_NOT_CHECKED = [
  { item: "tool_calls", note: "Lowdown never calls a tool." },
  { item: "payment_at_tool_call", note: "Payment asked only when a tool is called is not seen." },
];
const EVIDENCE_BASIS =
  "Dated observations from one network location: POST initialize, then tools/list; no tool calls, no credentials. " +
  "Values are copied from the Lowdown record without summary labels. Not a score, grade or judgment. " +
  "result: not_checked means Lowdown has no record for that item, which says nothing about the server.";
const PKG_RE = /^[@A-Za-z0-9._\/-]{1,214}$/;

const obj = (v: unknown): Record<string, any> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : null);

export function responseResult(st: Record<string, any> | null): "responsive" | "failed" | "not_checked" | "unknown" {
  if (!st) return "not_checked";
  if (st.stale === true || typeof st.state !== "string" || !day(st.latest_check)) return "unknown";
  if (RESPONSIVE_STATES.has(st.state)) return "responsive";
  if (FAILED_STATES.has(st.state)) return "failed";
  return "unknown";
}

/** 전체 조회 응답 → Evidence Snapshot (페이지의 <script type="application/json" id="lowdown-evidence">) */
export function evidenceSnapshot(name: string, j: Record<string, any>): Record<string, unknown> {
  const st = obj(j.status);
  const sc = obj(j.scanner);
  const outOfSample = sc?.observed === false;
  const record = `${SITE}/api/reputation/mcp:${name}?menu=install-check`;

  const response: Record<string, unknown> = { result: responseResult(st) };
  if (st) {
    for (const k of ["state", "latest_check", "days_since_latest_check", "stale", "check_interval_days", "observation_basis", "checks_30d"]) {
      if (st[k] !== undefined) response[k] = st[k];
    }
  }

  const pay = obj(j.payment);
  const payment: Record<string, unknown> = pay ? { result: "checked", ...(pay.observed !== undefined ? { observed: pay.observed } : {}), ...(pay.declared !== undefined ? { declared: pay.declared } : {}) } : { result: "not_checked" };

  const pkgs = Array.isArray(j.packages) ? j.packages.filter((p: unknown) => obj(p)) : [];
  const packages: Record<string, unknown> = pkgs.length > 0 ? { result: "checked", items: pkgs } : { result: "not_checked" };

  // stdio 샌드박스 (2026-12-08 공개): 조회 응답의 sandbox 행을 그대로. 결과가 없으면 not_checked(대상 아님·아직 안 돌림 포함).
  const sbRows = Array.isArray(j.sandbox) ? j.sandbox.filter((r: unknown) => obj(r)) : [];
  const stdioSandbox: Record<string, unknown> =
    sbRows.length > 0
      ? { result: "checked", items: sbRows, ...(typeof j.sandbox_terms === "string" ? { terms: j.sandbox_terms } : {}) }
      : { result: "not_checked" };

  // 레이다 (2026-12-10 공개): 조회 응답의 radar 행을 그대로. 기록이 없으면 not_checked(규칙이 맞지 않았거나 대상 밖 — 아무 일 없음이라는 뜻 아님).
  const rdRows = Array.isArray(j.radar) ? j.radar.filter((r: unknown) => obj(r)) : [];
  const radar: Record<string, unknown> =
    rdRows.length > 0 ? { result: "checked", items: rdRows, ...(typeof j.radar_terms === "string" ? { terms: j.radar_terms } : {}) } : { result: "not_checked" };

  const dvo = obj(sc?.declared_vs_observed);
  const declaredVsObserved: Record<string, unknown> = dvo ? { result: "checked", value: dvo } : { result: "not_checked" };

  const dc = obj(sc?.definition_changes);
  const contentFlags: Record<string, unknown> =
    dc && dc.content_flags_checked !== false
      ? {
          result: "checked",
          events: (Array.isArray(dc.events) ? dc.events : [])
            .filter((e: any) => Array.isArray(e?.new_flags) && e.new_flags.length > 0)
            .map((e: any) => ({ day: e.day, new_flags: e.new_flags })),
        }
      : { result: "not_checked" };

  return {
    schema: EVIDENCE_SCHEMA,
    schema_version: EVIDENCE_SCHEMA_VERSION,
    subject: { registry_name: name, page: `${SITE}${pagePath(name)}`, record },
    window: {
      days: 30,
      first_observed_at: sc?.first_observed_at ?? null,
      last_observed_at: st ? day(st.latest_check) : null,
      observation_basis: st?.observation_basis ?? (outOfSample ? "not_observed" : null),
    },
    checks: { response, payment, packages, stdio_sandbox: stdioSandbox, radar, declared_vs_observed: declaredVsObserved, content_flags: contentFlags },
    not_checked: EVIDENCE_NOT_CHECKED,
    retrieved_at: typeof j.source?.retrieved_at === "string" ? j.source.retrieved_at : null,
    basis: EVIDENCE_BASIS,
  };
}

/** <script> 안에 넣을 JSON: < > & 와 줄 구분 문자를 \u 로 — 원격 문자열이 블록을 닫지 못하게 */
export function scriptJson(v: unknown): string {
  return JSON.stringify(v).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** 설치 전 확인하는 법: 원격 MCP 한 줄 + (선언된 npm/PyPI 패키지가 있을 때만) 프록시로 감싸는 한 줄 */
export function howToCheck(name: string, j: Record<string, any>): string {
  const target = `mcp:${name}`;
  const lines: string[] = [];
  lines.push(`<h2>Before installing: how to check</h2>`);
  lines.push(
    `<p>From an agent: add the remote MCP server <code>${SITE}/mcp</code> (streamable HTTP, no authentication) and call ` +
      `<code>get_lowdown</code> with <code>{"target": "${esc(target)}", "menu": "install-check"}</code>. ` +
      `The same record without MCP: <a href="${esc(`${SITE}/api/reputation/${target}?menu=install-check`)}"><code>GET ${esc(`${SITE}/api/reputation/${target}?menu=install-check`)}</code></a></p>`,
  );
  const pkgs = (Array.isArray(j.packages) ? j.packages : []).filter((p: any) => (p?.registry === "npm" || p?.registry === "pypi") && typeof p.name === "string" && PKG_RE.test(p.name));
  const cmds = pkgs.slice(0, 3).map((p: any) => `npx -y lowdown-proxy --target ${target} -- ${p.registry === "npm" ? `npx -y ${p.name}` : `uvx ${p.name}`}`);
  if (cmds.length > 0) {
    lines.push(
      `<p>When running its declared package, wrap it with the stdio proxy. Since lowdown-proxy 0.1.22 the proxy adds this record (install-check) to the server's <code>initialize</code> response; it changes no tool result and blocks nothing:</p>` +
        `<ul>${cmds.map((c: string) => `<li><code>${esc(c)}</code></li>`).join("")}</ul>`,
    );
  }
  lines.push(`<p class="muted">The same facts in machine-readable form are in this page's <code>&lt;script type="application/json" id="lowdown-evidence"&gt;</code> block (schema <code>${EVIDENCE_SCHEMA}</code> v${EVIDENCE_SCHEMA_VERSION}).</p>`);
  lines.push(`<script type="application/json" id="lowdown-evidence">${scriptJson(evidenceSnapshot(name, j))}</script>`);
  return lines.join("\n");
}

// ── 한눈에 보기 (2026-11-27): 조회 응답에 이미 있는 값 6개를 표 한 장으로 ──
// 총점·개수·통과/실패 표시·색 없음(점수가 되지 않게). 관측값과 날짜만, 값이 없으면 "not recorded".
// 순서와 항목은 고정: 최근 점검, 30일 응답일, 버전 일치, 호스트 일치, 도구 정의 변경, 서버·에이전트 카드.
const objOf = (v: unknown): Record<string, any> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : null);

function compareText(s: Record<string, any> | null, detail: string): string {
  if (!s || typeof s.match !== "boolean") return "not compared";
  return `${s.match ? "match" : "differ"}${detail ? ` (${detail})` : ""}`;
}

const CARD_TEXT: [string, string][] = [
  ["mcp_well_known", "MCP .well-known server card"],
  ["a2a_agent_card", "A2A agent card"],
  ["ai_catalog", "AI catalog"],
];

export function atAGlance(j: Record<string, any>): string {
  const st = objOf(j.status);
  if (!st) return "";
  const sc = objOf(j.scanner);
  const dvo = objOf(sc?.declared_vs_observed);
  const since = objOf(dvo?.since);
  const dc = objOf(sc?.definition_changes);
  const rows: [string, string, string | null][] = [];

  rows.push(["Latest daily check", `${STATE_TEXT[st.state] ?? "checked"}${st.stale ? " (not a current status)" : ""}`, day(st.latest_check)]);

  const c = objOf(st.checks_30d) ?? {};
  const obs = int(c.observed);
  rows.push(["Answered initialize and tools/list, last 30 days", obs !== null ? `${int(c.answered) ?? 0} of ${obs} observed days` : "not recorded", null]);

  const sv = objOf(since?.version);
  const vDetail = [dvo?.declared_version ? `Registry ${dvo.declared_version}` : "", dvo?.observed_server_version ? `server ${dvo.observed_server_version}` : ""].filter(Boolean).join(", ");
  rows.push(["Registry version vs version the server sent", compareText(sv, vDetail), day(sv?.last_compared)]);

  const sh = objOf(since?.hosts);
  const hosts = Array.isArray(dvo?.observed_hosts) ? dvo.observed_hosts.filter((h: unknown) => typeof h === "string").slice(0, 3) : [];
  rows.push(["Registry hosts vs observed hosts", compareText(sh, hosts.join(", ")), day(sh?.last_compared)]);

  if (dc && day(dc.last_change)) {
    const ev = (Array.isArray(dc.events) ? dc.events : []).find((e: any) => day(e?.day) === day(dc.last_change));
    const kinds = (Array.isArray(ev?.kinds) ? ev.kinds : []).map((k: string) => KIND_TEXT[k]).filter(Boolean).join(", ");
    rows.push(["Tool definitions", `last changed${kinds ? `: ${kinds}` : ""}`, day(dc.last_change)]);
  } else if (dc && int(dc.compared_days)) {
    rows.push(["Tool definitions", `no change in ${int(dc.compared_days)} compared days`, day(dc.first_compared_day) ? `since ${day(dc.first_compared_day)}` : null]);
  } else {
    rows.push(["Tool definitions", "not recorded", null]);
  }

  const cards = objOf(dvo?.cards);
  if (cards && cards.checked === true) {
    const found = new Set<string>();
    let checked: string | null = null;
    for (const r of Array.isArray(cards.remotes) ? cards.remotes : []) {
      if (r?.server_card?.outcome === "found") found.add("MCP server card");
      checked = checked ?? day(r?.checked_on);
    }
    for (const h of Array.isArray(cards.hosts) ? cards.hosts : []) {
      for (const [k, t] of CARD_TEXT) if (h?.[k]?.outcome === "found") found.add(t);
      checked = checked ?? day(h?.checked_on);
    }
    rows.push(["Server and agent cards", found.size ? `found: ${[...found].join(", ")}` : "none found at the standard paths", checked]);
  } else {
    rows.push(["Server and agent cards", "not recorded", null]);
  }

  // stdio 샌드박스 (2026-12-08): 결과가 있을 때만 한 줄. 없으면 줄을 만들지 않는다(대상이 아닌 서버가 대부분).
  const sb = sandboxGlanceRow(j);
  if (sb) rows.push(sb);
  // 레이다 (2026-12-10): 기록이 있을 때만 한 줄.
  const rd = radarGlanceRow(j);
  if (rd) rows.push(rd);

  return (
    `<h2>At a glance</h2><div class="scroll"><table><thead><tr><th>Item</th><th>Recorded</th><th>Date</th></tr></thead><tbody>` +
    rows.map(([k, v, d]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td><td>${esc(d ?? "")}</td></tr>`).join("") +
    `</tbody></table></div>` +
    `<p class="muted">Recorded facts with dates, not a score. Nothing here is counted, weighted or ranked. Details and definitions are in the sections below and in <a href="${SITE}/llms.txt">llms.txt</a>.</p>`
  );
}

// ── 30일 그래프 (2026-12-26, 이반 승인) ──────────────────────────────
// 서버 하나의 도구 수·점검 결과·도구 정의 변경일을 그림 한 장으로. 조회 응답에 이미 있는 값만 쓴다(새 수집·저장 없음).
//   서버 페이지에는 <svg> 를 그대로 심는다(요청이 늘지 않음). /servers/{ns}/{name}/chart.svg 는 README 등에 붙이는 용도(kind=chart).
//   판정·점수·가동률(%) 없음. 점검일이 아니었던 날, 점검했어야 하는데 기록이 없는 날, 응답 없음을 서로 다르게 그린다.
type ChartCell = "answered" | "auth" | "payment" | "other" | "missing" | "none";
export type ChartData = {
  from: string;
  to: string;
  cells: Array<{ day: string; cell: ChartCell; tools: number | null; changed: boolean }>;
};
const CHART_DAYS = 30;
const CELL_TEXT: Record<ChartCell, string> = {
  answered: "answered",
  auth: "asked for authentication",
  payment: "asked for payment",
  other: "no usable answer",
  missing: "scheduled, no record",
  none: "not scheduled",
};
const CELL_ORDER: readonly ChartCell[] = ["answered", "auth", "payment", "other", "missing", "none"];

/** 조회 응답(또는 서버 카드) → 그래프 값. 관찰한 날이 없으면 null. 마지막 관찰일까지 30일. */
export function chartData(j: Record<string, any> | null): ChartData | null {
  const sc = objOf(j?.scanner);
  const byDay = new Map<string, Record<string, any>>();
  for (const d of Array.isArray(sc?.daily_30d) ? sc!.daily_30d : []) {
    const k = day(d?.day);
    if (k) byDay.set(k, d);
  }
  if (byDay.size === 0) return null;
  const to = [...byDay.keys()].sort().at(-1)!;
  const missing = new Set((Array.isArray(sc?.missing_days) ? sc!.missing_days : []).map((m: any) => day(m?.day)).filter(Boolean));
  // 바뀐 날 전체는 changed_on(2026-12-28). 그 전에 만든 카드에는 없어 최근 5건(events)과 날짜별 tools_changed 를 합친다
  const dc = objOf(sc?.definition_changes);
  const changed = new Set<string | null>(
    Array.isArray(dc?.changed_on)
      ? dc!.changed_on.map((x: unknown) => day(x))
      : [
          ...(Array.isArray(dc?.events) ? dc!.events : [])
            .filter((e: any) => Array.isArray(e?.kinds) && e.kinds.some((k: unknown) => k === "schema_changed" || k === "description_changed" || k === "tool_names_changed"))
            .map((e: any) => day(e.day)),
          ...[...byDay].filter(([, d]) => d.tools_changed === true).map(([k]) => k),
        ],
  );
  const cells: ChartData["cells"] = [];
  for (let i = CHART_DAYS - 1; i >= 0; i--) {
    const k = new Date(Date.parse(`${to}T00:00:00Z`) - i * 86_400_000).toISOString().slice(0, 10);
    const d = byDay.get(k);
    const answered = d ? d.reached_level === 2 || d.retry_reached_level === 2 : false;
    const cell: ChartCell = !d
      ? missing.has(k) ? "missing" : "none"
      : answered ? "answered"
      : d.http_status === 401 || d.http_status === 403 ? "auth"
      : d.http_status === 402 ? "payment"
      : "other";
    cells.push({ day: k, cell, tools: answered ? int(d!.tool_count) : null, changed: changed.has(k) });
  }
  return { from: cells[0]!.day, to, cells };
}

/** 그래프 → SVG. inline 이면 서버 페이지의 색(밝은·어두운 화면)을 따르고, 아니면 흰 바탕 그림 한 장. data 가 null 이면 "기록 없음" 그림. */
export function renderChart(name: string, data: ChartData | null, opts: { inline?: boolean } = {}): string {
  const inline = opts.inline === true;
  const c = inline
    ? { fg: "var(--fg)", muted: "var(--muted)", line: "var(--line)", bg: "var(--bg)" }
    : { fg: "#1B1B2A", muted: "#5A5A6E", line: "#E6E6EE", bg: "#FFFFFF" };
  const LINE = "#7C5CFF";
  const CHANGE = "#E0364A";
  const FILL: Record<ChartCell, string | null> = { answered: "#1F9E8A", auth: "#C98A1B", payment: "#4F7FD9", other: "#8A8A99", missing: null, none: null };
  const W = 820;
  const text = (x: number, y: number, s: string, size: number, o: { bold?: boolean; color?: string; anchor?: string } = {}) =>
    `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${size}"${o.bold ? ' font-weight="700"' : ""}${o.anchor ? ` text-anchor="${o.anchor}"` : ""} style="fill:${o.color ?? c.fg}">${esc(s)}</text>`;
  const shown = name.length > 62 ? `${name.slice(0, 61)}…` : name;
  const frame = (h: number, label: string, inner: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" ${inline ? 'style="display:block;width:100%;min-width:620px;height:auto"' : `width="${W}" height="${h}"`} viewBox="0 0 ${W} ${h}" role="img" aria-label="${esc(label)}" font-family="system-ui,-apple-system,Segoe UI,Helvetica,Arial,sans-serif">` +
    `<title>${esc(label)}</title>` +
    `<rect x=".5" y=".5" width="${W - 1}" height="${h - 1}" rx="12" style="fill:${c.bg};stroke:${c.line}"/>${inner}</svg>`;

  if (!data) {
    return frame(120, `Lowdown: no daily check recorded for ${name}`, text(32, 48, shown, 20, { bold: true }) + text(32, 80, "Lowdown has no daily check recorded for this server.", 15, { color: c.muted }));
  }

  const X0 = 32;
  const STEP = 24.4;
  const CW = 18;
  const mid = (i: number) => X0 + i * STEP + CW / 2;
  const out: string[] = [text(32, 44, shown, 20, { bold: true }), text(32, 68, `${data.from} to ${data.to}, one check a day at most`, 14, { color: c.muted })];
  let y = 104;

  const withTools = data.cells.map((x, i) => ({ i, ...x })).filter((x) => x.tools !== null) as Array<{ i: number; tools: number; day: string; changed: boolean }>;
  if (withTools.length > 0) {
    out.push(text(32, y, "Tools listed", 14, { bold: true }));
    const top = y + 38;
    const base = y + 130;
    const max = Math.max(1, ...withTools.map((x) => x.tools));
    const py = (n: number) => base - (n / max) * (base - top);
    out.push(`<line x1="${X0}" x2="${mid(29) + 9}" y1="${base}" y2="${base}" style="stroke:${c.line}"/>`, text(mid(29) + 16, base + 5, "0", 13, { color: c.muted }));
    const pts: string[] = [];
    let prev: number | null = null;
    for (const x of withTools) {
      if (prev !== null && prev !== x.tools) pts.push(`${mid(x.i).toFixed(1)},${py(prev).toFixed(1)}`);
      pts.push(`${mid(x.i).toFixed(1)},${py(x.tools).toFixed(1)}`);
      prev = x.tools;
    }
    out.push(`<polyline points="${pts.join(" ")}" fill="none" stroke="${LINE}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`);
    for (const x of withTools) if (x.changed) out.push(`<circle cx="${mid(x.i).toFixed(1)}" cy="${py(x.tools).toFixed(1)}" r="5" stroke="${CHANGE}" stroke-width="3" style="fill:${c.bg}"/>`);
    const first = withTools[0]!;
    const last = withTools[withTools.length - 1]!;
    if (first.tools !== last.tools) out.push(text(mid(first.i) - 4, py(first.tools) - 11, String(first.tools), 15, { bold: true }));
    out.push(text(mid(last.i) + 16, py(last.tools) + 5, String(last.tools), 15, { bold: true }));
    y = base + 42;
  } else {
    out.push(text(32, y, "No tool list was read in this period.", 14, { color: c.muted }));
    y += 36;
  }

  out.push(text(32, y, "Daily check", 14, { bold: true }));
  const cy = y + 12;
  data.cells.forEach((x, i) => {
    const fill = FILL[x.cell];
    const at = `x="${(X0 + i * STEP).toFixed(1)}" y="${cy}" width="${CW}" height="24" rx="4"`;
    const tip = `<title>${esc(`${x.day}: ${CELL_TEXT[x.cell]}`)}</title>`;
    if (fill) out.push(`<rect ${at} fill="${fill}">${tip}</rect>`);
    else if (x.cell === "missing") out.push(`<rect ${at} fill="none" stroke="#8A8A99" stroke-width="1.5" stroke-dasharray="3 3">${tip}</rect>`);
    else out.push(`<circle cx="${mid(i).toFixed(1)}" cy="${cy + 12}" r="2" style="fill:${c.muted}">${tip}</circle>`);
  });
  for (const i of [0, 10, 20, 29]) out.push(text(mid(i), cy + 44, data.cells[i]!.day.slice(5), 13, { color: c.muted, anchor: "middle" }));

  // 설명 줄: 그림에 실제로 나온 것만. 길면 다음 줄로
  let lx = 32;
  let ly = cy + 76;
  const item = (mark: (x: number, y: number) => string, label: string) => {
    const w = 20 + label.length * 7.2 + 22;
    if (lx + w > W - 20) {
      lx = 32;
      ly += 24;
    }
    out.push(mark(lx, ly), text(lx + 20, ly, label, 13, { color: c.muted }));
    lx += w;
  };
  for (const k of CELL_ORDER) {
    if (!data.cells.some((x) => x.cell === k)) continue;
    item((x, yy) =>
      FILL[k] ? `<rect x="${x}" y="${yy - 11}" width="13" height="13" rx="3" fill="${FILL[k]}"/>`
      : k === "missing" ? `<rect x="${x + 0.5}" y="${yy - 10.5}" width="12" height="12" rx="3" fill="none" stroke="#8A8A99" stroke-width="1.5" stroke-dasharray="3 3"/>`
      : `<circle cx="${x + 6.5}" cy="${yy - 4.5}" r="2" style="fill:${c.muted}"/>`, CELL_TEXT[k]);
  }
  if (withTools.some((x) => x.changed)) item((x, yy) => `<circle cx="${x + 6.5}" cy="${yy - 4.5}" r="4.5" fill="none" stroke="${CHANGE}" stroke-width="3"/>`, "tool definitions changed");
  ly += 28;
  out.push(text(32, ly, "Lowdown, recorded facts from one network location. Not a score or an availability measure.", 13, { color: c.muted }));

  const answered = data.cells.filter((x) => x.cell === "answered").length;
  const checked = data.cells.filter((x) => x.cell !== "none" && x.cell !== "missing").length;
  const changes = data.cells.filter((x) => x.changed).length;
  const label = `${name}, ${data.from} to ${data.to}: answered on ${answered} of ${checked} check days; tool definitions changed on ${changes} day${changes === 1 ? "" : "s"}`;
  return frame(ly + 22, label, out.join(""));
}

/** 서버 페이지에 심는 그래프 + README 에 붙이는 한 줄. 관찰한 날이 없으면 빈 문자열. */
export function chartBlock(name: string, j: Record<string, any>): string {
  const data = chartData(j);
  if (!data) return "";
  const page = `${BADGE_SITE}${pagePath(name)}`;
  return (
    `<section id="chart"><h2>Last 30 days</h2><div class="scroll">${renderChart(name, data, { inline: true })}</div>` +
    `<p class="muted">This chart as an image, redrawn from the daily record: <code>${esc(`[![Lowdown chart](${page}/chart.svg)](${page}?ref=badge)`)}</code></p></section>`
  );
}

// 변경 알림 관심 버튼 (2026-11-27): 기능이 없는 상태에서 수요만 센다. 가격·약속 문구 없음.
//   GET 양식 → 같은 페이지 ?interest=alerts. 누른 기록은 middleware 가 edge_hits 경로로 남긴다(새 저장소 없음).
//   링크(<a>)가 아니라 양식 버튼: 크롤러가 따라가 부풀리지 않게.
export function interestBlock(name: string, clicked: boolean, feedUrl: string | null): string {
  if (clicked) {
    return `<p class="muted">Alerts are not offered. This click was counted as interest.${feedUrl ? ` Changes to this record are listed in its <a href="${esc(feedUrl)}">RSS feed</a>.` : ""}</p>`;
  }
  return (
    `<form class="search" action="${esc(pagePath(name))}" method="get">` +
    `<input type="hidden" name="interest" value="alerts">` +
    `<button type="submit">Alerts for this server</button></form>`
  );
}

// 서버 페이지 제목·설명 길이 (2026-12-05, 이반 승인): Bing Webmaster URL Inspection 이 "Title too long"·"Meta Description too long or too short" 로 표시.
//   Bing 권장 제목 약 65자, 설명 160자 이하. 제목은 넘치면 " | Lowdown" → "MCP server record" 순으로 줄인다.
//   설명은 기록 첫 문단(message)을 단어 단위로 155자 안에서 자르고 "…". 비었거나 너무 짧으면 고정 문장으로 채운다. 페이지 본문은 그대로.
export const TITLE_MAX = 65;
export const DESCRIPTION_MAX = 155;
const DESCRIPTION_MIN = 50;

export function serverTitle(name: string): string {
  const full = `${name} MCP server status and tool changes | Lowdown`;
  if (full.length <= TITLE_MAX) return full;
  const noBrand = `${name} MCP server status and tool changes`;
  if (noBrand.length <= TITLE_MAX) return noBrand;
  return `${name} MCP server record`;
}

function clip(t: string, max: number): string {
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:.]+$/, "")}…`;
}

export function metaDescription(name: string, text: string): string {
  let t = text.replace(/\s+/g, " ").trim();
  if (t.length < DESCRIPTION_MIN) {
    const base = `Lowdown's daily record of the ${name} MCP server: whether it answers initialize and tools/list, authentication, and tool definition changes.`;
    t = t ? `${t} ${base}` : base;
  }
  return clip(t, DESCRIPTION_MAX);
}

// 운영자 메시지 상자 (2026-12-05, 이반 승인): 제목 바로 아래, 관찰 기록이 있는 서버만.
//   11/25 안내 단락은 페이지 아래쪽 회색 글씨라 보이지 않았다(ChatGPT 링크로 들어온 운영자 추정 방문자 대부분이 페이지 하나만 보고 나감).
//   GitHub 계정 없이 페이지에서 바로 보낸다: 일반 양식 POST → /api/feedback(kind=operator_message) → 같은 페이지 ?sent=1 로 돌아옴. 자바스크립트 없음.
//   문구 규칙(11/25 "가격·무료 문구 없음, 명령문 없음")은 12/5 이반이 완화: 질문형·free 허용. 판정·보증 문구는 여전히 없음.
//   hp(website) 칸은 사람 눈에 안 보이는 자동 제출 거름 칸. 연락처는 선택, 회신에만 쓰고 공개하지 않음(/privacy).
export const OPERATOR_NOTE_MAX = 1000;
export const OPERATOR_CONTACT_MAX = 200;
// 2026-12-07 (이반 승인): 샘플 리포트(가상의 서버, /sample-report.pdf) 링크, 연락처 필수(이메일 또는 GitHub 계정, 형식은 /api/feedback 이 검사),
//   연락처가 빠지거나 형식이 틀리면 ?sent=c 로 돌아와 안내 + 양식. 연락처를 쓰는 곳과 지우는 법을 상자 안에 적는다.
export const SAMPLE_REPORT_PATH = "/sample-report.pdf";
const CONTACT_PATTERN = String.raw`[^\s@<>"']+@[^\s@<>"']+\.[A-Za-z]{2,24}|@?[A-Za-z0-9][A-Za-z0-9\-]{0,38}|(https?://)?(www\.)?github\.com/[A-Za-z0-9][A-Za-z0-9\-]{0,38}/?`;
export function operatorBox(name: string, sent: "ok" | "error" | "contact" | null): string {
  if (sent === "ok") {
    return (
      `<section class="op" id="operator"><p><strong>Message received.</strong> Thank you. ` +
      `The report or reply goes to the email address or GitHub handle you gave.</p></section>`
    );
  }
  return (
    `<section class="op" id="operator">` +
    (sent === "error" ? `<p><strong>The message was not sent.</strong> Please try again, or use the GitHub link below.</p>` : "") +
    (sent === "contact" ? `<p><strong>The message was not sent: no contact.</strong> Please add an email address or GitHub handle so the report can reach you.</p>` : "") +
    `<p><strong>Run this server?</strong> Request a free report of what Lowdown has recorded about it ` +
    `(daily checks, tool definition changes, MCP Registry comparison), or tell us if something on this page looks wrong. ` +
    `<a href="${SAMPLE_REPORT_PATH}">See a sample report (PDF, fictional server)</a>.</p>` +
    `<form action="/api/feedback" method="post">` +
    `<input type="hidden" name="kind" value="operator_message">` +
    `<input type="hidden" name="target" value="${esc(name)}">` +
    `<label for="op-note">Message</label>` +
    `<textarea id="op-note" name="note" rows="3" maxlength="${OPERATOR_NOTE_MAX}" required placeholder="What would you like in the report, or what looks wrong?"></textarea>` +
    `<label for="op-contact">Where should we send the report? Email address or GitHub handle (required)</label>` +
    `<input type="text" id="op-contact" name="contact" maxlength="${OPERATOR_CONTACT_MAX}" required autocomplete="email" pattern="${esc(CONTACT_PATTERN)}" title="An email address, or a GitHub handle such as @name">` +
    `<div class="hp" aria-hidden="true"><label for="op-website">Leave this empty</label><input type="text" id="op-website" name="website" tabindex="-1" autocomplete="off"></div>` +
    `<p><label><input type="checkbox" name="operator" value="yes"> I operate this server</label></p>` +
    `<button type="submit">Send</button></form>` +
    `<p class="muted">Lowdown stores no IP address. Your contact is used only to send the report or reply, is never published, and is deleted on request (<a href="${SITE}/privacy">privacy</a>). ` +
    `Or open a <a href="${esc(OPERATOR_REPORT_URL)}">GitHub issue</a>. The report is built only from public records.</p>` +
    `</section>`
  );
}

export function renderServerPage(name: string, j: Record<string, any>, opts: { interest?: boolean; sent?: "ok" | "error" | "contact" | null; since?: string | null; today?: string } = {}): { html: string; noindex: boolean } | null {
  const st = j.status && typeof j.status === "object" ? j.status : null;
  const reg = j.registry && typeof j.registry === "object" ? j.registry : null;
  const inRegistry = reg && (reg.listed === true || reg.removed_at);
  if (!st && !inRegistry) return null;
  const sc = j.scanner && typeof j.scanner === "object" ? j.scanner : null;
  // 관찰 기록이 없는 서버는 내용이 빈약하므로 색인에서 뺀다. ?since= 화면은 같은 기록의 다른 보기라 색인하지 않는다(canonical 은 기본 페이지).
  const noindex = !st || Boolean(opts.since);
  const message = typeof j.message === "string" ? j.message : "";
  const canonical = `${SITE}${pagePath(name)}`;
  const parts: string[] = [];

  parts.push(`<p class="muted"><a href="${SITE}/servers">MCP servers observed by Lowdown</a></p>`);
  parts.push(`<h1>${esc(name)} MCP server: daily status and tool changes</h1>`);
  parts.push(`<p class="lead">${esc(message)}</p>`);
  parts.push(sourceLine(name, j));
  if (st) parts.push(operatorBox(name, opts.sent ?? null));
  // 메뉴 줄 (2026-12-03): 같은 기록을 질문별로 나눈 페이지(?menu=). 링크라서 자바스크립트 없이 사람·AI 모두 따라간다.
  if (st) parts.push(menuNav(name, null), checkServerLine(name));
  const lookupTop = typeof j.source?.lookup === "string" && j.source.lookup.startsWith(SITE) ? j.source.lookup : `${SITE}/api/reputation/mcp:${name}`;
  parts.push(
    `<p class="muted">Lowdown observes this server daily, so this record changes from day to day. A copy older than 1 day may be outdated. ` +
      `Current record (JSON): <a href="${esc(lookupTop)}"><code>GET ${esc(lookupTop)}</code></a></p>`,
  );
  parts.push(
    `<p class="muted">Before installing or connecting: <a href="${esc(`${lookupTop}?menu=install-check`)}"><code>GET ${esc(lookupTop)}?menu=install-check</code></a> · ` +
      `other questions: <a href="${SITE}/menu.json">menu</a></p>`,
  );

  // 한눈에 보기 (2026-11-27): 첫 화면에. 관찰 기록이 있는 서버만. 바로 아래 변경 알림 관심 버튼.
  if (st) parts.push(chartBlock(name, j));
  parts.push(atAGlance(j));
  // 그날 이후 바뀐 것 (2026-12-10): 관찰 기록이 있는 서버만. 단추·날짜는 링크·폼이라 스크립트 없이 사람·AI 모두 따라간다.
  if (st) {
    const today = opts.today ?? new Date().toISOString().slice(0, 10);
    parts.push(`<section id="changed-since"><h2>Has it changed since a day you choose?</h2>${sinceControls(pagePath(name), opts.since ?? null, today)}${sinceResult(j.changes_since)}</section>`);
  }
  if (st) parts.push(interestBlock(name, opts.interest === true, `${canonical}/feed.xml`));

  // 응답하는가
  const feedUrl = st ? `${canonical}/feed.xml` : null;
  if (feedUrl) {
    parts.push(
      `<p class="muted">Follow changes to this record: <a href="${esc(feedUrl)}">RSS feed</a> ` +
        `(tool definition changes, check results, MCP Registry and package changes; rebuilt daily). ` +
        `Add it to an RSS reader, or ask an AI assistant to check it on a schedule.</p>`,
    );
  }
  // README 배지 (2026-11-24): 관찰 기록이 있는 서버만. 운영자가 스스로 가져가는 한 줄(api/badge.ts 의 badgeMarkdown 과 같은 모양).
  if (st) {
    const badgePage = `${BADGE_SITE}${pagePath(name)}`;
    const badgeMd = `[![Lowdown](${badgePage}/badge.svg)](${badgePage}?ref=badge)`;
    parts.push(
      `<p class="muted">README badge: <img src="${esc(`${canonical}/badge.svg`)}" alt="Lowdown badge" height="20" style="vertical-align:middle"> ` +
        `shows the date of Lowdown's latest check of this server. It records that the server is observed; it is not a rating. ` +
        `Markdown: <code>${esc(badgeMd)}</code></p>`,
    );
  }
  // 운영자 리포트 창구 안내(2026-11-25 단락)는 2026-12-05 제목 아래 operatorBox 로 옮김.

  parts.push(`<h2>Does it respond?</h2>`);
  if (st) {
    const c = st.checks_30d ?? {};
    const latest = day(st.latest_check);
    parts.push(`<p>Latest daily check: <strong>${esc(latest)}</strong>: the server ${esc(STATE_TEXT[st.state] ?? "was checked")}.${st.stale ? ` That check is ${esc(int(st.days_since_latest_check))} days old, so it is not a current status.` : ""}</p>`);
    parts.push(
      `<ul><li>Observed days in the last 30: ${esc(int(c.observed))}</li><li>Answered initialize and tools/list: ${esc(int(c.answered))}</li>` +
        `<li>Required authentication: ${esc(int(c.auth_required))}</li><li>No response: ${esc(int(c.no_response))}</li><li>Remotes differed: ${esc(int(c.mixed))}</li></ul>`,
    );
  } else {
    parts.push(`<p>Lowdown has no daily check recorded for this server. This says nothing about its status.</p>`);
  }

  // 인증
  parts.push(`<h2>Does it require authentication?</h2>`);
  if (st) {
    const c = st.checks_30d ?? {};
    const a = int(c.auth_required) ?? 0;
    parts.push(
      a > 0
        ? `<p>It returned HTTP 401/403 on ${esc(a)} of ${esc(int(c.observed))} observed days. Lowdown checks without credentials, so the tools behind authentication were not listed.</p>`
        : `<p>It did not return HTTP 401/403 on any of the ${esc(int(c.observed))} observed days. Lowdown checks without credentials.</p>`,
    );
  } else {
    parts.push(`<p>Not recorded.</p>`);
  }

  // 도구 변경
  parts.push(`<h2>Did its tools change recently?</h2>`);
  const dc = sc?.definition_changes;
  if (dc && typeof dc === "object") {
    if (typeof dc.note === "string") parts.push(`<p>${esc(dc.note)}</p>`);
    const events = Array.isArray(dc.events) ? dc.events : [];
    if (events.length > 0) {
      const items = events.map((e: any) => {
        const kinds = (Array.isArray(e.kinds) ? e.kinds : []).map((k: string) => KIND_TEXT[k]).filter(Boolean).join(", ");
        const tc = e.tool_count && int(e.tool_count.from) !== null ? `; tool count ${esc(int(e.tool_count.from))} → ${esc(int(e.tool_count.to))}` : "";
        const flags = Array.isArray(e.new_flags)
          ? e.new_flags
              .map((f: any) => {
                const t = FLAG_TEXT[f?.rule];
                if (!t) return null;
                const doms = Array.isArray(f.new_domains) && f.new_domains.length ? ` (${f.new_domains.map(esc).join(", ")})` : "";
                return `${esc(t)}${doms}`;
              })
              .filter(Boolean)
          : [];
        const flagText = flags.length ? `; ${flags.join("; ")}` : "";
        return `<li><strong>${esc(day(e.day))}</strong>: ${esc(kinds || "changed")}${tc}${flagText}</li>`;
      });
      parts.push(`<ul>${items.join("")}</ul>`);
    }
  } else {
    parts.push(`<p>No comparison of tool definitions is recorded.</p>`);
  }

  // 도구 목록
  parts.push(`<h2>What tools does it list?</h2>`);
  const names: string[] = Array.isArray(sc?.tools?.names) ? sc.tools.names.filter((n: unknown) => typeof n === "string") : [];
  if (names.length > 0) {
    parts.push(`<p>${esc(names.length)} tool${names.length === 1 ? "" : "s"} on ${esc(day(sc.tools.observed_at))}:</p>`);
    parts.push(`<ul>${names.slice(0, 200).map((n) => `<li><code>${esc(n)}</code></li>`).join("")}</ul>`);
  } else {
    parts.push(`<p>No tool list is recorded (for example, the server required authentication or did not answer tools/list).</p>`);
  }

  // stdio 샌드박스 (2026-12-08): 선언 패키지의 격리 실행 결과가 있을 때만
  const sandboxSection = secSandbox(j);
  if (sandboxSection) parts.push(sandboxSection);

  // 레이다 (2026-12-10): 기록이 있을 때만
  const radarSection = secRadar(j);
  if (radarSection) parts.push(radarSection);

  // Registry
  if (reg) {
    parts.push(`<h2>MCP Registry declaration</h2><ul>`);
    if (reg.name) parts.push(`<li>Registry name: <code>${esc(reg.name)}</code></li>`);
    if (reg.declared_version) parts.push(`<li>Declared version: ${esc(reg.declared_version)}</li>`);
    if (reg.status) parts.push(`<li>Status: ${esc(reg.status)}</li>`);
    if (Array.isArray(reg.remote_hosts) && reg.remote_hosts.length) parts.push(`<li>Declared hosts: ${reg.remote_hosts.map((h: unknown) => `<code>${esc(h)}</code>`).join(", ")}</li>`);
    if (reg.removed_at) parts.push(`<li>Removed from the Registry: ${esc(day(reg.removed_at))}</li>`);
    parts.push(`</ul>`);
  }

  parts.push(howToCheck(name, j));

  const lookup = typeof j.source?.lookup === "string" && j.source.lookup.startsWith(SITE) ? j.source.lookup : `${SITE}/api/reputation/mcp:${name}`;
  parts.push(
    `<footer class="muted"><p>This page is Lowdown's record of observations, not the official page of this server. ` +
      `Lowdown checks every MCP Registry server that can be checked once a day from one network location (POST initialize, then tools/list; no tool calls, no credentials). ` +
      `Each line is a recorded fact with a date, not a score or a judgment. A day without a check is not counted as a failure.</p>` +
      `<p>Data: <a href="${esc(lookup)}">JSON for this server</a> · <a href="https://github.com/PetShopBros/lowdown-data">daily dataset (CC BY 4.0)</a> · <a href="${SITE}/llms.txt">llms.txt</a> · <a href="#source">how to cite</a></p>` +
      `</footer>`,
  );

  const html = shell({
    title: serverTitle(name),
    description: metaDescription(name, message),
    canonical,
    noindex,
    body: parts.join("\n"),
    ...(feedUrl ? { feed: feedUrl } : {}),
  });
  return { html, noindex };
}

// ── stdio 샌드박스 결과 (2026-12-08 공개, 이반 승인) ─────────────────────────────
// 조회 API 의 sandbox·sandbox_note·sandbox_terms 를 그대로 옮긴다. 판정·요약 라벨을 새로 만들지 않고, outcome 뜻만 문장으로 바꾼다.
// 값의 출처·조건은 조회 API(api/reputation/[target].ts "stdio 샌드박스 공개 블록")가 정한다. 이 절은 그리기만 한다.
// 조회 API 와 import 하지 않는 규칙(api/find.ts 머리말) → outcome 목록은 sandbox/README.md 표를 따라 여기 따로 둔다.
// 값이 없으면 서버 기록 페이지에는 아무것도 그리지 않는다("결과 없음"과 "공개 안 함"을 섞지 않음). stdio 메뉴 페이지만 없음을 적는다.
export const SANDBOX_OUTCOME_TEXT: Record<string, string> = {
  ok: "answered initialize and tools/list",
  install_not_found: "package not found in the registry",
  install_version_not_found: "this version not found in the registry",
  install_failed: "install failed",
  install_timeout: "install took longer than 180 seconds",
  install_network: "registry or network error during install",
  install_no_matching_dist: "no installable wheel for this environment (Linux, Python 3.12)",
  no_bin: "the package declares no executable",
  bin_ambiguous: "several executables, none named like the package",
  exited: "process ended before answering initialize",
  init_timeout: "no initialize answer within 30 seconds",
  init_error: "initialize returned an error",
  init_invalid: "initialize answer was not a result object",
  exited_after_init: "process ended after initialize, before tools/list",
  list_timeout: "no tools/list answer within 15 seconds",
  list_error: "tools/list returned an error",
  list_invalid: "tools/list answer had no tools array",
  output_limit: "output over 4 MB",
  runner_error: "Lowdown's own runner failed (not about the package)",
};
const SANDBOX_REGISTRY_RE = /^(npm|pypi)$/;
const SANDBOX_TESTED_TEXT: Record<string, string> = { declared: "declared version", npm_latest: "npm latest", pypi_latest: "PyPI latest" };

/** 조회 응답의 sandbox 행 중 그릴 수 있는 것만(레지스트리·이름·버전·outcome 이 알려진 모양). 최대 10개. */
export function sandboxRows(j: Record<string, any>): Array<Record<string, any>> {
  const rows: any[] = Array.isArray(j.sandbox) ? j.sandbox : [];
  return rows
    .filter((r) => r && typeof r === "object" && SANDBOX_REGISTRY_RE.test(String(r.registry)) && typeof r.name === "string" && PKG_RE.test(r.name) && typeof r.version === "string" && typeof r.outcome === "string" && Object.prototype.hasOwnProperty.call(SANDBOX_OUTCOME_TEXT, r.outcome))
    .slice(0, 10);
}

/** 한 행 → "answered initialize and tools/list (4 tools)" 같은 문장. 설치 스크립트가 있으면 덧붙인다. */
export function sandboxResultText(r: Record<string, any>): string {
  const base = SANDBOX_OUTCOME_TEXT[r.outcome] ?? "recorded";
  const tools = r.outcome === "ok" && Number.isInteger(r.tool_count) ? ` (${r.tool_count} tool${r.tool_count === 1 ? "" : "s"})` : "";
  const scripts = r.install_scripts === true ? "; declares install scripts, which were not run" : "";
  return `${base}${tools}${scripts}`;
}

/** 패키지 한 줄 표기: "npm: pkg 1.2.3" */
const sandboxLabel = (r: Record<string, any>) => `${r.registry}: ${r.name} ${r.version}`;

/** At a glance 표의 한 줄(값이 없으면 null). 패키지 버전이 여럿이면 두 개까지. */
export function sandboxGlanceRow(j: Record<string, any>): [string, string, string | null] | null {
  const rows = sandboxRows(j);
  if (!rows.length) return null;
  const shown = rows.slice(0, 2).map((r) => `${sandboxLabel(r)}: ${sandboxResultText(r)}`);
  return ["Declared package started in a sandbox (stdio)", shown.join("; ") + (rows.length > 2 ? `; ${rows.length - 2} more below` : ""), day(rows[0]!.observed_at)];
}

/**
 * 샌드박스 결과 절. 값이 없으면 emptyText 가 있을 때만 그 문장을, 없으면 빈 문자열.
 * 서버 기록 페이지: emptyText 없이 부른다. stdio 메뉴 페이지: 없음을 적는다.
 */
export function secSandbox(j: Record<string, any>, emptyText: string | null = null): string {
  const h = `<h2>Does its declared package start? (stdio sandbox)</h2>`;
  const rows = sandboxRows(j);
  if (!rows.length) return emptyText ? `${h}<p>${esc(emptyText)}</p>` : "";
  return (
    h +
    `<div class="scroll"><table><thead><tr><th>Package</th><th>Version</th><th>Run as</th><th>Result</th><th>Date</th></tr></thead><tbody>` +
    rows
      .map((r) => {
        const asText = (Array.isArray(r.tested_as) ? r.tested_as : []).map((t: unknown) => SANDBOX_TESTED_TEXT[String(t)]).filter(Boolean).join(", ");
        return `<tr><td>${esc(r.registry)}: <code>${esc(r.name)}</code></td><td>${esc(r.version)}</td><td>${esc(asText)}</td><td>${esc(sandboxResultText(r))}</td><td>${esc(day(r.observed_at) ?? "")}</td></tr>`;
      })
      .join("") +
    `</tbody></table></div>` +
    (typeof j.sandbox_note === "string" ? `<p class="muted">${esc(j.sandbox_note)}</p>` : "") +
    (typeof j.sandbox_terms === "string" ? `<p class="muted">${esc(j.sandbox_terms)}</p>` : "")
  );
}
const SANDBOX_EMPTY = "No sandbox result is recorded for this server's declared packages. Only npm and PyPI packages declared with stdio transport in the MCP Registry are run, each version once. This says nothing about the package.";
const secSandboxMenu = (j: Record<string, any>) => secSandbox(j, SANDBOX_EMPTY);

// ── 레이다 기록 (2026-12-10 공개) ─────────────────────────────────────
// 값의 출처·조건은 조회 API(api/reputation/[target].ts "레이다 공개 블록")가 정한다. 이 절은 그리기만 한다.
const RADAR_RULE_RE = /^[PR][1-7]_[a-z_]{3,40}$/;
const RADAR_SUBJECT_RE = /^[A-Za-z0-9._:@\/+~ -]{1,120}$/;
const RADAR_EVIDENCE_KEYS: Record<string, string> = {
  version: "version",
  kinds: "changed",
  server_version: "server version",
  tool_count: "tool count",
  unchanged_comparisons_before: "unchanged before",
  compared_with: "compared with",
  dormant_days: "dormant days",
  prev_modified: "previous release",
  registry_type: "registry",
  remotes_changed: "remotes changed",
};
/** 조회 응답의 radar 행 중 그릴 수 있는 것만. 최대 20개. */
export function radarRows(j: Record<string, any>): Array<Record<string, any>> {
  const rows: any[] = Array.isArray(j.radar) ? j.radar : [];
  return rows
    .filter((r) => r && typeof r === "object" && typeof r.rule === "string" && RADAR_RULE_RE.test(r.rule) && day(r.day) && typeof r.subject === "string" && RADAR_SUBJECT_RE.test(r.subject))
    .slice(0, 20);
}
/** 증거 값 → "changed: desc; server version: 1.2.3" (알려진 키만, 값은 짧게). */
export function radarEvidenceText(e: unknown): string {
  if (!e || typeof e !== "object") return "";
  const out: string[] = [];
  for (const [k, label] of Object.entries(RADAR_EVIDENCE_KEYS)) {
    const v = (e as Record<string, any>)[k];
    if (v === undefined || v === null) continue;
    let t = "";
    if (Array.isArray(v)) t = v.filter((x) => typeof x === "string").join(", ");
    else if (typeof v === "object" && "from" in v && "to" in v) t = `${v.from} → ${v.to}`;
    else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") t = String(v);
    if (t) out.push(`${label}: ${t.slice(0, 80)}`);
  }
  return out.join("; ");
}
/** At a glance 한 줄(기록이 없으면 null). */
export function radarGlanceRow(j: Record<string, any>): [string, string, string | null] | null {
  const rows = radarRows(j);
  if (!rows.length) return null;
  const latest = rows[0]!;
  return ["Radar records (fixed rules)", `${rows.length} record${rows.length === 1 ? "" : "s"}; latest: ${latest.rule}`, day(latest.day)];
}
/** 레이다 절. 값이 없으면 emptyText 가 있을 때만 그 문장을, 없으면 빈 문자열. */
export function secRadar(j: Record<string, any>, emptyText: string | null = null): string {
  const h = `<h2>Did a fixed rule mark something? (radar)</h2>`;
  const rows = radarRows(j);
  if (!rows.length) return emptyText ? `${h}<p>${esc(emptyText)}</p>` : "";
  return (
    h +
    `<div class="scroll"><table><thead><tr><th>Date</th><th>Rule</th><th>Subject</th><th>Values that matched</th></tr></thead><tbody>` +
    rows
      .map((r) => `<tr><td>${esc(day(r.day))}</td><td><code>${esc(r.rule)}</code>${typeof r.means === "string" ? `<br><span class="muted">${esc(r.means)}</span>` : ""}</td><td>${esc(r.subject_kind)}: <code>${esc(r.subject)}</code></td><td>${esc(radarEvidenceText(r.evidence))}</td></tr>`)
      .join("") +
    `</tbody></table></div>` +
    (typeof j.radar_note === "string" ? `<p class="muted">${esc(j.radar_note)}</p>` : "") +
    (typeof j.radar_terms === "string" ? `<p class="muted">${esc(j.radar_terms)}</p>` : "")
  );
}
const RADAR_EMPTY = "No radar record for this server or its declared packages. Tool-definition rules cover the fixed sample of servers observed every day; package rules cover declared npm and PyPI packages. No record does not mean nothing happened.";
const secRadarMenu = (j: Record<string, any>) => secRadar(j, RADAR_EMPTY);

// ── 메뉴 페이지 (2026-12-03, 이반 승인 A) ─────────────────────────────────────
// /servers/{ns}/{name}?menu=<id> : 조회 API 의 ?menu= 응답(같은 데이터 계약)을 HTML 로. 새 판정·점수 없음.
// noindex, canonical 은 그 서버의 기록 페이지(같은 서버의 일부를 보여 주는 페이지이므로).
// 자바스크립트 없음: 복사할 문장은 한 번 누르면 전체가 선택되는 상자(user-select: all)로 둔다.
export const MENU_PAGES: ReadonlyArray<{ id: string; label: string; title: string }> = [
  { id: "install-check", label: "Before installing", title: "Facts to check before installing" },
  { id: "change-watch", label: "Recent changes", title: "What changed recently" },
  { id: "tool-list", label: "Tool list", title: "Tools it lists" },
  { id: "payment", label: "Payment", title: "Payment asked when connecting" },
  { id: "packages", label: "Packages", title: "Declared npm and PyPI packages" },
  { id: "stdio", label: "stdio start", title: "Declared package started in a sandbox (stdio)" },
  { id: "radar", label: "Radar", title: "Records written by fixed rules (radar)" },
  { id: "declared-vs-observed", label: "Declared vs observed", title: "What is declared vs what is observed" },
  { id: "history", label: "Last 30 days", title: "Each of the last 30 days" },
];
const MENU_IDS = new Set(MENU_PAGES.map((m) => m.id));

/** ?menu= 값 → 메뉴 id. 모르는 값·없음이면 null(서버 기록 페이지를 그대로). */
export function menuOf(raw: unknown): string | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return typeof v === "string" && MENU_IDS.has(v) ? v : null;
}

export const menuPath = (name: string, id: string) => `${pagePath(name)}?menu=${encodeURIComponent(id)}`;

export function menuNav(name: string, current: string | null): string {
  const items = [`<a href="${esc(pagePath(name))}"${current === null ? ' aria-current="page"' : ""}>Overview</a>`];
  // rel=nofollow (2026-12-04): 메뉴·/check 링크는 서버마다 9개라 수집기가 따라오면 페이지가 약 10배로 늘었다(12/3~4, 메뉴 수천 건). 사람·AI 사용자는 그대로 누른다.
  for (const m of MENU_PAGES) items.push(`<a rel="nofollow" href="${esc(menuPath(name, m.id))}"${current === m.id ? ' aria-current="page"' : ""}>${esc(m.label)}</a>`);
  return `<nav class="menu" aria-label="Parts of this record">${items.join("")}</nav>`;
}

const LEVEL_TEXT: Record<number, string> = { 2: "answered initialize and tools/list", 1: "answered initialize only", 0: "no MCP answer" };
const NO_RECORD = "Lowdown has no recorded observation for this. This says nothing about whether the server is safe or unsafe.";

function secStatus(j: Record<string, any>): string {
  const st = objOf(j.status);
  if (!st) return `<h2>Does it respond?</h2><p>${NO_RECORD}</p>`;
  const c = objOf(st.checks_30d) ?? {};
  return (
    `<h2>Does it respond?</h2>` +
    `<p>Latest daily check: <strong>${esc(day(st.latest_check))}</strong>: the server ${esc(STATE_TEXT[st.state] ?? "was checked")}.${st.stale ? ` That check is ${esc(int(st.days_since_latest_check))} days old, so it is not a current status.` : ""}</p>` +
    `<ul><li>Observed days in the last 30: ${esc(int(c.observed))}</li><li>Answered initialize and tools/list: ${esc(int(c.answered))}</li>` +
    `<li>Required authentication (HTTP 401/403): ${esc(int(c.auth_required) ?? 0)}</li><li>No response: ${esc(int(c.no_response))}</li></ul>` +
    `<p class="muted">Lowdown checks without credentials and without calling tools.</p>`
  );
}

function payOption(o: Record<string, any>): string {
  const bits = [o.scheme, o.method, o.network, o.asset ?? o.currency, o.amount ?? o.amount_msat].filter((x) => typeof x === "string" && x !== "");
  return bits.length ? bits.join(" · ") : "terms stated";
}

function secPayment(j: Record<string, any>): string {
  const pay = objOf(j.payment);
  const out: string[] = [`<h2>Does it ask for payment when connecting?</h2>`];
  const ob = objOf(pay?.observed);
  if (!ob) {
    out.push(`<p>${NO_RECORD}</p>`);
  } else if (ob.payment_required !== true) {
    out.push(`<p>On the latest check (<strong>${esc(day(ob.latest_check))}</strong>), no remote answered initialize or tools/list with HTTP 402 payment terms.</p>`);
  } else {
    const rs = (Array.isArray(ob.remotes) ? ob.remotes : []).map((r: any) => {
      const list = [r.options, r.challenges, r.invoices, r.offers].flatMap((x) => (Array.isArray(x) ? x : [])).slice(0, 5);
      const terms = list.map((o: any) => payOption(objOf(o) ?? {}));
      return `<li>${r.remote_host ? `<code>${esc(r.remote_host)}</code>: ` : ""}${esc(r.protocol ?? "payment")}${r.nonstandard ? " (non-standard format)" : ""}${r.stage ? `, at ${esc(r.stage)}` : ""}${terms.length ? `: ${esc(terms.join("; "))}` : ""}</li>`;
    });
    out.push(`<p>On the latest check (<strong>${esc(day(ob.latest_check))}</strong>), it answered with HTTP 402 and stated these terms:</p><ul>${rs.join("")}</ul>`);
  }
  const decl = Array.isArray(pay?.declared) ? pay!.declared : [];
  if (decl.length) {
    out.push(
      `<p>Payment support is also stated (a statement, not a check):</p><ul>` +
        decl.slice(0, 10).map((d: any) => `<li>${esc(d.source === "server_card" ? "server card" : "ERC-8004 registration file")}: ${esc((Array.isArray(d.protocols) ? d.protocols : []).join(", "))} (checked ${esc(day(d.checked_on))})</li>`).join("") +
        `</ul>`,
    );
  }
  out.push(`<p class="muted">Lowdown does not pay, does not call tools, and does not check that payment works. Payment asked only when a tool is called is not seen here.</p>`);
  return out.join("");
}

function pkgStatus(p: Record<string, any>): string {
  const npm = objOf(p.npm);
  const pypi = objOf(p.pypi);
  if (npm) {
    if (npm.status === "found") return `on npm, latest ${npm.latest ?? "unknown"}${npm.latest_deprecated === true ? ", marked deprecated" : ""}${npm.declared_is_latest === false ? ", declared version is not the latest" : ""}`;
    if (npm.status === "not_found") return `npm returns 404${npm.not_found_since && npm.not_found_since !== "first_check" ? ` since ${npm.not_found_since}` : " at every check"}`;
    return "not checked yet";
  }
  if (pypi) {
    if (pypi.status === "found") return `on PyPI, latest ${pypi.latest ?? "unknown"}${pypi.latest_yanked === true ? ", latest yanked" : ""}${pypi.project_status && pypi.project_status !== "active" ? `, project ${pypi.project_status}` : ""}`;
    if (pypi.status === "not_found") return "PyPI returns 404";
    return "not checked yet";
  }
  return typeof p.note === "string" ? p.note : "not checked";
}

function secPackages(j: Record<string, any>): string {
  const pk: any[] = Array.isArray(j.packages) ? j.packages : [];
  if (!pk.length) return `<h2>Declared packages</h2><p>No npm or PyPI package is declared for this server in the MCP Registry.</p>`;
  return (
    `<h2>Declared packages</h2><div class="scroll"><table><thead><tr><th>Package</th><th>Declared version</th><th>Recorded</th></tr></thead><tbody>` +
    pk.slice(0, 20).map((p) => `<tr><td>${esc(p.registry)}: <code>${esc(p.name ?? "")}</code></td><td>${esc(p.declared_version ?? "")}</td><td>${esc(pkgStatus(p))}</td></tr>`).join("") +
    `</tbody></table></div>` +
    (typeof j.packages_note === "string" ? `<p class="muted">${esc(j.packages_note)}</p>` : "")
  );
}

function secDeclared(j: Record<string, any>): string {
  const dvo = objOf(objOf(j.scanner)?.declared_vs_observed);
  if (!dvo) return `<h2>Declared vs observed</h2><p>${NO_RECORD}</p>`;
  const since = objOf(dvo.since);
  const sv = objOf(since?.version);
  const sh = objOf(since?.hosts);
  const vDetail = [dvo.declared_version ? `Registry ${dvo.declared_version}` : "", dvo.observed_server_version ? `server ${dvo.observed_server_version}` : ""].filter(Boolean).join(", ");
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((h: unknown) => typeof h === "string").slice(0, 5).join(", ") : "");
  return (
    `<h2>Declared vs observed</h2><div class="scroll"><table><thead><tr><th>Item</th><th>Recorded</th><th>Date</th></tr></thead><tbody>` +
    `<tr><td>Registry version vs version the server sent</td><td>${esc(compareText(sv, vDetail))}</td><td>${esc(day(sv?.last_compared) ?? "")}</td></tr>` +
    `<tr><td>Registry hosts vs observed hosts</td><td>${esc(compareText(sh, `declared: ${list(dvo.declared_hosts) || "none"}; observed: ${list(dvo.observed_hosts) || "none"}`))}</td><td>${esc(day(sh?.last_compared) ?? "")}</td></tr>` +
    `</tbody></table></div>`
  );
}

function secToolChanges(j: Record<string, any>): string {
  const dc = objOf(objOf(j.scanner)?.definition_changes);
  if (!dc) return `<h2>Did its tools change recently?</h2><p>${NO_RECORD}</p>`;
  const items = (Array.isArray(dc.events) ? dc.events : []).map((e: any) => {
    const kinds = (Array.isArray(e.kinds) ? e.kinds : []).map((k: string) => KIND_TEXT[k]).filter(Boolean).join(", ");
    const flags = (Array.isArray(e.new_flags) ? e.new_flags : []).map((f: any) => FLAG_TEXT[f?.rule]).filter(Boolean);
    return `<li><strong>${esc(day(e.day))}</strong>: ${esc(kinds || "changed")}${flags.length ? `; ${esc(flags.join("; "))}` : ""}</li>`;
  });
  return `<h2>Did its tools change recently?</h2>${typeof dc.note === "string" ? `<p>${esc(dc.note)}</p>` : ""}${items.length ? `<ul>${items.join("")}</ul>` : ""}`;
}

function secContentFlags(j: Record<string, any>): string {
  // 전체 응답에서는 scanner.definition_changes 에서 꺼낸다(조회 API 의 content-flags 메뉴와 같은 규칙)
  const dc = objOf(objOf(j.scanner)?.definition_changes);
  const cf = objOf(j.content_flags) ?? (dc
    ? { checked: dc.content_flags_checked ?? null, events: (Array.isArray(dc.events) ? dc.events : []).filter((e: any) => Array.isArray(e?.new_flags) && e.new_flags.length > 0) }
    : null);
  if (!cf) return "";
  const h = `<h2>Hidden characters or new URLs in tool definitions</h2>`;
  if (cf.checked !== true) return `${h}<p>Not checked.</p>`;
  const ev = Array.isArray(cf.events) ? cf.events : [];
  if (!ev.length) return `${h}<p>None appeared with a recorded change.</p>`;
  return `${h}<ul>${ev.slice(0, 20).map((e: any) => `<li><strong>${esc(day(e.day))}</strong>: ${esc((Array.isArray(e.new_flags) ? e.new_flags : []).map((f: any) => FLAG_TEXT[f?.rule]).filter(Boolean).join("; "))}</li>`).join("")}</ul>`;
}

function secToolList(j: Record<string, any>): string {
  const t = objOf(objOf(j.scanner)?.tools);
  const names: string[] = Array.isArray(t?.names) ? t!.names.filter((n: unknown) => typeof n === "string") : [];
  if (!names.length) return `<h2>What tools does it list?</h2><p>No tool list is recorded (for example, the server required authentication or did not answer tools/list).</p>`;
  return `<h2>What tools does it list?</h2><p>${esc(names.length)} tool${names.length === 1 ? "" : "s"} on ${esc(day(t!.observed_at))}${t!.partial ? " (first page only)" : ""}:</p><ul>${names.slice(0, 200).map((n) => `<li><code>${esc(n)}</code></li>`).join("")}</ul>`;
}

function secRegistryChanges(j: Record<string, any>): string {
  const reg = objOf(j.registry);
  if (!reg) return "";
  const ch = Array.isArray(reg.changes_30d) ? reg.changes_30d : [];
  const h = `<h2>MCP Registry changes, last 30 days</h2>`;
  if (!ch.length) return `${h}<p>None recorded.</p>`;
  return `${h}<ul>${ch.slice(0, 30).map((c: any) => `<li><strong>${esc(day(c.on))}</strong>: ${esc(c.kind)}${c.old !== undefined || c.new !== undefined ? ` ${esc(c.old ?? "")} → ${esc(c.new ?? "")}` : ""}</li>`).join("")}</ul>`;
}

function secHistory(j: Record<string, any>): string {
  const sc = objOf(j.scanner);
  const rows: any[] = Array.isArray(sc?.daily_30d) ? sc!.daily_30d : [];
  const missing: any[] = Array.isArray(sc?.missing_days) ? sc!.missing_days : [];
  if (!rows.length) return `<h2>Each of the last 30 days</h2><p>${NO_RECORD}</p>`;
  const changed = (v: unknown) => (v === true ? "changed" : v === false ? "same" : "");
  return (
    `<h2>Each of the last 30 days</h2><div class="scroll"><table><thead><tr><th>Day</th><th>Result</th><th>HTTP</th><th class="num">Tools</th><th>Tool definitions</th></tr></thead><tbody>` +
    rows.slice(-31).reverse().map((r) => `<tr><td>${esc(day(r.day))}</td><td>${esc(LEVEL_TEXT[r.reached_level] ?? "")}${r.error_type ? ` (${esc(r.error_type)})` : ""}</td><td>${esc(int(r.http_status) ?? "")}</td><td class="num">${esc(int(r.tool_count) ?? "")}</td><td>${esc(changed(r.tools_changed))}</td></tr>`).join("") +
    `</tbody></table></div>` +
    (missing.length ? `<p class="muted">Days without an observation: ${esc(missing.map((m) => day(m.day)).filter(Boolean).join(", "))}. A day without a check is not counted as a failure.</p>` : "")
  );
}

const MENU_SECTIONS: Record<string, Array<(j: Record<string, any>) => string>> = {
  // install-check 는 조회 API 세트와 같은 순서(status, payment, packages, stdio, ...). stdio 결과가 없으면 secSandbox 는 빈 문자열.
  "install-check": [secStatus, secPayment, secPackages, (j) => secSandbox(j), (j) => secRadar(j), secDeclared, secContentFlags],
  "change-watch": [secToolChanges, secContentFlags, secDeclared, secRegistryChanges],
  "tool-list": [secToolList],
  payment: [secPayment],
  packages: [secPackages],
  stdio: [secSandboxMenu],
  radar: [secRadarMenu],
  "declared-vs-observed": [secDeclared],
  history: [secHistory],
};

/** 조회 API ?menu=<id> 응답 → 메뉴 페이지(noindex). 서버 기록이 하나도 없으면 null(404). */
export function renderMenuPage(name: string, menu: string, j: Record<string, any>): string | null {
  const m = MENU_PAGES.find((x) => x.id === menu);
  if (!m) return null;
  // 서버 기록 페이지와 같은 기준(전체 응답): 일일 점검 기록도 Registry 기록도 없으면 404
  const reg = objOf(j.registry);
  if (!objOf(j.status) && !(reg && (reg.listed === true || reg.removed_at))) return null;
  const canonical = `${SITE}${pagePath(name)}`;
  const pageUrl = `${SITE}${menuPath(name, menu)}`;
  const message = typeof j.message === "string" ? j.message : "";
  const base = typeof j.source?.lookup === "string" && j.source.lookup.startsWith(SITE) ? j.source.lookup : `${SITE}/api/reputation/mcp:${name}`;
  const lookup = `${base}?menu=${encodeURIComponent(menu)}`;
  const body = [
    `<p class="muted"><a href="${SITE}/servers">MCP servers observed by Lowdown</a> · <a href="${esc(pagePath(name))}">${esc(name)}</a></p>`,
    `<h1>${esc(name)}: ${esc(m.title)}</h1>`,
    menuNav(name, menu),
    message ? `<p class="lead">${esc(message)}</p>` : "",
    ...(MENU_SECTIONS[menu] ?? []).map((f) => f(j)),
    `<h2>Use this record</h2>`,
    `<p class="muted">Address of this page (one click selects it):</p><code class="pick">${esc(pageUrl)}</code>`,
    `<p class="muted">A question you can paste into an AI assistant:</p><code class="pick">${esc(`What does Lowdown record about the MCP server ${name}? ${pageUrl}`)}</code>`,
    typeof j.source?.cite === "string" ? `<p class="muted">Citation:</p><code class="pick">${esc(j.source.cite)}</code>` : "",
    `<p class="muted">Same record as JSON: <a href="${esc(lookup)}"><code>GET ${esc(lookup)}</code></a></p>`,
    `<footer class="muted"><p>This page is Lowdown's record of observations, not the official page of this server. Each line is a recorded fact with a date, not a score or a judgment. ` +
      `No record says nothing about a server: Lowdown has simply not observed it.</p></footer>`,
  ].filter(Boolean);
  return shell({
    title: `${name}: ${m.title} | Lowdown`,
    description: message || `${m.title} for the MCP server ${name}, from Lowdown's dated records.`,
    canonical,
    noindex: true,
    body: body.join("\n"),
  });
}

/** /privacy: 원격 MCP·조회 API 의 개인정보 처리 안내 (Claude Connectors Directory 등 제출 필수 항목). 사실만, 기록 코드와 같아야 한다. */
export function renderPrivacy(): string {
  return shell({
    title: "Lowdown privacy policy",
    description: "What Lowdown records when you use its lookup API, server pages, or remote MCP server, and what it does not record.",
    canonical: `${SITE}/privacy`,
    noindex: false,
    body:
      `<h1>Privacy policy</h1>` +
      `<p class="muted">Effective 2026-12-07 (previous versions: 2026-12-05, in which the contact in an operator message was optional; 2026-11-19, which did not cover operator messages; 2026-11-05, which did not state how records relate to a person or why they are kept). Applies to ${esc(SITE)} (lookup API, server pages, discovery files, status and agent pages) and the remote MCP server at ${esc(SITE)}/mcp. Operated by ART2META (Republic of Korea).</p>` +
      `<h2>What Lowdown records</h2><ul>` +
      `<li><strong>Requests:</strong> the path and query of each request (for example the server name you looked up and the menu you chose), the HTTP method, the User-Agent header, the Referer header, and the time.</li>` +
      `<li><strong>Lookups:</strong> the lookup target or the Find conditions (including the words given in <code>does</code>), the User-Agent, the <code>ref</code> tag (for example <code>mcp</code> for the remote MCP server), the menu, and the kind of answer returned.</li>` +
      `<li><strong>Remote MCP calls:</strong> for each JSON-RPC message sent to <code>/mcp</code>, the method (for example <code>initialize</code>, <code>tools/list</code>, <code>tools/call</code>), the tool name and menu, whether it succeeded and the error code if not, the response time, the protocol version, the client name and version your MCP client declares in <code>initialize</code>, the optional <code>x-agent-id</code> header, and the User-Agent. Tool argument values are not stored in this record.</li>` +
      `<li><strong>Reported interactions:</strong> only if you call the reporting endpoint or the local proxy reports for you: the identifiers and outcome you send.</li>` +
      `<li><strong>Feedback:</strong> only what you send to the feedback endpoint.</li>` +
      `<li><strong>Operator messages:</strong> only if you send the message form on a server page: the server name, your message, whether you said you operate the server, the email address or GitHub handle you give so the report or reply can reach you (required), the User-Agent and the time. The contact is used only to send the report or reply, is never published, and is deleted on request (see Your choices).</li></ul>` +
      `<h2>What Lowdown does not record</h2><ul>` +
      `<li>IP addresses. Lowdown does not store them.</li>` +
      `<li>Cookies, accounts, or sign-in data. Lowdown has no accounts and sets no cookies.</li>` +
      `<li>The content of your conversation with an AI assistant. The remote MCP server receives only the tool arguments: a lookup target and menu, or Find conditions.</li></ul>` +
      `<h2>How records are used</h2>` +
      `<p>To count how Lowdown is used (for example how many lookups come through the remote MCP server), to find errors, and to decide what to build. Individual request, lookup and MCP call records are not published and are not sold. Lookup targets, Find conditions and IP addresses are never published.</p>` +
      `<p>Lowdown publishes aggregates computed from these records: <a href="${SITE}/status.json">/status.json</a> (operating counts, updated hourly) and <a href="${SITE}/agents">/agents</a> (visits in the last 30 days grouped by the name a client declares in its User-Agent, with days seen, visit and request counts, path kinds, and remote MCP stages). Names are shown as declared, not as verified identities. Requests made by AI assistants on behalf of a person (for example Claude-User) are counted only in totals. To have a declared name removed from /agents, open a <a href="https://github.com/PetShopBros/lowdown-proxy/issues">GitHub issue</a> or write to the address below.</p>` +
      `<p>The public dataset contains Scanner observations and Registry records, not request records.</p>` +
      `<h2>Retention</h2>` +
      `<p>Records are kept without a fixed deletion date. Lowdown is a long-term record, and later counts of how it is used are computed from these records. Individual records are never published or sold (see above).</p><h2>Your choices</h2><p>Records carry no identifier that links them to a person: no IP address, account, cookie or device ID. For that reason Lowdown cannot find or delete the records of a particular person. The exception is an operator message that includes a contact: to have it deleted, use the contact below. If you do not want a lookup to be recorded, use the public dataset at <a href="https://github.com/PetShopBros/lowdown-data">PetShopBros/lowdown-data</a>, which contains the same Scanner observations and can be read without contacting Lowdown. To have a declared client name removed from <a href="${esc(SITE)}/agents">/agents</a>, use the contact below.</p>` +
      `<h2>Service providers</h2>` +
      `<p>Lowdown runs on Vercel (hosting) and Supabase (database). They process requests under their own terms and may keep operational logs, including IP addresses, as their own services do.</p>` +
      `<h2>Contact</h2>` +
      `<p>Questions or requests: <a href="mailto:atom.art2meta@gmail.com">atom.art2meta@gmail.com</a> or <a href="https://github.com/PetShopBros/lowdown-proxy/issues">GitHub issues</a>.</p>`,
  });
}

/** /terms: 이용약관 (ChatGPT 플러그인 등 공개 제출 필수 항목). 무료·인증 없음·관측 사실·보증 없음. */
export function renderTerms(): string {
  return shell({
    title: "Lowdown terms of service",
    description: "Terms for using Lowdown's lookup API, server pages, daily dataset, and remote MCP server.",
    canonical: `${SITE}/terms`,
    noindex: false,
    body:
      `<h1>Terms of service</h1>` +
      `<p class="muted">Effective 2026-10-30. Applies to ${esc(SITE)} (lookup API, server pages, discovery files), the remote MCP server at ${esc(SITE)}/mcp, and the public daily dataset. Operated by ART2META (Republic of Korea).</p>` +
      `<h2>The service</h2>` +
      `<p>Lowdown records what MCP Registry servers declare and what is observed about them once a day, and returns those records with dates and sources. It is free to use. No account, sign-in, or API key is needed.</p>` +
      `<h2>What the records are and are not</h2><ul>` +
      `<li>Records are observed facts from one network location at the time stated. They can be incomplete, delayed, or wrong, and they change from day to day.</li>` +
      `<li>Lowdown does not score, grade, rank, certify, or endorse any server. A record is not a security assessment, and the absence of a record says nothing about a server.</li>` +
      `<li>Decisions you or your software make using the records are your own. Check the current record before relying on an older copy.</li></ul>` +
      `<h2>Data license</h2>` +
      `<p>MCP Registry records and Lowdown Scanner observations are available under <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>. Keep the <code>source</code> block or cite "Lowdown (https://github.com/PetShopBros/lowdown-data)" with the retrieval date when you republish them. The source code is available under the MIT license in the repository.</p>` +
      `<h2>Fair use of the service</h2><ul>` +
      `<li>To read records for many servers, use the <a href="https://github.com/PetShopBros/lowdown-data">daily dataset</a> instead of calling the lookup API once per server.</li>` +
      `<li>Do not try to disrupt the service, bypass its limits, or submit false reports through the reporting endpoint.</li>` +
      `<li>Lowdown may limit or refuse requests that harm the service for other users.</li></ul>` +
      `<h2>No warranty</h2>` +
      `<p>The service and data are provided "as is", without warranties of any kind, to the extent permitted by law. ART2META is not liable for losses arising from use of the records, to the extent permitted by law.</p>` +
      `<h2>Changes</h2>` +
      `<p>These terms may change. The effective date above shows the latest version. The service may change or stop.</p>` +
      `<h2>Privacy and contact</h2>` +
      `<p>See the <a href="${SITE}/privacy">privacy policy</a>. Questions: <a href="mailto:atom.art2meta@gmail.com">atom.art2meta@gmail.com</a> or <a href="https://github.com/PetShopBros/lowdown-proxy/issues">GitHub issues</a>. These terms are governed by the laws of the Republic of Korea.</p>`,
  });
}

// ── 상황판 (2026-11-05): 홈 상단에 최신 스냅샷 요약 ──
// api/status.ts 의 latestStatus·statusCacheSeconds 와 같은 내용(API 파일끼리 import 하지 않는 규칙). 바꿀 때 status.ts·discovery.ts 도 같이.
const STATUS_REFRESH_MINUTE = 57;
const STALE_AFTER_MS = 2 * 3_600_000;
export function statusCacheSeconds(now = Date.now()): number {
  const d = new Date(now);
  const next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), STATUS_REFRESH_MINUTE, 0));
  if (next.getTime() <= now) next.setUTCHours(next.getUTCHours() + 1);
  return Math.min(3600, Math.max(60, Math.ceil((next.getTime() - now) / 1000)));
}
export type StatusSnapshot = { id: number; generated_at: string; data: Record<string, any> };
async function latestStatus(): Promise<StatusSnapshot | null> {
  const base = process.env.LOWDOWN_SUPABASE_URL;
  const key = process.env.LOWDOWN_SUPABASE_KEY;
  if (!base || !key) return null;
  try {
    const r = await fetch(`${base}/rest/v1/status_snapshots?select=id,generated_at,data&order=hour_bucket.desc&limit=1`, {
      headers: { apikey: key, Authorization: `Bearer ${key}`, accept: "application/json" },
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) return null;
    const row = ((await r.json()) as StatusSnapshot[])[0];
    return row && typeof row.data === "object" && row.data !== null ? row : null;
  } catch {
    return null;
  }
}

/** 홈 상단 상황판 HTML. 문장은 스냅샷의 summary_lines·highlights 그대로(세 위치가 같은 문장). 없으면 빈 문자열. */
export function renderStatus(s: StatusSnapshot | null, now = Date.now()): string {
  if (!s) return "";
  const d = s.data;
  const age = now - Date.parse(s.generated_at);
  const stale = !(age >= 0 && age <= STALE_AFTER_MS);
  const lines = (Array.isArray(d.summary_lines) ? d.summary_lines : []).filter((x: unknown) => typeof x === "string");
  const hl = (Array.isArray(d.highlights) ? d.highlights : []).filter((h: any) => typeof h?.text === "string");
  const monitors = (Array.isArray(d.regular_monitors) ? d.regular_monitors : []).slice(0, 10);
  return (
    `<h2>Status <span class="muted">(updated hourly)</span></h2>` +
    (hl.length ? `<p><strong>Highlights, last 7 days</strong></p><ul>${hl.map((h: any) => `<li>${esc(h.text)}</li>`).join("")}</ul>` : "") +
    `<ul>${lines.map((l: string) => `<li>${esc(l)}</li>`).join("")}</ul>` +
    (monitors.length
      ? `<p class="muted">Regular visitors (declared check tools): ${monitors
          .map((m: any) => `${esc(m.name)}${typeof m.median_interval_minutes === "number" ? ` (about every ${esc(Math.round(m.median_interval_minutes))} min)` : ""}`)
          .join(", ")}</p>`
      : "") +
    `<p class="muted">Snapshot ${esc(d.snapshot_id ?? s.id)}, generated ${esc(d.generated_at ?? s.generated_at)}` +
    (stale ? " (more than 2 hours old; the hourly update may be delayed)" : "") +
    `. Names come from User-Agent declarations, not verified identities. <a href="${SITE}/status.json">status.json</a> has the full data and definitions. Visitors by name: <a href="${SITE}/agents">Agent Observatory</a>.</p>`
  );
}


// ── Agent Observatory (2026-11-05) ─────────────────────────────
// /agents, /agents/{kind}/{slug}: 매시 54분 스냅샷(agent_snapshots, supabase/2026-11-05_agents.sql)을 그대로 보여준다.
// api/agents.ts 의 latestAgents·agentsCacheSeconds 와 같은 내용(API 파일끼리 import 하지 않는 규칙). 바꿀 때 둘 다.
// 이름은 User-Agent 선언에서 뽑은 것. 점수·순위·판정 없음. 사람이 실행한 AI 요청·범용 라이브러리·이름 없는 요청·제외 요청은 합계만.
const AGENTS_REFRESH_MINUTE = 59;
export function agentsCacheSeconds(now = Date.now()): number {
  const d = new Date(now);
  const next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), AGENTS_REFRESH_MINUTE, 0));
  if (next.getTime() <= now) next.setUTCHours(next.getUTCHours() + 1);
  return Math.min(3600, Math.max(60, Math.ceil((next.getTime() - now) / 1000)));
}
export type AgentSnapshot = { id: number; generated_at: string; data: Record<string, any> };
async function latestAgents(): Promise<AgentSnapshot | null> {
  const base = process.env.LOWDOWN_SUPABASE_URL;
  const key = process.env.LOWDOWN_SUPABASE_KEY;
  if (!base || !key) return null;
  try {
    const r = await fetch(`${base}/rest/v1/agent_snapshots?select=id,generated_at,data&order=hour_bucket.desc&limit=1`, {
      headers: { apikey: key, Authorization: `Bearer ${key}`, accept: "application/json" },
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) return null;
    const row = ((await r.json()) as AgentSnapshot[])[0];
    return row && typeof row.data === "object" && row.data !== null ? row : null;
  } catch {
    return null;
  }
}

export const AGENT_KINDS = ["prober", "crawler", "other"] as const;
const SLUG_RE = /^[a-z0-9._-]{1,100}$/;
const KIND_LABEL: Record<string, string> = { prober: "declares a check tool", crawler: "declares a crawler", other: "name only" };
const PATH_LABEL: Record<string, string> = {
  mcp: "/mcp", lookup_api: "lookup API", find_api: "find API", server_pages: "server pages", discovery_files: "discovery files",
  well_known: "/.well-known", home: "home", other: "other",
};
const n = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const fmt = (v: unknown): string => n(v).toLocaleString("en-US");
const dayOf = (v: unknown): string => (typeof v === "string" ? v.slice(0, 10) : "");

function pathMixText(pm: unknown): string {
  if (!pm || typeof pm !== "object") return "";
  return Object.entries(pm as Record<string, unknown>)
    .filter(([, v]) => n(v) > 0)
    .sort((a, b) => n(b[1]) - n(a[1]))
    .map(([k, v]) => `${esc(PATH_LABEL[k] ?? k)} ${esc(fmt(v))}`)
    .join(" · ");
}
function mcpText(m: any): string {
  const st = (k: string) => `${fmt(m?.[k]?.attempts)}/${fmt(m?.[k]?.ok)}`;
  return `${st("initialize")} · ${st("tools_list")} · ${st("tools_call")}`;
}
const intervalText = (a: any): string =>
  typeof a.median_interval_minutes === "number" ? `about every ${esc(Math.round(a.median_interval_minutes))} min` : "unknown";

function agentsHeader(d: Record<string, any>): string {
  return (
    `<p class="lead">User-Agent declarations and observed request activity of systems that visited Lowdown in the last 30 days. ` +
    `A name is not a verified identity and not a count of independent operators. No score, rank or verdict.</p>`
  );
}
function snapshotLine(s: AgentSnapshot, now: number): string {
  const d = s.data;
  const age = now - Date.parse(s.generated_at);
  const stale = !(age >= 0 && age <= 2 * 3_600_000);
  return (
    `<p class="muted">Updated hourly. Snapshot ${esc(d.snapshot_id ?? s.id)}, generated ${esc(d.generated_at ?? s.generated_at)}` +
    (stale ? " (more than 2 hours old; the hourly update may be delayed)" : "") +
    `. Window ${esc(dayOf(d.window?.from))} to ${esc(dayOf(d.window?.to))} (UTC). ` +
    `MCP messages recorded since ${esc(dayOf(d.mcp_recorded_since) || "n/a")}; earlier periods have no record, not zero calls. ` +
    `Definitions and limits: <a href="${SITE}/agents.json">agents.json</a>.</p>`
  );
}

/** /agents 목록 */
export function renderAgents(s: AgentSnapshot, now = Date.now()): string {
  const d = s.data;
  const agents: any[] = Array.isArray(d.agents) ? d.agents : [];
  const t = d.totals ?? {};
  const ag = d.aggregates ?? {};
  const rows = agents
    .filter((a) => AGENT_KINDS.includes(a?.declared_kind) && typeof a?.slug === "string" && SLUG_RE.test(a.slug))
    .map((a) =>
      `<tr><td><a href="/agents/${esc(a.declared_kind)}/${esc(encodeURIComponent(a.slug))}">${esc(a.name)}</a>${a.regular ? ` <span class="muted">regular</span>` : ""}</td>` +
      `<td>${esc(KIND_LABEL[a.declared_kind] ?? "")}</td>` +
      `<td class="num">${esc(fmt(a.days_seen))}</td><td class="num">${esc(fmt(a.visits))}</td><td class="num">${esc(fmt(a.requests))}</td>` +
      `<td>${intervalText(a)}</td><td>${esc(dayOf(a.last_seen))}</td>` +
      `<td class="muted">${pathMixText(a.path_mix)}</td><td class="num">${mcpText(a.mcp)}</td></tr>`,
    );
  return shell({
    title: "Agent Observatory: systems that visit Lowdown",
    description: `User-Agent declarations and request activity of ${agents.length} named systems that visited Lowdown in the last 30 days. Not verified identities; no scores.`,
    canonical: `${SITE}/agents`,
    noindex: false,
    body:
      `<h1>Agent Observatory</h1>` + agentsHeader(d) +
      `<div class="tiles">` +
      `<div class="tile"><b>${esc(fmt(t.names))}</b>names seen</div>` +
      `<div class="tile"><b>${esc(fmt(t.regular_names))}</b>regular (3+ days)</div>` +
      `<div class="tile"><b>${esc(fmt(t.by_kind?.prober))}</b>declare a check tool</div>` +
      `<div class="tile"><b>${esc(fmt(t.by_kind?.crawler))}</b>declare a crawler</div>` +
      `<div class="tile"><b>${esc(fmt(t.tools_call_ok))}</b>successful MCP tools/call</div>` +
      `</div>` +
      snapshotLine(s, now) +
      `<div class="scroll"><table><thead><tr><th>Name (declared)</th><th>Kind (declared)</th><th class="num">Days</th><th class="num">Visits</th><th class="num">Requests</th>` +
      `<th>Interval</th><th>Last seen</th><th>Paths</th><th class="num">MCP init · list · call<br><span class="muted">attempts/ok</span></th></tr></thead>` +
      `<tbody>${rows.join("")}</tbody></table></div>` +
      `<h2>Counted only in totals</h2><ul>` +
      `<li>AI assistants acting for a person (for example Claude-User): ${esc(fmt(ag.ai_user?.requests))} requests. Not listed by name.</li>` +
      `<li>Generic HTTP library names (for example node, python-httpx): ${esc(fmt(ag.http_libraries?.requests))} requests. A library name does not identify an agent.</li>` +
      `<li>No name in the User-Agent (including browser-style strings): ${esc(fmt(ag.unnamed?.requests))} requests.</li>` +
      `<li>Names removed on request: ${esc(fmt(ag.opted_out?.names))} names, ${esc(fmt(ag.opted_out?.requests))} requests. The names are not published.</li></ul>` +
      `<h2>Order and removal</h2>` +
      `<p>Order is days seen, then requests, then name. It is not a ranking. Which servers a visitor looked up is not shown. ` +
      `To remove a name from this list, open an issue at <a href="https://github.com/PetShopBros/lowdown-proxy/issues">GitHub</a> or write to <a href="mailto:atom.art2meta@gmail.com">atom.art2meta@gmail.com</a>. Removed names stay in the totals; records are kept.</p>` +
      `<footer class="muted"><a href="${SITE}/">Lowdown</a> · <a href="${SITE}/status.json">status.json</a> · <a href="${SITE}/agents.json">agents.json</a> · <a href="${SITE}/privacy">privacy</a></footer>`,
  });
}

/** /agents/{kind}/{slug} 상세. 없으면 null(404). */
export function renderAgent(s: AgentSnapshot, kind: string, slug: string, now = Date.now()): string | null {
  if (!(AGENT_KINDS as readonly string[]).includes(kind) || !SLUG_RE.test(slug)) return null;
  const agents: any[] = Array.isArray(s.data.agents) ? s.data.agents : [];
  const a = agents.find((x) => x?.declared_kind === kind && x?.slug === slug);
  if (!a) return null;
  const daily: any[] = Array.isArray(a.daily) ? a.daily : [];
  const max = Math.max(1, ...daily.map((x) => n(x?.requests)));
  const urls: string[] = (Array.isArray(a.declared_urls) ? a.declared_urls : []).filter((u: unknown) => typeof u === "string" && /^https?:\/\//.test(u));
  const clients: string[] = (Array.isArray(a.declared_client_names) ? a.declared_client_names : []).filter((c: unknown) => typeof c === "string");
  const m = a.mcp ?? {};
  const stage = (k: string, label: string) => `<tr><td>${label}</td><td class="num">${esc(fmt(m[k]?.attempts))}</td><td class="num">${esc(fmt(m[k]?.ok))}</td></tr>`;
  return shell({
    title: `${String(a.name ?? slug).slice(0, 80)}: observed visits to Lowdown`,
    description: `User-Agent declaration and observed request activity for the name ${String(a.name ?? slug).slice(0, 80)} in the last 30 days. Not a verified identity; no score.`,
    canonical: `${SITE}/agents/${kind}/${encodeURIComponent(slug)}`,
    noindex: false,
    body:
      `<p class="muted"><a href="/agents">Agent Observatory</a></p>` +
      `<h1>${esc(a.name)}</h1>` +
      `<p class="lead">${esc(KIND_LABEL[kind] ?? "")} (User-Agent declaration). A name is not a verified identity; the same name may be used by different operators.</p>` +
      `<ul>` +
      `<li>Declared User-Agent: <code>${esc(a.declared_user_agent)}</code>${n(a.user_agent_variants) > 1 ? ` <span class="muted">(${esc(fmt(a.user_agent_variants))} different User-Agent strings under this name)</span>` : ""}</li>` +
      (urls.length ? `<li>Addresses written in the User-Agent (self-description, not proof of identity; Lowdown does not open them): ${urls.map((u) => `<code>${esc(u)}</code>`).join(", ")}</li>` : "") +
      (clients.length ? `<li>clientInfo names sent in MCP initialize: ${clients.map((c) => `<code>${esc(c)}</code>`).join(", ")}</li>` : "") +
      `<li>First seen ${esc(dayOf(a.first_seen))}, last seen ${esc(dayOf(a.last_seen))} (UTC)</li>` +
      `<li>Last 30 days: ${esc(fmt(a.days_seen))} days, ${esc(fmt(a.visits))} visits, ${esc(fmt(a.requests))} requests; interval ${intervalText(a)}${a.regular ? "; regular visitor" : ""}</li>` +
      `<li>Paths: ${pathMixText(a.path_mix) || "none"}</li>` +
      `</ul>` +
      `<h2>Remote MCP</h2>` +
      `<table><thead><tr><th>Stage</th><th class="num">Attempts</th><th class="num">OK</th></tr></thead><tbody>` +
      stage("initialize", "initialize") + stage("tools_list", "tools/list") + stage("tools_call", "tools/call") +
      `</tbody></table>` +
      `<p class="muted">OK means Lowdown returned a result without an error; it does not mean the visitor achieved its goal.</p>` +
      `<h2>Requests per day (UTC)</h2>` +
      `<table><tbody>${daily
        .map((x) => `<tr><td>${esc(dayOf(x?.day))}</td><td class="num">${esc(fmt(x?.requests))}</td><td style="width:60%"><span class="bar" style="width:${Math.max(1, Math.round((n(x?.requests) / max) * 100))}%"></span></td></tr>`)
        .join("")}</tbody></table>` +
      snapshotLine(s, now) +
      `<footer class="muted"><a href="/agents">All names</a> · <a href="${SITE}/agents.json">agents.json</a> · To remove this name from the list: <a href="https://github.com/PetShopBros/lowdown-proxy/issues">GitHub</a> or <a href="mailto:atom.art2meta@gmail.com">atom.art2meta@gmail.com</a></footer>`,
  });
}

export interface ListRow {
  target_id: string;
  latest_day: string | null;
  latest_state: string | null;
}

/** target_status_summary 행 → 페이지 이름. mcp:{ns}/{name} 이고 안전한 문자만. */
export function nameOf(targetId: unknown): string | null {
  if (typeof targetId !== "string" || !targetId.startsWith("mcp:")) return null;
  const n = targetId.slice(4);
  return NAME_RE.test(n) ? n : null;
}

// 홈 운영자 안내 한 줄 (2026-12-07, 이반 승인): 검색창 바로 아래. 새 페이지 없이 서버 페이지의 운영자 상자와 샘플 리포트로 잇는다.
export const OPERATOR_LINE =
  `<p><strong>Run an MCP server?</strong> Search its name above to see what Lowdown has recorded, then request a free report from its page. ` +
  `<a href="${SAMPLE_REPORT_PATH}">See a sample report (PDF)</a>.</p>`;

// 월간 보고서 목록 (2026-12-29, 이반 승인): 달마다 고치지 않도록 목록 주소로 잇는다(scanner/pages.ts 가 만든다).
export const REPORTS_LINE =
  `<p><strong>Monthly reports:</strong> <a href="https://petshopbros.github.io/lowdown-pages/reports/">MCP server reports by month</a>, ` +
  `with how many servers answered, asked for credentials or changed their tools.</p>`;

// 서버 목록 쪽 나누기 (2026-12-29, 이반 승인): 1만 줄에서 잘려 "9503 servers" 라고 적던 것을 고침. /servers = 첫 쪽, 나머지는 ?page=N.
//   한 쪽은 DB 요청 한 번(1,000줄). 모든 쪽 번호를 링크로 두어 수집기가 어느 서버든 두 번 만에 닿는다.
export const LIST_PAGE_SIZE = 1_000;
export type ListPage = { page: number; pages: number; total: number };
/** ?page= → 쪽 번호. 없으면 1, 모양이 틀리면 null(404). */
export function listPageOf(raw: unknown): number | null {
  if (raw === undefined || raw === "") return 1;
  return typeof raw === "string" && /^[1-9]\d{0,3}$/.test(raw) ? Number(raw) : null;
}
export const listPath = (page: number) => (page === 1 ? "/servers" : `/servers?page=${page}`);
export function listNav(p: ListPage): string {
  if (p.pages < 2) return "";
  const step = (n: number, label: string, rel: string) => (n >= 1 && n <= p.pages ? `<a rel="${rel}" href="${listPath(n)}">${label}</a>` : "");
  const nums = Array.from({ length: p.pages }, (_, i) => i + 1).map((n) => (n === p.page ? `<strong aria-current="page">${n}</strong>` : `<a href="${listPath(n)}">${n}</a>`));
  return `<nav class="menu" aria-label="Pages of the server list">${step(p.page - 1, "Previous", "prev")}${step(p.page + 1, "Next", "next")}${nums.join("")}</nav>`;
}

export function renderIndex(rows: ListRow[], opts: { home?: boolean; statusHtml?: string; list?: ListPage } = {}): string {
  const lp = opts.list;
  const num = (v: number) => v.toLocaleString("en-US");
  const items = rows
    .map((r) => ({ n: nameOf(r.target_id), r }))
    .filter((x): x is { n: string; r: ListRow } => x.n !== null)
    .map(({ n, r }) => `<li><a href="${esc(pagePath(n))}">${esc(n)}</a> <span class="muted">${esc(STATE_TEXT[r.latest_state ?? ""] ?? "")}${day(r.latest_day) ? `, ${esc(day(r.latest_day))}` : ""}</span></li>`);
  const home = opts.home === true;
  return shell({
    title: home ? "Lowdown: daily evidence about MCP servers" : `MCP servers observed by Lowdown: daily status and tool changes${lp && lp.page > 1 ? ` (page ${lp.page})` : ""}`,
    description: `Daily status and tool definition changes for ${num(lp?.total ?? items.length)} MCP Registry servers observed by Lowdown.${lp && lp.page > 1 ? ` Page ${lp.page} of ${lp.pages}.` : ""}`,
    canonical: home ? `${SITE}/` : `${SITE}${listPath(lp?.page ?? 1)}`,
    noindex: false,
    body:
      (home
        ? `<h1>Lowdown</h1><p class="lead">Lowdown records, once a day, what MCP Registry servers actually do: whether they answer initialize and tools/list, whether they require authentication, and when their tool definitions change. Recorded facts with dates, not scores.</p>` +
          `<p>Look up one server: <code>GET ${SITE}/api/reputation/mcp:{namespace}/{name}</code> · <a href="${SITE}/llms.txt">llms.txt</a> · <a href="${SITE}/openapi.json">OpenAPI</a> · <a href="https://github.com/PetShopBros/lowdown-data">daily dataset (CC BY 4.0)</a> · <a href="https://github.com/PetShopBros/lowdown-proxy">source</a></p>` +
          searchForm() +
          OPERATOR_LINE +
          CHECK_LINE +
          REPORTS_LINE +
          BULK_LINE +
          (opts.statusHtml ?? "") +
          `<h2>Observed servers</h2>`
        : `<h1>MCP servers observed by Lowdown</h1>` + searchForm() + CHECK_LINE + BULK_LINE) +
      `<p class="lead">${esc(num(lp?.total ?? items.length))} MCP Registry servers with a recorded daily check${lp ? ", including servers that have since left the Registry" : ""}. Each page states whether the server answered initialize and tools/list, whether it required authentication, and how its tool definitions changed, with dates.</p>` +
      `<p class="muted">Recorded facts from one network location, not scores. <a href="${SITE}/llms.txt">llms.txt</a> · <a href="https://github.com/PetShopBros/lowdown-data">dataset</a></p>` +
      (lp ? `<h2>By name, page ${lp.page} of ${lp.pages}</h2>${listNav(lp)}` : "") +
      `<ul>${items.join("")}</ul>` +
      (lp ? listNav(lp) : ""),
  });
}

// ── 사람용 검색 (2026-11-27) ─────────────────────────────
// 입력 1칸(GET /search?q=). 서버 페이지처럼 /api/find 를 ref=page 로 불러 HTML 로 바꾼다 → 검색 로직·쿼리를 새로 만들지 않는다.
//   "ns/name"(앞의 mcp: 허용)이 정확히 맞으면 그 서버 페이지로 302. 아니면 결과 목록.
//   슬래시 없는 단어 1~3개 → does(Registry 이름 + 관측된 도구 이름), 슬래시가 든 이름 일부 → q(Registry 이름 일부).
// 결과 페이지는 noindex. 점수·정렬 선택 없음(이름순, 최대 SEARCH_LIMIT개).
export const SEARCH_LIMIT = 20;
const SEARCH_DOES_RE = /^[A-Za-z0-9._-]{2,30}( [A-Za-z0-9._-]{2,30}){0,2}$/;
const SEARCH_Q_RE = /^[A-Za-z0-9._~\-/]{2,100}$/;

export type SearchPlan =
  | { kind: "empty" }
  | { kind: "bad" }
  | { kind: "name"; name: string; param: "q"; value: string }
  | { kind: "words"; param: "does"; value: string }
  | { kind: "part"; param: "q"; value: string };

export function planSearch(raw: unknown): SearchPlan {
  const s = (typeof raw === "string" ? raw : "").trim().replace(/\s+/g, " ").replace(/^mcp:/i, "");
  if (!s) return { kind: "empty" };
  if (NAME_RE.test(s) && s.length <= 100) return { kind: "name", name: s, param: "q", value: s };
  if (!s.includes("/") && SEARCH_DOES_RE.test(s)) return { kind: "words", param: "does", value: s.toLowerCase() };
  if (SEARCH_Q_RE.test(s)) return { kind: "part", param: "q", value: s };
  return { kind: "bad" };
}

export function searchForm(value = "", since: string | null = null, today: string = new Date().toISOString().slice(0, 10)): string {
  // 날짜 칸 (2026-12-10): 비워 두면 지금과 같은 검색. 고르면 서버 페이지가 그날 이후 바뀐 것을 먼저 보여 준다(?since=).
  const dateVal = since && /^\d{4}-\d{2}-\d{2}$/.test(since) ? since : "";
  return (
    `<form class="search" action="/search" method="get" role="search">` +
    `<label for="lowdown-q">Find a server</label>` +
    `<input id="lowdown-q" name="q" type="search" value="${esc(value)}" maxlength="100" placeholder="io.github.user/server or postgres" autocomplete="off">` +
    `<label for="lowdown-since">Changed since (optional)</label>` +
    `<input id="lowdown-since" name="since" type="date" min="${SINCE_FLOOR_DAY}" max="${esc(today)}" value="${esc(dateVal)}">` +
    `<button type="submit">Search</button></form>` +
    `<p class="muted">A full Registry name (namespace/name) opens its page. One to three words match Registry names and observed tool names. ` +
    `With a day, each server page opens with what changed in its tool definitions since then (observed once a day, UTC).</p>`
  );
}

export function renderSearch(input: string, plan: SearchPlan, found: { total: number | null; results: unknown[] } | null, since: string | null = null): string {
  const parts: string[] = [`<h1>Find an MCP server</h1>`, searchForm(input, since)];
  const link = (n: string) => (since ? `${pagePath(n)}?since=${since}#changed-since` : pagePath(n));
  if (plan.kind === "empty") {
    parts.push(`<p>Type a Registry name (for example <code>io.github.user/server</code>) or what the server does (for example <code>postgres</code>).</p>`);
  } else if (plan.kind === "bad" || !found) {
    parts.push(`<p>Use a Registry name (2-100 characters: letters, digits, . _ ~ - /) or one to three words of 2-30 characters each.</p>`);
  } else {
    const rows = found.results
      .map((x) => {
        const r = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
        const n = typeof r.name === "string" && NAME_RE.test(r.name) ? r.name : null;
        if (!n) return "";
        const d = typeof r.latest_check === "string" ? r.latest_check.slice(0, 10) : null;
        const st = typeof r.state === "string" ? STATE_TEXT[r.state] ?? "" : "";
        const what = st || (d ? "last checked" : "no check recorded");
        const tools = typeof r.tool_count === "number" && Number.isInteger(r.tool_count) ? `, ${r.tool_count} tools` : "";
        return `<li><a href="${esc(link(n))}">${esc(n)}</a> <span class="muted">${esc(what)}${d ? `, ${esc(d)}` : ""}${esc(tools)}${since ? `; open to see changes since ${esc(since)}` : ""}</span></li>`;
      })
      .filter((s) => s !== "");
    const total = typeof found.total === "number" ? found.total : rows.length;
    if (!rows.length) {
      parts.push(`<p>No observed server matched <strong>${esc(input)}</strong>. Lowdown searches Registry names and the tool names it observed. Having no record here says nothing about a server.</p>`);
    } else {
      parts.push(`<p>${esc(total)} server${total === 1 ? "" : "s"} matched${total > rows.length ? `, first ${rows.length} by name` : ""}. Recorded facts with dates, not scores; the order is by name only.</p><ul>${rows.join("")}</ul>`);
      if (total > rows.length) {
        const api = `${SITE}/api/find?${plan.param}=${encodeURIComponent(plan.value)}`;
        parts.push(`<p class="muted">Add a word to narrow the list, or read every match from <a href="${esc(api)}">the find API</a> (next_offset for the following pages).</p>`);
      }
    }
  }
  parts.push(`<p class="muted"><a href="/">Home</a> · <a href="/servers">All observed servers</a></p>`);
  return shell({
    title: "Find an MCP server | Lowdown",
    description: "Search MCP servers observed by Lowdown by Registry name or by what they do. Recorded facts with dates, not scores.",
    canonical: `${SITE}/search`,
    noindex: true,
    body: parts.join(""),
  });
}

// ── 여러 서버 한 번에 점검: /check (2026-12-03, 이반 승인 B-2) ───────────────────
// GET /check?s=<줄마다 이름 하나> → 이름마다 기존 조회 API(전체 응답)를 불러 한 덩어리씩. 새 판정·정렬 없음(입력 순서 그대로).
// 서버 측에서도 최대 CHECK_MAX 개, 입력 CHECK_INPUT_MAX 자. 같은 이름은 처음 한 번만(대소문자 무시) 보여 주고 몇 개 겹쳤는지 적는다.
// noindex, canonical 은 /check 자체(여러 서버를 담은 페이지를 한 서버로 묶지 않음).
export const CHECK_MAX = 25;
export const CHECK_INPUT_MAX = 4000;
const CHECK_TOKEN = /^[A-Za-z0-9@._~:\/-]{1,214}$/;

export type CheckItem = { input: string; target: string | null };
export type CheckPlan = { items: CheckItem[]; duplicates: number; over: number; truncated: boolean; empty: boolean };

// 주소로 찾기 (2026-12-29, 이반 승인): 원격 서버는 주소의 호스트 이름만 쓴다. 경로·쿼리·사용자 정보는 비밀값일 수 있어 버린다.
//   host:<이름> → MCP Registry 가 그 호스트를 선언한 항목. 사내·개인 주소(.local 등, IP, 한 단어)는 찾지 않는다.
const HOST_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/;
const PRIVATE_HOST_RE = /\.(local|localhost|internal|intranet|lan|home|corp|arpa|ts\.net)$/;
export function publicHost(raw: string): string | null {
  const h = raw.toLowerCase().replace(/^.*@/, "").replace(/:\d+$/, "").replace(/\.$/, "");
  return HOST_RE.test(h) && !PRIVATE_HOST_RE.test(h) ? h : null;
}

/** 입력 한 개 → 조회 API 대상. 형식이 안 맞으면 null(조회하지 않음). */
export function checkTarget(raw: string): string | null {
  const t = raw.trim();
  const addr = /^(?:host:|https?:\/\/)([^\/?#\s]+)/i.exec(t);
  if (addr) {
    const h = publicHost(addr[1]!);
    return h ? `host:${h}` : null;
  }
  if (!CHECK_TOKEN.test(t)) return null;
  if (/^(mcp|npm|pypi):/.test(t)) {
    const rest = t.slice(t.indexOf(":") + 1);
    if (!rest) return null;
    if (t.startsWith("mcp:")) return NAME_RE.test(rest) ? t : null;
    return /^[@A-Za-z0-9._~\/-]{1,214}$/.test(rest) ? t : null;
  }
  if (t.startsWith("@")) return /^@[A-Za-z0-9._~-]+\/[A-Za-z0-9._~-]+$/.test(t) ? `npm:${t}` : null; // npm 범위 패키지
  if (t.includes("/")) return NAME_RE.test(t) ? `mcp:${t}` : null; // Registry 이름 ns/name
  return t.length >= 2 && !t.includes(":") ? t : null; // 짧은 이름: API 가 Registry·관측 이름에서 찾는다(여럿이면 후보)
}

/** ?s= (문자열 또는 배열) → 점검 목록 */
export function planCheck(raw: unknown): CheckPlan {
  const joined = (Array.isArray(raw) ? raw.filter((x) => typeof x === "string").join("\n") : typeof raw === "string" ? raw : "");
  const truncated = joined.length > CHECK_INPUT_MAX;
  const tokens = joined.slice(0, CHECK_INPUT_MAX).split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
  const seen = new Set<string>();
  const items: CheckItem[] = [];
  let duplicates = 0;
  let over = 0;
  for (const input of tokens) {
    const target = checkTarget(input);
    const key = (target ?? input).toLowerCase();
    if (seen.has(key)) { duplicates++; continue; }
    seen.add(key);
    if (items.length >= CHECK_MAX) { over++; continue; }
    // 주소는 호스트 이름만 화면·공유 주소에 남긴다
    const shown = target?.startsWith("host:") ? target : /^https?:\/\//i.test(input) ? "(an address that cannot be looked up)" : input.slice(0, 214);
    items.push({ input: shown, target });
  }
  return { items, duplicates, over, truncated, empty: items.length === 0 };
}

export const checkUrl = (inputs: string[]) => `/check?s=${encodeURIComponent(inputs.join("\n"))}`;

export function checkForm(value = ""): string {
  return (
    `<form action="/check" method="get">` +
    `<label for="s"><strong>Names to check</strong>, one per line: a Registry name (<code>io.github.user/server</code>), the host name of a remote server (<code>host:mcp.example.com</code>), an npm package (<code>@scope/package</code> or <code>npm:name</code>), a PyPI package (<code>pypi:name</code>), or a short name.</label>` +
    `<textarea id="s" name="s" rows="8" style="display:block;width:100%;box-sizing:border-box;font:inherit;font-size:.9rem;margin:.4em 0;padding:.5em;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg)">${esc(value)}</textarea>` +
    `<div class="search" style="margin-top:0"><button type="submit">Check</button><span class="muted">Up to ${CHECK_MAX} servers. Results keep your order.</span></div>` +
    `</form>`
  );
}

// ── 설정 파일 붙여넣기 (2026-12-03, 이반 승인 B-1) ────────────────────────────
// 설정 파일은 브라우저 안에서만 읽는다. 붙여넣는 칸에는 name 속성이 없어 양식 제출에 실리지 않는다.
// 읽는 것: 서버 항목의 command·args 중 패키지 이름 한 개, url 이 있다는 사실. env·headers·인자의 다른 값은 읽지 않고 보내지 않는다.
// 결과(패키지·이름 목록)는 위의 입력칸(s)에 채워 넣고, 사용자가 확인한 뒤 Check 를 누르면 그 목록만 GET 으로 간다.
// 같은 코드를 테스트가 문자열 그대로 평가한다(scanner/check-page.test.ts) — 브라우저에서 도는 코드와 시험한 코드가 같다.
export const CONFIG_PARSER_JS = String.raw`function lowdownExtract(text) {
  var out = [], skipped = [], seen = {};
  var data;
  try { data = JSON.parse(text); } catch (e) { return { error: "not_json", ids: [], skipped: [] }; }
  var groups = [];
  (function walk(o, depth) {
    if (!o || typeof o !== "object" || depth > 6) return;
    for (var k in o) {
      if (!Object.prototype.hasOwnProperty.call(o, k)) continue;
      var v = o[k];
      if ((k === "mcpServers" || k === "servers" || k === "context_servers" || k === "mcp_servers") && v && typeof v === "object" && !Array.isArray(v)) groups.push(v);
      else if (v && typeof v === "object") walk(v, depth + 1);
    }
  })(data, 0);
  function add(id) { var key = id.toLowerCase(); if (!seen[key]) { seen[key] = 1; out.push(id); } }
  function pkgAfter(args, from) {
    for (var i = from; i < args.length; i++) {
      var a = args[i];
      if (typeof a !== "string") return null;
      if (a === "--package" || a === "-p" || a === "--from") { if (typeof args[i + 1] === "string") return args[i + 1]; return null; }
      if (a.charAt(0) === "-") continue;
      return a;
    }
    return null;
  }
  function npmName(s) {
    if (!s) return null;
    var m = /^(@[A-Za-z0-9._~-]+\/[A-Za-z0-9._~-]+|[A-Za-z0-9._~-]+)(@[^\/]*)?$/.exec(s);
    return m ? m[1] : null;
  }
  function pypiName(s) {
    if (!s) return null;
    var m = /^([A-Za-z0-9._-]+)(\[[^\]]*\])?([=<>!~@].*)?$/.exec(s);
    return m ? m[1] : null;
  }
  function hostName(u) {
    var m = typeof u === "string" ? /^https?:\/\/([^\/?#\s]+)/i.exec(u) : null;
    if (!m) return null;
    var h = m[1].toLowerCase().replace(/^.*@/, "").replace(/:\d+$/, "").replace(/\.$/, "");
    if (h.length > 253 || !/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(h)) return null;
    return /\.(local|localhost|internal|intranet|lan|home|corp|arpa|ts\.net)$/.test(h) ? null : h;
  }
  for (var g = 0; g < groups.length; g++) {
    for (var name in groups[g]) {
      if (!Object.prototype.hasOwnProperty.call(groups[g], name)) continue;
      var s = groups[g][name];
      if (!s || typeof s !== "object") continue;
      var label = String(name).slice(0, 80);
      var cmd = typeof s.command === "string" ? s.command.split(/[\\\/]/).pop().replace(/\.(cmd|exe)$/i, "").toLowerCase() : "";
      var args = Array.isArray(s.args) ? s.args : [];
      var id = null;
      if (cmd === "npx" || cmd === "bunx") id = npmName(pkgAfter(args, 0));
      else if ((cmd === "pnpm" || cmd === "yarn") && args[0] === "dlx") id = npmName(pkgAfter(args, 1));
      else if ((cmd === "pnpm" || cmd === "npm") && args[0] === "exec") id = npmName(pkgAfter(args, 1));
      else if (cmd === "uvx") { var p = pkgAfter(args, 0); id = pypiName(p); if (id) id = "pypi:" + id; }
      else if (cmd === "uv" && args[0] === "tool" && args[1] === "run") { var p2 = pkgAfter(args, 2); id = pypiName(p2); if (id) id = "pypi:" + id; }
      else if (cmd === "pipx" && args[0] === "run") { var p3 = pkgAfter(args, 1); id = pypiName(p3); if (id) id = "pypi:" + id; }
      if (id && id.charAt(0) !== "@" && id.indexOf(":") < 0) id = "npm:" + id;
      var remote = typeof s.url === "string" ? s.url : typeof s.serverUrl === "string" ? s.serverUrl : typeof s.httpUrl === "string" ? s.httpUrl : null;
      if (id === "npm:mcp-remote") for (var r = 0; r < args.length; r++) if (hostName(args[r])) { remote = args[r]; id = null; break; }
      if (id) { add(id); continue; }
      if (remote && hostName(remote)) { add("host:" + hostName(remote)); continue; }
      if (remote) skipped.push({ name: label, reason: "remote address without a public host name" });
      else if (cmd === "docker" || cmd === "podman") skipped.push({ name: label, reason: "container image (not looked up)" });
      else skipped.push({ name: label, reason: cmd ? "local command (" + cmd.slice(0, 20) + ")" : "no command" });
    }
  }
  if (!groups.length) return { error: "no_servers", ids: [], skipped: [] };
  return { ids: out.slice(0, 25), more: Math.max(0, out.length - 25), skipped: skipped.slice(0, 50) };
}`;

// 붙여넣기 칸 + 화면 연결. 결과는 #s 에 채우고, 무엇을 보내는지·건너뛴 것을 바로 아래에 보여 준다. 자동 제출하지 않는다.
const CONFIG_UI_JS = String.raw`(function () {
  var box = document.getElementById("cfg"), btn = document.getElementById("cfg-go"), msg = document.getElementById("cfg-msg"), s = document.getElementById("s");
  if (!box || !btn || !msg || !s) return;
  function esc(t) { return String(t).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  // 이름 칸에 설정 파일을 잘못 붙여넣고 Check 를 누르면 보내지 않고 위 칸처럼 읽는다. 전체 주소는 보내기 전에 호스트 이름으로 줄인다.
  if (s.form) s.form.addEventListener("submit", function (e) {
    if (s.value.indexOf("{") >= 0) { e.preventDefault(); box.value = s.value; s.value = ""; btn.click(); return; }
    s.value = s.value.replace(/https?:\/\/([^\/?#\s,]+)[^\s,]*/gi, function (_, h) { return "host:" + h.replace(/^.*@/, "").replace(/:\d+$/, ""); });
  });
  btn.addEventListener("click", function () {
    var r = lowdownExtract(box.value);
    box.value = "";
    if (r.error === "not_json") { msg.innerHTML = "That is not valid JSON. Paste the whole file, or type names in the box below."; return; }
    if (r.error === "no_servers") { msg.innerHTML = "No mcpServers or servers section was found."; return; }
    s.value = r.ids.join("\n");
    var html = r.ids.length ? "<p>These " + r.ids.length + " names were put in the box below. Only they are sent when you press Check:</p><ul>" + r.ids.map(function (x) { return "<li><code>" + esc(x) + "</code></li>"; }).join("") + "</ul>" : "<p>No server Lowdown can look up was found in the file.</p>";
    if (r.more) html += "<p>" + r.more + " more were left out (up to 25).</p>";
    if (r.skipped.length) html += "<p>Not looked up:</p><ul>" + r.skipped.map(function (x) { return "<li>" + esc(x.name) + ": " + esc(x.reason) + "</li>"; }).join("") + "</ul>";
    msg.innerHTML = html;
    s.focus();
  });
})();`;

export function configPasteBlock(): string {
  return (
    `<section style="margin:1.6em 0"><label for="cfg"><strong>Paste your MCP config file</strong> (Claude Desktop, Claude Code, Cursor, VS Code, Windsurf and similar JSON files)</label>` +
    `<textarea id="cfg" rows="8" autocomplete="off" spellcheck="false" style="display:block;width:100%;box-sizing:border-box;font:inherit;font-size:.85rem;margin:.4em 0;padding:.5em;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg)" placeholder='{"mcpServers": {"filesystem": {"command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem"]}}}'></textarea>` +
    `<p class="muted"><strong>The file is read in your browser and is not sent to Lowdown.</strong> Only the package names and the host names of remote servers are put in the box below, where you can see and edit them before pressing Check. ` +
    `API keys, environment variables, headers, the rest of each address and other arguments are not sent or stored. The paste box is cleared after reading. Without JavaScript this box does nothing; type names below instead.</p>` +
    `<div class="search" style="margin-top:0"><button type="button" id="cfg-go">Read names from the file</button></div>` +
    `<div id="cfg-msg" class="muted" aria-live="polite"></div>` +
    `</section>` +
    `<script id="cfg-parse">${CONFIG_PARSER_JS}\n${CONFIG_UI_JS}</script>`
  );
}

const NO_RECORD_CHECK = "No record: Lowdown has no recorded observation of this server. This does not mean it is safe or unsafe.";

/** 조회 API 전체 응답 하나 → 사실 몇 줄(판정 없음) */
export function checkFacts(j: Record<string, any>): string[] {
  const out: string[] = [];
  const st = objOf(j.status);
  if (st) {
    const c = objOf(st.checks_30d) ?? {};
    out.push(`Latest check ${day(st.latest_check) ?? "?"}: ${STATE_TEXT[st.state] ?? "checked"}${st.stale ? " (not a current status)" : ""}; answered on ${int(c.answered) ?? 0} of ${int(c.observed) ?? 0} observed days in 30`);
  } else {
    out.push("No daily check recorded");
  }
  const dc = objOf(objOf(j.scanner)?.definition_changes);
  if (dc && day(dc.last_change)) out.push(`Tool definitions last changed ${day(dc.last_change)}`);
  else if (dc && int(dc.compared_days)) out.push(`Tool definitions unchanged in ${int(dc.compared_days)} compared days`);
  const flagged = (Array.isArray(dc?.events) ? dc!.events : []).filter((e: any) => Array.isArray(e?.new_flags) && e.new_flags.length > 0);
  if (flagged.length) out.push(`A URL or hidden characters appeared in a tool definition on ${flagged.map((e: any) => day(e.day)).filter(Boolean).slice(0, 3).join(", ")}`);
  const ob = objOf(objOf(j.payment)?.observed);
  if (ob) out.push(ob.payment_required === true ? `Answered with HTTP 402 payment terms on ${day(ob.latest_check)}` : `No HTTP 402 on ${day(ob.latest_check)}`);
  const pk: any[] = Array.isArray(j.packages) ? j.packages : [];
  if (pk.length) {
    const marks = pk.map((p) => {
      const n = objOf(p.npm);
      const y = objOf(p.pypi);
      if (n?.status === "not_found" || y?.status === "not_found") return `${p.name}: 404`;
      if (n?.latest_deprecated === true) return `${p.name}: latest deprecated`;
      if (y?.latest_yanked === true) return `${p.name}: latest yanked`;
      if (y?.project_status && y.project_status !== "active") return `${p.name}: ${y.project_status}`;
      return null;
    }).filter(Boolean);
    // 확인한 것(npm·PyPI 에서 found/not_found)과 확인하지 않은 것(oci 등, 아직 미확인)을 나눠 센다 — 확인 안 한 것을 "표시 없음"으로 세지 않게
    const checked = pk.filter((p) => ["found", "not_found"].includes(objOf(p.npm)?.status) || ["found", "not_found"].includes(objOf(p.pypi)?.status)).length;
    const unchecked = pk.length - checked;
    const tail = unchecked ? `; ${unchecked} not checked by Lowdown` : "";
    if (marks.length) out.push(`Packages: ${marks.slice(0, 3).join("; ")}${tail}`);
    else if (checked) out.push(`${checked} declared package${checked === 1 ? "" : "s"} checked, none marked deprecated, yanked or 404${tail}`);
    else out.push(`${pk.length} declared package${pk.length === 1 ? "" : "s"}, not checked by Lowdown (only npm and PyPI are checked)`);
  }
  const since = objOf(objOf(objOf(j.scanner)?.declared_vs_observed)?.since);
  const v = objOf(since?.version);
  const h = objOf(since?.hosts);
  if (v && typeof v.match === "boolean") out.push(`Registry version ${v.match ? "matches" : "differs from"} the version the server sent`);
  if (h && typeof h.match === "boolean") out.push(`Observed hosts ${h.match ? "match" : "differ from"} the Registry`);
  return out;
}

export type CheckResult = { item: CheckItem; status: "ok" | "none" | "invalid" | "unavailable"; json?: Record<string, any> };

// 주소로 찾은 결과가 하나가 아닐 때의 문장 (2026-12-29). 0곳 = Registry 에 그 주소를 선언한 항목이 없음(서버가 없다는 뜻이 아님).
const HOST_NONE = "No MCP Registry entry declares this host name, so Lowdown has no record of it. This does not mean it is safe or unsafe.";
const hostMany = (n: number) => `${n >= HOST_ROWS_MAX ? `${n} or more` : n} MCP Registry entries declare this host name. Check one by its full name`;
const HOST_ROWS_MAX = 200;
/** host → 그 호스트를 선언한 Registry 이름들. 읽지 못하면 null. */
async function namesByHost(supabase: any, hosts: string[]): Promise<Map<string, string[]> | null> {
  const out = new Map<string, string[]>();
  const rs = await Promise.all(hosts.map((h) => supabase.from("registry_state").select("name").contains("hosts", [h]).is("removed_at", null).order("name", { ascending: true }).limit(HOST_ROWS_MAX)));
  for (let i = 0; i < hosts.length; i++) {
    if (rs[i].error) return null;
    out.set(hosts[i]!, ((rs[i].data ?? []) as Array<{ name: unknown }>).map((x) => x.name).filter((n): n is string => typeof n === "string" && NAME_RE.test(n)));
  }
  return out;
}

/** 최근 7일 안에 도구가 바뀐 결과인가. 비교한 적이 없으면 null. */
export function changedRecently(r: CheckResult, today: string): boolean | null {
  const dc = objOf(objOf(r.json?.scanner)?.definition_changes);
  if (r.status !== "ok" || !dc) return null;
  const last = day(dc.last_change);
  if (!last) return int(dc.compared_days) ? false : null;
  return Date.parse(today) - Date.parse(last) <= 7 * 86_400_000;
}

// 결과 하나 → 화면(checkBlock)과 Markdown(checkMarkdown)이 같이 쓰는 판정. 둘이 다르게 말하지 않게 한 곳에서.
function checkResolve(r: CheckResult) {
  const j = r.json ?? {};
  const resolved = typeof j.resolved_target === "string" && j.resolved_target.startsWith("mcp:") ? j.resolved_target.slice(4) : null;
  const name = resolved && NAME_RE.test(resolved) ? resolved : null;
  const reg = objOf(j.registry);
  const hasPage = !!(name && (objOf(j.status) || (reg && (reg.listed === true || reg.removed_at))));
  const cands: string[] = [...new Set<string>([...(Array.isArray(j.registry_candidates) ? j.registry_candidates : []), ...(Array.isArray(j.scanner_candidates) ? j.scanner_candidates : [])]
    .map((c: unknown) => (typeof c === "string" ? c.replace(/^mcp:/, "") : ""))
    .filter((c: string) => NAME_RE.test(c)))].slice(0, 5);
  const noRecord = r.status === "none" || (!hasPage && !objOf(j.status) && !(Array.isArray(j.packages) && j.packages.length));
  return { j, name, hasPage, cands, noRecord };
}

function checkBlock(r: CheckResult, today: string): string {
  const input = `<strong>${esc(r.item.input)}</strong>`;
  if (r.item.target?.startsWith("host:") && r.status === "none") return `<div class="chk"><p>${input}</p><p class="muted">${esc(HOST_NONE)}</p></div>`;
  const many = Array.isArray(r.json?.host_names) ? (r.json!.host_names as string[]) : null;
  if (many) return `<div class="chk"><p>${input}</p><p class="muted">${esc(hostMany(many.length))}: ${many.slice(0, 5).map((c) => `<a href="${esc(pagePath(c))}">${esc(c)}</a>`).join(", ")}${many.length > 5 ? ", …" : ""}</p></div>`;
  if (r.status === "invalid") return `<div class="chk"><p>${input}</p><p class="muted">Not a name Lowdown can look up (use a Registry name, an npm or PyPI package, or a short name).</p></div>`;
  if (r.status === "unavailable") return `<div class="chk"><p>${input}</p><p class="muted">Could not be loaded just now. Reload the page to try again.</p></div>`;
  const { j, name, hasPage, cands, noRecord } = checkResolve(r);
  const head = hasPage
    ? `<p>${input}${name!.toLowerCase() !== r.item.input.replace(/^mcp:/, "").toLowerCase() ? ` → <code>${esc(name)}</code>` : ""} <span class="muted">· <a href="${esc(pagePath(name!))}">Overview</a> · <a href="${esc(menuPath(name!, "install-check"))}">Before installing</a> · <a rel="nofollow" href="${esc(pagePath(name!))}/feed.xml">Changes by RSS</a></span></p>`
    : `<p>${input}</p>`;
  const recent = changedRecently(r, today) === true;
  if (noRecord) {
    const more = cands.length ? `<p class="muted">Several names match: ${cands.map((c) => `<a href="${esc(pagePath(c))}">${esc(c)}</a>`).join(", ")}. Put the full name on its own line to check one.</p>` : "";
    return `<div class="chk">${head}<p class="muted">${esc(NO_RECORD_CHECK)}</p>${more}</div>`;
  }
  return `<div class="chk">${head}<ul>${checkFacts(j).map((f) => `<li${recent && f.startsWith("Tool definitions last changed") ? ' class="hit"' : ""}>${esc(f)}</li>`).join("")}</ul></div>`;
}

// 결과 전체를 Markdown 한 덩어리로 (2026-12-03): AI·문서에 그대로 붙여 넣는 용도. 스크립트·전송 없음(한 번 클릭으로 선택).
//   화면과 같은 사실 줄(checkFacts)만 쓴다. 판정·점수 없음. 출처 주소·조회 날짜·확인하지 않은 범위를 함께 적는다.
export function checkMarkdown(results: CheckResult[], share: string, retrieved: string): string {
  const lines = [`# Lowdown MCP check (retrieved ${retrieved})`, ""];
  for (const r of results) {
    const input = r.item.input.replace(/[\r\n]+/g, " ");
    if (r.status === "invalid") { lines.push(`## ${input}`, "- Not a name Lowdown can look up", ""); continue; }
    if (r.status === "unavailable") { lines.push(`## ${input}`, "- Could not be loaded when this page was made", ""); continue; }
    if (input.startsWith("host:") && r.status === "none") { lines.push(`## ${input}`, `- ${HOST_NONE}`, ""); continue; }
    if (Array.isArray(r.json?.host_names)) { const m = r.json!.host_names as string[]; lines.push(`## ${input}`, `- ${hostMany(m.length)}: ${m.slice(0, 5).join(", ")}${m.length > 5 ? ", …" : ""}`, ""); continue; }
    const { j, name, hasPage, cands, noRecord } = checkResolve(r);
    const shown = hasPage && name!.toLowerCase() !== input.replace(/^mcp:/, "").toLowerCase() ? `${input} → ${name}` : input;
    lines.push(`## ${shown}`);
    if (noRecord) {
      lines.push(`- ${NO_RECORD_CHECK}`);
      if (cands.length) lines.push(`- Several Registry names match: ${cands.join(", ")}`);
    } else {
      for (const f of checkFacts(j)) lines.push(`- ${f}`);
    }
    if (hasPage) lines.push(`- Record: ${SITE}${pagePath(name!)}`);
    lines.push("");
  }
  lines.push(
    "Recorded facts with dates from Lowdown's daily checks (initialize and tools/list, no tool calls, no credentials, one network location). Not scores or judgments. No record says nothing about a server. Tool behaviour, source code and remote servers' runtime were not checked.",
    `Source: ${share} (Lowdown, CC BY 4.0)`,
  );
  return lines.join("\n");
}

export function renderCheck(plan: CheckPlan, results: CheckResult[], rawInput: string, today = new Date().toISOString().slice(0, 10)): string {
  const parts: string[] = [`<p class="muted"><a href="/">Lowdown</a> · <a href="/servers">All observed servers</a></p>`, `<h1>Check my MCP servers</h1>`];
  parts.push(`<p class="lead">See which of your servers changed their tools, and when. Each one gets Lowdown's recorded facts with dates: the latest daily check, tool definition changes, payment asked when connecting, declared packages and Registry declarations. No scores and no ranking.</p>`);
  // 결과가 있으면 결과가 먼저, 없으면 붙여넣기 칸이 먼저
  const form = configPasteBlock() + checkForm(plan.empty ? "" : plan.items.map((i) => i.input).join("\n"));
  if (plan.empty) parts.push(form);
  if (!plan.empty) {
    const notes: string[] = [];
    if (plan.duplicates) notes.push(`${plan.duplicates} repeated name${plan.duplicates === 1 ? " was" : "s were"} shown once`);
    if (plan.over) notes.push(`only the first ${CHECK_MAX} were checked; ${plan.over} more were not`);
    if (plan.truncated) notes.push(`the input was cut at ${CHECK_INPUT_MAX} characters`);
    parts.push(`<h2>Results (${plan.items.length})</h2>`);
    if (notes.length) parts.push(`<p class="muted">${esc(notes.join("; "))}.</p>`);
    const seen = results.map((r) => changedRecently(r, today)).filter((x) => x !== null);
    const hits = seen.filter(Boolean).length;
    if (seen.length) parts.push(`<p class="lead"><strong${hits ? ' class="hit"' : ""}>${hits} of ${seen.length} server${seen.length === 1 ? "" : "s"} with a compared tool list changed ${seen.length === 1 ? "its" : "their"} tools in the last 7 days.</strong> A change is often a normal update.</p>`);
    parts.push(results.map((r) => checkBlock(r, today)).join(""));
    parts.push(`<h2>Check other servers</h2>${form}`);
    const share = `${SITE}${checkUrl(plan.items.map((i) => i.input))}`;
    parts.push(`<h2>Copy these results</h2><p class="muted">As Markdown, to paste into an AI assistant or a document (one click selects it).</p>` +
      `<pre class="pick" style="white-space:pre-wrap">${esc(checkMarkdown(results, share, today))}</pre>`);
    parts.push(`<h2>Keep this list</h2><p class="muted">Bookmark this page or keep its address (one click selects it). Opening it again shows the records as they are then.</p><code class="pick">${esc(share)}</code>`);
  } else if (rawInput.trim()) {
    parts.push(`<p>No name in the input could be looked up. Put one Registry name or package per line.</p>`);
  }
  parts.push(`<footer class="muted"><p>Each line is a recorded fact with a date from Lowdown's daily checks (initialize and tools/list, no tool calls, no credentials, one network location), not a score or a judgment. ` +
    `No record says nothing about a server. Order is the order you entered. <a href="${SITE}/llms.txt">Definitions</a></p></footer>`);
  return shell({
    title: "Check several MCP servers at once | Lowdown",
    description: "Paste the MCP servers you use or plan to install and see Lowdown's recorded facts for each: daily checks, tool definition changes, payment, packages. No scores.",
    canonical: `${SITE}/check`,
    noindex: true,
    body: parts.join("\n"),
  });
}

export function renderSitemap(rows: ListRow[]): string {
  const urls = rows
    .map((r) => ({ n: nameOf(r.target_id), d: day(r.latest_day) }))
    .filter((x): x is { n: string; d: string | null } => x.n !== null)
    .map(({ n, d }) => `<url><loc>${esc(`${SITE}${pagePath(n)}`)}</loc>${d ? `<lastmod>${d}</lastmod>` : ""}</url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n<url><loc>${SITE}/servers</loc></url>\n${urls.join("\n")}\n</urlset>\n`;
}

// ── sitemap 분할 (2026-11-05) ──────────────────────────────
// /sitemap.xml 은 sitemap index. 하위: /sitemaps/pages.xml(고정 페이지) + /sitemaps/servers-N.xml(서버 5,000개씩, 자동으로 늘어남).
// 배경: 목록을 MAX_LIST(10,000)로 잘라 sitemap 을 만들어 12,127개 중 약 2,100개 서버 페이지가 빠졌다(GPTBot 서버 상세 수집이 정확히 10,000에서 멈춤).
// 포함: target_status_summary 의 서버(관측 기록이 있어 페이지가 열림) 중 이름 형식이 맞고, Registry 에서 deleted 가 아닌 것. target_id 순.
// lastmod (2026-12-05): 서버 카드의 마지막 변경일(server_cards.last_change_day — 도구 정의·Registry·패키지·연결 상태가 바뀐 날, scanner/last-change.ts).
//   없으면 넣지 않는다. 예전엔 최신 점검일(latest_day)이라 바뀐 게 없어도 매일 새 날짜였다(Bing 은 lastmod 로 재크롤 순서를 정함).
export const SITEMAP_PART_SIZE = 5_000; // 규격 상한 50,000 보다 작게
const MAX_SITEMAP_ROWS = 500_000;
export const STATIC_PAGES = ["/", "/servers", "/agents", "/privacy", "/terms", "/connect", "/operators", "/data", "/status"] as const;
export type SitemapEntry = { loc: string; lastmod: string | null };

/** 목록 → 중복 없는 서버 URL (target_id 순). deleted 와 이름 형식 밖은 뺀다.
 *  changes 를 주면 lastmod = 그 서버의 마지막 변경일(없으면 lastmod 없음). 주지 않으면 예전 방식(latest_day). */
export function sitemapEntries(rows: ListRow[], deleted: ReadonlySet<string> = new Set(), changes?: ReadonlyMap<string, string>): SitemapEntry[] {
  const seen = new Set<string>();
  const out: SitemapEntry[] = [];
  for (const r of [...rows].sort((a, b) => (a.target_id < b.target_id ? -1 : a.target_id > b.target_id ? 1 : 0))) {
    if (deleted.has(r.target_id)) continue;
    const n = nameOf(r.target_id);
    if (!n) continue;
    const loc = `${SITE}${pagePath(n)}`;
    if (seen.has(loc)) continue;
    seen.add(loc);
    out.push({ loc, lastmod: changes ? day(changes.get(r.target_id)) : day(r.latest_day) });
  }
  return out;
}

export function sitemapParts(entries: SitemapEntry[], size = SITEMAP_PART_SIZE): SitemapEntry[][] {
  const parts: SitemapEntry[][] = [];
  for (let i = 0; i < entries.length; i += size) parts.push(entries.slice(i, i + size));
  return parts;
}

const maxDay = (es: SitemapEntry[]): string | null => es.reduce<string | null>((m, e) => (e.lastmod && (!m || e.lastmod > m) ? e.lastmod : m), null);

export function renderSitemapIndex(parts: SitemapEntry[][]): string {
  const items = [`<sitemap><loc>${SITE}/sitemaps/pages.xml</loc></sitemap>`].concat(
    parts.map((p, i) => {
      const lm = maxDay(p);
      return `<sitemap><loc>${SITE}/sitemaps/servers-${i + 1}.xml</loc>${lm ? `<lastmod>${lm}</lastmod>` : ""}</sitemap>`;
    }),
  );
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${items.join("\n")}\n</sitemapindex>\n`;
}

export function renderUrlset(entries: SitemapEntry[]): string {
  const urls = entries.map((e) => `<url><loc>${esc(e.loc)}</loc>${e.lastmod ? `<lastmod>${e.lastmod}</lastmod>` : ""}</url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`;
}

/** /sitemaps/{file} → 'pages' | 서버 묶음 번호(1부터) | null */
export function sitemapFile(file: unknown): "pages" | number | null {
  if (file === "pages.xml") return "pages";
  const m = typeof file === "string" ? /^servers-([1-9]\d{0,3})\.xml$/.exec(file) : null;
  return m ? Number(m[1]) : null;
}

async function deletedTargets(supabase: any): Promise<Set<string> | null> {
  const out = new Set<string>();
  for (let from = 0; from < MAX_SITEMAP_ROWS; from += 1000) {
    const r = await supabase.from("server_cards").select("target_id").eq("registry_status", "deleted").order("target_id", { ascending: true }).range(from, from + 999);
    if (r.error) return null;
    const rows = (r.data ?? []) as Array<{ target_id: string }>;
    for (const x of rows) out.add(x.target_id);
    if (rows.length < 1000) break;
  }
  return out;
}

/** 서버 카드의 마지막 변경일(target_id → YYYY-MM-DD). 읽기 실패(열이 아직 없을 때 포함)면 빈 표 → lastmod 없이 낸다. */
async function changeDays(supabase: any): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let from = 0; from < MAX_SITEMAP_ROWS; from += 1000) {
    const r = await supabase.from("server_cards").select("target_id,last_change_day").not("last_change_day", "is", null).order("target_id", { ascending: true }).range(from, from + 999);
    if (r.error) return new Map();
    const rows = (r.data ?? []) as Array<{ target_id: string; last_change_day: string | null }>;
    for (const x of rows) if (typeof x.last_change_day === "string") out.set(x.target_id, x.last_change_day);
    if (rows.length < 1000) break;
  }
  return out;
}

async function listRows(supabase: any, max = MAX_LIST): Promise<ListRow[] | null> {
  const out: ListRow[] = [];
  for (let from = 0; from < max; from += 1000) {
    const r = await supabase.from("target_status_summary").select("target_id,latest_day,latest_state").order("target_id", { ascending: true }).range(from, from + 999);
    if (r.error) return null;
    const rows = (r.data ?? []) as ListRow[];
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}

/** 서버 목록 한 쪽 + 전체 수. 없는 쪽이면 "none", 읽지 못하면 null. */
async function listPageRows(supabase: any, page: number): Promise<{ rows: ListRow[]; list: ListPage } | "none" | null> {
  const from = (page - 1) * LIST_PAGE_SIZE;
  const r = await supabase
    .from("target_status_summary")
    .select("target_id,latest_day,latest_state", { count: "exact" })
    .like("target_id", "mcp:%/%")
    .order("target_id", { ascending: true })
    .range(from, from + LIST_PAGE_SIZE - 1);
  if (r.error) return r.error.code === "PGRST103" ? "none" : null; // PGRST103: 끝을 넘은 범위
  const rows = (r.data ?? []) as ListRow[];
  if (typeof r.count !== "number") return null;
  if (rows.length === 0) return "none";
  return { rows, list: { page, pages: Math.max(1, Math.ceil(r.count / LIST_PAGE_SIZE)), total: r.count } };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "GET" && req.method !== "HEAD") return res.status(405).send("Method not allowed");
  const kind = typeof req.query.kind === "string" ? req.query.kind : "";
  const ua = header(req, "user-agent", 300);
  const supabase = getSupabase();

  const unavailable = () => {
    res.setHeader("Retry-After", "120");
    res.setHeader("Cache-Control", "no-store");
    return res.status(503).send("Temporarily unavailable. Retry later.");
  };

  // 그래프 이미지 (2026-12-26): 서버 카드 1행만 읽는다(배지와 같은 원천). CDN 하루, 브라우저 1시간.
  //   없는 서버도 200 + "기록 없음" 그림 — 남의 README 에서 이미지가 깨지지 않게. DB 를 못 읽으면 503(기록 없음이라고 말하지 않는다).
  if (kind === "chart") {
    const name = `${typeof req.query.ns === "string" ? req.query.ns : ""}/${typeof req.query.name === "string" ? req.query.name : ""}`;
    if (!NAME_RE.test(name)) return res.status(404).send("Not found");
    if (!supabase) return unavailable();
    const r = await supabase.from("server_cards").select("body").eq("target_id", `mcp:${name}`).limit(1);
    if (r.error) return unavailable();
    const raw = (r.data ?? [])[0]?.body as unknown;
    let card: Record<string, any> | null = null;
    try {
      card = objOf(typeof raw === "string" ? JSON.parse(raw) : raw);
    } catch {
      return unavailable();
    }
    res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=3600, s-maxage=86400, stale-while-revalidate=86400");
    return res.status(200).send(req.method === "HEAD" ? "" : renderChart(name, chartData(card)));
  }

  let path = "";
  let noStore = false;
  let status = 200;
  let body = "";
  let type = "text/html; charset=utf-8";

  if (kind === "server") {
    const ns = typeof req.query.ns === "string" ? req.query.ns : "";
    const nm = typeof req.query.name === "string" ? req.query.name : "";
    const name = `${ns}/${nm}`;
    if (!NAME_RE.test(name)) return res.status(404).send("Not found");
    const menu = menuOf(req.query.menu);
    // ?since= (2026-12-10): 기본 페이지에서만. 방문 기록 경로에도 남긴다(어떤 기간을 물었는지).
    const since = menu ? null : sinceOf(req.query.since);
    path = menu ? menuPath(name, menu) : since ? `${pagePath(name)}?since=${since}` : pagePath(name);
    const host = header(req, "host", 200) ?? "lowdown-proxy.vercel.app";
    let r: Response;
    try {
      // nc=1(실사용·검색 봇) 이면 안쪽 API 조회도 캐시를 건너뛰게 넘긴다.
      // 메뉴 페이지도 전체 응답을 쓴다: ?menu= 응답에는 status·registry 가 빠질 수 있어 서버가 있는지 판단할 수 없음(12/3 배포 확인).
      //   어떤 메뉴를 열었는지는 방문 기록 경로(?menu=)에 남는다.
      r = await fetch(`https://${host}/api/reputation/mcp:${name}?ref=page${since ? `&since=${since}` : ""}${req.query.nc === "1" ? "&nc=1" : ""}`, {
        headers: { "user-agent": ua ?? "", accept: "application/json" },
        signal: AbortSignal.timeout(9000),
      });
    } catch {
      return unavailable();
    }
    if (r.status === 503) return unavailable();
    if (!r.ok) return res.status(404).send("Not found");
    const jj = (await r.json()) as Record<string, any>;
    const menuHtml = menu ? renderMenuPage(name, menu, jj) : null;
    const page = menu ? (menuHtml ? { html: menuHtml, noindex: true } : null) : renderServerPage(name, jj, { interest: req.query.interest === "alerts", sent: req.query.sent === "1" ? "ok" : req.query.sent === "0" ? "error" : req.query.sent === "c" ? "contact" : null, since });
    if (!page) {
      status = 404;
      body = "Not found";
      type = "text/plain; charset=utf-8";
    } else body = page.html;
  } else if (kind === "terms") {
    path = "/terms";
    body = renderTerms();
  } else if (kind === "privacy") {
    path = "/privacy";
    body = renderPrivacy();
  } else if (kind === "agents" || kind === "agent") {
    const snap = await latestAgents();
    if (!snap) return unavailable();
    if (kind === "agents") {
      path = "/agents";
      body = renderAgents(snap);
    } else {
      const ak = typeof req.query.akind === "string" ? req.query.akind : "";
      const slug = typeof req.query.slug === "string" ? req.query.slug : "";
      const html = renderAgent(snap, ak, slug);
      if (!html) return res.status(404).send("Not found");
      path = `/agents/${ak}/${slug}`;
      body = html;
    }
  } else if (kind === "sitemap" || kind === "sitemap-part") {
    if (!supabase) return unavailable();
    const which = kind === "sitemap" ? null : sitemapFile(req.query.file);
    if (kind === "sitemap-part" && which === null) return res.status(404).send("Not found");
    type = "application/xml; charset=utf-8";
    if (which === "pages") {
      path = "/sitemaps/pages.xml";
      body = renderUrlset(STATIC_PAGES.map((p) => ({ loc: `${SITE}${p}`, lastmod: null })));
    } else {
      const [rows, deleted, changes] = await Promise.all([listRows(supabase, MAX_SITEMAP_ROWS), deletedTargets(supabase), changeDays(supabase)]);
      if (!rows || !deleted) return unavailable();
      const parts = sitemapParts(sitemapEntries(rows, deleted, changes));
      if (which === null) {
        path = "/sitemap.xml";
        body = renderSitemapIndex(parts);
      } else {
        const part = parts[which - 1];
        if (!part) return res.status(404).send("Not found");
        path = `/sitemaps/servers-${which}.xml`;
        body = renderUrlset(part);
      }
    }
  } else if (kind === "index") {
    const page = listPageOf(req.query.page);
    if (page === null) return res.status(404).send("Not found");
    if (!supabase) return unavailable();
    const got = await listPageRows(supabase, page);
    if (!got) return unavailable();
    if (got === "none") return res.status(404).send("Not found");
    path = listPath(page);
    body = renderIndex(got.rows, { list: got.list });
  } else if (kind === "home") {
    if (!supabase) return unavailable();
    const statusP = latestStatus();
    const rows = await listRows(supabase);
    if (!rows) return unavailable();
    // 첫 주소로 들어온 방문은 utm_source(예: chatgpt.com)까지 남긴다 — AI 답변에서 클릭해 온 방문을 셀 수 있게
    const utm = typeof req.query.utm_source === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(req.query.utm_source) ? req.query.utm_source : null;
    path = `/${utm ? `?utm_source=${utm}` : ""}`;
    body = renderIndex(rows, { home: true, statusHtml: renderStatus(await statusP) });
  } else if (kind === "check") {
    // 여러 서버 한 번에 (2026-12-03 B-2): 이름마다 기존 조회 API 전체 응답. 동시 6개, 하나당 8초. 실패한 것만 "다시 불러오기" 안내.
    const rawInput = Array.isArray(req.query.s) ? req.query.s.filter((x) => typeof x === "string").join("\n") : typeof req.query.s === "string" ? req.query.s : "";
    const plan = planCheck(req.query.s);
    const host = header(req, "host", 200) ?? "lowdown-proxy.vercel.app";
    const results: CheckResult[] = new Array(plan.items.length);
    let next = 0;
    let anyUnavailable = false;
    // 주소(host:)는 먼저 Registry 이름으로 바꾼다. 하나면 그 이름으로 조회, 여럿이면 이름 목록, 없으면 없다고 적는다.
    const hosts = [...new Set(plan.items.flatMap((x) => (x.target?.startsWith("host:") ? [x.target.slice(5)] : [])))];
    const byHost = hosts.length && supabase ? await namesByHost(supabase, hosts) : null;
    const worker = async () => {
      while (next < plan.items.length) {
        const i = next++;
        const item = plan.items[i]!;
        if (!item.target) { results[i] = { item, status: "invalid" }; continue; }
        let target = item.target;
        if (target.startsWith("host:")) {
          const names = byHost?.get(target.slice(5));
          if (!names) { results[i] = { item, status: "unavailable" }; anyUnavailable = true; continue; }
          if (names.length === 0) { results[i] = { item, status: "none" }; continue; }
          if (names.length > 1) { results[i] = { item, status: "ok", json: { host_names: names } }; continue; }
          target = `mcp:${names[0]}`;
        }
        try {
          const r = await fetch(`https://${host}/api/reputation/${encodeURIComponent(target).replace(/%2F/g, "/").replace(/%3A/g, ":").replace(/%40/g, "@")}?ref=page${req.query.nc === "1" ? "&nc=1" : ""}`, {
            headers: { "user-agent": ua ?? "", accept: "application/json" },
            signal: AbortSignal.timeout(8000),
          });
          if (r.status === 400) results[i] = { item, status: "invalid" };
          else if (r.status === 404) results[i] = { item, status: "none" };
          else if (!r.ok) { results[i] = { item, status: "unavailable" }; anyUnavailable = true; }
          else results[i] = { item, status: "ok", json: (await r.json()) as Record<string, any> };
        } catch {
          results[i] = { item, status: "unavailable" };
          anyUnavailable = true;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, plan.items.length) }, worker));
    path = plan.empty ? "/check" : checkUrl(plan.items.map((x) => x.input)).slice(0, 500);
    body = renderCheck(plan, results, rawInput);
    // 일부를 못 불러온 결과는 캐시하지 않는다(다시 열면 새로 불러오게)
    if (anyUnavailable) noStore = true;
  } else if (kind === "search") {
    const input = typeof req.query.q === "string" ? req.query.q.slice(0, 120) : "";
    const since = sinceOf(req.query.since); // 날짜 칸 (2026-12-10)
    let plan = planSearch(input);
    let found: { total: number | null; results: unknown[] } | null = null;
    path = since ? `/search?since=${since}` : "/search";
    if (plan.kind === "name" || plan.kind === "words" || plan.kind === "part") {
      const host = header(req, "host", 200) ?? "lowdown-proxy.vercel.app";
      let r: Response;
      try {
        r = await fetch(
          `https://${host}/api/find?${plan.param}=${encodeURIComponent(plan.value)}&limit=${SEARCH_LIMIT}&ref=page${req.query.nc === "1" ? "&nc=1" : ""}`,
          { headers: { "user-agent": ua ?? "", accept: "application/json" }, signal: AbortSignal.timeout(9000) },
        );
      } catch {
        return unavailable();
      }
      if (r.status === 503) return unavailable();
      if (r.ok) {
        const j = (await r.json()) as Record<string, any>;
        const results: unknown[] = Array.isArray(j.results) ? j.results : [];
        if (plan.kind === "name") {
          const want = plan.name.toLowerCase();
          const hit = results.find((x: any) => typeof x?.name === "string" && NAME_RE.test(x.name) && x.name.toLowerCase() === want) as { name: string } | undefined;
          if (hit) {
            res.setHeader("Cache-Control", req.query.nc === "1" ? "no-store" : "public, max-age=0, s-maxage=21600, stale-while-revalidate=86400");
            res.setHeader("Location", since ? `${pagePath(hit.name)}?since=${since}#changed-since` : pagePath(hit.name));
            return res.status(302).end();
          }
        }
        found = { total: typeof j.total === "number" ? j.total : null, results };
      } else {
        plan = { kind: "bad" }; // find 가 400 이면 형식 안내
      }
    }
    body = renderSearch(input, plan, found, since);
  } else {
    return res.status(404).send("Not found");
  }

  // 방문은 middleware.ts 가 edge_hits 에 남긴다. discovery_hits 에 또 적던 것은 2026-12-22 에 멈춤(8,312건 중 8,309건이 겹침)

  res.setHeader("Content-Type", type);
  res.setHeader("Link", BULK_DATA_LINK);
  // CDN 캐시 (2026-10-30): 수집기 반복 방문은 6시간 캐시로 받는다 → 캐시 적중은 함수·방문 기록에 안 잡힘(첫 방문만 기록).
  // 실사용·검색 봇(Claude-User 등)은 vercel.json rewrite 가 nc=1 을 붙여 보낸다 → 캐시하지 않고 매번 기록.
  // 홈은 상황판이 들어 있어 다음 매시 57분까지만 캐시한다(status.json·llms.txt 와 같은 시각에 바뀜, 2026-11-05).
  // /agents 는 스냅샷(매시 54분) 뒤 59분까지(agents.json 과 같은 시각).
  const sMaxAge = kind === "home" ? `s-maxage=${statusCacheSeconds()}, stale-while-revalidate=300`
    : kind === "agents" || kind === "agent" ? `s-maxage=${agentsCacheSeconds()}, stale-while-revalidate=300`
    : "s-maxage=21600, stale-while-revalidate=86400";
  res.setHeader("Cache-Control", req.query.nc === "1" || noStore ? "no-store" : `public, max-age=0, ${sMaxAge}`);
  return res.status(status).send(req.method === "HEAD" ? "" : body);
}
