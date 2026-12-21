// 월간 보고서 3절 "Structure of the Registry" 집계 (2026-12-20). 설계: 프로젝트 문서 claude/lowdown-macro-structure-2026-12-20.md
//   원칙:
//     1) 계정·서버·호스트 이름은 결과에 넣지 않는다. 수와 비율만(순위표 금지).
//     2) 서버 수와 계정 수를 항상 함께 낸다. 한 계정이 수천 개를 올리면 서버 수만으로는 세계가 커진 것처럼 보인다.
//     3) "계정" = Registry 이름의 '/' 앞부분(소문자). 운영 주체와 같지 않다.
//   월초·월말 값은 registry_state 의 first_seen_at·removed_at 으로 되짚는다. status(deprecated 등)는 지난 시점 값을 알 수 없어 거르지 않는다.

import { supabaseHeaders, type SupabaseConfig } from './lib.ts';
import { fetchRetry } from './rest-retry.ts';

const DAY_MS = 86_400_000;
const dayNum = (day: string): number => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);

/** 첫 관찰: 등록 뒤 0~6일 / 나중 관찰: 28~34일. 순환 관찰이 3일마다라 7일 구간이면 보통 두 번 이상 들어온다. */
export const FIRST_WINDOW_DAYS = 6;
export const LATER_FROM_DAYS = 28;
export const LATER_TO_DAYS = 34;
/** 등록일을 알 수 있는 첫 날: 기록 시작(2026-10-19) 다음 날 */
export const FIRST_KNOWN_DAY = '2026-10-20';

export interface RegistryRow {
  name: string;
  first_day: string; // YYYY-MM-DD (UTC)
  baseline: boolean; // 기록 시작(2026-10-19) 때 이미 있던 항목 — 등록일을 모른다
  removed_day: string | null;
}

export function accountOf(name: string): string {
  const i = name.indexOf('/');
  return (i < 0 ? name : name.slice(0, i)).toLowerCase();
}

export interface Concentration {
  entries: number;
  accounts: number;
  top10_entries: number;
  top1pct_accounts: number; // 상위 1% 계정 수(최소 1, 내림)
  top1pct_entries: number;
  single_accounts: number; // 항목이 하나뿐인 계정
}

export function concentration(names: readonly string[]): Concentration {
  const m = new Map<string, number>();
  for (const x of names) {
    const a = accountOf(x);
    m.set(a, (m.get(a) ?? 0) + 1);
  }
  const s = [...m.values()].sort((a, b) => b - a);
  const sum = (k: number) => s.slice(0, k).reduce((a, b) => a + b, 0);
  const top = s.length ? Math.max(1, Math.floor(s.length / 100)) : 0;
  return { entries: names.length, accounts: s.length, top10_entries: sum(10), top1pct_accounts: top, top1pct_entries: sum(top), single_accounts: s.filter((x) => x === 1).length };
}

export interface Growth {
  new_entries: number;
  accounts: number; // 그 달에 새 항목을 올린 계정
  new_accounts: number; // 그중 월초 전에는 기록에 항목이 하나도 없던 계정
  from_existing: number; // 월초 전부터 있던 계정이 올린 새 항목
}

/** [startDay, endDay) 에 처음 기록된 항목 */
export function growth(rows: readonly RegistryRow[], startDay: string, endDay: string): Growth {
  const before = new Set<string>();
  for (const r of rows) if (r.first_day < startDay) before.add(accountOf(r.name));
  const added = rows.filter((r) => !r.baseline && r.first_day >= startDay && r.first_day < endDay).map((r) => accountOf(r.name));
  const accounts = new Set(added);
  return {
    new_entries: added.length,
    accounts: accounts.size,
    new_accounts: [...accounts].filter((a) => !before.has(a)).length,
    from_existing: added.filter((a) => before.has(a)).length,
  };
}

/** day 시작 시점(UTC 00:00)에 기록에 있던 항목 이름 */
export function presentAt(rows: readonly RegistryRow[], day: string): string[] {
  return rows.filter((r) => r.first_day < day && (r.removed_day === null || r.removed_day >= day)).map((r) => r.name);
}

// ── 새 서버가 한 달 뒤에도 응답하는가 ─────────────────────

interface Track {
  firstSeen: number;
  removed: number | null;
  first: { day: number; level: number } | null; // 첫 구간의 가장 이른 관찰 날, 그날 최고 단계
  laterBest: number; // 나중 구간 최고 단계 (-1 = 관찰 없음)
  last: { day: number; level: number } | null; // 나중 구간의 마지막 관찰 날, 그날 최고 단계
}

export interface SurvivalState {
  from: string; // 등록일 범위(양끝 포함)
  to: string;
  tracks: Map<string, Track>; // target_id(mcp:이름)
}

/** 등록 뒤 34일째가 그 달 안에 드는 새 항목 → 등록일 범위가 달마다 겹치지 않고 이어진다 */
export function newSurvival(rows: readonly RegistryRow[], startDay: string, endDay: string): SurvivalState {
  const iso = (d: number) => new Date(d * DAY_MS).toISOString().slice(0, 10);
  const planned = iso(dayNum(startDay) - LATER_TO_DAYS);
  const from = planned < FIRST_KNOWN_DAY ? FIRST_KNOWN_DAY : planned;
  const to = iso(dayNum(endDay) - 1 - LATER_TO_DAYS);
  const tracks = new Map<string, Track>();
  for (const r of rows) {
    if (r.baseline || r.first_day < from || r.first_day > to) continue;
    tracks.set(`mcp:${r.name}`, { firstSeen: dayNum(r.first_day), removed: r.removed_day === null ? null : dayNum(r.removed_day), first: null, laterBest: -1, last: null });
  }
  return { from, to, tracks };
}

