-- 2026-12-20: Registry 소개문 원문 보관 (이반 승인 06:35)
-- Supabase SQL Editor 에서 postgres 로 실행. 여러 번 실행해도 안전. **코드 push 전에 먼저 실행**한다(비공개 백업이 이 표를 읽는다).
--
-- 왜: 지금까지 registry_state·registry_changes 에 소개문은 해시(sha256 앞 16자)만 남아, 무엇이 바뀌었는지와 서버의 용도를 되짚을 수 없었다.
-- 구조: 해시당 1행(추가만, 고치지 않음). 서버별 이력은 이미 있는 해시로 잇는다.
--   지금 소개문   : registry_state.desc_hash = registry_descriptions.desc_hash
--   바뀐 전후     : registry_changes (kind = 'description') 의 old_value / new_value = desc_hash
-- 2026-12-20 이전에 바뀌어 사라진 소개문의 해시는 원문이 없을 수 있다(Registry 의 지난 버전 항목에서 되살릴 수 있는 것은 따로 채운다).
-- 비공개: 원문은 등록자가 쓴 신뢰할 수 없는 문자열이다. RLS 켜고 정책 없음 + anon/authenticated 권한 회수. 공개 API·데이터셋으로 내보내지 않는다.

set statement_timeout = '30s';

create table if not exists public.registry_descriptions (
  desc_hash         text        primary key check (desc_hash ~ '^[0-9a-f]{16}$'),
  body              text        not null,
  byte_size         int         not null,
  first_seen_at     timestamptz not null,   -- Lowdown 이 이 문구를 처음 저장한 시각(등록자가 처음 쓴 시각이 아님)
  first_scan_run_id uuid        not null
);
-- 날짜별 비공개 백업(scanner/private-archive.ts)이 하루치를 읽는 순서
create index if not exists registry_descriptions_seen_idx on public.registry_descriptions (first_seen_at, desc_hash);

alter table public.registry_descriptions enable row level security;
revoke all on public.registry_descriptions from anon, authenticated;

-- ── 확인 (다음 본 실행 뒤) ─────────────────────────────────
-- 지금 활성 서버 중 원문이 있는 비율:
-- select count(*) as active, count(d.desc_hash) as with_text
-- from public.registry_state s left join public.registry_descriptions d using (desc_hash)
-- where s.removed_at is null and s.status = 'active';
-- 원문과 해시가 맞는지(0 이어야 한다):
-- select count(*) from public.registry_descriptions where left(encode(sha256(convert_to(body, 'UTF8')), 'hex'), 16) <> desc_hash;
