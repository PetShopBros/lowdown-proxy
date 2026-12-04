-- 2026-12-05: 운영자 메시지 (서버 페이지 양식 → POST /api/feedback, kind=operator_message). 이반 승인.
-- Supabase SQL Editor 에서 postgres 로 실행(분석 역할 아님). 여러 번 실행해도 안전. **코드 배포 전에 실행**한다
--   (먼저 배포하면 kind·contact 열이 없어 운영자 메시지 저장이 실패하고 페이지에 "보내지 못함"이 뜬다. 기존 피드백은 영향 없음).
-- 새 테이블 없음: 기존 lowdown_feedback 에 열을 더한다. 메시지(note)·연락처(contact)는 저장만, 공개·응답에 다시 내보내지 않는다. IP 없음.
set statement_timeout = '30s';

-- 1) 종류: 기존 피드백(feedback) / 운영자 메시지(operator_message). 기존 행은 feedback.
alter table public.lowdown_feedback add column if not exists kind text not null default 'feedback';
alter table public.lowdown_feedback drop constraint if exists lowdown_feedback_kind_check;
alter table public.lowdown_feedback add constraint lowdown_feedback_kind_check check (kind in ('feedback', 'operator_message'));

-- 2) 회신용 연락처(선택, 200자 이하)와 "운영자입니다" 표시
alter table public.lowdown_feedback add column if not exists contact text;
alter table public.lowdown_feedback drop constraint if exists lowdown_feedback_contact_check;
alter table public.lowdown_feedback add constraint lowdown_feedback_contact_check check (contact is null or char_length(contact) <= 200);
alter table public.lowdown_feedback add column if not exists is_operator boolean;

-- 3) useful 은 피드백에만 필수(운영자 메시지는 null)
alter table public.lowdown_feedback alter column useful drop not null;
alter table public.lowdown_feedback drop constraint if exists lowdown_feedback_useful_required;
alter table public.lowdown_feedback add constraint lowdown_feedback_useful_required check (kind <> 'feedback' or useful is not null);

-- 4) note 길이: 피드백 200자, 운영자 메시지 1000자
alter table public.lowdown_feedback drop constraint if exists lowdown_feedback_note_check;
alter table public.lowdown_feedback drop constraint if exists lowdown_feedback_note_len;
alter table public.lowdown_feedback add constraint lowdown_feedback_note_len
  check (note is null or char_length(note) <= case when kind = 'operator_message' then 1000 else 200 end);

-- 5) 하루 상한·운영 요약 건수 조회용
create index if not exists lowdown_feedback_kind_created_idx on public.lowdown_feedback (kind, created_at desc);

-- ── 확인 ─────────────────────────────────────────────────
-- 운영자 메시지 (분석 역할로):
-- set role lowdown_analyst; set statement_timeout = '15s';
-- select created_at at time zone 'Asia/Seoul' as kst, target, is_operator, contact, note, left(user_agent, 60) as ua
-- from public.lowdown_feedback where kind = 'operator_message' order by created_at desc limit 50;
