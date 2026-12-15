-- 2026-12-15: ERC-8004 공개 데이터셋(scanner/archive.ts) 읽기용 — 날짜 인덱스 2개 + 하루치 id 범위 함수.
-- 계기: 첫 dry-run(12/15 02:55 UTC)이 erc8004_events 읽기에서 HTTP 500(시간 초과)으로 멈춤.
--   observed_at 인덱스가 없어, id 순 페이지의 마지막 쪽이 표 끝(약 390만 행)까지 훑었다.
-- 고친 방식: 하루치의 id 최소·최대를 이 함수로 한 번 구하고, 그 범위 안에서만 id 순으로 읽는다(기본키 범위, 끝이 정해짐).
-- Supabase SQL Editor 에서 postgres 로 실행. 여러 번 실행해도 안전. 인덱스 생성에 수십 초 걸릴 수 있다
--   (ERC-8004 수집은 매일 05:23 UTC 이라 그 시각만 피하면 된다). 읽기 전용 함수, 분석·스캐너 키로만.
set statement_timeout = '10min';

create index if not exists erc8004_events_observed_idx on public.erc8004_events (observed_at);
create index if not exists erc8004_files_fetched_idx on public.erc8004_files (fetched_at);

create or replace function public.lowdown_archive_id_bounds(p_table text, p_from timestamptz, p_to timestamptz)
returns table (lo bigint, hi bigint)
language plpgsql
stable
security invoker
set search_path = public
as $$
begin
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '1 day' then
    raise exception 'lowdown_archive_id_bounds: 범위는 하루 이하';
  end if;
  if p_table = 'erc8004_events' then
    return query select min(e.id), max(e.id) from erc8004_events e where e.observed_at >= p_from and e.observed_at < p_to;
  elsif p_table = 'erc8004_files' then
    return query select min(f.id), max(f.id) from erc8004_files f where f.fetched_at >= p_from and f.fetched_at < p_to;
  else
    raise exception 'lowdown_archive_id_bounds: 모르는 표 %', p_table;
  end if;
end $$;

revoke all on function public.lowdown_archive_id_bounds(text, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.lowdown_archive_id_bounds(text, timestamptz, timestamptz) to service_role, lowdown_analyst;

-- 확인:
-- select * from public.lowdown_archive_id_bounds('erc8004_events', '2026-11-19T00:00:00Z', '2026-11-20T00:00:00Z');
-- explain select id from public.erc8004_events where observed_at >= '2026-11-19' and observed_at < '2026-11-20';  -- Index Scan … observed_idx
