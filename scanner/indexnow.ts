// IndexNow 제출 (2026-12-05). 설계: scanner/indexnow-lib.ts 맨 위.
// 사용: node scanner/indexnow.ts [--all] [--day=YYYY-MM-DD] [--dry-run]
//   기본: 사이트맵 lastmod 가 어제(UTC)인 서버 페이지 + 홈·목록
//   --day=YYYY-MM-DD: 그날 바뀐 페이지(빠진 날을 손으로 채울 때)
//   --all: 사이트맵의 모든 주소(사이트 구조가 크게 바뀐 뒤에만)
//   --dry-run: 보내지 않고 개수만
// 키·환경변수 필요 없음(키는 공개 값). 공개 사이트맵만 읽는다. User-Agent 는 lowdown-test/… → Lowdown 자신(self)으로 빠진다.
import { appendFileSync } from 'node:fs';
import { ENDPOINT, INDEXNOW_KEY, KEY_LOCATION, SITE, accepted, batches, changedOn, entries, requestBody, sameHost, utcDay, type Entry } from './indexnow-lib.ts';

const UA = 'lowdown-test/indexnow';
const args = process.argv.slice(2);
const ALL = args.includes('--all');
const DRY = args.includes('--dry-run');
const dayArg = args.find((a) => a.startsWith('--day='))?.slice(6);
if (dayArg !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(dayArg)) {
  console.error(`::error::--day must be YYYY-MM-DD (got ${dayArg})`);
  process.exit(1);
}
const DAY = dayArg ?? utcDay(Date.now(), 1);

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

  // 2) 사이트맵 index → 하위 사이트맵 → 페이지 주소와 lastmod
  const children = sameHost(entries(await getText(`${SITE}/sitemap.xml`)).map((e) => e.loc));
  const pages: Entry[] = [];
  for (const c of children) pages.push(...entries(await getText(c)));
  const all = sameHost(pages.map((e) => e.loc));
  if (all.length === 0) throw new Error('sitemap returned no URLs');
  const list = ALL ? all : changedOn(pages, DAY);
  const withLastmod = pages.filter((e) => e.lastmod !== null).length;
  summary(`IndexNow: sitemap ${all.length} URLs (${children.length} sitemaps, ${withLastmod} with lastmod); ${ALL ? 'all' : `changed on ${DAY}`} → ${list.length} to submit${DRY ? ' (dry run)' : ''}`);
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
