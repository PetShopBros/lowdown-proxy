import type { VercelRequest, VercelResponse } from "@vercel/node";

// 첫 화면과 안내 페이지 (2026-12-29, 이반 승인 — 한 페이지에 쌓지 않고 단추로 들어가는 페이지로 나눔)
//   /  /connect  /operators  /data  /status   (vercel.json rewrites → /api/face?kind=...)
// 서버 목록(/servers), 서버 페이지, 사이트맵, 조회 API 는 그대로 api/page.ts 등에 있다. 주소는 하나도 없애지 않았다.
// 예전 홈에 있던 서버 목록은 /servers, 상황판은 /status, 하루치 파일 안내는 /data 로 갔고, 홈 아래 "For crawlers and agents" 가 모두 잇는다.
// 스크립트 없음: 자바스크립트를 돌리지 않는 수집기도 같은 내용을 읽는다.
// 되돌리기: vercel.json 의 "/" 두 줄을 /api/page?kind=home 으로 바꾸면 예전 홈이 나온다.
// 다른 API 함수 파일을 import 하지 않는다(배포 빌드·node --test 확장자 규칙 차이). 머리·바닥·색은 api/page.ts 와 같은 값(scanner/face.test.ts 가 비교).

export const SITE = "https://lowdown-proxy.vercel.app";
export const REPORTS_URL = "https://petshopbros.github.io/lowdown-pages/reports/";
const DATASET = "https://github.com/PetShopBros/lowdown-data";
const BULK_DATA_LINK = '<https://github.com/PetShopBros/lowdown-data>; rel="related"; title="Daily dataset for bulk use (CC BY 4.0)"';

const esc = (v: unknown): string =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export const FACE_KINDS = ["home", "connect", "operators", "data", "status"] as const;

// ── api/page.ts 와 같은 부분 (시작) ──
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
// ── api/page.ts 와 같은 부분 (끝) ──

const STYLE = `:root{${PALETTE_LIGHT}}
@media (prefers-color-scheme:dark){:root{${PALETTE_DARK}}}
${FRAME_CSS}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:17px/1.6 "Schibsted Grotesk",system-ui,-apple-system,Segoe UI,sans-serif}
a{color:var(--link)}p{margin:0}
h1{font-size:clamp(38px,5.4vw,64px);line-height:1.06;letter-spacing:-.03em;font-weight:750;margin:0;text-wrap:balance}
h2{font-size:26px;line-height:1.25;letter-spacing:-.015em;font-weight:700;margin:0}
.lead{font-size:20px;line-height:1.55;color:var(--muted);max-width:34em}
.hero{display:grid;grid-template-columns:minmax(0,1.02fr) minmax(0,1fr);gap:64px;align-items:center;padding:64px 0 76px}.hero .lead{margin:24px 0 34px}
.btns{display:flex;gap:14px;flex-wrap:wrap}
.btn{display:inline-block;font:inherit;font-weight:650;font-size:18px;line-height:1.2;padding:16px 26px;border-radius:6px;border:2px solid var(--link);text-decoration:none;cursor:pointer;color:var(--link);background:none}
.btn.p{background:var(--link);color:var(--on)}.btn:hover{text-decoration:underline;text-underline-offset:4px}
.scroll{overflow-x:auto}table{width:100%;border-collapse:collapse;border-top:3px solid var(--fg);border-bottom:1px solid var(--line)}
caption{text-align:left;font-weight:650;padding:0 0 12px}th{font-size:14px;font-weight:600;color:var(--muted);text-align:left;padding:10px 14px;border-bottom:1px solid var(--line)}
td{padding:14px;vertical-align:baseline}tbody tr:nth-child(odd) td{background:var(--band)}.num{text-align:right;font-variant-numeric:tabular-nums}
tr.hit td{background:var(--redband)!important;color:var(--red);font-weight:700;padding-top:18px;padding-bottom:18px}tr.hit .num{font-size:34px;line-height:1;letter-spacing:-.02em}
.note{font-size:15px;color:var(--muted);margin-top:14px}
.doors{border-top:3px solid var(--fg)}
.door{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.25fr) auto;gap:32px;align-items:center;padding:26px 18px;border-bottom:1px solid var(--line);text-decoration:none;color:var(--fg)}
.door:hover{background:var(--band)}.door span{color:var(--muted)}.door b{font-weight:650;color:var(--link);border:2px solid var(--link);border-radius:6px;padding:9px 18px;min-width:128px;text-align:center}.door:hover b{background:var(--link);color:var(--on)}
.facts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:24px 48px;padding:52px 0 8px;color:var(--muted);font-size:16px}.facts strong{color:var(--fg)}
.sec{margin-top:52px}.sec h2{margin-bottom:14px}.sec p,.sec li{max-width:46em}.sec p+p{margin-top:12px}.sec ul{margin:12px 0 0;padding-left:1.2em}.sec li{margin:6px 0}
.page{padding-top:52px}.page h1{font-size:clamp(32px,4vw,46px);line-height:1.14}.page>.lead{margin:18px 0 36px}
label{font-weight:650;display:block;margin-bottom:8px}.row{display:flex;gap:12px;flex-wrap:wrap}.row input{flex:1 1 260px;font:inherit;color:inherit;background:var(--bg);border:2px solid var(--line);border-radius:6px;padding:14px 16px;min-width:0}
code{font:15px ui-monospace,Menlo,Consolas,monospace;overflow-wrap:anywhere}.pick{display:block;user-select:all;-webkit-user-select:all;background:var(--band);padding:16px 18px;border-radius:6px;font-size:16px}
@media (max-width:860px){.hero{grid-template-columns:minmax(0,1fr);gap:40px;padding:36px 0 52px}.door{grid-template-columns:minmax(0,1fr);gap:8px;padding:22px 8px}.door b{justify-self:start;margin-top:8px}.facts{grid-template-columns:1fr}.btn{width:100%;text-align:center}td,th{padding-left:9px;padding-right:9px}.page{padding-top:32px}}`;

