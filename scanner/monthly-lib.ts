// Lowdown 월간 MCP 보고서 — 집계와 초안 렌더 (실행: scanner/monthly.ts)
//   설계: 프로젝트 문서 claude/lowdown-monthly-report-plan-2026-11-09.md
//   원칙:
//     1) 서버 이름·주소·호스트·도구 이름은 결과에 넣지 않는다. 합계와 분포만 남긴다.
//     2) 절마다 기준(basis)과 공개 데이터셋(CC BY 4.0)으로 다시 계산할 수 있는지(reproducible)를 붙인다.
//     3) 큰 표(scanner_observations)는 (observed_at, id) keyset 으로 읽고 페이지마다 바로 축약한다(supabase/QUERY_RULES.md).
//     4) 작은 합계는 PostgREST count(HEAD + Prefer: count=exact)로만 센다. 행을 내려받지 않는다.
//     5) 비공개 데이터(레이다·stdio·패키지 상태)는 합계만. md 에는 6절 숫자를 몇 개만 싣는다. json 은 내부 작업용(게시하지 않음).
//   Registry 전체 수치의 대상: source ∈ {scanner, scanner_rotating, scanner_requested}. 셋 다 target_id = mcp:<Registry 이름>이고
//   한 실행에서 서버마다 하나의 source 로만 관찰된다(scan.ts). scanner_declared(Registry 밖 엔드포인트)는 넣지 않는다.

import { capHost, supabaseHeaders, type SupabaseConfig } from './lib.ts';
import { MIN_CHECKED_FOR_SHARE, PURPOSES, type Purpose, type PurposeCount, type PurposeSummary } from './purpose-lib.ts';
import { fetchRetry } from './rest-retry.ts';
import { indexSection, INDEX_BASE_DAY, type IndexSummary } from './mcp-index-lib.ts';
import { FIRST_WINDOW_DAYS, LATER_FROM_DAYS, LATER_TO_DAYS, type StructureSummary } from './structure-lib.ts';

export const MONTHLY_SOURCES = ['scanner', 'scanner_rotating', 'scanner_requested'] as const;
/** 고정 코호트 추이(Q4): 조회된 코호트 멤버는 scanner_requested 로 기록되므로 함께 읽는다 */
export const TREND_SOURCES = new Set(['scanner', 'scanner_requested']);
export const DEFAULT_TREND_FROM = '2026-10-07';
// 커버율(2026-11-27): 순환 링은 11/6 시작, 첫 바퀴가 11/11에 끝남 → 간격은 그 뒤부터 센다.
// 순환 대상은 마지막 관찰 뒤 4일이 지나면 서버 페이지·점검표에서 "not a current status"가 된다(api/find.ts ROTATING_STALE_DAYS).
export const ROTATION_STEADY_FROM = '2026-11-11';
export const ROTATING_GAP_DAYS = 4;
/** 순환 대상이 3일마다 → 매일로 바뀐 날(UTC). api/reputation 의 ROTATION_DAILY_FROM, supabase target_status v5 의 daily_from 과 같은 값 */
export const ROTATION_DAILY_FROM = '2026-12-24';
const DAY_MS = 86_400_000;

export type Basis = 'fixed' | 'rotating' | 'requested';
export const BASES: readonly Basis[] = ['fixed', 'rotating', 'requested'];
const BASIS_OF: Record<string, Basis> = { scanner: 'fixed', scanner_rotating: 'rotating', scanner_requested: 'requested' };

export const MONTH_COLUMNS =
  'id,target_id,observed_at,source,http_status,reached_level,error_type,' +
  'remote_url:metadata->>remote_url,tool_set_hash:metadata->>tool_set_hash,tool_count:metadata->>tool_count,server_version:metadata->>server_version,' +
  // 402 응답을 읽은 결과(metadata.payment, Scanner 0.6.0 = 2026-11-12 부터). 12월 보고서부터 2절에 분류해 싣는다(2026-12-01).
  'payment_cause:metadata->payment->>cause,payment_protocol:metadata->payment->>protocol,payment_platform:metadata->payment->>platform,' +
  'payment_nonstandard:metadata->payment->>nonstandard,payment_stage:metadata->payment->>stage,' +
  // Lowdown MCP Index: 같은 날 다시 물어 응답한 것도 응답으로 센다(서버 페이지와 같음)
  'retry_level:metadata->retry->>reached_level';

export interface MonthRow {
  id: number;
  target_id: string;
  observed_at: string;
  source: string;
  http_status: number | null;
  reached_level: number | null;
  error_type: string | null;
  remote_url: string | null;
  tool_set_hash: string | null;
  tool_count: string | number | null;
  server_version: string | null;
  payment_cause?: string | null;
  payment_protocol?: string | null;
  payment_platform?: string | null;
  payment_nonstandard?: string | null;
  payment_stage?: string | null;
  retry_level?: string | null;
}

export interface MonthRange {
  label: string; // YYYY-MM
  start: string; // ISO, 포함
  end: string; // ISO, 제외
  startDay: string; // YYYY-MM-DD
  endDay: string; // 다음 달 1일 YYYY-MM-DD (제외)
}

export function parseMonth(label: string): MonthRange {
  const m = /^(\d{4})-(\d{2})$/.exec(label);
  if (!m) throw new Error(`month must look like YYYY-MM: ${label}`);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) throw new Error(`month out of range: ${label}`);
  const start = new Date(Date.UTC(y, mo - 1, 1));
  const end = new Date(Date.UTC(y, mo, 1));
  return { label, start: start.toISOString(), end: end.toISOString(), startDay: start.toISOString().slice(0, 10), endDay: end.toISOString().slice(0, 10) };
}

// ── 축약 ─────────────────────────────────────────────

/** 서버 하나의 하루치 요약. 원격 주소가 여럿이면 가장 높은 단계에 도달한 시도를 대표로 쓴다. */
export interface DaySummary {
  day: string;
  attempts: number; // blocked_url 을 뺀 시도 수
  blocked: number;
  level: number; // 시도 중 최고 단계 (-1 = 시도 없음)
  http: string; // 대표 시도의 HTTP 상태 키
  error: string; // 대표 시도의 error_type 키
  hosts: Set<string>; // 단계 1 이상에 도달한 시도의 호스트 (결과로 내보내지 않음)
  version: string | null; // 단계 1 이상 시도의 server_version
  toolCount: number | null; // 단계 2 시도의 최대 도구 수
  payment: PaymentKey | null; // 대표 시도가 HTTP 402 일 때 그 응답을 읽은 결과
  paymentStage: string | null;
}

/** 402 응답 분류(2026-12-01). 결제 여부·결제 가능 여부는 판단하지 않는다 — 응답이 밝힌 것만. */
export const PAYMENT_PROTOCOLS = ['x402', 'mpp', 'l402', 'other'] as const;
export const PAYMENT_PLATFORMS = ['vercel', 'alpic', 'supabase'] as const;
export type PaymentKey =
  | { kind: 'terms'; protocol: (typeof PAYMENT_PROTOCOLS)[number]; nonstandard: boolean }
  | { kind: 'platform'; platform: (typeof PAYMENT_PLATFORMS)[number] | 'other' }
  | { kind: 'unreadable' }
  | { kind: 'not_read' };

export function paymentKeyOf(r: MonthRow): PaymentKey {
  const cause = r.payment_cause ?? null;
  const proto = r.payment_protocol ?? null;
  if (cause === null && proto === null && (r.payment_stage ?? null) === null) return { kind: 'not_read' };
  if (cause === 'platform_limit') {
    const pf = (PAYMENT_PLATFORMS as readonly string[]).includes(r.payment_platform ?? '') ? (r.payment_platform as (typeof PAYMENT_PLATFORMS)[number]) : 'other';
    return { kind: 'platform', platform: pf };
  }
  if (cause === 'payment_terms' && (PAYMENT_PROTOCOLS as readonly string[]).includes(proto ?? '')) {
    return { kind: 'terms', protocol: proto as (typeof PAYMENT_PROTOCOLS)[number], nonstandard: r.payment_nonstandard === 'true' };
  }
  return { kind: 'unreadable' };
}

interface RemoteHash {
  hash: string;
  seen: number;
  changed: boolean;
}

export interface TargetAcc {
  basis: Basis; // 그 달 마지막 관찰의 source
  first: DaySummary | null;
  last: DaySummary | null;
  days: number;
  steadyGaps: number; // ROTATION_STEADY_FROM 이후 연속된 두 관찰 날 사이 간격의 수 (커버율)
  maxSteadyGap: number; // 그 간격 중 최대(일)
  remotes: Map<string, RemoteHash>; // 원격 주소별 tool_set_hash 연속 비교 (결과로 내보내지 않음)
}

export interface TrendCell {
  day: string;
  level: number;
}

export interface MonthlyState {
  rows: number;
  targets: Map<string, TargetAcc>;
  trend: Map<string, Map<string, TrendCell>>; // week -> target -> 그 주 마지막 관찰 날의 단계
}

