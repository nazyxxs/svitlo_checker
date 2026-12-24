// Запуск: node --test test/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../logic.js';

const HTML = '<p>Графік погодинних відключень на 12.12.2026</p><p>Інформація станом на 21:01 11.12.2026</p>' +
  '<p>Група 1.1. Електроенергії немає з 06:00 до 09:30, з 18:00 до 24:00.</p><p>Група 4.2. Електроенергія є.</p>';

test('parseRaw', () => {
  const d = L.parseRaw(HTML);
  assert.equal(d.date, '12.12.2026');
  assert.equal(d.updated, '21:01 11.12.2026');
  assert.deepEqual(d.groups['1.1'], [['06:00', '09:30'], ['18:00', '24:00']]);
  assert.deepEqual(d.groups['4.2'], []);
  assert.equal(L.parseRaw(''), null);
});

test('stamp and freshest', () => {
  assert.ok(L.stamp('21:01 11.12.2026') > L.stamp('08:41 11.12.2026'));
  assert.ok(L.stamp('00:05 12.12.2026') > L.stamp('23:59 11.12.2026'));
  const a = { date: '11.12.2026', updated: '08:41 11.12.2026', groups: {} };
  const b = { date: '11.12.2026', updated: '18:39 11.12.2026', groups: {} };
  assert.equal(L.freshestByDate([a, b, null])['11.12.2026'], b);
  assert.equal(L.freshestByDate([b, a])['11.12.2026'], b);
});

test('kyiv time', () => {
  const k = L.kyiv(new Date('2026-12-11T22:15:00Z'));
  assert.deepEqual(k, { date: '12.12.2026', min: 15, hm: '00:15' });
  assert.equal(L.kyivTomorrow(new Date('2026-12-11T22:15:00Z')), '13.12.2026');
});

const today = { date: '11.12.2026', groups: { '6.2': [['09:00', '11:00'], ['17:30', '20:00']], '1.1': [['20:00', '24:00']], '4.2': [] } };
const tomorrow = { date: '12.12.2026', groups: { '6.2': [], '1.1': [['00:00', '02:00'], ['10:00', '12:00']], '4.2': [] } };

test('status: off now', () => {
  const s = L.computeStatus(today, tomorrow, '6.2', 18 * 60);
  assert.equal(s.kind, 'off');
  assert.equal(s.when, 'о 20:00');
  assert.equal(s.left, 120);
});
test('status: on, next', () => {
  const s = L.computeStatus(today, tomorrow, '6.2', 12 * 60);
  assert.equal(s.kind, 'on');
  assert.equal(s.when, 'о 17:30');
});
test('status: off across midnight merges', () => {
  const s = L.computeStatus(today, tomorrow, '1.1', 21 * 60);
  assert.equal(s.kind, 'off');
  assert.equal(s.when, 'завтра о 02:00');
  assert.equal(s.uncertain, false);
});
test('status: off until midnight, tomorrow unknown', () => {
  const s = L.computeStatus(today, null, '1.1', 21 * 60);
  assert.equal(s.when, 'опівночі');
  assert.equal(s.uncertain, true);
});
test('status: none / nodata / nogroup', () => {
  assert.deepEqual(L.computeStatus(today, tomorrow, '4.2', 600), { kind: 'on', next: null, tomorrowKnown: true });
  assert.equal(L.computeStatus(null, null, '4.2', 600).kind, 'nodata');
  assert.equal(L.computeStatus(today, null, '', 600).kind, 'nogroup');
});
test('dur', () => {
  assert.equal(L.dur(45), '45 хв');
  assert.equal(L.dur(120), '2 год');
  assert.equal(L.dur(135), '2 год 15 хв');
});

test('group from accounts', () => {
  const acc = [
    { buildingName: '40', chergGpv: '6.2' }, { buildingName: '40', chergGpv: '6.2' },
    { buildingName: '40', chergGpv: 'Не входить' }, { buildingName: '140', chergGpv: '1.1' },
    { buildingName: '40а', chergGpv: '3.1' }
  ];
  assert.deepEqual(L.groupFromAccounts(acc, ' 40 '), { group: '6.2', found: 3, groups: ['6.2'], mixed: false });
  assert.equal(L.groupFromAccounts(acc, '40А').group, '3.1');
  assert.equal(L.groupFromAccounts(acc, '41').group, null);
  assert.equal(L.members({ 'hydra:member': [1] }).length, 1);
  assert.equal(L.members({ member: [1, 2] }).length, 2);
});

