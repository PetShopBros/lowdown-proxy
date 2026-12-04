import { test } from "node:test";
import assert from "node:assert/strict";
import { menuOf, menuNav, menuPath, renderMenuPage, renderServerPage, MENU_PAGES } from "../api/page.ts";

const NAME = "com.grabbitapp/grabblist";
const status = { state: "answered", latest_check: "2026-12-03", stale: false, checks_30d: { observed: 30, answered: 30, auth_required: 0, no_response: 0 } };
const source = { lookup: `https://lowdown-proxy.vercel.app/api/reputation/mcp:${NAME}`, cite: `Lowdown, https://lowdown-proxy.vercel.app/servers/${NAME}?ref=cite, retrieved 2026-12-03` };

test("menuOf: 알려진 메뉴만, 나머지는 null", () => {
  assert.equal(menuOf("install-check"), "install-check");
  assert.equal(menuOf(["history", "x"]), "history");
  assert.equal(menuOf("full"), null);
  assert.equal(menuOf("<script>"), null);
  assert.equal(menuOf(undefined), null);
});

test("메뉴 줄: 링크(자바스크립트 없음), 현재 항목 표시, 주소 인코딩", () => {
  const nav = menuNav(NAME, "payment");
  assert.equal((nav.match(/<a /g) ?? []).length, MENU_PAGES.length + 1);
  assert.match(nav, /href="\/servers\/com\.grabbitapp\/grabblist\?menu=payment" aria-current="page">Payment</);
  assert.match(nav, /href="\/servers\/com\.grabbitapp\/grabblist">Overview</);
  assert.ok(!nav.includes("<script"));
  assert.equal(menuPath(NAME, "declared-vs-observed"), "/servers/com.grabbitapp/grabblist?menu=declared-vs-observed");
});

test("서버 기록 페이지에 메뉴 줄: 관찰 기록이 있을 때만, 실행 스크립트 없음", () => {
  const withSt = renderServerPage(NAME, { message: "m", status, source })!.html;
  assert.match(withSt, /<nav class="menu"/);
  assert.ok(!/<script(?![^>]*type="application\/(ld\+)?json")/.test(withSt), "데이터(JSON) 말고 실행 스크립트 없음");
  const noSt = renderServerPage(NAME, { message: "m", registry: { listed: true, name: NAME } })!.html;
  assert.ok(!noSt.includes('<nav class="menu"'));
});

test("설치 전 점검: 상태·결제·패키지·선언 대 관측, noindex, canonical 은 서버 페이지", () => {
  const h = renderMenuPage(NAME, "install-check", {
    message: "Answered initialize and tools/list on all 30 daily checks.",
    status,
    payment: { observed: { latest_check: "2026-12-03", payment_required: false, remotes: [] } },
    packages: [{ registry: "npm", name: "@x/y", declared_version: "1.0.0", npm: { status: "found", latest: "1.1.0", latest_deprecated: true, declared_is_latest: false } }],
    scanner: { declared_vs_observed: { declared_version: "2.2.1", observed_server_version: "2.2.1", declared_hosts: ["a.example"], observed_hosts: ["a.example"], since: { version: { match: true, last_compared: "2026-12-03" }, hosts: { match: true, last_compared: "2026-12-03" } } } },
    content_flags: { checked: true, events: [] },
    source,
  })!;
  assert.match(h, /<meta name="robots" content="noindex">/);
  assert.match(h, /<link rel="canonical" href="https:\/\/lowdown-proxy\.vercel\.app\/servers\/com\.grabbitapp\/grabblist">/);
  assert.match(h, /<h2>Does it respond\?<\/h2>/);
  assert.match(h, /no remote answered initialize or tools\/list with HTTP 402/);
  assert.match(h, /on npm, latest 1\.1\.0, marked deprecated, declared version is not the latest/);
  assert.match(h, /match \(Registry 2\.2\.1, server 2\.2\.1\)/);
  assert.match(h, /None appeared with a recorded change/);
  assert.match(h, /class="pick">https:\/\/lowdown-proxy\.vercel\.app\/servers\/com\.grabbitapp\/grabblist\?menu=install-check</);
  assert.match(h, /mcp:com\.grabbitapp\/grabblist\?menu=install-check/);
  assert.ok(!h.includes("<script"));
});

test("결제 402: 프로토콜·조건, 선언은 따로", () => {
  const h = renderMenuPage(NAME, "payment", {
    status,
    payment: {
      observed: { latest_check: "2026-12-03", payment_required: true, remotes: [{ remote_host: "pay.example", protocol: "x402", stage: "initialize", options: [{ scheme: "exact", network: "eip155:8453", asset: "0xabc", amount: "1000" }] }] },
      declared: [{ source: "server_card", protocols: ["x402"], checked_on: "2026-12-01" }],
    },
  })!;
  assert.match(h, /<code>pay\.example<\/code>: x402, at initialize: exact · eip155:8453 · 0xabc · 1000/);
  assert.match(h, /server card: x402 \(checked 2026-12-01\)/);
  assert.match(h, /does not check that payment works/);
});

