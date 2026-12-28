// Lowdown MCP Index — lowdown-mcp-index/1 (2026-12-28, 이반 승인 11:42)
// 뜻: 마지막 점검 결과(최근 3일 안)가 "자격 증명 없이 initialize·tools/list 응답"인 MCP Registry 서버의 수. 2026-11-13 = 100.
// 곁에 두는 수 둘(지수에 섞지 않는다 — 섞는 비율은 판단이 된다):
//   ① 최근 7일 새 Registry 항목  ② 고정 표본에서 하루 사이 도구 정의가 바뀐 비율(7일 합산)
// 서버별 점수·순위 없음. 오르내림이 좋고 나쁨을 뜻하지 않는다. 사용량·매출은 들어 있지 않다.
// 값을 내지 않는 날(스캔이 덜 끝나 가짜로 떨어지는 날):
//   - 최근 7일에 본 서버 가운데 최근 3일에 다시 본 비율이 99.5% 미만 (정상인 날 99.7% 이상, 12/11~14·12/24 만 미만)
//   - 매일 점검으로 바뀐 2026-12-24 부터는, 그날 본 서버가 최근 3일에 본 서버의 90% 미만
// 정의를 바꾸면 이름의 번호를 올리고 옛 값을 남긴다. 공개 데이터셋 scanner_observations·registry_changes 로 누구나 다시 계산할 수 있다.
import type { RegistryRow } from './structure-lib.ts';

export const INDEX_ID = 'lowdown-mcp-index/1';
export const INDEX_BASE_DAY = '2026-11-13';
/** 순환 관찰 첫 바퀴가 11/06~11/11. 이날부터 읽어야 기준일의 7일 비율이 맞는다 */
export const INDEX_READ_FROM = '2026-11-06';
const DAILY_FROM = '2026-12-24';
const MIN_SEEN = 0.995;
const MIN_TODAY = 0.9;
const DAY_MS = 86_400_000;
const num = (day: string) => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
const dayOf = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);

export interface IndexObs {
  target_id: string;
  observed_at: string;
  source: string;
  reached_level: number | null;
  error_type: string | null;
  remote_url: string | null;
  tool_set_hash: string | null;
  retry_level?: string | number | null;
}

export interface IndexDay {
  day: string;
  answering: number;
  complete: boolean;
  /** 고정 표본: 그날 본 서버 · 그중 응답 · 전날과 비교한 주소 · 그중 바뀐 것 */
  fixed: number;
  fixed_answering: number;
  compared: number;
  changed: number;
}

export interface IndexState {
  today: number | null;
  cur: Map<string, number>;
  curFixed: Map<string, number>;
  curHash: Map<string, string>;
  prevHash: Map<string, string>;
  prevHashDay: number;
  last: Map<string, { day: number; level: number }>;
  days: IndexDay[];
}

export function newIndexState(): IndexState {
  return { today: null, cur: new Map(), curFixed: new Map(), curHash: new Map(), prevHash: new Map(), prevHashDay: -1, last: new Map(), days: [] };
}

function closeDay(s: IndexState): void {
  if (s.today === null) return;
  const d = s.today;
  for (const [id, level] of s.cur) s.last.set(id, { day: d, level });
  let seen3 = 0;
  let seen7 = 0;
  let answering = 0;
  for (const [id, v] of s.last) {
    const age = d - v.day;
    if (age > 6) {
      s.last.delete(id);
      continue;
    }
    seen7++;
    if (age <= 2) {
      seen3++;
      if (v.level === 2) answering++;
    }
  }
  let compared = 0;
  let changed = 0;
  if (s.prevHashDay === d - 1) {
    for (const [k, h] of s.curHash) {
      const p = s.prevHash.get(k);
      if (p === undefined) continue;
      compared++;
      if (p !== h) changed++;
    }
  }
  const day = dayOf(d);
  s.days.push({
    day,
    answering,
    complete: seen7 > 0 && seen3 / seen7 >= MIN_SEEN && (day < DAILY_FROM || s.cur.size / seen3 >= MIN_TODAY),
    fixed: s.curFixed.size,
    fixed_answering: [...s.curFixed.values()].filter((l) => l === 2).length,
    compared,
    changed,
  });
  s.prevHash = s.curHash;
  s.prevHashDay = d;
  s.cur = new Map();
  s.curFixed = new Map();
  s.curHash = new Map();
}

