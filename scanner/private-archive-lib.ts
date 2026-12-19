// 원문 비공개 보관 — 비공개 레포(lowdown-private)에 닫힌 날(UTC)마다 JSONL.gz 1개 + MANIFEST.csv
//   대상: scanner_tool_defs(원문) / scanner_tool_set_versions / scanner_tool_flags. 모두 추가만 되고 고치지 않는 테이블.
//   2026-10-26 추가: DB 가 유일한 사본이던 기록 — reputation_lookups(조회 기록, User-Agent 포함) / interactions / reviews / sandbox_runs.
//     이 넷은 열 목록을 고정하지 않고 모든 열(select=*)을 키 이름순으로 쓴다 → 나중에 열이 늘어도 빠지지 않는다.
//   2026-12-10 추가: scanner_notable(레이다 기록) — 공개 데이터셋 radar/ 와 별도로 모든 열(id·published·created_at 포함)을 보관.
//     레이다 공개 마감일(RADAR_PUBLIC_UNTIL)을 넣은 뒤에는 이 보관이 유료 제공 원본이 된다. 하루는 created_at(쓴 시각) 기준.
//   규칙(공개 보관 archive 와 같음): 한 번 쓴 파일은 다시 쓰지 않는다. DB 행 수와 다르면 쓰지 않는다.
//   추가: 정의는 쓰기 전에 행마다 sha256(body) = def_hash 를 다시 확인한다.
//   주의: lowdown-proxy 는 공개 레포라 Actions 로그도 공개된다. 로그·오류 문구에는 개수·해시만, 원문은 절대 넣지 않는다.

import { createHash } from 'node:crypto';
import { supabaseHeaders, type SupabaseConfig } from './lib.ts';

export type PrivateDataset = 'tool_defs' | 'tool_set_versions' | 'tool_flags' | 'lookups' | 'interactions' | 'reviews' | 'sandbox_runs' | 'notable' | 'notable_ring' | 'registry_descriptions';
export const PRIVATE_DATASETS: readonly PrivateDataset[] = ['tool_defs', 'tool_set_versions', 'tool_flags', 'lookups', 'interactions', 'reviews', 'sandbox_runs', 'notable', 'notable_ring', 'registry_descriptions'];
export const PRIVATE_FROM = '2026-10-21'; // 0.5.0 첫 저장일 (도구 정의 3종)
const PROJECT_FROM = '2026-09-26'; // 0.1.0 — 조회·상호작용 기록 시작

export interface DatasetSpec {
  table: string;
  /** 하루를 가르는 시각 열 */
  timeColumn: string;
  /** keyset 정렬 키(유일) */
  key: string;
  /** 파일에 쓰는 열 — 순서 고정. null 이면 모든 열(select=*)을 키 이름순으로 */
  columns: readonly string[] | null;
  pageSize: number;
  /** 보관을 시작하는 날(UTC) */
  from: string;
  /** 닫힌 날 중 최근 며칠은 건너뛴다 — 실행이 UTC 자정을 넘겨 늦게 기록되는 행을 기다리기 위해 */
  settleDays?: number;
  /** true 면 (시각 열, 키) 순서로 페이지를 넘기고 다 읽은 뒤 키 순서로 다시 정렬한다(파일 바이트는 같다).
   *  키 순서 LIMIT 페이지는 DB 가 기본키를 표 처음부터 훑게 만든다 → 큰 표에서 시간 초과(2026-10-31 tool_defs HTTP 500).
   *  필요 인덱스: (시각 열, 키). supabase/2026-11-01_private_archive_keyset_idx.sql */
  timeKeyset?: boolean;
}