test("기록 없음 문구: 안전·위험 판단이 아니라고 밝힘", () => {
  const h = renderMenuPage(NAME, "history", { registry: { listed: true, name: NAME }, scanner: { observed: false } })!;
  assert.match(h, /says nothing about whether the server is safe or unsafe/);
});

test("30일: 최근 날부터, 빠진 날은 실패가 아님", () => {
  const h = renderMenuPage(NAME, "history", {
    status,
    scanner: { daily_30d: [{ day: "2026-12-02", reached_level: 2, http_status: 200, tool_count: 22, tools_changed: false }, { day: "2026-12-03", reached_level: 0, http_status: 401, tool_count: null, tools_changed: null }], missing_days: [{ day: "2026-11-03" }] },
  })!;
  assert.ok(h.indexOf("2026-12-03") < h.indexOf("2026-12-02"));
  assert.match(h, /no MCP answer<\/td><td>401/);
  assert.match(h, /Days without an observation: 2026-11-03/);
});

test("이스케이프: 원격 문자열·도구 이름", () => {
  const h = renderMenuPage(NAME, "tool-list", { status, message: 'x"><script>bad()</script>', scanner: { tools: { names: ["<img src=x>"], observed_at: "2026-12-03" } } })!;
  assert.ok(!h.includes("<script>bad"));
  assert.match(h, /<h1>com\.grabbitapp\/grabblist: Tools it lists<\/h1>/);
  assert.ok(!h.includes("<img src=x>"));
  assert.match(h, /&lt;img src=x&gt;/);
});

test("모르는 메뉴·기록 없음은 null(404)", () => {
  assert.equal(renderMenuPage(NAME, "full", { status }), null);
  assert.equal(renderMenuPage(NAME, "history", { message: "no MCP Registry record found", registry: { listed: false } }), null);
  // 실제 응답 모양(2026-12-03 배포 확인): Registry·Scanner 어디에도 없는 이름의 ?menu=history
  assert.equal(renderMenuPage("io.github.nope/nothing-here", "history", { message: "No MCP Registry record found; not in the Lowdown Scanner sample.", scanner: { observed: false, note: "not in sample" } }), null);
  assert.equal(renderMenuPage("io.github.nope/nothing-here", "packages", { message: "No MCP Registry record found.", packages: [] }), null);
});

test("전체 응답으로 그린다: 패키지 없는 서버의 패키지 메뉴, 내용 표지는 definition_changes 에서", () => {
  const full = {
    message: "m", status, registry: { listed: true, name: NAME, changes_30d: [{ on: "2026-11-05", kind: "version", old: "2.1.0", new: "2.2.1" }] },
    scanner: { definition_changes: { content_flags_checked: true, note: "Tool definitions changed on 1 of 29 compared days.", events: [{ day: "2026-11-05", kinds: ["schema_changed"], new_flags: [{ rule: "description_url" }] }] } },
    source,
  };
  const p = renderMenuPage(NAME, "packages", full)!;
  assert.match(p, /No npm or PyPI package is declared/);
  const c = renderMenuPage(NAME, "change-watch", full)!;
  assert.match(c, /2026-11-05<\/strong>: a tool description with a URL appeared/);
  assert.match(c, /version 2\.1\.0 → 2\.2\.1/);
});

test("점수처럼 읽히는 것 없음", () => {
  const h = renderMenuPage(NAME, "install-check", { status, source })!;
  assert.ok(!/\bscore\b(?! or a judgment)|\bgrade\b|\brating\b|\bsafe\b(?! or unsafe)|✓|✗/i.test(h.replace(/not a score/g, "")));
});

test("진입 경로(C): 서버 페이지 → 이 서버가 채워진 /check, 홈·/servers → /check", async () => {
  const { checkServerLine, renderIndex } = await import("../api/page.ts");
  assert.match(checkServerLine(NAME), /href="\/check\?s=com\.grabbitapp%2Fgrabblist"/);
  const withSt = renderServerPage(NAME, { message: "m", status, source })!.html;
  assert.ok(withSt.includes('/check?s=com.grabbitapp%2Fgrabblist'));
  const noSt = renderServerPage(NAME, { message: "m", registry: { listed: true, name: NAME } })!.html;
  assert.ok(!noSt.includes("/check?s="));
  for (const home of [true, false]) {
    const h = renderIndex([], { home });
    assert.ok(h.includes('<a href="/check">Check them on one page</a>'));
    assert.ok(!/<script(?![^>]*type="application\/(ld\+)?json")/.test(h));
  }
});

test("메뉴·/check 링크는 nofollow(수집기가 따라와 페이지가 불어나지 않게), 개요 링크는 그대로", async () => {
  const { checkServerLine } = await import("../api/page.ts");
  const nav = menuNav(NAME, null);
  assert.equal((nav.match(/<a rel="nofollow" href="[^"]*\?menu=/g) ?? []).length, MENU_PAGES.length);
  assert.match(nav, /<a href="\/servers\/com\.grabbitapp\/grabblist" aria-current="page">Overview/);
  assert.match(checkServerLine(NAME), /<a rel="nofollow" href="\/check\?s=/);
});
