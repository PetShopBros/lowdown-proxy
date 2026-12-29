import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  accumulate,
  basisLabels,
  buildMonthly,
  coverage,
  countRows,
  declaredVsObserved,
  fetchRegistryDecls,
  newState,
  NOTABLE_RULES,
  paymentDist,
  paymentKeyOf,
  normVersion,
  parseMonth,
  radarKindsTable,
  renderMonthly,
  statusDist,
  streamObservations,
  toolChanges,
  toolCountDist,
  transitions,
  weekOf,
  weeklyCohortTrend,
} from './monthly-lib.ts';
import type { CountsInput, MonthRow, RegistryDecl } from './monthly-lib.ts';

const NOV = parseMonth('2026-11');
const H1 = 'a'.repeat(64);
const H2 = 'b'.repeat(64);

let nextId = 1;
function row(target: string, at: string, over: Partial<MonthRow> = {}): MonthRow {
  return {
    id: nextId++,
    target_id: target,
    observed_at: at,
    source: 'scanner',
    http_status: 200,
    reached_level: 2,
    error_type: null,
    remote_url: `https://${target.slice(4)}.example.com/mcp`,
    tool_set_hash: H1,
    tool_count: '4',
    server_version: '1.0.0',
    ...over,
  };
}

// a: 매일 L2, 도구 정의가 11/3에 바뀜 / b: 11/1 L2 → 11/3 401 / c: 원격 두 개(하나 L2, 하나 timeout) / d: 호출 안 함
// e: 순환, 11/7 timeout → 11/10 L1 / f: 10월에만 관찰(월 집계에서 빠짐) / x: declared(빠짐)
function sample(): MonthRow[] {
  return [
    row('mcp:f', '2026-10-30T19:00:00Z'),
    row('mcp:a', '2026-11-01T19:00:00Z'),
    row('mcp:b', '2026-11-01T19:00:01Z'),
    row('mcp:c', '2026-11-01T19:00:02Z', { remote_url: 'https://c1.example.com/mcp', tool_count: '30' }),
    row('mcp:c', '2026-11-01T19:00:03Z', { remote_url: 'https://c2.example.com/mcp', http_status: null, reached_level: 0, error_type: 'timeout', tool_set_hash: null }),
    row('mcp:d', '2026-11-01T19:00:04Z', { http_status: null, reached_level: 0, error_type: 'blocked_url', tool_set_hash: null }),
    row('endpoint:x', '2026-11-01T19:00:05Z', { source: 'scanner_declared' }),
    row('mcp:a', '2026-11-02T19:00:00Z'),
    row('mcp:a', '2026-11-03T19:00:00Z', { tool_set_hash: H2, tool_count: '5' }),
    row('mcp:b', '2026-11-03T19:00:01Z', { http_status: 401, reached_level: 0, tool_set_hash: null, server_version: null }),
    row('mcp:e', '2026-11-07T19:00:00Z', { source: 'scanner_rotating', http_status: null, reached_level: 0, error_type: 'timeout', tool_set_hash: null }),
    row('mcp:e', '2026-11-10T19:00:00Z', { source: 'scanner_rotating', reached_level: 1, tool_set_hash: null, server_version: 'v2.0.0' }),
  ];
}

function built() {
  const s = newState();
  accumulate(s, sample(), NOV, new Set(['mcp:a', 'mcp:b', 'mcp:f']));
  return s;
}

describe('parseMonth / weekOf', () => {
  test('범위와 형식', () => {
    assert.deepEqual(NOV, { label: '2026-11', start: '2026-11-01T00:00:00.000Z', end: '2026-12-01T00:00:00.000Z', startDay: '2026-11-01', endDay: '2026-12-01' });
    assert.equal(parseMonth('2026-12').endDay, '2027-01-01');
    assert.throws(() => parseMonth('2026-13'));
    assert.throws(() => parseMonth('202611'));
  });
  test('월요일 시작 주', () => {
    assert.equal(weekOf('2026-11-09'), '2026-11-09'); // 월
    assert.equal(weekOf('2026-11-15'), '2026-11-09'); // 일
    assert.equal(weekOf('2026-11-01'), '2026-10-26');
  });
});

