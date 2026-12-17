-- 2026-12-17: visitor_class v4 — 규칙 1개 추가 (이반 승인 "고", 09:30). 12/15 v3 함수를 그대로 바꿔 쓴다(create or replace).
--   R7_sitemap 새 분류: 이름 없는 브라우저 UA 가 사이트맵(/sitemap.xml, /sitemaps/...) 요청.
--   근거: 12/16 H1 113건 중 12건이 /sitemaps/servers-N.xml — referer 없음, 요청마다 UA 버전이 달라 하루 9건 기준을 피함.
--   사이트맵은 사람이 여는 파일이 아니라 수집기의 목록 파일이다.
--   경로는 '/sitemap%' 로만 잡는다('.xml' 전체로 넓히면 F_feed 의 feed.xml 이 먼저 걸리므로 제외).
--   순서: R6 다음, R5 앞. 나머지 규칙·순서·권한은 v3 그대로. 조회 시점 분류라 지난 기간에도 바로 다시 적용된다.
-- v3 설명(12/15):
-- 2026-12-15: visitor_class v3 — 규칙 1개 추가 (이반 승인 "고", 09:30). 12/10 v2 함수를 그대로 바꿔 쓴다(create or replace).
--   R6_api_json 새 분류: 이름 없는 브라우저 UA(bot_kind 없음 + 'Mozilla/')가 /api/ 경로(JSON)를 요청
--   (/api/feedback 은 제외 — 서버 페이지 운영자 메시지 폼 POST 라 사람일 수 있음).
--   근거: 12/15 00~09시 H1 100건 중 82건이 /api/reputation/... JSON. 매번 다른 서버 1건씩, 요청마다 UA 버전을 바꿔
--   하루 9건 기준을 피함, referer 는 실제 링크(서버 페이지 → 같은 서버 JSON, 데이터셋 GitHub Pages → 여러 서버 JSON).
--   12/13~14 에도 하루 15건씩 있었음. 브라우저로 JSON 을 직접 여는 사람은 드물다고 보고 사람 후보에서 뺀다.
--   순서: R2(홈·검색엔진 referer 위조) 다음, R5 앞 — R2 로 잡히던 것은 그대로 R2.
--   데이터셋 사이트(petshopbros.github.io/lowdown-data) 유입은 분류와 별개로 referer 기준으로 따로 센다.
--   나머지 규칙·순서·권한은 v2 그대로. 조회 시점 분류라 지난 기간에도 바로 다시 적용된다.
-- v2 설명(12/10):
-- 2026-12-10: visitor_class 규칙 2개 추가 (이반 승인 "1.2 고"). 12/8 함수를 그대로 바꿔 쓴다(create or replace).
--   1) R2_forged_ref 확대: referer 가 검색엔진(google·bing·duckduckgo·yahoo·yandex·naver)인데 경로가 /api/
--      — 검색 결과는 JSON API 주소로 바로 가지 않는다. 12/8~10 이틀에 9건(Windows UA, 1건은 H1 로 잡혔음).
--   2) R5_text_link 새 분류: ref 값 바로 뒤에 쉼표(, 또는 %2C)가 붙은 주소
--      — 화면 글자(인용 문구 "…?ref=cite, retrieved", 배지 예시)를 링크로 읽고 쉼표까지 따라온 수집기. 12/9~10 ref=cite%2C 2건 등.
--   나머지 규칙·순서·권한은 12/8 그대로. 조회 시점 분류라 지난 기간에도 바로 다시 적용된다.
-- 원래 설명(12/8):
--   2026-12-08: 방문 분류 함수 visitor_class (이반 승인, 방향 A: 조회 시점 분류).
-- 목적: edge_hits 의 "이름 없는 브라우저 방문"에서 위장 수집기를 걸러 사람 후보(H1)를 분모로 쓰기 위함.
--       리포트 요청률·배지 유입·12/21 월간 측정이 같은 기준을 쓴다.
-- 원칙: 원본(edge_hits)은 바꾸지 않는다. 표시 열·배치 없음. IP 없음(원칙 11). 규칙을 고치면 이 함수만 바꾸면 과거에도 그대로 다시 적용된다.
--       결과는 "추정"이다. H1 도 사람 확정이 아니라 사람 후보.
-- Supabase SQL Editor 에서 postgres 로 실행(분석 역할 아님). 여러 번 실행해도 안전. 읽기 전용 함수(security invoker).
set statement_timeout = '30s';