test('accidents', () => {
  const addr = { cityId: 268, streetId: 2548, house: '7' };
  const list = [
    { city: { id: 268 }, street: { id: 2548, name: 'С.Петлюри' }, buildingNames: '7', koment: 'Інцидент', dateEvent: '2026-12-11T19:43:45+02:00', datePlanIn: '2026-12-12T00:43:45+02:00' },
    { city: { id: 268 }, street: { id: 2548 }, buildingNames: '1-5, 9' },
    { city: { id: 268 }, street: { id: 2548 }, buildingNames: '3-11' },
    { city: { id: 268 }, street: { id: 999 }, buildingNames: '7' },
    { city: { id: 268 }, street: null, buildingNames: '' },
    { city: '/api/pw_cities/1', street: { id: 2548 }, buildingNames: '' }
  ];
  const m = L.matchAccidents(list, addr);
  assert.deepEqual(m.map(x => x.level), ['house', 'house', 'street', 'city']);
  assert.equal(m[0].reason, 'Інцидент');
  assert.equal(L.isoWhen('2026-12-12T00:43:45+02:00', new Date('2026-12-11T21:00:00Z')), 'завтра о 00:43');
  assert.equal(L.isoWhen('2026-12-11T23:10:00+02:00', new Date('2026-12-11T21:00:00Z')), 'о 23:10');
  assert.equal(L.isoWhen('2026-12-11T23:10:00+02:00', new Date('2026-12-12T08:00:00Z')), 'вчора о 23:10');
});

test('interval across midnight in one line', () => {
  assert.deepEqual(L.span('22:00', '02:00'), [1320, 1560]);
  assert.deepEqual(L.span('18:00', '24:00'), [1080, 1440]);
  const t = { date: '11.12.2026', groups: { '2.1': [['22:00', '02:00']] } };
  const s = L.computeStatus(t, null, '2.1', 23 * 60);
  assert.equal(s.kind, 'off');
  assert.equal(s.when, 'завтра о 02:00');
  assert.equal(s.uncertain, true);
  assert.equal(L.computeStatus(t, null, '2.1', 21 * 60).when, 'о 22:00');
});

test('festive season', async () => {
  const { isFestive } = await import('../festive.js');
  for (const d of ['06.12.2026', '25.12.2026', '01.01.2027', '14.01.2027']) assert.ok(isFestive(d), d);
  for (const d of ['05.12.2026', '15.01.2027', '10.07.2027']) assert.ok(!isFestive(d), d);
});

test('readItem: empty, broken, normal', () => {
  assert.deepEqual(L.readItem({ rawHtml: '', rawMobileHtml: '' }), { day: null, broken: false });
  assert.deepEqual(L.readItem({ rawHtml: '<p>Група перша: 18-20</p>' }), { day: null, broken: true });
  assert.equal(L.readItem({ rawHtml: HTML }).day.date, '12.12.2026');
});

test('applyLive: withdrawn schedule is dropped', () => {
  const noon = new Date('2026-12-24T10:00:00Z'); // 12:00 за Києвом
  const d = (date, updated = '10:00 ' + date) => ({ date, updated, groups: { '6.2': [['18:00', '20:00']] } });
  const t = d('24.12.2026'), n = d('25.12.2026');
  const saved = { '24.12.2026': t, '25.12.2026': n };
  // усе порожнє: старе прибрано
  assert.deepEqual(L.applyLive(saved, null, null, noon), { days: {}, noSchedule: true });
  // сьогодні немає, завтра є
  assert.deepEqual(L.applyLive({}, null, n, noon), { days: { '25.12.2026': n }, noSchedule: true });
  // графік є
  assert.deepEqual(L.applyLive({}, t, null, noon), { days: { '24.12.2026': t }, noSchedule: false });
  // сайт ще показує вчорашній день: це не "графіка немає", збережене лишається
  const old = d('23.12.2026');
  assert.equal(L.applyLive({}, old, null, noon).noSchedule, false);
  assert.equal(L.applyLive({ '24.12.2026': t }, old, null, noon).days['24.12.2026'], t);
  // 00:10 за Києвом: сайт переносить завтра в сьогодні
  const night = new Date('2026-12-23T22:10:00Z');
  assert.deepEqual(L.applyLive({ '24.12.2026': t }, null, null, night), { days: { '24.12.2026': t }, noSchedule: false });
});

test('status: no schedule published', () => {
  assert.equal(L.computeStatus(null, null, '6.2', 600, true).kind, 'noschedule');
  assert.equal(L.computeStatus(null, null, '6.2', 600, false).kind, 'nodata');
  assert.equal(L.computeStatus(null, null, '', 600, true).kind, 'nogroup');
  assert.equal(L.computeStatus(today, null, '6.2', 18 * 60, true).kind, 'off');
});
