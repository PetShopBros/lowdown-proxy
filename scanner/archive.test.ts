import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import {
  closedDays,
  countRows,
  dayRange,
  fetchRegistryChangesDay,
  gzipFile,
  type ManifestEntry,
  parseManifest,
  pathFor,
  planDays,
  serializeManifest,
  snapshotDue,
  toCsv,
} from './archive-lib.ts';

const cfg = { url: 'https://x.supabase.co', key: 'sb_secret_test' };

const entry = (over: Partial<ManifestEntry>): ManifestEntry => ({
  dataset: 'observations',
  day: '2026-10-06',
  path: 'scanner_observations/daily/2026/10/2026-10-06.csv.gz',
  rows: 2007,
  bytes: 202103,
  sha256: 'a'.repeat(64),
  written_at: '2026-10-20T00:43:00.000Z',
  ...over,
});

describe('날짜별 보관 — 계획', () => {
  test('closedDays: 오늘(UTC)은 넣지 않는다, KST 아침도 UTC 기준', () => {
    assert.deepEqual(closedDays('2026-10-17', new Date('2026-10-20T00:43:00Z')), ['2026-10-17', '2026-10-18', '2026-10-19']);
    // KST 10/20 08:00 = UTC 10/19 23:00 → 10/19 는 아직 열려 있음
    assert.deepEqual(closedDays('2026-10-18', new Date('2026-10-19T23:00:00Z')), ['2026-10-18']);
    assert.deepEqual(closedDays('2026-10-20', new Date('2026-10-20T05:00:00Z')), []);
    assert.throws(() => closedDays('2026/10/01', new Date()));
  });

  test('closedDays: 월·연도 경계', () => {
    assert.deepEqual(closedDays('2026-12-30', new Date('2027-01-02T01:00:00Z')), ['2026-12-30', '2026-12-31', '2027-01-01']);
  });

  test('dayRange: UTC 하루', () => {
    assert.deepEqual(dayRange('2026-10-31'), { label: '2026-10-31', start: '2026-10-31T00:00:00.000Z', end: '2026-11-01T00:00:00.000Z' });
  });

  test('pathFor: 연/월 폴더', () => {
    assert.equal(pathFor('observations', '2026-10-19'), 'scanner_observations/daily/2026/10/2026-10-19.csv.gz');
    assert.equal(pathFor('registry_changes', '2026-11-01'), 'registry_changes/daily/2026/11/2026-11-01.csv.gz');
    assert.equal(pathFor('registry_state_snapshot', '2026-10-20'), 'registry_state/snapshots/2026-10-20.csv.gz');
    assert.equal(pathFor('observations_parquet', '2026-10'), 'scanner_observations/parquet/2026-10.parquet');
  });

  test('planDays: 보관된 날은 건너뛰고, 디스크·MANIFEST 가 어긋나면 덮어쓰지 않고 conflict', () => {
    const manifest = [entry({ day: '2026-10-06' }), entry({ day: '2026-10-07', path: pathFor('observations', '2026-10-07') })];
    const disk = new Set([pathFor('observations', '2026-10-06'), pathFor('observations', '2026-10-08')]);
    const plan = planDays('observations', ['2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09'], manifest, (p) => disk.has(p));
    assert.deepEqual(plan.todo, ['2026-10-09']);
    assert.equal(plan.conflicts.length, 2);
    assert.match(plan.conflicts[0]!, /2026-10-07.*in MANIFEST but file missing/);
    assert.match(plan.conflicts[1]!, /2026-10-08.*file exists but not in MANIFEST/);
  });

  test('planDays: 다른 dataset 의 MANIFEST 항목은 섞이지 않는다', () => {
    const manifest = [entry({ dataset: 'registry_changes', day: '2026-10-19', path: pathFor('registry_changes', '2026-10-19') })];
    const plan = planDays('observations', ['2026-10-19'], manifest, () => false);
    assert.deepEqual(plan.todo, ['2026-10-19']);
  });

  test('snapshotDue: 이번 달(UTC) 스냅샷이 없을 때만 오늘', () => {
    const now = new Date('2026-10-20T00:43:00Z');
    assert.equal(snapshotDue([], now), '2026-10-20');
    assert.equal(snapshotDue([entry({ dataset: 'registry_state_snapshot', day: '2026-10-20' })], now), null);
    assert.equal(snapshotDue([entry({ dataset: 'registry_state_snapshot', day: '2026-09-30' })], now), '2026-10-20');
  });
});

