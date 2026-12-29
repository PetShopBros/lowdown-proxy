import { test } from "node:test";
import assert from "node:assert/strict";
import { CHECK_MAX, CHECK_INPUT_MAX, checkTarget, planCheck, checkFacts, checkUrl, checkMarkdown, renderCheck, type CheckResult } from "../api/page.ts";

test("checkTarget: Registry 이름·npm·PyPI·짧은 이름, 이상한 값은 null", () => {
  assert.equal(checkTarget("io.github.user/server"), "mcp:io.github.user/server");
  assert.equal(checkTarget("mcp:io.github.user/server"), "mcp:io.github.user/server");
  assert.equal(checkTarget("@modelcontextprotocol/server-filesystem"), "npm:@modelcontextprotocol/server-filesystem");
  assert.equal(checkTarget("npm:left-pad"), "npm:left-pad");
  assert.equal(checkTarget("pypi:mcp-server-fetch"), "pypi:mcp-server-fetch");
  assert.equal(checkTarget("grabblist"), "grabblist");
  assert.equal(checkTarget("<script>"), null);
  assert.equal(checkTarget("a"), null);
  assert.equal(checkTarget("http://x/y"), null);
  assert.equal(checkTarget("mcp:"), null);
  assert.equal(checkTarget("a/b/c"), null);
});

test("planCheck: 줄·쉼표·공백으로 나눔, 순서 유지, 중복은 한 번(대소문자 무시)", () => {
  const p = planCheck("io.github.b/two\nio.github.a/one, IO.GITHUB.B/TWO\n\n  pypi:x  ");
  assert.deepEqual(p.items.map((i) => i.input), ["io.github.b/two", "io.github.a/one", "pypi:x"]);
  assert.equal(p.duplicates, 1);
  assert.equal(p.over, 0);
  assert.equal(p.empty, false);
  // mcp: 를 붙인 것과 안 붙인 것도 같은 서버
  assert.equal(planCheck("io.github.a/one\nmcp:io.github.a/one").duplicates, 1);
});

test("planCheck: 최대 25개(서버 측), 넘친 수, 입력 길이 상한, 배열 입력", () => {
  const many = Array.from({ length: 30 }, (_, i) => `io.github.u/s${i}`).join("\n");
  const p = planCheck(many);
  assert.equal(p.items.length, CHECK_MAX);
  assert.equal(p.over, 5);
  assert.equal(p.items[0]!.input, "io.github.u/s0");
  const long = planCheck("x".repeat(CHECK_INPUT_MAX + 50));
  assert.equal(long.truncated, true);
  assert.equal(planCheck(["io.github.a/one", "io.github.b/two"]).items.length, 2);
  assert.equal(planCheck(undefined).empty, true);
  assert.equal(planCheck(42).empty, true);
});

test("checkUrl: 인코딩, 되돌리면 같은 목록", () => {
  const u = checkUrl(["@scope/pkg", "io.github.a/b c"]);
  assert.match(u, /^\/check\?s=%40scope%2Fpkg%0Aio\.github\.a%2Fb%20c$/);
  const back = new URL(`https://x${u}`).searchParams.get("s");
  assert.equal(back, "@scope/pkg\nio.github.a/b c");
});

const full = {
  resolved_target: "mcp:com.grabbitapp/grabblist",
  status: { state: "answered", latest_check: "2026-12-03", checks_30d: { observed: 30, answered: 30 } },
  registry: { listed: true, name: "com.grabbitapp/grabblist" },
  scanner: { definition_changes: { last_change: "2026-11-05", compared_days: 29, events: [{ day: "2026-11-05", new_flags: [] }] }, declared_vs_observed: { since: { version: { match: true }, hosts: { match: false } } } },
  payment: { observed: { latest_check: "2026-12-03", payment_required: false } },
  packages: [{ registry: "npm", name: "@x/y", npm: { status: "found", latest_deprecated: true } }],
};

test("checkFacts: 사실 문장만, 점수·판정 없음", () => {
  const f = checkFacts(full);
  assert.equal(f[0], "Latest check 2026-12-03: answered initialize and tools/list; answered on 30 of 30 observed days in 30");
  assert.ok(f.includes("Tool definitions last changed 2026-11-05"));
  assert.ok(f.includes("No HTTP 402 on 2026-12-03"));
  assert.ok(f.includes("Packages: @x/y: latest deprecated"));
  assert.ok(f.includes("Registry version matches the version the server sent"));
  assert.ok(f.includes("Observed hosts differ from the Registry"));
  assert.ok(!f.join(" ").match(/score|safe|risk|grade|✓|✗/i));
});

