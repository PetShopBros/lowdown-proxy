// 날짜별 보관 — lowdown-data 저장소에 닫힌 날(UTC)마다 CSV.gz 1개 + MANIFEST.csv
// 사용: node scanner/archive.ts <outDir> [--dry-run] [--max-days N]
// 필수 환경변수: LOWDOWN_SUPABASE_URL, LOWDOWN_SCANNER_KEY
// 선택 환경변수: SANDBOX_PUBLIC_UNTIL (YYYY-MM-DD) — stdio 샌드박스 공개 데이터셋의 마감일(그날 포함). 비우면 마감 없음.
//              RADAR_PUBLIC_UNTIL (YYYY-MM-DD) — 레이다 공개 데이터셋의 마감일(그날 포함). 비우면 마감 없음.
//              ERC8004_PUBLIC_UNTIL (YYYY-MM-DD) — ERC-8004 공개 데이터셋 2개의 마감일(그날 포함). 비우면 마감 없음.
//              ERC8004_EVENTS_RUN_ROWS — 한 번 실행에 읽을 ERC-8004 이벤트 행 상한(기본 3000000). 첫 날은 상한을 넘어도 끝까지.
// 규칙: 한 번 쓴 파일은 다시 쓰지 않는다. DB 행 수와 다르면 쓰지 않고 실패한다.
//       디스크와 MANIFEST 가 어긋나면 아무것도 쓰지 않고 실패한다(사람이 확인).

import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  closedDays,
  countRows,
  dayRange,
  ERC8004_EVENT_COLUMNS,
  ERC8004_EVENTS_RUN_ROWS,
  ERC8004_FILE_COLUMNS,
  ERC8004_PART_ROWS,
  erc8004EventPaths,
  erc8004PublicDays,
  erc8004PublicUntil,
  fetchErc8004EventsDay,
  fetchErc8004FilesDay,
  fetchIdBounds,
  fetchRegistryChangesDay,
  fetchRadarDay,
  fetchSandboxRunsDay,
  gzipFile,
  MANIFEST_FILE,
  type ManifestEntry,
  observationDayFilters,
  OBSERVATIONS_FROM,
  parseManifest,
  pathFor,
  planDays,
  planErc8004EventDays,
  REGISTRY_CHANGE_COLUMNS,
  REGISTRY_CHANGES_FROM,
  RADAR_COLUMNS,
  radarPublicDays,
  radarPublicUntil,
  SANDBOX_COLUMNS,
  sandboxPublicDays,
  sandboxPublicUntil,
  serializeManifest,
  snapshotDue,
  toCsv,
} from './archive-lib.ts';
import { EXPORT_COLUMNS, fetchMonthRows } from './lib.ts';
import { fetchRegistryState } from './registry-diff.ts';

const STATE_COLUMNS = ['name', 'version', 'status', 'remotes_key', 'packages_key', 'desc_hash', 'hosts', 'first_seen_at', 'baseline', 'removed_at', 'updated_at'] as const;
const AUDIT_DAYS = 3;

function fail(message: string): never {
  console.error(`::error::${message}`);
  process.exit(1);
}

