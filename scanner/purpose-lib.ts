// 월간 보고서 3절 "What MCP servers are for" — 소개문·이름·도구 이름을 정해진 단어 규칙으로 분야에 나눈다 (2026-12-22).
//   설계·시험 기록: 프로젝트 문서 claude/lowdown-server-purpose-plan-2026-12-20.md (최종 시험 SQL 과 결과가 같아야 한다)
//   원칙:
//     1) 서버·계정 이름, 소개문 원문은 결과에 넣지 않는다. 분야별 수만.
//     2) 서버 하나가 여러 분야에 들 수 있다. 근거가 모자라면 분류하지 않는다(미분류도 수로 싣는다).
//     3) 소개문과 도구 이름은 등록자가 쓴 신뢰할 수 없는 문자열이다. 단어로만 센다.
//     4) 도구는 호출하지 않는다. 분야는 서버가 밝힌 것이지 확인한 것이 아니다.

import { supabaseHeaders, type SupabaseConfig } from './lib.ts';
import { GENERIC_WORDS, PURPOSE_WORDS, type PurposeWords } from './purpose-words.ts';
import { fetchRetry } from './rest-retry.ts';
import { accountOf } from './structure-lib.ts';

export type Purpose = keyof typeof PURPOSE_WORDS;
export const PURPOSES = Object.keys(PURPOSE_WORDS) as Purpose[];
export const MIN_SCORE = 3;
/** 이보다 적게 관찰된 분야는 비율을 싣지 않는다 */
export const MIN_CHECKED_FOR_SHARE = 100;
/** 도구 목록이 있는 서버가 이만큼 이상인 계정에서, 절반 이상의 서버에 똑같이 붙는 도구는 분야 근거로 쓰지 않는다 */
const COMMON_MIN_SERVERS = 5;

interface WordEntry {
  purpose: Purpose;
  root: string;
  text: number;
  slug: number; // 서버 이름에 들어 있을 때 점수
}

const split = (s: string): string[] => s.split(/\s+/).filter(Boolean);
/** 단수·복수와 ai·agent 는 한 단어로 센다 */
const rootOf = (w: string): string => (w === 'ai' ? 'agent' : w.replace(/ies$/, 'y').replace(/([^s])s$/, '$1'));

const WORDS: ReadonlyMap<string, readonly WordEntry[]> = (() => {
  const generic = new Set(split(GENERIC_WORDS));
  const m = new Map<string, WordEntry[]>();
  for (const purpose of PURPOSES) {
    const lists: PurposeWords = PURPOSE_WORDS[purpose];
    for (const [list, pt] of [[lists.strong, 3], [lists.medium, 2], [lists.weak, 1]] as const) {
      for (const w of split(list)) {
        const e: WordEntry = { purpose, root: rootOf(w), text: pt, slug: generic.has(w) ? pt : Math.min(3, pt + 1) };
        const have = m.get(w);
        if (have) have.push(e);
        else m.set(w, [e]);
      }
    }
  }
  return m;
})();

// 자주 붙는 상투 문구("Model Context Protocol", "for AI agents" 등)는 분야 단어로 세지 않는다.
//   \b 대신 유니코드 글자까지 보는 낱말 끝을 쓴다(Postgres 의 \m \M 과 같게).
const START = '(?<![\\p{L}\\p{N}_])';
const END = '(?![\\p{L}\\p{N}_])';
const KIND = '(?:(?:ai|llm|autonomous|coding)[ -]+)*';
const AGENT_PLACE = new RegExp(`${START}(network|forum|marketplace|community|directory|registry|economy|services|commerce|identity)\\s+(?:for|of)\\s+(?:(?:ai|autonomous)\\s+)?agents?${END}`, 'giu');
const AGENT_MEMORY = new RegExp(
  `${START}memory\\s+(?:[\\p{L}\\p{N}_]+\\s+)?(?:for|across)\\s+(?:(?:your|any|all|every)\\s+)?(?:(?:ai|llm|coding|autonomous)\\s+)*(?:ai|agents?|assistants?|llms?|claude|sessions)${END}`,
  'giu',
);
const STOCK_PHRASE = /model context protocol|use[ -]cases?|open[ -]source|(?:in|out of)[ -]stock/giu;
const FOR_AGENTS = new RegExp(
  `${START}(?:for|to|by|let|lets|letting|give|gives|giving|with|from|allow|allows|allowing|enable|enables|enabling|connect|connects)\\s+(?:(?:your|any|all|other|the|an)\\s+)?${KIND}` +
    `(?:llms?|ai|agents?|assistants?|clients?|models?)(?:\\s*(?:,|/|&|and|or)\\s*${KIND}(?:llms?|agents?|assistants?|clients?|models?))*${END}`,
  'giu',
);

