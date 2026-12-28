import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex, indexChartSvg, indexSection, newIndexState, parseChartComment, tablePoints, trackIndex, type IndexObs } from './mcp-index-lib.ts';
import { mdToHtml } from './monthly-html-lib.ts';

const at = (i: number) => new Date(Date.parse('2026-11-06T00:00:00Z') + i * 86_400_000).toISOString().slice(0, 10);
const row = (id: string, day: string, level: number, more: Partial<IndexObs> = {}): IndexObs => ({
  target_id: id, observed_at: `${day}T01:20:00Z`, source: 'scanner', reached_level: level, error_type: null, remote_url: `https://${id}.example/mcp`, tool_set_hash: 'h', ...more,
});
const reg = (name: string, first_day: string, baseline = false) => ({ name, first_day, baseline, removed_day: null });

function run(days: number, rowsOf: (i: number, day: string) => IndexObs[], registry = [reg('a', '2026-10-19', true)]) {
  const s = newIndexState();
  for (let i = 0; i < days; i++) trackIndex(s, rowsOf(i, at(i)));
  return buildIndex(s, registry, '2027-01-01');
}

test('mcp index: 기준일이 100 이고, 응답 서버 수에 비례한다', () => {
  const ix = run(10, (i, d) => ['a', 'b', ...(i >= 8 ? ['c'] : [])].map((id) => row(id, d, 2)))!;
  assert.deepEqual(ix.points.map((p) => [p.day, p.value]), [['2026-11-13', 100], ['2026-11-14', 150], ['2026-11-15', 150]]);
  assert.equal(ix.base_answering, 2);
});

test('mcp index: 3일 안의 마지막 점검만 센다. 같은 날 다시 물어 응답하면 응답, 자격 증명 요구·시간 초과는 아님', () => {
  const ix = run(9, (i, d) => [
    row('a', d, 2), row('b', d, 0, { retry_level: '2' }), row('c', d, 1), row('d', d, i === 8 ? 0 : 2),
    row('x', d, 2, { error_type: 'blocked_url' }),
  ])!;
  assert.deepEqual(ix.points.map((p) => p.answering), [3, 2]);
});

test('mcp index: 스캔이 덜 끝난 날은 값을 내지 않는다', () => {
  const many = Array.from({ length: 300 }, (_, k) => `s${k}`);
  // 11/14~11/16 사흘 동안 일부만 봤다 → 3일 창에서 빠지는 11/16 은 제외, 다 본 11/17 부터 다시
  const ix = run(12, (i, d) => (i >= 8 && i <= 10 ? many.slice(0, 200) : many).map((id) => row(id, d, 2)))!;
  assert.deepEqual(ix.left_out, ['2026-11-16']);
  assert.equal(ix.points.at(-1)!.value, 100);
});

test('mcp index: 매일 점검(12/24~)부터는 그날 본 서버가 90% 미만이면 제외', () => {
  const many = Array.from({ length: 100 }, (_, k) => `s${k}`);
  const ix = run(51, (i, d) => (d === '2026-12-25' || d === '2026-12-10' ? many.slice(0, 80) : many).map((id) => row(id, d, 2)))!;
  assert.deepEqual(ix.left_out, ['2026-12-25']);
});

test('mcp index: 기준일이 없거나 덜 끝났으면 null, 시간 순서가 아니면 멈춘다', () => {
  assert.equal(run(5, (_i, d) => [row('a', d, 2)]), null);
  const s = newIndexState();
  trackIndex(s, [row('a', '2026-11-10', 2)]);
  assert.throws(() => trackIndex(s, [row('a', '2026-11-09', 2)]), /time order/);
});

test('mcp index: 변경 비율은 고정 표본에서 전날과 비교, 새 항목은 7일 합(기준 항목 제외)', () => {
  const ix = run(8, (i, d) => [
    row('a', d, 2, { tool_set_hash: i === 7 ? 'new' : 'h' }), row('b', d, 2),
    row('r', d, 2, { source: 'scanner_rotating', tool_set_hash: String(i) }),
  ], [reg('a', '2026-10-19', true), reg('n1', '2026-11-13'), reg('n2', '2026-11-07'), reg('n3', '2026-11-06')])!;
  assert.equal(ix.points[0]!.changed_share_7d, 1 / 14);
  assert.equal(ix.points[0]!.new_7d, 2);
});

test('mcp index: 보고서 절과 그래프 — 주석 한 줄이 SVG 로, 모양이 틀리면 주석 그대로', () => {
  const ix = run(40, (i, d) => Array.from({ length: 10 + i }, (_, k) => row(`s${k}`, d, 2)))!;
  const md = indexSection(ix).join('\n');
  assert.match(md, /^## Lowdown MCP Index\n\n\*\*\d+\.\d\*\* on 2026-12-15 \(2026-11-13 = 100\)/);
  assert.equal(tablePoints(ix)[0]!.day, '2026-11-13');
  assert.equal(tablePoints(ix).at(-1)!.day, '2026-12-15');
  const html = mdToHtml(md);
  assert.match(html, /<svg [^>]*role="img"/);
  assert.doesNotMatch(html, /<!--/);
  assert.match(mdToHtml('<!-- chart:mcp-index 2026-11-13=100"><script> -->'), /^<!--/);
  assert.equal(parseChartComment(' TODO '), null);
  assert.equal(indexChartSvg([{ day: '2026-11-13', value: 100 }]), '');
});
