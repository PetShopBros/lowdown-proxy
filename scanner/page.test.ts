import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';

// 서버 기록 페이지: API 응답을 그대로 HTML 로, 모든 값 이스케이프, 관찰 없는 서버는 noindex, 없는 이름은 404.
type Mod = {
  default: (req: unknown, res: unknown) => Promise<unknown>;
  renderServerPage: (name: string, j: Record<string, unknown>) => { html: string; noindex: boolean } | null;
  renderIndex: (rows: Array<Record<string, unknown>>, opts?: { home?: boolean; statusHtml?: string }) => string;
  renderSitemap: (rows: Array<Record<string, unknown>>) => string;
  nameOf: (t: unknown) => string | null;
};
const load = async () => (await import('../api/page.ts' as string)) as Mod;

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const api = (o: Record<string, unknown> = {}) => ({
  target: 'mcp:ai.trendsmcp/google-trends',
  message: 'Answered initialize and tools/list on all 21 daily checks recorded in the last 30 days (2026-10-06 to 2026-10-26); 5 tools listed. On 2026-10-24 a tool description with a URL appeared (new domain: www.trendsmcp.ai).',
  status: { state: 'answered', latest_check: '2026-10-26', stale: false, days_since_latest_check: 0, checks_30d: { observed: 21, answered: 21, auth_required: 0, no_response: 0, mixed: 0 } },
  registry: { listed: true, name: 'ai.trendsmcp/google-trends', declared_version: '1.0.7', status: 'active', remote_hosts: ['google-trends.api.trendsmcp.ai'] },
  scanner: {
    definition_changes: {
      note: 'Tool definitions changed on 2 of 20 compared days.',
      events: [
        { day: '2026-10-24', kinds: ['schema_changed', 'tool_names_changed'], tool_count: { from: 4, to: 5 }, new_flags: [{ rule: 'description_url', definitions: { from: 0, to: 1 }, new_domains: ['www.trendsmcp.ai'] }] },
      ],
    },
    tools: { names: ['trends___get_growth', '<script>alert(1)</script>'], observed_at: '2026-10-26T01:18:12Z' },
  },
  source: { lookup: 'https://lowdown-proxy.vercel.app/api/reputation/mcp:ai.trendsmcp/google-trends' },
  ...o,
});

