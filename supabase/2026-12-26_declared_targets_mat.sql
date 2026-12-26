-- 2026-12-26: Registry 밖 선언 주소 목록을 하루 한 번 미리 계산한다.
-- 왜: 스캐너가 뷰를 REST 로 읽다가 HTTP 500 으로 실패했다(2026-12-25 실행, scanner_declared 0행).
--   첫 페이지(1,000행) 하나에 9.1초 — API 제한 8초를 넘는다. 뷰는 페이지마다 subject_links 전체를 다시 집계한다.
-- 어떻게: 기존 뷰는 이름만 lowdown_probe_targets_declared_live 로 바꾸고, 원래 이름에는 그 결과를 담은 materialized view 를 둔다.
--   스캐너는 같은 이름을 읽으므로 코드 변경이 없다. 고르는 규칙도 그대로다.
-- 매일 00:53 UTC(09:53 KST) 갱신 — 본 스캔(01:17 UTC) 직전. 갱신이 실패하면 전날 목록이 그대로 남는다.
-- 여러 번 실행해도 안전.

set local statement_timeout = '110s';

do $$
begin
  if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
             where n.nspname = 'public' and c.relname = 'lowdown_probe_targets_declared' and c.relkind = 'v') then
    alter view public.lowdown_probe_targets_declared rename to lowdown_probe_targets_declared_live;
  end if;
end $$;

create materialized view if not exists public.lowdown_probe_targets_declared as
select subject_id, url, host, probeable, sources, declared_by_count, first_declared_at, last_declared_at
from public.lowdown_probe_targets_declared_live;

create unique index if not exists lowdown_probe_targets_declared_id_uq
  on public.lowdown_probe_targets_declared (subject_id);
create index if not exists lowdown_probe_targets_declared_order_idx
  on public.lowdown_probe_targets_declared (first_declared_at, url) where probeable;

-- materialized view 에는 RLS 를 걸 수 없다 → 권한으로 막는다. 스캐너(service_role)만 읽는다.
revoke all on public.lowdown_probe_targets_declared, public.lowdown_probe_targets_declared_live from anon, authenticated;
grant select on public.lowdown_probe_targets_declared to service_role;

select cron.schedule('lowdown-declared-targets-refresh', '53 0 * * *',
  'refresh materialized view concurrently public.lowdown_probe_targets_declared');

notify pgrst, 'reload schema';

-- 확인:
-- select count(*), count(*) filter (where probeable) from public.lowdown_probe_targets_declared;
-- 되돌리기:
-- select cron.unschedule('lowdown-declared-targets-refresh');
-- drop materialized view public.lowdown_probe_targets_declared;
-- alter view public.lowdown_probe_targets_declared_live rename to lowdown_probe_targets_declared;
