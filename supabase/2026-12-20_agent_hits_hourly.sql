-- 2026-12-20: /agents 집계용 시간별 요약 — agent_hits_hourly + agent_visit_starts (1/2, 다음 파일 2026-12-20_agents_rollup.sql)
-- 왜: lowdown_agents_compute() 가 매시 edge_hits 최근 30일을 통째로 다섯 번 읽고 정렬하다가 12/17 새벽부터 120초 제한으로 실패 → 12/18 멈춰 둠.
--     끝난 시간은 바뀌지 않으므로 한 번만 세어 둔다. 하루 실측(12/18 UTC): 이름 있는 방문 287,696행 → 요약 2,064행.
-- 원칙: 원본 edge_hits 는 바꾸지 않는다. IP 없음. 비공개(공개 정책 없음, 분석 역할만 읽기).
-- 대상 행: /agents 이름 목록과 같은 조건(이름 있음, 'other'·ai_user·HTTP 라이브러리·Lowdown 자신 제외).
-- 합계만 쓰는 묶음(ai_user, 라이브러리, 이름 없음, 자신)은 이미 있는 edge_hits_hourly 로 센다.
-- 적용: node scanner/migrations.ts pack supabase/2026-12-20_agent_hits_hourly.sql --out "$env:TEMP\pack.sql" → Get-Content -Raw -Encoding UTF8 → SQL Editor.
--       2026-12-18_edge_hits_hourly.sql 이 먼저 적용돼 있어야 한다. 여러 번 실행해도 안전.
set statement_timeout = '120s';

-- User-Agent 가 길 수 있어 기본키(btree 크기 한도)를 두지 않는다. 한 시간씩 지우고 다시 넣는 방식이라 중복되지 않는다.
create table if not exists public.agent_hits_hourly (
  hour        timestamptz not null,  -- UTC 정시
  name_key    text        not null,  -- lower(bot_name)
  kind        text        not null,  -- prober | crawler | other
  bot_name    text        not null,  -- 받은 표기 그대로
  user_agent  text,
  path_kind   text        not null,  -- lowdown_path_kind(path)
  n           bigint      not null,
  first_at    timestamptz not null,
  last_at     timestamptz not null
);
create index if not exists agent_hits_hourly_hour_idx on public.agent_hits_hourly (hour);

-- 방문 시작: 같은 이름의 직전 요청과 5분 이상 떨어진 요청
create table if not exists public.agent_visit_starts (
  visit_start timestamptz not null,
  name_key    text        not null,
  kind        text        not null,
  primary key (visit_start, name_key, kind)
);

create table if not exists public.agent_hits_hourly_progress (
  id          int         primary key check (id = 1),
  done_until  timestamptz not null   -- 이 시각 전까지 요약 완료(정시)
);

alter table public.agent_hits_hourly enable row level security;
alter table public.agent_visit_starts enable row level security;
alter table public.agent_hits_hourly_progress enable row level security;
revoke all on public.agent_hits_hourly, public.agent_visit_starts, public.agent_hits_hourly_progress from public, anon, authenticated;
grant select on public.agent_hits_hourly, public.agent_visit_starts, public.agent_hits_hourly_progress to lowdown_analyst;

-- 처음 시작점: 31일 전 정시(30일 창 + 여유 1일)
insert into public.agent_hits_hourly_progress (id, done_until)
values (1, date_trunc('hour', now() - interval '31 days'))
on conflict (id) do nothing;

-- 한 시간 요약(다시 계산해도 같은 결과)
create or replace function public.lowdown_agent_hits_hourly_refresh(p_hour timestamptz)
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
  delete from agent_hits_hourly where hour = v_from;
  delete from agent_visit_starts where visit_start >= v_from and visit_start < v_to;

  insert into agent_hits_hourly (hour, name_key, kind, bot_name, user_agent, path_kind, n, first_at, last_at)
  select v_from, lower(bot_name), k, bot_name, user_agent, pk, count(*), min(created_at), max(created_at)
  from (
    select bot_name, user_agent, created_at,
           case when bot_kind in ('prober', 'crawler') then bot_kind else 'other' end as k,
           lowdown_path_kind(path) as pk
    from edge_hits
    where created_at >= v_from and created_at < v_to
      and bot_name is not null and bot_name <> 'other'
      and bot_kind is distinct from 'ai_user'
      and not lowdown_is_http_library(bot_name)
      and not lowdown_is_self_ua(user_agent)
  ) e
  group by bot_name, k, user_agent, pk;
  get diagnostics v_n = row_count;

  -- 앞 시간에서 이어진 방문을 가르려고 5분 앞부터 읽는다
  insert into agent_visit_starts (visit_start, name_key, kind)
  select created_at, name_key, k
  from (
    select created_at, name_key, k, lag(created_at) over (partition by name_key, k order by created_at) as prev_at
    from (
      select created_at, lower(bot_name) as name_key,
             case when bot_kind in ('prober', 'crawler') then bot_kind else 'other' end as k
      from edge_hits
      where created_at >= v_from - interval '5 minutes' and created_at < v_to
        and bot_name is not null and bot_name <> 'other'
        and bot_kind is distinct from 'ai_user'
        and not lowdown_is_http_library(bot_name)
        and not lowdown_is_self_ua(user_agent)
    ) e
  ) g
  where created_at >= v_from and (prev_at is null or created_at - prev_at >= interval '5 minutes');
  return v_n;
