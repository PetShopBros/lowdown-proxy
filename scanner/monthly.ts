// Lowdown 월간 MCP 보고서 초안 생성 — <outDir>/MONTHLY-YYYY-MM.md (표만) + <outDir>/monthly-YYYY-MM.json (내부용, 게시하지 않음)
// 사용: node scanner/monthly.ts <YYYY-MM> <outDir> [--trend-from=YYYY-MM-DD]
// 필수 환경변수: LOWDOWN_SUPABASE_URL, LOWDOWN_SCANNER_KEY
// 달이 끝나기 전에 돌리면 초안 표시(DRAFT)를 붙인다. 오류는 조용히 넘기지 않는다.
// 2026-11-30: 게시용 <outDir>/MONTHLY-YYYY-MM.html 도 만든다(lowdown-pages 는 .nojekyll 이라 md 를 페이지로 바꾸지 않음).
//   해설을 채운 뒤에는 node scanner/monthly-html.ts 로 HTML 을 다시 만든다.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_COHORT_VERSION, fetchCohort } from './lib.ts';
import { renderMonthlyHtml } from './monthly-html-lib.ts';
import { buildIndex, newIndexState, trackIndex } from './mcp-index-lib.ts';
import { accumulate, buildMonthly, DEFAULT_TREND_FROM, fetchCounts, fetchRegistryDecls, newState, parseMonth, renderMonthly, streamObservations } from './monthly-lib.ts';
import { classifyAll, fetchPurposeInput, summarizePurposes } from './purpose-lib.ts';
import { PURPOSE_RULES } from './purpose-words.ts';
import { buildStructure, fetchRegistryRows, newSurvival, trackSurvival } from './structure-lib.ts';

function fail(message: string): never {
  console.error(`::error::${message}`);
  process.exit(1);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const [label, outDir] = args;
  if (!label || !outDir || outDir.startsWith('--')) fail('사용법: node scanner/monthly.ts <YYYY-MM> <outDir> [--trend-from=YYYY-MM-DD]');
  const range = parseMonth(label);
  const trendFrom = args.find((a) => a.startsWith('--trend-from='))?.slice(13) ?? DEFAULT_TREND_FROM;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trendFrom) || trendFrom > range.startDay) fail(`--trend-from 은 YYYY-MM-DD 이고 ${range.startDay} 이전이어야 합니다: ${trendFrom}`);

  const url = process.env.LOWDOWN_SUPABASE_URL?.trim();
  const key = process.env.LOWDOWN_SCANNER_KEY?.trim();
  if (!url || !key) fail('LOWDOWN_SUPABASE_URL / LOWDOWN_SCANNER_KEY 가 없습니다.');
  const cfg = { url, key };

  const t0 = Date.now();
  const cohortIds = await fetchCohort(cfg, DEFAULT_COHORT_VERSION);
  const trendIds = new Set(cohortIds);
  const state = newState();
  // 3절 구조: 새 서버의 등록일을 먼저 알아야 관찰을 흘려 읽으면서 함께 셀 수 있다(전체를 두 번 읽지 않음)
  const registryRows = await fetchRegistryRows(cfg);
  const surv = newSurvival(registryRows, range.startDay, range.endDay);
  if (surv.from < trendFrom) fail(`--trend-from 은 ${surv.from} 이전이어야 합니다(새 서버 추적 구간): ${trendFrom}`);
  const index = newIndexState();
  let pages = 0;
  const rows = await streamObservations(cfg, `${trendFrom}T00:00:00.000Z`, range.end, (page) => {
    accumulate(state, page, range, trendIds);
    trackSurvival(surv, page);
    trackIndex(index, page);
    if (++pages % 50 === 0) console.log(`  ${pages} pages, ${state.targets.size} servers so far`);
  });
  const registry = await fetchRegistryDecls(cfg);
  const counts = await fetchCounts(cfg, range);
  // 3절 용도: 소개문(비공개)·이름·도구 이름을 단어 규칙으로 나눈다. 결과에는 수만 남는다
  const input = await fetchPurposeInput(cfg);
  const purposes = summarizePurposes(
    PURPOSE_RULES, input.rows, input.texts, classifyAll(input.rows, input.texts, input.tools),
    (name) => {
      const day = state.targets.get(`mcp:${name}`)?.last;
      return day && day.level >= 0 ? { level: day.level, http: day.http } : null;
    },
    range.startDay, range.endDay,
  );
  const data = buildMonthly(state, registry, counts, range, { version: DEFAULT_COHORT_VERSION, size: cohortIds.length, from: trendFrom }, new Date(), buildStructure(registryRows, surv, range.startDay, range.endDay), purposes, buildIndex(index, registryRows, range.endDay));

  mkdirSync(outDir, { recursive: true });
  const md = renderMonthly(data);
  writeFileSync(join(outDir, `MONTHLY-${range.label}.md`), md);
  writeFileSync(join(outDir, `MONTHLY-${range.label}.html`), renderMonthlyHtml(md, range.label));
  writeFileSync(join(outDir, `monthly-${range.label}.json`), `${JSON.stringify(data, null, 2)}\n`);
  console.log(
    `MONTHLY-${range.label}.md written: partial=${data.partial} rows_read=${rows} month_rows=${data.observation_rows} servers=${data.status.servers} registry=${registry.size} classified=${purposes.classified}/${purposes.entries} without_text=${purposes.without_text} ${Math.round((Date.now() - t0) / 1000)}s`,
  );
}

main().catch((e: unknown) => {
  fail(e instanceof Error ? e.message : 'monthly failed');
});