export function stripBoilerplate(body: string): string {
  return body.replace(AGENT_PLACE, ' agent_$1 ').replace(AGENT_MEMORY, ' agent_memory ').replace(STOCK_PHRASE, ' ').replace(FOR_AGENTS, ' . ');
}

const wordsOf = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** 낱말과 이웃한 두 낱말 묶음 */
function addWords(into: Set<string>, ws: readonly string[]): void {
  for (let i = 0; i < ws.length; i++) {
    into.add(ws[i]!);
    if (i + 1 < ws.length) into.add(`${ws[i]}_${ws[i + 1]}`);
  }
}

/**
 * 분야를 정한다. tools 는 공통 도구를 뺀 이름(근거로 쓸 것이 없으면 빈 배열).
 * 분야마다 뿌리가 같은 단어는 가장 높은 점수 한 번만 세고, 합이 3점 이상 + 2점 이상인 단어가 하나는 있어야 한다.
 */
export function classify(slug: string, body: string | null, tools: readonly string[] = []): Purpose[] {
  const inSlug = new Set<string>();
  addWords(inSlug, wordsOf(slug.replace(/([a-z])([A-Z])/g, '$1 $2')));
  const seen = new Set<string>(inSlug);
  const text = stripBoilerplate(body ?? '');
  addWords(seen, wordsOf(text.replace(/([a-z])([A-Z])/g, '$1 $2')));
  if (/[a-z][A-Z]/.test(text)) addWords(seen, wordsOf(text)); // GitHub → git hub 와 github 둘 다
  // 도구 이름의 단어는 도구 4개 중 1개 이상에 나올 때만(도구가 많은 서버가 모든 분야에 드는 것을 막음)
  if (tools.length) {
    const count = new Map<string, number>();
    for (const t of new Set(tools)) {
      const ws = new Set<string>();
      addWords(ws, wordsOf(t.replace(/([a-z0-9])([A-Z])/g, '$1 $2')));
      for (const w of ws) count.set(w, (count.get(w) ?? 0) + 1);
    }
    for (const [w, c] of count) if (c * 4 >= tools.length) seen.add(w);
  }
  const score = new Map<Purpose, Map<string, number>>();
  for (const w of seen) {
    for (const e of WORDS.get(w) ?? []) {
      let roots = score.get(e.purpose);
      if (!roots) score.set(e.purpose, (roots = new Map()));
      roots.set(e.root, Math.max(roots.get(e.root) ?? 0, inSlug.has(w) ? e.slug : e.text));
    }
  }
  return PURPOSES.filter((p) => {
    const v = [...(score.get(p)?.values() ?? [])];
    return v.reduce((a, b) => a + b, 0) >= MIN_SCORE && Math.max(0, ...v) >= 2;
  });
}

export interface PurposeRow {
  name: string;
  desc_hash: string | null;
  first_day: string; // YYYY-MM-DD (UTC)
  baseline: boolean;
}

const slashAt = (name: string): [string, string] => {
  const p = name.split('/');
  return [p[0] ?? '', p[1] ?? ''];
};

