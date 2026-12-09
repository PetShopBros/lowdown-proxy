-- 2026-12-10: 레이다 기록(scanner_notable) 공개 읽기 (이반 승인 "레이다도 지금 공개, 자료가 충분해지면 유료화").
-- Supabase SQL Editor 에서 postgres 로 실행. 여러 번 실행해도 안전.
--
-- 무엇을 여나
--   조회 API(anon 키)가 읽을 수 있게 scanner_notable 의 공개 열 7개만 연다: day, rule_id, rule_version, subject_kind, subject, group_key, evidence.
--   id, published, created_at 은 열지 않는다. 쓰기(insert·update·delete)는 계속 막힌다(Scanner 는 secret key 로만 쓴다).
--   evidence 는 처음부터 공개를 전제로 만들었다: 버전·날짜 수·도구 수·바뀐 부분 종류만. 해시·원격 주소·설명 원문 없음(RADAR.md "Records").
--
-- 공개 범위를 정하는 스위치는 DB 가 아니라 앱에 있다(stdio 샌드박스와 같은 구조).
--   Vercel RADAR_PUBLIC=1 일 때만 API 가 읽는다. RADAR_PUBLIC_UNTIL=YYYY-MM-DD 를 넣으면 그날까지의 기록만 싣는다(유료 전환용).
--   이미 공개한 기록은 회수하지 않는다(CC BY 4.0 유지).
--
-- 되돌리기(공개 자체를 끄기):
--   drop policy if exists radar_public_read on public.scanner_notable;
--   revoke select on public.scanner_notable from anon, authenticated;
--   + Vercel RADAR_PUBLIC 삭제. 데이터는 지워지지 않는다.

set statement_timeout = '30s';

-- 서버·패키지 이름으로 찾는다(API 는 day 범위 없이 subject 로 묻는다).
create index if not exists scanner_notable_subject_idx on public.scanner_notable (subject_kind, subject);

-- RLS 는 켜진 채로 두고, 읽기 정책 하나만 더한다.
alter table public.scanner_notable enable row level security;
drop policy if exists radar_public_read on public.scanner_notable;
create policy radar_public_read on public.scanner_notable for select to anon, authenticated using (true);

-- 열 단위 권한: 공개 열만. 테이블 전체 select 는 주지 않는다.
revoke all on public.scanner_notable from anon, authenticated;
grant select (day, rule_id, rule_version, subject_kind, subject, group_key, evidence) on public.scanner_notable to anon, authenticated;

-- ── 확인 (같은 실행 창에서) ─────────────────────────────────
-- anon 으로 공개 열은 읽히고, id 는 거부돼야 한다.
-- set role anon;
-- select day, rule_id, subject from public.scanner_notable order by day desc limit 3;   -- 3행
-- select id from public.scanner_notable limit 1;                                         -- ERROR: permission denied
-- insert into public.scanner_notable (day, rule_id, rule_version, subject_kind, subject, group_key) values (current_date, 'P1_npm_deprecated', 1, 'npm', 'x', 'x'); -- ERROR
-- reset role;
