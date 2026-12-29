// 서버 목록 쪽 나누기 (2026-12-29)
import assert from 'node:assert/strict';
import { test } from 'node:test';

const SITE = 'https://lowdown-proxy.vercel.app';
const load = async () => (await import('../api/page.ts')) as any;
const rows = Array.from({ length: 3 }, (_, i) => ({ target_id: `mcp:io.x/s${i}`, latest_day: '2026-12-28', latest_state: 'answered' }));

test('?page= 읽기: 없으면 첫 쪽, 모양이 틀리면 null', async () => {
  const { listPageOf } = await load();
  assert.equal(listPageOf(undefined), 1);
  assert.equal(listPageOf('2'), 2);
  for (const bad of ['0', '-1', '1.5', 'x', '01', '12345', ['1', '2']]) assert.equal(listPageOf(bad), null, String(bad));
});

test('첫 쪽: 주소는 /servers 그대로, 전체 수와 모든 쪽 링크', async () => {
  const { renderIndex } = await load();
  const h: string = renderIndex(rows, { list: { page: 1, pages: 4, total: 3456 } });
  assert.match(h, /3,456 MCP Registry servers/);
  assert.ok(h.includes(`<link rel="canonical" href="${SITE}/servers">`));
  for (const n of [2, 3, 4]) assert.ok(h.includes(`href="/servers?page=${n}"`), String(n));
  assert.ok(!h.includes('page=1"') && !h.includes('rel="prev"'));
  assert.ok(h.includes('<a href="/servers/io.x/s0">'));
  assert.ok(!h.includes('noindex'));
});

test('둘째 쪽부터: 자기 주소가 canonical, 이전 쪽은 /servers', async () => {
  const { renderIndex } = await load();
  const h: string = renderIndex(rows, { list: { page: 2, pages: 2, total: 1003 } });
  assert.ok(h.includes(`<link rel="canonical" href="${SITE}/servers?page=2">`));
  assert.ok(h.includes('<a rel="prev" href="/servers">Previous</a>'));
  assert.ok(!h.includes('rel="next"'));
  assert.match(h, /<title>[^<]*\(page 2\)<\/title>/);
});

test('요청 처리: 한 쪽 = DB 요청 한 번, 없는 쪽·틀린 쪽은 404', async () => {
  const { default: handler } = await load();
  const env = { u: process.env.LOWDOWN_SUPABASE_URL, k: process.env.LOWDOWN_SUPABASE_KEY, f: globalThis.fetch };
  process.env.LOWDOWN_SUPABASE_URL = 'https://db.example.test';
  process.env.LOWDOWN_SUPABASE_KEY = 'test';
  const calls: string[] = [];
  let mode: 'ok' | 'past' | 'down' = 'ok';
  globalThis.fetch = (async (input: any) => {
    calls.push(decodeURIComponent(String(input?.url ?? input)));
    if (mode === 'past') return new Response(JSON.stringify({ code: 'PGRST103', message: 'Requested range not satisfiable' }), { status: 416, headers: { 'content-type': 'application/json' } });
    if (mode === 'down') return new Response(JSON.stringify({ code: '57014', message: 'timeout' }), { status: 500, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify(rows), { status: 206, headers: { 'content-type': 'application/json', 'content-range': '1000-1002/1003' } });
  }) as typeof fetch;
  const run = async (query: Record<string, unknown>) => {
    const out: any = { headers: {} };
    const res: any = { setHeader: (k: string, v: string) => ((out.headers[k] = v), res), status: (c: number) => ((out.status = c), res), send: (b: string) => ((out.body = b), res), end: () => res };
    await handler({ method: 'GET', query: { kind: 'index', ...query }, headers: {} } as any, res);
    return out;
  };
  try {
    const ok = await run({ page: '2' });
    assert.equal(ok.status, 200);
    assert.match(ok.body, /1,003 MCP Registry servers/);
    assert.equal(calls.length, 1);
    assert.match(calls[0]!, /offset=1000/);
    assert.match(calls[0]!, /limit=1000/);
    assert.equal((await run({ page: 'x' })).status, 404);
    assert.equal(calls.length, 1);
    mode = 'past';
    assert.equal((await run({ page: '99' })).status, 404);
    mode = 'down';
    assert.equal((await run({})).status, 503);
  } finally {
    globalThis.fetch = env.f;
    if (env.u === undefined) delete process.env.LOWDOWN_SUPABASE_URL; else process.env.LOWDOWN_SUPABASE_URL = env.u;
    if (env.k === undefined) delete process.env.LOWDOWN_SUPABASE_KEY; else process.env.LOWDOWN_SUPABASE_KEY = env.k;
  }
});