describe('축약과 집계', () => {
  const s = built();

  test('월 범위 밖·declared 행은 월 집계에 넣지 않는다', () => {
    assert.equal(s.targets.size, 5);
    assert.ok(!s.targets.has('mcp:f'));
    assert.ok(!s.targets.has('endpoint:x'));
    assert.equal(s.rows, 10);
  });

  test('Q1·Q3 마지막 관찰 날 기준, 원격이 여럿이면 최고 단계가 대표', () => {
    const d = statusDist(s);
    assert.equal(d.servers, 5);
    assert.equal(d.not_called, 1); // d
    assert.equal(d.attempted, 4);
    assert.deepEqual(d.reached_level, { '0': 1, '1': 1, '2': 2 }); // b=0, e=1, a·c=2
    assert.equal(d.status_401_403, 1);
    assert.deepEqual(d.by_basis, { fixed: 4, rotating: 1, requested: 0 });
    assert.deepEqual(
      d.error_type.map((x) => [x.key, x.count]),
      [['none', 4]],
    ); // c 의 대표는 L2 원격(timeout 원격이 아님)
  });

  test('Q2 첫 날 → 마지막 날, 관찰 방식별', () => {
    const t = transitions(s);
    assert.deepEqual(t.fixed, { compared: 2, became_reachable: 0, became_unreachable: 1, unchanged: 1 }); // a 그대로, b 내려감
    assert.deepEqual(t.rotating, { compared: 1, became_reachable: 1, became_unreachable: 0, unchanged: 0 });
  });

  test('Q8 같은 원격에서 두 번 이상 받은 서버만 분모', () => {
    const t = toolChanges(s);
    assert.deepEqual(t.fixed, { eligible: 1, changed: 1 }); // a 만 (b·c 는 L2 한 번)
    assert.deepEqual(t.rotating, { eligible: 0, changed: 0 });
  });

  test('Q8 원격이 다르면 해시가 달라도 변경이 아니다', () => {
    const s2 = newState();
    accumulate(
      s2,
      [
        row('mcp:m', '2026-11-01T19:00:00Z', { remote_url: 'https://m1.example.com/mcp', tool_set_hash: H1 }),
        row('mcp:m', '2026-11-01T19:00:01Z', { remote_url: 'https://m2.example.com/mcp', tool_set_hash: H2 }),
        row('mcp:m', '2026-11-02T19:00:00Z', { remote_url: 'https://m1.example.com/mcp', tool_set_hash: H1 }),
        row('mcp:m', '2026-11-02T19:00:01Z', { remote_url: 'https://m2.example.com/mcp', tool_set_hash: H2 }),
      ],
      NOV,
      new Set(),
    );
    assert.deepEqual(toolChanges(s2).fixed, { eligible: 1, changed: 0 });
  });

  test('Q9 도구 수', () => {
    const t = toolCountDist(s);
    assert.equal(t.servers, 2); // a(5), c(30)
    assert.equal(t.median, 17.5);
    assert.equal(t.buckets.find((b) => b.key === '1-5')!.count, 1);
    assert.equal(t.buckets.find((b) => b.key === '21-50')!.count, 1);
  });

  test('Q7 선언 vs 관측', () => {
    const reg = new Map<string, RegistryDecl>([
      ['a', { version: '1.0.0', hosts: ['a.example.com'] }],
      ['c', { version: '0.9.0', hosts: ['c9.example.com'] }],
      ['e', { version: '2.0.0', hosts: [] }],
      ['b', { version: '1.0.0', hosts: ['b.example.com'] }], // 마지막 날 L0 → 비교하지 않음
    ]);
    assert.deepEqual(declaredVsObserved(s, reg), { servers: 3, version_compared: 3, version_mismatch: 1, host_compared: 2, host_mismatch: 1 });
    assert.equal(normVersion('v2.0.0'), '2.0.0');
    assert.equal(normVersion('version-2'), 'version-2');
  });

  test('Q4 코호트 추이는 10월 행도 쓰고, 그 주 마지막 날 단계', () => {
    const w = weeklyCohortTrend(s);
    assert.deepEqual(w, [
      { week: '2026-10-26', observed: 3, level2: 3 }, // f(10/30), a·b(11/1)
      { week: '2026-11-02', observed: 2, level2: 1 }, // a(11/3 L2), b(11/3 L0)
    ]);
  });
});