/** 계정별 공통 도구 */
export function commonTools(names: readonly string[], tools: ReadonlyMap<string, readonly string[]>): Map<string, Set<string>> {
  const servers = new Map<string, number>();
  const seen = new Map<string, Map<string, number>>();
  for (const name of names) {
    const ts = tools.get(name);
    if (!ts?.length) continue;
    const acct = slashAt(name)[0];
    servers.set(acct, (servers.get(acct) ?? 0) + 1);
    let m = seen.get(acct);
    if (!m) seen.set(acct, (m = new Map()));
    for (const t of new Set(ts)) m.set(t, (m.get(t) ?? 0) + 1);
  }
  const out = new Map<string, Set<string>>();
  for (const [acct, n] of servers) {
    if (n < COMMON_MIN_SERVERS) continue;
    out.set(acct, new Set([...seen.get(acct)!].filter(([, c]) => c * 2 >= n).map(([t]) => t)));
  }
  return out;
}

export function classifyAll(rows: readonly PurposeRow[], texts: ReadonlyMap<string, string>, tools: ReadonlyMap<string, readonly string[]>): Map<string, Purpose[]> {
  const common = commonTools(rows.map((r) => r.name), tools);
  const out = new Map<string, Purpose[]>();
  for (const r of rows) {
    const [acct, slug] = slashAt(r.name);
    const skip = common.get(acct);
    const own = (tools.get(r.name) ?? []).filter((t) => !skip?.has(t));
    out.set(r.name, classify(slug, r.desc_hash === null ? null : (texts.get(r.desc_hash) ?? null), own));
  }
  return out;
}

// ── 집계 ─────────────────────────────────────────────

/** 그 달 마지막 관찰 날의 대표 결과. null = 그 달에 접속해 보지 않음 */
export type LastSeen = (name: string) => { level: number; http: string } | null;

export interface PurposeCount {
  servers: number;
  accounts: number;
  new_entries: number;
  checked: number; // 그 달에 접속해 본 원격 서버
  answered: number; // 그중 인증 없이 tools/list 에 응답
  auth: number; // 그중 401·403
}

export interface PurposeSummary {
  rules: string;
  entries: number; // 실행 시점 활성 항목
  without_text: number; // 소개문 원문이 없는 항목(이름과 도구 이름만 봄)
  classified: number;
  multiple: number; // 두 분야 이상
  all: PurposeCount;
  none: PurposeCount; // 미분류
  by_purpose: Record<Purpose, PurposeCount>;
}

export function summarizePurposes(rules: string, rows: readonly PurposeRow[], texts: ReadonlyMap<string, string>, purposes: ReadonlyMap<string, readonly Purpose[]>, last: LastSeen, startDay: string, endDay: string): PurposeSummary {
  const make = () => ({ c: { servers: 0, accounts: 0, new_entries: 0, checked: 0, answered: 0, auth: 0 } as PurposeCount, accounts: new Set<string>() });
  const all = make();
  const none = make();
  const by = new Map(PURPOSES.map((p) => [p, make()]));
  let classified = 0;
  let multiple = 0;
  let withoutText = 0;
  for (const r of rows) {
    const ps = purposes.get(r.name) ?? [];
    if (ps.length) classified++;
    if (ps.length > 1) multiple++;
    if (r.desc_hash === null || !texts.has(r.desc_hash)) withoutText++;
    const seen = last(r.name);
    const isNew = !r.baseline && r.first_day >= startDay && r.first_day < endDay;
    for (const x of [all, ...(ps.length ? ps.map((p) => by.get(p)!) : [none])]) {
      x.c.servers++;
      x.accounts.add(accountOf(r.name));
      if (isNew) x.c.new_entries++;
      if (!seen) continue;
      x.c.checked++;
      if (seen.level === 2) x.c.answered++;
      else if (seen.http === '401' || seen.http === '403') x.c.auth++;
    }
  }
  const done = (x: ReturnType<typeof make>): PurposeCount => ({ ...x.c, accounts: x.accounts.size });
  return {
    rules,
    entries: rows.length,
    without_text: withoutText,
    classified,
    multiple,
    all: done(all),
    none: done(none),
    by_purpose: Object.fromEntries([...by].map(([p, x]) => [p, done(x)])) as Record<Purpose, PurposeCount>,
  };
}