/** 관찰 행은 observed_at 순서로 들어와야 한다(streamObservations 가 보장). */
export function trackIndex(s: IndexState, rows: readonly IndexObs[]): void {
  for (const r of rows) {
    const day = r.observed_at.slice(0, 10);
    if (day < INDEX_READ_FROM || r.error_type === 'blocked_url') continue;
    const d = num(day);
    if (s.today !== null && d < s.today) throw new Error('mcp index: observations are not in time order');
    if (d !== s.today) {
      closeDay(s);
      s.today = d;
    }
    const first = r.reached_level === 1 || r.reached_level === 2 ? r.reached_level : 0;
    const level = Math.max(first, Number(r.retry_level) === 2 ? 2 : 0);
    s.cur.set(r.target_id, Math.max(level, s.cur.get(r.target_id) ?? 0));
    if (r.source === 'scanner') {
      s.curFixed.set(r.target_id, Math.max(level, s.curFixed.get(r.target_id) ?? 0));
      if (first === 2 && r.tool_set_hash) s.curHash.set(`${r.target_id} ${r.remote_url ?? ''}`, r.tool_set_hash);
    }
  }
}

export interface IndexPoint {
  day: string;
  value: number;
  answering: number;
  new_7d: number;
  changed_share_7d: number | null;
  fixed_share: number;
}
export interface IndexSummary {
  id: string;
  base_day: string;
  base_answering: number;
  points: IndexPoint[];
  left_out: string[];
}

/** 기준일 값이 없으면 null (그 절을 싣지 않는다). endDay 는 제외. */
export function buildIndex(s: IndexState, registry: readonly RegistryRow[], endDay: string): IndexSummary | null {
  closeDay(s);
  s.today = null;
  const days = s.days.filter((x) => x.day < endDay);
  const base = days.find((x) => x.day === INDEX_BASE_DAY);
  if (!base || !base.complete || base.answering === 0) return null;
  const newBy = new Map<string, number>();
  for (const r of registry) if (!r.baseline) newBy.set(r.first_day, (newBy.get(r.first_day) ?? 0) + 1);
  const byDay = new Map(days.map((x) => [x.day, x]));
  const points: IndexPoint[] = [];
  const left: string[] = [];
  const last = days[days.length - 1]!.day;
  for (let i = num(INDEX_BASE_DAY); i <= num(last); i++) {
    const day = dayOf(i);
    const x = byDay.get(day);
    if (!x || !x.complete) {
      left.push(day);
      continue;
    }
    let nw = 0;
    let cmp = 0;
    let chg = 0;
    for (let k = 0; k < 7; k++) {
      const p = dayOf(i - k);
      nw += newBy.get(p) ?? 0;
      cmp += byDay.get(p)?.compared ?? 0;
      chg += byDay.get(p)?.changed ?? 0;
    }
    points.push({
      day,
      value: Math.round((1000 * x.answering) / base.answering) / 10,
      answering: x.answering,
      new_7d: nw,
      changed_share_7d: cmp > 0 ? chg / cmp : null,
      fixed_share: x.fixed > 0 ? x.fixed_answering / x.fixed : 0,
    });
  }
  return { id: INDEX_ID, base_day: INDEX_BASE_DAY, base_answering: base.answering, points, left_out: left };
}

const n = (x: number) => x.toLocaleString('en-US');
const share = (x: number | null) => (x === null ? 'n/a' : `${(x * 100).toFixed(1)}%`);

/** 표에 싣는 날: 기준일, 그리고 마지막 날에서 7일씩 거슬러 간 날(값이 없는 날이면 그 직전 값) */
export function tablePoints(s: IndexSummary): IndexPoint[] {
  const pick = new Map<string, IndexPoint>([[s.points[0]!.day, s.points[0]!]]);
  for (let d = num(s.points[s.points.length - 1]!.day); d > num(s.base_day) + 3 && pick.size < 9; d -= 7) {
    const p = s.points.filter((x) => num(x.day) <= d).at(-1)!;
    pick.set(p.day, p);
  }
  return [...pick.values()].sort((a, b) => a.day.localeCompare(b.day));
}