// 공식 사이트 표시 (2026-12-29, 이반 승인): 구글 AI 가 "별도 홈페이지 없음"이라고 답해, 이름·주소·로고·공식 배포처를 schema.org 형식으로 첫 화면에만 넣는다.
//   실행되는 스크립트가 아니라 데이터다. 값은 사실만(점수·평가 없음).
export const SITE_IDENTITY = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebSite",
      "@id": `${SITE}/#website`,
      name: "Lowdown",
      alternateName: ["Lowdown MCP", "lowdown-proxy"],
      url: `${SITE}/`,
      inLanguage: "en",
      publisher: { "@id": `${SITE}/#lowdown` },
    },
    {
      "@type": "Project",
      "@id": `${SITE}/#lowdown`,
      name: "Lowdown",
      description: "Dated daily records of what public MCP servers declare and what is observed about them.",
      url: `${SITE}/`,
      logo: `${SITE}/public/icon-512.png`,
      parentOrganization: { "@type": "Organization", name: "ART2META", url: "https://art2meta.com/" },
      sameAs: [
        "https://github.com/PetShopBros/lowdown-proxy",
        "https://github.com/PetShopBros/lowdown-data",
        "https://huggingface.co/datasets/art2meta/lowdown-mcp-observations",
        "https://www.npmjs.com/package/lowdown-proxy",
      ],
    },
  ],
};
const identityTag = () => `<script type="application/ld+json">${JSON.stringify(SITE_IDENTITY).replace(/</g, "\\u003c")}</script>\n`;