export const SPECS: Record<PrivateDataset, DatasetSpec> = {
  tool_defs: {
    table: 'scanner_tool_defs',
    timeColumn: 'first_seen_at',
    key: 'def_hash',
    columns: ['def_hash', 'tool_name', 'body', 'tool_schema_hash', 'tool_desc_hash', 'byte_size', 'first_seen_at', 'first_scan_run_id'],
    pageSize: 500,
    from: PRIVATE_FROM,
    timeKeyset: true,
  },
  tool_set_versions: {
    table: 'scanner_tool_set_versions',
    timeColumn: 'first_seen_at',
    key: 'tool_set_hash',
    columns: ['tool_set_hash', 'def_hashes', 'tool_count', 'first_seen_at', 'first_scan_run_id'],
    pageSize: 1000,
    from: PRIVATE_FROM,
    timeKeyset: true,
  },
  tool_flags: {
    table: 'scanner_tool_flags',
    timeColumn: 'created_at',
    key: 'id',
    columns: ['id', 'def_hash', 'rule_id', 'rule_version', 'evidence', 'scan_run_id', 'created_at'],
    pageSize: 1000,
    from: PRIVATE_FROM,
  },
  lookups: {
    table: 'reputation_lookups',
    timeColumn: 'created_at',
    key: 'id',
    columns: null,
    pageSize: 1000,
    from: PROJECT_FROM,
    // 2026-11-08: (created_at, id) keyset. id 순 keyset 은 pkey 로 표 전체를 훑으며 하루치를 걸러 timeout(11/7 HTTP 500).
    timeKeyset: true,
  },
  interactions: {
    table: 'interactions',
    timeColumn: 'created_at',
    key: 'id',
    columns: null,
    pageSize: 1000,
    from: PROJECT_FROM,
  },
  reviews: {
    table: 'reviews',
    timeColumn: 'created_at',
    key: 'id',
    columns: null,
    pageSize: 1000,
    from: PROJECT_FROM,
  },
  sandbox_runs: {
    table: 'sandbox_runs',
    timeColumn: 'observed_at',
    key: 'id',
    columns: null,
    pageSize: 500,
    from: '2026-10-21',
    // 샌드박스 실행은 06:47 KST(21:47 UTC)에 시작해 최대 4시간 — UTC 자정을 넘긴다
    settleDays: 1,
  },
  notable: {
    table: 'scanner_notable',
    timeColumn: 'created_at',
    key: 'id',
    columns: null,
    pageSize: 1000,
    // 레이다 첫 실행(2026-10-26). 그 앞 날짜의 기록(day 10/15~)도 created_at 은 10/26 이후라 빠지지 않는다.
    from: '2026-10-26',
    // 규칙 실행은 예약 지연으로 UTC 자정을 넘길 수 있다
    settleDays: 1,
  },
  // 2026-12-20 순환 레이다(S1~S3). 공개하지 않는 표라 이 보관이 유일한 사본이다.
  notable_ring: {
    table: 'scanner_notable_ring',
    timeColumn: 'created_at',
    key: 'id',
    columns: null,
    pageSize: 1000,
    from: '2026-12-19',
    settleDays: 1,
  },
  // 2026-12-20 Registry 소개문 원문. 공개하지 않는 표라 이 보관이 유일한 사본이다.
  registry_descriptions: {
    table: 'registry_descriptions',
    timeColumn: 'first_seen_at',
    key: 'desc_hash',
    columns: ['desc_hash', 'body', 'byte_size', 'first_seen_at', 'first_scan_run_id'],
    pageSize: 1000,
    from: '2026-12-20',
    // first_seen_at 은 목록을 받은 시각이고 쓰기는 관찰이 끝난 뒤(1~2시간)라 하루 기다린다
    settleDays: 1,
    timeKeyset: true,
  },
};

export function privatePathFor(dataset: PrivateDataset, day: string): string {
  const [y, m] = day.split('-');
  return `${dataset}/daily/${y}/${m}/${day}.jsonl.gz`;
}