describe('날짜별 보관 — 파일과 MANIFEST', () => {
  test('toCsv: 열 순서 고정, 이스케이프, 객체는 JSON', () => {
    const csv = toCsv(['id', 'metadata', 'error_type'], [{ id: 1, metadata: { a: 'x,"y"' }, error_type: null }]);
    assert.equal(csv, 'id,metadata,error_type\n1,"{""a"":""x,\\""y\\""""}",\n');
  });

  test('toCsv: 0행이면 헤더만 ("확인했고 0건")', () => {
    assert.equal(toCsv(['id'], []), 'id\n');
  });

  test('gzipFile: 같은 입력은 같은 바이트·해시, 풀면 원문', () => {
    const a = gzipFile('id\n1\n');
    const b = gzipFile('id\n1\n');
    assert.equal(a.sha256, b.sha256);
    assert.equal(a.bytes, a.data.length);
    assert.match(a.sha256, /^[0-9a-f]{64}$/);
    assert.equal(gunzipSync(a.data).toString('utf8'), 'id\n1\n');
    assert.notEqual(gzipFile('id\n2\n').sha256, a.sha256);
  });

  test('MANIFEST: 직렬화 → 파싱 왕복, dataset·day 순 정렬', () => {
    const entries = [
      entry({ day: '2026-10-07', path: pathFor('observations', '2026-10-07') }),
      entry({ dataset: 'registry_changes', day: '2026-10-19', path: pathFor('registry_changes', '2026-10-19'), rows: 0, bytes: 60 }),
      entry({ day: '2026-10-06' }),
    ];
    const text = serializeManifest(entries);
    assert.ok(text.startsWith('dataset,day,path,rows,bytes,sha256,written_at\nobservations,2026-10-06,'));
    const back = parseManifest(text);
    assert.equal(back.length, 3);
    assert.deepEqual(back.map((e) => `${e.dataset}:${e.day}`), ['observations:2026-10-06', 'observations:2026-10-07', 'registry_changes:2026-10-19']);
    assert.equal(back[2]!.rows, 0);
    assert.equal(parseManifest(text.replace(/\n/g, '\r\n')).length, 3); // Windows 줄바꿈으로 받아도 읽힘
  });

  test('MANIFEST: 빈 파일은 빈 목록, 헤더·필드 수·dataset 이 다르면 실패', () => {
    assert.deepEqual(parseManifest(''), []);
    assert.throws(() => parseManifest('x,y\n'), /header/);
    assert.throws(() => parseManifest('dataset,day,path,rows,bytes,sha256,written_at\nobservations,2026-10-06\n'), /fields/);
    assert.throws(() => parseManifest('dataset,day,path,rows,bytes,sha256,written_at\nfoo,a,b,1,2,c,d\n'), /unknown dataset/);
  });
});