function shell(o: { title: string; description: string; path: string; body: string }): string {
  const url = `${SITE}${o.path}`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" type="image/png" href="/public/logo-144.png">
<title>${esc(o.title)}</title>
<meta name="description" content="${esc(o.description.slice(0, 300))}">
<link rel="canonical" href="${esc(url)}">
<meta property="og:site_name" content="Lowdown">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(o.title)}">
<meta property="og:description" content="${esc(o.description.slice(0, 300))}">
<meta property="og:url" content="${esc(url)}">
${o.path === "/" ? identityTag() : ""}<link rel="preload" href="/fonts/schibsted-grotesk.woff2" as="font" type="font/woff2" crossorigin>
<style>${STYLE}</style></head>
<body>${SITE_HEADER}
${o.body}
${SITE_FOOTER}</body></html>`;
}

const door = (href: string, title: string, text: string, go: string) =>
  `<a class="door" href="${esc(href)}"><h2>${esc(title)}</h2><span>${esc(text)}</span><b>${esc(go)}</b></a>`;
const page = (h1: string, lead: string, body: string) => `<main class="w page"><h1>${esc(h1)}</h1><p class="lead">${esc(lead)}</p>${body}</main>`;

export type StatusSnapshot = { id: number; generated_at: string; data: Record<string, any> };
const num = (v: unknown): string | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v.toLocaleString("en-US") : null);

export function renderHome(s: StatusSnapshot | null): string {
  const op = (s?.data?.operation ?? {}) as Record<string, unknown>;
  const servers = num(op.servers_observed);
  const days = num(op.consecutive_observation_days);
  // 공개 기록의 실제 값(2026-12-13~17, 고정 표본 서버 하나). 이름은 적지 않는다.
  const example = [[13, 2], [14, 2], [15, 2], [16, 53], [17, 53]]
    .map(([d, t]) => `<tr${d === 16 ? ' class="hit"' : ""}><td>Dec ${d}</td><td>Yes</td><td>1.30.0</td><td class="num">${t}</td></tr>`)
    .join("");
  return shell({
    title: "Lowdown: daily evidence about MCP servers",
    description: `Daily status and tool definition changes for ${servers ? `${servers} ` : ""}MCP Registry servers, with dates. Check the servers in your MCP config file, or look up one by name. No scores.`,
    path: "/",
    body:
      `<main class="w"><section class="hero"><div><h1>Did your AI's tools change?</h1>` +
      `<p class="lead">MCP servers can change their tools without a new version number or a notice. Lowdown checks them every day and keeps the dated record.</p>` +
      `<div class="btns"><a class="btn p" href="/check">Check my servers</a><a class="btn" href="/search">Look up one server</a></div></div>` +
      `<div class="scroll"><table><caption>From the record: one server, five days in December 2026</caption><thead><tr><th>Day</th><th>Answered</th><th>Version</th><th class="num">Tools</th></tr></thead><tbody>${example}</tbody></table>` +
      `<p class="note">The tools went from 2 to 53. The version number stayed the same.</p></div></section>` +
      `<section class="doors">` +
      door(REPORTS_URL, "Monthly report", "How many MCP servers answered, asked for sign-in, or changed their tools.", "Read") +
      door("/operators", "I run a server", "See what is recorded about your server and request a free report.", "Open") +
      door("/connect", "Connect an AI assistant", "Let your assistant look up a server before it connects one. No account.", "Connect") +
      door("/data", "Data and API", "Daily files, lookup API and definitions, free to reuse.", "Get data") +
      `</section>` +
      `<section class="facts"><p><strong>${servers ? `${servers} servers` : "Every server that can be checked"}</strong> from the official MCP Registry, checked daily.</p>` +
      `<p><strong>${days ? `${days} days in a row` : "Every day"}</strong> of daily checks, since October 6, 2026.</p>` +
      `<p><strong>Facts with dates.</strong> No scores, no rankings, open to recompute.</p></section>` +
      `<section class="sec" id="agents"><h2>For crawlers and agents</h2>` +
      `<p>This is the official website of Lowdown, also called Lowdown MCP or lowdown-proxy. Lowdown records, once a day, what MCP Registry servers actually do: whether they answer initialize and tools/list, whether they require authentication, and when their tool definitions change. Recorded facts with dates, not scores.</p>` +
      `<ul><li><a href="/servers">All observed servers</a>, each with its own page, and the <a href="/sitemap.xml">sitemap</a></li>` +
      `<li>One server: <code>GET ${SITE}/api/reputation/mcp:{namespace}/{name}</code></li>` +
      `<li><a href="${SITE}/llms.txt">llms.txt</a>, <a href="${SITE}/openapi.json">OpenAPI</a>, <a href="${SITE}/menu.json">menu.json</a>, <a href="${SITE}/status.json">status.json</a>, <a href="/agents">visitors by name</a></li>` +
      `<li>All servers at once: <a href="https://petshopbros.github.io/lowdown-data/days/latest.json">latest day (JSON)</a> and the <a href="${DATASET}">daily dataset (CC BY 4.0)</a>, instead of opening every page</li>` +
      `<li>Remote MCP server: <code>${SITE}/mcp</code></li></ul></section></main>`,
  });
}

