// 월간 보고서 md → 정적 HTML (2026-11-30)
// lowdown-pages 는 docs/.nojekyll 이라 md 를 웹 페이지로 바꾸지 않는다 → 게시용 HTML 을 직접 만든다.
// 외부 패키지 없이, renderMonthly()가 쓰는 문법과 사람이 채우는 해설 문단만 다룬다:
//   # ## ### 제목, > 인용, - 목록, | 표 |, _기울임 한 줄_, `코드`, **굵게**, [글](주소), 맨 http(s) 주소, 빈 줄로 나뉜 문단.
//   <!-- chart:mcp-index 날=값 … --> 은 그래프(SVG)로 그린다(2026-12-28).
//   <!-- ... --> 주석(해설 자리 TODO)은 HTML 주석으로 남긴다(화면에 안 보임). 그 밖의 HTML 은 모두 이스케이프.
// 사용: node scanner/monthly-html.ts <MONTHLY-YYYY-MM.md> <out.html>

import { indexChartSvg, parseChartComment } from './mcp-index-lib.ts';

export const REPORTS_BASE = 'https://petshopbros.github.io/lowdown-pages/reports';

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const SAFE_URL = /^https?:\/\/[^\s"'<>]+$/;

/** 한 줄 안의 꾸밈. 먼저 이스케이프하고, 코드 조각은 안쪽을 다시 건드리지 않는다. */
export function inline(raw: string): string {
  const parts = raw.split(/(`[^`]+`)/g);
  return parts
    .map((p) => {
      if (p.length > 2 && p.startsWith('`') && p.endsWith('`')) return `<code>${escapeHtml(p.slice(1, -1))}</code>`;
      let s = escapeHtml(p);
      s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, text: string, url: string) =>
        SAFE_URL.test(url) ? `<a href="${url}">${text}</a>` : text,
      );
      s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:])/g, (_m, pre: string, url: string) => `${pre}<a href="${url}">${url}</a>`);
      s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      return s;
    })
    .join('');
}

function cells(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
}

const isTableSep = (l: string) => /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/.test(l.trim());

/** md 본문 → HTML 조각 */
export function mdToHtml(md: string): string {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push(`<p>${inline(para.join(' '))}</p>`);
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const t = line.trim();
    if (!t) {
      flush();
      continue;
    }
    const comment = /^<!--([\s\S]*?)-->$/.exec(t);
    if (comment) {
      flush();
      const chart = parseChartComment(comment[1]!);
      if (chart) {
        out.push(indexChartSvg(chart));
        continue;
      }
      out.push(`<!--${comment[1]!.replace(/--/g, '- -')}-->`);
      continue;
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(t);
    if (h) {
      flush();
      const n = h[1]!.length;
      out.push(`<h${n}>${inline(h[2]!)}</h${n}>`);
      continue;
    }
    if (t.startsWith('>')) {
      flush();
      const q: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('>')) q.push(lines[i++]!.trim().replace(/^>\s?/, ''));
      i--;
      out.push(`<blockquote>${inline(q.join(' '))}</blockquote>`);
      continue;
    }
    if (/^[-*]\s+/.test(t)) {
      flush();
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i]!.trim())) items.push(`<li>${inline(lines[i++]!.trim().replace(/^[-*]\s+/, ''))}</li>`);
      i--;
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }
    if (t.startsWith('|') && i + 1 < lines.length && isTableSep(lines[i + 1]!)) {
      flush();
      const head = cells(t);
      i += 2;
      const body: string[][] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('|')) body.push(cells(lines[i++]!));
      i--;
      // 오른쪽 정렬은 열 단위: 첫 열(이름 칸)은 늘 왼쪽, 나머지 열은 본문 칸이 모두 숫자일 때만 머리칸까지 오른쪽(2026-12-01).
      const num = (c: string) => /^[\d,.%\s()/–-]+$/.test(c) && /\d/.test(c);
      const numCol = head.map((_, j) => j > 0 && body.length > 0 && body.every((r) => num(r[j] ?? '')));
      const cls = (j: number) => (numCol[j] ? ' class="num"' : '');
      out.push(
        `<div class="scroll"><table><thead><tr>${head.map((c, j) => `<th${cls(j)}>${inline(c)}</th>`).join('')}</tr></thead><tbody>` +
          body.map((r) => `<tr>${r.map((c, j) => `<td${cls(j)}>${inline(c)}</td>`).join('')}</tr>`).join('') +
          `</tbody></table></div>`,
      );
      continue;
    }
    if (/^_.+_$/.test(t) && !/^_+$/.test(t)) {
      flush();
      out.push(`<p class="muted"><em>${inline(t.slice(1, -1))}</em></p>`);
      continue;
    }
    para.push(t);
  }
  flush();
  return out.join('\n');
}

const STYLE = `:root{--bg:#fff;--fg:#1a1a1a;--muted:#5f6368;--line:#e3e3e3;--link:#185FA5;--quote:#f4f6f8}
@media (prefers-color-scheme:dark){:root{--bg:#121212;--fg:#ececec;--muted:#a0a0a0;--line:#2c2c2c;--link:#8ab4f8;--quote:#1c1f23}}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.65 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:760px;margin:0 auto;padding:1.5rem 1rem 3rem}a{color:var(--link)}
h1{font-size:1.6rem;line-height:1.3;margin:.2em 0 .6em}h2{font-size:1.25rem;margin:2em 0 .5em;padding-top:.6em;border-top:1px solid var(--line)}h3{font-size:1.05rem;margin:1.5em 0 .4em}
.muted{color:var(--muted);font-size:.9rem}blockquote{margin:1em 0;padding:.6em .9em;background:var(--quote);border-left:3px solid var(--link)}
ul{padding-left:1.2em}li{margin:.25em 0}code{font-size:.88em;word-break:break-word}
.scroll{overflow-x:auto;margin:.8em 0}table{border-collapse:collapse;width:100%;font-size:.9rem}
th,td{text-align:left;padding:.4em .5em;border-bottom:1px solid var(--line);vertical-align:top}.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
footer{margin-top:3em;padding-top:1em;border-top:1px solid var(--line)}`;

/** 검색 결과에 보일 설명: "In short" 의 첫 줄(그달의 숫자). 그 절이 없는 옛 보고서는 첫 일반 문단. */
export function monthlyDescription(md: string): string | null {
  const lines = md.split(/\r?\n/);
  const at = lines.indexOf('## In short');
  const first = at >= 0 ? lines.slice(at + 1).find((l) => l.trim()) : undefined;
  if (first?.startsWith('- ')) return first.slice(2).replace(/\*\*/g, '').trim();
  return lines.find((l) => l.trim() && !/^[#>|_<-]/.test(l.trim()))?.trim() ?? null;
}

/** 게시용 완성 HTML. 첫 # 제목을 <title> 로 쓴다. */
export function renderMonthlyHtml(md: string, month: string): string {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error(`month must look like YYYY-MM: ${month}`);
  const title = /^#\s+(.+)$/m.exec(md)?.[1]?.trim() ?? `Lowdown report ${month}`;
  const desc = monthlyDescription(md) ?? title;
  const canonical = `${REPORTS_BASE}/${month}.html`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(desc.slice(0, 300))}">
<link rel="canonical" href="${canonical}">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(desc.slice(0, 300))}">
<meta property="og:url" content="${canonical}">
<meta property="og:type" content="article">
<style>${STYLE}</style></head>
<body><main>
${mdToHtml(md)}
<footer class="muted"><p><a href="${REPORTS_BASE}/">All monthly reports</a> · Lowdown: <a href="https://lowdown-proxy.vercel.app/">lowdown-proxy.vercel.app</a> · Data: <a href="https://github.com/PetShopBros/lowdown-data">lowdown-data (CC BY 4.0)</a> · Questions: <a href="https://github.com/PetShopBros/lowdown-proxy/issues">GitHub issues</a></p></footer>
</main></body></html>
`;
}