function setOutput(key: string, value: string | number): void {
  const out = process.env.GITHUB_OUTPUT;
  if (out) appendFileSync(out, `${key}=${value}\n`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const outDir = args[0];
  if (!outDir || outDir.startsWith('--')) fail('사용법: node scanner/archive.ts <outDir> [--dry-run] [--max-days N]');
  const dryRun = args.includes('--dry-run');
  const mi = args.indexOf('--max-days');
  const maxDays = mi >= 0 ? Number.parseInt(args[mi + 1] ?? '', 10) : 60;
  if (!(maxDays >= 1 && maxDays <= 400)) fail('--max-days 는 1~400 사이여야 합니다.');

  const url = process.env.LOWDOWN_SUPABASE_URL?.trim();
  const key = process.env.LOWDOWN_SCANNER_KEY?.trim();
  if (!url || !key) fail('LOWDOWN_SUPABASE_URL / LOWDOWN_SCANNER_KEY 가 없습니다.');
  const cfg = { url, key };

  const manifestPath = join(outDir, MANIFEST_FILE);
  const manifest: ManifestEntry[] = existsSync(manifestPath) ? parseManifest(readFileSync(manifestPath, 'utf8')) : [];
  const now = new Date();
  const exists = (p: string) => existsSync(join(outDir, p));

  const obsPlan = planDays('observations', closedDays(OBSERVATIONS_FROM, now), manifest, exists);
  const chgPlan = planDays('registry_changes', closedDays(REGISTRY_CHANGES_FROM, now), manifest, exists);
  let sandboxUntil: string | null;
  try {
    sandboxUntil = sandboxPublicUntil(process.env.SANDBOX_PUBLIC_UNTIL);
  } catch (e) {
    fail(e instanceof Error ? e.message : 'SANDBOX_PUBLIC_UNTIL invalid');
  }
  const sbxPlan = planDays('stdio_sandbox', sandboxPublicDays(now, sandboxUntil), manifest, exists);
  let radarUntil: string | null;
  try {
    radarUntil = radarPublicUntil(process.env.RADAR_PUBLIC_UNTIL);
  } catch (e) {
    fail(e instanceof Error ? e.message : 'RADAR_PUBLIC_UNTIL invalid');
  }
  const rdrPlan = planDays('radar', radarPublicDays(now, radarUntil), manifest, exists);
  let ercUntil: string | null;
  try {
    ercUntil = erc8004PublicUntil(process.env.ERC8004_PUBLIC_UNTIL);
  } catch (e) {
    fail(e instanceof Error ? e.message : 'ERC8004_PUBLIC_UNTIL invalid');
  }
  const ercDays = erc8004PublicDays(now, ercUntil);
  const evtPlan = planErc8004EventDays(ercDays, manifest, exists);
  const filPlan = planDays('erc8004_files', ercDays, manifest, exists);
  const evtBudgetRaw = process.env.ERC8004_EVENTS_RUN_ROWS?.trim();
  const evtBudget = evtBudgetRaw ? Number.parseInt(evtBudgetRaw, 10) : ERC8004_EVENTS_RUN_ROWS;
  if (!(evtBudget > 0)) fail(`ERC8004_EVENTS_RUN_ROWS 값이 올바르지 않습니다: ${evtBudgetRaw}`);
  const conflicts = [...obsPlan.conflicts, ...chgPlan.conflicts, ...sbxPlan.conflicts, ...rdrPlan.conflicts, ...evtPlan.conflicts, ...filPlan.conflicts];
  for (const e of manifest) if (!exists(e.path)) conflicts.push(`${e.path}: in MANIFEST but file missing`);
  if (conflicts.length > 0) fail(`보관 파일과 MANIFEST 가 어긋납니다(아무것도 쓰지 않음):\n${[...new Set(conflicts)].join('\n')}`);

  console.log(`plan: observations ${obsPlan.todo.length} day(s), registry_changes ${chgPlan.todo.length} day(s), stdio_sandbox ${sbxPlan.todo.length} day(s) (public until ${sandboxUntil ?? 'no cutoff'}), radar ${rdrPlan.todo.length} day(s) (public until ${radarUntil ?? 'no cutoff'}), erc8004_events ${evtPlan.todo.length} day(s), erc8004_files ${filPlan.todo.length} day(s) (public until ${ercUntil ?? 'no cutoff'}), dry_run=${dryRun}`);

  const write = (entry: Omit<ManifestEntry, 'written_at'>, data: Buffer) => {
    const full = join(outDir, entry.path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(`${full}.tmp`, data);
    renameSync(`${full}.tmp`, full);
    manifest.push({ ...entry, written_at: new Date().toISOString() });
    writeFileSync(manifestPath, serializeManifest(manifest)); // 하루씩 진행분을 남긴다
  };

  // 한 날을 여러 파일로 쓸 때: 파일을 다 쓴 뒤 MANIFEST 에 한꺼번에 올린다(중간에 멈추면 그날은 MANIFEST 에 없음 → 다음 실행이 충돌로 알림)
  const writeDay = (entries: Array<{ entry: Omit<ManifestEntry, 'written_at'>; data: Buffer }>) => {
    for (const { entry, data } of entries) {
      const full = join(outDir, entry.path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(`${full}.tmp`, data);
      renameSync(`${full}.tmp`, full);
    }
    const at = new Date().toISOString();
    for (const { entry } of entries) manifest.push({ ...entry, written_at: at });
    writeFileSync(manifestPath, serializeManifest(manifest));
  };

  let written = 0;
  let dayFiles = 0;

  // 1) 관찰 행 — 날짜별 CSV.gz (열은 기존 월별 CSV 와 같음)
  for (const day of obsPlan.todo.slice(0, maxDays)) {
    const rows = await fetchMonthRows(cfg, dayRange(day));
    const count = await countRows(cfg, 'scanner_observations', observationDayFilters(day));
    if (rows.length !== count) fail(`${day}: 읽은 행 ${rows.length} ≠ DB 행 수 ${count} (쓰지 않음)`);
    const gz = gzipFile(toCsv(EXPORT_COLUMNS, rows));
    console.log(`observations ${day}: ${rows.length} rows, ${gz.bytes} B`);
    dayFiles++;
    if (!dryRun) write({ dataset: 'observations', day, path: pathFor('observations', day), rows: rows.length, bytes: gz.bytes, sha256: gz.sha256 }, gz.data);
    written++;
  }

  // 2) Registry 변경 이벤트 — 날짜별 CSV.gz
  for (const day of chgPlan.todo.slice(0, maxDays)) {
    const rows = await fetchRegistryChangesDay(cfg, day);
    const count = await countRows(cfg, 'registry_changes', [['detected_on', `eq.${day}`]]);
    if (rows.length !== count) fail(`registry_changes ${day}: 읽은 행 ${rows.length} ≠ DB 행 수 ${count} (쓰지 않음)`);
    const gz = gzipFile(toCsv(REGISTRY_CHANGE_COLUMNS, rows));
    console.log(`registry_changes ${day}: ${rows.length} rows, ${gz.bytes} B`);
    dayFiles++;
    if (!dryRun) write({ dataset: 'registry_changes', day, path: pathFor('registry_changes', day), rows: rows.length, bytes: gz.bytes, sha256: gz.sha256 }, gz.data);
    written++;
  }

  // 2-1) stdio 샌드박스 실행 기록 — 날짜별 CSV.gz (공개 열만, 마감일까지)
  for (const day of sbxPlan.todo.slice(0, maxDays)) {
    const rows = await fetchSandboxRunsDay(cfg, day);
    const count = await countRows(cfg, 'sandbox_runs', observationDayFilters(day));
    if (rows.length !== count) fail(`stdio_sandbox ${day}: 읽은 행 ${rows.length} ≠ DB 행 수 ${count} (쓰지 않음)`);
    const gz = gzipFile(toCsv(SANDBOX_COLUMNS, rows));
    console.log(`stdio_sandbox ${day}: ${rows.length} rows, ${gz.bytes} B`);
    dayFiles++;
    if (!dryRun) write({ dataset: 'stdio_sandbox', day, path: pathFor('stdio_sandbox', day), rows: rows.length, bytes: gz.bytes, sha256: gz.sha256 }, gz.data);
    written++;
  }

  // 2-2) 레이다 기록 — 날짜별 CSV.gz (공개 열만, 마감일까지, 2026-12-10)
  for (const day of rdrPlan.todo.slice(0, maxDays)) {
    const rows = await fetchRadarDay(cfg, day);
    const count = await countRows(cfg, 'scanner_notable', [['day', `eq.${day}`]]);
    if (rows.length !== count) fail(`radar ${day}: 읽은 행 ${rows.length} ≠ DB 행 수 ${count} (쓰지 않음)`);
    const gz = gzipFile(toCsv(RADAR_COLUMNS, rows));
    console.log(`radar ${day}: ${rows.length} rows, ${gz.bytes} B`);
    dayFiles++;
    if (!dryRun) write({ dataset: 'radar', day, path: pathFor('radar', day), rows: rows.length, bytes: gz.bytes, sha256: gz.sha256 }, gz.data);
    written++;
  }

  // 2-3) ERC-8004 등록부 이벤트 — 날짜별 CSV.gz, 큰 날은 ERC8004_PART_ROWS 행마다 나눔 (2026-12-15)
  //  ERC-8004 단계가 실패해도 다른 데이터셋(관찰 등)의 보관·커밋은 막지 않는다 → 경고만 남기고 다음 실행에서 다시.
  let ercFailed = 0;
  let evtRows = 0;
  let evtDeferred = 0;
  const evtTodo = evtPlan.todo.slice(0, maxDays);
  try {
  for (const [i, day] of evtTodo.entries()) {
    // 행 수는 id 범위 함수가 같이 센다(인덱스만 읽음 — PostgREST 의 정확한 count 는 큰 날 8초 제한을 넘김)
    const bounds = await fetchIdBounds(cfg, 'erc8004_events', day);
    const count = bounds?.n ?? 0;
    if (evtRows > 0 && evtRows + count > evtBudget) {
      evtDeferred = evtTodo.length - i;
      console.log(`erc8004_events: 이번 실행 상한 ${evtBudget}행 — ${day} 부터 ${evtDeferred}일은 다음 실행에서`);
      break;
    }
    let lastLog = 0;
    const rows = await fetchErc8004EventsDay(
      cfg,
      day,
      {},
      (n) => {
        if (n - lastLog >= 100_000) {
          lastLog = n;
          console.log(`erc8004_events ${day}: ${n}/${count}`);
        }
      },
      bounds,
    );
    if (rows.length !== count) throw new Error(`erc8004_events ${day}: 읽은 행 ${rows.length} ≠ DB 행 수 ${count} (쓰지 않음)`);
    const paths = erc8004EventPaths(day, rows.length);
    const parts = paths.map((path, k) => {
      const chunk = paths.length === 1 ? rows : rows.slice(k * ERC8004_PART_ROWS, (k + 1) * ERC8004_PART_ROWS);
      const gz = gzipFile(toCsv(ERC8004_EVENT_COLUMNS, chunk));
      return { entry: { dataset: 'erc8004_events' as const, day, path, rows: chunk.length, bytes: gz.bytes, sha256: gz.sha256 }, data: gz.data };
    });
    console.log(`erc8004_events ${day}: ${rows.length} rows, ${parts.length} file(s), ${parts.reduce((a, p) => a + p.entry.bytes, 0)} B`);
    dayFiles++;
    evtRows += rows.length;
    if (!dryRun) writeDay(parts);
    written += parts.length;
  }
  } catch (e) {
    ercFailed++;
    console.log(`::warning::erc8004_events 보관 중단(다른 데이터셋은 계속): ${e instanceof Error ? e.message : 'unknown'}`);
  }

  // 2-4) ERC-8004 등록 파일 확인 결과 — 날짜별 CSV.gz (원문 없이, 2026-12-15)
  try {
  for (const day of filPlan.todo.slice(0, maxDays)) {
    const bounds = await fetchIdBounds(cfg, 'erc8004_files', day);
    const count = bounds?.n ?? 0;
    const rows = await fetchErc8004FilesDay(cfg, day, {}, bounds);
    if (rows.length !== count) throw new Error(`erc8004_files ${day}: 읽은 행 ${rows.length} ≠ DB 행 수 ${count} (쓰지 않음)`);
    const gz = gzipFile(toCsv(ERC8004_FILE_COLUMNS, rows));
    console.log(`erc8004_files ${day}: ${rows.length} rows, ${gz.bytes} B`);
    dayFiles++;
    if (!dryRun) write({ dataset: 'erc8004_files', day, path: pathFor('erc8004_files', day), rows: rows.length, bytes: gz.bytes, sha256: gz.sha256 }, gz.data);
    written++;
  }
  } catch (e) {
    ercFailed++;
    console.log(`::warning::erc8004_files 보관 중단(다른 데이터셋은 계속): ${e instanceof Error ? e.message : 'unknown'}`);
  }

  // 3) Registry 상태 스냅샷 — 매달 1회 (변경 이벤트만으로는 기준선을 복원할 수 없으므로)
  const snapDay = snapshotDue(manifest, now);
  if (snapDay && !exists(pathFor('registry_state_snapshot', snapDay))) {
    const rows = await fetchRegistryState(cfg);
    const count = await countRows(cfg, 'registry_state', []);
    if (rows.length === 0) console.log('registry_state snapshot: 0 rows (skip)');
    else if (rows.length !== count) console.log(`::warning::registry_state snapshot: 읽은 행 ${rows.length} ≠ DB ${count} (Scanner 실행 중일 수 있음, 다음 실행에서 다시)`);
    else {
      const gz = gzipFile(toCsv(STATE_COLUMNS, rows as unknown as Array<Record<string, unknown>>));
      console.log(`registry_state snapshot ${snapDay}: ${rows.length} rows, ${gz.bytes} B`);
      if (!dryRun) write({ dataset: 'registry_state_snapshot', day: snapDay, path: pathFor('registry_state_snapshot', snapDay), rows: rows.length, bytes: gz.bytes, sha256: gz.sha256 }, gz.data);
      written++;
    }
  }

  // 4) 점검: 최근 보관한 관찰 날의 DB 행 수가 MANIFEST 와 같은지 (보관 뒤 DB 가 바뀌었는지)
  const recent = manifest.filter((e) => e.dataset === 'observations').sort((a, b) => b.day.localeCompare(a.day)).slice(0, AUDIT_DAYS);
  let mismatch = 0;
  for (const e of recent) {
    const count = await countRows(cfg, 'scanner_observations', observationDayFilters(e.day));
    if (count !== e.rows) {
      mismatch++;
      console.log(`::warning::audit ${e.day}: MANIFEST ${e.rows} rows, DB now ${count} rows (보관 파일은 바꾸지 않음)`);
    }
  }

  const left = obsPlan.todo.length + chgPlan.todo.length + sbxPlan.todo.length + rdrPlan.todo.length + evtPlan.todo.length + filPlan.todo.length - dayFiles;
  console.log(`archive done: written ${written}${dryRun ? ' (dry-run, not written)' : ''}, remaining ${Math.max(0, left)}, audit_mismatch ${mismatch}`);
  setOutput('written', written);
  setOutput('erc8004_failed', ercFailed);
  setOutput('audit_mismatch', mismatch);
}

main().catch((e: unknown) => {
  fail(e instanceof Error ? e.message : 'archive failed');
});
