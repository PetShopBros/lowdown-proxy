import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { fetchRegistryTargets } from './lib.ts';
import { diffRegistry } from './registry-diff.ts';
import { descriptionRows, fetchKnownDescHashes, insertDescriptions, MAX_DESC_BYTES } from './registry-desc.ts';
import { SPECS } from './private-archive-lib.ts';

const CTX = { now: '2026-12-20T01:20:00.000Z', scanRunId: '00000000-0000-0000-0000-000000000001' };
const CFG = { url: 'https://db.example', key: 'sb_secret' };
const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const texts = (...list: string[]) => new Map(list.map((s) => [hash(s), s]));

describe('Registry 소개문 원문 보관', () => {
  test('이미 있는 것은 빼고, 해시 순', () => {
    const r = descriptionRows(texts('메일을 보낸다 📮', 'old', 'weather'), new Set([hash('old')]), CTX);
    assert.equal(r.distinct, 3);
    assert.equal(r.skipped, 0);
    assert.deepEqual(r.rows.map((x) => x.body).sort(), ['weather', '메일을 보낸다 📮'].sort());
    assert.deepEqual(r.rows.map((x) => x.desc_hash), r.rows.map((x) => x.desc_hash).sort());
    const mail = r.rows.find((x) => x.body.startsWith('메일'))!;
    assert.deepEqual(mail, { desc_hash: hash('메일을 보낸다 📮'), body: '메일을 보낸다 📮', byte_size: Buffer.byteLength('메일을 보낸다 📮'), first_seen_at: CTX.now, first_scan_run_id: CTX.scanRunId });
  });

  test('DB 가 받지 못하는 값·너무 큰 값은 건너뛰고 센다, 해시가 어긋나면 오류', () => {
    const r = descriptionRows(texts('x\u0000y', 'bad \ud800 end', 'x'.repeat(MAX_DESC_BYTES + 1), 'ok'), new Set(), CTX);
    assert.equal(r.skipped, 3);
    assert.deepEqual(r.rows.map((x) => x.body), ['ok']);
    assert.throws(() => descriptionRows(new Map([['a'.repeat(16), 'other']]), new Set(), CTX), /hash mismatch/);
  });

  test('Registry 목록에서 원문을 받되, 비교 기록(상태·이벤트)에는 원문이 들어가지 않는다', async () => {
    const entry = (name: string, description: string) => ({ server: { name, version: '1', description, remotes: [{ type: 'streamable-http', url: 'https://a.com/mcp' }] }, _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active', isLatest: true } } });
    const fetchImpl = (async () => new Response(JSON.stringify({ servers: [entry('x/a', 'SECRET-TEXT'), entry('x/b', 'SECRET-TEXT'), entry('x/c', '')], metadata: {} }), { status: 200 })) as unknown as typeof fetch;
    const { declarations, descriptions } = await fetchRegistryTargets({ baseUrl: 'https://reg.example', fetchImpl });
    assert.deepEqual([...descriptions], [[hash('SECRET-TEXT'), 'SECRET-TEXT']], '같은 문구는 한 번, 빈 소개문은 없음');
    assert.equal(JSON.stringify([...declarations]).includes('SECRET-TEXT'), false);
    assert.equal(declarations.get('x/a')?.descHash, hash('SECRET-TEXT'));
    const boot = diffRegistry([], declarations, CTX);
    assert.equal(JSON.stringify(boot).includes('SECRET-TEXT'), false);
    const next = diffRegistry([{ ...boot.upserts[0]!, desc_hash: 'b'.repeat(16) }], declarations, CTX);
    assert.equal(next.counts.description, 1);
    assert.equal(JSON.stringify(next).includes('SECRET-TEXT'), false);
  });

  test('이미 있는 해시 읽기: 끝까지 페이지를 넘기고, 실패는 오류', async () => {
    const all = Array.from({ length: 5 }, (_, i) => String(i).repeat(16));
    const fetchImpl = (async (u: string) => {
      const p = new URL(u).searchParams;
      const gt = p.get('desc_hash')?.slice(3) ?? '';
      return new Response(JSON.stringify(all.filter((h) => h > gt).slice(0, Number(p.get('limit'))).map((desc_hash) => ({ desc_hash }))), { status: 200 });
    }) as unknown as typeof fetch;
    assert.deepEqual([...(await fetchKnownDescHashes(CFG, { fetchImpl, pageSize: 2 }))], all);
    await assert.rejects(fetchKnownDescHashes(CFG, { fetchImpl: (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch }), /HTTP 404/);
  });

  test('쓰기: 중복은 무시, 실패해도 오류 문구에 원문이 나오지 않는다', async () => {
    const { rows } = descriptionRows(texts('SECRET-TEXT'), new Set(), CTX);
    let path = '';
    const ok = (async (u: string) => {
      path = u;
      return new Response(null, { status: 201 });
    }) as unknown as typeof fetch;
    assert.equal(await insertDescriptions(CFG, rows, { fetchImpl: ok }), 1);
    assert.match(path, /registry_descriptions\?on_conflict=desc_hash/);
    const bad = (async () => new Response('Failing row contains (SECRET-TEXT)', { status: 400 })) as unknown as typeof fetch;
    await assert.rejects(insertDescriptions(CFG, rows, { fetchImpl: bad }), (e: Error) => /HTTP 400/.test(e.message) && !e.message.includes('SECRET'));
  });

  test('비공개: 백업 대상이고, 공개 경로 코드에는 나오지 않는다', () => {
    assert.equal(SPECS.registry_descriptions.table, 'registry_descriptions');
    assert.equal(SPECS.registry_descriptions.timeKeyset, true);
    for (const f of ['../api/reputation/%5Btarget%5D.ts', '../api/page.ts', '../api/mcp.ts', '../api/find.ts', '../api/feed.ts', './archive-lib.ts', './archive.ts', './cards.ts', './market.ts']) {
      assert.equal(readFileSync(new URL(f, import.meta.url), 'utf8').includes('registry_descriptions'), false, f);
    }
  });
});
