import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';

// 첫 화면·안내 페이지 (2026-12-29): 수집기가 읽던 주소와 링크를 하나도 잃지 않았는지, 두 파일의 머리·바닥이 같은지.
const load = async () => ({ face: (await import('../api/face.ts' as string)) as any, page: (await import('../api/page.ts' as string)) as any });
const SITE = 'https://lowdown-proxy.vercel.app';
const snap = {
  id: 7,
  generated_at: '2026-12-29T01:52:00Z',
  data: {
    snapshot_id: 7,
    generated_at: '2026-12-29T01:52:00Z',
    operation: { servers_observed: 77158, consecutive_observation_days: 85 },
    summary_lines: ['Observing 77,158 <servers>.'],
    highlights: [{ text: '2026-12-28: 113 names.' }],
    regular_monitors: [{ name: 'histor', median_interval_minutes: 345.9 }],
  },
};
const realFetch = globalThis.fetch;
const env = { u: process.env.LOWDOWN_SUPABASE_URL, k: process.env.LOWDOWN_SUPABASE_KEY };
afterEach(() => {
  globalThis.fetch = realFetch;
  if (env.u === undefined) delete process.env.LOWDOWN_SUPABASE_URL; else process.env.LOWDOWN_SUPABASE_URL = env.u;
  if (env.k === undefined) delete process.env.LOWDOWN_SUPABASE_KEY; else process.env.LOWDOWN_SUPABASE_KEY = env.k;
});
const run = async (h: any, query: Record<string, unknown>, method = 'GET') => {
  const headers: Record<string, string> = {};
  let code = 0;
  let sent = '';
  const res: any = { setHeader: (k: string, v: string) => { headers[k.toLowerCase()] = v; }, status: (c: number) => { code = c; return res; }, send: (b: string) => { sent = b; return res; }, end: () => res };
  await h({ method, query, headers: { host: 'example.test' } }, res);
  return { code, headers, sent };
};

test('머리·바닥·색·글꼴은 api/page.ts 와 글자까지 같다', async () => {
  const { face, page } = await load();
  for (const k of ['SITE_HEADER', 'SITE_FOOTER', 'PALETTE_LIGHT', 'PALETTE_DARK', 'FRAME_CSS']) assert.equal(page[k].replace(/\r\n/g, '\n'), face[k].replace(/\r\n/g, '\n'), k);
  for (const html of [page.renderIndex([]), page.renderTerms(), page.renderCheck(page.planCheck(''), [], '')]) {
    assert.ok(html.includes(face.SITE_HEADER) && html.includes(face.SITE_FOOTER));
  }
});

