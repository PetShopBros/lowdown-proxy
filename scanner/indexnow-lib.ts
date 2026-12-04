// IndexNow (2026-12-05, 이반 승인) — 바뀐 페이지 주소를 Bing·Yandex·Naver·Seznam 등에 바로 알린다(Google 은 참여하지 않음).
// 배경: Bing Webmaster URL Inspection 에서 서버 페이지가 "Not discovered — not known to Bing". ChatGPT 검색은 Bing 결과를 많이 쓴다.
// 순수 함수만(네트워크 없음). 실행은 scanner/indexnow.ts.
//   키는 공개 값이다: 사이트 루트의 /<key>.txt 가 같은 값을 돌려주면 그 호스트의 주소를 보낼 수 있다(public/<key>.txt + vercel.json rewrite).
//   한 요청에 최대 10,000개.
// 매일 보내는 것 (2026-12-05 수정): 사이트맵 lastmod 가 어제(UTC)인 서버 페이지만 + 홈·목록.
//   lastmod = 서버 카드의 마지막 변경일(scanner/last-change.ts). 바뀐 게 없는 페이지는 다시 보내지 않는다
//   (Bing: IndexNow 는 의미 있는 변경에만. 처음 만든 "매일 1/7 순환"은 이 원칙과 어긋나 뺐다).
//   어제 하루만 보는 이유: 그날 관측이 반영된 카드는 오후(UTC 15:00 조리)까지 나오므로, 다음 날 한 번에 보내면 빠짐·중복이 없다.

export const INDEXNOW_KEY = 'bd532b0d501957f6e8cee7c77f500fd3';
export const INDEXNOW_HOST = 'lowdown-proxy.vercel.app';
export const SITE = `https://${INDEXNOW_HOST}`;
export const KEY_LOCATION = `${SITE}/${INDEXNOW_KEY}.txt`;
export const ENDPOINT = 'https://api.indexnow.org/IndexNow';
export const BATCH_MAX = 10_000;
/** 매일 함께 보내는 고정 페이지(목록·홈). 서버 목록과 상황판이 날마다 바뀐다 */
export const ALWAYS = [`${SITE}/`, `${SITE}/servers`];

const unescapeXml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** sitemap·sitemap index 본문 → <loc> 값들 */
export function locs(xml: string): string[] {
  return entries(xml).map((e) => e.loc);
}

export type Entry = { loc: string; lastmod: string | null };

/** sitemap 본문 → (loc, lastmod 날짜) 목록. <url> 또는 <sitemap> 단위 */
export function entries(xml: string): Entry[] {
  const out: Entry[] = [];
  for (const m of xml.matchAll(/<(url|sitemap)>([\s\S]*?)<\/\1>/g)) {
    const loc = /<loc>\s*([^<]+?)\s*<\/loc>/.exec(m[2]!);
    if (!loc) continue;
    const lm = /<lastmod>\s*(\d{4}-\d{2}-\d{2})[^<]*<\/lastmod>/.exec(m[2]!);
    out.push({ loc: unescapeXml(loc[1]!), lastmod: lm ? lm[1]! : null });
  }
  return out;
}

/** 이 호스트의 https 주소만, 중복 없이, 순서 유지 */
export function sameHost(urls: string[], host = INDEXNOW_HOST): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const u of urls) {
    let p: URL;
    try {
      p = new URL(u);
    } catch {
      continue;
    }
    if (p.protocol !== 'https:' || p.host !== host || seen.has(p.href)) continue;
    seen.add(p.href);
    out.push(p.href);
  }
  return out;
}

/** UTC 날짜 문자열, offset 일 전 */
export function utcDay(now = Date.now(), offsetDays = 0): string {
  return new Date(now - offsetDays * 86_400_000).toISOString().slice(0, 10);
}

/** 그날(day) 바뀐 페이지 + 고정 페이지 */
export function changedOn(list: Entry[], day: string): string[] {
  return sameHost([...ALWAYS, ...list.filter((e) => e.lastmod === day).map((e) => e.loc)]);
}

export function batches<T>(xs: T[], size = BATCH_MAX): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}

export function requestBody(urlList: string[]): { host: string; key: string; keyLocation: string; urlList: string[] } {
  return { host: INDEXNOW_HOST, key: INDEXNOW_KEY, keyLocation: KEY_LOCATION, urlList };
}

/** IndexNow 응답 코드: 200 받음, 202 받음(키 확인 대기). 그 밖은 실패 */
export const accepted = (status: number) => status === 200 || status === 202;