describe('날짜별 보관 — DB 입출력', () => {
  test('countRows: Content-Range 총계, 필터와 count=exact', async () => {
    let seenUrl = '';
    let prefer = '';
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      seenUrl = String(input);
      prefer = String((init?.headers as Record<string, string>).Prefer);
      return new Response('[]', { status: 200, headers: { 'content-range': '0-0/5030' } });
    }) as typeof fetch;
    const n = await countRows(cfg, 'scanner_observations', [['observed_at', 'gte.2026-10-19T00:00:00.000Z'], ['observed_at', 'lt.2026-10-20T00:00:00.000Z']], { fetchImpl });
    assert.equal(n, 5030);
    assert.match(prefer, /count=exact/);
    assert.match(seenUrl, /observed_at=gte\.2026-10-19.*observed_at=lt\.2026-10-20/);
  });

  test('countRows: 0행(*/0)은 0, 오류·총계 없음은 throw', async () => {
    const zero = (async () => new Response('[]', { status: 200, headers: { 'content-range': '*/0' } })) as unknown as typeof fetch;
    assert.equal(await countRows(cfg, 't', [], { fetchImpl: zero }), 0);
    const err = (async () => new Response('x', { status: 500 })) as unknown as typeof fetch;
    await assert.rejects(countRows(cfg, 't', [], { fetchImpl: err }), /HTTP 500/);
    const none = (async () => new Response('[]', { status: 200 })) as unknown as typeof fetch;
    await assert.rejects(countRows(cfg, 't', [], { fetchImpl: none }), /no content-range/);
  });

  test('fetchRegistryChangesDay: 하루 필터, name·kind 순 offset 페이지', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (input: string | URL | Request) => {
      const u = new URL(String(input));
      urls.push(u.search);
      const offset = Number(u.searchParams.get('offset'));
      const page = offset === 0 ? [{ name: 'a' }, { name: 'b' }] : [{ name: 'c' }];
      return new Response(JSON.stringify(page), { status: 200 });
    }) as typeof fetch;
    const rows = await fetchRegistryChangesDay(cfg, '2026-10-20', { fetchImpl, pageSize: 2 });
    assert.deepEqual(rows.map((r) => r.name), ['a', 'b', 'c']);
    assert.equal(urls.length, 2);
    assert.match(urls[0]!, /detected_on=eq\.2026-10-20/);
    assert.match(urls[0]!, /order=name\.asc%2Ckind\.asc/);
    assert.match(urls[1]!, /offset=2/);
  });

  test('fetchRegistryChangesDay: 읽기 오류는 throw', async () => {
    const err = (async () => new Response('x', { status: 401 })) as unknown as typeof fetch;
    await assert.rejects(fetchRegistryChangesDay(cfg, '2026-10-20', { fetchImpl: err }), /HTTP 401/);
  });
});

