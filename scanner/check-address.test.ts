import assert from 'node:assert/strict';
import { test } from 'node:test';

// /check 에서 주소로 찾기 (2026-12-29): 원격 주소는 호스트 이름만 쓴다. 경로·쿼리·사용자 정보에는 비밀값이 있을 수 있어 어디에도 남기지 않는다.
const load = async () => (await import('../api/page.ts' as string)) as any;
const record = {
  resolved_target: 'mcp:com.one/a',
  status: { state: 'answered', latest_check: '2026-12-28', checks_30d: { observed: 30, answered: 30 } },
  registry: { listed: true, name: 'com.one/a' },
  scanner: { definition_changes: { last_change: '2026-12-28', compared_days: 29, events: [] } },
};

test('호스트 이름만 쓰고 나머지는 버린다. 사내·개인 주소와 IP 는 찾지 않는다', async () => {
  const { checkTarget, publicHost, planCheck, renderCheck } = await load();
  assert.equal(checkTarget('https://MCP.Linear.app:443/mcp'), 'host:mcp.linear.app');
  assert.equal(checkTarget('host:mcp.linear.app'), 'host:mcp.linear.app');
  assert.equal(publicHost(['SECRET', 'mcp.linear.app'].join('@')), 'mcp.linear.app');
  for (const bad of ['http://localhost:3000/mcp', 'http://192.168.0.4/mcp', 'https://tools.corp/mcp', 'https://box.tail1.ts.net/mcp', 'https://nas.local/x', 'host:x']) assert.equal(checkTarget(bad), null, bad);
  assert.equal(publicHost('a..b.com'), null);
  const raw = 'https://mcp.linear.app/mcp?token=SECRET\nhttps://mcp.linear.app/other\nhttp://10.0.0.1/SECRET';
  const p = planCheck(raw);
  assert.deepEqual(p.items.map((i: any) => i.input), ['host:mcp.linear.app', '(an address that cannot be looked up)']);
  assert.equal(p.duplicates, 1);
  assert.ok(!renderCheck(p, p.items.map((item: any) => ({ item, status: item.target ? 'none' : 'invalid' })), raw).includes('SECRET'));
});

test('설정 파일: 원격 주소와 mcp-remote 는 호스트 이름으로, 사내 주소는 건너뛴다', async () => {
  const { CONFIG_PARSER_JS } = await load();
  const extract = new Function(`${CONFIG_PARSER_JS}; return lowdownExtract;`)();
  const r = extract(JSON.stringify({
    mcpServers: {
      a: { url: 'https://mcp.linear.app/s/SECRET/mcp' },
      b: { command: 'npx', args: ['-y', 'mcp-remote', 'https://mcp.notion.com/mcp', '--header', 'Authorization: SECRET'] },
      c: { serverUrl: 'http://localhost:8080/mcp' },
      d: { httpUrl: 'https://api.example.com:8443/x?key=SECRET' },
      e: { command: 'npx', args: ['mcp-remote'] },
    },
  }));
  assert.deepEqual(r.ids, ['host:mcp.linear.app', 'host:mcp.notion.com', 'host:api.example.com', 'npm:mcp-remote']);
  assert.deepEqual(r.skipped, [{ name: 'c', reason: 'remote address without a public host name' }]);
  assert.ok(!JSON.stringify(r).includes('SECRET'));
});

test('핸들러: 하나면 그 기록, 여럿이면 이름 목록, 없으면 없다고, DB 를 못 읽으면 no-store', async () => {
  const { default: handler } = await load();
  const orig = globalThis.fetch;
  const prev = { u: process.env.LOWDOWN_SUPABASE_URL, k: process.env.LOWDOWN_SUPABASE_KEY };
  process.env.LOWDOWN_SUPABASE_URL = 'https://db.test';
  process.env.LOWDOWN_SUPABASE_KEY = 'k';
  const db: string[] = [];
  const api: string[] = [];
  let down = false;
  globalThis.fetch = (async (u: any) => {
    const s = decodeURIComponent(String(typeof u === 'object' && u.url ? u.url : u));
    if (s.startsWith('https://db.test')) {
      db.push(s);
      if (down) return new Response(JSON.stringify({ message: 'x' }), { status: 500 });
      const names = s.includes('one.example.com') && !s.includes('none.example.com') ? ['com.one/a'] : s.includes('many.example.com') ? ['io.x/a', 'io.x/b', 'bad name'] : [];
      return new Response(JSON.stringify(names.map((name) => ({ name }))), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    api.push(s);
    return new Response(JSON.stringify(record), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const run = async (s: string) => {
    const headers: Record<string, string> = {};
    let sent = '';
    const res: any = { setHeader: (k: string, v: string) => { headers[k.toLowerCase()] = v; }, status: () => res, send: (b: string) => { sent = b; return res; }, end: () => res };
    await handler({ method: 'GET', query: { kind: 'check', s }, headers: { host: 'example.test' } }, res);
    return { headers, sent };
  };
  try {
    const a = await run('host:one.example.com\nhost:many.example.com\nhost:none.example.com');
    assert.equal(db.length, 3);
    assert.ok(db.every((u) => u.includes('registry_state') && u.includes('removed_at=is.null') && u.includes('hosts=cs.')), db[0]);
    assert.deepEqual(api, ['https://example.test/api/reputation/mcp:com.one/a?ref=page']);
    assert.match(a.sent, /host:one\.example\.com<\/strong> → <code>com\.one\/a<\/code>/);
    assert.match(a.sent, /2 MCP Registry entries declare this host name\. Check one by its full name: <a href="\/servers\/io\.x\/a">/);
    assert.match(a.sent, /No MCP Registry entry declares this host name/);
    assert.match(a.headers['cache-control']!, /s-maxage=21600/);
    down = true;
    const b = await run('host:one.example.com');
    assert.equal(b.headers['cache-control'], 'no-store');
    assert.match(b.sent, /Could not be loaded just now/);
  } finally {
    globalThis.fetch = orig;
    if (prev.u === undefined) delete process.env.LOWDOWN_SUPABASE_URL; else process.env.LOWDOWN_SUPABASE_URL = prev.u;
    if (prev.k === undefined) delete process.env.LOWDOWN_SUPABASE_KEY; else process.env.LOWDOWN_SUPABASE_KEY = prev.k;
  }
});

test('최근 7일 요약: 비교한 서버만 센다, 바뀐 줄만 강조, 결과가 입력칸보다 먼저', async () => {
  const { planCheck, renderCheck, changedRecently } = await load();
  const plan = planCheck('a.b/one\na.b/two\na.b/three');
  const at = (last_change: string | null) => ({ ...record, scanner: last_change ? { definition_changes: { last_change, compared_days: 20, events: [] } } : {} });
  const rs = [at('2026-12-28'), at('2026-12-01'), at(null)].map((json, i) => ({ item: plan.items[i], status: 'ok', json }));
  assert.deepEqual(rs.map((r) => changedRecently(r, '2026-12-29')), [true, false, null]);
  const h = renderCheck(plan, rs, '', '2026-12-29');
  assert.match(h, /1 of 2 servers with a compared tool list changed their tools in the last 7 days\./);
  assert.equal((h.match(/<li class="hit">/g) ?? []).length, 1);
  assert.ok(h.indexOf('<h2>Results') < h.indexOf('id="cfg"'));
});