const COUNTS: CountsInput = {
  registry_changes: { new: 3, removed: 1 },
  registry_active: 100,
  registry_with_remotes: 40,
  npm_changes: { deprecated: 2 },
  npm_state: { found: 50, not_found: 2, deprecated: 3 },
  pypi_changes: {},
  pypi_state: { found: 10, not_found: 0, archived: 1, quarantined: 0, deprecated: 0 },
  notable: { R1_first_change_after_stable: 4, R2_changed_same_server_version: 6, R3_tool_removed: 1, P1_npm_deprecated: 9 },
  sandbox: { versions: 200, npm: 150, pypi: 50, done: 190, ok: 80 },
};

describe('buildMonthly / renderMonthly', () => {
  const data = buildMonthly(built(), new Map(), COUNTS, NOV, { version: '2026-10-07-v1', size: 3, from: '2026-10-07' }, new Date('2026-11-20T00:00:00Z'));
  const md = renderMonthly(data);

  test('달이 끝나기 전이면 초안 표시', () => {
    assert.equal(data.partial, true);
    assert.match(md, /^# MCP Server Report, November 2026: \d+\.\d% changed their tools\n\nMCP servers are the connectors [^\n]*\n\nThis is the monthly Lowdown Ecosystem Observation Report\. How [^\n]*Data Access Report\.\n\n> DRAFT/);
    const closed = buildMonthly(built(), new Map(), COUNTS, NOV, { version: 'v1', size: 3, from: '2026-10-07' }, new Date('2026-12-01T03:00:00Z'));
    assert.equal(closed.partial, false);
  });

  test('서버 이름·주소·호스트가 결과에 나가지 않는다', () => {
    for (const out of [md, JSON.stringify(data)]) {
      assert.doesNotMatch(out, /mcp:[a-z]/);
      assert.doesNotMatch(out, /example\.com/);
      assert.doesNotMatch(out, /endpoint:/);
      assert.doesNotMatch(out, new RegExp(H1));
    }
  });

  test('핵심 숫자와 6절은 합계만', () => {
    assert.match(md, /Remote MCP servers observed: 5 \(4 probed, 1 not called\)/);
    assert.match(md, /Returned 401 or 403: 1 \(25\.0% of probed\)/);
    assert.match(md, /radar rules \(R1–R2\): 10, of which 6 \(60\.0%\) without a server version change/); // R3 는 분모에서 뺀다(2026-12-09 정정)
    assert.match(md, /Tool removals confirmed by the radar rules \(R3, can overlap with the line above\): 1\./);
    assert.match(md, /200 package versions run; 40\.0% answered/);
    assert.doesNotMatch(md, /P1_npm_deprecated/);
    assert.match(md, /radar rules \(P1–P7\): 9\./); // 2026-11-30 P 합계(P3 포함)
  });

  test('6절 바뀐 부분별 표 (2026-12-10): 11월 실제 숫자로 R1·R2 합산과 버전 그대로 비율', () => {
    // 2026-11 scanner_notable 실측: R1 445(names 143, schema 380, both 143), R2 1,243(names 242, schema 783, both 242)
    const counts = { notable: { R1_first_change_after_stable: 445, R2_changed_same_server_version: 1243 }, notable_kinds: { R1: { names: 143, schema: 380, both: 143 }, R2: { names: 242, schema: 783, both: 242 } } } as any;
    const t = radarKindsTable(counts).join('\n');
    assert.match(t, /Tool names \(added, removed or renamed\) \| 385 \| 62\.9%/);
    assert.match(t, /Schemas \(tool names unchanged\) \| 778 \| 69\.5%/);
    assert.match(t, /Descriptions only \| 525 \| 87\.6%/);
    assert.match(t, /All \| 1,688 \| 73\.6%/);
    assert.match(t, /is a floor/);
  });

  test('6절 표: notable_kinds 가 없거나 합이 맞지 않으면 싣지 않는다', () => {
    assert.deepEqual(radarKindsTable({ notable: {} } as any), []);
    const bad = { notable: { R1_first_change_after_stable: 1, R2_changed_same_server_version: 1 }, notable_kinds: { R1: { names: 5, schema: 0, both: 0 }, R2: { names: 0, schema: 0, both: 0 } } } as any;
    assert.deepEqual(radarKindsTable(bad), []);
  });

  test('8절: 기록하는 것 목록 (고정 문단, 해설 자리·Basis 없음)', () => {
    const at = md.indexOf('## 8. What Lowdown records');
    assert.ok(at > md.indexOf('### Coverage'));
    const s8 = md.slice(at, md.indexOf('## Appendix'));
    for (const h of ['### Observations', '### Ways to read', '### Bulk data and integrity', '### About Lowdown itself']) assert.ok(s8.includes(h), h);
    for (const w of ['menu `status`', 'menu `tools`', 'menu `content-flags`', 'menu `registry`', 'menu `packages`', 'menu `payment`', 'menu `agent-reports`', 'install-check', 'change-watch', '/api/find', '/mcp', 'lowdown-mcp', 'feed.xml', 'badge.svg', 'lowdown.evidence-snapshot', 'lowdown-attestation/1', 'OpenTimestamps', 'status.json', '/agents', 'P1–P7', 'R1–R3', 'stdio sandbox']) assert.ok(s8.includes(w), w);
    assert.doesNotMatch(s8, /TODO|_Basis:/);
    assert.doesNotMatch(s8, /`watch`|bulk-history|receipt/i);
    assert.equal(NOTABLE_RULES.length, 10);
  });

  test('맨 앞 핵심 세 줄과 소개 문구, 세부 표는 부록 (2026-12-29)', () => {
    const order = ['## In short', '> **Look up an MCP server', '## 1. At a glance', '## 8. What Lowdown records', '## Appendix: detailed status tables', '### What the HTTP 402 answers said', '\n## About Lowdown\n'].map((h) => md.indexOf(h));
    assert.ok(order.every((x, i) => x > (i ? order[i - 1]! : -1)), order.join(','));
    assert.ok(md.indexOf('| error_type |') > md.indexOf('## Appendix'));
    assert.doesNotMatch(md, /\b(safe|trusted|certified|guarantee)/i);
  });

  test('절마다 기준과 재계산 가능 여부, 해설 자리', () => {
    assert.equal((md.match(/Reproducible from the public dataset: yes/g) ?? []).length, 9); // 2026-11-27 coverage, 2026-12-01 payment, 2026-12-10 6절(radar·stdio 데이터셋 공개)
    assert.equal((md.match(/Reproducible from the public dataset: no/g) ?? []).length, 1);
    assert.equal((md.match(/<!-- TODO: commentary -->/g) ?? []).length, 7);
  });
});

describe('DB 읽기', () => {
  const cfg = { url: 'https://db.example', key: 'sb_secret_x' };

  test('관찰 행 keyset: 다음 페이지 하한을 마지막 시각으로 좁히고 source 를 거른다', async () => {
    const urls: string[] = [];
    const pages = [
      [row('mcp:a', '2026-11-01T00:00:01Z'), row('mcp:b', '2026-11-01T00:00:02Z')],
      [row('mcp:c', '2026-11-01T00:00:03Z')],
    ];
    const fetchImpl = (async (u: string) => {
      urls.push(decodeURIComponent(u));
      return new Response(JSON.stringify(pages[urls.length - 1] ?? []), { status: 200 });
    }) as unknown as typeof fetch;
    const seen: number[] = [];
    const total = await streamObservations(cfg, '2026-10-07T00:00:00.000Z', NOV.end, (p) => seen.push(p.length), { fetchImpl, pageSize: 2 });
    assert.equal(total, 3);
    assert.deepEqual(seen, [2, 1]);
    assert.match(urls[0]!, /source=in\.\(scanner,scanner_rotating,scanner_requested\)/);
    assert.match(urls[0]!, /observed_at=gte\.2026-10-07T00:00:00\.000Z/);
    assert.match(urls[0]!, /observed_at=lt\.2026-12-01T00:00:00\.000Z/);
    assert.match(urls[1]!, /observed_at=gte\.2026-11-01T00:00:02Z/);
  });

  test('countRows: HEAD + count=exact, Content-Range 에서 숫자', async () => {
    let init: RequestInit | undefined;
    let url = '';
    const fetchImpl = (async (u: string, i: RequestInit) => {
      url = decodeURIComponent(u);
      init = i;
      return new Response(null, { status: 200, headers: { 'content-range': '*/42' } });
    }) as unknown as typeof fetch;
    assert.equal(await countRows(cfg, 'registry_changes', { kind: 'eq.new' }, { fetchImpl }), 42);
    assert.equal(init?.method, 'HEAD');
    assert.equal((init?.headers as Record<string, string>).Prefer, 'count=exact');
    assert.match(url, /\/rest\/v1\/registry_changes\?select=\*&kind=eq\.new$/);
    await assert.rejects(countRows(cfg, 'bad;table', {}, { fetchImpl }));
  });
});

// registry_state 키셋 (2026-11-15): DB 정렬(콜레이션)과 JS 문자열 순서가 달라도 새 이름이 들어오면 계속 읽는다
describe('fetchRegistryDecls', () => {
  const cfg = { url: 'https://db.example', key: 'k' };
  const respond = (pages: Array<Array<{ name: string }>>) => {
    const urls: string[] = [];
    const fetchImpl = (async (u: string) => {
      urls.push(decodeURIComponent(u));
      const p = (pages.shift() ?? []).map((r) => ({ ...r, version: '1.0.0', hosts: [] }));
      return new Response(JSON.stringify(p), { status: 200 });
    }) as typeof fetch;
    return { urls, fetchImpl };
  };

  test('DB 순서로는 넘어갔지만 JS 비교로는 작아 보이는 마지막 이름도 진행으로 본다', async () => {
    // 대소문자 무시 정렬: io.x/b < IO.y/a 이지만 JS 에서는 'IO.y/a' < 'io.x/b'
    const { urls, fetchImpl } = respond([[{ name: 'io.a/a' }, { name: 'io.x/b' }], [{ name: 'IO.y/a' }, { name: 'IO.z/c' }], [{ name: 'zz/last' }]]);
    const out = await fetchRegistryDecls(cfg, { fetchImpl, pageSize: 2 });
    assert.equal(out.size, 5);
    assert.match(urls[1]!, /name=gt\.io\.x\/b/);
    assert.match(urls[2]!, /name=gt\.IO\.z\/c/);
  });

  test('같은 페이지가 다시 오면 멈춘다', async () => {
    const { fetchImpl } = respond([[{ name: 'a/a' }, { name: 'a/b' }], [{ name: 'a/a' }, { name: 'a/b' }]]);
    await assert.rejects(fetchRegistryDecls(cfg, { fetchImpl, pageSize: 2 }), /keyset did not advance/);
  });
});

describe('커버율 (7절, 2026-11-27)', () => {
  test('고정 표본: 서버당 관찰 날 수 중앙값, 달 중간 실행이면 지난 날 수', () => {
    const st = newState();
    const rows = [
      row('mcp:p', '2026-11-01T01:00:00Z'), row('mcp:p', '2026-11-02T01:00:00Z'), row('mcp:p', '2026-11-03T01:00:00Z'),
      row('mcp:q', '2026-11-01T01:00:00Z'),
      row('mcp:r', '2026-11-01T01:00:00Z'), row('mcp:r', '2026-11-03T01:00:00Z'),
    ];
    accumulate(st, rows, NOV, new Set());
    const c = coverage(st, NOV, new Date('2026-11-27T03:00:00Z'));
    assert.equal(c.month_days, 27);
    assert.deepEqual(c.fixed, { servers: 3, median_days: 2 });
    assert.equal(coverage(st, NOV, new Date('2026-12-02T00:00:00Z')).month_days, 30);
  });

  test('순환: 11/11 이후 간격만 세고, 4일 초과만 공백', () => {
    const rot = { source: 'scanner_rotating' };
    const st = newState();
    accumulate(st, [
      row('mcp:s', '2026-11-07T01:00:00Z', rot), row('mcp:s', '2026-11-12T01:00:00Z', rot), row('mcp:s', '2026-11-15T01:00:00Z', rot), // 11/7→11/12 는 11/11 전이라 안 셈, 11/12→15 = 3일
      row('mcp:u', '2026-11-11T01:00:00Z', rot), row('mcp:u', '2026-11-16T01:00:00Z', rot), // 5일 → 공백
      row('mcp:v', '2026-11-13T01:00:00Z', rot), row('mcp:v', '2026-11-17T01:00:00Z', rot), // 4일 → 공백 아님
      row('mcp:w', '2026-11-20T01:00:00Z', rot), // 한 번뿐 → 비교 대상 아님
    ], NOV, new Set());
    const c = coverage(st, NOV, new Date('2026-12-02T00:00:00Z'));
    assert.deepEqual(c.rotating, { servers: 4, compared: 3, over_gap: 1, stale_in_registry: null, reference_day: '2026-12-01', gap_days: 4, steady_from: '2026-11-11' });
  });

  test('순환: 관찰이 끊긴 서버는 Registry 에 active·원격과 함께 남아 있을 때만 셈', () => {
    const rot = { source: 'scanner_rotating' };
    const st = newState();
    accumulate(st, [
      row('mcp:k', '2026-11-22T01:00:00Z', rot), // 기준일 11/27 - 11/22 = 5일 → 끊김
      row('mcp:l', '2026-11-23T01:00:00Z', rot), // 4일 → 아님
      row('mcp:m', '2026-11-20T01:00:00Z', rot), // 끊겼지만 Registry 에서 빠짐 → 제외
      row('mcp:o', '2026-11-20T01:00:00Z', rot), // 끊겼지만 원격 선언 없음 → 제외
      row('mcp:z', '2026-11-10T01:00:00Z', rot), // 11/11 전에 끊김도 셈
    ], NOV, new Set());
    const reg = new Map([
      ['k', { version: '', hosts: ['k.example.com'], status: 'active' }],
      ['l', { version: '', hosts: ['l.example.com'], status: 'active' }],
      ['o', { version: '', hosts: [], status: 'active' }],
      ['z', { version: '', hosts: ['z.example.com'], status: 'active' }],
      ['p', { version: '', hosts: ['p.example.com'], status: 'deprecated' }],
    ]);
    accumulate(st, [row('mcp:p', '2026-11-15T01:00:00Z', rot)], NOV, new Set()); // deprecated 로 끊김 → 정상, 제외
    const c = coverage(st, NOV, new Date('2026-11-27T03:00:00Z'), reg);
    assert.equal(c.rotating.reference_day, '2026-11-27');
    assert.equal(c.rotating.servers, 6);
    assert.equal(c.rotating.stale_in_registry, 2);
    assert.equal(coverage(st, NOV, new Date('2026-12-02T00:00:00Z'), reg).rotating.stale_in_registry, 3); // 기준일 12/1: l 도 8일
  });

  test('보고서 7절에 Coverage 표와 기준 문장', () => {
    const st = newState();
    accumulate(st, sample(), NOV, new Set());
    const counts: CountsInput = {
      registry_changes: {}, registry_active: 0, registry_with_remotes: 0, npm_changes: {}, npm_state: { found: 0, not_found: 0, deprecated: 0 },
      pypi_changes: {}, pypi_state: { found: 0, not_found: 0, archived: 0, quarantined: 0, deprecated: 0 }, notable: {}, sandbox: { versions: 0, npm: 0, pypi: 0, done: 0, ok: 0 },
    };
    const md = renderMonthly(buildMonthly(st, new Map(), counts, NOV, { version: 'v1', size: 0, from: '2026-10-07' }, new Date('2026-12-02T00:00:00Z')));
    assert.match(md, /### Coverage/);
    assert.match(md, /\| Fixed sample \(daily\) \| \d+ \| median [\d.]+ of 30 days \|/);
    assert.match(md, /had a gap of more than 4 days since 2026-11-11; \d+ still active in the Registry with a remote had no check in the 4 days before 2026-12-01/);
    assert.match(md, /_Basis: Days with a check record per server/);
  });
});

describe('2절 402 분류 (2026-12-01)', () => {
  const p402 = (target: string, at: string, over: Partial<MonthRow>) =>
    row(target, at, { http_status: 402, reached_level: 0, tool_set_hash: null, tool_count: null, server_version: null, ...over });

  test('paymentKeyOf: 결제 조건·호스팅 차단·읽지 못함·기록 없음', () => {
    assert.deepEqual(paymentKeyOf(p402('mcp:x', '2026-11-20T01:00:00Z', { payment_cause: 'payment_terms', payment_protocol: 'x402', payment_stage: 'initialize' })), { kind: 'terms', protocol: 'x402', nonstandard: false });
    assert.deepEqual(paymentKeyOf(p402('mcp:x', '2026-11-20T01:00:00Z', { payment_cause: 'payment_terms', payment_protocol: 'mpp', payment_nonstandard: 'true', payment_stage: 'initialize' })), { kind: 'terms', protocol: 'mpp', nonstandard: true });
    assert.deepEqual(paymentKeyOf(p402('mcp:x', '2026-11-20T01:00:00Z', { payment_cause: 'platform_limit', payment_platform: 'vercel', payment_stage: 'initialize' })), { kind: 'platform', platform: 'vercel' });
    assert.deepEqual(paymentKeyOf(p402('mcp:x', '2026-11-20T01:00:00Z', { payment_cause: 'platform_limit', payment_platform: 'nowhere', payment_stage: 'initialize' })), { kind: 'platform', platform: 'other' });
    assert.deepEqual(paymentKeyOf(p402('mcp:x', '2026-11-20T01:00:00Z', { payment_cause: 'unknown', payment_stage: 'tools/list' })), { kind: 'unreadable' });
    assert.deepEqual(paymentKeyOf(p402('mcp:x', '2026-11-20T01:00:00Z', { payment_cause: 'payment_terms', payment_protocol: 'bitcoin?', payment_stage: 'initialize' })), { kind: 'unreadable' });
    assert.deepEqual(paymentKeyOf(p402('mcp:x', '2026-11-05T01:00:00Z', {})), { kind: 'not_read' });
  });

  test('서버당 1회, 마지막 관찰 날 대표 시도 기준, 402 가 아닌 날은 세지 않음', () => {
    const s = newState();
    accumulate(
      s,
      [
        p402('mcp:p1', '2026-11-20T01:00:00Z', { payment_cause: 'payment_terms', payment_protocol: 'x402', payment_stage: 'initialize' }),
        p402('mcp:p1', '2026-11-21T01:00:00Z', { payment_cause: 'payment_terms', payment_protocol: 'x402', payment_nonstandard: 'true', payment_stage: 'initialize' }),
        p402('mcp:p2', '2026-11-21T01:00:00Z', { payment_cause: 'platform_limit', payment_platform: 'alpic', payment_stage: 'tools/list' }),
        p402('mcp:p3', '2026-11-08T01:00:00Z', {}),
        p402('mcp:p4', '2026-11-10T01:00:00Z', { payment_cause: 'payment_terms', payment_protocol: 'l402', payment_stage: 'initialize' }),
        row('mcp:p4', '2026-11-21T01:00:00Z'), // 마지막 날 200 → 402 분류에 들어가지 않음
        p402('mcp:p5', '2026-11-21T01:00:00Z', { payment_cause: 'unknown', payment_stage: 'initialize' }),
      ],
      NOV,
      new Set(),
    );
    const d = paymentDist(s);
    assert.equal(d.servers_402, 4);
    assert.deepEqual(d.terms.x402, { servers: 1, nonstandard: 1 });
    assert.deepEqual(d.terms.l402, { servers: 0, nonstandard: 0 });
    assert.equal(d.platform.alpic, 1);
    assert.equal(d.unreadable, 1);
    assert.equal(d.not_read, 1);
    assert.deepEqual(d.stage, { initialize: 2, tools_list: 1, unknown: 1 });
  });

  test('보고서 부록에 표·단계 줄·기준 문장, 서버 이름 없음', () => {
    const s = newState();
    accumulate(s, [p402('mcp:p1', '2026-11-21T01:00:00Z', { payment_cause: 'platform_limit', payment_platform: 'vercel', payment_stage: 'initialize' })], NOV, new Set());
    const md = renderMonthly(buildMonthly(s, new Map(), COUNTS, NOV, { version: 'v1', size: 0, from: '2026-10-07' }, new Date('2026-12-01T03:00:00Z')));
    assert.match(md, /### What the HTTP 402 answers said\n\nServers whose last observed day returned HTTP 402: 1\./);
    assert.match(md, /\| Hosting-platform limit, not a payment request: Vercel \| 1 \|/);
    assert.match(md, /\| Payment terms stated: x402 \| 0 \|/);
    assert.match(md, /Stage of the 402: 1 at `initialize`, 0 at `tools\/list`\./);
    assert.match(md, /_Basis: Servers whose representative attempt[^_]*it is not a payment request\. Lowdown does not pay/);
    assert.ok(md.indexOf('### What the HTTP 402') > md.indexOf('## Appendix')); // 부록으로 옮김(2026-12-29)
    assert.doesNotMatch(md, /mcp:p1/);
  });
});

test('순환 이름표: 그 달에 실제로 쓴 간격', () => {
  assert.equal(basisLabels(parseMonth('2026-11')).rotating, 'Rotating (every 3 days)');
  assert.equal(basisLabels(parseMonth('2026-12')).rotating, 'Rotating (every 3 days, daily from 2026-12-24)');
  assert.equal(basisLabels(parseMonth('2027-01')).rotating, 'Rotating (daily)');
});
