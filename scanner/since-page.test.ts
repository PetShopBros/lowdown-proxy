// "그날 이후 바뀐 것" 화면 (api/page.ts ?since=, 2026-12-10 이반 승인)
// 서버 페이지의 단추·날짜 칸, 조회 API 의 changes_since 를 그리기, 검색창 날짜 칸, 검색 결과 링크.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

type Mod = {
  SINCE_FLOOR_DAY: string;
  sinceOf: (raw: unknown) => string | null;
  sinceControls: (action: string, current: string | null, today: string) => string;
  sinceResult: (cs: unknown) => string;
  renderServerPage: (name: string, j: Record<string, unknown>, opts?: Record<string, unknown>) => { html: string; noindex: boolean } | null;
  searchForm: (value?: string, since?: string | null, today?: string) => string;
  renderSearch: (input: string, plan: Record<string, unknown>, found: { total: number | null; results: unknown[] } | null, since?: string | null) => string;
  planSearch: (raw: unknown) => Record<string, unknown>;
};
const load = async () => (await import('../api/page.ts' as string)) as Mod;

const NAME = 'io.github.acme/since-one';
const base = (extra: Record<string, unknown> = {}) => ({
  target: `mcp:${NAME}`,
  message: 'Since 2026-11-15 (24 days observed): tool definitions changed on 1 day. 2026-11-28: added `export_pdf`, version 1.4.0 → 1.5.0. Rest of the first sentence.',
  status: { state: 'answered', latest_check: '2026-12-09', checks_30d: { observed: 30, answered: 30, auth_required: 0, no_response: 0, mixed: 0 } },
  registry: { listed: true, name: NAME, declared_version: '1.5.0', status: 'active' },
  source: { name: 'Lowdown', lookup: `https://lowdown-proxy.vercel.app/api/reputation/mcp:${NAME}`, retrieved_at: '2026-12-10T00:00:00Z' },
  ...extra,
});
const CS = {
  since: '2026-11-15',
  status: 'ok',
  observed_days: 24,
  change_days: 1,
  unchanged: false,
  events: [{ day: '2026-11-28', kinds: ['schema_changed', 'tool_names_changed'], server_version: { from: '1.4.0', to: '1.5.0' }, tool_count: { from: 7, to: 8 }, names_added: ['export_pdf'], names_removed: [], compared_with: '2026-11-27' }],
  message: 'Since 2026-11-15 (24 days observed): tool definitions changed on 1 day. 2026-11-28: added `export_pdf`, version 1.4.0 → 1.5.0.',
  note: 'Dated differences … Not an assessment of the change.',
};

describe('since 값 거르기', () => {
  test('날짜·7d·30d·90d·first 만, 나머지는 null', async () => {
    const { sinceOf } = await load();
    for (const ok of ['2026-11-15', '7d', '30D', '90d', 'first', ' 7d ']) assert.ok(sinceOf(ok), ok);
    for (const bad of [undefined, '', 'yesterday', '14d', '2026-11-15T00:00', '"><script>', ['7d', 'x']]) {
      if (Array.isArray(bad)) assert.equal(sinceOf(bad), '7d');
      else assert.equal(sinceOf(bad), null, String(bad));
    }
  });
});

describe('서버 페이지: Changed since', () => {
  test('단추 셋 + 날짜 칸(최소·최대일), 고른 단추는 링크 아님, 시간 칸 없음', async () => {
    const { sinceControls, SINCE_FLOOR_DAY } = await load();
    const h = sinceControls(`/servers/${NAME}`, '30d', '2026-12-10');
    assert.match(h, /href="\/servers\/io\.github\.acme\/since-one\?since=7d#changed-since">Last 7 days<\/a>/);
    assert.match(h, /<strong>Last 30 days<\/strong>/);
    assert.match(h, /href="[^"]*\?since=first#changed-since">From the first comparison<\/a>/);
    assert.match(h, new RegExp(`type="date" min="${SINCE_FLOOR_DAY}" max="2026-12-10" value=""`));
    assert.doesNotMatch(h, /type="time"|datetime-local/);
    assert.match(h, /Observed once a day \(UTC\)/);
    assert.match(sinceControls('/x', '2026-11-15', '2026-12-10'), /value="2026-11-15"/);
  });

  test('changes_since 를 그린다: 문장, 날짜별 변경, 추가 도구, 버전', async () => {
    const { sinceResult } = await load();
    const h = sinceResult(CS);
    assert.match(h, /<h3>What changed since 2026-11-15\?<\/h3>/);
    assert.match(h, /<strong>Since 2026-11-15 \(24 days observed\)/);
    assert.match(h, /<strong>2026-11-28<\/strong>: input or output schemas changed, tool names changed; added <code>export_pdf<\/code>; tool count 7 → 8; server version 1\.4\.0 → 1\.5\.0/);
    assert.equal(sinceResult(null), '');
    assert.equal(sinceResult({ since: 'bad' }), '');
  });

  test('이상한 문자열은 이스케이프', async () => {
    const { sinceResult } = await load();
    const h = sinceResult({ ...CS, events: [{ ...CS.events[0], names_added: ['<img src=x>'], remote_host: '"><b>' }] });
    assert.doesNotMatch(h, /<img src=x>|"><b>/);
    assert.match(h, /&lt;img src=x&gt;/);
  });

  test('페이지에 절이 들어가고, ?since 화면은 색인하지 않는다', async () => {
    const { renderServerPage } = await load();
    const p = renderServerPage(NAME, base({ changes_since: CS }), { since: '2026-11-15', today: '2026-12-10' })!;
    assert.match(p.html, /<section id="changed-since"><h2>Has it changed since a day you choose\?<\/h2>/);
    assert.match(p.html, /What changed since 2026-11-15\?/);
    assert.equal(p.noindex, true);
    const plain = renderServerPage(NAME, base(), { today: '2026-12-10' })!;
    assert.match(plain.html, /id="changed-since"/); // 단추는 늘 보인다
    assert.doesNotMatch(plain.html, /What changed since/);
    assert.equal(plain.noindex, false);
  });

  test('관찰 기록이 없는 서버에는 절을 넣지 않는다', async () => {
    const { renderServerPage } = await load();
    const p = renderServerPage(NAME, base({ status: undefined }))!;
    assert.doesNotMatch(p.html, /id="changed-since"/);
  });
});

describe('검색창 날짜 칸', () => {
  test('선택 칸, 비워 두면 기존 검색과 같다', async () => {
    const { searchForm } = await load();
    const h = searchForm('', null, '2026-12-10');
    assert.match(h, /<label for="lowdown-since">Changed since \(optional\)<\/label><input id="lowdown-since" name="since" type="date" min="2026-10-21" max="2026-12-10" value="">/);
    assert.doesNotMatch(h, /required/);
    assert.match(searchForm('x', '2026-11-15', '2026-12-10'), /value="2026-11-15"/);
  });

  test('날짜가 있으면 결과 링크가 그날 이후 화면으로 간다', async () => {
    const { renderSearch, planSearch } = await load();
    const found = { total: 1, results: [{ name: NAME, state: 'answered', latest_check: '2026-12-09T00:00:00Z' }] };
    const h = renderSearch('postgres', planSearch('postgres'), found, '2026-11-15');
    assert.match(h, /href="\/servers\/io\.github\.acme\/since-one\?since=2026-11-15#changed-since"/);
    assert.match(h, /open to see changes since 2026-11-15/);
    const plain = renderSearch('postgres', planSearch('postgres'), found);
    assert.match(plain, /href="\/servers\/io\.github\.acme\/since-one"/);
  });
});
