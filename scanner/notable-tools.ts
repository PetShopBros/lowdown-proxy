// 레이다 2단계: 최근 관찰 → 확인된 도구 정의 변경(R1·R2·R3) → scanner_notable (비공개, published=false)
// 사용: node scanner/notable-tools.ts [--days=N] [--dry-run]
//   --days : 읽을 관찰 기간(기본 21일). 매일 같은 기간을 다시 계산하고, 이미 있는 행은 건너뛴다(ignore-duplicates).
//            기간 앞쪽 변경은 안정 일수가 덜 세어져 빠질 수는 있어도, 없는 사실이 생기지는 않는다.
//   이어서 고정 표본 밖 서버의 순환 규칙(S1·S2·S3)을 scanner_notable_ring 에 쌓는다(비공개, 2026-12-20).
//   순환 쪽은 --days 와 상관없이 기간을 스스로 정한다(첫 실행은 순환 첫날부터 소급). 실패해도 위 R 기록은 이미 쓰인 뒤다.
// 필수 환경변수: LOWDOWN_SUPABASE_URL, LOWDOWN_SCANNER_KEY. 원자료는 읽기만 한다.

import { insertNotable, summarize } from './notable-lib.ts';
import { buildRingNotable, fetchRingLatestDay, insertRingNotable, RING_SOURCES, ringSince } from './notable-ring-lib.ts';
import { buildToolNotable, fetchObservations } from './notable-tools-lib.ts';
import type { SupabaseConfig } from './lib.ts';

function fail(message: string): never {
  console.error(`::error::${message}`);
  process.exit(1);
}

/** 순환 규칙. 공개 레포의 Actions 로그로 나가므로 개수만 출력한다(서버 이름 없음). */
async function ring(cfg: SupabaseConfig, dryRun: boolean): Promise<void> {
  const latest = await fetchRingLatestDay(cfg);
  const since = ringSince(latest, new Date());
  const obs = await fetchObservations(cfg, `${since}T00:00:00Z`, {}, RING_SOURCES);
  const { rows, skipped } = buildRingNotable(obs);
  console.log(`notable-ring: observations ${obs.length} since ${since} (latest recorded day ${latest ?? 'none'}), rows ${rows.length}, skipped names ${skipped}`);
  const byDay = new Map<string, { n: number; s3: number; groups: Set<string> }>();
  for (const r of rows) {
    let d = byDay.get(r.day);
    if (!d) byDay.set(r.day, (d = { n: 0, s3: 0, groups: new Set() }));
    d.n++;
    if (r.rule_id === 'S3_ring_tool_removed') d.s3++;
    d.groups.add(`${r.rule_id} ${r.group_key}`);
  }
  for (const [day, d] of [...byDay].sort((a, b) => (a[0] < b[0] ? 1 : -1))) console.log(`  ${day}: rows ${d.n} (S1+S2=${d.n - d.s3}, S3=${d.s3}), lines after grouping ${d.groups.size}`);
  const written = dryRun || rows.length === 0 ? 0 : await insertRingNotable(cfg, rows);
  console.log(`notable-ring written: ${written}${dryRun ? ' (dry-run)' : ''} (existing rows are skipped)`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const daysArg = args.find((a) => a.startsWith('--days='))?.slice(7);
  const days = daysArg === undefined ? 21 : Number(daysArg);
  if (!Number.isInteger(days) || days < 9 || days > 60) fail(`--days 는 9~60 사이 정수여야 합니다: ${daysArg}`);

  const url = process.env.LOWDOWN_SUPABASE_URL?.trim();
  const key = process.env.LOWDOWN_SCANNER_KEY?.trim();
  if (!url || !key) fail('LOWDOWN_SUPABASE_URL / LOWDOWN_SCANNER_KEY 가 없습니다.');
  const cfg = { url, key };

  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const obs = await fetchObservations(cfg, since);
  const { rows, skipped } = buildToolNotable(obs);
  console.log(`notable-tools: observations ${obs.length} since ${since.slice(0, 10)}, rows ${rows.length}, skipped names ${skipped}`);

  const byDay = new Map<string, typeof rows>();
  for (const r of rows) {
    if (!byDay.has(r.day)) byDay.set(r.day, []);
    byDay.get(r.day)!.push(r);
  }
  for (const [day, list] of [...byDay].sort((a, b) => (a[0] < b[0] ? 1 : -1))) {
    const s = summarize(list);
    const rules = Object.entries(s.byRule).map(([k, v]) => `${k}=${v}`).join(', ');
    console.log(`  ${day}: rows ${list.length} (${rules}), lines after grouping ${s.lines}`);
  }

  const written = dryRun || rows.length === 0 ? 0 : await insertNotable(cfg, rows);
  console.log(`notable-tools written: ${written}${dryRun ? ' (dry-run)' : ''} (existing rows are skipped)`);

  await ring(cfg, dryRun);
}

main().catch((e: unknown) => fail(e instanceof Error ? e.message : 'notable-tools failed'));
