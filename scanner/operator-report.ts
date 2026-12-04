// 서버 운영자용 1쪽 관측 요약 — <outDir>/operator-<ns>__<name>-YYYY-MM-DD.md
// 사용: node scanner/operator-report.ts <mcp:ns/name | ns/name> [outDir]   (outDir 기본값 out)
// 공개 조회 API 를 읽는다(키 필요 없음). 2026-12-05: env LOWDOWN_SUPABASE_URL·LOWDOWN_SCANNER_KEY 가 있으면 호스팅 플랫폼 402 만 비공개 관측에서 더 읽는다. 접두어 없는 이름으로 조회해 미리 만든 서버 카드가 아닌 실시간 계산을 받는다.
// User-Agent 는 lowdown-test/… → access_daily 에서 Lowdown 자신(self)으로 빠진다.
// 보내기 전에 이반이 내용을 읽고 직접 보낸다. 받는 사람 정보는 이 스크립트와 파일에 넣지 않는다.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { supabaseHeaders } from './lib.ts';
import { SITE, registryName, renderOperatorReport, type Platform402 } from './operator-report-lib.ts';

// 호스팅 플랫폼 402 (2026-12-05): 공개 응답에 없으므로 비공개 관측에서 최근 30일 마지막 402 한 건만 읽는다(scanner_obs_target_time_idx).
// env LOWDOWN_SUPABASE_URL·LOWDOWN_SCANNER_KEY 가 없으면 건너뛰고 알린다(보고서는 그대로 만든다).
async function latestPlatform402(name: string): Promise<Platform402 | null> {
  const url = process.env.LOWDOWN_SUPABASE_URL;
  const key = process.env.LOWDOWN_SCANNER_KEY;
  if (!url || !key) {
    console.warn('::notice:: LOWDOWN_SUPABASE_URL / LOWDOWN_SCANNER_KEY 없음 → 호스팅 플랫폼 402 는 확인하지 않았습니다.');
    return null;
  }
  const qs = new URLSearchParams({
    select: 'observed_at,cause:metadata->payment->>cause,platform:metadata->payment->>platform,reason:metadata->payment->>platform_reason',
    target_id: `eq.mcp:${name}`,
    http_status: 'eq.402',
    observed_at: `gte.${new Date(Date.now() - 30 * 86_400_000).toISOString()}`,
    order: 'observed_at.desc',
    limit: '1',
  });
  const res = await fetch(`${url.replace(/\/+$/, '')}/rest/v1/scanner_observations?${qs}`, { headers: supabaseHeaders(key, { Accept: 'application/json' }), signal: AbortSignal.timeout(30_000) });
  if (!res.ok) {
    console.warn(`::warning:: 402 관측 읽기 실패: HTTP ${res.status} → 호스팅 플랫폼 402 는 확인하지 않았습니다.`);
    return null;
  }
  const row = ((await res.json()) as Array<Record<string, string | null>>)[0];
  if (!row || row.cause !== 'platform_limit' || typeof row.observed_at !== 'string') return null;
  return { day: row.observed_at.slice(0, 10), platform: row.platform ?? null, reason: row.reason ?? null };
}

function fail(message: string): never {
  console.error(`::error::${message}`);
  process.exit(1);
}

async function main(): Promise<void> {
  const [input, outDir = 'out'] = process.argv.slice(2);
  if (!input) fail('사용법: node scanner/operator-report.ts <mcp:ns/name | ns/name> [outDir]');
  const name = registryName(input);
  if (!name) fail(`MCP Registry 이름 형식이 아닙니다: ${input}`);

  const url = `${SITE}/api/reputation/${name}?nc=1`;
  const res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'lowdown-test/operator-report' }, signal: AbortSignal.timeout(60_000) });
  const text = await res.text();
  if (!res.ok) fail(`조회 실패: HTTP ${res.status} ${text.slice(0, 300)}`);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    fail('조회 응답이 JSON 이 아닙니다.');
  }
  if (res.headers.get('x-lowdown-card')) console.warn('::warning:: 미리 만든 서버 카드가 응답했습니다(since·history_30d 가 없을 수 있음).');

  const day = new Date().toISOString().slice(0, 10);
  const md = renderOperatorReport({ response: body, day, platform402: await latestPlatform402(name) });
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `operator-${name.replace('/', '__')}-${day}.md`);
  writeFileSync(file, md);
  console.log(`${file} written (${md.split('\n').length} lines)`);
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