export interface SurvivalObs {
  target_id: string;
  observed_at: string;
  reached_level: number | null;
  error_type: string | null;
}

/** 관찰 행(순서 무관)을 더한다. 호출하지 않은 행(blocked_url)은 관찰로 세지 않는다. */
export function trackSurvival(s: SurvivalState, rows: readonly SurvivalObs[]): void {
  for (const r of rows) {
    const t = s.tracks.get(r.target_id);
    if (!t || r.error_type === 'blocked_url') continue;
    const day = dayNum(r.observed_at.slice(0, 10));
    const age = day - t.firstSeen;
    const level = r.reached_level === 1 || r.reached_level === 2 ? r.reached_level : 0;
    if (age >= 0 && age <= FIRST_WINDOW_DAYS) {
      if (!t.first || day < t.first.day) t.first = { day, level };
      else if (day === t.first.day && level > t.first.level) t.first.level = level;
    } else if (age >= LATER_FROM_DAYS && age <= LATER_TO_DAYS) {
      if (level > t.laterBest) t.laterBest = level;
      if (!t.last || day > t.last.day) t.last = { day, level };
      else if (day === t.last.day && level > t.last.level) t.last.level = level;
    }
  }
}

export interface Survival {
  from: string;
  to: string;
  observed_first: number; // 첫 구간에 관찰이 있던 서버
  answered_first: number; // 그중 첫 관찰 날 tools/list 에 응답(단계 2)
  still_any: number; // answered_first 중 나중 구간에 한 번이라도 단계 2
  still_last: number; // answered_first 중 나중 구간 마지막 관찰 날 단계 2
  not_answering: number; // 나중 구간에 관찰은 있으나 단계 2 없음
  removed: number; // 34일째까지 Registry 에서 빠짐
  not_observed: number; // 나중 구간에 관찰 없음
}

export function survival(s: SurvivalState): Survival {
  const o: Survival = { from: s.from, to: s.to, observed_first: 0, answered_first: 0, still_any: 0, still_last: 0, not_answering: 0, removed: 0, not_observed: 0 };
  for (const t of s.tracks.values()) {
    if (!t.first) continue;
    o.observed_first++;
    if (t.first.level !== 2) continue;
    o.answered_first++;
    // 빠진 항목은 빠지기 전에 응답했더라도 "남음"으로 세지 않는다
    if (t.removed !== null && t.removed - t.firstSeen <= LATER_TO_DAYS) o.removed++;
    else if (t.laterBest < 0) o.not_observed++;
    else if (t.laterBest === 2) {
      o.still_any++;
      if (t.last!.level === 2) o.still_last++;
    } else o.not_answering++;
  }
  return o;
}

export interface StructureSummary {
  start: Concentration;
  end: Concentration;
  growth: Growth;
  survival: Survival;
}

export function buildStructure(rows: readonly RegistryRow[], s: SurvivalState, startDay: string, endDay: string): StructureSummary {
  return { start: concentration(presentAt(rows, startDay)), end: concentration(presentAt(rows, endDay)), growth: growth(rows, startDay, endDay), survival: survival(s) };
}

// ── DB 읽기 ─────────────────────────────────────────

/** registry_state 전체(빠진 항목 포함)의 등록·제거 날짜 (name keyset) */
export async function fetchRegistryRows(cfg: SupabaseConfig, deps: { fetchImpl?: typeof fetch; pageSize?: number } = {}): Promise<RegistryRow[]> {
  const pageSize = deps.pageSize ?? 1000;
  const base = cfg.url.replace(/\/+$/, '');
  const out = new Map<string, RegistryRow>();
  let after: string | null = null;
  for (;;) {
    const qs = new URLSearchParams({ select: 'name,first_seen_at,baseline,removed_at', order: 'name.asc', limit: String(pageSize) });
    if (after !== null) qs.set('name', `gt.${after}`);
    const url = `${base}/rest/v1/registry_state?${qs.toString()}`;
    const init = () => ({ headers: supabaseHeaders(cfg.key, { Accept: 'application/json' }), signal: AbortSignal.timeout(30_000) });
    const res = deps.fetchImpl ? await deps.fetchImpl(url, init()) : await fetchRetry(url, init, 'registry_state structure read');
    if (!res.ok) throw new Error(`registry_state structure read failed: HTTP ${res.status}`);
    const page = (await res.json()) as Array<{ name: string; first_seen_at: string; baseline: boolean; removed_at: string | null }>;
    if (!Array.isArray(page)) throw new Error('registry_state structure read: unexpected response shape');
    const before = out.size; // DB 정렬과 JS 문자열 비교가 달라 크기로 진행을 판정한다(monthly-lib.ts fetchRegistryDecls 와 같음)
    for (const r of page) {
      if (typeof r.name !== 'string' || typeof r.first_seen_at !== 'string') throw new Error('registry_state structure read: columns missing');
      out.set(r.name, { name: r.name, first_day: r.first_seen_at.slice(0, 10), baseline: r.baseline === true, removed_day: typeof r.removed_at === 'string' ? r.removed_at.slice(0, 10) : null });
    }
    if (page.length < pageSize) break;
    const last = page[page.length - 1]!.name;
    if (out.size === before || last === after) throw new Error('registry_state structure read: keyset did not advance');
    after = last;
  }
  return [...out.values()];
}
