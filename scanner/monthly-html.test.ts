import assert from 'node:assert/strict';
import { test } from 'node:test';
import { escapeHtml, inline, mdToHtml, monthlyDescription, renderMonthlyHtml } from './monthly-html-lib.ts';

const SAMPLE = [
  '# Lowdown Ecosystem Observation Report — 2026-11',
  '',
  "What MCP Registry servers declared and what Lowdown observed about them.",
  '',
  '> DRAFT: generated 2026-11-27 before the month closed.',
  '',
  '## 1. At a glance',
  '',
  '<!-- TODO: commentary -->',
  '',
  '- Remote MCP servers observed: 49,044 (49,040 probed)',
  '- Answered `tools/list` on their last observed day: 28,618',
  '',
  '| Observed | Servers | Coverage |',
  '| --- | --- | --- |',
  '| Fixed sample (daily) | 9,942 | median 27 of 27 days |',
  '',
  '_Basis: a blocked_url row counts. Reproducible from the public dataset: yes._',
  '',
  '- Public dataset (CC BY 4.0): https://github.com/PetShopBros/lowdown-data',
].join('\n');

test('제목·인용·목록·표·기울임·주석', () => {
  const h = mdToHtml(SAMPLE);
  assert.match(h, /<h1>Lowdown Ecosystem Observation Report — 2026-11<\/h1>/);
  assert.match(h, /<blockquote>DRAFT: generated 2026-11-27 before the month closed\.<\/blockquote>/);
  assert.match(h, /<h2>1\. At a glance<\/h2>/);
  assert.match(h, /<!-- TODO: commentary -->/);
  assert.match(h, /<li>Answered <code>tools\/list<\/code> on their last observed day: 28,618<\/li>/);
  assert.match(h, /<th>Observed<\/th><th class="num">Servers<\/th><th>Coverage<\/th>/);
  assert.match(h, /<td class="num">9,942<\/td><td>median 27 of 27 days<\/td>/);
  assert.match(h, /<p class="muted"><em>Basis: a blocked_url row counts\./);
  assert.match(h, /<a href="https:\/\/github\.com\/PetShopBros\/lowdown-data">https:\/\/github\.com\/PetShopBros\/lowdown-data<\/a>/);
});

test('해설 문단: 줄을 이어 한 문단, 굵게·링크', () => {
  const h = mdToHtml('Most servers **answered**.\nSee [the dataset](https://github.com/PetShopBros/lowdown-data).\n\nNext paragraph.');
  assert.match(h, /<p>Most servers <strong>answered<\/strong>\. See <a href="https:\/\/github\.com\/PetShopBros\/lowdown-data">the dataset<\/a>\.<\/p>\n<p>Next paragraph\.<\/p>/);
});

test('HTML 이스케이프: 본문·코드·링크 주소', () => {
  assert.equal(escapeHtml('<a href="x">&'), '&lt;a href=&quot;x&quot;&gt;&amp;');
  assert.doesNotMatch(mdToHtml('<script>alert(1)</script>'), /<script>/);
  assert.match(inline('`<b>`'), /<code>&lt;b&gt;<\/code>/);
  assert.doesNotMatch(inline('[x](javascript:alert(1))'), /href="javascript/);
});

test('완성 페이지: 제목, 설명, canonical, 다크 모드, 꼬리말', () => {
  const html = renderMonthlyHtml(SAMPLE, '2026-11');
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /<title>Lowdown Ecosystem Observation Report — 2026-11<\/title>/);
  assert.match(html, /<meta name="description" content="What MCP Registry servers declared/);
  assert.match(html, /<link rel="canonical" href="https:\/\/petshopbros\.github\.io\/lowdown-pages\/reports\/2026-11\.html">/);
  assert.match(html, /<a href="https:\/\/petshopbros\.github\.io\/lowdown-pages\/reports\/">All monthly reports<\/a>/);
  assert.match(html, /prefers-color-scheme:dark/);
  assert.match(html, /name="viewport"/);
  assert.throws(() => renderMonthlyHtml(SAMPLE, '2026-1'));
});

test('설명: In short 첫 줄(굵게 표시 제거), 없으면 첫 문단', () => {
  assert.equal(monthlyDescription('# T\n\nIntro.\n\n## In short\n\n- **42.7% of the servers** changed (1 of 2).\n- next'), '42.7% of the servers changed (1 of 2).');
  assert.equal(monthlyDescription(SAMPLE), 'What MCP Registry servers declared and what Lowdown observed about them.');
  assert.equal(monthlyDescription('# only a title'), null);
});