// stdio 샌드박스 공개 데이터셋 (2026-12-08): 허용 열만, 2026-10-23부터, 공개 마감일 스위치
describe('날짜별 보관 — stdio 샌드박스', () => {
  test('경로·MANIFEST: stdio_sandbox 는 알려진 데이터셋, 날짜별 CSV.gz', async () => {
    const lib = await import('./archive-lib.ts');
    assert.equal(pathFor('stdio_sandbox', '2026-12-07'), 'stdio_sandbox/daily/2026/12/2026-12-07.csv.gz');
    const text = serializeManifest([entry({ dataset: 'stdio_sandbox', day: '2026-10-23', path: 'stdio_sandbox/daily/2026/10/2026-10-23.csv.gz', rows: 10 })]);
    assert.equal(parseManifest(text)[0]!.dataset, 'stdio_sandbox');
    assert.equal(lib.SANDBOX_FROM, '2026-10-23');
  });

  test('공개 마감일: 비우면 마감 없음, 날짜면 그날까지(포함), 형식이 틀리면 멈춘다', async () => {
    const { sandboxPublicUntil, sandboxPublicDays } = await import('./archive-lib.ts');
    assert.equal(sandboxPublicUntil(undefined), null);
    assert.equal(sandboxPublicUntil('  '), null);
    assert.equal(sandboxPublicUntil('2027-02-28'), '2027-02-28');
    assert.throws(() => sandboxPublicUntil('2027/02/28'), /YYYY-MM-DD/);
    assert.throws(() => sandboxPublicUntil('2027-13-40'), /YYYY-MM-DD/);
    const now = new Date('2026-10-27T00:43:00Z');
    assert.deepEqual(sandboxPublicDays(now, null), ['2026-10-23', '2026-10-24', '2026-10-25', '2026-10-26']);
    assert.deepEqual(sandboxPublicDays(now, '2026-10-24'), ['2026-10-23', '2026-10-24']);
    assert.deepEqual(sandboxPublicDays(now, '2026-10-01'), []);
  });

  test('공개 행: 허용 열만, sources 는 ; 로, tool_count·install_scripts 는 metadata 문자열에서 모양을 고정', async () => {
    const { toSandboxRow, SANDBOX_COLUMNS } = await import('./archive-lib.ts');
    const row = toSandboxRow({
      id: 9, observed_at: '2026-12-01T22:06:12.81+00:00', registry_type: 'npm', ident: '@a/b', version: '1.0.0', registry_name: 'io.github.a/b',
      sources: ['declared', 'npm_latest'], outcome: 'ok', reached_level: 2, runner_version: '0.3.0', tool_count: '9', install_scripts: 'true',
      args: ['--key=secret'], metadata: { tool_set_hash: 'h' }, stderr_bytes: 5,
    });
    assert.deepEqual(Object.keys(row), [...SANDBOX_COLUMNS]);
    assert.equal(row.sources, 'declared;npm_latest');
    assert.equal(row.tool_count, 9);
    assert.equal(row.install_scripts, true);
    assert.equal(JSON.stringify(row).includes('secret'), false);
    const odd = toSandboxRow({ tool_count: 'x', install_scripts: null, registry_name: 5, sources: 'nope' });
    assert.equal(odd.tool_count, null);
    assert.equal(odd.install_scripts, false);
    assert.equal(odd.registry_name, null);
    assert.equal(odd.sources, null);
  });

  test('하루치 읽기: 공개할 값만 select(metadata 전체·args 를 읽지 않음), observed_at·id 순 페이지, 실패는 예외', async () => {
    const { fetchSandboxRunsDay } = await import('./archive-lib.ts');
    const urls: string[] = [];
    const pages = [
      [{ id: 1, observed_at: '2026-12-01T01:00:00Z', registry_type: 'npm', ident: 'a', version: '1', sources: ['declared'], outcome: 'ok', reached_level: 2, runner_version: '0.3.0', tool_count: '3', install_scripts: null }],
      [],
    ];
    const fetchImpl = (async (input: string | URL | Request) => {
      urls.push(String(input));
      return new Response(JSON.stringify(pages.shift() ?? []), { status: 200 });
    }) as typeof fetch;
    const rows = await fetchSandboxRunsDay(cfg, '2026-12-01', { fetchImpl, pageSize: 1 });
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.tool_count, 3);
    const u = new URL(urls[0]!);
    assert.equal(u.pathname, '/rest/v1/sandbox_runs');
    const select = u.searchParams.get('select')!;
    assert.match(select, /tool_count:metadata->>tool_count/);
    assert.doesNotMatch(select, /(^|,)metadata(,|$)/);
    assert.doesNotMatch(select, /args|stderr|hash/);
    assert.deepEqual(u.searchParams.getAll('observed_at'), ['gte.2026-12-01T00:00:00.000Z', 'lt.2026-12-02T00:00:00.000Z']);
    assert.equal(u.searchParams.get('order'), 'observed_at.asc,id.asc');
    const err = (async () => new Response('x', { status: 401 })) as typeof fetch;
    await assert.rejects(fetchSandboxRunsDay(cfg, '2026-12-01', { fetchImpl: err }), /HTTP 401/);
  });

  test('CSV: 헤더는 공개 열 순서, 행이 0이어도 헤더만 있는 파일', async () => {
    const { SANDBOX_COLUMNS } = await import('./archive-lib.ts');
    const csv = gunzipSync(gzipFile(toCsv(SANDBOX_COLUMNS, [])).data).toString('utf8');
    assert.equal(csv, `${SANDBOX_COLUMNS.join(',')}\n`);
  });
});

