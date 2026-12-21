import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildMonthly, newState, parseMonth, renderMonthly } from './monthly-lib.ts';
import type { CountsInput } from './monthly-lib.ts';
import { accountOf, buildStructure, concentration, fetchRegistryRows, growth, newSurvival, presentAt, survival, trackSurvival } from './structure-lib.ts';
import type { RegistryRow, SurvivalObs } from './structure-lib.ts';

const reg = (name: string, first_day: string, over: Partial<RegistryRow> = {}): RegistryRow => ({ name, first_day, baseline: false, removed_day: null, ...over });
const obs = (name: string, day: string, level: number, over: Partial<SurvivalObs> = {}): SurvivalObs => ({ target_id: `mcp:${name}`, observed_at: `${day}T01:20:00Z`, reached_level: level, error_type: null, ...over });

describe('계정과 쏠림', () => {
  test('계정은 앞부분, 대소문자 무시', () => {
    assert.equal(accountOf('io.github.PetShopBros/lowdown-proxy'), 'io.github.petshopbros');
    assert.equal(accountOf('noslash'), 'noslash');
  });
  test('상위 10개·상위 1%·하나뿐인 계정', () => {
    const names = [...Array.from({ length: 50 }, (_, i) => `big/${i}`), ...Array.from({ length: 199 }, (_, i) => `a${i}/x`)];
    assert.deepEqual(concentration(names), { entries: 249, accounts: 200, top10_entries: 59, top1pct_accounts: 2, top1pct_entries: 51, single_accounts: 199 });
    assert.deepEqual(concentration([]), { entries: 0, accounts: 0, top10_entries: 0, top1pct_accounts: 0, top1pct_entries: 0, single_accounts: 0 });
  });
});

describe('월초·월말과 새 항목', () => {
  const rows = [
    reg('a/1', '2026-10-19', { baseline: true }),
    reg('gone/1', '2026-10-19', { baseline: true, removed_day: '2026-12-05' }),
    reg('early/1', '2026-11-01', { removed_day: '2026-11-20' }),
    reg('A/2', '2026-12-01'),
    reg('new/1', '2026-12-31'),
    reg('new/2', '2026-12-10', { removed_day: '2026-12-11' }),
    reg('early/2', '2026-12-03'),
    reg('next/1', '2027-01-01'),
  ];
  test('그 시점에 있던 것만', () => {
    assert.deepEqual(presentAt(rows, '2026-12-01'), ['a/1', 'gone/1']);
    assert.deepEqual(presentAt(rows, '2027-01-01'), ['a/1', 'A/2', 'new/1', 'early/2']);
  });
  test('새 계정은 빠진 항목까지 포함해 기록이 없던 계정', () => {
    assert.deepEqual(growth(rows, '2026-12-01', '2027-01-01'), { new_entries: 4, accounts: 3, new_accounts: 1, from_existing: 2 });
  });
  test('기록 시작 때 있던 항목은 새 항목이 아니다', () => {
    assert.equal(growth(rows, '2026-10-01', '2026-11-01').new_entries, 0);
  });
});

describe('한 달 뒤', () => {
  test('등록일 범위는 달마다 이어지고 겹치지 않는다, 기록 시작 전으로 가지 않는다', () => {
    const d = newSurvival([], '2026-12-01', '2027-01-01');
    const j = newSurvival([], '2027-01-01', '2027-02-01');
    assert.deepEqual([d.from, d.to, j.from], ['2026-10-28', '2026-11-27', '2026-11-28']);
    assert.equal(newSurvival([], '2026-11-01', '2026-12-01').from, '2026-10-20');
  });
  test('구간과 분류', () => {
    const D = '2026-11-01'; // 28일째 = 11/29, 34일째 = 12/05
    const rows = ['keep', 'flap', 'auth', 'late', 'gone', 'lost', 'never', 'blocked'].map((x) => reg(`a/${x}`, D, x === 'gone' ? { removed_day: '2026-12-05' } : {}));
    rows.push(reg('a/base', D, { baseline: true }), reg('a/kept2', D, { removed_day: '2026-12-06' }));
    const s = newSurvival(rows, '2026-12-01', '2027-01-01');
    trackSurvival(s, [
      obs('a/keep', '2026-11-07', 2), obs('a/keep', '2026-12-05', 2), obs('a/keep', '2026-12-05', 0), // 같은 날 여러 주소: 높은 쪽
      obs('a/flap', '2026-11-02', 2), obs('a/flap', '2026-12-03', 0), obs('a/flap', '2026-11-29', 2), // 순서가 섞여도 같다
      obs('a/auth', '2026-11-03', 0), obs('a/auth', '2026-11-05', 2), obs('a/auth', '2026-12-01', 2), // 첫 관찰 날 응답 안 함
      obs('a/late', '2026-11-08', 2), obs('a/late', '2026-12-01', 2), // 7일째 첫 관찰 → 제외
      obs('a/gone', '2026-11-02', 2), obs('a/gone', '2026-11-30', 2),
      obs('a/lost', '2026-11-02', 2), obs('a/lost', '2026-11-28', 2), obs('a/lost', '2026-12-06', 2), // 구간 밖(27일·35일)
      obs('a/blocked', '2026-11-02', 2), obs('a/blocked', '2026-12-01', 0, { error_type: 'blocked_url' }),
      obs('a/kept2', '2026-11-02', 2), obs('a/kept2', '2026-12-01', 1),
      obs('a/base', '2026-11-02', 2), obs('a/unknown', '2026-11-02', 2),
    ]);
    const v = survival(s);
    assert.deepEqual(v, { from: '2026-10-28', to: '2026-11-27', observed_first: 7, answered_first: 6, still_any: 2, still_last: 1, not_answering: 1, removed: 1, not_observed: 2 });
    assert.equal(v.still_any + v.not_answering + v.removed + v.not_observed, v.answered_first);
  });
});

