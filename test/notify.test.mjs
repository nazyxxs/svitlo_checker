// Запуск: node --test test/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { scheduleEvents, scheduleMessage, dueReminders, accidentMessages } from '../worker/notify.js';
import { encrypt, okEndpoint } from '../worker/push.js';

const day = (date, groups) => ({ date, updated: '10:00 ' + date, groups });

test('new tomorrow schedule -> one event per group', () => {
  const cur = day('13.12.2026', { '1.1': [['14:30', '18:00']], '1.2': [] });
  const ev = scheduleEvents(null, cur, 'tomorrow');
  assert.equal(ev.length, 2);
  const m = scheduleMessage(ev[0]);
  assert.equal(m.pref, 'tomorrow');
  assert.equal(m.msg.title, 'Графік на завтра, група 1.1');
  assert.equal(m.msg.body, 'Завтра, 13.12 без світла: 14:30-18:00');
  assert.equal(scheduleMessage(ev[1]).msg.body, 'Завтра, 13.12 відключень немає');
});

test('changed today -> only changed groups', () => {
  const prev = day('12.12.2026', { '1.1': [['18:00', '20:00']], '2.1': [] });
  const cur = day('12.12.2026', { '1.1': [['18:00', '21:00']], '2.1': [] });
  const ev = scheduleEvents(prev, cur, 'today');
  assert.deepEqual(ev.map(e => e.group), ['1.1']);
  const m = scheduleMessage(ev[0]);
  assert.equal(m.pref, 'change');
  assert.equal(m.msg.title, 'Графік змінено, група 1.1');
  assert.equal(m.msg.body, 'Сьогодні без світла: 18:00-21:00');
  assert.deepEqual(scheduleEvents(prev, prev, 'today'), []);
});

test('reminders', () => {
  const today = day('12.12.2026', { '1.1': [['18:00', '20:00']] });
  const tomorrow = day('13.12.2026', { '1.1': [['00:00', '01:00']] });
  assert.deepEqual(dueReminders(today, null, '1.1', 17 * 60, 30, '13.12.2026'), []);
  const r = dueReminders(today, null, '1.1', 17 * 60 + 35, 30, '13.12.2026');
  assert.equal(r.length, 1);
  assert.equal(r[0].key, '12.12.2026@18:00');
  assert.equal(r[0].msg.title, 'Через 25 хв вимкнуть світло');
  assert.equal(r[0].msg.body, 'Група 1.1: відключення 18:00-20:00');
  // уже почалось - не нагадуємо
  assert.deepEqual(dueReminders(today, null, '1.1', 18 * 60 + 1, 30, '13.12.2026'), []);
  // відключення після півночі: той самий ключ, що й завтра
  const t2 = day('12.12.2026', { '1.1': [] });
  const n = dueReminders(t2, tomorrow, '1.1', 23 * 60 + 50, 30, '13.12.2026');
  assert.equal(n[0].key, '13.12.2026@00:00');
  assert.equal(n[0].msg.body, 'Група 1.1: відключення 00:00-01:00');
});

test('accident messages only for own house', () => {
  const list = [
    { id: 5, city: { id: 1 }, street: { id: 2, name: 'Шевченка' }, buildingNames: '7, 9', koment: 'Пошкодження кабелю', datePlanIn: '2026-12-12T18:30:00+02:00' },
    { id: 6, city: { id: 1 }, street: { id: 2, name: 'Шевченка' }, buildingNames: '11' }
  ];
  const m = accidentMessages(list, { cityId: 1, streetId: 2, house: '9' }, new Date('2026-12-12T10:00:00Z'));
  assert.equal(m.length, 1);
  assert.equal(m[0].key, '12.12.2026:2|7, 9|Пошкодження кабелю');
  assert.equal(m[0].msg.body, 'Шевченка, буд. 7, 9. Орієнтовно відновлять о 18:30. Причина: Пошкодження кабелю');
});

test('push endpoint whitelist and encryption size', async () => {
  assert.ok(okEndpoint('https://fcm.googleapis.com/fcm/send/abc'));
  assert.ok(okEndpoint('https://web.push.apple.com/QW'));
  assert.ok(!okEndpoint('https://evil.example/fcm.googleapis.com'));
  assert.ok(!okEndpoint('http://fcm.googleapis.com/x'));
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const pub = Buffer.from(await crypto.subtle.exportKey('raw', ua.publicKey)).toString('base64url');
  const body = await encrypt('hi', pub, Buffer.alloc(16, 1).toString('base64url'));
  assert.equal(body.length, 16 + 4 + 1 + 65 + 2 + 1 + 16);
});

test('ГПВ is a scheduled outage, not an accident', async () => {
  const L = await import('../logic.js');
  assert.ok(L.isPlanned('Застосування ГПВ'));
  assert.ok(L.isPlanned('Застосування ГАВ'));
  assert.ok(!L.isPlanned('Пошкодження кабелю'));
  assert.ok(!L.isPlanned('вул. Гаврилюка'));
  const list = [{ id: 1, city: { id: 1 }, street: { id: 2, name: 'Грінченка' }, buildingNames: '', koment: 'Застосування ГПВ' }];
  assert.equal(L.matchAccidents(list, { cityId: 1, streetId: 2, house: '9' })[0].planned, true);
  assert.deepEqual(accidentMessages(list, { cityId: 1, streetId: 2, house: '9' }), []);
  // той самий запис з новим id - той самий ключ, повторного сповіщення не буде
  const a = [{ id: 7, city: { id: 1 }, street: { id: 2 }, buildingNames: '9', koment: 'Інцидент' }];
  const b = [{ ...a[0], id: 8 }];
  const now = new Date('2026-12-12T10:00:00Z');
  assert.equal(accidentMessages(a, { cityId: 1, streetId: 2, house: '9' }, now)[0].key, accidentMessages(b, { cityId: 1, streetId: 2, house: '9' }, now)[0].key);
});