test('첫 화면: 예전 홈에서 갈 수 있던 곳을 모두 갈 수 있다', async () => {
  const { face } = await load();
  const home: string = face.renderHome(snap);
  assert.match(home, /<title>Lowdown: daily evidence about MCP servers<\/title>/);
  assert.ok(home.includes(`<link rel="canonical" href="${SITE}/">`));
  assert.ok(!/noindex|<script(?! type="application\/ld\+json">)/i.test(home), '색인 허용, 실행되는 스크립트 없음');
  // 공식 사이트 표시: 첫 화면에만, 바르게 읽히는 JSON
  const ld = [...home.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  assert.equal(ld.length, 1);
  const site = JSON.parse(ld[0]![1]!)['@graph'][0];
  assert.equal(site['@type'], 'WebSite');
  assert.equal(site.url, 'https://lowdown-proxy.vercel.app/');
  assert.ok(home.includes('This is the official website of Lowdown'));
  for (const href of [
    '/servers', '/sitemap.xml', '/check', '/search', '/data', '/operators', '/connect', '/status', '/agents', '/privacy', '/terms',
    `${SITE}/llms.txt`, `${SITE}/openapi.json`, `${SITE}/menu.json`, `${SITE}/status.json`,
    'https://petshopbros.github.io/lowdown-data/days/latest.json', 'https://github.com/PetShopBros/lowdown-data',
    'https://github.com/PetShopBros/lowdown-proxy', 'https://petshopbros.github.io/lowdown-pages/reports/',
  ]) assert.ok(home.includes(`href="${href}"`), href);
  assert.ok(home.includes(`GET ${SITE}/api/reputation/mcp:{namespace}/{name}`) && home.includes(`${SITE}/mcp</code>`));
  assert.ok(home.includes('whether they answer initialize and tools/list'));
  assert.ok(home.includes('77,158 servers') && home.includes('85 days in a row'));
  const all = home + face.renderData() + face.renderOperators() + face.renderStatusPage(snap);
  for (const href of [
    '/sample-report.pdf', 'https://github.com/PetShopBros/lowdown-data/tree/main/scanner_observations',
    'https://github.com/PetShopBros/lowdown-data/blob/main/MANIFEST.csv', 'https://huggingface.co/datasets/art2meta/lowdown-mcp-observations',
  ]) assert.ok(all.includes(`href="${href}"`), href);
});

test('상황판 숫자를 못 읽어도 첫 화면은 열리고, 숫자를 지어내지 않는다', async () => {
  const { face } = await load();
  const home: string = face.renderHome(null);
  assert.ok(!home.includes('77,158') && !/null|undefined|NaN/.test(home));
  assert.match(face.renderStatusPage(null), /could not be read just now/);
  const fresh = face.renderStatusPage(snap, Date.parse('2026-12-29T02:10:00Z'));
  assert.match(fresh, /77,158 &lt;servers&gt;\./);
  assert.doesNotMatch(fresh, /more than 2 hours old/);
  assert.match(face.renderStatusPage(snap, Date.parse('2026-12-29T09:10:00Z')), /more than 2 hours old/);
});

test('점수·보증처럼 읽히는 말 없음', async () => {
  const { face } = await load();
  for (const h of [face.renderHome(snap), face.renderConnect(), face.renderOperators(), face.renderData(), face.renderStatusPage(snap)]) {
    assert.ok(!/\b(safe|trusted|certified|guarantee|secure)\b/i.test(h));
  }
});

test('핸들러: 캐시·HEAD·없는 종류, nc=1 은 캐시 없음, DB 가 멈춰도 200', async () => {
  const { face } = await load();
  process.env.LOWDOWN_SUPABASE_URL = 'https://db.test';
  process.env.LOWDOWN_SUPABASE_KEY = 'k';
  globalThis.fetch = (async () => new Response(JSON.stringify([snap]))) as typeof fetch;
  const a = await run(face.default, { kind: 'home' });
  assert.equal(a.code, 200);
  assert.match(a.headers['cache-control']!, /^public, max-age=0, s-maxage=\d+, stale-while-revalidate=300$/);
  assert.match(a.headers['link']!, /lowdown-data/);
  assert.equal((await run(face.default, { kind: 'home', nc: '1' })).headers['cache-control'], 'no-store');
  assert.equal((await run(face.default, { kind: 'data' }, 'HEAD')).sent, '');
  assert.equal((await run(face.default, { kind: 'x' })).code, 404);
  assert.equal((await run(face.default, { kind: 'home' }, 'POST')).code, 405);
  globalThis.fetch = (async () => { throw new Error('down'); }) as typeof fetch;
  const b = await run(face.default, { kind: 'home' });
  assert.equal(b.code, 200);
  assert.match(b.headers['cache-control']!, /s-maxage=60,/);
});

test('주소 연결: 예전 주소는 그대로, 새 주소는 두 갈래(nc=1·일반), 방문 기록 대상', () => {
  const v = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')) as { rewrites: Array<{ source: string; destination: string }> };
  const to = (s: string) => v.rewrites.filter((r) => r.source === s).map((r) => r.destination);
  assert.deepEqual(to('/'), ['/api/face?kind=home&nc=1', '/api/face?kind=home']);
  for (const k of ['connect', 'operators', 'data', 'status']) assert.deepEqual(to(`/${k}`), [`/api/face?kind=${k}&nc=1`, `/api/face?kind=${k}`]);
  for (const s of ['/servers', '/servers/:ns/:name', '/servers/:ns/:name/feed.xml', '/sitemap.xml', '/sitemaps/:file', '/check', '/search', '/agents', '/agents.json', '/status.json', '/llms.txt', '/openapi.json', '/menu.json', '/robots.txt', '/mcp', '/api/reputation/:ns/:name', '/api/find', '/privacy', '/terms']) {
    assert.ok(to(s).length > 0, s);
  }
  const mw = readFileSync(new URL('../middleware.ts', import.meta.url), 'utf8');
  for (const p of ['/connect', '/operators', '/data', '/status']) assert.ok(mw.includes(`"${p}"`), p);
  assert.ok(readFileSync(new URL('../public/fonts/schibsted-grotesk.woff2', import.meta.url)).length > 10_000);
});
