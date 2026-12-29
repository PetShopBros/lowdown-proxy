-- 2026-12-29: visitor_class v6 — 분류 1개 추가 (이반 승인 "응", 11:05). 12/28 v5 함수를 그대로 바꿔 쓴다(create or replace).
--   G_chart 새 분류: 서버 그래프 이미지(/servers/{ns}/{name}/chart.svg, 12/26 추가)를 가져간 브라우저 UA 방문.
--   근거: 12/29 11:00~11:02 휴대폰 UA 를 요청마다 바꾸며 서버를 알파벳순으로 도는 수집기가 하루 1~9건 규칙을 지나 H1(사람 후보)로 들어가 있었다.
--   순서: F_feed 바로 다음. 그래서 앞 규칙(R1 순회 등)에 걸리던 요청은 그대로이고, R4·H1·H2 의 그래프 요청만 이 칸으로 옮겨 온다(지난 기간에도 바로 적용).
--   다른 사이트에 붙은 그래프를 사람이 본 경우도 여기 들어온다 → 그 신호는 referer 로 따로 본다.
--   그래프를 뺀 페이지 요청으로 UA 를 바꿔 도는 수집기는 여전히 H1 에 남는다(아래 알려진 한계).
--   나머지 규칙·순서·권한은 v5 그대로. v5 설명은 supabase/2026-12-28_visitor_class_v5.sql, v2~v4 는 supabase/2026-12-17_visitor_class_v4.sql.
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
--   N_named          : (12/28) bot_kind 없음 + UA 에 자기 주소(http(s)://…)나 메일이 있음, 또는 '(compatible; 이름…' 형태(옛 IE 제외) — 자기 이름을 밝힌 방문자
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
--   G_chart          : (12/29) 경로가 /servers/{ns}/{name}/chart.svg (그래프 이미지 — 페이지를 읽은 것이 아님)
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
           (h.bot_kind is null and coalesce(h.user_agent, '') like 'Mozilla/%') as is_browser,
           (h.bot_kind is null and h.user_agent is not null and (
              h.user_agent ~* 'https?://[a-z0-9-]+\.'
              or h.user_agent ~* '[a-z0-9._%+-]+@[a-z0-9-]+\.[a-z]'
              or (h.user_agent ~* '\(compatible; *[a-z]' and h.user_agent !~* 'compatible; *(MSIE|Konqueror)'))) as is_named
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
           when e.is_named then 'N_named'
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
           when e.base ~ '^/servers/[^/]+/[^/]+/chart\.svg$' then 'G_chart'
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
