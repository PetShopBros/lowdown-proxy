import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildMonthly, newState, parseMonth, renderMonthly } from './monthly-lib.ts';
import type { CountsInput } from './monthly-lib.ts';
import { classify, classifyAll, commonTools, fetchPurposeInput, PURPOSES, stripBoilerplate, summarizePurposes } from './purpose-lib.ts';
import type { PurposeRow } from './purpose-lib.ts';
import { PURPOSE_WORDS } from './purpose-words.ts';

const row = (name: string, over: Partial<PurposeRow> = {}): PurposeRow => ({ name, desc_hash: name, first_day: '2026-11-01', baseline: false, ...over });

describe('단어표', () => {
  test('소문자 낱말과 _ 묶음만, 한 분야 안에서 겹치지 않는다', () => {
    for (const p of PURPOSES) {
      const all = Object.values(PURPOSE_WORDS[p]).flatMap((x) => x.split(/\s+/).filter(Boolean));
      assert.ok(all.every((w) => /^[a-z0-9]+(_[a-z0-9]+)*$/.test(w)), p);
      assert.equal(new Set(all).size, all.length, p);
    }
    assert.equal(PURPOSES.length, 32);
  });
});

describe('분류', () => {
  const cases: Array<[string, string, string[]]> = [
    ['google-ads', 'Read and change Google Ads campaigns, keywords and budgets.', ['marketing']],
    ['mcp', 'Real estate underwriting for rentals', ['real_estate']], // 두 낱말 묶음
    ['mcp-quickbooks', 'QuickBooks Online MCP server for invoices', ['finance']], // 대문자가 섞인 이름도 한 낱말로
    ['kubeview', 'Read-only Model Context Protocol MCP server for Kubernetes clusters', ['developer_tools']],
    ['tides', 'Tide times for AI agents and LLMs', []], // 상투 문구는 AI 분야가 아니다
    ['me-qr', 'Greeting cards for Claude, ChatGPT and Cursor', []],
    ['elh-agent-tools', 'Convert Chinese characters. Pay via x402.', []], // 결제 방법은 주제가 아니다
    ['bras', 'Cross-brand sizes, in stock now', []],
    ['paint', 'Custom paint by number help', []], // custom 은 통관이 아니다
    ['x', 'Social network for AI agents', ['agent_network']],
    ['y', 'One memory for AI agents', ['ai_agents']],
    ['shop-safety', 'Analysis of shop safety in the woodworking lane', []],
    ['empty', '', []],
  ];
  for (const [slug, body, want] of cases) test(`${slug}: ${body || '(없음)'}`, () => assert.deepEqual(classify(slug, body), want));

  test('약한 단어만으로는 분류하지 않는다', () => {
    assert.deepEqual(classify('m', 'price, product and store'), []);
  });
  test('소개문이 없으면 이름과 도구 이름으로', () => {
    assert.deepEqual(classify('postgres-mcp', null), ['databases']);
    assert.deepEqual(classify('m', null, ['get_weather', 'get_forecast']), ['maps_weather']);
    assert.deepEqual(classify('m', null, ['get_weather', 'a', 'b', 'c', 'd']), []); // 다섯 중 하나
  });
  test('상투 문구: 낱말 안쪽은 건드리지 않는다(강세 글자 포함)', () => {
    assert.equal(stripBoilerplate('platform for agents').replace(/\s+/g, ' ').trim(), 'platform .');
    assert.equal(stripBoilerplate('éfor agents'), 'éfor agents');
  });
});

test('여러 서버에 똑같이 붙는 도구는 분야 근거에서 뺀다', () => {
  const names = ['a/1', 'a/2', 'a/3', 'a/4', 'a/5', 'b/1'];
  const tools = new Map(names.map((x) => [x, ['get_weather', `own_${x.slice(2)}`]]));
  assert.deepEqual([...commonTools(names, tools)].map(([k, v]) => [k, [...v]]), [['a', ['get_weather']]]);
  const got = classifyAll(names.map((x) => row(x)), new Map(), tools);
  assert.deepEqual(got.get('a/1'), []);
  assert.deepEqual(got.get('b/1'), ['maps_weather']);
});

const COUNTS: CountsInput = {
  registry_changes: {}, registry_active: 0, registry_with_remotes: 0, npm_changes: {}, npm_state: { found: 0, not_found: 0, deprecated: 0 },
  pypi_changes: {}, pypi_state: { found: 0, not_found: 0, archived: 0, quarantined: 0, deprecated: 0 }, notable: {}, sandbox: { versions: 0, npm: 0, pypi: 0, done: 0, ok: 0 },
};

