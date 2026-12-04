// IndexNow (2026-12-05): 사이트맵 읽기·호스트 거르기·날짜 조각·1만 개 나누기·요청 본문.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALWAYS, INDEXNOW_KEY, KEY_LOCATION, SLICES, accepted, batches, locs, pickForDay, requestBody, sameHost, sliceOf } from './indexnow-lib.ts';

test('locs: sitemap index·urlset 의 <loc>, &amp; 풀기', () => {
  const idx = '<sitemapindex><sitemap><loc>https://lowdown-proxy.vercel.app/sitemaps/pages.xml</loc></sitemap><sitemap><loc> https://lowdown-proxy.vercel.app/sitemaps/servers-1.xml </loc><lastmod>2026-12-04</lastmod></sitemap></sitemapindex>';
  assert.deepEqual(locs(idx), ['https://lowdown-proxy.vercel.app/sitemaps/pages.xml', 'https://lowdown-proxy.vercel.app/sitemaps/servers-1.xml']);
  assert.deepEqual(locs('<url><loc>https://x/a?b=1&amp;c=2</loc></url>'), ['https://x/a?b=1&c=2']);
});

test('sameHost: 이 호스트의 https 만, 중복 없이', () => {
  const r = sameHost([
    'https://lowdown-proxy.vercel.app/servers/a.b/c',
    'https://lowdown-proxy.vercel.app/servers/a.b/c',
    'http://lowdown-proxy.vercel.app/x',
    'https://lowdown.art2meta.com/servers/a.b/c',
    'not a url',
  ]);
  assert.deepEqual(r, ['https://lowdown-proxy.vercel.app/servers/a.b/c']);
});

test('조각: 같은 주소는 늘 같은 조각, 일곱 날이면 모든 주소가 한 번씩', () => {
  const urls = Array.from({ length: 700 }, (_, i) => `https://lowdown-proxy.vercel.app/servers/ns${i}/s`);
  assert.equal(sliceOf(urls[5]!), sliceOf(urls[5]!));
  const seen = new Map<string, number>();
  for (let d = 0; d < SLICES; d++) for (const u of pickForDay(urls, 20_000 + d)) seen.set(u, (seen.get(u) ?? 0) + 1);
  for (const u of urls) assert.equal(seen.get(u), 1, u);
  for (const a of ALWAYS) assert.equal(seen.get(a), SLICES, '홈·목록은 매일');
  const sizes = Array.from({ length: SLICES }, (_, d) => urls.filter((u) => sliceOf(u) === d).length);
  assert.ok(Math.min(...sizes) > 60 && Math.max(...sizes) < 140, `조각 크기가 고르다: ${sizes.join(',')}`);
});

test('1만 개씩 나누기, 요청 본문, 응답 코드', () => {
  assert.deepEqual(batches(Array.from({ length: 25_001 }, (_, i) => i)).map((b) => b.length), [10_000, 10_000, 5_001]);
  const b = requestBody(['https://lowdown-proxy.vercel.app/']);
  assert.deepEqual(b, { host: 'lowdown-proxy.vercel.app', key: INDEXNOW_KEY, keyLocation: KEY_LOCATION, urlList: ['https://lowdown-proxy.vercel.app/'] });
  assert.equal(KEY_LOCATION, `https://lowdown-proxy.vercel.app/${INDEXNOW_KEY}.txt`);
  assert.ok(/^[0-9a-f]{32}$/.test(INDEXNOW_KEY));
  assert.ok(accepted(200) && accepted(202));
  assert.ok(!accepted(403) && !accepted(422) && !accepted(429));
});
