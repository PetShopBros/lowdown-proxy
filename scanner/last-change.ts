// 마지막 변경일 (2026-12-05, 이반 승인) — 서버 페이지에서 "의미 있게 바뀐" 가장 최근 날(UTC 날짜).
// scanner/cards.ts 가 카드마다 계산해 server_cards.last_change_day 에 쓴다(supabase/2026-12-05_server_cards_last_change.sql).
// 쓰는 곳: 사이트맵 lastmod(api/page.ts), IndexNow 변경분 제출(scanner/indexnow.ts).
// 배경: lastmod 가 "최신 점검일"이라 매일 점검되는 서버는 아무것도 안 바뀌어도 매일 새 날짜였다.
//   Bing 은 lastmod 로 재크롤 순서를 정하고, 바뀐 게 없으면 건너뛴다 → 실제 변경일만 넣는다.
// 의미 있는 변경 = 아래 중 하나(카드에 이미 있는 값만 쓴다. 새 판정 없음):
//   - 도구 정의 변경(스키마·설명·이름): last_definition_change_day
//   - MCP Registry 선언 변경(최근 30일): registry_last_change_day
//   - 패키지 갱신(npm modified / PyPI 최신 업로드): package_updated_day
//   - 연결 상태가 바뀐 날: status.consecutive_break = 'state_change' 일 때 consecutive_since
//     (관측 공백 뒤 재개 'not_observed', 30일 창 시작 'window_start' 는 변경이 아니다)
// 없으면 null(사이트맵에 lastmod 를 넣지 않는다). 오늘(UTC)보다 뒤인 날짜는 버린다.

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const dayOf = (v: unknown): string | null => {
  const s = typeof v === 'string' ? v.slice(0, 10) : null;
  return s && DAY_RE.test(s) ? s : null;
};

export type ChangeColumns = {
  last_definition_change_day: string | null;
  registry_last_change_day: string | null;
  package_updated_day: string | null;
};

export function lastChangeDay(cols: ChangeColumns, body: Record<string, any>, now = Date.now()): string | null {
  const today = new Date(now).toISOString().slice(0, 10);
  const status = body?.status && typeof body.status === 'object' ? body.status : null;
  const stateDay = status?.consecutive_break === 'state_change' ? dayOf(status.consecutive_since) : null;
  const days = [dayOf(cols.last_definition_change_day), dayOf(cols.registry_last_change_day), dayOf(cols.package_updated_day), stateDay]
    .filter((d): d is string => d !== null && d <= today)
    .sort();
  return days.length ? days[days.length - 1]! : null;
}
