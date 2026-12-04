-- 2026-12-05: 서버 카드 마지막 변경일 (이반 승인) — 사이트맵 lastmod·IndexNow 변경분 제출의 기준.
-- 값은 scanner/cards.ts 가 카드를 만들 때 채운다(scanner/last-change.ts):
--   도구 정의 변경 · MCP Registry 선언 변경 · 패키지 갱신 · 연결 상태가 바뀐 날 중 가장 최근. 없으면 null.
-- 카드는 매일 다시 만들어지므로 이 파일 적용 뒤 하루 안에 모든 카드에 값이 찬다(조리 버전은 올리지 않음).
-- 공개 읽기 정책(server_cards_read)이 표 전체에 걸려 있어 새 열도 그대로 읽힌다. 내용은 공개 페이지에 이미 있는 날짜들이다.
-- 순서: 이 SQL 을 먼저 실행한 뒤 코드를 push 한다(cards.ts 가 없는 열에 쓰면 upsert 가 실패한다).
-- Supabase SQL Editor 에서 postgres 로 실행. 여러 번 실행해도 안전. 열 추가(기본값 없음)는 표를 다시 쓰지 않아 바로 끝난다.

set statement_timeout = '2min';
set lock_timeout = '10s';

alter table public.server_cards add column if not exists last_change_day date;

notify pgrst, 'reload schema';

-- 확인 (다음 카드 조리 뒤):
-- select last_change_day is not null as has_change, count(*) from public.server_cards group by 1;
-- select last_change_day, count(*) from public.server_cards where last_change_day >= current_date - 7 group by 1 order by 1 desc;
