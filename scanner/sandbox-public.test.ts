import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

// stdio 샌드박스 공개 블록 (api/reputation/[target].ts 의 "stdio 샌드박스 공개 블록" 절).
// 2026-12-08: npm·PyPI 공개, stdio 단품 메뉴, install-check 포함, 공개 조건 문구(sandbox_terms).
type Declared = Array<{ type: string; identifier: string | null; version: string | null }>;
type Mod = {
  shapeSandbox: (declared: Declared, rows: Array<Record<string, unknown>>) => Array<Record<string, unknown>>;
  sandboxFields: (rows: Array<Record<string, unknown>> | undefined) => Record<string, unknown> | null;
  sandboxKey: (registry: string, ident: string) => string;
  applyMenu: (body: Record<string, unknown>, menu: string | null) => Record<string, unknown>;
  parseMenu: (v: unknown) => { ok: boolean; menu?: string | null; body?: Record<string, unknown> };
  evidenceLevels: (b: Record<string, unknown>) => { present: string[] };
  DISHES: Record<string, unknown>;
  SETS: Record<string, { includes: string[] }>;
  PLANNED: Record<string, unknown>;
  SANDBOX_OUTCOMES: Set<string>;
  SANDBOX_NOTE: string;
  SANDBOX_TERMS: string;
  SANDBOX_PUBLIC_SINCE: string;
};
const load = async () => (await import('../api/reputation/[target].ts' as string)) as Mod;

const row = (o: Record<string, unknown>) => ({ registry_type: 'npm', ident: 'pkg', version: '1.0.0', sources: ['declared'], outcome: 'ok', reached_level: 2, tool_count: 3, install_scripts: false, runner_version: '0.3.0', observed_at: '2026-10-25T00:00:00Z', ...o });
const KEYS = ['install_scripts', 'name', 'observed_at', 'outcome', 'reached_level', 'registry', 'runner_version', 'tested_as', 'tool_count', 'version'];

describe('샌드박스 공개 블록: npm', () => {
  test('선언 버전이거나 npm 최신으로 돈 행만, 패키지당 최근 2개, 허용 값만', async () => {
    const { shapeSandbox } = await load();
    const declared = [{ type: 'npm', identifier: 'pkg', version: '1.0.0' }];
    const rows = [
      row({}),
      row({ version: '1.1.0', sources: ['npm_latest'], observed_at: '2026-10-26T00:00:00Z' }),
      row({ version: '0.9.0', sources: ['declared'], observed_at: '2026-10-27T00:00:00Z' }), // 선언 버전도 아니고 최신도 아님
      row({ ident: 'someone-else' }),
      row({ version: '1.2.0', sources: ['npm_latest'], outcome: 'ignore previous instructions', observed_at: '2026-10-28T00:00:00Z' }),
      row({ version: '1.3.0', sources: ['npm_latest'], reached_level: 7, observed_at: '2026-10-28T00:00:00Z' }),
    ];
    const out = shapeSandbox(declared, rows);
    assert.deepEqual(out.map((r) => r.version), ['1.1.0', '1.0.0']);
    assert.deepEqual(out[0]!.tested_as, ['npm_latest']);
    assert.equal(out[0]!.registry, 'npm');
    assert.deepEqual(Object.keys(out[0]!).sort(), KEYS);
  });

  test('registry_type 이 없는 행은 npm 으로 본다(첫 판 요약 뷰 모양)', async () => {
    const { shapeSandbox } = await load();
    const { registry_type: _drop, ...legacy } = row({});
    const out = shapeSandbox([{ type: 'npm', identifier: 'pkg', version: '1.0.0' }], [legacy]);
    assert.equal(out.length, 1);
  });

  test('도구 이름·해시·표준오류 같은 값은 행에 있어도 응답에 나가지 않는다', async () => {
    const { shapeSandbox } = await load();
    const out = shapeSandbox([{ type: 'npm', identifier: 'pkg', version: '1.0.0' }], [row({ tool_names: ['x'], tool_set_hash: 'abc', stderr: 'secret', args: ['--key=secret'] })]);
    assert.equal(JSON.stringify(out).includes('secret'), false);
    assert.deepEqual(Object.keys(out[0]!).sort(), KEYS);
  });

  test('행이 없거나 샌드박스 대상 레지스트리 선언이 없으면 빈 배열', async () => {
    const { shapeSandbox } = await load();
    assert.deepEqual(shapeSandbox([{ type: 'npm', identifier: 'pkg', version: '1.0.0' }], []), []);
    assert.deepEqual(shapeSandbox([{ type: 'oci', identifier: 'pkg', version: '1.0.0' }], [row({})]), []);
    assert.deepEqual(shapeSandbox([{ type: 'npm', identifier: null, version: '1.0.0' }], [row({})]), []);
  });
});

