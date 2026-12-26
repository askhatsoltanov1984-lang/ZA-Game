import test from 'node:test';
import assert from 'node:assert/strict';
import { Room, TURN_MS } from '../public/shared/room.js';
import { DECK } from '../public/shared/rules.js';

function rng(seed) { return n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed / 2 ** 32 * n); }; }
function table(n, seed = 1) {
  const room = new Room({ code: 'ZA-TEST', random: rng(seed), now: 0 });
  const ids = Array.from({ length: n }, (_, i) => room.join(`Игрок${i}`, 0));
  return { room, ids };
}
function deal(room, hands, turn, now = 0) {
  room.start(room.host().id, now);
  room.game.hands = hands; room.game.turn = turn; room.startClock(now);
}

test('раздача: все 54 карты, ходит владелец 4♠, лишние карты не всегда у одного', () => {
  const extra = new Set();
  for (let seed = 1; seed < 40; seed++) for (const n of [3, 4, 5, 8]) {
    const { room, ids } = table(n, seed);
    room.start(ids[0], 0);
    const all = Object.values(room.game.hands).flat();
    assert.deepEqual([...all].sort(), [...DECK].sort());
    assert.ok(room.game.hands[room.game.turn].includes('4s'));
    const sizes = ids.map(id => room.game.hands[id].length);
    assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1);
    if (n === 4) sizes.forEach((s, i) => s === 14 && extra.add(i));
  }
  assert.equal(extra.size, 4);
});

test('роли: начать может только ведущий и только втроём', () => {
  const { room, ids } = table(2);
  assert.throws(() => room.start(ids[0], 0), /минимум/);
  const third = room.join('Игрок0', 0);
  assert.equal(room.seat(third).name, 'Игрок0 2');
  assert.throws(() => room.start(ids[1], 0), /ведущий/);
  room.start(ids[0], 0);
  assert.throws(() => room.setGolden(ids[0], true, 0), /между партиями/);
});

test('чужой, повторный и устаревший ход не меняют партию', () => {
  const { room, ids } = table(3);
  deal(room, { p1: ['4s', '9h'], p2: ['5s', '8h'], p3: ['6s', '7h'] }, 'p1');
  const before = JSON.stringify(room);
  for (const bad of [() => room.play(ids[1], ['5s'], 1), () => room.play(ids[0], ['5s'], 1), () => room.play(ids[0], ['4s', '4s'], 1), () => room.play(ids[0], 'x', 1), () => room.play(ids[0], ['4s', '9h'], 1), () => room.pass(ids[0], 1), () => room.play(ids[0], ['4s'], 1, 99)]) assert.throws(bad);
  assert.equal(JSON.stringify(room), before);
});

test('круг: спасовавший может вернуться, все спасовали — ходит автор', () => {
  const { room } = table(3);
  deal(room, { p1: ['4s', 'Kh', '9c'], p2: ['5s', '8h'], p3: ['6s', '7h', 'As'] }, 'p1');
  room.play('p1', ['4s'], 1); room.pass('p2', 1); room.play('p3', ['7h'], 1); room.pass('p1', 1);
  room.play('p2', ['8h'], 1);
  room.pass('p3', 1); assert.ok(room.game.table);
  room.pass('p1', 1);
  assert.equal(room.game.table, null); assert.equal(room.game.turn, 'p2');
});

test('автор вышел последней картой: отвечают оба, круг начинает следующий за ним', () => {
  const { room } = table(4);
  deal(room, { p1: ['Ks'], p2: ['5s', '8h'], p3: ['6s', '7h'], p4: ['4c', '4d'] }, 'p1');
  room.play('p1', ['Ks'], 1);
  assert.deepEqual(room.game.places, ['p1']);
  room.pass('p2', 1); room.pass('p3', 1); assert.ok(room.game.table, 'p4 ещё не ответил');
  room.pass('p4', 1);
  assert.equal(room.game.table, null); assert.equal(room.game.turn, 'p2');
});

