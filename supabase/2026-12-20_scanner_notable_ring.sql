-- 2026-12-20: 레이다 순환 확대 — 고정 표본 밖 서버의 도구 정의 규칙(S1·S2·S3)을 비공개로 쌓는다
-- Supabase SQL Editor 에서 postgres 로 실행. 여러 번 실행해도 안전. **코드(notable-tools) push 전에 먼저 실행**한다.
--
-- 왜 scanner_notable 에 넣지 않나
--   scanner_notable 은 2026-12-10 부터 공개 표다. 행은 공개 일별 파일(radar/)에 그대로 실리고 CC BY 4.0 이라 되돌릴 수 없다.
--   (published=false 는 표시일 뿐, 공개를 막지 않는다.) 공개를 정하기 전까지 표를 나눈다.
--
-- 규칙 (rule_version 1, 조건은 scanner/notable-ring-lib.ts 머리말)
--   S1_ring_first_change_after_stable    비교 3번 이상·9일 이상 그대로이던 도구 정의가 바뀜 (서버 버전도 바뀌었거나 알 수 없음)
--   S2_ring_changed_same_server_version  S1 과 같되 서버 버전은 그대로
--   S3_ring_tool_removed                 도구 이름 집합이 바뀌고 도구 수가 줄어듦
--   셋 다 다음 관찰에서도 바뀐 정의가 그대로일 때만. 해시·원격 주소·원문은 넣지 않는다. 원자료(scanner_observations)는 읽기만 한다.
--
-- 비공개: RLS 켜고 정책 없음 + anon/authenticated 권한 회수. Scanner 는 secret key 로만 쓴다.

set statement_timeout = '30s';

create table if not exists public.scanner_notable_ring (
  id           bigint      generated always as identity primary key,
  day          date        not null,                 -- 바뀐 정의를 처음 본 날(UTC). 실제 변경은 evidence.compared_with 와 day 사이
  rule_id      text        not null check (rule_id in (
                 'S1_ring_first_change_after_stable', 'S2_ring_changed_same_server_version', 'S3_ring_tool_removed')),
  rule_version int         not null,
  subject      text        not null,                 -- Registry 서버 이름
  group_key    text        not null,                 -- 같은 날 묶음 키 (Registry 네임스페이스)
  evidence     jsonb       not null default '{}'::jsonb,
  created_at   timestamptz not null default now()
);

create unique index if not exists scanner_notable_ring_day_rule_subject_uq
  on public.scanner_notable_ring (day, rule_id, subject);
create index if not exists scanner_notable_ring_subject_idx on public.scanner_notable_ring (subject);

alter table public.scanner_notable_ring enable row level security;
revoke all on public.scanner_notable_ring from anon, authenticated;
revoke all on sequence public.scanner_notable_ring_id_seq from anon, authenticated;

-- ── 확인 ─────────────────────────────────────────────────
-- set role anon; select count(*) from public.scanner_notable_ring; reset role;   -- ERROR: permission denied 여야 한다
-- 첫 실행 뒤:
-- select day, rule_id, count(*) as rows, count(distinct group_key) as lines
-- from public.scanner_notable_ring group by 1, 2 order by 1 desc, 2;