export function renderConnect(): string {
  return shell({
    title: "Connect an AI assistant to Lowdown",
    description: "Add the Lowdown remote MCP server and ask about an MCP server by name before you install it. No account and no authentication.",
    path: "/connect",
    body: page(
      "Connect an AI assistant",
      "Add one address. Then ask about a server by name before you install it.",
      `<p><strong>Remote MCP server address</strong> (streamable HTTP, no account)</p><code class="pick" style="margin-top:8px">${SITE}/mcp</code>` +
        `<section class="sec"><h2>Then ask</h2><div class="scroll"><table><tbody><tr><td>Did com.example/server change its tools this week?</td></tr><tr><td>Which servers for Postgres answer without sign-in?</td></tr><tr><td>What does Lowdown record about this server before I install it?</td></tr></tbody></table></div></section>` +
        `<section class="sec"><h2>What it can do</h2><p>It has two read-only tools: <code>get_lowdown</code> looks up one server or package, and <code>find_servers</code> searches by what a server does. It returns recorded facts with dates. It does not install, block or change anything.</p>` +
        `<p>Setup for each client is in the <a href="https://github.com/PetShopBros/lowdown-proxy#readme">README</a>.</p></section>`,
    ),
  });
}

export function renderOperators(): string {
  const badge = "[![Lowdown](https://lowdown.art2meta.com/servers/NAMESPACE/NAME/badge.svg)](https://lowdown.art2meta.com/servers/NAMESPACE/NAME?ref=badge)";
  return shell({
    title: "For people who run an MCP server | Lowdown",
    description: "See what Lowdown records about your MCP server, request a free one-page report, correct a mistake, or show the latest check in your README.",
    path: "/operators",
    body: page(
      "For people who run a server",
      "Lowdown may already have a daily record of your server. See it, correct it, or show it.",
      `<form action="/search" method="get" role="search"><label for="op-q">Your server's MCP Registry name</label><div class="row"><input id="op-q" name="q" type="search" maxlength="100" placeholder="com.example/server" autocomplete="off"><button class="btn p" type="submit">Open my page</button></div></form>` +
        `<section class="sec"><h2>Free report</h2><p>One page on your daily checks, tool changes and differences from your MCP Registry entry. Request it from your server's page. It is built only from public records.</p><p><a href="/sample-report.pdf">See a sample report (PDF, fictional server)</a></p></section>` +
        `<section class="sec"><h2>Something looks wrong</h2><p>Tell us from your server's page. We check it against the dated record and correct what is wrong.</p></section>` +
        `<section class="sec"><h2>README badge</h2><p>Shows the date of the latest check. It records that the server is observed; it is not a rating. Your server's page has this line with the name filled in.</p><code class="pick" style="margin-top:14px">${esc(badge)}</code></section>`,
    ),
  });
}

export function renderData(): string {
  return shell({
    title: "Lowdown data and API: daily MCP server observations",
    description: "Download the daily MCP server observations as CSV or Parquet, look up one server by API, and read the definitions. CC BY 4.0, no account.",
    path: "/data",
    body: page(
      "Data and API",
      "Everything on this site comes from daily files you can download and recompute.",
      `<section class="doors">` +
        door(`${DATASET}/tree/main/scanner_observations`, "Daily files", "Every observation as CSV and Parquet, by day.", "GitHub") +
        door("https://huggingface.co/datasets/art2meta/lowdown-mcp-observations", "Dataset", "The same files on Hugging Face, ready to load.", "Hugging Face") +
        door(`${SITE}/openapi.json`, "Lookup API", "One server per request, no account. The OpenAPI document describes the fields.", "OpenAPI") +
        door(`${SITE}/llms.txt`, "Definitions", "What each value means, and what it does not.", "llms.txt") +
        `</section>` +
        `<section class="sec"><h2>One server</h2><code class="pick">GET ${SITE}/api/reputation/mcp:{namespace}/{name}</code></section>` +
        `<section class="sec"><h2>All servers at once</h2><p>Download the daily files instead of opening every page or calling the API once per server.</p><ul>` +
        `<li><a href="https://petshopbros.github.io/lowdown-data/days/latest.json">Latest day (JSON)</a>, always at this address</li>` +
        `<li><a href="${DATASET}/blob/main/MANIFEST.csv">File list with checksums</a></li>` +
        `<li><a href="https://petshopbros.github.io/lowdown-data/">Daily record page</a>, with <a href="https://petshopbros.github.io/lowdown-data/feed.xml">RSS</a></li></ul></section>` +
        `<section class="sec"><h2>Reuse</h2><p>Data is under <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>. Name Lowdown and the date you retrieved it.</p></section>`,
    ),
  });
}

