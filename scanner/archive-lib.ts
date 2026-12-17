// 날짜별 보관(archive): 공개 데이터의 영구 원본.
//   - 닫힌 날(UTC, 오늘 이전)마다 파일 1개(CSV.gz). 한 번 쓴 파일은 다시 쓰지 않는다.
//   - MANIFEST.csv 에 파일마다 행 수·바이트·SHA-256 을 남긴다. 쓰기 전에 DB 행 수와 대조한다.
//   - 행이 0인 날도 헤더만 있는 파일을 남겨 "확인했고 0건"을 기록한다.
// 순수 함수(계획·직렬화)와 DB 입출력을 분리해 테스트한다.

import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { csvEscape, supabaseHeaders, type SupabaseConfig } from './lib.ts';

export type ArchiveDataset = 'observations' | 'registry_changes' | 'registry_state_snapshot' | 'observations_parquet' | 'stdio_sandbox' | 'radar' | 'erc8004_events' | 'erc8004_files';

export interface ManifestEntry {
  dataset: ArchiveDataset;
  day: string; // YYYY-MM-DD (스냅샷은 찍은 날, parquet 은 YYYY-MM)
  path: string; // 저장소 기준 상대 경로, '/' 구분
  rows: number;
  bytes: number;
  sha256: string;
  written_at: string;
}

export const MANIFEST_FILE = 'MANIFEST.csv';
export const MANIFEST_COLUMNS = ['dataset', 'day', 'path', 'rows', 'bytes', 'sha256', 'written_at'] as const;
const DATASETS: readonly ArchiveDataset[] = ['observations', 'registry_changes', 'registry_state_snapshot', 'observations_parquet', 'stdio_sandbox', 'radar', 'erc8004_events', 'erc8004_files'];

// 보관 시작일: 관찰은 첫 실행일, Registry 변경은 기준선(10/19) 다음 기록부터 존재
export const OBSERVATIONS_FROM = '2026-10-06';
export const REGISTRY_CHANGES_FROM = '2026-10-19';
// stdio 샌드박스 실행 기록: 첫 실행일(2026-10-23 UTC). 공개 2026-12-08(이반 결정) — 그날 과거분까지 한꺼번에 보관한다.
export const SANDBOX_FROM = '2026-10-23';
// 레이다 기록(scanner_notable): 가장 이른 기록일(2026-10-15, 레이다 시작 10/26 때 기존 관측으로 계산). 공개 2026-12-10(이반 결정).
export const RADAR_FROM = '2026-10-15';
// R 규칙은 다음 관측에서 확정돼 하루 늦게 쓰이고 P 규칙은 패키지 수집 뒤에 쓰인다 → 닫힌 날보다 하루 더 기다린다(오늘-2 까지).
export const RADAR_LAG_DAYS = 2;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function pathFor(dataset: ArchiveDataset, day: string): string {
  const [y, m] = day.split('-');
  switch (dataset) {
    case 'observations':
      return `scanner_observations/daily/${y}/${m}/${day}.csv.gz`;
    case 'registry_changes':
      return `registry_changes/daily/${y}/${m}/${day}.csv.gz`;
    case 'registry_state_snapshot':
      return `registry_state/snapshots/${day}.csv.gz`;
    case 'observations_parquet':
      return `scanner_observations/parquet/${day}.parquet`;
    case 'stdio_sandbox':
      return `stdio_sandbox/daily/${y}/${m}/${day}.csv.gz`;
    case 'radar':
      return `radar/daily/${y}/${m}/${day}.csv.gz`;
    case 'erc8004_events':
      return `erc8004_events/daily/${y}/${m}/${day}.csv.gz`;
    case 'erc8004_files':
      return `erc8004_files/daily/${y}/${m}/${day}.csv.gz`;
  }
}

/** from 부터 오늘(UTC) 전날까지. 오늘은 아직 닫히지 않았으므로 넣지 않는다. */
export function closedDays(from: string, now: Date): string[] {
  if (!DAY.test(from)) throw new Error(`invalid day: ${from}`);
  const today = now.toISOString().slice(0, 10);
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); ; t += 86_400_000) {
    const d = new Date(t).toISOString().slice(0, 10);
    if (d >= today) break;
    out.push(d);
  }
  return out;
}

export function dayRange(day: string): { label: string; start: string; end: string } {
  const start = new Date(`${day}T00:00:00Z`);
  const end = new Date(start.getTime() + 86_400_000);
  return { label: day, start: start.toISOString(), end: end.toISOString() };
}

