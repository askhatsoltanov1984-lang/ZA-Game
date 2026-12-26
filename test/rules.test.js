import test from 'node:test';
import assert from 'node:assert/strict';
import { DECK, detect, whyNot, legalMoves } from '../public/shared/rules.js';
import { addLoss, stats } from '../public/shared/score.js';

const c = s => s.split(' ').map(x => (x === 'J1' ? 'JOK1' : x === 'J2' ? 'JOK2' : x));
const is = (cards, type, rank) => { const m = detect(c(cards)); assert.equal(m && m.type, type, cards); if (rank) assert.equal(m.rank, rank, cards); };
const beats = (a, b) => whyNot(detect(c(a)), b && detect(c(b))) === null;

test('колода: 54 разные карты', () => { assert.equal(new Set(DECK).size, 54); });

test('комбинации без джокеров', () => {
  is('4s', 'single', 1); is('3s', 'single', 13); is('10s 10h', 'pair', 7); is('7s 7h 7d', 'za', 4); is('7s 7h 7d 7c', 'po', 4);
  is('4s 5h 6d 7c', 'straight', 4); is('4s 5h 6d 7c 8s 9s 10s Js Qs Ks As', 'straight', 11);
  is('4s 4h 5d 5c 6s 6h', 'vangog', 3); is('As Ah 2d 2c 3s 3h', 'vangog', 13);
  for (const bad of ['4s 5s', '4s 5s 6s', '4s 4h 5s', 'Ks As 2s 3s', 'As 2s 3s 4s', '4s 4h 5s 5h', '4s 4h 6d 6c 7s 7h', '4s 4h 4d 4c 5s 5h', '4s 5s 6s 8s']) is(bad, null);
});

test('джокеры', () => {
  is('J1', 'single', 14); is('J1 J2', 'pair', 14); is('5s J1', 'pair', 2); is('5s 5h J1', 'za', 2); is('5s J1 J2', 'za', 2);
  is('5s 5h 5d J1', 'po', 2); is('5s 5h J1 J2', 'po', 2);
  is('4s 5s J1 7s', 'straight', 4); is('4s J1 J2 7s', 'straight', 4); is('4s 5s 6s J1', 'straight', 4);
  is('4s 4h J1 5c 6s 6h', 'vangog', 3);
});

test('джокер на краю стрита у туза встаёт вниз (раньше ход отклонялся)', () => {
  is('Qs Ks As J1', 'straight', 11); is('Ks As J1 J2', 'straight', 11);
  assert.deepEqual(detect(c('Qs Ks As J1')).slots.map(s => s.as || s.id), ['J', 'Qs', 'Ks', 'As']);
});

test('из вариантов ВанГога берётся старший (раньше — младший)', () => { is('5s 5h 6d 6c J1 J2', 'vangog', 4); is('2s 2h 3d 3c J1 J2', 'vangog', 13); });

test('что чем бьётся', () => {
  assert.ok(beats('5s', '4s')); assert.ok(!beats('5s', '5h')); assert.ok(beats('2s', 'As')); assert.ok(beats('3s', '2s')); assert.ok(beats('J1', '3s')); assert.ok(!beats('J1', 'J2'));
  assert.ok(!beats('5s 5h', '4s')); assert.ok(beats('5s 5h', '4s 4h')); assert.ok(beats('J1 J2', '3s 3h'));
  assert.ok(beats('5s 6s 7s 8s', '4s 5h 6h 7h')); assert.ok(!beats('5s 6s 7s 8s 9s', '4s 5h 6h 7h'));
  for (const low of ['3s', '3s 3h', 'Js Qs Ks As']) { assert.ok(beats('4s 4h 4d', low)); assert.ok(beats('4s 4h 4d 4c', low)); }
  assert.ok(beats('5s 5h 5d', '4s 4h 4d')); assert.ok(!beats('4s 4h 4d', '5s 5h 5d')); assert.ok(beats('4s 4h 4d 4c', '3s 3h 3d'));
  assert.ok(beats('5s 5h 5d 5c', '4s 4h 4d 4c')); assert.ok(!beats('3s 3h 3d', '4s 4h 4d 4c'));
  const v = '4s 4h 5d 5c 6s 6h';
  assert.ok(beats(v, null)); assert.ok(!beats(v, '4d')); assert.ok(!beats(v, '4d 4c')); assert.ok(!beats('3s 3h 3d 3c', v)); assert.ok(!beats('3s 3h 3d', v)); assert.ok(beats('5s 5h 6d 6c 7s 7h', v));
});

test('подсказки совпадают с полным перебором', () => {
  // Каждая подмножество руки проверяется правилами; перебор ходов обязан найти те же (тип, ранг, длина).
  let seed = 7; const rnd = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  for (let round = 0; round < 40; round++) {
    const deck = [...DECK].sort(() => rnd(3) - 1), hand = [];
    while (hand.length < 11) { const x = deck.splice(rnd(deck.length), 1)[0]; hand.push(x); }
    if (round % 2 && !hand.includes('JOK1')) hand[0] = 'JOK1';
    if (round % 4 === 3 && !hand.includes('JOK2')) hand[1] = 'JOK2';
    const tables = [null, detect(c('5s')), detect(c('5s 5h')), detect(c('4s 5s 6s 7s')), detect(c('6s 6h 6d')), detect(c('4s 4h 5d 5c 6s 6h'))];
    const all = [];
    for (let mask = 1; mask < 1 << hand.length; mask++) { const m = detect(hand.filter((_, i) => mask >> i & 1)); if (m) all.push(m); }
    for (const table of tables) {
      const key = m => `${m.type}:${m.rank}:${m.length}`;
      const want = new Set(all.filter(m => !whyNot(m, table)).map(key));
      const got = legalMoves(hand, table).map(key);
      assert.equal(got.length, new Set(got).size);
      assert.deepEqual([...new Set(got)].sort(), [...want].sort(), hand.join(' '));
    }
  }
});

test('счёт: три болта закрываются щелбанами, золотая игра — щелбаны сразу', () => {
  let l = [];
  for (let i = 0; i < 3; i++) l = addLoss(l, { playerId: 'a', golden: false, others: 3, game: i });
  assert.deepEqual(stats(l, 'a'), { losses: 3, trios: 1, bolts: 0, golden: 0, flicks: 3 });
  l = addLoss(l, { playerId: 'a', golden: false, others: 3, game: 4 });
  l = addLoss(l, { playerId: 'a', golden: true, others: 4, game: 5 });
  assert.deepEqual(stats(l, 'a'), { losses: 5, trios: 1, bolts: 1, golden: 1, flicks: 7 });
});
