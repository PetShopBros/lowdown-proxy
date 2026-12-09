// stdio 샌드박스 결과 표시 (api/page.ts "stdio 샌드박스 결과" 절, 2026-12-08 공개)
// 조회 API 응답의 sandbox·sandbox_note·sandbox_terms 를 그대로 그리는지, 없으면 그리지 않는지, 이상한 값은 버리는지.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

type Mod = {
  SANDBOX_OUTCOME_TEXT: Record<string, string>;
  sandboxRows: (j: Record<string, unknown>) => Array<Record<string, unknown>>;
  sandboxResultText: (r: Record<string, unknown>) => string;
  sandboxGlanceRow: (j: Record<string, unknown>) => [string, string, string | null] | null;
  secSandbox: (j: Record<string, unknown>, emptyText?: string | null) => string;
  evidenceSnapshot: (name: string, j: Record<string, unknown>) => Record<string, any>;
  atAGlance: (j: Record<string, unknown>) => string;
  renderServerPage: (name: string, j: Record<string, unknown>) => { html: string; noindex: boolean } | null;
  renderMenuPage: (name: string, menu: string, j: Record<string, unknown>) => string | null;
  menuOf: (raw: unknown) => string | null;
  MENU_PAGES: ReadonlyArray<{ id: string }>;
};
const load = async () => (await import('../api/page.ts' as string)) as Mod;

const NAME = 'io.github.acme/stdio-one';
const sbRow = (o: Record<string, unknown> = {}) => ({ registry: 'npm', name: 'acme-mcp', version: '1.2.3', tested_as: ['declared', 'npm_latest'], outcome: 'ok', reached_level: 2, tool_count: 4, install_scripts: false, observed_at: '2026-12-01T06:47:00Z', runner_version: '0.3.0', ...o });
const base = (extra: Record<string, unknown> = {}) => ({
  target: `mcp:${NAME}`,
  message: 'm',
  registry: { listed: true, name: NAME, declared_version: '1.2.3', status: 'active' },
  packages: [{ registry: 'npm', name: 'acme-mcp', declared_version: '1.2.3' }],
  source: { name: 'Lowdown', lookup: `https://lowdown-proxy.vercel.app/api/reputation/mcp:${NAME}`, retrieved_at: '2026-12-08T00:00:00Z' },
  ...extra,
});
const withSb = (rows: unknown[] = [sbRow()]) => base({ sandbox: rows, sandbox_note: 'NOTE-TEXT', sandbox_terms: 'TERMS-TEXT' });

describe('샌드박스 표시: 값 다루기', () => {
  test('outcome 문장은 조회 API 의 허용 목록 19개와 같은 이름을 모두 갖는다', async () => {
    const { SANDBOX_OUTCOME_TEXT } = await load();
    const rep = (await import('../api/reputation/[target].ts' as string)) as { SANDBOX_OUTCOMES: Set<string> };
    assert.deepEqual(Object.keys(SANDBOX_OUTCOME_TEXT).sort(), [...rep.SANDBOX_OUTCOMES].sort());
  });

  test('모르는 outcome·레지스트리·이름 모양, 프로토타입 이름은 버린다', async () => {
    const { sandboxRows } = await load();
    const rows = sandboxRows({ sandbox: [sbRow(), sbRow({ outcome: 'toString' }), sbRow({ outcome: 'pwned' }), sbRow({ registry: 'oci' }), sbRow({ name: '<script>' }), null, 'x'] });
    assert.equal(rows.length, 1);
    assert.deepEqual(sandboxRows({}), []);
    assert.deepEqual(sandboxRows({ sandbox: 'nope' }), []);
  });

  test('결과 문장: ok 는 도구 수, 설치 스크립트 선언은 덧붙임, 그 밖은 outcome 뜻만', async () => {
    const { sandboxResultText } = await load();
    assert.equal(sandboxResultText(sbRow()), 'answered initialize and tools/list (4 tools)');
    assert.equal(sandboxResultText(sbRow({ tool_count: 1 })), 'answered initialize and tools/list (1 tool)');
    assert.equal(sandboxResultText(sbRow({ outcome: 'exited', tool_count: null, install_scripts: true })), 'process ended before answering initialize; declares install scripts, which were not run');
    assert.match(sandboxResultText(sbRow({ outcome: 'install_no_matching_dist' })), /no installable wheel/);
  });
});