test('보고서: 이름이 새지 않고, 절 번호는 그대로, 없으면 소절을 싣지 않는다', () => {
  const range = parseMonth('2026-12');
  const rows = [reg('io.github.secretacct/secretsrv', '2026-11-01'), reg('b/1', '2026-12-02')];
  const s = newSurvival(rows, range.startDay, range.endDay);
  trackSurvival(s, [obs('io.github.secretacct/secretsrv', '2026-11-01', 2), obs('io.github.secretacct/secretsrv', '2026-12-01', 2)]);
  const counts: CountsInput = {
    registry_changes: {}, registry_active: 2, registry_with_remotes: 1, npm_changes: {}, npm_state: { found: 0, not_found: 0, deprecated: 0 },
    pypi_changes: {}, pypi_state: { found: 0, not_found: 0, archived: 0, quarantined: 0, deprecated: 0 }, notable: {}, sandbox: { versions: 0, npm: 0, pypi: 0, done: 0, ok: 0 },
  };
  const make = (withIt: boolean) =>
    buildMonthly(newState(), new Map(), counts, range, { version: 'v', size: 0, from: '2026-10-07' }, new Date('2027-01-02T00:00:00Z'), withIt ? buildStructure(rows, s, range.startDay, range.endDay) : null);
  const d = make(true);
  const md = renderMonthly(d);
  assert.ok(!/secretacct|secretsrv/.test(md + JSON.stringify(d)));
  assert.match(md, /\| Entries \| 1 \| 2 \|/);
  assert.match(md, /\| Answered at least once \| 1 \| 100\.0% \|/);
  assert.match(md, /from 2026-10-28 to 2026-11-27/);
  const heads = (x: string) => x.split('\n').filter((l) => l.startsWith('## '));
  const without = renderMonthly(make(false));
  assert.deepEqual(heads(md), heads(without));
  assert.ok(!without.includes('Structure of the Registry'));
});

test('registry_state 읽기: 빠진 항목도 읽고 페이지를 넘긴다, 오류는 멈춘다', async () => {
  const all = ['B/1', 'a/1', 'c/1'].map((name, i) => ({ name, first_seen_at: '2026-11-01T01:00:00+00:00', baseline: i === 0, removed_at: i === 1 ? '2026-11-09T01:00:00+00:00' : null }));
  const urls: string[] = [];
  const fetchImpl = (async (u: string) => {
    urls.push(u);
    const after = new URL(u).searchParams.get('name');
    const from = after ? all.findIndex((x) => `gt.${x.name}` === after) + 1 : 0;
    return new Response(JSON.stringify(all.slice(from, from + 2)));
  }) as unknown as typeof fetch;
  const rows = await fetchRegistryRows({ url: 'https://x.test', key: 'k' }, { fetchImpl, pageSize: 2 });
  assert.deepEqual(rows.map((r) => [r.name, r.first_day, r.baseline, r.removed_day]), [['B/1', '2026-11-01', true, null], ['a/1', '2026-11-01', false, '2026-11-09'], ['c/1', '2026-11-01', false, null]]);
  assert.equal(urls.length, 2);
  assert.ok(urls.every((u) => !u.includes('removed_at=is.null')));
  await assert.rejects(fetchRegistryRows({ url: 'https://x.test', key: 'k' }, { fetchImpl: (async () => new Response('x', { status: 500 })) as unknown as typeof fetch }), /HTTP 500/);
});
