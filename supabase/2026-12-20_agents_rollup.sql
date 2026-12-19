-- 2026-12-20: lowdown_agents_compute — 30일 원본 대신 시간별 요약으로 (2/2, 먼저 2026-12-20_agent_hits_hourly.sql + 처음 채우기)
-- 기준: 2026-11-05_self.sql 의 정의. 바뀐 것은 읽는 곳뿐이고 공개 JSON 의 키·뜻·값은 같다.
--   이름 목록 = agent_hits_hourly + agent_visit_starts, 합계 묶음 = edge_hits_hourly, 둘 다 창의 앞뒤 조각만 원본(edge_hits)에서 읽는다.
--   mcp_calls 쪽 계산은 그대로.
-- 멈춰 있던 기간(12/17~12/20)의 스냅샷은 만들지 않는다. 원본은 있으므로 30일 숫자에는 그 기간이 들어간다.
-- 적용: node scanner/migrations.ts pack supabase/2026-12-20_agents_rollup.sql --out "$env:TEMP\pack.sql" → Get-Content -Raw -Encoding UTF8 → SQL Editor.
set statement_timeout = '120s';

create or replace function public.lowdown_agents_compute()
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_now        timestamptz := now();
  v_bucket     timestamptz := date_trunc('hour', now());
  v_from       timestamptz := now() - interval '30 days';
  v_id         bigint;
  v_prev       jsonb;
  v_mcp_since  timestamptz;
  v_agents     jsonb;
  v_excluded   int;
  v_agg        jsonb;
  v_data       jsonb;
  -- 2026-12-20: 30일 창 = 원본 앞 조각 [v_from, v_lo) + 시간별 요약 [v_lo, v_hi) + 원본 뒤 조각 [v_hi, v_now)
  v_lo         timestamptz;
  v_hi         timestamptz;