export function toCsv(columns: readonly string[], rows: ReadonlyArray<Record<string, unknown>>): string {
  const lines = [columns.join(',')];
  for (const r of rows) lines.push(columns.map((c) => csvEscape(r[c])).join(','));
  return `${lines.join('\n')}\n`;
}

/** 같은 입력이면 같은 바이트(gzip 헤더 시각 0) → SHA-256 으로 재현 확인 가능 */
export function gzipFile(text: string): { data: Buffer; bytes: number; sha256: string } {
  const data = gzipSync(Buffer.from(text, 'utf8'), { level: 9 });
  return { data, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') };
}

// ─────────────────────────────────────────────
// MANIFEST.csv
// ─────────────────────────────────────────────

export function parseManifest(text: string): ManifestEntry[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (lines.length === 0) return [];
  if (lines[0] !== MANIFEST_COLUMNS.join(',')) throw new Error('MANIFEST.csv: unexpected header');
  const out: ManifestEntry[] = [];
  for (const [i, line] of lines.slice(1).entries()) {
    const f = line.split(',');
    if (f.length !== MANIFEST_COLUMNS.length) throw new Error(`MANIFEST.csv line ${i + 2}: expected ${MANIFEST_COLUMNS.length} fields`);
    const [dataset, day, path, rows, bytes, sha256, written_at] = f as [string, string, string, string, string, string, string];
    if (!DATASETS.includes(dataset as ArchiveDataset)) throw new Error(`MANIFEST.csv line ${i + 2}: unknown dataset`);
    out.push({ dataset: dataset as ArchiveDataset, day, path, rows: Number(rows), bytes: Number(bytes), sha256, written_at });
  }
  return out;
}

export function serializeManifest(entries: readonly ManifestEntry[]): string {
  // 같은 날 여러 파일(ERC-8004 이벤트 분할 파일, 2026-12-15)은 경로 순. 기존 항목은 (dataset, day) 가 유일해 순서가 바뀌지 않는다.
  const sorted = [...entries].sort((a, b) =>
    a.dataset !== b.dataset ? a.dataset.localeCompare(b.dataset) : a.day !== b.day ? a.day.localeCompare(b.day) : a.path.localeCompare(b.path),
  );
  const lines = [MANIFEST_COLUMNS.join(',')];
  for (const e of sorted) {
    for (const v of [e.dataset, e.day, e.path, e.sha256, e.written_at]) if (v.includes(',')) throw new Error('MANIFEST.csv: comma in value');
    lines.push([e.dataset, e.day, e.path, e.rows, e.bytes, e.sha256, e.written_at].join(','));
  }
  return `${lines.join('\n')}\n`;
}

export interface ArchivePlan {
  todo: string[]; // 새로 쓸 날
  conflicts: string[]; // 파일은 있는데 MANIFEST 에 없거나, MANIFEST 에는 있는데 파일이 없음 → 덮어쓰지 않고 실패
}

/** 닫힌 날 중 아직 보관하지 않은 날. 디스크와 MANIFEST 가 어긋나면 손대지 않고 conflicts 로 돌려준다. */
export function planDays(dataset: ArchiveDataset, days: readonly string[], manifest: readonly ManifestEntry[], fileExists: (path: string) => boolean): ArchivePlan {
  const recorded = new Set(manifest.filter((e) => e.dataset === dataset).map((e) => e.day));
  const todo: string[] = [];
  const conflicts: string[] = [];
  for (const day of days) {
    const p = pathFor(dataset, day);
    const inManifest = recorded.has(day);
    const onDisk = fileExists(p);
    if (inManifest && onDisk) continue;
    if (inManifest !== onDisk) conflicts.push(`${p}: ${inManifest ? 'in MANIFEST but file missing' : 'file exists but not in MANIFEST'}`);
    else todo.push(day);
  }
  return { todo, conflicts };
}

/** 이번 달 스냅샷이 아직 없으면 오늘 날짜로 하나 */
export function snapshotDue(manifest: readonly ManifestEntry[], now: Date): string | null {
  const month = now.toISOString().slice(0, 7);
  const has = manifest.some((e) => e.dataset === 'registry_state_snapshot' && e.day.startsWith(month));
  return has ? null : now.toISOString().slice(0, 10);
}

// ─────────────────────────────────────────────
// DB 입출력
// ─────────────────────────────────────────────

export interface ArchiveIoDeps {
  fetchImpl?: typeof fetch;
  pageSize?: number;
}

/** 조건에 맞는 행 수 (Content-Range 총계). 실패는 throw. */
export async function countRows(cfg: SupabaseConfig, table: string, filters: ReadonlyArray<[string, string]>, deps: ArchiveIoDeps = {}): Promise<number> {
  const f = deps.fetchImpl ?? fetch;
  const qs = new URLSearchParams({ select: '*', limit: '1' });
  for (const [k, v] of filters) qs.append(k, v);
  let res: Response;
  try {
    res = await f(`${cfg.url.replace(/\/+$/, '')}/rest/v1/${table}?${qs.toString()}`, {
      headers: supabaseHeaders(cfg.key, { Accept: 'application/json', Prefer: 'count=exact' }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new Error(`${table} count failed: network`);
  }
  if (!res.ok) throw new Error(`${table} count failed: HTTP ${res.status}`);
  const total = /\/(\d+)\s*$/.exec(res.headers.get('content-range') ?? '')?.[1];
  if (total === undefined) throw new Error(`${table} count failed: no content-range total`);
  return Number.parseInt(total, 10);
}

export function observationDayFilters(day: string): Array<[string, string]> {
  const r = dayRange(day);
  return [
    ['observed_at', `gte.${r.start}`],
    ['observed_at', `lt.${r.end}`],
  ];
}

export const REGISTRY_CHANGE_COLUMNS = ['detected_on', 'detected_at', 'scan_run_id', 'name', 'kind', 'old_value', 'new_value', 'hosts'] as const;

/** 하루치 registry_changes. (detected_on, name, kind) 가 유일하므로 name, kind 순 offset 페이지. */
export async function fetchRegistryChangesDay(cfg: SupabaseConfig, day: string, deps: ArchiveIoDeps = {}): Promise<Array<Record<string, unknown>>> {
  const f = deps.fetchImpl ?? fetch;
  const pageSize = deps.pageSize ?? 1000;
  const base = `${cfg.url.replace(/\/+$/, '')}/rest/v1/registry_changes`;
  const out: Array<Record<string, unknown>> = [];
  for (let offset = 0; ; offset += pageSize) {
    const qs = new URLSearchParams({
      select: REGISTRY_CHANGE_COLUMNS.join(','),
      detected_on: `eq.${day}`,
      order: 'name.asc,kind.asc',
      limit: String(pageSize),
      offset: String(offset),
    });
    let res: Response;
    try {
      res = await f(`${base}?${qs.toString()}`, { headers: supabaseHeaders(cfg.key, { Accept: 'application/json' }), signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new Error('registry_changes read failed: network');
    }
    if (!res.ok) throw new Error(`registry_changes read failed: HTTP ${res.status}`);
    const page = (await res.json()) as Array<Record<string, unknown>>;
    if (!Array.isArray(page)) throw new Error('registry_changes read failed: unexpected response');
    out.push(...page);
    if (page.length < pageSize) break;
  }
  return out;
}

// ─────────────────────────────────────────────
// stdio 샌드박스 실행 기록 (공개 데이터셋, 2026-12-08)
// ─────────────────────────────────────────────
// 원본: sandbox_runs(실행 1번 = 1행). 공개 열은 조회 API 의 sandbox 블록과 같은 범위 + registry_name.
//   넣지 않는 것: 실행 인자(args), 환경변수 수, 해시, stderr 바이트, 도구 정의, 행동 관측(sandbox_observe_*).
//   열을 늘릴 때는 날짜를 정해 그날부터 새 열이 생기게 한다(이미 쓴 파일은 바꾸지 않음).
// 공개 마감일(SANDBOX_PUBLIC_UNTIL, 유료 전환용 스위치): 비어 있으면 닫힌 날 전부 공개.
//   날짜(YYYY-MM-DD, UTC, 그날 포함)를 넣으면 그날까지만 이 공개 데이터셋에 쓴다. 이미 쓴 파일은 그대로 남는다(회수 없음).
//   그 뒤 날짜의 기록은 비공개 보관(lowdown-private sandbox_runs)에 계속 쌓인다.
//   조회 API 도 같은 이름의 환경변수로 같은 날짜를 쓴다(api/reputation/[target].ts sandboxPublicUntil).

export const SANDBOX_COLUMNS = [
  'observed_at', 'registry_type', 'ident', 'version', 'registry_name', 'sources',
  'outcome', 'reached_level', 'tool_count', 'install_scripts', 'runner_version',
] as const;

/** DB 에서 읽을 열(PostgREST select). metadata 는 공개할 두 값만 꺼낸다 → 해시·인자 등은 아예 읽지 않는다. */
export const SANDBOX_SELECT =
  'id,observed_at,registry_type,ident,version,registry_name,sources,outcome,reached_level,runner_version,' +
  'tool_count:metadata->>tool_count,install_scripts:metadata->>install_scripts';

/** SANDBOX_PUBLIC_UNTIL 값 → 날짜 또는 null(마감 없음). 형식이 틀리면 예외(잘못 공개하지 않게 멈춘다). */
export function sandboxPublicUntil(raw: string | undefined): string | null {
  const v = (raw ?? '').trim();
  if (v === '') return null;
  if (!DAY.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw new Error(`SANDBOX_PUBLIC_UNTIL must be YYYY-MM-DD, got: ${v}`);
  return v;
}

/** 공개할 닫힌 날: SANDBOX_FROM 부터 어제(UTC)까지, 마감일이 있으면 그날까지. */
export function sandboxPublicDays(now: Date, until: string | null): string[] {
  const days = closedDays(SANDBOX_FROM, now);
  return until === null ? days : days.filter((d) => d <= until);
}

/** sandbox_runs 한 행 → 공개 행. 허용 열만, 값 모양을 고정한다. */
export function toSandboxRow(r: Record<string, unknown>): Record<string, unknown> {
  const tc = typeof r.tool_count === 'string' && /^[0-9]{1,6}$/.test(r.tool_count) ? Number(r.tool_count) : Number.isInteger(r.tool_count) ? r.tool_count : null;
  return {
    observed_at: r.observed_at,
    registry_type: r.registry_type,
    ident: r.ident,
    version: r.version,
    registry_name: typeof r.registry_name === 'string' ? r.registry_name : null,
    sources: Array.isArray(r.sources) ? r.sources.filter((x) => typeof x === 'string').join(';') : null,
    outcome: r.outcome,
    reached_level: r.reached_level,
    tool_count: tc,
    install_scripts: r.install_scripts === true || r.install_scripts === 'true',
    runner_version: r.runner_version,
  };
}

/** 하루치 sandbox_runs (observed_at, id 순 페이지). 실패는 throw. */
export async function fetchSandboxRunsDay(cfg: SupabaseConfig, day: string, deps: ArchiveIoDeps = {}): Promise<Array<Record<string, unknown>>> {
  const f = deps.fetchImpl ?? fetch;
  const pageSize = deps.pageSize ?? 1000;
  const r = dayRange(day);
  const base = `${cfg.url.replace(/\/+$/, '')}/rest/v1/sandbox_runs`;
  const out: Array<Record<string, unknown>> = [];
  for (let offset = 0; ; offset += pageSize) {
    const qs = new URLSearchParams({ select: SANDBOX_SELECT, order: 'observed_at.asc,id.asc', limit: String(pageSize), offset: String(offset) });
    qs.append('observed_at', `gte.${r.start}`);
    qs.append('observed_at', `lt.${r.end}`);
    let res: Response;
    try {
      res = await f(`${base}?${qs.toString()}`, { headers: supabaseHeaders(cfg.key, { Accept: 'application/json' }), signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new Error('sandbox_runs read failed: network');
    }
    if (!res.ok) throw new Error(`sandbox_runs read failed: HTTP ${res.status}`);
    const page = (await res.json()) as Array<Record<string, unknown>>;
    if (!Array.isArray(page)) throw new Error('sandbox_runs read failed: unexpected response');
    out.push(...page.map(toSandboxRow));
    if (page.length < pageSize) break;
  }
  return out;
}

// ─────────────────────────────────────────────
// 레이다 기록 (공개 데이터셋, 2026-12-10)
// ─────────────────────────────────────────────
// 원본: scanner_notable(규칙 1건 = 1행). 공개 열은 조회 API 의 radar 블록과 같은 범위 + group_key. evidence 는 JSON 문자열 한 칸.
//   넣지 않는 것: id, published, created_at. evidence 에는 처음부터 해시·원격 주소·원문이 없다(scanner/RADAR.md "Records").
// 공개 마감일(RADAR_PUBLIC_UNTIL, 유료 전환용 스위치): stdio 와 같은 규칙. 비어 있으면 마감 없음, 날짜면 그날까지만, 형식이 틀리면 멈춤.

export const RADAR_COLUMNS = ['day', 'rule_id', 'rule_version', 'subject_kind', 'subject', 'group_key', 'evidence'] as const;
export const RADAR_SELECT = 'id,day,rule_id,rule_version,subject_kind,subject,group_key,evidence';

/** RADAR_PUBLIC_UNTIL 값 → 날짜 또는 null(마감 없음). 형식이 틀리면 예외. */
export function radarPublicUntil(raw: string | undefined): string | null {
  const v = (raw ?? '').trim();
  if (v === '') return null;
  if (!DAY.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw new Error(`RADAR_PUBLIC_UNTIL must be YYYY-MM-DD, got: ${v}`);
  return v;
}

/** 공개할 날: RADAR_FROM 부터 (오늘 - RADAR_LAG_DAYS) 까지(UTC), 마감일이 있으면 그날까지. */
export function radarPublicDays(now: Date, until: string | null): string[] {
  const last = new Date(now.getTime() - (RADAR_LAG_DAYS - 1) * 86_400_000);
  const days = closedDays(RADAR_FROM, last);
  return until === null ? days : days.filter((d) => d <= until);
}

/** scanner_notable 한 행 → 공개 행. evidence 는 키 순서를 고정한 JSON 문자열(같은 입력 = 같은 바이트). */
export function toRadarRow(r: Record<string, unknown>): Record<string, unknown> {
  const sortKeys = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])])) : v;
  return {
    day: r.day,
    rule_id: r.rule_id,
    rule_version: r.rule_version,
    subject_kind: r.subject_kind,
    subject: r.subject,
    group_key: r.group_key,
    evidence: JSON.stringify(sortKeys(r.evidence ?? {})),
  };
}

/** 하루치 scanner_notable (id 순 페이지). 실패는 throw. */
export async function fetchRadarDay(cfg: SupabaseConfig, day: string, deps: ArchiveIoDeps = {}): Promise<Array<Record<string, unknown>>> {
  const f = deps.fetchImpl ?? fetch;
  const pageSize = deps.pageSize ?? 1000;
  const base = `${cfg.url.replace(/\/+$/, '')}/rest/v1/scanner_notable`;
  const out: Array<Record<string, unknown>> = [];
  for (let offset = 0; ; offset += pageSize) {
    const qs = new URLSearchParams({ select: RADAR_SELECT, day: `eq.${day}`, order: 'id.asc', limit: String(pageSize), offset: String(offset) });
    let res: Response;
    try {
      res = await f(`${base}?${qs.toString()}`, { headers: supabaseHeaders(cfg.key, { Accept: 'application/json' }), signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new Error('scanner_notable read failed: network');
    }
    if (!res.ok) throw new Error(`scanner_notable read failed: HTTP ${res.status}`);
    const page = (await res.json()) as Array<Record<string, unknown>>;
    if (!Array.isArray(page)) throw new Error('scanner_notable read failed: unexpected response');
    out.push(...page.map(toRadarRow));
    if (page.length < pageSize) break;
  }
  return out;
}


// ─────────────────────────────────────────────
// ERC-8004 신원 등록부 (공개 데이터셋 2개, 2026-12-15 이반 승인)
// ─────────────────────────────────────────────
// 원본: erc8004_events(Lowdown 이 그날 수집한 등록부 이벤트), erc8004_files(그날 등록 파일을 열어 본 결과). 둘 다 비공개 테이블.
//   events: 발행(0번 주소에서 나온) transfer 는 뺀다(등록과 같은 일). 소유자·보낸 주소 열은 읽지도 싣지도 않는다
//           — 해시로 바꿔도 tx_hash 로 체인에서 되찾을 수 있어 보호가 안 되므로, 지갑 단위 기록을 우리가 만들어 내보내지 않는다(원칙 11).
//           `data:` URI(등록 파일을 주소 안에 통째로 넣은 것)는 주소를 비우고 해시만. 2048자 넘는 주소도 해시만.
//   files : 등록 파일 원문(body)은 싣지 않는다. 열렸는지·선언 서비스·x402Support 값·파일 해시·설명문 해시만.
//   날짜 = 수집 시각(observed_at / fetched_at)의 UTC 날짜. 블록 시각은 저장하지 않는다.
// 수집 첫 무렵(2026-11-05, 11-18, 11-19)에 체인 이력을 한꺼번에 받아 하루 100만 행이 넘는 날이 있다
//   → 이벤트는 ERC8004_PART_ROWS 행마다 파일을 나눈다(YYYY-MM-DD.partNN.csv.gz). 그날 파일을 다 쓴 뒤 MANIFEST 에 한꺼번에 올린다.
//   → 한 번 실행에 읽는 이벤트 행에 상한(ERC8004_EVENTS_RUN_ROWS, 기본 3,000,000)을 둔다. 그날 첫 날짜는 상한을 넘어도 끝까지 쓴다(날을 쪼개지 않음).
// 공개 마감일(ERC8004_PUBLIC_UNTIL): stdio·레이다와 같은 규칙.

export const ERC8004_FROM = '2026-11-05';
export const ERC8004_PART_ROWS = 250_000;
export const ERC8004_EVENTS_RUN_ROWS = 3_000_000;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const URI_MAX = 2048;

export const ERC8004_EVENT_COLUMNS = [
  'chain_id', 'registry', 'block_number', 'tx_hash', 'log_index', 'kind', 'agent_id',
  'uri_scheme', 'uri', 'uri_sha256', 'uri_truncated', 'observed_at',
] as const;
/** 읽을 열. from_address·actor(주소)는 읽지 않는다. agent_id 는 numeric(78) 이라 문자열로 받는다(정밀도). */
export const ERC8004_EVENT_SELECT = 'id,chain_id,registry,block_number,tx_hash,log_index,kind,agent_id:agent_id::text,uri,uri_truncated,observed_at';
/** 발행 transfer 제외 조건(PostgREST). 등록·URI 변경은 kind 로 통과, transfer 는 보낸 주소가 0번이 아닐 때만. */
export const ERC8004_EVENT_NOT_MINT: [string, string] = ['or', `(kind.neq.transfer,from_address.neq.${ZERO_ADDRESS})`];

export const ERC8004_FILE_COLUMNS = [
  'chain_id', 'agent_id', 'fetched_at', 'outcome', 'http_status', 'bytes', 'fetch_via',
  'file_sha256', 'services', 'x402_support', 'description_sha256',
] as const;
/** body 전체는 읽지 않고 두 값만 꺼낸다. */
export const ERC8004_FILE_SELECT =
  'id,chain_id,agent_id:agent_id::text,fetched_at,outcome,http_status,bytes,sha256,fetch_via,services,' +
  'x402:body->x402Support,description:body->>description';

export function erc8004PublicUntil(raw: string | undefined): string | null {
  const v = (raw ?? '').trim();
  if (v === '') return null;
  if (!DAY.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw new Error(`ERC8004_PUBLIC_UNTIL must be YYYY-MM-DD, got: ${v}`);
  return v;
}

export function erc8004PublicDays(now: Date, until: string | null): string[] {
  const days = closedDays(ERC8004_FROM, now);
  return until === null ? days : days.filter((d) => d <= until);
}

/** 분할 파일 경로(1부터). 한 파일이면 pathFor 그대로. */
export function erc8004EventPaths(day: string, rows: number, partRows = ERC8004_PART_ROWS): string[] {
  const base = pathFor('erc8004_events', day);
  if (rows <= partRows) return [base];
  const n = Math.ceil(rows / partRows);
  const stem = base.replace(/\.csv\.gz$/, '');
  return Array.from({ length: n }, (_, i) => `${stem}.part${String(i + 1).padStart(2, '0')}.csv.gz`);
}

/** 이벤트 계획: 그날 MANIFEST 항목이 하나라도 있으면 끝난 날. 디스크(한 파일 또는 part01)와 어긋나면 conflicts. */
export function planErc8004EventDays(days: readonly string[], manifest: readonly ManifestEntry[], fileExists: (path: string) => boolean): ArchivePlan {
  const recorded = new Set(manifest.filter((e) => e.dataset === 'erc8004_events').map((e) => e.day));
  const todo: string[] = [];
  const conflicts: string[] = [];
  for (const day of days) {
    const single = pathFor('erc8004_events', day);
    const part1 = erc8004EventPaths(day, ERC8004_PART_ROWS + 1)[0] as string;
    const inManifest = recorded.has(day);
    const onDisk = fileExists(single) || fileExists(part1);
    if (inManifest && onDisk) continue;
    if (inManifest !== onDisk) conflicts.push(`erc8004_events ${day}: ${inManifest ? 'in MANIFEST but file missing' : 'file exists but not in MANIFEST'}`);
    else todo.push(day);
  }
  return { todo, conflicts };
}

export function uriScheme(uri: unknown): string {
  if (typeof uri !== 'string' || uri.trim() === '') return 'none';
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(uri.trim());
  const sch = m?.[1]?.toLowerCase();
  return sch === 'https' || sch === 'http' || sch === 'ipfs' || sch === 'data' ? sch : 'other';
}

const sha256Hex = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

/** erc8004_events 한 행 → 공개 행. 주소 열은 애초에 읽지 않는다. */
export function toErc8004EventRow(r: Record<string, unknown>): Record<string, unknown> {
  const isTransfer = r.kind === 'transfer';
  const uri = typeof r.uri === 'string' ? r.uri : '';
  const scheme = isTransfer ? '' : uriScheme(uri);
  const showUri = !isTransfer && uri !== '' && scheme !== 'data' && uri.length <= URI_MAX;
  return {
    chain_id: r.chain_id,
    registry: typeof r.registry === 'string' ? r.registry.toLowerCase() : r.registry,
    block_number: r.block_number,
    tx_hash: r.tx_hash,
    log_index: r.log_index,
    kind: r.kind,
    agent_id: r.agent_id,
    uri_scheme: scheme,
    uri: showUri ? uri : '',
    uri_sha256: !isTransfer && uri !== '' ? sha256Hex(uri) : '',
    uri_truncated: isTransfer ? '' : r.uri_truncated === true,
    observed_at: r.observed_at,
  };
}

/** services → [{name, endpoint, version}] 문자열 값만, 키 순서 고정 JSON. 배열이 아니면 빈 칸. */
export function erc8004Services(v: unknown): string {
  if (!Array.isArray(v)) return '';
  const out: Array<Record<string, string>> = [];
  for (const it of v) {
    if (!it || typeof it !== 'object') continue;
    const o = it as Record<string, unknown>;
    const pick = (k: string) => (typeof o[k] === 'string' ? (o[k] as string).slice(0, 512) : undefined);
    const item: Record<string, string> = {};
    const name = pick('name');
    const endpoint = pick('endpoint');
    const version = pick('version');
    if (name !== undefined) item.name = name;
    if (endpoint !== undefined) item.endpoint = endpoint;
    if (version !== undefined) item.version = version;
    out.push(item);
  }
  return JSON.stringify(out);
}

/** erc8004_files 한 행 → 공개 행. body 원문은 읽지 않고 두 값만 받았다. */
export function toErc8004FileRow(r: Record<string, unknown>): Record<string, unknown> {
  const x = r.x402;
  const desc = typeof r.description === 'string' ? r.description : '';
  return {
    chain_id: r.chain_id,
    agent_id: r.agent_id,
    fetched_at: r.fetched_at,
    outcome: r.outcome,
    http_status: r.http_status,
    bytes: r.bytes,
    fetch_via: r.fetch_via,
    file_sha256: typeof r.sha256 === 'string' ? r.sha256 : '',
    services: r.outcome === 'ok' ? erc8004Services(r.services) : '',
    x402_support: x === true ? 'true' : x === false ? 'false' : '',
    description_sha256: desc !== '' ? sha256Hex(desc) : '',
  };
}

export interface IdBounds {
  lo: string;
  hi: string;
  /** 공개 대상 행 수(이벤트는 발행 transfer 제외). 읽은 행 수와 대조한다. */
  n: number;
}

/** 하루치 id 최소·최대·공개 대상 행 수(lowdown_archive_id_bounds, supabase/2026-12-15_erc8004_archive.sql). 행이 없으면 null. 실패는 throw. */
export async function fetchIdBounds(cfg: SupabaseConfig, table: string, day: string, deps: ArchiveIoDeps = {}): Promise<IdBounds | null> {
  const f = deps.fetchImpl ?? fetch;
  const r = dayRange(day);
  let res: Response;
  try {
    res = await f(`${cfg.url.replace(/\/+$/, '')}/rest/v1/rpc/lowdown_archive_id_bounds`, {
      method: 'POST',
      headers: supabaseHeaders(cfg.key, { Accept: 'application/json', 'Content-Type': 'application/json' }),
      body: JSON.stringify({ p_table: table, p_from: r.start, p_to: r.end }),
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    throw new Error(`${table} id bounds failed: network`);
  }
  if (!res.ok) throw new Error(`${table} id bounds failed: HTTP ${res.status}`);
  const body = (await res.json()) as Array<{ lo: unknown; hi: unknown; n: unknown }>;
  const row = Array.isArray(body) ? body[0] : undefined;
  if (!row || row.lo === null || row.hi === null || row.lo === undefined || row.hi === undefined) return null;
  const n = Number(row.n);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${table} id bounds failed: bad count`);
  return { lo: String(row.lo), hi: String(row.hi), n };
}

/**
 * 하루치를 id 순 keyset 페이지로 읽는다. 먼저 그날의 id 범위를 구해 그 안에서만 읽는다
 * (범위 없이 읽으면 마지막 페이지가 표 끝까지 훑어 시간 초과 — 12/15 첫 dry-run).
 * 날짜 조건도 함께 건다(범위 안에 다른 날 행이 섞여도 빠짐). 실패는 throw.
 */
async function fetchKeysetDay(
  cfg: SupabaseConfig,
  table: string,
  select: string,
  timeCol: string,
  day: string,
  extra: ReadonlyArray<[string, string]>,
  map: (r: Record<string, unknown>) => Record<string, unknown>,
  deps: ArchiveIoDeps,
  onPage?: (n: number) => void,
  known?: IdBounds | null,
): Promise<Array<Record<string, unknown>>> {
  const f = deps.fetchImpl ?? fetch;
  const pageSize = deps.pageSize ?? 1000;
  const r = dayRange(day);
  const base = `${cfg.url.replace(/\/+$/, '')}/rest/v1/${table}`;
  const out: Array<Record<string, unknown>> = [];
  const bounds = known === undefined ? await fetchIdBounds(cfg, table, day, deps) : known;
  if (bounds === null) return out;
  let last: string | null = null;
  for (;;) {
    const qs = new URLSearchParams({ select, order: 'id.asc', limit: String(pageSize) });
    qs.append(timeCol, `gte.${r.start}`);
    qs.append(timeCol, `lt.${r.end}`);
    for (const [k, v] of extra) qs.append(k, v);
    qs.append('id', last === null ? `gte.${bounds.lo}` : `gt.${last}`);
    qs.append('id', `lte.${bounds.hi}`);
    let res: Response;
    try {
      res = await f(`${base}?${qs.toString()}`, { headers: supabaseHeaders(cfg.key, { Accept: 'application/json' }), signal: AbortSignal.timeout(60_000) });
    } catch {
      throw new Error(`${table} read failed: network`);
    }
    if (!res.ok) throw new Error(`${table} read failed: HTTP ${res.status}`);
    const page = (await res.json()) as Array<Record<string, unknown>>;
    if (!Array.isArray(page)) throw new Error(`${table} read failed: unexpected response`);
    for (const row of page) out.push(map(row));
    onPage?.(out.length);
    if (page.length < pageSize) break;
    const id = page[page.length - 1]?.id;
    if (typeof id !== 'number' && typeof id !== 'string') throw new Error(`${table} read failed: no id`);
    last = String(id);
  }
  return out;
}

export function erc8004EventDayFilters(day: string): Array<[string, string]> {
  return [...observationDayFilters(day), ERC8004_EVENT_NOT_MINT];
}

export function erc8004FileDayFilters(day: string): Array<[string, string]> {
  const r = dayRange(day);
  return [
    ['fetched_at', `gte.${r.start}`],
    ['fetched_at', `lt.${r.end}`],
  ];
}

export async function fetchErc8004EventsDay(cfg: SupabaseConfig, day: string, deps: ArchiveIoDeps = {}, onPage?: (n: number) => void, known?: IdBounds | null): Promise<Array<Record<string, unknown>>> {
  return fetchKeysetDay(cfg, 'erc8004_events', ERC8004_EVENT_SELECT, 'observed_at', day, [ERC8004_EVENT_NOT_MINT], toErc8004EventRow, deps, onPage, known);
}

export async function fetchErc8004FilesDay(cfg: SupabaseConfig, day: string, deps: ArchiveIoDeps = {}, known?: IdBounds | null): Promise<Array<Record<string, unknown>>> {
  return fetchKeysetDay(cfg, 'erc8004_files', ERC8004_FILE_SELECT, 'fetched_at', day, [], toErc8004FileRow, deps, undefined, known);
}