test('последний оставшийся получает болт; третий — щелбаны', () => {
  const { room, ids } = table(3);
  for (let i = 1; i <= 3; i++) {
    deal(room, { p1: ['4s'], p2: ['5s'], p3: ['6s', '7h'] }, 'p1');
    room.play('p1', ['4s'], 1); room.play('p2', ['5s'], 1);
    assert.equal(room.status, 'finished'); assert.deepEqual(room.game.places, ['p1', 'p2', 'p3']);
    assert.equal(room.game.result.flicks, i === 3 ? 2 : 0);
  }
  room.setGolden(ids[0], true, 1);
  deal(room, { p1: ['4s'], p2: ['5s'], p3: ['6s', '7h'] }, 'p1');
  room.play('p1', ['4s'], 1); room.play('p2', ['5s'], 1);
  assert.equal(room.game.result.flicks, 2);
  assert.equal(room.view('p1', 1).players[2].flicks, 4);
});

test('время вышло: пас, а начинающий круг ходит младшей — партия не встаёт', () => {
  const { room } = table(3);
  deal(room, { p1: ['4s', '9h'], p2: ['5s', '8h'], p3: ['6s', '7h'] }, 'p1', 0);
  assert.equal(room.tick(TURN_MS - 1), false);
  assert.equal(room.tick(TURN_MS), true);
  assert.equal(room.game.table.label, '4'); assert.equal(room.game.turn, 'p2');
  room.tick(TURN_MS * 2);
  assert.equal(room.game.turn, 'p3'); assert.ok(room.game.table);
});

test('один отключился — остальные играют; вернулся — карты на месте; нет никого — партия ждёт', () => {
  const { room } = table(3);
  deal(room, { p1: ['4s', '9h'], p2: ['5s', '8h'], p3: ['6s', '7h'] }, 'p1', 0);
  room.setOnline('p2', false, 0);
  room.play('p1', ['4s'], 1);
  room.tick(1 + TURN_MS);
  assert.equal(room.game.turn, 'p3');
  room.setOnline('p2', true, 40_000);
  assert.deepEqual(room.view('p2', 40_000).game.hand, ['5s', '8h']);
  for (const id of ['p1', 'p2', 'p3']) room.setOnline(id, false, 40_000);
  const turn = room.game.turnNo;
  for (let t = 40_000; t < 9_000_000; t += 60_000) room.tick(t);
  assert.equal(room.game.turnNo, turn);
  room.setOnline('p3', true, 9_000_000); room.tick(9_000_001);
  assert.ok(room.game.deadline > 9_000_001);
});

test('ушедший посреди партии не ломает её, права ведущего переходят', () => {
  const { room, ids } = table(4, 5);
  room.start(ids[0], 0); room.leave(ids[0], 0);
  assert.equal(room.host().id, ids[1]);
  let now = 0;
  while (room.status === 'playing') { now += 31_000; room.tick(now); }
  assert.equal(room.game.places.length, 4);
  room.toLobby(ids[1], now);
  assert.equal(room.seats.length, 3);
});

test('пришедший во время партии садится в следующую', () => {
  const { room, ids } = table(3);
  room.start(ids[0], 0);
  const late = room.join('Поздний', 0);
  const view = room.view(late, 0);
  assert.ok(view.me.watching && view.me.queued); assert.deepEqual(view.game.hand, []);
  room.status = 'finished'; room.toLobby(ids[0], 0);
  assert.ok(room.seat(late));
});

test('чужие карты и точное число карт не утекают', () => {
  const { room, ids } = table(3);
  room.start(ids[0], 0);
  const text = JSON.stringify(room.view(ids[0], 0));
  for (const card of room.game.hands[ids[1]]) assert.ok(!text.includes(`"${card}"`));
  assert.equal(room.view(ids[0], 0).players[1].backs, 10);
});

test('сохранение и восстановление', () => {
  const { room, ids } = table(3);
  room.start(ids[0], 0);
  const copy = new Room({ random: rng(2), saved: JSON.parse(JSON.stringify(room)) });
  assert.deepEqual(copy.game.hands, room.game.hands);
  assert.equal(copy.tick(1e9), false);
  copy.setOnline(ids[1], true, 1e9);
  assert.ok(copy.tick(1e9 + 1));
});

test('500 партий ботов на 3–8 мест доходят до конца, карты не теряются', () => {
  const lengths = [];
  for (let seed = 1; seed <= 500; seed++) {
    const { room, ids } = table(1, seed);
    const n = 3 + seed % 6;
    for (let i = 1; i < n; i++) room.addBot(ids[0], 0);
    room.start(ids[0], 0);
    let now = 0, turns = 0;
    room.seat(ids[0]).bot = true; room.humansOnline = () => true;
    while (room.status === 'playing') {
      now += 5_000; assert.ok(room.tick(now) || true);
      if (++turns > 3000) assert.fail(`партия ${seed} не закончилась`);
      assert.ok(Object.values(room.game.hands).flat().length <= 54);
    }
    assert.equal(new Set(room.game.places).size, n);
    lengths.push(turns);
  }
  console.log('ходов в среднем:', Math.round(lengths.reduce((a, b) => a + b) / lengths.length), 'макс:', Math.max(...lengths));
});