test("checkFacts: 확인하지 않은 패키지 종류(oci 등)는 '표시 없음'으로 세지 않음", () => {
  const oci = checkFacts({ status: full.status, packages: [{ registry: "oci", name: "ghcr.io/x/y:1", npm: null, note: "Not checked by Lowdown" }] });
  assert.ok(oci.includes("1 declared package, not checked by Lowdown (only npm and PyPI are checked)"));
  const mixed = checkFacts({ status: full.status, packages: [{ registry: "npm", name: "a", npm: { status: "found" } }, { registry: "oci", name: "b", npm: null }] });
  assert.ok(mixed.includes("1 declared package checked, none marked deprecated, yanked or 404; 1 not checked by Lowdown"));
  const notyet = checkFacts({ status: full.status, packages: [{ registry: "npm", name: "a", npm: { status: "not_checked" } }] });
  assert.ok(notyet.includes("1 declared package, not checked by Lowdown (only npm and PyPI are checked)"));
});

test("renderCheck: 입력 순서, 개요·설치 전 점검 링크, 기록 없음, 형식 오류, 못 불러옴, noindex·canonical /check", () => {
  const plan = planCheck("com.grabbitapp/grabblist\nio.github.nope/none\n<bad>\nio.github.slow/one\ncom.grabbitapp/grabblist");
  const results: CheckResult[] = [
    { item: plan.items[0]!, status: "ok", json: full },
    { item: plan.items[1]!, status: "ok", json: { resolved_target: "mcp:io.github.nope/none", message: "No MCP Registry record found", scanner: { observed: false } } },
    { item: plan.items[2]!, status: "invalid" },
    { item: plan.items[3]!, status: "unavailable" },
  ];
  const h = renderCheck(plan, results, "");
  assert.match(h, /<meta name="robots" content="noindex">/);
  assert.match(h, /<link rel="canonical" href="https:\/\/lowdown-proxy\.vercel\.app\/check">/);
  const i1 = h.indexOf("com.grabbitapp/grabblist</strong>");
  const i2 = h.indexOf("io.github.nope/none</strong>");
  assert.ok(i1 > 0 && i2 > i1, "입력 순서");
  assert.match(h, /href="\/servers\/com\.grabbitapp\/grabblist">Overview<\/a> · <a href="\/servers\/com\.grabbitapp\/grabblist\?menu=install-check">Before installing/);
  assert.match(h, /No record: Lowdown has no recorded observation of this server\. This does not mean it is safe or unsafe\./);
  assert.match(h, /&lt;bad&gt;<\/strong><\/p><p class="muted">Not a name Lowdown can look up/);
  assert.match(h, /Could not be loaded just now/);
  assert.match(h, /1 repeated name was shown once/);
  assert.match(h, /Results \(4\)/);
  assert.match(h, /class="pick">https:\/\/lowdown-proxy\.vercel\.app\/check\?s=com\.grabbitapp%2Fgrabblist%0A/);
  // 실행 스크립트는 설정 파일 읽기 하나뿐(id=cfg-parse)
  assert.deepEqual([...h.matchAll(/<script[^>]*>/g)].map((m) => m[0]), ['<script id="cfg-parse">']);
});

test("renderCheck: 후보가 여럿이면 이름 링크, 빈 입력은 양식만", () => {
  const plan = planCheck("filesystem");
  const h = renderCheck(plan, [{ item: plan.items[0]!, status: "ok", json: { message: "several", registry_candidates: ["io.github.a/filesystem", "io.github.b/filesystem"] } }], "");
  assert.match(h, /Several names match: <a href="\/servers\/io\.github\.a\/filesystem">io\.github\.a\/filesystem<\/a>/);
  const empty = renderCheck(planCheck(""), [], "");
  assert.match(empty, /<textarea id="s" name="s"/);
  assert.ok(!empty.includes("Results ("));
  const bad = renderCheck(planCheck("<<<"), [], "<<<");
  assert.match(bad, /Results \(1\)|No name in the input could be looked up/);
});

test("이스케이프: 입력 문자열", () => {
  const plan = planCheck('"><img src=x onerror=1>');
  const h = renderCheck(plan, plan.items.map((item) => ({ item, status: "invalid" as const })), "");
  assert.ok(!h.includes("<img src=x"));
});

