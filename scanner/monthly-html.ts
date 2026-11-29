// 월간 보고서 md → 게시용 HTML. 해설을 채운 md 를 다시 바꿀 때도 쓴다.
// 사용: node scanner/monthly-html.ts <MONTHLY-YYYY-MM.md> <out.html>
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { renderMonthlyHtml } from './monthly-html-lib.ts';

const [src, dest] = process.argv.slice(2);
if (!src || !dest) {
  console.error('::error::사용법: node scanner/monthly-html.ts <MONTHLY-YYYY-MM.md> <out.html>');
  process.exit(1);
}
const month = /(\d{4}-\d{2})/.exec(basename(src))?.[1];
if (!month) {
  console.error(`::error::파일 이름에서 YYYY-MM 을 찾지 못했습니다: ${src}`);
  process.exit(1);
}
const md = readFileSync(src, 'utf8');
const todo = (md.match(/<!-- TODO: commentary -->/g) ?? []).length;
writeFileSync(dest, renderMonthlyHtml(md, month));
console.log(`${dest} written (${month})${todo ? ` — 해설 자리 ${todo}곳이 비어 있음(HTML 주석으로 남음)` : ''}`);