test('ведущий не вернулся после перезапуска — права у первого пришедшего, а вернулся — снова у него', () => {
  const { room, ids } = table(3);
  room.start(ids[0], 0);
  const copy = new Room({ random: rng(2), saved: JSON.parse(JSON.stringify(room)) });
  copy.setOnline(ids[1], true, 10);
  assert.equal(copy.host().id, ids[1]);
  copy.setOnline(ids[0], true, 20);
  assert.equal(copy.host().id, ids[0]);
  assert.equal(copy.seats.filter(s => s.host).length, 1);
});

test('ведущий вышел, пока остальные были без связи: стол не остаётся без хозяина', () => {
  const { room, ids } = table(3);
  room.start(ids[0], 0);
  room.setOnline(ids[1], false, 1); room.setOnline(ids[2], false, 1);
  room.leave(ids[0], 2);
  room.setOnline(ids[2], true, 3);
  assert.equal(room.host().id, ids[2]);
});

test('вышел сразу после партии: имя в итогах остаётся, место освобождается к следующей', () => {
  const { room, ids } = table(4);
  deal(room, { [ids[0]]: ['4s'], [ids[1]]: ['5s'], [ids[2]]: ['6s'], [ids[3]]: ['7s', '8s'] }, ids[0]);
  room.play(ids[0], ['4s'], 1); room.play(ids[1], ['5s'], 1); room.play(ids[2], ['6s'], 1);
  assert.equal(room.status, 'finished');
  room.leave(ids[3], 2);
  assert.ok(room.view(ids[0], 2).players.some(p => p.id === ids[3]));
  room.start(ids[0], 3);
  assert.deepEqual(room.game.order, ids.slice(0, 3));
});

test('хаос: входы, выходы, обрывы и перезапуски в случайном порядке не ломают стол', () => {
  for (let seed = 1; seed <= 150; seed++) {
    const r = rng(seed * 7919);
    let now = 0, room = new Room({ code: 'ZA-TEST', random: r, now }), games = 0;
    let people = [room.join('А', 0), room.join('Б', 0), room.join('В', 0)];
    for (let step = 0; step < 400; step++) {
      now += r(4000);
      const id = people[r(people.length)], quiet = f => { try { f(); } catch (e) { if (e.constructor.name !== 'GameError') throw e; } };
      switch (r(14)) {
        case 0: quiet(() => people.push(room.join('Г', now))); break;
        case 1: if (people.length > 1) { room.leave(id, now); people = people.filter(p => p !== id); } break;
        case 2: case 3: room.setOnline(id, false, now); break;
        case 4: case 5: case 6: room.setOnline(id, true, now); break;
        case 7: quiet(() => room.start(id, now)); break;
        case 8: quiet(() => room.toLobby(id, now)); break;
        case 9: quiet(() => room.addBot(id, now)); break;
        case 10: room.setAutopass(id, r(2), now); break;
        case 11: room.setQueued(id, r(2), now); break;
        case 12: if (!r(8)) { room = new Room({ random: r, saved: JSON.parse(JSON.stringify(room)) }); people = people.filter(p => room.seat(p)); if (!people.length) step = 1e9; } break;
        default: for (let i = 0; i < 60; i++) { now += 1000; room.tick(now); }
      }
      if (step >= 1e9) break;
      const at = `seed ${seed}, шаг ${step}`, here = room.seats.filter(s => !s.bot && !s.left && s.online);
      assert.ok(room.seats.filter(s => s.host).length <= 1, at);
      if (here.length) assert.ok(room.host() && room.host().online && !room.host().left, 'нет ведущего: ' + at);
      if (room.game) {
        const { order, places, turn, hands } = room.game;
        if (room.status === 'playing') assert.ok(order.includes(turn) && !places.includes(turn) && hands[turn].length, at);
        else assert.equal(places.length, order.length, at);
        games = Math.max(games, room.gameNo);
      }
      for (const p of people) if (room.person(p)) room.view(p, now);
    }
  }
});