export function newState(): MonthlyState {
  return { rows: 0, targets: new Map(), trend: new Map() };
}

// 외부에서 온 문자열은 허용 형식만 통과시킨다 (report-lib.ts 와 같은 규칙)
export function statusKey(s: number | null): string {
  if (s === null || s === undefined) return 'no HTTP response';
  return Number.isInteger(s) && s >= 100 && s <= 599 ? String(s) : 'other';
}

export function errorKey(e: string | null): string {
  if (e === null || e === undefined) return 'none';
  return /^[a-z_]{1,32}$/.test(e) ? e : 'other';
}

function levelOf(r: MonthRow): number {
  return r.reached_level === 0 || r.reached_level === 1 || r.reached_level === 2 ? r.reached_level : 0;
}

function toolCountOf(v: string | number | null): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,6}$/.test(v) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= 0 ? n : null;
}

function emptyDay(day: string): DaySummary {
  return { day, attempts: 0, blocked: 0, level: -1, http: 'none', error: 'none', hosts: new Set(), version: null, toolCount: null, payment: null, paymentStage: null };
}

function addToDay(d: DaySummary, r: MonthRow): void {
  if (r.error_type === 'blocked_url') {
    d.blocked++;
    return;
  }
  d.attempts++;
  const lv = levelOf(r);
  if (lv > d.level) {
    d.level = lv;
    d.http = statusKey(r.http_status);
    d.error = errorKey(r.error_type);
    d.payment = r.http_status === 402 ? paymentKeyOf(r) : null;
    d.paymentStage = r.http_status === 402 && (r.payment_stage === 'initialize' || r.payment_stage === 'tools/list') ? r.payment_stage : null;
  }
  if (lv >= 1) {
    const h = typeof r.remote_url === 'string' ? capHost(r.remote_url) : null;
    if (h) d.hosts.add(h);
    if (typeof r.server_version === 'string' && r.server_version.trim() && d.version === null) d.version = r.server_version.trim();
  }
  if (lv === 2) {
    const tc = toolCountOf(r.tool_count);
    if (tc !== null && (d.toolCount === null || tc > d.toolCount)) d.toolCount = tc;
  }
}

/** 월요일 시작 주(UTC)의 첫날 */
export function weekOf(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // 월=0
  return new Date(d.getTime() - dow * 86_400_000).toISOString().slice(0, 10);
}

