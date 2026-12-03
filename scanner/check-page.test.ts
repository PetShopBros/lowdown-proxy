import { test } from "node:test";
import assert from "node:assert/strict";
import { CHECK_MAX, CHECK_INPUT_MAX, checkTarget, planCheck, checkFacts, checkUrl, renderCheck, type CheckResult } from "../api/page.ts";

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
  assert.ok(!/<script(?![^>]*type="application\/(ld\+)?json")/.test(h));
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