// ── DB 읽기 (비공개 표 registry_descriptions 포함, service key) ─────

interface Deps {
  fetchImpl?: typeof fetch;
  pageSize?: number;
}

/** 문자열 기본키 순서로 끝까지 읽는다 */
async function readAll<T>(cfg: SupabaseConfig, table: string, key: string, params: Record<string, string>, onRow: (r: T) => string, deps: Deps): Promise<void> {
  const pageSize = deps.pageSize ?? 1000;
  const base = cfg.url.replace(/\/+$/, '');
  const label = `${table} purpose read`;
  const seen = new Set<string>();
  let after: string | null = null;
  for (;;) {
    const qs = new URLSearchParams({ ...params, order: `${key}.asc`, limit: String(pageSize) });
    if (after !== null) qs.set(key, `gt.${after}`);
    const url = `${base}/rest/v1/${table}?${qs.toString()}`;
    const init = () => ({ headers: supabaseHeaders(cfg.key, { Accept: 'application/json' }), signal: AbortSignal.timeout(30_000) });
    const res = deps.fetchImpl ? await deps.fetchImpl(url, init()) : await fetchRetry(url, init, label);
    if (!res.ok) throw new Error(`${label} failed: HTTP ${res.status}`);
    const page = (await res.json()) as T[];
    if (!Array.isArray(page)) throw new Error(`${label}: unexpected response shape`);
    const before = seen.size;
    let last = '';
    for (const r of page) {
      last = onRow(r);
      if (typeof last !== 'string' || !last) throw new Error(`${label}: columns missing`);
      seen.add(last);
    }
    if (page.length < pageSize) return;
    if (seen.size === before || last === after) throw new Error(`${label}: keyset did not advance`);
    after = last;
  }
}

export interface PurposeInput {
  rows: PurposeRow[];
  texts: Map<string, string>;
  tools: Map<string, string[]>;
}

export async function fetchPurposeInput(cfg: SupabaseConfig, deps: Deps = {}): Promise<PurposeInput> {
  const rows = new Map<string, PurposeRow>();
  await readAll<{ name: string; desc_hash: string | null; first_seen_at: string; baseline: boolean }>(
    cfg, 'registry_state', 'name', { select: 'name,desc_hash,first_seen_at,baseline', status: 'eq.active', removed_at: 'is.null' },
    (r) => {
      if (typeof r.first_seen_at !== 'string') return '';
      rows.set(r.name, { name: r.name, desc_hash: r.desc_hash ?? null, first_day: r.first_seen_at.slice(0, 10), baseline: r.baseline === true });
      return r.name;
    }, deps,
  );
  const texts = new Map<string, string>();
  await readAll<{ desc_hash: string; body: string }>(cfg, 'registry_descriptions', 'desc_hash', { select: 'desc_hash,body' }, (r) => {
    if (typeof r.body !== 'string') return '';
    texts.set(r.desc_hash, r.body);
    return r.desc_hash;
  }, deps);
  const tools = new Map<string, string[]>();
  await readAll<{ target_id: string; tool_names: string[] | null }>(cfg, 'server_cards', 'target_id', { select: 'target_id,tool_names', tool_names: 'not.is.null' }, (r) => {
    if (r.target_id?.startsWith('mcp:') && Array.isArray(r.tool_names)) tools.set(r.target_id.slice(4), r.tool_names);
    return r.target_id;
  }, deps);
  if (!texts.size) throw new Error('registry_descriptions purpose read: no text (is the key a service key?)');
  return { rows: [...rows.values()], texts, tools };
}