begin
  perform pg_advisory_xact_lock(hashtext('lowdown_agents_compute'));
  select id into v_id from agent_snapshots where hour_bucket = v_bucket;
  if v_id is not null then return v_id; end if;

  select data into v_prev from agent_snapshots order by hour_bucket desc limit 1;
  select min(created_at) into v_mcp_since from mcp_calls;

  v_lo := date_trunc('hour', v_from) + interval '1 hour';
  select least(a.done_until, e.done_until, v_bucket) into v_hi
    from agent_hits_hourly_progress a, edge_hits_hourly_progress e where a.id = 1 and e.id = 1;
  -- 요약이 하루 넘게 밀렸으면 원본을 대신 훑지 않고 바로 멈춘다(원본 전체 읽기가 시간 제한에 걸리던 원인)
  if v_hi is null or v_hi < v_now - interval '1 day' then
    raise exception 'visit rollups are behind (done until %): run lowdown_edge_hits_hourly_catchup / lowdown_agent_hits_hourly_catchup', v_hi;
  end if;

  drop table if exists _e;
  drop table if exists _h;
  drop table if exists _v;
  drop table if exists _a;
  drop table if exists _g;

  -- 원본 조각(뒤 조각은 방문 구분을 위해 5분 앞부터)
  create temp table _e on commit drop as
    select created_at, date_trunc('hour', created_at) as hour, bot_kind, bot_name, user_agent, path,
           lowdown_is_self_ua(user_agent) as is_self,
           (created_at < v_lo or created_at >= v_hi) as in_edge,
           (bot_name is not null and bot_name <> 'other' and bot_kind is distinct from 'ai_user'
             and not lowdown_is_http_library(bot_name) and not lowdown_is_self_ua(user_agent)) as listed,
           case when bot_kind in ('prober', 'crawler') then bot_kind else 'other' end as kind
    from edge_hits
    where (created_at >= v_from and created_at < v_lo)
       or (created_at >= v_hi - interval '5 minutes' and created_at < v_now);

  -- 이름 있는 방문: 요약과 같은 모양
  create temp table _h on commit drop as
    select hour, name_key, kind, bot_name, user_agent, path_kind, n, first_at, last_at
    from agent_hits_hourly where hour >= v_lo and hour < v_hi
    union all
    select hour, lower(bot_name), kind, bot_name, user_agent, lowdown_path_kind(path), count(*), min(created_at), max(created_at)
    from _e where listed and in_edge
    group by 1, 2, 3, 4, 5, 6;

  -- 방문 시작: 요약 + 두 조각 + 창 안의 첫 요청(앞이 창 밖이라 늘 시작으로 센다)
  create temp table _v on commit drop as
    select visit_start, name_key, kind from agent_visit_starts where visit_start >= v_lo and visit_start < v_hi
    union
    select created_at, name_key, kind from (
      select created_at, lower(bot_name) as name_key, kind, in_edge,
             lag(created_at) over (partition by lower(bot_name), kind, (created_at < v_lo) order by created_at) as prev_at
      from _e where listed
    ) x where in_edge and (prev_at is null or created_at - prev_at >= interval '5 minutes')
    union
    select min(first_at), name_key, kind from _h group by name_key, kind;

  -- 합계만 두는 묶음
  create temp table _a on commit drop as
    select hour, bot_kind, bot_name, is_self, n from edge_hits_hourly where hour >= v_lo and hour < v_hi
    union all
    select hour, coalesce(bot_kind, ''), coalesce(bot_name, ''), is_self, count(*) from _e where in_edge group by 1, 2, 3, 4;

  create temp table _g on commit drop as
  with starts as (
    select name_key, kind, visit_start from _v
  ), gaps as (
    select name_key, kind,
           extract(epoch from visit_start - lag(visit_start) over (partition by name_key, kind order by visit_start)) / 60.0 as gap_min
    from starts
  ), gs as (
    select name_key, kind, count(gap_min) as gap_count, percentile_cont(0.5) within group (order by gap_min) as median_gap
    from gaps group by 1, 2
  ), vs as (
    select name_key, kind, count(*) as visits from starts group by 1, 2
  ), base as (
    select name_key, kind,
           sum(n)::bigint as requests,
           count(distinct (hour at time zone 'UTC')::date) as days_seen,
           min(first_at) as first_in_window, max(last_at) as last_seen,
           count(distinct user_agent) as ua_variants
    from _h group by 1, 2
  ), latest as (
    select distinct on (name_key, kind) name_key, kind, bot_name as display_name, left(user_agent, 200) as ua
    from _h order by name_key, kind, last_at desc
  ), pm as (
    select name_key, kind, jsonb_object_agg(path_kind, n) as path_mix
    from (select name_key, kind, path_kind, sum(n)::bigint as n from _h group by 1, 2, 3) x group by 1, 2
  ), dy as (
    select name_key, kind, jsonb_agg(jsonb_build_object('day', d, 'requests', n) order by d) as daily
    from (select name_key, kind, (hour at time zone 'UTC')::date as d, sum(n)::bigint as n from _h group by 1, 2, 3) x group by 1, 2
  ), urls as (
    select name_key, kind, jsonb_agg(u order by u) as declared_urls
    from (
      select distinct name_key, kind, regexp_replace(regexp_replace(m[1], '[?#].*$', ''), '[.,;:)\]]+$', '') as u
      from (select distinct name_key, kind, user_agent from _h) a,
           lateral regexp_matches(a.user_agent, '(https?://[A-Za-z0-9._~:/%@!$&''*+=-]+(?:[?#][^\s;)]*)?)', 'g') as m
    ) y
    where length(u) between 10 and 200
    group by 1, 2
  ), mc as (
    select lower(bot_name) as name_key, case when bot_kind in ('prober', 'crawler') then bot_kind else 'other' end as kind,
           count(*) filter (where rpc_method = 'initialize') as init_attempts,
           count(*) filter (where rpc_method = 'initialize' and outcome = 'ok') as init_ok,
           count(*) filter (where rpc_method = 'tools/list') as list_attempts,
           count(*) filter (where rpc_method = 'tools/list' and outcome = 'ok') as list_ok,
           count(*) filter (where rpc_method = 'tools/call') as call_attempts,
           count(*) filter (where rpc_method = 'tools/call' and outcome = 'ok') as call_ok
    from mcp_calls
    where created_at >= v_from and created_at < v_now and bot_name is not null
      and not lowdown_is_self_call(user_agent, declared_agent_id, declared_client_name)
    group by 1, 2
  ), cn as (
    select lower(bot_name) as name_key, case when bot_kind in ('prober', 'crawler') then bot_kind else 'other' end as kind,
           jsonb_agg(c order by c) as client_names
    from (select distinct bot_name, bot_kind, left(declared_client_name, 100) as c from mcp_calls
          where rpc_method = 'initialize' and declared_client_name is not null and bot_name is not null
            and created_at >= v_from and created_at < v_now
            and not lowdown_is_self_call(user_agent, declared_agent_id, declared_client_name)) z
    group by 1, 2
  )
  select b.name_key, b.kind,
         l.display_name, l.ua,
         b.requests, b.days_seen, b.first_in_window, b.last_seen, b.ua_variants,
         vs.visits, gs.gap_count, gs.median_gap,
         coalesce(pm.path_mix, '{}'::jsonb) as path_mix,
         coalesce(dy.daily, '[]'::jsonb) as daily,
         coalesce((select jsonb_agg(e) from (select e from jsonb_array_elements(urls.declared_urls) e limit 3) q), '[]'::jsonb) as declared_urls,
         mc.init_attempts, mc.init_ok, mc.list_attempts, mc.list_ok, mc.call_attempts, mc.call_ok,
         coalesce((select jsonb_agg(e) from (select e from jsonb_array_elements(cn.client_names) e limit 5) q), '[]'::jsonb) as client_names,
         left(regexp_replace(b.name_key, '[^a-z0-9._-]', '-', 'g'), 100) as slug,
         exists (select 1 from agent_optouts o where o.name_key = b.name_key and o.declared_kind = b.kind) as opted_out
  from base b
  join latest l using (name_key, kind)
  join vs using (name_key, kind)
  join gs using (name_key, kind)
  left join pm using (name_key, kind)
  left join dy using (name_key, kind)
  left join urls using (name_key, kind)
  left join mc using (name_key, kind)
  left join cn using (name_key, kind);

  select count(*) into v_excluded from _g where opted_out;

  select coalesce(jsonb_agg(jsonb_build_object(
           'name', g.display_name,
           'name_key', g.name_key,
           'declared_kind', g.kind,
           'slug', g.slug,
           'path', '/agents/' || g.kind || '/' || g.slug,
           'declared_user_agent', g.ua,
           'user_agent_variants', g.ua_variants,
           'declared_urls', g.declared_urls,
           'first_seen', to_char(least(g.first_in_window,
                              coalesce((select (e->>'first_seen')::timestamptz from jsonb_array_elements(coalesce(v_prev->'agents', '[]'::jsonb)) e
                                        where e->>'name_key' = g.name_key and e->>'declared_kind' = g.kind limit 1), g.first_in_window))
                              at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
           'last_seen', to_char(g.last_seen at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
           'days_seen', g.days_seen,
           'visits', g.visits,
           'requests', g.requests,
           'median_interval_minutes', case when g.gap_count >= 2 then round(g.median_gap::numeric, 1) end,
           'interval', case when g.gap_count >= 2 then 'measured' else 'unknown' end,
           'regular', g.days_seen >= 3 and g.gap_count >= 2,
           'path_mix', g.path_mix,
           'mcp', jsonb_build_object(
             'initialize', jsonb_build_object('attempts', coalesce(g.init_attempts, 0), 'ok', coalesce(g.init_ok, 0)),
             'tools_list', jsonb_build_object('attempts', coalesce(g.list_attempts, 0), 'ok', coalesce(g.list_ok, 0)),
             'tools_call', jsonb_build_object('attempts', coalesce(g.call_attempts, 0), 'ok', coalesce(g.call_ok, 0))),
           'declared_client_names', g.client_names,
           'daily', g.daily
         ) order by g.days_seen desc, g.requests desc, g.display_name), '[]'::jsonb)
    into v_agents
  from _g g where not g.opted_out;

  -- 합계만 두는 묶음
  select jsonb_build_object(
    'ai_user', jsonb_build_object(
      'requests', (select coalesce(sum(n), 0)::bigint from _a where bot_kind = 'ai_user'),
      'daily', coalesce((select jsonb_agg(jsonb_build_object('day', d, 'requests', n) order by d) from (
                 select (hour at time zone 'UTC')::date as d, sum(n)::bigint as n from _a
                 where bot_kind = 'ai_user' group by 1) x), '[]'::jsonb),
      'note', 'Requests by AI assistants acting for a person (for example Claude-User). Not listed by name.'),
    'http_libraries', jsonb_build_object(
      'requests', (select coalesce(sum(n), 0)::bigint from _a
                   where bot_kind <> 'ai_user' and lowdown_is_http_library(bot_name)),
      'note', 'Requests whose User-Agent names only a generic HTTP library (for example node or python-httpx). A library name does not identify an agent.'),
    'unnamed', jsonb_build_object(
      'requests', (select coalesce(sum(n), 0)::bigint from _a
                   where bot_name in ('', 'other') and bot_kind <> 'ai_user'),
      'note', 'Requests with no name in the User-Agent, including browser-style strings.'),
    'lowdown_self', jsonb_build_object(
      'requests', (select coalesce(sum(n), 0)::bigint from _a where is_self),
      'mcp_messages', (select count(*) from mcp_calls where created_at >= v_from and created_at < v_now
                       and lowdown_is_self_call(user_agent, declared_agent_id, declared_client_name)),
      'note', 'Requests made by Lowdown itself (its daily Scanner, which also checks Lowdown''s own MCP Registry entry, and Lowdown''s tests). Kept in the records; not listed and not counted as visitors.'),
    'opted_out', jsonb_build_object(
      'names', v_excluded,
      'requests', coalesce((select sum(requests) from _g where opted_out), 0),
      'note', 'Names removed from the list on request. Counted in totals only.')
  ) into v_agg;

  v_data := jsonb_build_object(
    'schema_version', 1,
    'snapshot_id', null,
    'generated_at', to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'update_interval', 'hourly',
    'window', jsonb_build_object('from', to_char(v_from at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'to', to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')),
    'totals', jsonb_build_object(
      'names', jsonb_array_length(v_agents),
      'regular_names', (select count(*) from jsonb_array_elements(v_agents) e where (e->>'regular')::boolean),
      'by_kind', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select e->>'declared_kind' as k, count(*) as n from jsonb_array_elements(v_agents) e group by 1) x),
      'tools_call_ok', (select coalesce(sum((e #>> '{mcp,tools_call,ok}')::int), 0) from jsonb_array_elements(v_agents) e)),
    'mcp_recorded_since', to_char(v_mcp_since at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'agents', v_agents,
    'aggregates', v_agg,
    'definitions', jsonb_build_object(
      'name', 'A name taken from the User-Agent declaration. Groups are (lower-cased name, declared kind). A name is not a verified identity and not a count of independent operators: one operator may use several names and different operators may share one.',
      'declared_kind', 'prober = the User-Agent declares a check, probe, scan, monitor, index or similar purpose; crawler = it declares bot, crawler or spider; other = a name without either declaration.',
      'declared_user_agent', 'The most recent User-Agent string under the name, up to 200 characters, as sent by the visitor.',
      'user_agent_variants', 'Distinct User-Agent strings seen under the name in the window.',
      'declared_urls', 'http(s) addresses written in the User-Agent, without query or fragment. Self-description, not proof of identity. Lowdown does not open them.',
      'requests', 'Requests classified under the name in the window.',
      'visits', 'Requests under the name grouped into one visit when less than 5 minutes apart.',
      'days_seen', 'Distinct UTC days with at least one request.',
      'median_interval_minutes', 'Median time between visit starts, from actual request times; only with at least 2 intervals, otherwise interval is unknown.',
      'regular', 'Seen on at least 3 different UTC days with at least 2 measured intervals.',
      'path_mix', 'Requests by kind of path: mcp, lookup_api, find_api, server_pages, discovery_files, well_known, home, other. Which servers were looked up is not recorded here.',
      'mcp', 'JSON-RPC messages at /mcp by stage: attempts, and ok = Lowdown returned a result without an error. ok does not mean the visitor achieved its goal. Recorded only since mcp_recorded_since; earlier periods have no record, not zero calls.',
      'declared_client_names', 'clientInfo names sent in initialize messages that carried this User-Agent name.',
      'daily', 'Requests per UTC day in the window.'),
    'limitations', jsonb_build_array(
      'Every name and kind comes from User-Agent declarations, which any client can change.',
      'Requests made through an AI assistant for a person are counted only in aggregates.',
      'Names removed on request are counted only in aggregates; the names are not published.',
      'Lowdown''s own requests (Scanner and tests) are counted only in aggregates.lowdown_self.',
      'No score, rank or verdict is given. Order is days seen, then requests, then name.'),
    'opt_out', 'Operators can ask to remove a name from the list: https://github.com/PetShopBros/lowdown-proxy/issues or atom.art2meta@gmail.com. Removed names stay in totals.'
  );

  insert into agent_snapshots (hour_bucket, generated_at, schema_version, data)
  values (v_bucket, v_now, 1, v_data)
  on conflict (hour_bucket) do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from agent_snapshots where hour_bucket = v_bucket;
  else
    update agent_snapshots set data = jsonb_set(data, '{snapshot_id}', to_jsonb(v_id)) where id = v_id;
  end if;
  return v_id;
end
$fn$;

revoke all on function public.lowdown_agents_compute() from public, anon, authenticated;

-- 매시 54분(12/18 에 멈춘 것을 다시 켠다)
select cron.unschedule('lowdown-agents-snapshot')
where exists (select 1 from cron.job where jobname = 'lowdown-agents-snapshot');
select cron.schedule('lowdown-agents-snapshot', '54 * * * *', 'select public.lowdown_agents_compute()');

-- ── 확인 ─────────────────────────────────────────────────
-- select public.lowdown_agents_compute();
-- select id, generated_at at time zone 'Asia/Seoul' as kst, data #>> '{totals,names}' as names from public.agent_snapshots order by id desc limit 3;