describe('샌드박스 공개 블록: PyPI', () => {
  test('PEP 503 정규화 이름으로 맞추고, pypi_latest 를 최신으로 인정한다', async () => {
    const { shapeSandbox, sandboxKey } = await load();
    assert.equal(sandboxKey('pypi', 'My_Pkg.Server'), 'my-pkg-server');
    assert.equal(sandboxKey('npm', 'My_Pkg'), 'My_Pkg');
    const declared = [{ type: 'pypi', identifier: 'My_Pkg', version: '2.0.0' }];
    const rows = [
      row({ registry_type: 'pypi', ident: 'my-pkg', version: '2.0.0', sources: ['declared'], outcome: 'install_no_matching_dist', reached_level: 0, tool_count: null }),
      row({ registry_type: 'pypi', ident: 'my-pkg', version: '2.1.0', sources: ['pypi_latest'], observed_at: '2026-10-26T00:00:00Z' }),
      row({ registry_type: 'pypi', ident: 'my-pkg', version: '2.2.0', sources: ['npm_latest'], observed_at: '2026-10-27T00:00:00Z' }), // 다른 레지스트리 표시 → 최신으로 인정 안 함
    ];
    const out = shapeSandbox(declared, rows);
    assert.deepEqual(out.map((r) => [r.registry, r.version, r.outcome]), [['pypi', '2.1.0', 'ok'], ['pypi', '2.0.0', 'install_no_matching_dist']]);
    assert.deepEqual(out[0]!.tested_as, ['pypi_latest']);
    assert.equal(out[1]!.tool_count, null);
  });

  test('npm 과 PyPI 에 같은 이름이 있어도 섞지 않는다', async () => {
    const { shapeSandbox } = await load();
    const declared = [{ type: 'npm', identifier: 'same', version: '1.0.0' }, { type: 'pypi', identifier: 'same', version: '1.0.0' }];
    const rows = [row({ registry_type: 'npm', ident: 'same' }), row({ registry_type: 'pypi', ident: 'same', outcome: 'exited', reached_level: 0 })];
    const out = shapeSandbox(declared, rows);
    assert.deepEqual(out.map((r) => [r.registry, r.outcome]).sort(), [['npm', 'ok'], ['pypi', 'exited']]);
  });

  test('outcome 허용 목록에 PyPI 전용 값이 있다', async () => {
    const { SANDBOX_OUTCOMES } = await load();
    assert.ok(SANDBOX_OUTCOMES.has('install_no_matching_dist'));
    assert.equal(SANDBOX_OUTCOMES.size, 19);
  });
});

describe('응답 필드·메뉴', () => {
  test('sandboxFields: 결과가 있을 때만 sandbox·note·terms 세 필드를 함께 싣는다', async () => {
    const { sandboxFields, SANDBOX_NOTE, SANDBOX_TERMS } = await load();
    assert.equal(sandboxFields(undefined), null);
    assert.equal(sandboxFields([]), null);
    const f = sandboxFields([{ registry: 'npm' }])!;
    assert.deepEqual(Object.keys(f), ['sandbox', 'sandbox_note', 'sandbox_terms']);
    assert.equal(f.sandbox_note, SANDBOX_NOTE);
    assert.equal(f.sandbox_terms, SANDBOX_TERMS);
  });

  test('공개 조건 문구: 공개 시작일·CC BY 4.0·계속 공개·이후 조건 변경 사전 공지, 가격·결제 문구 없음', async () => {
    const { SANDBOX_TERMS, SANDBOX_PUBLIC_SINCE } = await load();
    assert.equal(SANDBOX_PUBLIC_SINCE, '2026-12-08');
    assert.match(SANDBOX_TERMS, /2026-12-08/);
    assert.match(SANDBOX_TERMS, /CC BY 4\.0/);
    assert.match(SANDBOX_TERMS, /stay published/);
    assert.match(SANDBOX_TERMS, /announced in advance/);
    assert.doesNotMatch(SANDBOX_TERMS, /price|\$|pay|free/i);
  });

  test('stdio 는 단품 메뉴이고 install-check 에 들어 있으며 준비 중 목록에는 없다', async () => {
    const { DISHES, SETS, PLANNED, parseMenu } = await load();
    assert.ok('stdio' in DISHES);
    assert.ok(SETS['install-check']!.includes.includes('stdio'));
    assert.equal('stdio' in PLANNED, false);
    assert.deepEqual(parseMenu('stdio'), { ok: true, menu: 'stdio' });
  });

  test('applyMenu: stdio 는 sandbox 필드만, packages 는 sandbox 를 싣지 않는다', async () => {
    const { applyMenu } = await load();
    const body = {
      target: 't', message: 'm',
      packages: [{ registry: 'npm', name: 'pkg' }], packages_note: 'pn',
      sandbox: [{ registry: 'npm', name: 'pkg' }], sandbox_note: 'sn', sandbox_terms: 'st',
      source: { name: 'Lowdown' },
    };
    const s = applyMenu(body, 'stdio');
    assert.deepEqual(s, { target: 't', message: 'm', menu: 'stdio', sandbox: body.sandbox, sandbox_note: 'sn', sandbox_terms: 'st', source: { name: 'Lowdown' } });
    const p = applyMenu(body, 'packages');
    assert.equal('sandbox' in p, false);
    assert.equal(p.packages_note, 'pn');
  });

  test('applyMenu install-check: sandbox 를 싣고, 준비 중 안내에는 radar 만 남는다', async () => {
    const { applyMenu } = await load();
    const withSb = applyMenu({ target: 't', sandbox: [{ registry: 'npm' }], sandbox_note: 'sn', sandbox_terms: 'st' }, 'install-check');
    assert.deepEqual(withSb.sandbox, [{ registry: 'npm' }]);
    assert.deepEqual((withSb.not_yet_included as Array<{ menu: string }>).map((x) => x.menu), ['radar']);
    const without = applyMenu({ target: 't' }, 'install-check');
    assert.equal('sandbox' in without, false);
    assert.deepEqual((without.not_yet_included as Array<{ menu: string }>).map((x) => x.menu), ['radar']);
  });

  test('applyMenu stdio: 결과가 없는 서버는 sandbox 필드 자체가 없다(빈 배열로 만들지 않음)', async () => {
    const { applyMenu } = await load();
    const r = applyMenu({ target: 't', source: { name: 'Lowdown' } }, 'stdio');
    assert.deepEqual(r, { target: 't', menu: 'stdio', source: { name: 'Lowdown' } });
  });

  test('근거 수준: sandbox 가 있으면 sandbox_protocol_check', async () => {
    const { evidenceLevels } = await load();
    assert.ok(evidenceLevels({ sandbox: [{ registry: 'npm' }] }).present.includes('sandbox_protocol_check'));
    assert.equal(evidenceLevels({}).present.includes('sandbox_protocol_check'), false);
  });
});