describe('레이다 기록 데이터셋 (2026-12-10)', () => {
  test('경로·MANIFEST: radar 는 알려진 데이터셋', async () => {
    assert.equal(pathFor('radar', '2026-12-08'), 'radar/daily/2026/12/2026-12-08.csv.gz');
    const text = serializeManifest([entry({ dataset: 'radar', day: '2026-10-15', path: 'radar/daily/2026/10/2026-10-15.csv.gz', rows: 3 })]);
    assert.equal(parseManifest(text)[0]!.dataset, 'radar');
  });

  test('공개할 날: 10/15 부터 오늘-2 까지(R 확정이 하루 늦음), 마감일까지, 형식이 틀리면 예외', async () => {
    const { radarPublicUntil, radarPublicDays, RADAR_LAG_DAYS } = await import('./archive-lib.ts');
    assert.equal(RADAR_LAG_DAYS, 2);
    assert.equal(radarPublicUntil(undefined), null);
    assert.equal(radarPublicUntil('2027-02-28'), '2027-02-28');
    assert.throws(() => radarPublicUntil('2027/02/28'), /RADAR_PUBLIC_UNTIL must be YYYY-MM-DD/);
    const now = new Date('2026-10-19T00:43:00Z');
    assert.deepEqual(radarPublicDays(now, null), ['2026-10-15', '2026-10-16', '2026-10-17']);
    assert.deepEqual(radarPublicDays(now, '2026-10-15'), ['2026-10-15']);
    assert.deepEqual(radarPublicDays(new Date('2026-10-16T12:00:00Z'), null), []);
  });

  test('공개 행: 열 7개, evidence 는 키 정렬 JSON 문자열, id·published 없음', async () => {
    const { toRadarRow, RADAR_COLUMNS } = await import('./archive-lib.ts');
    const row = toRadarRow({ id: 9, published: false, created_at: 'x', day: '2026-12-01', rule_id: 'R2_changed_same_server_version', rule_version: 2, subject_kind: 'server', subject: 'io.github.a/b', group_key: 'ns:io.github.a', evidence: { server_version: '1.0', kinds: ['desc'], tool_count: { to: 3, from: 4 } } });
    assert.deepEqual(Object.keys(row), [...RADAR_COLUMNS]);
    assert.equal(row.evidence, '{"kinds":["desc"],"server_version":"1.0","tool_count":{"from":4,"to":3}}');
    const csv = toCsv(RADAR_COLUMNS, [row]);
    assert.match(csv, /^day,rule_id,rule_version,subject_kind,subject,group_key,evidence\n2026-12-01,R2_changed_same_server_version,2,server,io\.github\.a\/b,ns:io\.github\.a,"\{""kinds""/);
  });

  test('하루치 읽기: day=eq, id 순 페이지, 실패는 예외', async () => {
    const { fetchRadarDay } = await import('./archive-lib.ts');
    const urls: string[] = [];
    let n = 0;
    const fetchImpl = (async (u: string) => {
      urls.push(u);
      n++;
      const page = n === 1 ? [{ id: 1, day: '2026-12-01', rule_id: 'P1_npm_deprecated', rule_version: 1, subject_kind: 'npm', subject: 'x', group_key: 'x', evidence: {} }] : [];
      return new Response(JSON.stringify(page), { status: 200 });
    }) as unknown as typeof fetch;
    const rows = await fetchRadarDay(cfg, '2026-12-01', { fetchImpl, pageSize: 1 });
    assert.equal(rows.length, 1);
    const u = new URL(urls[0]!);
    assert.equal(u.pathname, '/rest/v1/scanner_notable');
    assert.equal(u.searchParams.get('day'), 'eq.2026-12-01');
    assert.equal(u.searchParams.get('order'), 'id.asc');
    assert.doesNotMatch(u.searchParams.get('select')!, /published|created_at/);
    const err = (async () => new Response('no', { status: 401 })) as unknown as typeof fetch;
    await assert.rejects(fetchRadarDay(cfg, '2026-12-01', { fetchImpl: err }), /HTTP 401/);
  });
});
