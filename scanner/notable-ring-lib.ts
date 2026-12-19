// 레이다 순환 확대: 고정 표본 밖 서버의 도구 정의 규칙(S1·S2·S3) → scanner_notable_ring (비공개) — 순수 함수 + DB 입출력
//   원자료: scanner_observations 의 scanner_rotating(3일에 한 번) + scanner_requested(조회돼 매일) 관찰, reached_level=2. 읽기만 한다.
//   비교 단위·변경·확인 조건은 R 규칙(notable-tools-lib.ts)과 같다: (서버, 원격 주소)의 하루 마지막 관찰끼리, 다음 관찰에서도 그대로일 때만.
//   R 과 다른 점은 안정 조건이다. 점검 간격이 사흘이라 "비교 7번"은 약 3주가 된다 → 비교 3번 이상이고 9일 이상 그대로.
//     그래서 규칙 이름을 나눈다. R 과 S 의 건수·비율은 합치지 않는다.
//     시험(2026-12-20): 매일 보는 고정 표본을 사흘 간격으로 솎아 같은 조건을 돌리면, 그대로라고 본 기간에 숨은 변경이 없던 비율 99.8%.
//   규칙 (rule_version 1)
//     S1_ring_first_change_after_stable    그대로이던 정의가 바뀜 (서버 버전도 바뀌었거나 알 수 없음)
//     S2_ring_changed_same_server_version  S1 과 같되 서버 버전은 그대로 (S1 과 겹치지 않는다)
//     S3_ring_tool_removed                 도구 이름 집합이 바뀌고 도구 수가 줄어듦 (안정 조건 없음)
//     셋 다 직전 관찰과의 간격이 6일 이하일 때만(순환 한 번 빠짐까지).
//   day = 바뀐 정의를 처음 본 날. 실제로 바뀐 때는 compared_with 와 day 사이다.
//   scanner_notable 에 넣지 않는 이유: 그 표의 행은 공개 일별 파일(radar/)에 그대로 실린다(archive-lib.ts). 공개 전에는 표를 나눈다.

import { supabaseHeaders, type SupabaseConfig } from './lib.ts';
import { sameDef, TARGET, toolsGroupKey, toPoint, type ObsIn, type Point } from './notable-tools-lib.ts';
import { postBatches, type DiffIoDeps } from './registry-diff.ts';

export const RING_RULE_VERSION = 1;
export const RING_SOURCES = ['scanner_rotating', 'scanner_requested'] as const;
/** 순환 관찰 첫날 */
export const RING_OBS_FROM = '2026-11-09';
/** 순환만으로 안정 조건을 채울 수 있는 첫 무렵. 이보다 이른 변경은 기록하지 않는다. */
export const RING_FROM = '2026-11-21';
export const RING_STABLE_COMPARISONS = 3;
export const RING_STABLE_DAYS = 9;
export const RING_MAX_GAP_DAYS = 6;
/** 매일 다시 읽는 기간(일) */
export const RING_WINDOW_DAYS = 30;
/** 마지막 기록일보다 이만큼 앞부터 읽는다(안정 9일 + 빠짐 + 확인 여유). 오래 멈췄다 돌아도 사이가 비지 않는다. */
const RING_LOOKBACK_DAYS = 20;

export type RingRuleId = 'S1_ring_first_change_after_stable' | 'S2_ring_changed_same_server_version' | 'S3_ring_tool_removed';

export interface RingRow {
  day: string;
  rule_id: RingRuleId;
  rule_version: number;
  subject: string;
  group_key: string;
  evidence: Record<string, unknown>;
}

interface RingChange {
  rule: RingRuleId;
  kinds: string[];
  from: Point;
  to: Point;
  stable: number;
  stableDays: number;
  confirmedOn: string;
}

const DAY_MS = 86_400_000;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
const minusDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) - n * DAY_MS).toISOString().slice(0, 10);

/** 원격 하나의 하루 1점 목록(날짜순) → 확인된 변경 */
export function ringChanges(points: readonly Point[]): RingChange[] {
  const out: RingChange[] = [];
  let stable = 0; // 연속으로 그대로였던 비교 수
  let start = points[0]?.day ?? ''; // 지금 정의를 처음 본 날
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1]!;
    const cur = points[i]!;
    if (sameDef(prev, cur)) {
      stable++;
      continue;
    }
    const next = points[i + 1];
    if (next && sameDef(cur, next) && daysBetween(prev.day, cur.day) <= RING_MAX_GAP_DAYS) {
      const kinds: string[] = [];
      if (cur.sh !== prev.sh) kinds.push('schema');
      if (cur.dh !== prev.dh) kinds.push('desc');
      if (cur.nh && prev.nh && cur.nh !== prev.nh) kinds.push('names');
      const stableDays = daysBetween(start, prev.day);
      const add = (rule: RingRuleId) => out.push({ rule, kinds, from: prev, to: cur, stable, stableDays, confirmedOn: next.day });
      if (stable >= RING_STABLE_COMPARISONS && stableDays >= RING_STABLE_DAYS) {
        const sameVersion = cur.ver !== null && prev.ver !== null && cur.ver === prev.ver;
        add(sameVersion ? 'S2_ring_changed_same_server_version' : 'S1_ring_first_change_after_stable');
      }
      if (kinds.includes('names') && cur.cnt !== null && prev.cnt !== null && cur.cnt < prev.cnt) add('S3_ring_tool_removed');
    }
    stable = 0;
    start = cur.day;
  }
  return out;
}

