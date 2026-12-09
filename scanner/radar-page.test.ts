// 레이다 기록 표시 (api/page.ts "레이다 기록" 절, 2026-12-10 공개)
// 조회 API 응답의 radar·radar_note·radar_terms 를 그대로 그리는지, 없으면 그리지 않는지, 이상한 값은 버리는지.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

type Mod = {
  radarRows: (j: Record<string, unknown>) => Array<Record<string, unknown>>;
  radarEvidenceText: (e: unknown) => string;
  radarGlanceRow: (j: Record<string, unknown>) => [string, string, string | null] | null;
  secRadar: (j: Record<string, unknown>, emptyText?: string | null) => string;
  evidenceSnapshot: (name: string, j: Record<string, unknown>) => Record<string, any>;
  atAGlance: (j: Record<string, unknown>) => string;
  renderServerPage: (name: string, j: Record<string, unknown>, opts?: Record<string, unknown>) => { html: string; noindex: boolean } | null;
  renderMenuPage: (name: string, menu: string, j: Record<string, unknown>) => string | null;
  menuOf: (raw: unknown) => string | null;
};
const load = async () => (await import('../api/page.ts' as string)) as Mod;

const NAME = 'io.github.acme/radar-one';
const rec = (o: Record<string, unknown> = {}) => ({ day: '2026-12-03', rule: 'R2_changed_same_server_version', rule_version: 1, subject_kind: 'server', subject: NAME, means: 'Tool definitions changed while the server version stayed the same.', evidence: { kinds: ['desc'], server_version: '1.2.3', unchanged_comparisons_before: 9 }, ...o });
const base = (extra: Record<string, unknown> = {}) => ({
  target: `mcp:${NAME}`,
  message: 'm',
  status: { state: 'answered', latest_check: '2026-12-09', checks_30d: { observed: 30, answered: 30, auth_required: 0, no_response: 0, mixed: 0 } },
  registry: { listed: true, name: NAME, declared_version: '1.2.3', status: 'active' },
  source: { name: 'Lowdown', lookup: `https://lowdown-proxy.vercel.app/api/reputation/mcp:${NAME}`, retrieved_at: '2026-12-10T00:00:00Z' },
  ...extra,
});
const withRd = (rows: unknown[] = [rec(), rec({ day: '2026-12-01', rule: 'P1_npm_deprecated', subject_kind: 'npm', subject: 'acme-mcp', evidence: { version: '1.0.0' } })]) =>
  base({ radar: rows, radar_note: 'RADAR-NOTE', radar_terms: 'RADAR-TERMS' });

describe('레이다 표시', () => {
  test('행 거르기: 모르는 규칙 모양·이상한 대상·날짜 없는 행은 버린다', async () => {
    const { radarRows } = await load();
    assert.equal(radarRows(withRd()).length, 2);
    assert.equal(radarRows(withRd([rec({ rule: 'toString' }), rec({ subject: '<script>' }), rec({ day: 'x' })])).length, 0);
    assert.equal(radarRows(base()).length, 0);
  });

  test('증거 문장: 알려진 키만, from→to', async () => {
    const { radarEvidenceText } = await load();
    assert.equal(radarEvidenceText({ kinds: ['schema', 'names'], tool_count: { from: 6, to: 5 }, secret: 'x' }), 'changed: schema, names; tool count: 6 → 5');
    assert.equal(radarEvidenceText(null), '');
  });

  test('서버 페이지: 절·한눈에 보기 줄, 메모·조건 문장, 기록이 없으면 절 없음', async () => {
    const { renderServerPage, atAGlance, radarGlanceRow } = await load();
    const p = renderServerPage(NAME, withRd(), { today: '2026-12-10' })!;
    assert.match(p.html, /<h2>Did a fixed rule mark something\? \(radar\)<\/h2>/);
    assert.match(p.html, /<code>R2_changed_same_server_version<\/code>/);
    assert.match(p.html, /changed: desc; server version: 1\.2\.3; unchanged before: 9/);
    assert.match(p.html, /npm: <code>acme-mcp<\/code>/);
    assert.match(p.html, /RADAR-NOTE/);
    assert.match(p.html, /RADAR-TERMS/);
    assert.deepEqual(radarGlanceRow(withRd()), ['Radar records (fixed rules)', '2 records; latest: R2_changed_same_server_version', '2026-12-03']);
    assert.match(atAGlance(withRd()), /Radar records \(fixed rules\)/);
    const none = renderServerPage(NAME, base(), { today: '2026-12-10' })!;
    assert.doesNotMatch(none.html, /\(radar\)<\/h2>/);
  });

  test('메뉴 페이지 radar: 없으면 없음을 적고, install-check 에도 절이 들어간다', async () => {
    const { renderMenuPage, menuOf } = await load();
    assert.equal(menuOf('radar'), 'radar');
    assert.match(renderMenuPage(NAME, 'radar', base())!, /No radar record for this server/);
    assert.match(renderMenuPage(NAME, 'radar', withRd())!, /R2_changed_same_server_version/);
    assert.match(renderMenuPage(NAME, 'install-check', withRd())!, /\(radar\)<\/h2>/);
  });

  test('증거 스냅숏: checks.radar = checked + 행 + terms, 없으면 not_checked, not_checked 목록에서는 빠진다', async () => {
    const { evidenceSnapshot } = await load();
    const ev = evidenceSnapshot(NAME, withRd());
    assert.equal(ev.checks.radar.result, 'checked');
    assert.equal(ev.checks.radar.items.length, 2);
    assert.equal(ev.checks.radar.terms, 'RADAR-TERMS');
    assert.equal(evidenceSnapshot(NAME, base()).checks.radar.result, 'not_checked');
    assert.equal(ev.not_checked.some((x: any) => x.item === 'radar'), false);
  });
});