/** 한 페이지(시각 오름차순)를 상태에 더한다. 월 범위 밖 행은 추이(Q4)에만 쓴다. */
export function accumulate(state: MonthlyState, rows: readonly MonthRow[], range: MonthRange, trendIds: ReadonlySet<string>): void {
  for (const r of rows) {
    const day = r.observed_at.slice(0, 10);
    if (trendIds.has(r.target_id) && TREND_SOURCES.has(r.source) && day < range.endDay && r.error_type !== 'blocked_url') {
      const wk = weekOf(day);
      let w = state.trend.get(wk);
      if (!w) state.trend.set(wk, (w = new Map()));
      const lv = levelOf(r);
      const c = w.get(r.target_id);
      if (!c || day > c.day) w.set(r.target_id, { day, level: lv });
      else if (day === c.day && lv > c.level) c.level = lv;
    }

    if (day < range.startDay || day >= range.endDay) continue;
    const basis = BASIS_OF[r.source];
    if (!basis) continue;
    state.rows++;
    let t = state.targets.get(r.target_id);
    if (!t) state.targets.set(r.target_id, (t = { basis, first: null, last: null, days: 0, steadyGaps: 0, maxSteadyGap: 0, remotes: new Map() }));
    t.basis = basis;
    if (!t.last || t.last.day !== day) {
      if (t.last && t.last.day >= ROTATION_STEADY_FROM) {
        const gap = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${t.last.day}T00:00:00Z`)) / DAY_MS);
        t.steadyGaps++;
        if (gap > t.maxSteadyGap) t.maxSteadyGap = gap;
      }
      t.last = emptyDay(day);
      t.days++;
      if (!t.first) t.first = t.last;
    }
    addToDay(t.last, r); // 첫 날이면 t.first 와 같은 객체

    if (levelOf(r) === 2 && typeof r.tool_set_hash === 'string' && /^[0-9a-f]{64}$/.test(r.tool_set_hash) && typeof r.remote_url === 'string') {
      const rh = t.remotes.get(r.remote_url);
      if (!rh) t.remotes.set(r.remote_url, { hash: r.tool_set_hash, seen: 1, changed: false });
      else {
        rh.seen++;
        if (rh.hash !== r.tool_set_hash) {
          rh.changed = true;
          rh.hash = r.tool_set_hash;
        }
      }
    }
  }
}

// ── 집계 (순수 함수) ─────────────────────────────────

export interface Distribution {
  key: string;
  count: number;
}

function distribution(keys: readonly string[]): Distribution[] {
  const m = new Map<string, number>();
  for (const k of keys) m.set(k, (m.get(k) ?? 0) + 1);
  return [...m.entries()].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

function byBasis<T>(make: () => T): Record<Basis, T> {
  return { fixed: make(), rotating: make(), requested: make() };
}

export interface StatusSummary {
  servers: number;
  by_basis: Record<Basis, number>;
  not_called: number;
  attempted: number;
  reached_level: Record<'0' | '1' | '2', number>;
  http_status: Distribution[];
  error_type: Distribution[];
  status_401_403: number;
}

/** Q1·Q3: 서버별 그 달 마지막 관찰 날 기준 */
export function statusDist(state: MonthlyState): StatusSummary {
  const out: StatusSummary = {
    servers: state.targets.size,
    by_basis: byBasis(() => 0),
    not_called: 0,
    attempted: 0,
    reached_level: { '0': 0, '1': 0, '2': 0 },
    http_status: [],
    error_type: [],
    status_401_403: 0,
  };
  const http: string[] = [];
  const err: string[] = [];
  for (const t of state.targets.values()) {
    out.by_basis[t.basis]++;
    const d = t.last!;
    if (d.attempts === 0) {
      out.not_called++;
      continue;
    }
    out.attempted++;
    out.reached_level[String(d.level) as '0' | '1' | '2']++;
    http.push(d.http);
    err.push(d.error);
    if (d.level === 0 && (d.http === '401' || d.http === '403')) out.status_401_403++;
  }
  out.http_status = distribution(http);
  out.error_type = distribution(err);
  return out;
}

export interface PaymentSummary {
  servers_402: number; // 마지막 관찰 날 대표 시도가 HTTP 402 인 서버
  terms: Record<(typeof PAYMENT_PROTOCOLS)[number], { servers: number; nonstandard: number }>;
  platform: Record<(typeof PAYMENT_PLATFORMS)[number] | 'other', number>;
  unreadable: number;
  not_read: number;
  stage: { initialize: number; tools_list: number; unknown: number };
}

/** 2절 402 분류(2026-12-01): 서버당 1회, 마지막 관찰 날 대표 시도 기준 */
export function paymentDist(state: MonthlyState): PaymentSummary {
  const out: PaymentSummary = {
    servers_402: 0,
    terms: { x402: { servers: 0, nonstandard: 0 }, mpp: { servers: 0, nonstandard: 0 }, l402: { servers: 0, nonstandard: 0 }, other: { servers: 0, nonstandard: 0 } },
    platform: { vercel: 0, alpic: 0, supabase: 0, other: 0 },
    unreadable: 0,
    not_read: 0,
    stage: { initialize: 0, tools_list: 0, unknown: 0 },
  };
  for (const t of state.targets.values()) {
    const d = t.last!;
    if (d.attempts === 0 || d.http !== '402') continue;
    out.servers_402++;
    const p = d.payment ?? { kind: 'not_read' as const };
    if (p.kind === 'terms') {
      out.terms[p.protocol].servers++;
      if (p.nonstandard) out.terms[p.protocol].nonstandard++;
    } else if (p.kind === 'platform') out.platform[p.platform]++;
    else if (p.kind === 'unreadable') out.unreadable++;
    else out.not_read++;
    if (d.paymentStage === 'initialize') out.stage.initialize++;
    else if (d.paymentStage === 'tools/list') out.stage.tools_list++;
    else out.stage.unknown++;
  }
  return out;
}

export interface TransitionSummary {
  compared: number; // 그 달 안에서 서로 다른 두 날 이상 시도가 있었던 서버
  became_reachable: number; // 첫 날 단계 0 → 마지막 날 단계 1 이상
  became_unreachable: number; // 첫 날 단계 1 이상 → 마지막 날 단계 0
  unchanged: number;
}

/** Q2: 그 달 첫 관찰 날 → 마지막 관찰 날 (관찰 방식별) */
export function transitions(state: MonthlyState): Record<Basis, TransitionSummary> {
  const out = byBasis<TransitionSummary>(() => ({ compared: 0, became_reachable: 0, became_unreachable: 0, unchanged: 0 }));
  for (const t of state.targets.values()) {
    const a = t.first;
    const b = t.last;
    if (!a || !b || a === b || a.attempts === 0 || b.attempts === 0) continue;
    const o = out[t.basis];
    o.compared++;
    const up = a.level === 0 && b.level >= 1;
    const down = a.level >= 1 && b.level === 0;
    if (up) o.became_reachable++;
    else if (down) o.became_unreachable++;
    else o.unchanged++;
  }
  return out;
}

export interface ToolChangeSummary {
  eligible: number; // 같은 원격 주소에서 도구 목록(tool_set_hash)을 두 번 이상 받은 서버
  changed: number; // 그중 그 달 안에 해시가 한 번 이상 바뀐 서버
}

/** Q8 */
export function toolChanges(state: MonthlyState): Record<Basis, ToolChangeSummary> {
  const out = byBasis<ToolChangeSummary>(() => ({ eligible: 0, changed: 0 }));
  for (const t of state.targets.values()) {
    const rs = [...t.remotes.values()];
    if (!rs.some((r) => r.seen >= 2)) continue;
    out[t.basis].eligible++;
    if (rs.some((r) => r.changed)) out[t.basis].changed++;
  }
  return out;
}

export const TOOL_COUNT_BUCKETS: ReadonlyArray<{ key: string; min: number; max: number }> = [
  { key: '0', min: 0, max: 0 },
  { key: '1-5', min: 1, max: 5 },
  { key: '6-10', min: 6, max: 10 },
  { key: '11-20', min: 11, max: 20 },
  { key: '21-50', min: 21, max: 50 },
  { key: '51+', min: 51, max: Number.POSITIVE_INFINITY },
];

export interface ToolCountSummary {
  servers: number;
  median: number | null;
  buckets: Distribution[];
}

/** Q9: 마지막 관찰 날 단계 2인 서버의 도구 수 */
export function toolCountDist(state: MonthlyState): ToolCountSummary {
  const counts: number[] = [];
  for (const t of state.targets.values()) if (t.last && t.last.level === 2 && t.last.toolCount !== null) counts.push(t.last.toolCount);
  counts.sort((a, b) => a - b);
  const n = counts.length;
  const median = n === 0 ? null : n % 2 ? counts[(n - 1) / 2]! : (counts[n / 2 - 1]! + counts[n / 2]!) / 2;
  return {
    servers: n,
    median,
    buckets: TOOL_COUNT_BUCKETS.map((b) => ({ key: b.key, count: counts.filter((c) => c >= b.min && c <= b.max).length })),
  };
}

export interface RegistryDecl {
  version: string;
  hosts: readonly string[];
  status?: string | null; // 공식 메타 status (active, deprecated 등). 커버율에서 active 만 "점검 대상"으로 본다
}

export interface DeclaredSummary {
  servers: number; // 마지막 관찰 날 단계 1 이상 + Registry 항목이 있는 서버
  version_compared: number;
  version_mismatch: number;
  host_compared: number;
  host_mismatch: number;
}

export function normVersion(v: string): string {
  return v.trim().replace(/^v(?=\d)/i, '');
}

/** Q7: get_lowdown 의 declared_vs_observed 와 같은 정의 — Registry version ↔ 관찰 server_version, Registry hosts ↔ 관찰 호스트 */
export function declaredVsObserved(state: MonthlyState, registry: ReadonlyMap<string, RegistryDecl>): DeclaredSummary {
  const out: DeclaredSummary = { servers: 0, version_compared: 0, version_mismatch: 0, host_compared: 0, host_mismatch: 0 };
  for (const [id, t] of state.targets) {
    const d = t.last;
    if (!d || d.level < 1 || !id.startsWith('mcp:')) continue;
    const decl = registry.get(id.slice(4));
    if (!decl) continue;
    out.servers++;
    if (decl.version.trim() && d.version) {
      out.version_compared++;
      if (normVersion(decl.version) !== normVersion(d.version)) out.version_mismatch++;
    }
    const declared = new Set(decl.hosts.map((h) => h.toLowerCase().replace(/\.+$/, '')));
    if (declared.size > 0 && d.hosts.size > 0) {
      out.host_compared++;
      if ([...d.hosts].some((h) => !declared.has(h))) out.host_mismatch++;
    }
  }
  return out;
}

export interface TrendWeek {
  week: string; // 월요일
  observed: number;
  level2: number;
}

/** Q4: 고정 코호트(v1)의 주별 — 그 주에 시도가 있었던 멤버 수, 그 주 마지막 관찰 날 단계 2인 멤버 수 */
export function weeklyCohortTrend(state: MonthlyState): TrendWeek[] {
  return [...state.trend.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([week, m]) => ({ week, observed: m.size, level2: [...m.values()].filter((c) => c.level === 2).length }));
}

// ── 결과 묶음 ───────────────────────────────────────

export const REGISTRY_KINDS = ['new', 'removed', 'restored', 'version', 'status', 'remotes', 'packages', 'description'] as const;
export const NPM_CHANGE_KINDS = ['latest_changed', 'deprecated', 'undeprecated', 'not_found', 'restored'] as const;
export const PYPI_CHANGE_KINDS = ['latest_changed', 'yanked', 'unyanked', 'status_changed', 'not_found', 'restored'] as const;
export const NOTABLE_RULES = [
  'P1_npm_deprecated',
  'P2_npm_not_found',
  'P3_npm_release_after_dormancy',
  'P4_pypi_archived',
  'P5_pypi_latest_yanked',
  'P6_pypi_not_found',
  'P7_declared_missing_package',
  'R1_first_change_after_stable',
  'R2_changed_same_server_version',
  'R3_tool_removed',
] as const;

export interface CoverageSummary {
  month_days: number; // 그 달 중 실행 시점까지 지난 날 수(UTC)
  fixed: { servers: number; median_days: number | null };
  // stale_in_registry: 마지막 관찰이 기준일보다 gap_days 넘게 오래됐고, 실행 시점에 아직 Registry 에 status active·원격과 함께 있는 서버.
  //   관찰 사이 간격(over_gap)은 다음 관찰이 있어야 잡히므로, 순환에서 빠져 관찰이 끊긴 서버는 이 값으로 센다.
  //   Registry 에서 빠졌거나, active 가 아니거나(스캐너는 active·최신만 점검, lib.ts fetchRegistryTargets), 원격 선언이 없어진 서버는
  //   관찰이 끊기는 게 정상이라 제외(2026-11-27 첫 시험: 85개 모두 deprecated). registry 를 안 주면 null.
  rotating: { servers: number; compared: number; over_gap: number; stale_in_registry: number | null; reference_day: string; gap_days: number; steady_from: string };
}

/** 7절 커버율: 고정 표본의 서버당 관찰 날 수 중앙값, 순환 대상 중 관찰 간격이 ROTATING_GAP_DAYS 를 넘은 적이 있는 서버 */
export function coverage(state: MonthlyState, range: MonthRange, now: Date, registry: ReadonlyMap<string, RegistryDecl> | null = null): CoverageSummary {
  const end = Math.min(Date.parse(range.end), now.getTime());
  // 기준일: 달이 끝났으면 다음 달 1일, 아니면 실행일(UTC). 기준일 - 마지막 관찰일 > gap_days 이면 끊김.
  const refDay = new Date(end).toISOString().slice(0, 10);
  const monthDays = Math.max(0, Math.ceil((end - Date.parse(range.start)) / DAY_MS));
  const fixedDays: number[] = [];
  const out: CoverageSummary = {
    month_days: monthDays,
    fixed: { servers: 0, median_days: null },
    rotating: { servers: 0, compared: 0, over_gap: 0, stale_in_registry: registry ? 0 : null, reference_day: refDay, gap_days: ROTATING_GAP_DAYS, steady_from: ROTATION_STEADY_FROM },
  };
  for (const [id, t] of state.targets) {
    if (t.basis === 'fixed') {
      out.fixed.servers++;
      fixedDays.push(t.days);
    } else if (t.basis === 'rotating') {
      out.rotating.servers++;
      if (t.steadyGaps > 0) {
        out.rotating.compared++;
        if (t.maxSteadyGap > ROTATING_GAP_DAYS) out.rotating.over_gap++;
      }
      if (registry && t.last) {
        const decl = id.startsWith('mcp:') ? registry.get(id.slice(4)) : undefined;
        const since = Math.round((Date.parse(`${refDay}T00:00:00Z`) - Date.parse(`${t.last.day}T00:00:00Z`)) / DAY_MS);
        if (decl && decl.status === 'active' && decl.hosts.length > 0 && since > ROTATING_GAP_DAYS) out.rotating.stale_in_registry!++;
      }
    }
  }
  if (fixedDays.length) {
    fixedDays.sort((a, b) => a - b);
    const m = fixedDays.length >> 1;
    out.fixed.median_days = fixedDays.length % 2 ? fixedDays[m]! : (fixedDays[m - 1]! + fixedDays[m]!) / 2;
  }
  return out;
}

export interface CountsInput {
  registry_changes: Record<string, number>;
  registry_active: number;
  registry_with_remotes: number;
  npm_changes: Record<string, number>;
  npm_state: { found: number; not_found: number; deprecated: number };
  pypi_changes: Record<string, number>;
  pypi_state: { found: number; not_found: number; archived: number; quarantined: number; deprecated: number };
  notable: Record<string, number>;
  /** 레이다 R1·R2 를 바뀐 부분별로 (2026-12-10). names = kinds 에 names 포함, schema = schema 포함, both = 둘 다 포함. 없으면 표를 싣지 않는다. */
  notable_kinds?: Record<'R1' | 'R2', { names: number; schema: number; both: number }>;
  sandbox: { versions: number; npm: number; pypi: number; done: number; ok: number };
}

export interface MonthlyData {
  month: string;
  period: { start: string; end: string };
  generated_at: string;
  partial: boolean; // 달이 끝나기 전에 만든 초안
  observation_rows: number;
  status: StatusSummary;
  payment: PaymentSummary;
  transitions: Record<Basis, TransitionSummary>;
  tool_changes: Record<Basis, ToolChangeSummary>;
  tool_count: ToolCountSummary;
  declared: DeclaredSummary;
  coverage: CoverageSummary;
  trend: { cohort_version: string; cohort_size: number; from: string; weeks: TrendWeek[] };
  counts: CountsInput;
  /** 3절 Registry 구조 (2026-12-20). 없으면 그 소절을 싣지 않는다. */
  structure: StructureSummary | null;
  /** 3절 서버 용도 (2026-12-22). 없으면 그 소절을 싣지 않는다. */
  purposes: PurposeSummary | null;
  /** 맨 앞 Lowdown MCP Index (2026-12-28). 없으면 그 절을 싣지 않는다. */
  index: IndexSummary | null;
  sections: Record<string, { basis: string; reproducible: boolean }>;
}

export const SECTIONS: MonthlyData['sections'] = {
  status: {
    basis:
      'scanner_observations, sources scanner + scanner_rotating + scanner_requested (MCP Registry entries with a remote). One row per server: the last UTC day it was observed in the month; when a server has several remotes, the remote that reached the highest level represents it. blocked_url rows are counted as not called.',
    reproducible: true,
  },
  payment: {
    basis:
      'Servers whose representative attempt on their last observed day in the month returned HTTP 402, classified from metadata.payment (recorded from Scanner 0.6.0, 2026-11-12; earlier 402s are counted as not read). Payment terms stated: the response named x402, MPP, L402 or another payment format (nonstandard forms counted inside). Hosting-platform limit: the hosting platform blocked the request; it is not a payment request. Lowdown does not pay and does not check that payment works.',
    reproducible: true,
  },
  transitions: {
    basis: 'Same servers, first observed day of the month compared with the last. Split by how a server is observed: fixed sample (daily), rotating (every 3 days from 2026-11-06 to 2026-12-23, daily since 2026-12-24), on request (daily after a lookup).',
    reproducible: true,
  },
  trend: {
    basis: 'Members of the first fixed sample (cohort 2026-10-07-v1). Per week (Monday, UTC): members with at least one attempt, and members whose last observed day that week reached level 2.',
    reproducible: true,
  },
  registry: {
    basis: 'registry_changes by kind with detected_on in the month; registry_state entries not removed at the time of the run.',
    reproducible: true,
  },
  structure: {
    basis:
      'registry_state entries of any status, placed at the start and the end of the month by first_seen_at and removed_at. Account: the part of the Registry name before the slash; one operator can use several accounts, and a platform can publish for others. New account: no entry recorded before the month. Entries present when recording began on 2026-10-19 have no known registration day and are not counted as new.',
    reproducible: true,
  },
  purposes: {
    basis:
      'Active registry_state entries at the time of the run, sorted by fixed word rules (version in scanner/purpose-words.ts) over the entry name, the Registry description and, where the server answered, its tool names. An entry can be in several fields. Checked: entries with a remote that were called in the month; answered: reached level 2 (tools/list without credentials) on the last observed day; asked for credentials: HTTP 401 or 403 that day. Shares are left out for fields with fewer than 100 checked entries. In a review of 90 randomly drawn classified entries, 82 had a fitting field; 9 of those 82 were judgement calls. Lowdown reads what a server says about itself and does not call its tools. The description texts are not in the public dataset.',
    reproducible: false,
  },
  survival: {
    basis: `Entries with a remote that were first recorded in the stated range and observed within ${FIRST_WINDOW_DAYS} days of that. Answered: reached level 2 (tools/list without credentials) on the first observed day. The same servers are read again ${LATER_FROM_DAYS} to ${LATER_TO_DAYS} days after they were first recorded. Answering does not show that a server is used or maintained.`,
    reproducible: true,
  },
  declared: {
    basis: "Servers that answered initialize on their last observed day and have a Registry entry. Version: Registry version vs serverInfo.version (a leading 'v' ignored). Hosts: any observed host not among the hosts the Registry lists.",
    reproducible: true,
  },
  tools: {
    basis: 'metadata.tool_set_hash (recorded since 2026-10-21) compared per remote across the month. A server counts once if any of its remotes changed. Tool counts: level-2 servers on their last observed day.',
    reproducible: true,
  },
  packages: {
    basis: 'npm and PyPI packages declared in the MCP Registry: change records with detected_on in the month, and package state at the time of the run.',
    reproducible: false,
  },
  coverage: {
    basis:
      'Days with a check record per server in the month (a blocked_url row counts as a check record). Fixed sample: median days per server against the days in the month so far. Rotating: servers with at least two check days on or after 2026-11-11 (the first full rotation), and how many of them had more than 4 days between two check days; separately, rotating servers whose last check is more than 4 days before the reference day (the first day of the next month, or the run day for a draft) and that the Registry still lists as active with a remote (the Scanner checks active, latest entries only, so deprecated servers are expected to stop). After 4 days a rotating server\'s record is shown as not current.',
    reproducible: true,
  },
  index: {
    basis: `Lowdown MCP Index (scanner/mcp-index-lib.ts): servers whose latest check within 3 days reached level 2, a same-day retry included; ${INDEX_BASE_DAY} = 100. New entries: registry_state entries first recorded in the 7 days. Changed per day: metadata.tool_set_hash of the fixed sample against the day before, pooled over 7 days.`,
    reproducible: true,
  },
  private: {
    basis: 'Radar rules (scanner/RADAR.md) recorded in the month; stdio sandbox state since the first runs on 2026-10-23 (sandbox/README.md). Totals here; per-record data in the public `radar` and `stdio_sandbox` datasets.',
    reproducible: true,
  },
};

export function buildMonthly(
  state: MonthlyState,
  registry: ReadonlyMap<string, RegistryDecl>,
  counts: CountsInput,
  range: MonthRange,
  cohort: { version: string; size: number; from: string },
  now: Date,
  structure: StructureSummary | null = null,
  purposes: PurposeSummary | null = null,
  index: IndexSummary | null = null,
): MonthlyData {
  return {
    month: range.label,
    period: { start: range.start, end: range.end },
    generated_at: now.toISOString(),
    partial: now.toISOString() < range.end,
    observation_rows: state.rows,
    status: statusDist(state),
    payment: paymentDist(state),
    transitions: transitions(state),
    tool_changes: toolChanges(state),
    tool_count: toolCountDist(state),
    declared: declaredVsObserved(state, registry),
    coverage: coverage(state, range, now, registry),
    trend: { cohort_version: cohort.version, cohort_size: cohort.size, from: cohort.from, weeks: weeklyCohortTrend(state) },
    counts,
    structure,
    purposes,
    index,
    sections: SECTIONS,
  };
}

// ── 렌더 (표만. 해설 문장은 사람이 쓴다) ───────────────────

const n = (x: number) => x.toLocaleString('en-US');
export function pct(a: number, b: number): string {
  return b > 0 ? `${((a / b) * 100).toFixed(1)}%` : 'n/a';
}

function table(headers: string[], body: string[][]): string {
  return [`| ${headers.join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`, ...body.map((r) => `| ${r.join(' | ')} |`)].join('\n');
}

const TODO = '<!-- TODO: commentary -->';

function meta(key: string, d: MonthlyData): string {
  const s = d.sections[key]!;
  return `_Basis: ${s.basis} Reproducible from the public dataset: ${s.reproducible ? 'yes' : 'no'}._`;
}

const PAYMENT_PROTOCOL_LABEL: Record<(typeof PAYMENT_PROTOCOLS)[number], string> = { x402: 'x402', mpp: 'MPP', l402: 'L402', other: 'other format' };
const PAYMENT_PLATFORM_LABEL: Record<(typeof PAYMENT_PLATFORMS)[number] | 'other', string> = { vercel: 'Vercel', alpic: 'Alpic', supabase: 'Supabase', other: 'other platform' };

/** 관찰 방식 이름표. 순환 대상의 간격은 그 달에 실제로 쓴 값으로 적는다 */
export function basisLabels(range: Pick<MonthRange, 'startDay' | 'endDay'>): Record<Basis, string> {
  const rotating =
    range.endDay <= ROTATION_DAILY_FROM ? 'every 3 days'
    : range.startDay >= ROTATION_DAILY_FROM ? 'daily'
    : `every 3 days, daily from ${ROTATION_DAILY_FROM}`;
  return { fixed: 'Fixed sample (daily)', rotating: `Rotating (${rotating})`, requested: 'On request (daily)' };
}

/**
 * 6절 표 (2026-12-10): 레이다 R1·R2 를 바뀐 부분별로 나누고, 서버 버전이 그대로였던 비율(R2)을 붙인다.
 *   이름 바뀜 = kinds 에 names / 스키마 바뀜(이름 그대로) = schema 있고 names 없음 / 설명만 = 나머지.
 *   kinds 는 schema·desc·names 의 비어 있지 않은 부분집합이라 나머지 = 설명만. 합이 맞지 않으면(음수) 표를 싣지 않는다.
 */
export function radarKindsTable(c: CountsInput): string[] {
  const k = c.notable_kinds;
  if (!k) return [];
  const total = { R1: c.notable.R1_first_change_after_stable ?? 0, R2: c.notable.R2_changed_same_server_version ?? 0 };
  const part = (r: 'R1' | 'R2') => {
    const names = k[r].names;
    const schema = k[r].schema - k[r].both;
    const desc = total[r] - names - schema;
    return { names, schema, desc };
  };
  const a = part('R1');
  const b = part('R2');
  if ([a.names, a.schema, a.desc, b.names, b.schema, b.desc].some((x) => x < 0)) return [];
  const row = (label: string, r1: number, r2: number) => [label, n(r1 + r2), pct(r2, r1 + r2)];
  return [
    '',
    table(
      ['Part of the tool list that changed', 'Changes (R1–R2)', 'Server version unchanged'],
      [
        row('Tool names (added, removed or renamed)', a.names, b.names),
        row('Schemas (tool names unchanged)', a.schema, b.schema),
        row('Descriptions only', a.desc, b.desc),
        row('All', total.R1, total.R2),
      ],
    ),
    '',
    '"Server version unchanged" is a floor: changes where the version could not be read are not counted as unchanged.',
  ];
}

/** 3절 소절: 계정·서버 이름 없이 수와 비율만 (2026-12-20) */
export function structureSection(d: MonthlyData): string[] {
  const x = d.structure;
  if (!x) return [];
  const { start: a, end: b, growth: g, survival: v } = x;
  return [
    '### Structure of the Registry',
    '',
    TODO,
    '',
    table(
      ['Entries and accounts', 'Start of month', d.partial ? 'At the time of the run' : 'End of month'],
      [
        ['Entries', n(a.entries), n(b.entries)],
        ['Accounts', n(a.accounts), n(b.accounts)],
        ['Share of entries held by the 10 largest accounts', pct(a.top10_entries, a.entries), pct(b.top10_entries, b.entries)],
        ['Share of entries held by the largest 1% of accounts', pct(a.top1pct_entries, a.entries), pct(b.top1pct_entries, b.entries)],
        ['Accounts with a single entry', pct(a.single_accounts, a.accounts), pct(b.single_accounts, b.accounts)],
      ],
    ),
    '',
    `New entries in the month: ${n(g.new_entries)}, published by ${n(g.accounts)} accounts. ${n(g.new_accounts)} of those accounts had no entry before the month. Accounts that already had one published ${n(g.from_existing)} (${pct(g.from_existing, g.new_entries)}) of the new entries.`,
    '',
    meta('structure', d),
    '',
    '### New remote servers one month later',
    '',
    `Servers first recorded from ${v.from} to ${v.to} and observed soon after: ${n(v.observed_first)}. Of these, ${n(v.answered_first)} (${pct(v.answered_first, v.observed_first)}) answered \`tools/list\` without credentials when first observed.`,
    '',
    table(
      [`Those that answered, ${LATER_FROM_DAYS} to ${LATER_TO_DAYS} days later`, 'Servers', 'Share'],
      [
        ['Answered at least once', n(v.still_any), pct(v.still_any, v.answered_first)],
        ['Answered on the last observed day', n(v.still_last), pct(v.still_last, v.answered_first)],
        ['Observed, did not answer `tools/list`', n(v.not_answering), pct(v.not_answering, v.answered_first)],
        ['No longer in the Registry', n(v.removed), pct(v.removed, v.answered_first)],
        ['Not observed in that period', n(v.not_observed), pct(v.not_observed, v.answered_first)],
      ],
    ),
    '',
    '"Answered on the last observed day" is part of "Answered at least once".',
    '',
    meta('survival', d),
    '',
  ];
}

const PURPOSE_LABEL: Record<Purpose, string> = {
  agent_network: 'Agent marketplaces and networks',
  ai_agents: 'AI models, agent memory and skills',
  commerce: 'Shopping and online stores',
  communication: 'Email, messaging and phone',
  company_data: 'Company records',
  databases: 'Databases',
  developer_tools: 'Software development and hosting',
  documents: 'Documents and signatures',
  education: 'Education',
  energy_environment: 'Energy, environment and farming',
  engineering_manufacturing: 'Engineering, manufacturing and devices',
  finance: 'Finance, accounting and crypto',
  food: 'Food and restaurants',
  games_leisure: 'Games, sports and leisure',
  health: 'Health and medicine',
  insurance: 'Insurance',
  jobs: 'Jobs and pay',
  legal_government: 'Law and government',
  local_services: 'Local services and bookings',
  maps_weather: 'Maps and weather',
  marketing: 'Marketing and sales leads',
  media: 'Images, video and audio',
  news: 'News',
  productivity: 'Tasks, calendars and CRM',
  real_estate: 'Real estate',
  science_research: 'Science and research',
  security: 'Security',
  statistics_open_data: 'Statistics and open data',
  transport_logistics: 'Transport and logistics',
  travel_hospitality: 'Travel and lodging',
  web_search: 'Web search and page reading',
  website_building: 'Website building and publishing',
};

/** 3절 소절: 서버가 밝힌 용도별 수 (2026-12-22). 계정·서버 이름 없음 */
export function purposeSection(d: MonthlyData): string[] {
  const x = d.purposes;
  if (!x) return [];
  const share = (a: number, c: PurposeCount) => (c.checked >= MIN_CHECKED_FOR_SHARE ? pct(a, c.checked) : '–');
  const row = (label: string, c: PurposeCount) => [label, n(c.servers), n(c.accounts), n(c.new_entries), n(c.checked), share(c.answered, c), share(c.auth, c)];
  const sorted = [...PURPOSES].sort((a, b) => x.by_purpose[b].servers - x.by_purpose[a].servers || (a < b ? -1 : 1));
  return [
    '### What MCP servers are for',
    '',
    TODO,
    '',
    `Of ${n(x.entries)} active entries, ${n(x.classified)} (${pct(x.classified, x.entries)}) say enough about themselves to be placed in at least one field; ${n(x.multiple)} are in two or more, so the rows add up to more than the total.`,
    '',
    table(
      ['Field', 'Entries', 'Accounts', 'New in the month', 'Checked', 'Answered without credentials', 'Asked for credentials'],
      [...sorted.map((p) => row(PURPOSE_LABEL[p], x.by_purpose[p])), row('Not classified', x.none), row('All active entries', x.all)],
    ),
    '',
    meta('purposes', d),
    '',
  ];
}

// 소개 문구 (2026-12-29 이반 요청). 하는 일만 적는다 — 안전·보증·점수를 뜻하는 말은 쓰지 않는다.
const CHECK_FIRST = [
  '> **Look up an MCP server before you connect it.** Lowdown checks every server in the official MCP Registry that can be called, once a day, and keeps the dated record: does it answer, does it ask for credentials, and what changed in its tools. Search by name at https://lowdown.art2meta.com/ or add `https://lowdown-proxy.vercel.app/mcp` to your AI assistant. No account needed.',
  '',
];
const ABOUT_SECTION = [
  '## About Lowdown',
  '',
  'Tools that AI assistants depend on can change without a new version number or a notice. Lowdown is an independent, dated record of those changes: facts with dates, no scores and no rankings, open for anyone to recompute.',
  '',
  '- **Choosing a server?** Search its record: https://lowdown.art2meta.com/',
  '- **Using an AI assistant?** Add the remote MCP server `https://lowdown-proxy.vercel.app/mcp`, then ask about a server by name before connecting it.',
  '- **Running a server?** Find its page and request a free report of what Lowdown has recorded about it.',
  '- **Writing or researching?** Use the daily files under CC BY 4.0: https://github.com/PetShopBros/lowdown-data',
  '',
  'Lowdown is made by ART2META: https://art2meta.com/',
];

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** 보고서 제목 (2026-12-29): 검색하는 말(MCP server report, 달)과 그달의 첫 숫자. 비교한 서버가 없으면 숫자 없이. */
export function monthlyTitle(month: string, changedShare: string | null): string {
  const [y, m] = month.split('-');
  return `MCP Server Report, ${MONTH_NAMES[Number(m) - 1]} ${y}${changedShare ? `: ${changedShare} changed their tools` : ''}`;
}

export function renderMonthly(d: MonthlyData): string {
  const labels = basisLabels(parseMonth(d.month));
  const s = d.status;
  const tc = BASES.reduce((a, b) => ({ eligible: a.eligible + d.tool_changes[b].eligible, changed: a.changed + d.tool_changes[b].changed }), { eligible: 0, changed: 0 });
  const c = d.counts;
  // R1·R2 는 서로 겹치지 않는다(버전 바뀜·모름 / 그대로). R3(도구 삭제)는 다른 조건으로 따로 남아 R1·R2 와 겹칠 수 있어 분모에 넣지 않는다.
  //   2026-11 보고서는 R1+R2+R3 로 나눠 68% 로 적었다(정정: 1,243 / 1,688 = 73.6%, 2026-12-09).
  const radarSameVersion = c.notable.R2_changed_same_server_version ?? 0;
  const radar = (c.notable.R1_first_change_after_stable ?? 0) + radarSameVersion;
  const radarRemoved = c.notable.R3_tool_removed ?? 0;
  const radarPackages = NOTABLE_RULES.filter((r) => r.startsWith('P')).reduce((a, r) => a + (c.notable[r] ?? 0), 0);
  const out: string[] = [
    `# ${monthlyTitle(d.month, tc.eligible > 0 ? pct(tc.changed, tc.eligible) : null)}`,
    '',
    'MCP servers are the connectors that let AI assistants such as ChatGPT and Claude use outside tools and data. This report records what servers in the official MCP Registry declared, and what Lowdown observed when it checked them.',
    '',
    'This is the monthly Lowdown Ecosystem Observation Report. How Lowdown\'s own records were read and used is in the separate Data Access Report.',
    '',
    d.partial ? `> DRAFT: generated ${d.generated_at} before the month closed. Numbers will change.` : `> Generated ${d.generated_at} from the database. Period: ${d.period.start} to ${d.period.end} (UTC, end excluded).`,
    '',
    '## In short',
    '',
    `- **${pct(tc.changed, tc.eligible)} of the servers compared changed their tool definitions during the month** (${n(tc.changed)} of ${n(tc.eligible)}). Any difference counts, small ones included. Of ${n(radar)} changes confirmed by fixed rules, ${pct(radarSameVersion, radar)} came with the same server version number.`,
    `- **${n(s.reached_level['2'])} servers listed their tools without credentials**, ${pct(s.reached_level['2'], s.attempted)} of those checked.`,
    `- **${pct(s.status_401_403, s.attempted)} asked for credentials.** Changes to their tools cannot be seen from outside.`,
    '',
    ...CHECK_FIRST,
    ...(d.index ? indexSection(d.index) : []),
    '## 1. At a glance',
    '',
    TODO,
    '',
    `- Remote MCP servers observed: ${n(s.servers)} (${n(s.attempted)} probed, ${n(s.not_called)} not called)`,
    `- Answered \`tools/list\` on their last observed day: ${n(s.reached_level['2'])} (${pct(s.reached_level['2'], s.attempted)} of probed)`,
    `- Returned 401 or 403: ${n(s.status_401_403)} (${pct(s.status_401_403, s.attempted)} of probed)`,
    `- Changed their tool definitions during the month: ${n(tc.changed)} of ${n(tc.eligible)} (${pct(tc.changed, tc.eligible)})`,
    '',
    '## 2. Remote server status',
    '',
    TODO,
    '',
    table(
      ['Last observed level', 'Servers', 'Share of probed'],
      [
        ['2 — answered initialize and tools/list', n(s.reached_level['2']), pct(s.reached_level['2'], s.attempted)],
        ['1 — answered initialize only', n(s.reached_level['1']), pct(s.reached_level['1'], s.attempted)],
        ['0 — returned 401 or 403 (not authenticated by the Scanner)', n(s.status_401_403), pct(s.status_401_403, s.attempted)],
        ['0 — no MCP answer, other', n(s.reached_level['0'] - s.status_401_403), pct(s.reached_level['0'] - s.status_401_403, s.attempted)],
      ],
    ),
    '',
    'HTTP status, error and HTTP 402 tables are in the appendix.',
    '',
    'The Scanner sends `initialize` and `tools/list` only. It never calls a tool and does not authenticate. A 401 or 403 is the status that was observed; it is not classified as success or failure.',

    '',
    table(
      ['Observed', 'Compared', 'Became reachable', 'Became unreachable', 'Unchanged'],
      BASES.map((b) => {
        const t = d.transitions[b];
        return [labels[b], n(t.compared), n(t.became_reachable), n(t.became_unreachable), n(t.unchanged)];
      }),
    ),
    '',
    meta('status', d),
    '',
    meta('transitions', d),
    '',
    `### Fixed sample since ${d.trend.from}`,
    '',
    table(['Week of', 'Members observed', 'Level 2', 'Share'], d.trend.weeks.map((w) => [w.week, n(w.observed), n(w.level2), pct(w.level2, w.observed)])),
    '',
    meta('trend', d),
    '',
    '## 3. MCP Registry',
    '',
    TODO,
    '',
    table(['Change kind', 'Count'], REGISTRY_KINDS.map((k) => [k, n(c.registry_changes[k] ?? 0)])),
    '',
    `Entries at the time of the run: ${n(c.registry_active)}, of which ${n(c.registry_with_remotes)} declare a remote.`,
    '',
    meta('registry', d),
    '',
    ...structureSection(d),
    ...purposeSection(d),
    '### Declared and observed',
    '',
    table(
      ['Declared vs observed', 'Compared', 'Mismatch', 'Share'],
      [
        ['Version', n(d.declared.version_compared), n(d.declared.version_mismatch), pct(d.declared.version_mismatch, d.declared.version_compared)],
        ['Hosts', n(d.declared.host_compared), n(d.declared.host_mismatch), pct(d.declared.host_mismatch, d.declared.host_compared)],
      ],
    ),
    '',
    meta('declared', d),
    '',
    '## 4. Tool definitions',
    '',
    TODO,
    '',
    table(
      ['Observed', 'Servers with 2+ tool lists', 'Changed', 'Share'],
      BASES.map((b) => {
        const t = d.tool_changes[b];
        return [labels[b], n(t.eligible), n(t.changed), pct(t.changed, t.eligible)];
      }),
    ),
    '',
    `Tool count on the last observed day (${n(d.tool_count.servers)} servers, median ${d.tool_count.median ?? 'n/a'}):`,
    '',
    table(['Tools', 'Servers'], d.tool_count.buckets.map((x) => [x.key, n(x.count)])),
    '',
    meta('tools', d),
    '',
    '## 5. Packages',
    '',
    TODO,
    '',
    table(['npm change', 'Count'], NPM_CHANGE_KINDS.map((k) => [k, n(c.npm_changes[k] ?? 0)])),
    '',
    table(['PyPI change', 'Count'], PYPI_CHANGE_KINDS.map((k) => [k, n(c.pypi_changes[k] ?? 0)])),
    '',
    `npm state: ${n(c.npm_state.found)} found (${n(c.npm_state.deprecated)} deprecated), ${n(c.npm_state.not_found)} not found. PyPI state: ${n(c.pypi_state.found)} found, ${n(c.pypi_state.not_found)} not found; project status archived ${n(c.pypi_state.archived)}, quarantined ${n(c.pypi_state.quarantined)}, deprecated ${n(c.pypi_state.deprecated)}.`,
    '',
    'These counts are not in the public dataset. Per server, the same facts are returned by `get_lowdown` (menu `packages`).',
    '',
    meta('packages', d),
    '',
    '## 6. Radar and stdio sandbox (totals)',
    '',
    TODO,
    '',
    `- Tool-definition changes confirmed by the radar rules (R1–R2): ${n(radar)}, of which ${n(radarSameVersion)} (${pct(radarSameVersion, radar)}) without a server version change. This share is a floor: changes where the version could not be read are not counted as unchanged.`,
    `- Tool removals confirmed by the radar rules (R3, can overlap with the line above): ${n(radarRemoved)}.`,
    ...radarKindsTable(c),
    `- Declared-package facts recorded by the radar rules (P1–P7): ${n(radarPackages)}.`,
    `- stdio sandbox: ${n(c.sandbox.versions)} package versions run; ${pct(c.sandbox.ok, c.sandbox.versions)} answered \`tools/list\` on their last run.`,
    '',
    'Per-server results: radar records with `menu=radar` and the `radar` dataset (public since 2026-12-10), stdio sandbox results with `menu=stdio` and the `stdio_sandbox` dataset (public since 2026-12-08). Behavior observations from the sandbox are not published.',
    '',
    meta('private', d),
    '',
    '## 7. Method and data',
    '',
    TODO,
    '',
    '- Public dataset (CC BY 4.0): https://github.com/PetShopBros/lowdown-data',
    '- Radar rules: https://github.com/PetShopBros/lowdown-proxy/blob/main/scanner/RADAR.md',
    '- stdio sandbox: https://github.com/PetShopBros/lowdown-proxy/blob/main/sandbox/README.md',
    `- Observation rows read for the month: ${n(d.observation_rows)}`,
    '',
    '### Coverage',
    '',
    table(
      ['Observed', 'Servers', 'Coverage'],
      [
        [labels.fixed, n(d.coverage.fixed.servers), d.coverage.fixed.median_days === null ? 'n/a' : `median ${d.coverage.fixed.median_days} of ${d.coverage.month_days} days`],
        [
          labels.rotating,
          n(d.coverage.rotating.servers),
          `${n(d.coverage.rotating.over_gap)} of ${n(d.coverage.rotating.compared)} (${pct(d.coverage.rotating.over_gap, d.coverage.rotating.compared)}) had a gap of more than ${d.coverage.rotating.gap_days} days since ${d.coverage.rotating.steady_from}` +
            (d.coverage.rotating.stale_in_registry === null
              ? ''
              : `; ${n(d.coverage.rotating.stale_in_registry)} still active in the Registry with a remote had no check in the ${d.coverage.rotating.gap_days} days before ${d.coverage.rotating.reference_day}`),
        ],
      ],
    ),
    '',
    meta('coverage', d),
    '',
    ...RECORDS_SECTION,
    '',
    '## Appendix: detailed status tables',
    '',
    table(['HTTP status (representative attempt)', 'Servers'], s.http_status.slice(0, 10).map((x) => [x.key, n(x.count)])),
    '',
    table(['error_type', 'Servers'], s.error_type.slice(0, 10).map((x) => [x.key, n(x.count)])),
    '',
    '_Same servers and days as the first table of section 2._',
    '',
    '### What the HTTP 402 answers said',
    '',
    `Servers whose last observed day returned HTTP 402: ${n(d.payment.servers_402)}.`,
    '',
    table(
      ['What the 402 said', 'Servers'],
      [
        ...PAYMENT_PROTOCOLS.map((p) => {
          const x = d.payment.terms[p];
          return [`Payment terms stated: ${PAYMENT_PROTOCOL_LABEL[p]}`, n(x.servers) + (x.nonstandard ? ` (${n(x.nonstandard)} nonstandard)` : '')];
        }),
        ...(['vercel', 'alpic', 'supabase', 'other'] as const).map((p) => [`Hosting-platform limit, not a payment request: ${PAYMENT_PLATFORM_LABEL[p]}`, n(d.payment.platform[p])]),
        ['402 without readable terms', n(d.payment.unreadable)],
        ['Not read (402 recorded before 2026-11-12)', n(d.payment.not_read)],
      ],
    ),
    '',
    `Stage of the 402: ${n(d.payment.stage.initialize)} at \`initialize\`, ${n(d.payment.stage.tools_list)} at \`tools/list\`` + (d.payment.stage.unknown ? `, ${n(d.payment.stage.unknown)} not recorded.` : '.'),
    '',
    meta('payment', d),
    '',
    ...ABOUT_SECTION,
  ];
  return out.join('\n');
}

// 8절: Lowdown 이 기록하는 것과 읽는 곳 — 고정 문단(숫자 없음, 해설 자리 없음, Basis 줄 없음).
//   기준: public/llms.txt·menu.json·vercel.json·.github/workflows/backup.yml (2026-11-30 확인).
//   지금 동작하는 기능만 싣는다. 예정 항목(영수증, watch 등)은 넣지 않는다. 지시문 없이 사실과 호출 방법만(헌장 원칙 12).
//   기능이 생기거나 바뀌면 이 목록도 같이 고친다.
const SITE = 'https://lowdown-proxy.vercel.app';
export const RECORDS_SECTION: readonly string[] = [
  '## 8. What Lowdown records',
  '',
  'Everything Lowdown records, whether it is published, and where it can be read. Numbers for most of these are in the sections above.',
  '',
  '### Observations',
  '',
  table(
    ['Record', 'Published', 'Read it with'],
    [
      [
        'Protocol check: `initialize` and `tools/list` without credentials, no tool is called. A fixed sample of Registry entries daily (since 2026-10-07; 10,000 entries since 2026-10-29), the other Registry remotes daily since 2026-12-24 (every 3 days from 2026-11-06 to 2026-12-23), servers looked up on Lowdown daily (since 2026-10-27).',
        'Yes, daily dataset',
        'menu `status`, `history`',
      ],
      ['Tool definitions: hashes of schemas and descriptions, and changes with or without a server version change. Full definitions are kept privately.', 'Hashes in the dataset; full text not published', 'menu `tools`, `tool-list`'],
      ['Content markers: a URL in a tool description, or invisible Unicode characters, that appeared with a definition change.', 'Per server', 'menu `content-flags`'],
      ['MCP Registry declarations and their changes (daily files since 2026-10-19), and declared versus observed version, hosts and server cards.', 'Yes', 'menu `registry`, `declared-vs-observed`; dataset `registry_changes`'],
      ['Declared npm and PyPI packages: deprecated, yanked, archived or quarantined, 404, checked daily from public metadata.', 'Per server; not in the dataset', 'menu `packages`; lookup by `npm:` or `pypi:` name'],
      ['Payment conditions: HTTP 402 at `initialize` or `tools/list` with stated x402, MPP or L402 terms, and payment support declared in a server card or an ERC-8004 registration file. Lowdown does not pay.', 'Per server', 'menu `payment`'],
      ['Interactions reported by agents and by the `lowdown-proxy` stdio proxy. Kept apart from observations and not verified by Lowdown.', 'Per server', 'menu `agent-reports`; `compare_tools`'],
      ['Radar: rule-based facts about declared packages (P1–P7) and tool definitions (R1–R3), recorded daily since 2026-10-26 (earlier records computed from existing observations, from 2026-10-15).', 'Yes, daily dataset since 2026-12-10 (`radar`, every record from 2026-10-15); per server, its records and those of its declared packages', 'menu `radar`; dataset `radar`; rules: scanner/RADAR.md (section 7)'],
      ['stdio sandbox: declared packages installed in isolation and checked with `initialize` and `tools/list` over stdio, since 2026-10-23.', 'Yes, daily dataset since 2026-12-08 (`stdio_sandbox`, every run from 2026-10-23); per server, the latest run per package version', 'menu `stdio`; dataset `stdio_sandbox`; method: sandbox/README.md (section 7)'],
    ],
  ),
  '',
  'Sets: menu `install-check` (status, payment, packages, stdio, declared-vs-observed, content-flags) and `change-watch` (tools, content-flags, declared-vs-observed, Registry changes in 30 days).',
  '',
  '### Ways to read',
  '',
  `- Lookup API: \`GET ${SITE}/api/reputation/{target}?menu={menu}\`, no authentication. Menus: ${SITE}/menu.json`,
  `- Find by condition or by what a server does: \`GET ${SITE}/api/find\``,
  `- Remote MCP server: \`${SITE}/mcp\` (tools \`get_lowdown\`, \`find_servers\`), read-only, no authentication.`,
  '- stdio MCP server: `npx -y -p lowdown-proxy lowdown-mcp` (tools `get_lowdown`, `compare_tools`, `record_interaction`, `get_node_stats`).',
  '- `lowdown-proxy`: a stdio proxy placed in front of an MCP server. It can report call outcomes to Lowdown, and adds the `install-check` record to the wrapped server\'s `initialize` response.',
  `- Server pages: ${SITE}/servers, one page per observed server with the \`install-check\` facts as JSON (\`lowdown.evidence-snapshot\`), a per-server RSS feed (\`/servers/{namespace}/{name}/feed.xml\`) and a badge (\`badge.svg\`). Search: ${SITE}/search`,
  `- Descriptions for agents: ${SITE}/llms.txt and ${SITE}/openapi.json`,
  '',
  '### Bulk data and integrity',
  '',
  '- Daily dataset (CC BY 4.0): https://github.com/PetShopBros/lowdown-data, copied daily to https://huggingface.co/datasets/art2meta/lowdown-mcp-observations. `MANIFEST.csv` lists every file with its row count and SHA-256.',
  '- Daily record page with RSS and JSON Feed: https://petshopbros.github.io/lowdown-data/',
  '- Daily signature (since 2026-11-13): the public and private archive manifests are signed once per UTC day with Ed25519 (`lowdown-attestation/1`), each linked to the previous one, and timestamped with OpenTimestamps. Files: `attest/` in the dataset. A signature shows that Lowdown held those files at that time; it does not show that what a server said was true.',
  '',
  '### About Lowdown itself',
  '',
  `- Operating status, hourly: ${SITE}/status.json`,
  `- Agent Observatory: named systems that visited Lowdown in the last 30 days, by declared User-Agent: ${SITE}/agents`,
  '- How Lowdown\'s own records were read and used: the separate Data Access Report.',
  '',
];

// ── DB 입출력 ───────────────────────────────────────

export interface MonthlyDeps {
  fetchImpl?: typeof fetch;
  pageSize?: number;
}

async function get(url: string, init: () => RequestInit, label: string, deps: MonthlyDeps): Promise<Response> {
  if (!deps.fetchImpl) return fetchRetry(url, init, label);
  const res = await deps.fetchImpl(url, init());
  if (!res.ok) throw new Error(`${label} failed: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`.trim());
  return res;
}

/** scanner_observations 를 [sinceIso, endIso) 범위에서 (observed_at, id) keyset 으로 읽어 페이지마다 onPage 에 넘긴다. 행 수를 돌려준다. */
export async function streamObservations(
  cfg: SupabaseConfig,
  sinceIso: string,
  endIso: string,
  onPage: (rows: MonthRow[]) => void,
  deps: MonthlyDeps = {},
): Promise<number> {
  const pageSize = deps.pageSize ?? 1000;
  const base = cfg.url.replace(/\/+$/, '');
  let after: { at: string; id: number } | null = null;
  let total = 0;
  for (;;) {
    const qs = new URLSearchParams();
    qs.set('select', MONTH_COLUMNS);
    qs.append('observed_at', `gte.${after ? after.at : sinceIso}`);
    qs.append('observed_at', `lt.${endIso}`);
    qs.set('source', `in.(${MONTHLY_SOURCES.join(',')})`);
    if (after) qs.set('or', `(observed_at.gt."${after.at}",and(observed_at.eq."${after.at}",id.gt.${after.id}))`);
    qs.set('order', 'observed_at.asc,id.asc');
    qs.set('limit', String(pageSize));
    const res = await get(
      `${base}/rest/v1/scanner_observations?${qs.toString()}`,
      () => ({ headers: supabaseHeaders(cfg.key, { Accept: 'application/json' }), signal: AbortSignal.timeout(30_000) }),
      'monthly observations read',
      deps,
    );
    const page = (await res.json()) as MonthRow[];
    if (!Array.isArray(page)) throw new Error('monthly observations read: unexpected response shape');
    onPage(page);
    total += page.length;
    if (page.length < pageSize) break;
    const last = page[page.length - 1];
    const at = last?.observed_at;
    const id = last?.id;
    if (typeof at !== 'string' || typeof id !== 'number') throw new Error('monthly observations read: keyset columns missing');
    if (after && at === after.at && id <= after.id) throw new Error('monthly observations read: keyset did not advance');
    after = { at, id };
  }
  return total;
}

/** registry_state 중 지워지지 않은 항목의 version·hosts (name keyset) */
export async function fetchRegistryDecls(cfg: SupabaseConfig, deps: MonthlyDeps = {}): Promise<Map<string, RegistryDecl>> {
  const pageSize = deps.pageSize ?? 1000;
  const base = cfg.url.replace(/\/+$/, '');
  const out = new Map<string, RegistryDecl>();
  let after: string | null = null;
  for (;;) {
    const qs = new URLSearchParams({ select: 'name,version,hosts,status', removed_at: 'is.null', order: 'name.asc', limit: String(pageSize) });
    if (after !== null) qs.set('name', `gt.${after}`);
    const res = await get(
      `${base}/rest/v1/registry_state?${qs.toString()}`,
      () => ({ headers: supabaseHeaders(cfg.key, { Accept: 'application/json' }), signal: AbortSignal.timeout(30_000) }),
      'registry_state read',
      deps,
    );
    const page = (await res.json()) as Array<{ name: string; version: string | null; hosts: string[] | null; status?: string | null }>;
    if (!Array.isArray(page)) throw new Error('registry_state read: unexpected response shape');
    // 진행 판정은 "새 이름이 들어왔는가"로 한다. DB 정렬(콜레이션)과 JS 문자열 비교는 대소문자·기호 순서가 달라서
    // last <= after 로 비교하면 실제로는 넘어간 페이지를 멈춘 것으로 잘못 판정한다(2026-11-15 시험 실행에서 발생).
    const before = out.size;
    for (const r of page) out.set(r.name, { version: r.version ?? '', hosts: Array.isArray(r.hosts) ? r.hosts : [], status: typeof r.status === 'string' ? r.status : null });
    if (page.length < pageSize) break;
    const last = page[page.length - 1]!.name;
    if (out.size === before || last === after) throw new Error('registry_state read: keyset did not advance');
    after = last;
  }
  return out;
}

/** 행을 받지 않고 개수만 (HEAD + Prefer: count=exact → Content-Range: *\/N) */
export async function countRows(cfg: SupabaseConfig, table: string, filters: Record<string, string>, deps: MonthlyDeps = {}): Promise<number> {
  if (!/^[a-z_]{1,64}$/.test(table)) throw new Error(`bad table name: ${table}`);
  const base = cfg.url.replace(/\/+$/, '');
  const qs = new URLSearchParams({ select: '*', ...filters });
  const res = await get(
    `${base}/rest/v1/${table}?${qs.toString()}`,
    () => ({ method: 'HEAD', headers: supabaseHeaders(cfg.key, { Prefer: 'count=exact' }), signal: AbortSignal.timeout(30_000) }),
    `${table} count`,
    deps,
  );
  const m = /\/(\d+)$/.exec(res.headers.get('content-range') ?? '');
  if (!m) throw new Error(`${table} count: Content-Range missing`);
  return Number(m[1]);
}

export async function fetchCounts(cfg: SupabaseConfig, range: MonthRange, deps: MonthlyDeps = {}): Promise<CountsInput> {
  const c = (table: string, f: Record<string, string>) => countRows(cfg, table, f, deps);
  const inMonth = (col: string) => ({ and: `(${col}.gte.${range.startDay},${col}.lt.${range.endDay})` });
  // 레이다 R1·R2 의 evidence.kinds 별 개수 (2026-12-10). jsonb 포함(cs)만 쓴다: names 포함 / schema 포함 / 둘 다 포함.
  const radarKinds = async () => {
    const rule = { R1: 'R1_first_change_after_stable', R2: 'R2_changed_same_server_version' } as const;
    const one = async (r: string, kinds: string) => c('scanner_notable', { ...inMonth('day'), rule_id: `eq.${r}`, 'evidence->kinds': `cs.${kinds}` });
    const out = {} as Record<'R1' | 'R2', { names: number; schema: number; both: number }>;
    for (const k of ['R1', 'R2'] as const) {
      out[k] = { names: await one(rule[k], '["names"]'), schema: await one(rule[k], '["schema"]'), both: await one(rule[k], '["schema","names"]') };
    }
    return out;
  };
  const kinds = async (table: string, col: string, ks: readonly string[], key = 'kind') => {
    const out: Record<string, number> = {};
    for (const k of ks) out[k] = await c(table, { ...inMonth(col), [key]: `eq.${k}` });
    return out;
  };
  return {
    registry_changes: await kinds('registry_changes', 'detected_on', REGISTRY_KINDS),
    registry_active: await c('registry_state', { removed_at: 'is.null' }),
    registry_with_remotes: await c('registry_state', { removed_at: 'is.null', remotes_key: 'neq.' }),
    npm_changes: await kinds('npm_package_changes', 'detected_on', NPM_CHANGE_KINDS),
    npm_state: {
      found: await c('npm_package_state', { status: 'eq.found' }),
      not_found: await c('npm_package_state', { status: 'eq.not_found' }),
      deprecated: await c('npm_package_state', { status: 'eq.found', deprecated: 'is.true' }),
    },
    pypi_changes: await kinds('pypi_package_changes', 'detected_on', PYPI_CHANGE_KINDS),
    pypi_state: {
      found: await c('pypi_package_state', { status: 'eq.found' }),
      not_found: await c('pypi_package_state', { status: 'eq.not_found' }),
      archived: await c('pypi_package_state', { project_status: 'eq.archived' }),
      quarantined: await c('pypi_package_state', { project_status: 'eq.quarantined' }),
      deprecated: await c('pypi_package_state', { project_status: 'eq.deprecated' }),
    },
    notable: await kinds('scanner_notable', 'day', NOTABLE_RULES, 'rule_id'),
    notable_kinds: await radarKinds(),
    sandbox: {
      versions: await c('sandbox_state', {}),
      npm: await c('sandbox_state', { registry_type: 'eq.npm' }),
      pypi: await c('sandbox_state', { registry_type: 'eq.pypi' }),
      done: await c('sandbox_state', { done: 'is.true' }),
      ok: await c('sandbox_state', { last_outcome: 'eq.ok' }),
    },
  };
}