test('집계와 표: 이름·소개문이 새지 않고, 적게 본 분야는 비율을 싣지 않는다', () => {
  const rows = [
    ...Array.from({ length: 100 }, (_, i) => row(`acct${i % 40}/s${i}`, { desc_hash: 'w', first_day: i < 10 ? '2026-12-05' : '2026-11-01' })),
    row('Acct1/pdf', { desc_hash: 'p', first_day: '2026-12-31', baseline: true }),
    row('secretacct/secretsrv', { desc_hash: 'gone' }),
    row('late/x', { desc_hash: null, first_day: '2027-01-01' }),
  ];
  const texts = new Map([['w', 'Weather secretword'], ['p', 'PDF documents for a restaurant']]);
  const last = (name: string) => {
    const m = /\/s(\d+)$/.exec(name);
    if (!m) return name === 'Acct1/pdf' ? { level: 2, http: '200' } : null;
    const i = Number(m[1]);
    return i < 60 ? { level: 2, http: '200' } : i < 90 ? { level: 0, http: '401' } : { level: 0, http: '404' };
  };
  const x = summarizePurposes('t', rows, texts, classifyAll(rows, texts, new Map()), last, '2026-12-01', '2027-01-01');
  assert.deepEqual(x.by_purpose.maps_weather, { servers: 100, accounts: 40, new_entries: 10, checked: 100, answered: 60, auth: 30 });
  assert.deepEqual(x.by_purpose.documents, { servers: 1, accounts: 1, new_entries: 0, checked: 1, answered: 1, auth: 0 });
  assert.deepEqual([x.entries, x.classified, x.multiple, x.without_text, x.none.servers, x.all.accounts], [103, 101, 1, 2, 2, 42]);
  assert.equal(x.classified + x.none.servers, x.entries);

  const range = parseMonth('2026-12');
  const make = (withIt: boolean) => buildMonthly(newState(), new Map(), COUNTS, range, { version: 'v', size: 0, from: '2026-10-07' }, new Date('2027-01-02T00:00:00Z'), null, withIt ? x : null);
  const md = renderMonthly(make(true));
  assert.match(md, /\| Maps and weather \| 100 \| 40 \| 10 \| 100 \| 60\.0% \| 30\.0% \|/);
  assert.match(md, /\| Documents and signatures \| 1 \| 1 \| 0 \| 1 \| – \| – \|/);
  assert.match(md, /Of 103 active entries, 101 \(98\.1%\)/);
  assert.ok(!/secret/.test(md + JSON.stringify(make(true))));
  const heads = (t: string) => t.split('\n').filter((l) => l.startsWith('## '));
  assert.deepEqual(heads(md), heads(renderMonthly(make(false))));
  assert.ok(!renderMonthly(make(false)).includes('What MCP servers are for'));
});

test('DB 읽기: 활성 항목만 묻고 페이지를 넘긴다, 오류와 빈 소개문은 멈춘다', async () => {
  const data: Record<string, Array<Record<string, unknown>>> = {
    registry_state: ['B/1', 'a/1', 'c/1'].map((name) => ({ name, desc_hash: 'h1', first_seen_at: '2026-12-02T01:00:00+00:00', baseline: false })),
    registry_descriptions: [{ desc_hash: 'h1', body: 'Weather' }],
    server_cards: [{ target_id: 'mcp:a/1', tool_names: ['t'] }, { target_id: 'npm:x', tool_names: ['t'] }],
  };
  const urls: URL[] = [];
  const serve = (d: typeof data) =>
    (async (u: string) => {
      const url = new URL(u);
      urls.push(url);
      const table = url.pathname.split('/').pop()!;
      const key = url.searchParams.get('order')!.replace('.asc', '');
      const after = url.searchParams.get(key);
      const from = after ? d[table]!.findIndex((x) => `gt.${String(x[key])}` === after) + 1 : 0;
      return new Response(JSON.stringify(d[table]!.slice(from, from + 2)));
    }) as unknown as typeof fetch;
  const cfg = { url: 'https://x.test', key: 'k' };
  const got = await fetchPurposeInput(cfg, { fetchImpl: serve(data), pageSize: 2 });
  assert.deepEqual(got.rows.map((r) => r.name), ['B/1', 'a/1', 'c/1']);
  assert.deepEqual([...got.tools], [['a/1', ['t']]]);
  const reg = urls.filter((u) => u.pathname.endsWith('registry_state'));
  assert.equal(reg.length, 2);
  assert.ok(reg.every((u) => u.searchParams.get('status') === 'eq.active' && u.searchParams.get('removed_at') === 'is.null'));
  await assert.rejects(fetchPurposeInput(cfg, { fetchImpl: serve({ ...data, registry_descriptions: [] }) }), /no text/);
  await assert.rejects(fetchPurposeInput(cfg, { fetchImpl: (async () => new Response('x', { status: 500 })) as unknown as typeof fetch }), /HTTP 500/);
});