-- 분류 코드 (위에서부터 먼저 걸리는 규칙 적용, 하루 = KST 날짜)
--   이름 있는 봇(classify_user_agent 결과 그대로): crawler / prober / ai_user / 그 밖의 bot_kind 값
--   P_program        : bot_kind 없음 + 브라우저 UA 아님(node, python-httpx, UA 없음 등)
--   ── 아래는 bot_kind 없음 + UA 가 'Mozilla/' 로 시작하는 방문 ──
--   R1_sweep         : 같은 날 같은 UA 가 서로 다른 서버 페이지 10개 이상 (순회형, 기존 5a 기준)
--   R2_forged_ref    : referer 가 Lowdown 홈인데 경로가 /api/ (홈에는 API 링크가 없음)
--                      (12/10 추가) 또는 referer 가 검색엔진인데 경로가 /api/
--   R6_api_json      : (12/15) /api/ 경로(JSON) 요청, /api/feedback 제외 — 링크를 따라 JSON 을 모으는 브라우저형 수집기
--   R7_sitemap       : (12/17) 사이트맵(/sitemap.xml, /sitemaps/...) 요청 — 브라우저 UA 를 단 목록 수집기
--   R5_text_link     : (12/10) ref 값 뒤에 쉼표(, 또는 %2C) — 화면 글자를 링크로 따라온 수집기
--   R3_rotating      : 경로에 ref=page 또는 ref=market (회전형 순회 계열)
--   F_feed           : 경로가 .../feed.xml (피드 리더 — 사람 아님, 구독 사용 신호로 따로 셈)
--   R4_repeat        : 같은 날 같은 UA·같은 경로 20번 이상 (자동 반복, 수집기로 단정하지 않음)
--   H1_human_strong  : 나머지 중 그 UA 의 그날 요청 1~9건 (사람 후보)
--   H2_human_weak    : 나머지 중 그 UA 의 그날 요청 10건 이상 (사람 후보, 약함)
-- 3일 시험(12/5~12/8, 이름 없는 브라우저 65,780건): R1 64,108 / R3 762 / R2 43 / H 867 — R4·F 는 H 867 안에서 나눔.
-- 알려진 한계: UA 를 매 요청 바꾸는 수집기, 하루 9건 이하로 흩어지는 수집기는 H1 에 남는다. referer 는 꾸밀 수 있다.

create or replace function public.visitor_class(p_from timestamptz, p_to timestamptz)
returns table (
  created_at timestamptz,
  kst_day    date,
  path       text,
  referer    text,
  user_agent text,
  bot_kind   text,
  bot_name   text,
  cls        text
)
language plpgsql
stable
security invoker
set search_path = public
as $$
begin
  if p_from is null or p_to is null or p_to <= p_from then
    raise exception 'visitor_class: p_from < p_to 이어야 함';
  end if;
  if p_to - p_from > interval '14 days' then
    raise exception 'visitor_class: 창은 14일 이하 (QUERY_RULES 3)';
  end if;

  return query
  with e as (
    select h.created_at, (h.created_at at time zone 'Asia/Seoul')::date as d,
           h.path, h.referer, h.user_agent, h.bot_kind, h.bot_name,
           split_part(h.path, '?', 1) as base,
           (h.bot_kind is null and h.user_agent like 'Mozilla/%') as is_browser
    from public.edge_hits h
    where h.created_at >= p_from and h.created_at < p_to
  ),
  ua_day as (
    select e.d, e.user_agent,
           count(distinct e.base) filter (where e.base ~ '^/servers/[^/]+/[^/]+') as server_paths,
           count(*) as n_day
    from e where e.is_browser
    group by 1, 2
  ),
  ua_path_day as (
    select e.d, e.user_agent, e.base, count(*) as n_path
    from e where e.is_browser
    group by 1, 2, 3
  )
  select e.created_at, e.d, e.path, e.referer, e.user_agent, e.bot_kind, e.bot_name,
         case
           when e.bot_kind is not null then e.bot_kind
           when not e.is_browser then 'P_program'
           when u.server_paths >= 10 then 'R1_sweep'
           when e.base like '/api/%'
                and (e.referer ~* '^https?://(lowdown-proxy\.vercel\.app|lowdown\.art2meta\.com)/?$'
                     or e.referer ~* '^https?://([a-z0-9-]+\.)*(google|bing|duckduckgo|yahoo|yandex|naver)\.[a-z.]+(/|$)') then 'R2_forged_ref'
           when e.base like '/api/%' and e.base not like '/api/feedback%' then 'R6_api_json'
           when e.base like '/sitemap%' then 'R7_sitemap'
           when e.path ~* '[?&]ref=[a-z0-9_-]*(,|%2c)' then 'R5_text_link'
           when e.path ~ '[?&]ref=(page|market)' then 'R3_rotating'
           when e.base like '%/feed.xml' then 'F_feed'
           when p.n_path >= 20 then 'R4_repeat'
           when u.n_day < 10 then 'H1_human_strong'
           else 'H2_human_weak'
         end
  from e
  left join ua_day u on e.is_browser and u.d = e.d and u.user_agent = e.user_agent
  left join ua_path_day p on e.is_browser and p.d = e.d and p.user_agent = e.user_agent and p.base = e.base;
end $$;

-- 공개 API(anon·authenticated)로는 부르지 못하게. 분석 역할만.
revoke all on function public.visitor_class(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.visitor_class(timestamptz, timestamptz) to lowdown_analyst;

-- ── 확인 (분석 역할로, 같은 실행 창에) ─────────────────────────
-- set role lowdown_analyst; set statement_timeout = '60s';
-- select kst_day, cls, count(*) as n, count(distinct user_agent) as uas
-- from public.visitor_class('2026-12-12 00:00+09', now())
-- where cls in ('H1_human_strong', 'R6_api_json', 'R7_sitemap')
-- group by 1, 2 order by 1, 2;
--
-- 데이터셋 사이트 유입(분류 무관):
-- select kst_day, cls, count(*) as n
-- from public.visitor_class('2026-12-12 00:00+09', now())
-- where referer like '%petshopbros.github.io%'
-- group by 1, 2 order by 1, 2;