const STALE_AFTER_MS = 2 * 3_600_000;
export function renderStatusPage(s: StatusSnapshot | null, now = Date.now()): string {
  const d = s?.data ?? {};
  const lines = (Array.isArray(d.summary_lines) ? d.summary_lines : []).filter((x: unknown) => typeof x === "string") as string[];
  const hl = (Array.isArray(d.highlights) ? d.highlights : []).filter((h: any) => typeof h?.text === "string") as Array<{ text: string }>;
  const monitors = (Array.isArray(d.regular_monitors) ? d.regular_monitors : []).slice(0, 10) as any[];
  const age = s ? now - Date.parse(s.generated_at) : NaN;
  const stale = !(age >= 0 && age <= STALE_AFTER_MS);
  return shell({
    title: "Lowdown status: daily checks and visitors",
    description: "How Lowdown itself is running: servers observed, consecutive days of checks, daily jobs and visits. Updated hourly.",
    path: "/status",
    body: page(
      "Status",
      "How Lowdown itself is running. Updated hourly.",
      (lines.length
        ? `<div class="scroll"><table><tbody>${lines.map((l) => `<tr><td>${esc(l)}</td></tr>`).join("")}</tbody></table></div>`
        : `<p>The status snapshot could not be read just now. Try again in a few minutes.</p>`) +
        (hl.length ? `<section class="sec"><h2>Last 7 days</h2><ul>${hl.map((h) => `<li>${esc(h.text)}</li>`).join("")}</ul></section>` : "") +
        (monitors.length
          ? `<section class="sec"><h2>Regular visitors</h2><p>Declared check tools: ${monitors
              .map((m) => `${esc(m?.name)}${typeof m?.median_interval_minutes === "number" ? ` (about every ${esc(Math.round(m.median_interval_minutes))} min)` : ""}`)
              .join(", ")}</p><p><a href="/agents">Visitors by name</a></p></section>`
          : "") +
        `<p class="note" style="margin-top:36px">${s ? `Snapshot ${esc(d.snapshot_id ?? s.id)}, generated ${esc(d.generated_at ?? s.generated_at)}${stale ? " (more than 2 hours old; the hourly update may be delayed)" : ""}. ` : ""}` +
        `Names come from User-Agent declarations, not verified identities. <a href="${SITE}/status.json">status.json</a> has the full data and definitions.</p>`,
    ),
  });
}

// 상황판 스냅샷과 캐시 시각: api/page.ts·status.ts 와 같은 내용
const STATUS_REFRESH_MINUTE = 57;
export function statusCacheSeconds(now = Date.now()): number {
  const d = new Date(now);
  const next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), STATUS_REFRESH_MINUTE, 0));
  if (next.getTime() <= now) next.setUTCHours(next.getUTCHours() + 1);
  return Math.min(3600, Math.max(60, Math.ceil((next.getTime() - now) / 1000)));
}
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

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "GET" && req.method !== "HEAD") return res.status(405).send("Method not allowed");
  const kind = typeof req.query.kind === "string" ? req.query.kind : "";
  if (!(FACE_KINDS as readonly string[]).includes(kind)) return res.status(404).send("Not found");
  const live = kind === "home" || kind === "status";
  // 스냅샷을 못 읽어도 첫 화면은 숫자 없이 열린다(예전 홈은 목록을 못 읽으면 503 이었다). 그 응답은 1분만 캐시.
  const snap = live ? await latestStatus() : null;
  const body =
    kind === "home" ? renderHome(snap)
    : kind === "status" ? renderStatusPage(snap)
    : kind === "connect" ? renderConnect()
    : kind === "operators" ? renderOperators()
    : renderData();
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Link", BULK_DATA_LINK);
  const sMaxAge = live ? `s-maxage=${snap ? statusCacheSeconds() : 60}, stale-while-revalidate=300` : "s-maxage=21600, stale-while-revalidate=86400";
  // 실사용·검색 봇은 vercel.json 이 nc=1 을 붙인다 → 캐시하지 않는다(api/page.ts 와 같은 규칙)
  res.setHeader("Cache-Control", req.query.nc === "1" ? "no-store" : `public, max-age=0, ${sMaxAge}`);
  return res.status(200).send(req.method === "HEAD" ? "" : body);
}
