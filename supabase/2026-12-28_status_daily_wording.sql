-- 2026-12-28: 상황판(status_snapshots) 문구. 점검 가능한 Registry 서버를 모두 매일 보게 되어(2026-12-24) 옛 표현을 바꾼다.
--   lowdown_status_compute() 의 문구 두 곳만 바꾼다. 계산·수치·권한·예약은 그대로.
--   지금 DB 에 있는 정의를 읽어 바꾸므로, 두 문구가 각각 한 번 나올 때만 적용하고 아니면 멈춘다(아무것도 바뀌지 않음).
--   다시 실행해도 안전: 이미 바뀌었으면 건너뛴다.
do $mig$
declare
  d  text := pg_get_functiondef('public.lowdown_status_compute()'::regprocedure);
  a1 constant text := '(checked daily, or every few days in rotation)';
  b1 constant text := '(checked daily)';
  a2 constant text := 'MCP Registry servers checked within their check interval plus one day: servers checked daily within the last 2 days, servers checked in rotation (every check_interval_days days) within that interval plus one day.';
  b2 constant text := 'MCP Registry servers checked within the last 2 days. Every server whose remote can be checked is checked daily since 2026-12-24.';
begin
  if position(b1 in d) > 0 and position(b2 in d) > 0 and position(a1 in d) = 0 and position(a2 in d) = 0 then
    raise notice 'already applied';
    return;
  end if;
  if (length(d) - length(replace(d, a1, ''))) <> length(a1) or (length(d) - length(replace(d, a2, ''))) <> length(a2) then
    raise exception 'expected each text exactly once in lowdown_status_compute(); nothing changed';
  end if;
  execute replace(replace(d, a1, b1), a2, b2);
end
$mig$;

-- 확인: old = false, new = true
select position('every few days in rotation' in d) > 0 as old, position('(checked daily)' in d) > 0 as new
from (select pg_get_functiondef('public.lowdown_status_compute()'::regprocedure) as d) t;
