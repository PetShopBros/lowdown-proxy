// IndexNow (2026-12-05): 사이트맵 읽기·호스트 거르기·변경분 고르기·1만 개 나누기·요청 본문.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALWAYS, INDEXNOW_KEY, KEY_LOCATION, accepted, batches, changedOn, entries, locs, requestBody, sameHost, utcDay } from './indexnow-lib.ts';

test('locs: sitemap index·urlset 의 <loc>, &amp; 풀기', () => {
  const idx = '<sitemapindex><sitemap><loc>https://lowdown-proxy.vercel.app/sitemaps/pages.xml</loc></sitemap><sitemap><loc> https://lowdown-proxy.vercel.app/sitemaps/servers-1.xml </loc><lastmod>2026-12-04</lastmod></sitemap></sitemapindex>';
  assert.deepEqual(locs(idx), ['https://lowdown-proxy.vercel.app/sitemaps/pages.xml', 'https://lowdown-proxy.vercel.app/sitemaps/servers-1.xml']);
  assert.deepEqual(locs('<url><loc>https://x/a?b=1&amp;c=2</loc></url>'), ['https://x/a?b=1&c=2']);
});

test('entries: url 마다 lastmod 날짜(없으면 null, 시각이 붙어도 날짜만)', () => {
  const xml = '<urlset><url><loc>https://lowdown-proxy.vercel.app/servers/a.b/c</loc><lastmod>2026-12-04</lastmod></url>'
    + '<url><loc>https://lowdown-proxy.vercel.app/servers/d.e/f</loc></url>'
    + '<url><loc>https://lowdown-proxy.vercel.app/servers/g.h/i</loc><lastmod>2026-12-03T10:00:00Z</lastmod></url></urlset>';
  assert.deepEqual(entries(xml), [
    { loc: 'https://lowdown-proxy.vercel.app/servers/a.b/c', lastmod: '2026-12-04' },
    { loc: 'https://lowdown-proxy.vercel.app/servers/d.e/f', lastmod: null },
    { loc: 'https://lowdown-proxy.vercel.app/servers/g.h/i', lastmod: '2026-12-03' },
  ]);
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

test('changedOn: 그날 lastmod 인 페이지만 + 홈·목록 (다른 날·lastmod 없음은 빼고, 고정 페이지는 한 번)', () => {
  const S = 'https://lowdown-proxy.vercel.app';
  const list = [
    { loc: `${S}/servers/a.b/c`, lastmod: '2026-12-04' },
    { loc: `${S}/servers/d.e/f`, lastmod: '2026-12-03' },
    { loc: `${S}/servers/g.h/i`, lastmod: null },
    { loc: `${S}/servers/j.k/l`, lastmod: '2026-12-04' },
    { loc: `${S}/servers`, lastmod: '2026-12-04' },
  ];
  assert.deepEqual(changedOn(list, '2026-12-04'), [...ALWAYS, `${S}/servers/a.b/c`, `${S}/servers/j.k/l`]);
  assert.deepEqual(changedOn(list, '2026-11-01'), ALWAYS);
  assert.equal(utcDay(Date.parse('2026-12-05T04:23:00Z'), 1), '2026-12-04');
  assert.equal(utcDay(Date.parse('2026-12-05T00:00:00Z'), 1), '2026-12-04');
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
