import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { buildRingNotable, fetchRingLatestDay, insertRingNotable, RING_SOURCES, ringSince } from './notable-ring-lib.ts';
import { RULE_IDS } from './notable-lib.ts';
import { fetchObservations, type ObsIn } from './notable-tools-lib.ts';

const h = (c: string) => c.repeat(64);
const [A, B, C, N1, N2] = [h('a'), h('b'), h('c'), h('1'), h('2')];
type Def = [string, string, string | null, string | null, number | null];

const obsOn = (day: string, [sh, dh, nh, ver, cnt]: Def, target = 'mcp:io.github.Acme/tool', remote = 'https://x.example/mcp'): ObsIn => ({
  target_id: target, observed_at: `${day}T01:20:00Z`, remote_url: remote, schema_hash: sh, desc_hash: dh, names_hash: nh, server_version: ver, tool_count: cnt === null ? null : String(cnt),
});
/** 12-01 부터 n일 뒤 */
const d = (n: number) => new Date(Date.UTC(2026, 11, 1 + n)).toISOString().slice(0, 10);
const at = (list: Array<[number, Def]>, target?: string, remote?: string) => list.map(([n, def]) => obsOn(d(n), def, target, remote));
const base: Def = [A, A, N1, '1.0.0', 5];
const changed: Def = [B, A, N1, '1.0.0', 5];
const rules = (obs: ObsIn[]) => buildRingNotable(obs).rows.map((r) => r.rule_id);