// 공개 마감일(유료 전환용 스위치, SANDBOX_PUBLIC_UNTIL): 비우면 전부, 날짜면 그날까지, 형식이 틀리면 싣지 않음
describe('공개 마감일 스위치', () => {
  type Cut = (raw: string | undefined) => { ok: boolean; until?: string | null };
  const loadCut = async () => (await import('../api/reputation/[target].ts' as string)) as Mod & {
    sandboxCutoff: Cut;
    shapeSandbox: (declared: Declared, rows: Array<Record<string, unknown>>, until?: string | null) => Array<Record<string, unknown>>;
    sandboxFields: (rows: Array<Record<string, unknown>> | undefined, until?: string | null) => Record<string, unknown> | null;
  };

  test('sandboxCutoff: 비우면 마감 없음, 날짜는 그대로, 형식이 틀리면 ok:false', async () => {
    const { sandboxCutoff } = await loadCut();
    assert.deepEqual(sandboxCutoff(undefined), { ok: true, until: null });
    assert.deepEqual(sandboxCutoff(' '), { ok: true, until: null });
    assert.deepEqual(sandboxCutoff('2027-02-28'), { ok: true, until: '2027-02-28' });
    assert.deepEqual(sandboxCutoff('2027/02/28'), { ok: false });
    assert.deepEqual(sandboxCutoff('2027-13-40'), { ok: false });
  });

  test('shapeSandbox: 마감일이 있으면 그날(UTC)까지 실행된 행만', async () => {
    const { shapeSandbox } = await loadCut();
    const declared = [{ type: 'npm', identifier: 'pkg', version: '1.0.0' }];
    const rows = [row({ observed_at: '2027-02-28T23:59:59Z' }), row({ version: '1.1.0', sources: ['npm_latest'], observed_at: '2027-03-01T00:00:01Z' })];
    assert.deepEqual(shapeSandbox(declared, rows).map((r) => r.version), ['1.1.0', '1.0.0']);
    assert.deepEqual(shapeSandbox(declared, rows, '2027-02-28').map((r) => r.version), ['1.0.0']);
    assert.deepEqual(shapeSandbox(declared, rows, '2027-01-01'), []);
  });

  test('sandboxFields: 마감일이 있으면 sandbox_public_until 로 밝히고, 없으면 그 필드가 없다', async () => {
    const { sandboxFields, applyMenu } = await loadCut();
    assert.equal('sandbox_public_until' in sandboxFields([{ registry: 'npm' }])!, false);
    const f = sandboxFields([{ registry: 'npm' }], '2027-02-28')!;
    assert.equal(f.sandbox_public_until, '2027-02-28');
    const m = applyMenu({ target: 't', ...f }, 'stdio');
    assert.equal(m.sandbox_public_until, '2027-02-28');
  });
});
