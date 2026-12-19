// Registry 소개문(description) 원문 보관 → registry_descriptions (비공개)
//   왜: registry_state·registry_changes 는 소개문을 해시(sha256 앞 16자)로만 남겨, 무엇이 어떻게 바뀌었는지 되짚을 수 없었다.
//   구조: 해시당 1행. 어느 서버가 언제 어떤 소개문이었는지는 이미 registry_state.desc_hash 와 registry_changes(kind='description', old/new)에 있다
//     → 이 표는 그 해시의 원문만 채운다. 같은 문구를 쓰는 서버가 많아도 한 번만 저장하고, 바뀌지 않은 날은 새 행이 없다.
//   매일 오늘 목록의 해시 중 DB 에 없는 것을 모두 넣는다(바뀐 것만 넣지 않는다) → 하루 실패해도 다음 날 채워진다.
//   원문은 등록자가 쓴 신뢰할 수 없는 문자열이다. 공개 API·페이지·데이터셋·로그로 내보내지 않는다.

import { createHash } from 'node:crypto';
import { supabaseHeaders, type SupabaseConfig } from './lib.ts';
import { postBatches, type DiffIoDeps } from './registry-diff.ts';

/** 이보다 크면 저장하지 않고 개수만 센다(Registry 규격의 소개문은 짧다) */
export const MAX_DESC_BYTES = 20_000;
const HASH16 = /^[0-9a-f]{16}$/;

export interface DescriptionRow {
  desc_hash: string;
  body: string;
  byte_size: number;
  first_seen_at: string;
  first_scan_run_id: string;
}

/** Postgres text 가 받지 못하는 값: NUL, 짝 없는 서로게이트 */
const storable = (s: string) => !s.includes('\u0000') && !/\p{Surrogate}/u.test(s);

/** 오늘 목록(해시 → 원문) 중 DB 에 없는 소개문. 저장 못 하는 것은 건너뛰고 개수만 돌려준다. 해시 순 정렬. */
export function descriptionRows(
  descriptions: ReadonlyMap<string, string>,
  known: ReadonlySet<string>,
  ctx: { now: string; scanRunId: string },
): { rows: DescriptionRow[]; distinct: number; skipped: number } {
  const rows: DescriptionRow[] = [];
  let skipped = 0;
  for (const [hash, text] of descriptions) {
    if (known.has(hash)) continue;
    const byteSize = Buffer.byteLength(text, 'utf8');
    if (!storable(text) || byteSize > MAX_DESC_BYTES) {
      skipped++;
      continue;
    }
    // 해시와 원문이 맞는 것만(비교 기록과 이어지지 않는 행을 만들지 않는다)
    if (createHash('sha256').update(text).digest('hex').slice(0, 16) !== hash) throw new Error('registry description hash mismatch');
    rows.push({ desc_hash: hash, body: text, byte_size: byteSize, first_seen_at: ctx.now, first_scan_run_id: ctx.scanRunId });
  }
  rows.sort((a, b) => (a.desc_hash < b.desc_hash ? -1 : 1));
  return { rows, distinct: descriptions.size, skipped };
}

/** 이미 있는 해시 전체(keyset). 읽기 실패는 throw. */
export async function fetchKnownDescHashes(cfg: SupabaseConfig, deps: DiffIoDeps = {}): Promise<Set<string>> {
  const f = deps.fetchImpl ?? fetch;
  const pageSize = deps.pageSize ?? 1000;
  const base = `${cfg.url.replace(/\/+$/, '')}/rest/v1/registry_descriptions`;
  const out = new Set<string>();
  let after: string | null = null;
  for (;;) {
    const qs = new URLSearchParams({ select: 'desc_hash', order: 'desc_hash.asc', limit: String(pageSize) });
    if (after !== null) qs.set('desc_hash', `gt.${after}`);
    let res: Response;
    try {
      res = await f(`${base}?${qs.toString()}`, { headers: supabaseHeaders(cfg.key, { Accept: 'application/json' }), signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new Error('registry_descriptions read failed: network');
    }
    if (!res.ok) throw new Error(`registry_descriptions read failed: HTTP ${res.status}`);
    const page = (await res.json()) as Array<{ desc_hash?: unknown }>;
    if (!Array.isArray(page)) throw new Error('registry_descriptions read failed: unexpected response');
    for (const r of page) {
      if (typeof r.desc_hash !== 'string' || !HASH16.test(r.desc_hash)) throw new Error('registry_descriptions read failed: unexpected hash');
      out.add(r.desc_hash);
    }
    if (page.length < pageSize) break;
    const last = page[page.length - 1]!.desc_hash as string;
    if (last === after) throw new Error('registry_descriptions read failed: pagination did not advance');
    after = last;
  }
  return out;
}

/** 반환값 = 보낸 행 수. 오류 문구에 응답 본문(원문이 섞일 수 있음)을 넣지 않는다 — 공개 레포의 Actions 로그로 나간다. */
export async function insertDescriptions(cfg: SupabaseConfig, rows: readonly DescriptionRow[], deps: DiffIoDeps = {}): Promise<number> {
  try {
    return await postBatches(cfg, 'registry_descriptions?on_conflict=desc_hash', rows, 'resolution=ignore-duplicates,return=minimal', { batchSize: 500, ...deps });
  } catch (e) {
    const status = /HTTP (\d{3}|network)/.exec(e instanceof Error ? e.message : '')?.[1] ?? 'unknown';
    throw new Error(`registry_descriptions write failed: HTTP ${status}`);
  }
}