describe('레이다 순환 확대 — S 규칙', () => {
  test('S2: 사흘 간격 비교 3번(9일) 그대로 뒤 버전 변경 없이 바뀌고 유지되면 기록', () => {
    const { rows } = buildRingNotable(at([[0, base], [3, base], [6, base], [9, base], [12, changed], [15, changed]]));
    assert.deepEqual(rows, [{
      day: d(12), rule_id: 'S2_ring_changed_same_server_version', rule_version: 1, subject: 'io.github.Acme/tool', group_key: 'ns:io.github.acme',
      evidence: {
        server: 'io.github.Acme/tool', kinds: ['schema'], tool_count: { from: 5, to: 5 }, server_version: '1.0.0',
        unchanged_comparisons_before: 3, unchanged_days_before: 9, compared_with: d(9), confirmed_on: d(15), remotes_changed: 1,
      },
    }]);
    const text = JSON.stringify(rows);
    assert.equal(text.includes(A) || text.includes(B) || text.includes('x.example'), false, '해시·원격 주소는 내보내지 않는다');
  });

  test('S1: 버전이 바뀌었거나 모르면', () => {
    const v2: Def = [B, A, N1, '1.1.0', 5];
    assert.deepEqual(rules(at([[0, base], [3, base], [6, base], [9, base], [12, v2], [15, v2]])), ['S1_ring_first_change_after_stable']);
    const u0: Def = [A, A, N1, null, 5];
    const u1: Def = [B, A, N1, null, 5];
    assert.deepEqual(rules(at([[0, u0], [3, u0], [6, u0], [9, u0], [12, u1], [15, u1]])), ['S1_ring_first_change_after_stable']);
  });

  test('안정 조건은 비교 수와 날짜 수를 둘 다 본다', () => {
    assert.deepEqual(rules(at([[0, base], [3, base], [6, base], [9, changed], [12, changed]])), [], '비교 2번');
    // 조회돼 매일 보는 서버: 비교는 8번이어도 8일뿐이면 아직 아니다, 9일이면 기록
    const daily = (k: number) => at([...Array.from({ length: k + 1 }, (_, i): [number, Def] => [i, base]), [k + 1, changed], [k + 2, changed]]);
    assert.deepEqual(rules(daily(8)), []);
    assert.deepEqual(rules(daily(9)), ['S2_ring_changed_same_server_version']);
  });

  test('확인 조건: 다음 관찰이 없거나, 되돌아가거나, 또 바뀌면 기록하지 않는다', () => {
    const quiet: Array<[number, Def]> = [[0, base], [3, base], [6, base], [9, base], [12, changed]];
    assert.deepEqual(rules(at(quiet)), []);
    assert.deepEqual(rules(at([...quiet, [15, base]])), []);
    assert.deepEqual(rules(at([...quiet, [15, [C, A, N1, '1.0.0', 5]]])), []);
  });

  test('직전 관찰과 간격 6일까지만 (순환 한 번 빠짐)', () => {
    assert.equal(rules(at([[0, base], [3, base], [6, base], [9, base], [15, changed], [18, changed]])).length, 1);
    assert.equal(rules(at([[0, base], [3, base], [6, base], [9, base], [18, changed], [21, changed]])).length, 0);
  });

  test('S3: 이름이 바뀌고 도구 수가 줄면 안정 조건 없이', () => {
    const less: Def = [B, B, N2, '1.0.0', 3];
    const more: Def = [B, B, N2, '1.0.0', 9];
    assert.deepEqual(rules(at([[0, base], [3, less], [6, less]])), ['S3_ring_tool_removed']);
    assert.deepEqual(rules(at([[0, base], [3, more], [6, more]])), []);
    assert.deepEqual(rules(at([[0, base], [3, base], [6, base], [9, base], [12, less], [15, less]])), ['S2_ring_changed_same_server_version', 'S3_ring_tool_removed']);
  });

  test('원격이 여럿이면 서버 한 행, 2026-11-21 이전 변경은 내지 않는다', () => {
    const s: Array<[number, Def]> = [[0, base], [3, base], [6, base], [9, base], [12, changed], [15, changed]];
    const two = [...at(s, 'mcp:a.b/c', 'https://1.example/'), ...at(s, 'mcp:a.b/c', 'https://2.example/')];
    const { rows } = buildRingNotable(two);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.evidence.remotes_changed, 2);
    assert.deepEqual(rules(at(s.map(([n, def]): [number, Def] => [n - 23, def]))), [], `${d(-11)} 변경`);
    assert.equal(rules(at(s.map(([n, def]): [number, Def] => [n - 22, def]))).length, 1, `${d(-10)} 변경`);
  });

  test('읽기 시작일: 첫 실행은 순환 첫날, 평소 30일, 오래 멈췄으면 마지막 기록일 - 20일', () => {
    const now = new Date('2027-02-01T03:00:00Z');
    assert.equal(ringSince(null, now), '2026-11-09');
    assert.equal(ringSince('2027-01-29', now), '2027-01-02');
    assert.equal(ringSince('2027-01-05', now), '2026-12-16');
    assert.equal(ringSince('2026-11-25', now), '2026-11-09');
  });

  test('읽기 source 는 순환·조회 대상만, 기본값(R 규칙)은 고정 표본 그대로', async () => {
    const urls: URL[] = [];
    const fetchImpl = (async (u: string) => {
      urls.push(new URL(u));
      return new Response('[]', { status: 200 });
    }) as unknown as typeof fetch;
    const cfg = { url: 'https://db.example', key: 'sb_secret' };
    await fetchObservations(cfg, '2026-12-01T00:00:00Z', { fetchImpl }, RING_SOURCES);
    await fetchObservations(cfg, '2026-12-01T00:00:00Z', { fetchImpl });
    assert.deepEqual(urls.map((u) => u.searchParams.get('source')), ['in.(scanner_rotating,scanner_requested)', 'eq.scanner']);
  });

  test('DB: 비공개 표에만 쓰고, 중복은 건너뛰며, 읽기 실패는 오류', async () => {
    const cfg = { url: 'https://db.example', key: 'sb_secret' };
    const { rows } = buildRingNotable(at([[0, base], [3, base], [6, base], [9, base], [12, changed], [15, changed]]));
    let path = '';
    let prefer = '';
    const post = (async (u: string, init: RequestInit) => {
      path = new URL(u).pathname;
      prefer = new Headers(init.headers).get('Prefer') ?? '';
      return new Response('[]', { status: 201 });
    }) as unknown as typeof fetch;
    assert.equal(await insertRingNotable(cfg, rows, { fetchImpl: post }), 0);
    assert.equal(path, '/rest/v1/scanner_notable_ring');
    assert.match(prefer, /ignore-duplicates/);
    const get = (status: number, body: string) => (async () => new Response(body, { status })) as unknown as typeof fetch;
    assert.equal(await fetchRingLatestDay(cfg, { fetchImpl: get(200, '[]') }), null);
    assert.equal(await fetchRingLatestDay(cfg, { fetchImpl: get(200, '[{"day":"2026-12-15"}]') }), '2026-12-15');
    await assert.rejects(fetchRingLatestDay(cfg, { fetchImpl: get(404, '{}') }), /HTTP 404/);
  });

  test('공개 경로에 닿지 않는다: 공개 규칙 목록·조회 API·공개 보관 어디에도 없다', () => {
    assert.equal(RULE_IDS.some((r) => r.startsWith('S')), false);
    for (const f of ['../api/reputation/[target].ts', '../api/page.ts', '../api/mcp.ts', './archive-lib.ts', './archive.ts']) {
      const text = readFileSync(new URL(f.replace('[', '%5B').replace(']', '%5D'), import.meta.url), 'utf8');
      assert.equal(/scanner_notable_ring|S[123]_ring_/.test(text), false, f);
    }
  });
});