/** 보고서 맨 앞 절(md). 그래프는 <!-- chart:mcp-index 날=값 … --> 한 줄로 넣고 HTML 을 만들 때 그린다. */
export function indexSection(s: IndexSummary): string[] {
  const last = s.points[s.points.length - 1]!;
  const first = s.points[0]!;
  return [
    '## Lowdown MCP Index',
    '',
    `**${last.value.toFixed(1)}** on ${last.day} (${s.base_day} = 100)`,
    '',
    `<!-- chart:mcp-index ${s.points.map((p) => `${p.day}=${p.value.toFixed(1)}`).join(' ')} -->`,
    '',
    `- Servers that answered \`tools/list\` without credentials: ${n(last.answering)} (${n(first.answering)} on ${first.day})`,
    `- New MCP Registry entries in the last 7 days: ${n(last.new_7d)}`,
    `- Servers whose tool definitions changed from one day to the next, fixed sample, last 7 days: ${share(last.changed_share_7d)} a day`,
    `- Share of the fixed sample of 10,000 entries that answered: ${share(last.fixed_share)} (${share(first.fixed_share)} on ${first.day})`,
    '',
    '| Day (UTC) | Index | Servers that answered | New entries, 7 days | Changed per day, 7 days |',
    '| --- | --- | --- | --- | --- |',
    ...tablePoints(s).map((p) => `| ${p.day} | ${p.value.toFixed(1)} | ${n(p.answering)} | ${n(p.new_7d)} | ${share(p.changed_share_7d)} |`),
    '',
    `_The index counts MCP Registry servers with a remote whose latest check within 3 days answered initialize and tools/list without credentials, checked once a day from one network location. It says how many servers answer, not how good, safe or used they are. A higher value is not a better one. ${s.left_out.length ? `No value is given for days when the check did not finish (${s.left_out.join(', ')}). ` : ''}${last.day >= DAILY_FROM ? `Until 2026-12-23 most servers were checked every 3 days, since ${DAILY_FROM} all are checked daily; by our estimate this alone raised the index by about 1%. ` : ''}Definition ${s.id}, computed from the public dataset._`,
    '',
  ];
}

/** 보고서 HTML 안의 그래프. 색은 페이지의 변수(밝은·어두운 화면)를 따른다. 잘못된 값이면 빈 문자열. */
export function indexChartSvg(points: ReadonlyArray<{ day: string; value: number }>): string {
  if (points.length < 2 || points.some((p) => !/^\d{4}-\d{2}-\d{2}$/.test(p.day) || !Number.isFinite(p.value))) return '';
  const W = 720;
  const H = 300;
  const [L, R, T, B] = [44, 58, 18, 34];
  const x0 = num(points[0]!.day);
  const x1 = num(points[points.length - 1]!.day);
  const vals = points.map((p) => p.value);
  const step = Math.max(...vals) - Math.min(...vals) > 200 ? 100 : Math.max(...vals) - Math.min(...vals) > 60 ? 25 : 10;
  const lo = Math.floor(Math.min(...vals) / step) * step;
  const hi = Math.ceil(Math.max(...vals) / step) * step || lo + step;
  const x = (d: string) => L + ((num(d) - x0) / Math.max(1, x1 - x0)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / Math.max(1, hi - lo)) * (H - T - B);
  const out: string[] = [];
  for (let v = lo; v <= hi; v += step) {
    out.push(`<line x1="${L}" x2="${W - R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" style="stroke:var(--line)"/><text x="${L - 8}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end" font-size="12" style="fill:var(--muted)">${v}</text>`);
  }
  const ticks = [0, 1, 2, 3, 4].map((i) => dayOf(Math.round(x0 + ((x1 - x0) * i) / 4)));
  for (const t of new Set(ticks)) out.push(`<text x="${x(t).toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="12" style="fill:var(--muted)">${t.slice(5)}</text>`);
  out.push(`<polyline points="${points.map((p) => `${x(p.day).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ')}" fill="none" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" style="stroke:var(--link)"/>`);
  const last = points[points.length - 1]!;
  out.push(`<circle cx="${x(last.day).toFixed(1)}" cy="${y(last.value).toFixed(1)}" r="4" style="fill:var(--link)"/><text x="${(x(last.day) + 9).toFixed(1)}" y="${(y(last.value) + 5).toFixed(1)}" font-size="15" font-weight="700" style="fill:var(--fg)">${last.value.toFixed(1)}</text>`);
  const label = `Lowdown MCP Index from ${points[0]!.day} (${points[0]!.value.toFixed(1)}) to ${last.day} (${last.value.toFixed(1)})`;
  return `<div class="scroll"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${label}" style="display:block;width:100%;min-width:520px;height:auto" font-family="system-ui,-apple-system,Segoe UI,sans-serif"><title>${label}</title>${out.join('')}</svg></div>`;
}

/** 주석 한 줄 → 점 목록. 형식이 아니면 null */
export function parseChartComment(body: string): Array<{ day: string; value: number }> | null {
  const m = /^\s*chart:mcp-index((?:\s+\d{4}-\d{2}-\d{2}=\d+(?:\.\d+)?)+)\s*$/.exec(body);
  return m ? m[1]!.trim().split(/\s+/).map((p) => ({ day: p.slice(0, 10), value: Number(p.slice(11)) })) : null;
}
