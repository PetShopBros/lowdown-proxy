// 마지막 변경일 (2026-12-05): 사이트맵 lastmod·IndexNow 변경분의 기준. scanner/last-change.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lastChangeDay } from './last-change.ts';

const now = Date.parse('2026-12-05T05:00:00Z');
const none = { last_definition_change_day: null, registry_last_change_day: null, package_updated_day: null };

test('도구 정의·Registry·패키지·상태 변경 중 가장 최근 날', () => {
  const cols = { last_definition_change_day: '2026-11-20', registry_last_change_day: '2026-11-28', package_updated_day: '2026-10-01' };
  assert.equal(lastChangeDay(cols, {}, now), '2026-11-28');
  const body = { status: { consecutive_break: 'state_change', consecutive_since: '2026-12-02' } };
  assert.equal(lastChangeDay(cols, body, now), '2026-12-02');
});

test('상태 줄이 창 시작·관측 공백으로 끊긴 것은 변경이 아니다', () => {
  for (const brk of ['window_start', 'not_observed', 'no_earlier_observation', null]) {
    assert.equal(lastChangeDay(none, { status: { consecutive_break: brk, consecutive_since: '2026-12-04' } }, now), null, String(brk));
  }
});

test('바뀐 적 없으면 null, 형식 밖·미래 날짜는 버린다', () => {
  assert.equal(lastChangeDay(none, {}, now), null);
  assert.equal(lastChangeDay(none, { status: null }, now), null);
  assert.equal(lastChangeDay({ ...none, package_updated_day: '2026-12-09' }, {}, now), null);
  assert.equal(lastChangeDay({ ...none, package_updated_day: 'soon' }, {}, now), null);
  assert.equal(lastChangeDay({ ...none, registry_last_change_day: '2026-12-05T03:00:00Z' }, {}, now), '2026-12-05');
});