/** 열 순서를 고정한 JSONL. 같은 행이면 같은 바이트. columns 가 null 이면 행의 모든 키를 이름순으로. */
export function toJsonl(columns: readonly string[] | null, rows: ReadonlyArray<Record<string, unknown>>): string {
  return (
    rows
      .map((r) => {
        const cols = columns ?? Object.keys(r).sort();
        return JSON.stringify(Object.fromEntries(cols.map((c) => [c, r[c] ?? null])));
      })
      .join('\n') + (rows.length ? '\n' : '')
  );
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** 원문 무결성: sha256(body) 가 def_hash 와 다른 행의 def_hash 목록(원문은 돌려주지 않는다). */
export function integrityFailures(rows: ReadonlyArray<Record<string, unknown>>): string[] {
  const bad: string[] = [];
  for (const r of rows) {
    const body = r.body;
    const h = r.def_hash;
    if (typeof body !== 'string' || typeof h !== 'string' || sha256(body) !== h) bad.push(typeof h === 'string' ? h.slice(0, 16) : '(no hash)');
  }
  return bad;
}

// ─────────────────────────────────────────────
// MANIFEST.csv (공개 보관과 같은 열, dataset 만 다름)
// ─────────────────────────────────────────────

export interface PrivateManifestEntry {
  dataset: PrivateDataset;
  day: string;
  path: string;
  rows: number;
  bytes: number;
  sha256: string;
  written_at: string;
}

const COLUMNS = ['dataset', 'day', 'path', 'rows', 'bytes', 'sha256', 'written_at'] as const;

export function parsePrivateManifest(text: string): PrivateManifestEntry[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (lines.length === 0) return [];
  if (lines[0] !== COLUMNS.join(',')) throw new Error('MANIFEST.csv: unexpected header');
  return lines.slice(1).map((line, i) => {
    const f = line.split(',');
    if (f.length !== COLUMNS.length) throw new Error(`MANIFEST.csv line ${i + 2}: expected ${COLUMNS.length} fields`);
    const [dataset, day, path, rows, bytes, sha, at] = f as [string, string, string, string, string, string, string];
    if (!PRIVATE_DATASETS.includes(dataset as PrivateDataset)) throw new Error(`MANIFEST.csv line ${i + 2}: unknown dataset`);
    return { dataset: dataset as PrivateDataset, day, path, rows: Number(rows), bytes: Number(bytes), sha256: sha, written_at: at };
  });
}

export function serializePrivateManifest(entries: readonly PrivateManifestEntry[]): string {
  const sorted = [...entries].sort((a, b) => (a.dataset === b.dataset ? a.day.localeCompare(b.day) : a.dataset.localeCompare(b.dataset)));
  return `${[COLUMNS.join(','), ...sorted.map((e) => [e.dataset, e.day, e.path, e.rows, e.bytes, e.sha256, e.written_at].join(','))].join('\n')}\n`;
}

/** 닫힌 날 중 아직 보관하지 않은 날. 디스크와 MANIFEST 가 어긋나면 conflicts. */
export function planPrivateDays(dataset: PrivateDataset, days: readonly string[], manifest: readonly PrivateManifestEntry[], fileExists: (p: string) => boolean): { todo: string[]; conflicts: string[] } {
  const recorded = new Set(manifest.filter((e) => e.dataset === dataset).map((e) => e.day));
  const todo: string[] = [];
  const conflicts: string[] = [];
  for (const day of days) {
    const p = privatePathFor(dataset, day);
    const inManifest = recorded.has(day);
    const onDisk = fileExists(p);
    if (inManifest && onDisk) continue;
    if (inManifest !== onDisk) conflicts.push(`${p}: ${inManifest ? 'in MANIFEST but file missing' : 'file exists but not in MANIFEST'}`);
    else todo.push(day);
  }
  return { todo, conflicts };
}

// ─────────────────────────────────────────────
// DB 읽기 — 하루치, 유일 키 keyset. 오류 문구에 응답 본문을 넣지 않는다(원문이 섞일 수 있음).
// ─────────────────────────────────────────────

export async function fetchPrivateDay(cfg: SupabaseConfig, spec: DatasetSpec, range: { start: string; end: string }, fetchImpl: typeof fetch = fetch): Promise<Array<Record<string, unknown>>> {
  const base = `${cfg.url.replace(/\/+$/, '')}/rest/v1/${spec.table}`;
  const out: Array<Record<string, unknown>> = [];
  const cols = spec.columns ? [...spec.columns] : null;
  const params = (order: string) => new URLSearchParams({ select: cols ? cols.join(',') : '*', order, limit: String(spec.pageSize) });
  const get = async (qs: URLSearchParams): Promise<Array<Record<string, unknown>>> => {
    let res: Response;
    try {
      res = await fetchImpl(`${base}?${qs.toString()}`, { headers: supabaseHeaders(cfg.key, { Accept: 'application/json' }), signal: AbortSignal.timeout(60_000) });
    } catch {
      throw new Error(`${spec.table} read failed: network`);
    }
    if (!res.ok) throw new Error(`${spec.table} read failed: HTTP ${res.status}`);
    const page = (await res.json()) as Array<Record<string, unknown>>;
    if (!Array.isArray(page)) throw new Error(`${spec.table} read failed: unexpected response`);
    return page;
  };
  const keyOf = (row: Record<string, unknown> | undefined): string | number => {
    const k = row?.[spec.key];
    if (typeof k !== 'string' && typeof k !== 'number') throw new Error(`${spec.table} read: keyset did not advance`);
    return k;
  };

  if (!spec.timeKeyset) {
    let last: string | number | null = null;
    for (;;) {
      const qs = params(`${spec.key}.asc`);
      qs.append(spec.timeColumn, `gte.${range.start}`);
      qs.append(spec.timeColumn, `lt.${range.end}`);
      if (last !== null) qs.append(spec.key, `gt.${last}`);
      const page = await get(qs);
      out.push(...page);
      if (page.length < spec.pageSize) break;
      const k = keyOf(page[page.length - 1]);
      if (last !== null && k <= last) throw new Error(`${spec.table} read: keyset did not advance`);
      last = k;
    }
    return out;
  }

  // 시간 keyset — or=(...) 를 쓰지 않는 두 단계 읽기 (2026-11-11).
  // 한 시각에 수만 행이 몰리면(11/9 tool_defs: 한 시각 49,872행) or 조건은 인덱스 조건이 못 되어
  // 페이지마다 그 시각 행을 처음부터 다시 훑다가 statement_timeout(8s)에 걸렸다.
  // (가) 시각 구간: time gte/gt + lt, 정렬 (time, key)
  // (나) 페이지가 꽉 차면 같은 시각의 남은 행: time=eq.T & key=gt.K, 정렬 key — 둘 다 (time, key) 인덱스 범위 조건.
  let lastTime: string | null = null;
  for (;;) {
    const qs = params(`${spec.timeColumn}.asc,${spec.key}.asc`);
    qs.append(spec.timeColumn, lastTime === null ? `gte.${range.start}` : `gt.${lastTime}`);
    qs.append(spec.timeColumn, `lt.${range.end}`);
    const page = await get(qs);
    out.push(...page);
    if (page.length < spec.pageSize) break;
    const lastRow = page[page.length - 1];
    const t = lastRow?.[spec.timeColumn];
    if (typeof t !== 'string' || (lastTime !== null && (t === lastTime || Date.parse(t) < Date.parse(lastTime)))) throw new Error(`${spec.table} read: keyset did not advance`);
    let last = keyOf(lastRow);
    lastTime = t;
    for (;;) {
      const tq = params(`${spec.key}.asc`);
      tq.append(spec.timeColumn, `eq.${t}`);
      tq.append(spec.key, `gt.${last}`);
      const tie = await get(tq);
      out.push(...tie);
      if (tie.length < spec.pageSize) break;
      const k = keyOf(tie[tie.length - 1]);
      if (k <= last) throw new Error(`${spec.table} read: keyset did not advance`);
      last = k;
    }
  }
  // 파일은 예전과 같은 키 순서 (같은 행이면 같은 바이트·해시)
  out.sort((a, b) => { const x = a[spec.key] as string | number; const y = b[spec.key] as string | number; return x < y ? -1 : x > y ? 1 : 0; });
  return out;
}
