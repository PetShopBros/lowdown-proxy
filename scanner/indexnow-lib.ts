// IndexNow (2026-12-05, 이반 승인) — 바뀐 페이지 주소를 Bing·Yandex·Naver·Seznam 등에 바로 알린다(Google 은 참여하지 않음).
// 배경: Bing Webmaster URL Inspection 에서 서버 페이지가 "Not discovered — not known to Bing". ChatGPT 검색은 Bing 결과를 많이 쓴다.
// 순수 함수만(네트워크 없음). 실행은 scanner/indexnow.ts.
//   키는 공개 값이다: 사이트 루트의 /<key>.txt 가 같은 값을 돌려주면 그 호스트의 주소를 보낼 수 있다(public/<key>.txt + vercel.json rewrite).
//   한 요청에 최대 10,000개. 매일은 사이트맵 서버 페이지의 1/7(주소 해시로 나눔)을 보내 일주일에 한 바퀴, 처음 한 번은 --all 로 전부.

export const INDEXNOW_KEY = 'bd532b0d501957f6e8cee7c77f500fd3';
export const INDEXNOW_HOST = 'lowdown-proxy.vercel.app';
export const SITE = `https://${INDEXNOW_HOST}`;
export const KEY_LOCATION = `${SITE}/${INDEXNOW_KEY}.txt`;
export const ENDPOINT = 'https://api.indexnow.org/IndexNow';
export const BATCH_MAX = 10_000;
export const SLICES = 7;
/** 매일 함께 보내는 고정 페이지(목록·홈) */
export const ALWAYS = [`${SITE}/`, `${SITE}/servers`];

const unescapeXml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** sitemap·sitemap index 본문 → <loc> 값들 */
export function locs(xml: string): string[] {
  const out: string[] = [];
  for (const m of xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)) out.push(unescapeXml(m[1]!));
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

/** 주소 → 0..slices-1 (FNV-1a). 날마다 같은 주소는 같은 조각에 든다 */
export function sliceOf(url: string, slices = SLICES): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < url.length; i++) {
    h ^= url.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % slices;
}

/** 그날(UTC 날짜 번호) 보낼 주소: 해당 조각 + 고정 페이지 */
export function pickForDay(urls: string[], dayNumber: number, slices = SLICES): string[] {
  const k = ((dayNumber % slices) + slices) % slices;
  return sameHost([...ALWAYS, ...urls.filter((u) => sliceOf(u, slices) === k)]);
}

export const dayNumber = (now = Date.now()) => Math.floor(now / 86_400_000);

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