end
$fn$;
revoke all on function public.lowdown_agent_hits_hourly_refresh(timestamptz) from public, anon, authenticated;

-- 밀린 시간 채우기: 끝난 시간까지, 한 번에 최대 p_max_hours 시간. 처리한 시간 수를 돌려준다.
create or replace function public.lowdown_agent_hits_hourly_catchup(p_max_hours int default 6)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_h     timestamptz;
  v_limit timestamptz := date_trunc('hour', now() - interval '2 minutes');  -- 정시 직후 늦게 들어오는 기록을 위한 여유
  v_done  int := 0;
begin
  perform pg_advisory_xact_lock(hashtext('lowdown_agent_hits_hourly'));
  select done_until into v_h from agent_hits_hourly_progress where id = 1 for update;
  while v_h < v_limit and v_done < p_max_hours loop
    perform lowdown_agent_hits_hourly_refresh(v_h);
    v_h := v_h + interval '1 hour';
    v_done := v_done + 1;
  end loop;
  update agent_hits_hourly_progress set done_until = v_h where id = 1;
  return v_done;
end
$fn$;
revoke all on function public.lowdown_agent_hits_hourly_catchup(int) from public, anon, authenticated;

-- 봇 분류를 고쳐 과거 edge_hits 행의 bot_kind·bot_name 을 바꾼 뒤: 그 기간의 요약(edge_hits_hourly 와 이 파일의 두 표)을 다시 만든다.
-- 진행 시각은 건드리지 않는다. 한 번에 72시간까지. 아직 요약하지 않은 시간은 건너뛴다. 예:
--   select public.lowdown_visit_rollups_refresh('2026-12-15 00:00+00', '2026-12-18 00:00+00');
create or replace function public.lowdown_visit_rollups_refresh(p_from timestamptz, p_to timestamptz)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_h      timestamptz := date_trunc('hour', p_from);
  v_edge   timestamptz;
  v_agent  timestamptz;
  v_done   int := 0;
begin
  if p_to - v_h > interval '72 hours' then raise exception 'at most 72 hours per call'; end if;
  perform pg_advisory_xact_lock(hashtext('lowdown_edge_hits_hourly'));
  perform pg_advisory_xact_lock(hashtext('lowdown_agent_hits_hourly'));
  select done_until into v_edge from edge_hits_hourly_progress where id = 1;
  select done_until into v_agent from agent_hits_hourly_progress where id = 1;
  while v_h < p_to loop
    if v_h < v_edge then perform lowdown_edge_hits_hourly_refresh(v_h); end if;
    if v_h < v_agent then perform lowdown_agent_hits_hourly_refresh(v_h); end if;
    v_h := v_h + interval '1 hour';
    v_done := v_done + 1;
  end loop;
  -- 바뀐 마지막 행이 다음 시간 첫 방문의 시작 여부에 영향을 줄 수 있다(5분 규칙)
  if v_h < v_agent then perform lowdown_agent_hits_hourly_refresh(v_h); end if;
  return v_done;
end
$fn$;
revoke all on function public.lowdown_visit_rollups_refresh(timestamptz, timestamptz) from public, anon, authenticated;

-- 매시 5분: 끝난 시간 요약(평소 1시간, 밀렸으면 최대 6시간). edge_hits_hourly(3분) 다음.
select cron.unschedule('lowdown-agent-hits-hourly')
where exists (select 1 from cron.job where jobname = 'lowdown-agent-hits-hourly');
select cron.schedule('lowdown-agent-hits-hourly', '5 * * * *', $$select public.lowdown_agent_hits_hourly_catchup(6)$$);

-- ── 처음 채우기(SQL Editor, postgres) ─────────────────────────
-- 31일 = 744시간. 0 이 나올 때까지 반복:
-- select public.lowdown_agent_hits_hourly_catchup(72);
