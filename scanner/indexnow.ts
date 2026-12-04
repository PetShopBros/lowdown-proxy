// IndexNow 제출 (2026-12-05). 설계: scanner/indexnow-lib.ts 맨 위.
// 사용: node scanner/indexnow.ts [--all] [--dry-run]
//   기본: 사이트맵 서버 페이지 중 오늘 조각(1/7) + 홈·목록
//   --all: 사이트맵의 모든 주소(처음 한 번, 또는 크게 바뀐 뒤)
//   --dry-run: 보내지 않고 개수만
// 키·환경변수 필요 없음(키는 공개 값). 공개 사이트맵만 읽는다. User-Agent 는 lowdown-test/… → Lowdown 자신(self)으로 빠진다.
import { appendFileSync } from 'node:fs';
import { ENDPOINT, INDEXNOW_KEY, KEY_LOCATION, SITE, accepted, batches, dayNumber, locs, pickForDay, requestBody, sameHost } from './indexnow-lib.ts';

const UA = 'lowdown-test/indexnow';
const args = process.argv.slice(2);
const ALL = args.includes('--all');
const DRY = args.includes('--dry-run');

async function getText(url: string): Promise<string> {
  const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/xml,text/plain,*/*' }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`GET ${url}: HTTP ${res.status}`);
  return res.text();
}

function summary(line: string): void {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
}

async function main(): Promise<void> {
  // 1) 키 파일이 같은 값을 돌려주는지(아니면 검색엔진이 403 을 준다)
  const key = (await getText(KEY_LOCATION)).trim();
  if (key !== INDEXNOW_KEY) throw new Error(`key file ${KEY_LOCATION} does not match (got ${key.slice(0, 40)})`);

  // 2) 사이트맵 index → 하위 사이트맵 → 페이지 주소
  const children = sameHost(locs(await getText(`${SITE}/sitemap.xml`)));
  const pages: string[] = [];
  for (const c of children) pages.push(...locs(await getText(c)));
  const all = sameHost(pages);
  if (all.length === 0) throw new Error('sitemap returned no URLs');
  const list = ALL ? all : pickForDay(all, dayNumber());
  summary(`IndexNow: sitemap ${all.length} URLs (${children.length} sitemaps); ${ALL ? 'all' : `today's slice ${dayNumber() % 7}/7`} → ${list.length} to submit${DRY ? ' (dry run)' : ''}`);
  if (DRY) return;

  // 3) 1만 개씩 제출
  let failed = 0;
  for (const [i, b] of batches(list).entries()) {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8', 'user-agent': UA },
      body: JSON.stringify(requestBody(b)),
      signal: AbortSignal.timeout(60_000),
    });
    const text = (await res.text()).slice(0, 200).replace(/\s+/g, ' ');
    summary(`- batch ${i + 1}: ${b.length} URLs → HTTP ${res.status}${text ? ` ${text}` : ''}`);
    if (!accepted(res.status)) failed++;
  }
  if (failed) throw new Error(`${failed} batch(es) not accepted`);
}

main().catch((e: unknown) => {
  console.error(`::error::${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