test("핸들러: 이름마다 기존 조회 API(ref=page), 25개 상한, 6시간 캐시, 하나라도 못 불러오면 no-store", async () => {
  const { default: handler } = await import("../api/page.ts");
  const calls: string[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = (async (u: string) => {
    calls.push(String(u));
    if (String(u).includes("slow")) throw new Error("timeout");
    return new Response(JSON.stringify(full), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const run = async (s: string) => {
    const headers: Record<string, string> = {};
    let code = 0, sent = "";
    const res: any = { setHeader: (k: string, v: string) => { headers[k.toLowerCase()] = v; }, status: (c: number) => { code = c; return res; }, send: (b: string) => { sent = b; return res; }, end: () => res };
    await handler({ method: "GET", query: { kind: "check", s }, headers: { host: "example.test", "user-agent": "t" } } as any, res);
    return { code, headers, sent };
  };
  try {
    const many = Array.from({ length: 30 }, (_, i) => `io.github.u/s${i}`).join("\n");
    const a = await run(many);
    assert.equal(a.code, 200);
    assert.equal(calls.length, 25);
    assert.ok(calls.every((u) => u.startsWith("https://example.test/api/reputation/mcp:io.github.u/s") && u.includes("?ref=page")));
    assert.match(a.headers["cache-control"]!, /s-maxage=21600/);
    calls.length = 0;
    const b = await run("io.github.slow/one\n@scope/pkg");
    assert.equal(b.headers["cache-control"], "no-store");
    assert.ok(calls.some((u) => u.endsWith("/api/reputation/npm:@scope/pkg?ref=page")));
    assert.match(b.sent, /Could not be loaded just now/);
  } finally {
    globalThis.fetch = orig;
  }
});

// ── 설정 파일 읽기(B-1): 브라우저에서 도는 문자열을 그대로 평가해 시험 ──
import { CONFIG_PARSER_JS, configPasteBlock } from "../api/page.ts";
const extract = new Function(`${CONFIG_PARSER_JS}; return lowdownExtract;`)() as (t: string) => { ids: string[]; skipped: { name: string; reason: string }[]; more?: number; error?: string };

test("설정 파일: Claude Desktop·Cursor 형식(mcpServers) — npx·uvx·버전 제거·플래그 건너뜀", () => {
  const r = extract(JSON.stringify({
    mcpServers: {
      fs: { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem@2025.1.0", "/Users/me/secret-dir"] },
      fetch: { command: "uvx", args: ["mcp-server-fetch==0.6.2"] },
      brave: { command: "npx", args: ["--yes", "brave-search-mcp@latest"], env: { BRAVE_API_KEY: "sk-SECRET-123" } },
      remote: { url: "https://mcp.example.com/mcp?token=SECRET", headers: { Authorization: "Bearer SECRET" } },
      dock: { command: "docker", args: ["run", "-i", "--rm", "-e", "GITHUB_TOKEN=SECRET", "ghcr.io/github/github-mcp-server"] },
      local: { command: "C:\\tools\\node.exe", args: ["C:\\code\\my-server\\index.js"] },
    },
  }));
  assert.deepEqual(r.ids, ["@modelcontextprotocol/server-filesystem", "pypi:mcp-server-fetch", "npm:brave-search-mcp", "host:mcp.example.com"]);
  assert.deepEqual(r.skipped.map((x) => x.reason.split(" (")[0]), ["container image", "local command"]);
  // 비밀값·경로·쿼리는 결과 어디에도 없다. 원격 주소는 호스트 이름만(12/29)
  const all = JSON.stringify(r);
  for (const secret of ["SECRET", "secret-dir", "/mcp", "token=", "sk-", "Bearer", "my-server"]) assert.ok(!all.includes(secret), secret);
});

test("설정 파일: VS Code(servers, mcp.servers)·Claude Code(projects 안 mcpServers)·pnpm dlx·uv tool run·--from", () => {
  assert.deepEqual(extract(JSON.stringify({ servers: { a: { type: "stdio", command: "pnpm", args: ["dlx", "@x/y"] } } })).ids, ["@x/y"]);
  assert.deepEqual(extract(JSON.stringify({ mcp: { servers: { a: { command: "uv", args: ["tool", "run", "some-pkg[extra]>=1"] } } } })).ids, ["pypi:some-pkg"]);
  assert.deepEqual(extract(JSON.stringify({ projects: { "/p": { mcpServers: { a: { command: "uvx", args: ["--from", "git-pkg", "cmd"] } } } } })).ids, ["pypi:git-pkg"]);
  assert.deepEqual(extract(JSON.stringify({ mcpServers: { a: { command: "npx", args: ["-y", "a"] }, b: { command: "npx", args: ["-y", "A@1"] } } })).ids, ["npm:a"]);
});

test("설정 파일: JSON 아님·서버 칸 없음·25개 상한", () => {
  assert.equal(extract("not json").error, "not_json");
  assert.equal(extract("{}").error, "no_servers");
  const many: Record<string, unknown> = {};
  for (let i = 0; i < 30; i++) many[`s${i}`] = { command: "npx", args: [`pkg-${i}`] };
  const r = extract(JSON.stringify({ mcpServers: many }));
  assert.equal(r.ids.length, 25);
  assert.equal(r.more, 5);
});

test("설정 파일 칸: name 속성 없음(양식에 실리지 않음), 보안 안내가 바로 아래", () => {
  const b = configPasteBlock();
  const ta = b.match(/<textarea id="cfg"[^>]*>/)![0];
  assert.ok(!/\sname=/.test(ta), "붙여넣기 칸은 제출되지 않는다");
  assert.ok(b.indexOf("is not sent to Lowdown") > b.indexOf('id="cfg"'));
  assert.match(b, /API keys, environment variables, headers, the rest of each address and other arguments are not sent or stored/);
  assert.ok(!b.includes("fetch(") && !b.includes("XMLHttpRequest") && !b.includes("sendBeacon"), "스크립트가 따로 보내지 않는다");
});

test("결과 복사(Markdown): 화면과 같은 사실 줄, 입력 순서, 기록 없음 문구, 출처·날짜·확인하지 않은 범위, 스크립트 없음", () => {
  const plan = planCheck("grabblist\nio.github.nope/none\n<bad>\nio.github.slow/one");
  const results: CheckResult[] = [
    { item: plan.items[0]!, status: "ok", json: { ...full, resolved_target: "mcp:com.grabbitapp/grabblist" } },
    { item: plan.items[1]!, status: "ok", json: { resolved_target: "mcp:io.github.nope/none", message: "none", scanner: { observed: false } } },
    { item: plan.items[2]!, status: "invalid" },
    { item: plan.items[3]!, status: "unavailable" },
  ];
  const share = "https://lowdown-proxy.vercel.app/check?s=x";
  const md = checkMarkdown(results, share, "2026-12-03");
  assert.ok(md.startsWith("# Lowdown MCP check (retrieved 2026-12-03)\n"));
  assert.ok(md.includes("## grabblist → com.grabbitapp/grabblist\n"));
  for (const f of checkFacts({ ...full })) assert.ok(md.includes(`- ${f}\n`), f);
  assert.ok(md.includes("- Record: https://lowdown-proxy.vercel.app/servers/com.grabbitapp/grabblist\n"));
  assert.ok(md.includes("## io.github.nope/none\n- No record: Lowdown has no recorded observation of this server. This does not mean it is safe or unsafe.\n"));
  assert.ok(md.includes("## <bad>\n- Not a name Lowdown can look up"));
  assert.ok(md.includes("## io.github.slow/one\n- Could not be loaded when this page was made"));
  assert.ok(md.indexOf("## grabblist") < md.indexOf("## io.github.nope/none"), "입력 순서");
  assert.ok(md.endsWith(`Source: ${share} (Lowdown, CC BY 4.0)`));
  assert.match(md, /No record says nothing about a server/);
  assert.ok(!/\bscore\b(?!s or)/i.test(md.replace("Not scores or judgments", "")), "점수 표현 없음");
  const h = renderCheck(plan, results, "", "2026-12-03");
  assert.match(h, /<h2>Copy these results<\/h2>/);
  assert.ok(h.includes("&lt;bad&gt;") && !h.includes("## <bad>"), "HTML 에서는 이스케이프");
  assert.ok(h.indexOf("Copy these results") < h.indexOf("Keep this list"));
  assert.deepEqual([...h.matchAll(/<script[^>]*>/g)].map((m) => m[0]), ['<script id="cfg-parse">']);
  assert.ok(!renderCheck(planCheck(""), [], "").includes("Copy these results"), "입력 없으면 상자 없음");
});
