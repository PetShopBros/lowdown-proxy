-- 2026-12-18: 방문 기록 시간별 요약 edge_hits_hourly (이반 승인 "고", 10:14). 방향: claude/lowdown-status-rollup-plan-2026-12-18.md
-- 왜: lowdown_status_compute() 가 매시 edge_hits 최근 30일(약 290만 행)을 세 번 통째로 읽다가 12/17 04:52 KST 부터 시간 제한으로 실패.
--     끝난 시간은 숫자가 바뀌지 않으므로 한 번만 세어 둔다. 상황판은 "요약 + 원본 가장자리(1시간 안팎 세 조각)"만 읽는다(다음 파일 2026-12-18_status_rollup.sql).
-- 원칙: 원본 edge_hits 는 바꾸지 않는다. IP 없음. 비공개(공개 정책 없음, 분석 역할만 읽기).
-- 키: 시간(UTC 정시) · bot_kind · bot_name(없으면 '') · Lowdown 자신 여부 · /mcp 경로 여부. 값: 건수.
-- 진행 기록: edge_hits_hourly_progress.done_until(이 시각 전까지 요약 완료, 정시). 빈 시간도 건너뛰지 않고 지나간다.
-- 적용: node scanner/migrations.ts pack supabase/2026-12-18_edge_hits_hourly.sql --out $env:TEMP\pack.sql → Get-Content -Raw -Encoding UTF8 → SQL Editor.
--       여러 번 실행해도 안전. prober 부분 인덱스는 따로 한 문장으로 실행(아래 참조).
set statement_timeout = '120s';

create table if not exists public.edge_hits_hourly (
  hour      timestamptz not null,           -- UTC 정시
  bot_kind  text        not null default '', -- classify_user_agent 종류, 없으면 ''
  bot_name  text        not null default '', -- 선언 이름, 없으면 ''
  is_self   boolean     not null,            -- lowdown_is_self_ua(user_agent)
  is_mcp    boolean     not null,            -- path ~ '^/mcp(\?|/|$)'
  n         bigint      not null,
  primary key (hour, bot_kind, bot_name, is_self, is_mcp)
);
alter table public.edge_hits_hourly enable row level security;
revoke all on public.edge_hits_hourly from public, anon, authenticated;
grant select on public.edge_hits_hourly to lowdown_analyst;

create table if not exists public.edge_hits_hourly_progress (
  id          int         primary key check (id = 1),
  done_until  timestamptz not null
);
alter table public.edge_hits_hourly_progress enable row level security;
revoke all on public.edge_hits_hourly_progress from public, anon, authenticated;
grant select on public.edge_hits_hourly_progress to lowdown_analyst;
-- 처음 시작점: 31일 전 정시(상황판 30일 창 + 여유 1일)
insert into public.edge_hits_hourly_progress (id, done_until)
values (1, date_trunc('hour', now() - interval '31 days'))
on conflict (id) do nothing;

-- 한 시간 요약(다시 계산해도 같은 결과: 그 시간 줄을 지우고 다시 넣는다)
create or replace function public.lowdown_edge_hits_hourly_refresh(p_hour timestamptz)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_from timestamptz := date_trunc('hour', p_hour);
  v_to   timestamptz := date_trunc('hour', p_hour) + interval '1 hour';
  v_n    integer;
begin
  delete from edge_hits_hourly where hour = v_from;
  insert into edge_hits_hourly (hour, bot_kind, bot_name, is_self, is_mcp, n)
  select v_from, k, nm, s, m, count(*)
  from (
    select coalesce(bot_kind, '') as k,
           coalesce(bot_name, '') as nm,
           lowdown_is_self_ua(user_agent) as s,
           (path ~ '^/mcp(\?|/|$)') as m
    from edge_hits
    where created_at >= v_from and created_at < v_to
  ) e
  group by k, nm, s, m;
  get diagnostics v_n = row_count;
  return v_n;
end
$fn$;
revoke all on function public.lowdown_edge_hits_hourly_refresh(timestamptz) from public, anon, authenticated;

-- 밀린 시간 채우기: done_until 부터 끝난 시간(지금 정시 - 1시간)까지, 한 번에 최대 p_max_hours 시간. 처리한 시간 수를 돌려준다.
-- 끝난 시간 = 지금 정시 이전. 정시 직후 몇 초 늦게 들어오는 기록을 위해 2분 여유를 둔다.
create or replace function public.lowdown_edge_hits_hourly_catchup(p_max_hours int default 6)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_h     timestamptz;
  v_limit timestamptz := date_trunc('hour', now() - interval '2 minutes');  -- 이 시각 전의 시간만
  v_done  int := 0;
begin
  perform pg_advisory_xact_lock(hashtext('lowdown_edge_hits_hourly'));
  select done_until into v_h from edge_hits_hourly_progress where id = 1 for update;
  while v_h < v_limit and v_done < p_max_hours loop
    perform lowdown_edge_hits_hourly_refresh(v_h);
    v_h := v_h + interval '1 hour';
    v_done := v_done + 1;
  end loop;
  update edge_hits_hourly_progress set done_until = v_h where id = 1;
  return v_done;
end
$fn$;
revoke all on function public.lowdown_edge_hits_hourly_catchup(int) from public, anon, authenticated;

-- 정기 모니터 계산(prober 행의 방문 시각)이 30일 원본 전체를 훑지 않도록 prober 행만 담은 부분 인덱스.
-- SQL Editor 는 여러 문장을 한 트랜잭션으로 묶어 concurrently 가 실패하므로, 이 파일 적용 뒤 아래 한 문장만 따로 실행한다:
-- create index concurrently if not exists edge_hits_prober_idx on public.edge_hits (created_at) include (bot_name, user_agent) where bot_kind = 'prober';

-- 매시 3분: 끝난 시간 요약(평소 1시간, 밀렸으면 최대 6시간)
select cron.unschedule('lowdown-edge-hits-hourly')
where exists (select 1 from cron.job where jobname = 'lowdown-edge-hits-hourly');
select cron.schedule('lowdown-edge-hits-hourly', '3 * * * *', $$select public.lowdown_edge_hits_hourly_catchup(6)$$);

-- ── 처음 채우기(SQL Editor, postgres) ─────────────────────────
-- 31일 = 744시간. 아래를 0 이 나올 때까지 여러 번 실행(한 번 72시간, 20~40초 예상, 10번 남짓):
-- select public.lowdown_edge_hits_hourly_catchup(72);
-- 진행 확인:
-- select done_until at time zone 'Asia/Seoul' as done_until_kst from edge_hits_hourly_progress;

-- ── 검증: 끝난 날짜 하루의 요약 합계 = 원본 건수 (분석 역할) ─────────
-- set role lowdown_analyst; set statement_timeout = '60s';
-- select 'hourly' as src, bot_kind, sum(n) as n from edge_hits_hourly
--  where hour >= '2026-12-17 00:00+00' and hour < '2026-12-18 00:00+00' group by 2
-- union all
-- select 'raw', coalesce(bot_kind, ''), count(*) from edge_hits
--  where created_at >= '2026-12-17 00:00+00' and created_at < '2026-12-18 00:00+00' group by 2
-- order by 2, 1;