describe('샌드박스 표시: 서버 기록 페이지', () => {
  test('결과가 있으면 절·표·설명·공개 조건을 그리고, 값은 이스케이프한다', async () => {
    const { secSandbox } = await load();
    const h = secSandbox(withSb([sbRow({ version: '1.2.3', registry: 'pypi', name: 'acme_mcp', tested_as: ['pypi_latest'] })]));
    assert.match(h, /<h2>Does its declared package start\? \(stdio sandbox\)<\/h2>/);
    assert.match(h, /pypi: <code>acme_mcp<\/code>/);
    assert.match(h, /PyPI latest/);
    assert.match(h, /NOTE-TEXT/);
    assert.match(h, /TERMS-TEXT/);
    assert.match(h, /2026-12-01/);
  });

  test('결과가 없으면 서버 기록 페이지에는 아무것도 그리지 않고, stdio 메뉴 페이지에는 없음을 적는다', async () => {
    const { secSandbox, renderServerPage, renderMenuPage } = await load();
    assert.equal(secSandbox(base()), '');
    const page = renderServerPage(NAME, base());
    assert.ok(page);
    assert.doesNotMatch(page!.html, /stdio sandbox\)<\/h2>/);
    const menu = renderMenuPage(NAME, 'stdio', base());
    assert.ok(menu);
    assert.match(menu!, /No sandbox result is recorded/);
  });

  test('서버 기록 페이지·install-check 메뉴·stdio 메뉴 페이지에 같은 절이 나온다', async () => {
    const { renderServerPage, renderMenuPage, menuOf, MENU_PAGES } = await load();
    const j = withSb();
    assert.match(renderServerPage(NAME, j)!.html, /stdio sandbox\)<\/h2>/);
    assert.match(renderMenuPage(NAME, 'install-check', j)!, /stdio sandbox\)<\/h2>/);
    assert.match(renderMenuPage(NAME, 'stdio', j)!, /stdio sandbox\)<\/h2>/);
    assert.equal(menuOf('stdio'), 'stdio');
    assert.ok(MENU_PAGES.some((m) => m.id === 'stdio'));
  });

  test('At a glance: 결과가 있을 때만 한 줄, 여럿이면 두 개와 나머지 수', async () => {
    const { sandboxGlanceRow, atAGlance } = await load();
    assert.equal(sandboxGlanceRow(base()), null);
    const one = sandboxGlanceRow(withSb())!;
    assert.equal(one[0], 'Declared package started in a sandbox (stdio)');
    assert.match(one[1], /^npm: acme-mcp 1\.2\.3: answered initialize and tools\/list \(4 tools\)$/);
    assert.equal(one[2], '2026-12-01');
    const three = sandboxGlanceRow(withSb([sbRow(), sbRow({ version: '1.2.4' }), sbRow({ version: '1.2.5' })]))!;
    assert.match(three[1], /; 1 more below$/);
    const glance = atAGlance({ ...withSb(), status: { state: 'answered', latest_check: '2026-12-07', checks_30d: { observed: 1, answered: 1 } } });
    assert.match(glance, /started in a sandbox \(stdio\)/);
  });
});

describe('샌드박스 표시: Evidence Snapshot', () => {
  test('결과가 있으면 checks.stdio_sandbox = checked + 행 그대로 + terms, 없으면 not_checked. not_checked 목록에서는 빠진다', async () => {
    const { evidenceSnapshot } = await load();
    const ev = evidenceSnapshot(NAME, withSb());
    assert.equal(ev.checks.stdio_sandbox.result, 'checked');
    assert.equal(ev.checks.stdio_sandbox.items.length, 1);
    assert.equal(ev.checks.stdio_sandbox.items[0].outcome, 'ok');
    assert.equal(ev.checks.stdio_sandbox.terms, 'TERMS-TEXT');
    assert.equal(evidenceSnapshot(NAME, base()).checks.stdio_sandbox.result, 'not_checked');
    assert.equal(ev.not_checked.some((x: any) => x.item === 'stdio_sandbox'), false);
    assert.equal(ev.not_checked.some((x: any) => x.item === 'radar'), false); // 2026-12-10 공개 → checks.radar
  });
});
