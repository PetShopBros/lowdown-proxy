-- 2026-12-15: ERC-8004 공개 데이터셋(scanner/archive.ts) 읽기용 — 날짜 인덱스 2개 + 하루치 id 범위·행 수 함수.
-- 계기: 첫 dry-run(12/15 02:55 UTC)이 erc8004_events 읽기에서 HTTP 500(시간 초과)으로 멈춤.
--   observed_at 인덱스가 없어, id 순 페이지의 마지막 쪽이 표 끝(약 390만 행)까지 훑었다.
-- v2(같은 날 12:10 KST): v1 함수가 11/05 하루에 109초(API 제한 8초, authenticator statement_timeout) —
--   max(id) 를 기본키 역순 스캔으로 풀어 표 전체를 거슬러 읽었다.
--   → 인덱스를 (날짜, id) + kind·from_address 포함으로 바꿔 인덱스만 읽게 하고(index-only scan),
--     함수는 날짜 범위를 먼저 고르도록 offset 0 으로 막는다. 행 수(발행 transfer 제외)도 같은 함수에서 센다.
-- Supabase SQL Editor 에서 postgres 로 실행. 여러 번 실행해도 안전. 인덱스 생성에 1분 안팎 걸릴 수 있다
--   (ERC-8004 수집은 매일 05:23 UTC 이라 그 시각만 피하면 된다). 읽기 전용 함수, 서비스·분석 역할만.
set statement_timeout = '10min';

drop index if exists public.erc8004_events_observed_idx;
drop index if exists public.erc8004_files_fetched_idx;
create index if not exists erc8004_events_observed_id_idx on public.erc8004_events (observed_at, id) include (kind, from_address);
create index if not exists erc8004_files_fetched_id_idx on public.erc8004_files (fetched_at, id);
analyze public.erc8004_events;
analyze public.erc8004_files;

-- 반환 열이 바뀌어 replace 로는 안 됨 → 지우고 다시 만든다
drop function if exists public.lowdown_archive_id_bounds(text, timestamptz, timestamptz);
create function public.lowdown_archive_id_bounds(p_table text, p_from timestamptz, p_to timestamptz)
returns table (lo bigint, hi bigint, n bigint)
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
    -- n = 공개 대상 행 수: 발행(0번 주소에서 나온) transfer 제외 — scanner/archive-lib.ts ERC8004_EVENT_NOT_MINT 와 같은 조건
    return query
      select min(s.id), max(s.id),
             count(*) filter (where s.kind <> 'transfer' or s.from_address <> '0x0000000000000000000000000000000000000000')
      from (select e.id, e.kind, e.from_address from erc8004_events e
            where e.observed_at >= p_from and e.observed_at < p_to offset 0) s;
  elsif p_table = 'erc8004_files' then
    return query
      select min(s.id), max(s.id), count(*)
      from (select f.id from erc8004_files f where f.fetched_at >= p_from and f.fetched_at < p_to offset 0) s;
  else
    raise exception 'lowdown_archive_id_bounds: 모르는 표 %', p_table;
  end if;
end $$;

revoke all on function public.lowdown_archive_id_bounds(text, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.lowdown_archive_id_bounds(text, timestamptz, timestamptz) to service_role, lowdown_analyst;

-- 확인 (API 제한 8초 안이어야 함):
-- explain analyze select * from public.lowdown_archive_id_bounds('erc8004_events', '2026-11-19T00:00:00Z', '2026-11-20T00:00:00Z');
