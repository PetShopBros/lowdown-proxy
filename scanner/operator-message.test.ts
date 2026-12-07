// 운영자 메시지(2026-12-05): 서버 페이지 양식 → /api/feedback. 입력 검사·거름 칸·돌아갈 주소.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OPERATOR_CONTACT_MAX, OPERATOR_NOTE_MAX, normalizeContact, parseOperatorMessage, parseFeedback, sentPath } from '../api/feedback.ts';

const ok = (b: Record<string, unknown>) => {
  const r = parseOperatorMessage(b);
  if (!r.ok) throw new Error(r.error);
  return r;
};

test('정상: target 은 mcp: 붙여 저장, 줄바꿈은 남기고 제어 문자는 지움, 연락처는 이메일 또는 GitHub 계정', () => {
  const r = ok({ kind: 'operator_message', target: 'com.grabbitapp/grabblist', note: ' first\r\nsecond\u0007 ', contact: ' @gh-handle ', operator: 'yes' });
  assert.equal(r.name, 'com.grabbitapp/grabblist');
  assert.equal(r.spam, false);
  assert.deepEqual(r.row, { kind: 'operator_message', target: 'mcp:com.grabbitapp/grabblist', note: 'first\nsecond', contact: 'github:gh-handle', is_operator: true });
  const r2 = ok({ target: 'a.b/c', note: 'x', contact: 'ops@example.com' });
  assert.equal(r2.row.contact, 'ops@example.com');
  assert.equal(r2.row.is_operator, false);
});

test('연락처 필수(12/7): 비거나 형식이 틀리면 contact 표시와 함께 실패, 이름은 유지', () => {
  for (const c of [undefined, '', '   ', 'not an address', 'a@b', 'x@y.c', '<x@y.com>', '-bad', 'user@@example.com']) {
    const r = parseOperatorMessage({ target: 'a.b/c', note: 'x', contact: c });
    assert.equal(r.ok, false, String(c));
    assert.equal(r.ok ? null : r.contact, true, String(c));
    assert.equal(r.name, 'a.b/c');
  }
});

test('연락처 정리: 이메일은 그대로, GitHub 은 github:handle', () => {
  assert.equal(normalizeContact('ops@example.com'), 'ops@example.com');
  assert.equal(normalizeContact(' Hello@Book.Example.co.uk '), 'Hello@Book.Example.co.uk');
  assert.equal(normalizeContact('octocat'), 'github:octocat');
  assert.equal(normalizeContact('@octo-cat'), 'github:octo-cat');
  assert.equal(normalizeContact('https://github.com/octocat/'), 'github:octocat');
  assert.equal(normalizeContact('github.com/octocat'), 'github:octocat');
  assert.equal(normalizeContact('https://gitlab.com/octocat'), null);
  assert.equal(normalizeContact('a'.repeat(40)), null);
});

test('거름 칸(website)이 채워지면 spam(저장 안 함), 연락처 검사보다 먼저', () => {
  assert.equal(ok({ target: 'a.b/c', note: 'x', contact: 'a@b.co', website: 'http://spam' }).spam, true);
  assert.equal(ok({ target: 'a.b/c', note: 'x', website: 'http://spam' }).spam, true);
  assert.equal(ok({ target: 'a.b/c', note: 'x', contact: 'a@b.co', website: '  ' }).spam, false);
});

test('잘못된 입력: 이름 없음·이상한 이름은 name null, 빈 메시지·긴 메시지·긴 연락처는 name 유지', () => {
  const a = parseOperatorMessage({ note: 'x' });
  assert.equal(a.ok, false);
  assert.equal(a.name, null);
  assert.equal(parseOperatorMessage({ target: '../etc/passwd', note: 'x' }).name, null);
  assert.equal(parseOperatorMessage({ target: 'a.b/c?x=1', note: 'x' }).name, null);
  const e = parseOperatorMessage({ target: 'a.b/c', note: '   ' });
  assert.equal(e.ok, false);
  assert.equal(e.name, 'a.b/c');
  assert.equal(parseOperatorMessage({ target: 'a.b/c', note: 'x'.repeat(OPERATOR_NOTE_MAX + 1) }).ok, false);
  assert.equal(parseOperatorMessage({ target: 'a.b/c', note: 'x', contact: 'y'.repeat(OPERATOR_CONTACT_MAX + 1) + '@example.com' }).ok, false);
  assert.equal(parseOperatorMessage('x').ok, false);
});

test('배열로 온 값(같은 이름 두 번)은 첫 값', () => {
  assert.equal(ok({ target: ['a.b/c', 'd.e/f'], note: ['hi', 'there'], contact: ['a@b.co', 'c@d.co'] }).row.note, 'hi');
});

test('돌아갈 주소: 같은 서버 페이지의 상자', () => {
  assert.equal(sentPath('a.b/c', true), '/servers/a.b/c?sent=1#operator');
  assert.equal(sentPath('a.b/c', false), '/servers/a.b/c?sent=0#operator');
  assert.equal(sentPath('a.b/c', 'contact'), '/servers/a.b/c?sent=c#operator');
});

test('기존 피드백 검사는 그대로', () => {
  assert.equal(parseFeedback({ useful: 'yes' }).ok, true);
  assert.equal(parseFeedback({ useful: 'maybe' }).ok, false);
});