/** 관찰 행 → 확인된 순환 레이다 행 (서버·규칙·날짜당 1행). minDay 이전 변경은 내지 않는다. */
export function buildRingNotable(rows: readonly ObsIn[], opts: { minDay?: string } = {}): { rows: RingRow[]; skipped: number } {
  const minDay = opts.minDay ?? RING_FROM;
  let skipped = 0;
  const byRemote = new Map<string, { target: string; days: Map<string, Point> }>();
  for (const o of rows) {
    if (typeof o.target_id !== 'string' || !TARGET.test(o.target_id)) {
      skipped++;
      continue;
    }
    const p = toPoint(o);
    if (!p) continue;
    const key = `${o.target_id}\u0000${o.remote_url ?? ''}`;
    let e = byRemote.get(key);
    if (!e) byRemote.set(key, (e = { target: o.target_id, days: new Map() }));
    const had = e.days.get(p.day);
    if (!had || had.at <= p.at) e.days.set(p.day, p);
  }

  const merged = new Map<string, { target: string; c: RingChange; remotes: number }>();
  for (const key of [...byRemote.keys()].sort()) {
    const { target, days } = byRemote.get(key)!;
    const points = [...days.values()].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
    for (const c of ringChanges(points)) {
      if (c.to.day < minDay) continue;
      const k = `${c.to.day} ${c.rule} ${target}`;
      const had = merged.get(k);
      if (had) had.remotes++;
      else merged.set(k, { target, c, remotes: 1 });
    }
  }

  const out: RingRow[] = [];
  for (const { target, c, remotes } of merged.values()) {
    const m = TARGET.exec(target)!;
    const server = `${m[1]}/${m[2]}`;
    out.push({
      day: c.to.day,
      rule_id: c.rule,
      rule_version: RING_RULE_VERSION,
      subject: server,
      group_key: toolsGroupKey(m[1]!),
      evidence: {
        server,
        kinds: c.kinds,
        tool_count: c.from.cnt !== null && c.to.cnt !== null ? { from: c.from.cnt, to: c.to.cnt } : null,
        server_version: c.from.ver === c.to.ver ? c.to.ver : { from: c.from.ver, to: c.to.ver },
        // 읽은 기간 안에서 센 값이라 "적어도"이다
        unchanged_comparisons_before: c.stable,
        unchanged_days_before: c.stableDays,
        compared_with: c.from.day,
        confirmed_on: c.confirmedOn,
        remotes_changed: remotes,
      },
    });
  }
  out.sort((a, b) => (a.day !== b.day ? (a.day < b.day ? -1 : 1) : a.rule_id !== b.rule_id ? (a.rule_id < b.rule_id ? -1 : 1) : a.subject < b.subject ? -1 : a.subject > b.subject ? 1 : 0));
  return { rows: out, skipped };
}

/** 읽기 시작일: 기록이 없으면 순환 첫날부터(소급), 있으면 최근 30일과 "마지막 기록일 - 20일" 중 이른 쪽. 순환 첫날보다 이르지는 않다. */
export function ringSince(latestDay: string | null, now: Date): string {
  if (latestDay === null) return RING_OBS_FROM;
  const recent = minusDays(now.toISOString().slice(0, 10), RING_WINDOW_DAYS);
  const fromLatest = minusDays(latestDay, RING_LOOKBACK_DAYS);
  const since = fromLatest < recent ? fromLatest : recent;
  return since < RING_OBS_FROM ? RING_OBS_FROM : since;
}

// ─────────────────────────────────────────────
// DB 입출력
// ─────────────────────────────────────────────

export async function fetchRingLatestDay(cfg: SupabaseConfig, deps: DiffIoDeps = {}): Promise<string | null> {
  const res = await (deps.fetchImpl ?? fetch)(`${cfg.url.replace(/\/+$/, '')}/rest/v1/scanner_notable_ring?select=day&order=day.desc&limit=1`, {
    headers: supabaseHeaders(cfg.key, { Accept: 'application/json' }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`scanner_notable_ring read failed: HTTP ${res.status}`);
  const rows = (await res.json()) as Array<{ day?: unknown }>;
  if (!Array.isArray(rows)) throw new Error('scanner_notable_ring read failed: unexpected response');
  const day = rows[0]?.day;
  if (rows.length > 0 && (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day))) throw new Error('scanner_notable_ring read failed: unexpected day');
  return typeof day === 'string' ? day : null;
}

/** 반환값 = 새로 들어간 행 수(이미 있던 행 제외) */
export function insertRingNotable(cfg: SupabaseConfig, rows: readonly RingRow[], deps: DiffIoDeps = {}): Promise<number> {
  return postBatches(cfg, 'scanner_notable_ring?on_conflict=day,rule_id,subject&select=id', rows, 'resolution=ignore-duplicates,return=representation', deps);
}
