-- 2026-12-18: status.json 집계(lowdown-status-snapshot)·agents 집계(lowdown-agents-snapshot) 시간 제한 → 180s (이반 승인 "고", 09:27). 임시 조치.
-- 증상: 2026-12-17 04:52 KST 부터 매시 52분 cron 이 "canceling statement due to statement timeout" 으로 실패
--   → status.json 이 2026-12-16 19:52 UTC 스냅샷에 멈춤(stale: true) → smoke 실패(이슈 #21, smoke 이슈), Postgres 에러 시간당 1건.
-- 원인: lowdown_status_compute() 가 edge_hits 최근 30일을 세 번 통째로 읽음(인덱스는 created_at 하나, 행마다 lowdown_is_self_ua).
--   하루 방문 기록이 20만 건대로 늘며 함수 전체가 60초를 넘김.
-- 조치: cron 명령 앞에 SET 을 붙여 이 작업에만 180초를 준다. 함수 본문은 바꾸지 않는다.
--   (함수 안 set_config('statement_timeout', …) 는 이미 실행 중인 문장의 제한을 바꾸지 못하므로 cron 명령에서 정한다.)
-- 근본 해결(다음 작업): edge_hits 일별 요약 테이블 + prober 부분 인덱스 → 매시 집계는 요약 29일 + 오늘 원본만 읽기.
-- Supabase SQL Editor 에서 postgres 로 실행. 여러 번 실행해도 안전.

select cron.unschedule('lowdown-status-snapshot')
where exists (select 1 from cron.job where jobname = 'lowdown-status-snapshot');

select cron.schedule(
  'lowdown-status-snapshot',
  '52 * * * *',
  $$set statement_timeout = '180s'; select public.lowdown_status_compute()$$
);

-- 09:45 추가(이반 승인): 같은 원인으로 매시 54분 lowdown-agents-snapshot(lowdown_agents_compute, Agent Observatory)도
--   12/17 새벽부터 2분 0초 만에 실패(실제 제한 120초: postgres 역할 기본값). 매일 에러 48건 = status 24 + agents 24.
--   같은 방식으로 180초. 새 jobid 16.
select cron.unschedule('lowdown-agents-snapshot')
where exists (select 1 from cron.job where jobname = 'lowdown-agents-snapshot');

select cron.schedule(
  'lowdown-agents-snapshot',
  '54 * * * *',
  $$set statement_timeout = '180s'; select public.lowdown_agents_compute()$$
);

-- 참고: lowdown-access-daily(14, 00:23 UTC)는 함수 안에서 120s, 12/17 실행 52초. 방문이 계속 늘면 같은 문제가 날 수 있음.

-- 확인: 등록된 명령
-- select jobname, schedule, command from cron.job where jobname = 'lowdown-status-snapshot';

-- 확인: 다음 실행(매시 52분) 뒤 결과와 걸린 시간
-- select start_time at time zone 'Asia/Seoul' as kst, end_time - start_time as took, status, left(return_message, 120) as msg
-- from cron.job_run_details
-- where jobid = (select jobid from cron.job where jobname = 'lowdown-status-snapshot')
-- order by start_time desc limit 3;