describe('서버 기록 페이지', () => {
  test('제목·첫 단락은 API 첫 문장, 질문형 소제목, 표지와 도메인', async () => {
    const { renderServerPage } = await load();
    const p = renderServerPage('ai.trendsmcp/google-trends', api())!;
    assert.equal(p.noindex, false);
    // 12/5 Bing: 제목 65자, 설명 155자 이내
    assert.match(p.html, /<title>ai\.trendsmcp\/google-trends MCP server status and tool changes<\/title>/);
    const desc = p.html.match(/<meta name="description" content="([^"]*)">/)![1]!;
    assert.ok(desc.length <= 160 && desc.length >= 50, `description length ${desc.length}`);
    assert.match(desc, /^Answered initialize and tools\/list on all 21 daily checks[\s\S]*…$/);
    const m = (await load()) as unknown as { serverTitle: (n: string) => string; metaDescription: (n: string, t: string) => string };
    assert.equal(m.serverTitle('a.b/c'), 'a.b/c MCP server status and tool changes | Lowdown');
    assert.equal(m.serverTitle('io.github.someone-with-a-long-name/very-long-server-name-here'), 'io.github.someone-with-a-long-name/very-long-server-name-here MCP server record');
    assert.match(m.metaDescription('a.b/c', ''), /^Lowdown's daily record of the a\.b\/c MCP server/);
    assert.match(p.html, /<p class="lead">Answered initialize and tools\/list on all 21 daily checks/);
    assert.match(p.html, /<h2>Does it respond\?<\/h2>/);
    assert.match(p.html, /<h2>Does it require authentication\?<\/h2>[\s\S]*did not return HTTP 401\/403 on any of the 21 observed days/);
    assert.match(p.html, /2026-10-24<\/strong>: input or output schemas changed, tool names changed; tool count 4 → 5; a tool description with a URL appeared \(www\.trendsmcp\.ai\)/);
    assert.match(p.html, /<link rel="canonical" href="https:\/\/lowdown-proxy\.vercel\.app\/servers\/ai\.trendsmcp\/google-trends">/);
    assert.match(p.html, /not the official page of this server/);
    assert.match(p.html, /<meta property="og:site_name" content="Lowdown">/);
    assert.match(p.html, /<meta property="og:url" content="https:\/\/lowdown-proxy\.vercel\.app\/servers\/ai\.trendsmcp\/google-trends">/);
    assert.ok(!p.html.includes('noindex'));
  });

  test('원격 서버가 보낸 문자열은 이스케이프된다', async () => {
    const { renderServerPage } = await load();
    const p = renderServerPage('ai.trendsmcp/google-trends', api({ message: 'x"><script>bad()</script>' }))!;
    assert.ok(!p.html.includes('<script>'));
    assert.match(p.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  });

  test('운영자 메시지 상자(12/5): 관찰 기록이 있으면 제목 아래 POST 양식, 없으면 넣지 않는다', async () => {
    const { renderServerPage } = await load();
    const p = renderServerPage('ai.trendsmcp/google-trends', api())!;
    const box = p.html.match(/<section class="op" id="operator">[\s\S]*?<\/section>/)![0];
    assert.ok(p.html.indexOf('id="operator"') < p.html.indexOf('class="menu"'), '메뉴 줄보다 위');
    assert.match(box, /Run this server\?/);
    assert.match(box, /<form action="\/api\/feedback" method="post">/);
    assert.match(box, /name="kind" value="operator_message"/);
    assert.match(box, /name="target" value="ai\.trendsmcp\/google-trends"/);
    assert.match(box, /<textarea[^>]+name="note"[^>]+maxlength="1000" required/);
    assert.match(box, /<input type="text" id="op-contact" name="contact" maxlength="200" required autocomplete="email" pattern="[^"]+"/);
    assert.match(box, /Where should we send the report\? Email address or GitHub handle \(required\)/);
    assert.match(box, /<a href="\/sample-report\.pdf">See a sample report \(PDF, fictional server\)<\/a>/);
    assert.match(box, /deleted on request/);
    assert.match(box, /class="hp" aria-hidden="true">[\s\S]*name="website" tabindex="-1"/);
    assert.match(box, /href="https:\/\/github\.com\/PetShopBros\/lowdown-proxy\/issues\/new\?template=operator-report\.yml"/);
    assert.ok(!/<script|utm_|safe|trusted|verified|rating|score/i.test(box), '스크립트·추적·판정 문구 없음');
    assert.ok(!p.html.includes('Operator report: the operator'), '아래쪽 옛 단락은 없음');
    const q = renderServerPage('io.github.x/y', api({ status: undefined, scanner: { observed: false } }))!;
    assert.ok(!q.html.includes('id="operator"'));
  });

  test('운영자 메시지 상자: 보낸 뒤(sent=ok)는 양식 없이 받음 안내, 실패(error)는 안내 + 양식', async () => {
    const { renderServerPage } = await load();
    const render = renderServerPage as unknown as (n: string, j: Record<string, unknown>, o: Record<string, unknown>) => { html: string };
    const ok = render('ai.trendsmcp/google-trends', api(), { sent: 'ok' }).html;
    assert.match(ok, /Message received\./);
    assert.ok(!/<form/.test(ok.match(/<section class="op"[\s\S]*?<\/section>/)![0]));
    const err = render('ai.trendsmcp/google-trends', api(), { sent: 'error' }).html;
    assert.match(err, /The message was not sent\./);
    assert.match(err, /<form action="\/api\/feedback" method="post">/);
    // 12/7: 연락처 빠짐(sent=c)은 따로 안내 + 양식
    const noContact = render('ai.trendsmcp/google-trends', api(), { sent: 'contact' }).html;
    assert.match(noContact, /The message was not sent: no contact\./);
    assert.match(noContact, /<form action="\/api\/feedback" method="post">/);
    assert.doesNotMatch(noContact, /The message was not sent\.<\/strong> Please try again/);
  });

  test('관찰 기록이 없으면 noindex, Registry 에도 없으면 null(404)', async () => {
    const { renderServerPage } = await load();
    const p = renderServerPage('io.github.x/y', api({ status: undefined, scanner: { observed: false } }))!;
    assert.equal(p.noindex, true);
    assert.match(p.html, /<meta name="robots" content="noindex">/);
    assert.match(p.html, /no daily check recorded/);
    assert.equal(renderServerPage('io.github.x/y', { message: 'no MCP Registry record found', registry: { listed: false } }), null);
  });

  test('목록·sitemap: 안전한 이름만, 마지막 점검일', async () => {
    const { renderIndex, renderSitemap, nameOf } = await load();
    const rows = [
      { target_id: 'mcp:ai.trendsmcp/google-trends', latest_day: '2026-10-26', latest_state: 'answered' },
      { target_id: 'mcp:bad name/<x>', latest_day: '2026-10-26', latest_state: 'answered' },
      { target_id: 'npm:pkg', latest_day: '2026-10-26', latest_state: 'answered' },
    ];
    assert.equal(nameOf('mcp:a.b/c-d_e'), 'a.b/c-d_e');
    assert.equal(nameOf('mcp:a/b/c'), null);
    const idx = renderIndex(rows);
    assert.match(idx, /href="\/servers\/ai\.trendsmcp\/google-trends"/);
    assert.ok(!idx.includes('bad name'));
    assert.match(idx, /1 MCP Registry servers with a recorded daily check/);
    const home = renderIndex(rows, { home: true });
    assert.match(home, /<title>Lowdown: daily evidence about MCP servers<\/title>/);
    assert.match(home, /<link rel="canonical" href="https:\/\/lowdown-proxy\.vercel\.app\/">/);
    assert.match(home, /href="\/servers\/ai\.trendsmcp\/google-trends"/);
    // 대량 사용 안내: 목록·첫 화면 모두 맨 위에 하루치 파일 링크
    assert.match(idx, /All servers at once:.*days\/latest\.json/);
    assert.match(home, /All servers at once:.*days\/latest\.json/);
    // 12/7: 홈 검색창 바로 아래 운영자 안내 한 줄(목록 페이지에는 없음)
    assert.match(home, /role="search">[\s\S]*?<\/form><p class="muted">[^<]*<\/p><p><strong>Run an MCP server\?<\/strong> Search its name above[^<]*<a href="\/sample-report\.pdf">See a sample report \(PDF\)<\/a>/);
    assert.ok(!idx.includes('Run an MCP server?'));
    const sm = renderSitemap(rows);
    assert.match(sm, /<url><loc>https:\/\/lowdown-proxy\.vercel\.app\/servers\/ai\.trendsmcp\/google-trends<\/loc><lastmod>2026-10-26<\/lastmod><\/url>/);
    assert.equal((sm.match(/<url>/g) ?? []).length, 2); // 목록 페이지 + 1
  });

  test('개인정보 안내: IP 를 저장하지 않는다고 명시, 원격 MCP 주소 포함', async () => {
    const { renderPrivacy } = (await load()) as unknown as { renderPrivacy: () => string };
    const html = renderPrivacy();
    assert.match(html, /<title>Lowdown privacy policy<\/title>/);
    assert.match(html, /IP addresses\. Lowdown does not store them/);
    assert.match(html, /vercel\.app\/mcp/);
    // 2026-11-05: 원격 MCP 메시지별 기록·공개 집계를 실제 기록과 맞춘다
    assert.match(html, /Effective 2026-12-07/);
    assert.match(html, /email address or GitHub handle you give so the report or reply can reach you \(required\)/);
    assert.match(html, /Operator messages:<\/strong> only if you send the message form/);
    assert.match(html, /x-agent-id/);
    assert.match(html, /Tool argument values are not stored/);
    assert.match(html, /Find conditions/);
    assert.match(html, /\/status\.json/);
    assert.match(html, /\/agents/);
    assert.match(html, /counted only in totals/);
    assert.match(html, /Lookup targets, Find conditions and IP addresses are never published/);
  });

  test('이용약관: 무료·보증 없음·CC BY 4.0·연락처', async () => {
    const { renderTerms } = (await load()) as unknown as { renderTerms: () => string };
    const html = renderTerms();
    assert.match(html, /<title>Lowdown terms of service<\/title>/);
    assert.match(html, /does not score, grade, rank, certify, or endorse/);
    assert.match(html, /CC BY 4\.0/);
    assert.match(html, /atom\.art2meta@gmail\.com/);
  });
});

function fakeRes() {
  const r = {
    code: 0, headers: {} as Record<string, string>, body: '' as unknown,
    setHeader(k: string, v: string) { r.headers[k.toLowerCase()] = v; return r; },
    status(c: number) { r.code = c; return r; },
    send(b: unknown) { r.body = b; return r; },
  };
  return r;
}

describe('페이지 핸들러', () => {
  const call = async (query: Record<string, string>, ua = 'ClaudeBot/1.0') => {
    delete process.env.LOWDOWN_SUPABASE_URL;
    delete process.env.LOWDOWN_SUPABASE_KEY;
    const { default: handler } = await load();
    const res = fakeRes();
    await handler({ method: 'GET', query, headers: { host: 'lowdown-proxy.vercel.app', 'user-agent': ua } }, res);
    return res;
  };

  test('방문자 User-Agent 와 ref=page 로 API 를 부르고, HTML 을 6시간 CDN 캐시로 내려준다', async () => {
    const seen: Array<{ url: string; ua: string | null }> = [];
    globalThis.fetch = (async (u: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(u), ua: new Headers(init?.headers).get('user-agent') });
      return new Response(JSON.stringify(api()), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const res = await call({ kind: 'server', ns: 'ai.trendsmcp', name: 'google-trends' }, 'ClaudeBot/1.0');
    assert.equal(res.code, 200);
    assert.equal(seen[0]!.url, 'https://lowdown-proxy.vercel.app/api/reputation/mcp:ai.trendsmcp/google-trends?ref=page');
    assert.equal(seen[0]!.ua, 'ClaudeBot/1.0');
    assert.equal(res.headers['cache-control'], 'public, max-age=0, s-maxage=21600, stale-while-revalidate=86400');
    assert.match(res.headers['link'] ?? '', /lowdown-data/);
    assert.match(String(res.body), /<!doctype html>/);
  });

  test('nc=1(실사용·검색 봇, vercel.json rewrite 가 붙임)이면 캐시 없이, 안쪽 API 에도 nc=1', async () => {
    const seen: string[] = [];
    globalThis.fetch = (async (u: string | URL | Request) => {
      seen.push(String(u));
      return new Response(JSON.stringify(api()), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const res = await call({ kind: 'server', ns: 'ai.trendsmcp', name: 'google-trends', nc: '1' }, 'Claude-User/1.0');
    assert.equal(res.code, 200);
    assert.equal(seen[0], 'https://lowdown-proxy.vercel.app/api/reputation/mcp:ai.trendsmcp/google-trends?ref=page&nc=1');
    assert.equal(res.headers['cache-control'], 'no-store');
  });

  test('API 가 503 이면 페이지도 503 + Retry-After', async () => {
    globalThis.fetch = (async () => new Response('{}', { status: 503 })) as typeof fetch;
    const res = await call({ kind: 'server', ns: 'a', name: 'b' });
    assert.equal(res.code, 503);
    assert.equal(res.headers['retry-after'], '120');
  });

  test('형식이 맞지 않는 이름은 API 를 부르지 않고 404', async () => {
    let called = false;
    globalThis.fetch = (async () => { called = true; return new Response('{}'); }) as typeof fetch;
    const res = await call({ kind: 'server', ns: '..', name: '<x>' });
    assert.equal(res.code, 404);
    assert.equal(called, false);
  });
});

describe('인용 문구 (2026-11-14)', () => {
  test('새 형식 cite 는 글자로만 보이고 ?ref=cite 링크는 걸지 않는다, 옛 형식·다른 서버 주소는 줄을 넣지 않는다', async () => {
    const { renderServerPage } = await load();
    const cite = 'Lowdown, https://lowdown-proxy.vercel.app/servers/ai.trendsmcp/google-trends?ref=cite, retrieved 2026-11-14 (dataset: https://github.com/PetShopBros/lowdown-data, CC BY 4.0)';
    const p = renderServerPage('ai.trendsmcp/google-trends', api({ source: { cite } }))!;
    assert.match(p.html, /Cite this record: <code>Lowdown, https:\/\/lowdown-proxy\.vercel\.app\/servers\/ai\.trendsmcp\/google-trends\?ref=cite, retrieved 2026-11-14/);
    assert.doesNotMatch(p.html, /href="[^"]*ref=cite/);
    const old = renderServerPage('ai.trendsmcp/google-trends', api({ source: { cite: 'Lowdown (https://github.com/PetShopBros/lowdown-data), retrieved 2026-11-14, CC BY 4.0' } }))!;
    assert.doesNotMatch(old.html, /Cite this record/);
    const other = renderServerPage('ai.trendsmcp/google-trends', api({ source: { cite: cite.replace('google-trends', 'other') } }))!;
    assert.doesNotMatch(other.html, /Cite this record/);
  });

  test('출처 줄 (2026-12-05): 제목·첫 문장 바로 아래 항상, 인용 형식은 같은 규칙, 바닥글에는 #source 링크만', async () => {
    const { renderServerPage } = await load();
    const cite = 'Lowdown, https://lowdown-proxy.vercel.app/servers/ai.trendsmcp/google-trends?ref=cite, retrieved 2026-12-05 (dataset: https://github.com/PetShopBros/lowdown-data, CC BY 4.0)';
    const p = renderServerPage('ai.trendsmcp/google-trends', api({ source: { cite } }))!;
    const src = p.html.indexOf('id="source"');
    assert.ok(src > p.html.indexOf('class="lead"') && src < p.html.indexOf('id="operator"'), '첫 문장 뒤, 운영자 상자 앞');
    assert.match(p.html, /id="source">Source: Lowdown's dated record of its own observations of this server \(not the server's official page\)\. Data under <a href="https:\/\/creativecommons\.org\/licenses\/by\/4\.0\/">CC BY 4\.0<\/a>\. Cite this record: <code>Lowdown, /);
    assert.equal((p.html.match(/Cite this record/g) ?? []).length, 1);
    assert.match(p.html, /<footer[\s\S]*href="#source">how to cite<\/a>/);
    const none = renderServerPage('ai.trendsmcp/google-trends', api())!;
    assert.match(none.html, /id="source">Source: Lowdown's dated record[^<]*<a [^>]*>CC BY 4\.0<\/a>\.<\/p>/);
    assert.doesNotMatch(none.html, /(must|should|please) cite/i);
  });
});

// Evidence Snapshot (2026-11-14): install-check 값을 표준 JSON 블록으로, 원래 값 그대로, 기록 없으면 not_checked
describe('Evidence Snapshot', () => {
  type EvMod = Mod & {
    evidenceSnapshot: (name: string, j: Record<string, unknown>) => Record<string, any>;
    responseResult: (st: Record<string, unknown> | null) => string;
  };
  const block = (html: string) => {
    const m = html.match(/<script type="application\/json" id="lowdown-evidence">([\s\S]*?)<\/script>/);
    assert.ok(m, 'evidence block');
    return JSON.parse(m![1]!) as Record<string, any>;
  };

  test('블록이 있고 파싱되며 원래 값이 그대로 들어간다', async () => {
    const { renderServerPage } = (await load()) as EvMod;
    const p = renderServerPage('ai.trendsmcp/google-trends', api())!;
    const ev = block(p.html);
    assert.equal(ev.schema, 'lowdown.evidence-snapshot');
    assert.equal(ev.schema_version, 1);
    assert.equal(ev.subject.record, 'https://lowdown-proxy.vercel.app/api/reputation/mcp:ai.trendsmcp/google-trends?menu=install-check');
    assert.equal(ev.subject.page, 'https://lowdown-proxy.vercel.app/servers/ai.trendsmcp/google-trends');
    assert.equal(ev.checks.response.result, 'responsive');
    assert.equal(ev.checks.response.state, 'answered');
    assert.deepEqual(ev.checks.response.checks_30d, { observed: 21, answered: 21, auth_required: 0, no_response: 0, mixed: 0 });
    assert.equal(ev.checks.content_flags.result, 'checked');
    assert.equal(ev.checks.content_flags.events[0].day, '2026-10-24');
    assert.equal(ev.checks.payment.result, 'not_checked');
    assert.equal(ev.checks.packages.result, 'not_checked');
    assert.ok(ev.not_checked.some((x: any) => x.item === 'tool_calls'));
    assert.ok(!/\{namespace\}|\{name\}/.test(p.html), '템플릿 URL 없음');
    assert.ok(!/"available"/.test(JSON.stringify(ev)), '요약 라벨 없음');
  });

  test('원격 문자열의 </script> 는 블록을 닫지 못한다', async () => {
    const { renderServerPage } = (await load()) as EvMod;
    const bad = api({ payment: { observed: { latest_check: '2026-10-26', payment_required: true, remotes: [{ pay_to: '</script><script>bad()</script>' }] } } });
    const p = renderServerPage('ai.trendsmcp/google-trends', bad)!;
    assert.ok(!p.html.includes('<script>bad()'));
    assert.equal((p.html.match(/<\/script>/g) ?? []).length, 1);
    const ev = block(p.html);
    assert.equal(ev.checks.payment.result, 'checked');
    assert.equal(ev.checks.payment.observed.remotes[0].pay_to, '</script><script>bad()</script>');
  });

  test('status 없는 서버는 not_checked, 오래된 점검은 unknown, 401 은 responsive, no_response 는 failed', async () => {
    const { renderServerPage, responseResult } = (await load()) as EvMod;
    const p = renderServerPage('ai.trendsmcp/google-trends', api({ status: undefined }))!;
    assert.equal(block(p.html).checks.response.result, 'not_checked');
    assert.equal(block(p.html).window.last_observed_at, null);
    assert.equal(responseResult({ state: 'answered', latest_check: '2026-10-26', stale: true }), 'unknown');
    assert.equal(responseResult({ state: 'auth_required', latest_check: '2026-10-26', stale: false }), 'responsive');
    assert.equal(responseResult({ state: 'no_response', latest_check: '2026-10-26', stale: false }), 'failed');
    assert.equal(responseResult({ state: 'weird', latest_check: '2026-10-26', stale: false }), 'unknown');
  });

  test('설치 전 확인하는 법: 원격 MCP 줄은 항상, 프록시 줄은 npm/PyPI 패키지가 있을 때만', async () => {
    const { renderServerPage } = (await load()) as EvMod;
    const none = renderServerPage('ai.trendsmcp/google-trends', api())!;
    assert.match(none.html, /<h2>Before installing: how to check<\/h2>/);
    assert.match(none.html, /https:\/\/lowdown-proxy\.vercel\.app\/mcp/);
    assert.match(none.html, /get_lowdown/);
    assert.ok(!none.html.includes('npx -y lowdown-proxy'));
    const withPkg = renderServerPage('ai.trendsmcp/google-trends', api({ packages: [{ registry: 'npm', name: '@acme/trends-mcp' }, { registry: 'pypi', name: 'trends-mcp' }, { registry: 'npm', name: 'bad name;rm' }] }))!;
    assert.match(withPkg.html, /npx -y lowdown-proxy --target mcp:ai\.trendsmcp\/google-trends -- npx -y @acme\/trends-mcp/);
    assert.match(withPkg.html, /npx -y lowdown-proxy --target mcp:ai\.trendsmcp\/google-trends -- uvx trends-mcp/);
    assert.ok(!withPkg.html.includes('-- npx -y bad name'), '형식이 틀린 패키지 이름은 명령 줄에 넣지 않음');
    assert.match(withPkg.html, /0\.1\.22/);
    assert.equal(block(withPkg.html).checks.packages.result, 'checked');
    assert.equal(block(withPkg.html).checks.packages.items.length, 3);
  });
});
