import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chartBlock, chartData, renderChart, renderServerPage } from '../api/page.ts';

const NAME = 'com.example/bookshelf';
const d = (day: string, o: Record<string, unknown> = {}) => ({ day, reached_level: 2, http_status: 200, error_type: null, tool_count: 9, tools_changed: false, retry_reached_level: null, remotes: 1, ...o });
const card = (daily: unknown[], o: Record<string, unknown> = {}) => ({ scanner: { daily_30d: daily, missing_days: [], definition_changes: { events: [] }, ...o } });

test('30칸, 마지막 관찰일에서 끝난다. 점검일이 아닌 날과 빠진 점검을 구분한다', () => {
  const c = chartData(card([d('2026-12-20'), d('2026-12-25')], { missing_days: [{ day: '2026-12-24', reason: 'no_observation' }] }))!;
  assert.equal(c.cells.length, 30);
  assert.equal(c.to, '2026-12-25');
  assert.equal(c.from, '2026-11-26');
  const at = (k: string) => c.cells.find((x) => x.day === k)!.cell;
  assert.equal(at('2026-12-25'), 'answered');
  assert.equal(at('2026-12-24'), 'missing');
  assert.equal(at('2026-12-23'), 'none');
});

test('결과별 칸: 재시도로 응답하면 answered, 401·403 auth, 402 payment, 그 밖 other', () => {
  const c = chartData(card([
    d('2026-12-21', { reached_level: 0, http_status: 401, tool_count: null }),
    d('2026-12-22', { reached_level: 0, http_status: 402, tool_count: null }),
    d('2026-12-23', { reached_level: 0, http_status: null, error_type: 'timeout', tool_count: null }),
    d('2026-12-24', { reached_level: 0, http_status: 503, retry_reached_level: 2, tool_count: null }),
    d('2026-12-25', { reached_level: 0, http_status: 403, tool_count: null }),
  ]))!;
  assert.deepEqual(c.cells.slice(-5).map((x) => x.cell), ['auth', 'payment', 'other', 'answered', 'auth']);
  const svg = renderChart(NAME, c);
  assert.match(svg, /No tool list was read in this period/);
  assert.doesNotMatch(svg, /NaN|undefined|null/);
});

test('도구 정의 변경일만 표시(버전만 바뀐 날은 아님), 설명 줄은 나온 것만', () => {
  const j = card([d('2026-12-23'), d('2026-12-24', { tool_count: 22 }), d('2026-12-25', { tool_count: 22 })], {
    definition_changes: { events: [{ day: '2026-12-24', kinds: ['schema_changed'] }, { day: '2026-12-25', kinds: ['server_version_changed'] }] },
  });
  const c = chartData(j)!;
  assert.deepEqual(c.cells.filter((x) => x.changed).map((x) => x.day), ['2026-12-24']);
  const svg = renderChart(NAME, c);
  assert.match(svg, /answered on 3 of 3 check days; tool definitions changed on 1 day"/);
  assert.match(svg, />tool definitions changed</);
  assert.doesNotMatch(svg, />asked for payment</);
  assert.match(svg, /not scheduled/);
});

test('기록 없음: 그림은 나오고, 상태를 말하지 않는다', () => {
  for (const j of [null, {}, card([])]) assert.equal(chartData(j as any), null);
  const svg = renderChart(NAME, null);
  assert.ok(svg.startsWith('<svg '));
  assert.match(svg, /no daily check recorded/i);
  assert.equal(chartBlock(NAME, card([]) as any), '');
});

test('이름은 이스케이프, 긴 이름은 자른다. 판정 단어 없음', () => {
  const long = `com.${'a'.repeat(90)}/x<&"`;
  const svg = renderChart(long, chartData(card([d('2026-12-25', { tool_count: 0 })])));
  assert.doesNotMatch(svg, /x<&/);
  assert.match(svg, /…</);
  assert.doesNotMatch(svg.toLowerCase(), /safe|trusted|certified|verified|secure|uptime/);
});

test('서버 페이지에 그림을 직접 심고 외부 이미지로 부르지 않는다', () => {
  const j = { message: 'm', status: { state: 'answered', latest_check: '2026-12-25', stale: false, checks_30d: {} }, ...card([d('2026-12-25')]) };
  const html = renderServerPage(NAME, j)!.html;
  assert.match(html, /<section id="chart">.*<svg /s);
  assert.doesNotMatch(html, /<img[^>]+chart\.svg/);
  assert.ok(html.includes('https://lowdown.art2meta.com/servers/com.example/bookshelf/chart.svg'));
});

test('주소: chart.svg 규칙이 서버 페이지 규칙보다 앞에 있다', () => {
  const v = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')) as { rewrites: Array<{ source: string }> };
  const s = v.rewrites.map((r) => r.source);
  assert.ok(s.indexOf('/servers/:ns/:name/chart.svg') >= 0);
  assert.ok(s.indexOf('/servers/:ns/:name/chart.svg') < s.indexOf('/servers/:ns/:name'));
});

test('변경이 5건을 넘어도 전부 표시: changed_on 이 있으면 그것, 없으면(예전 카드) events 와 tools_changed 를 합친다', () => {
  const days = ['2026-12-12', '2026-12-18', '2026-12-19', '2026-12-23', '2026-12-24', '2026-12-25'];
  const daily = Array.from({ length: 20 }, (_, i) => `2026-12-${String(i + 6).padStart(2, '0')}`).map((x) => d(x, { tools_changed: days.includes(x) }));
  const events = days.slice(1).map((day) => ({ day, kinds: ['schema_changed'] }));
  for (const dc of [{ events, changed_on: days }, { events }]) {
    const c = chartData(card(daily, { definition_changes: dc }))!;
    assert.deepEqual(c.cells.filter((x) => x.changed).map((x) => x.day), days);
  }
});
