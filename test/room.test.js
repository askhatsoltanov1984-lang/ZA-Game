import test from 'node:test';
import assert from 'node:assert/strict';
import { FLICK_MS, Room, TURN_MS } from '../public/shared/room.js';
import { DECK } from '../public/shared/rules.js';
import { advance, headX, newHead, pain } from '../public/shared/flick.js';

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

test('ботов зовут как черепашек-ниндзя', () => {
  const { room, ids } = table(1, 1);
  for (let i = 0; i < 7; i++) room.addBot(ids[0], 0);
  assert.deepEqual(room.seats.slice(1).map(s => s.name), ['Леонардо', 'Донателло', 'Рафаэль', 'Микеланджело', 'Сплинтер', 'Эйприл', 'Кейси']);
});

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
  assert.throws(() => room.over(ids[0], 0), /доиграйте/);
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

test('щелбаны: каждый бьёт один раз от победителя, за проигрыш одна шишка, потом следующая партия', () => {
  const { room, ids } = table(3);
  const finish = now => { deal(room, { p1: ['4s'], p2: ['5s'], p3: ['6s', '7h'] }, 'p1', now); room.play('p1', ['4s'], now); room.play('p2', ['5s'], now); };
  finish(0);
  assert.equal(room.status, 'flicks'); assert.equal(room.game.loser, 'p3');
  assert.throws(() => room.start(ids[0], 1), /щелбаны/);
  for (const bad of [() => room.aim('p2', 1), () => room.aim('p3', 1), () => room.flick('p1', { u: 1, to: 0 }, 1)]) assert.throws(bad);
  room.aim('p1', 2000); assert.ok(room.view('p3', 2000).game.flick.aiming);
  for (const bad of [undefined, {}, { u: NaN, to: 0 }, { u: 1 }, { u: '1', to: 0 }]) assert.throws(() => room.flick('p1', bad, 2500));
  room.pull('p1', .5, .1); room.pull('p2', .5, 0); room.pull('p1', NaN, 0); room.lean('p1', 1, 2500); room.lean('p3', 5, 2500);
  assert.deepEqual(room.takeFx(), [{ from: 'p1', pull: { u: .5, to: .1 } }], 'чужие и кривые движения не проходят');
  room.game.flick.head.sway = Infinity; // стоит ровно
  room.flick('p1', { u: 7, to: 0 }, 3000);
  assert.equal(room.seat('p3').bumps, 0, 'от самого удара шишки нет'); assert.equal(room.game.flick.hits[0].kind, 'bull');
  assert.throws(() => room.flick('p1', { u: 1, to: 0 }, 4000));
  room.aim('p2', 5000); room.flick('p2', { u: .2, to: 0 }, 5060);
  assert.equal(room.status, 'finished'); assert.equal(room.seat('p3').bumps, 1, 'отбили все — одна шишка');
  finish(9000); assert.equal(room.view('p1', 9000).players[2].bumps, 1, 'шишки остались на вторую партию');
  room.tick(9000 + FLICK_MS + 10_000); room.tick(9000 + 2 * (FLICK_MS + 10_000));
  assert.equal(room.status, 'finished', 'кто зевнул, пропускает'); assert.ok(room.game.flick.hits.every(h => h.kind === 'skip'));
  assert.equal(room.seat('p3').bumps, 2, 'никто не попал, но проигрыш считается');
});

test('после партии: каждый бьёт по разу, победитель ходит первым в следующей', () => {
  let without = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const { room, ids } = table(1, seed), n = 3 + seed % 6;
    for (let i = 1; i < n; i++) room.addBot(ids[0], 0);
    room.seat(ids[0]).bot = true; room.humansOnline = () => true;
    let now = 0, winner = null;
    for (let game = 1; game <= 4; game++) {
      if (game === 3) room.toLobby(ids[0], now); // меняли состав — победитель тот же
      room.start(ids[0], now);
      const { turn, hands, log } = room.game;
      if (game === 1) assert.ok(hands[turn].includes('4s')); else { assert.equal(turn, winner); without += !hands[turn].includes('4s'); }
      assert.equal(log[0].p, turn); assert.equal(log[0].won, game > 1);
      while (room.status !== 'finished') { now += room.status === 'flicks' ? 50 : 5_000; room.tick(now); }
      const { places, loser, flick } = room.game;
      assert.deepEqual(flick.hits.map(h => h.by), places.slice(0, -1), 'каждый, кроме проигравшего, ровно один раз'); assert.equal(places.at(-1), loser);
      winner = places[0];
    }
  }
  assert.ok(without > 100, 'победитель начинает и без 4♠');

  const { room, ids } = table(4, 5);
  const play = () => { deal(room, { p1: ['4s'], p2: ['5s'], p3: ['6s', '7h'], p4: ['4c', '4d'] }, 'p1', 0); room.play('p1', ['4s'], 0); room.play('p2', ['5s'], 0); for (let i = 1; room.status !== 'finished'; i++) room.tick(i * 60_000); };
  play(); assert.equal(room.game.places[0], ids[0]);
  const copy = new Room({ random: rng(3), saved: JSON.parse(JSON.stringify(room)) });
  for (const id of ids) copy.setOnline(id, true, 0);
  copy.start(ids[0], 0); assert.equal(copy.game.turn, ids[0], 'и после перезапуска сервера');
  room.toLobby(ids[0], 0); room.leave(ids[0], 0);
  const back = room.join('Игрок0', 0); room.start(room.host().id, 0); assert.equal(room.game.turn, back, 'вышел и вернулся — всё равно он');
});

test('победитель ушёл или началась новая игра: снова начинает 4♠', () => {
  for (const how of ['left', 'reset']) for (let seed = 1; seed < 12; seed++) {
    const { room, ids } = table(4, seed);
    deal(room, { p1: ['4s'], p2: ['4c'], p3: ['5s'], p4: ['6s', '7h'] }, 'p2', 0);
    room.play('p2', ['4c'], 0); room.play('p3', ['5s'], 0); for (let i = 1; room.status !== 'finished'; i++) room.tick(i * 60_000);
    assert.equal(room.game.places[0], 'p2');
    if (how === 'left') { room.toLobby(ids[0], 0); room.leave('p2', 0); } else { room.over(ids[0], 0); room.reset(ids[0], 0); }
    room.start(ids[0], 0); assert.ok(room.game.hands[room.game.turn].includes('4s')); assert.equal(room.game.log[0].won, false);
  }
});

test('бота убирают посреди партии: ждущий сразу садится на его место и берёт карты', () => {
  const { room, ids } = table(2, 3), [host] = ids;
  room.addBot(host, 0); room.addBot(host, 0);
  const [leo, don] = room.seats.filter(s => s.bot).map(s => s.id);
  deal(room, { [ids[0]]: ['4s', '9h'], [ids[1]]: ['5s', '8h'], [leo]: ['6s', '7h', 'Kd'], [don]: ['7s', 'Ah'] }, leo, 0);
  room.play(leo, ['6s'], 0); room.pass(don, 0); room.pass(ids[0], 0); room.pass(ids[1], 0);
  assert.equal(room.game.turn, leo);
  const fresh = room.join('Новый', 0), order = room.game.order.indexOf(leo), { turnNo } = room.game;
  assert.throws(() => room.kick(ids[1], leo, 0), /ведущий/); assert.throws(() => room.kick(host, ids[1], 0), /между партиями/);
  room.kick(host, leo, 1);
  assert.deepEqual(room.game.hands[fresh], ['7h', 'Kd']); assert.equal(room.game.hands[leo], undefined); assert.equal(room.game.order[order], fresh); assert.equal(room.seats[2].id, fresh);
  assert.equal(room.watchers.length, 0); assert.equal(room.game.turn, fresh); assert.ok(room.game.turnNo > turnNo); assert.equal(room.game.deadline, 1 + TURN_MS);
  assert.deepEqual(room.view(fresh, 1).game.hand, ['7h', 'Kd']); assert.equal(room.view(fresh, 1).me.watching, false);
  room.play(fresh, ['Kd'], 2); assert.equal(room.game.table.by, fresh);

  // Никто не ждёт — бот доигрывает; пришёл человек — сразу на его место.
  const cards = room.game.hands[don];
  room.kick(host, don, 3); assert.equal(room.game.hands[don], cards); assert.ok(room.seat(don).left);
  const late = room.join('Поздний', 4); assert.equal(room.game.hands[late], cards); assert.equal(room.seat(don), undefined);
  assert.equal(new Set(room.game.order).size, 4); assert.deepEqual(Object.keys(room.game.hands).sort(), [...room.game.order].sort());
});

test('бота убирают, но никто не ждёт: доигрывает и уходит; меньше трёх не остаётся', () => {
  const { room, ids } = table(3, 4), [host] = ids;
  room.addBot(host, 0); const bot = room.seats[3].id;
  deal(room, { [ids[0]]: ['4s'], [ids[1]]: ['5s'], [ids[2]]: ['6s', '7h'], [bot]: ['7s'] }, ids[0], 0);
  room.kick(host, bot, 0);
  room.play(ids[0], ['4s'], 0); room.play(ids[1], ['5s'], 0); room.pass(ids[2], 0);
  room.tick(5_000); assert.equal(room.game.places[2], bot);
  const late = room.join('Поздний', 5_000); assert.ok(room.watchers.some(w => w.id === late), 'вышедшего бота не заменяют');
  for (let i = 1; room.status !== 'finished'; i++) room.tick(i * 60_000);
  assert.equal(room.game.flick.hits.length, 3);
  room.start(host, 9e6); assert.equal(room.seat(bot), undefined); assert.ok(room.game.order.includes(late)); assert.equal(room.game.order.length, 4);

  const few = table(2, 5); few.room.addBot(few.ids[0], 0); few.room.start(few.ids[0], 0);
  const last = few.room.seats[2].id;
  assert.throws(() => few.room.kick(few.ids[0], last, 0), /не хватит/); assert.ok(!few.room.seat(last).left);
  const third = few.room.join('Третий', 0); few.room.setQueued(third, false, 0);
  assert.throws(() => few.room.kick(few.ids[0], last, 0), /не хватит/);
  few.room.setQueued(third, true, 0); few.room.kick(few.ids[0], last, 0); assert.ok(few.room.game.order.includes(third));
});

test('замена ботов в случайные моменты не теряет карт и не вешает партию', () => {
  for (let seed = 1; seed <= 150; seed++) {
    const { room, ids } = table(1, seed), r = rng(seed * 7), n = 2 + seed % 6;
    for (let i = 0; i < n; i++) room.addBot(ids[0], 0);
    room.start(ids[0], 0); room.setAutopass(ids[0], true, 0);
    let now = 0, cards = 54;
    for (let step = 0; room.status !== 'finished'; step++) {
      assert.ok(step < 20_000, `стол ${seed} завис`);
      if (room.status === 'playing' && !r(9)) room.join(`Гость${step}`, now);
      const bots = room.seats.filter(s => s.bot && !s.left);
      if (bots.length && !r(9)) try { room.kick(ids[0], bots[r(bots.length)].id, now); } catch (e) { assert.match(e.message, /не хватит/); }
      now += room.status === 'flicks' ? 50 : 31_000; room.tick(now);
      const left = Object.values(room.game.hands).flat();
      assert.equal(new Set(left).size, left.length); assert.ok(left.length <= cards); cards = left.length;
      for (const id of room.game.order) assert.ok(room.seat(id), 'у каждого в партии есть место');
    }
    assert.equal(new Set(room.game.places).size, n + 1); assert.equal(room.game.flick.hits.length, n);
  }
});

test('итоги: считают проигрыши, помнят ушедших, новая игра начинается с нуля', () => {
  const { room, ids } = table(4);
  assert.throws(() => room.over(ids[0], 0), /ни одной/);
  const lose = now => {
    deal(room, { p1: ['4s'], p2: ['5s'], p3: ['6s', '7h'], p4: ['4c'] }, 'p1', now);
    if (!room.seat('p4')) room.game.hands = { p1: ['4s'], p2: ['5s'], p3: ['6s', '7h'] };
    room.play('p1', ['4s'], now); room.play('p2', ['5s'], now);
    for (let i = 1; room.status !== 'finished'; i++) room.tick(now + i * 60_000);
  };
  lose(0);
  const first = room.game.loser;
  assert.equal(room.seat(first).bumps, 1);
  assert.throws(() => room.over(ids[1], 1), /ведущий/);
  room.over(ids[0], 1);
  const view = room.view(ids[1], 1);
  assert.equal(view.status, 'over'); assert.equal(view.results.length, 4); assert.equal(view.results.at(-1).id, first); assert.equal(view.results.at(-1).bumps, 1);
  room.toLobby(ids[0], 2); assert.equal(room.seat(first).bumps, 1, 'играть дальше — шишки на месте');

  const { name } = room.seat(first); room.leave(first, 3);
  room.over(ids[0], 3); assert.equal(room.view(ids[0], 3).results.find(p => p.name === name).bumps, 1, 'ушедший в итогах есть'); room.toLobby(ids[0], 3);
  const again = room.join(name.toUpperCase(), 4);
  assert.equal(room.seat(again).bumps, 1, 'вышел и вернулся — шишка при нём'); assert.equal(room.results().length, 4, 'и он в итогах один');

  assert.throws(() => room.reset(ids[0], 5), /завершите/);
  room.over(ids[0], 5); assert.throws(() => room.reset(ids[1], 5), /ведущий/); room.reset(ids[0], 5);
  assert.equal(room.status, 'lobby'); assert.equal(room.gameNo, 0); assert.ok(room.seats.every(s => !s.bumps)); assert.deepEqual(room.results(), []);
});

test('уклонение: вовремя спасает, рано или в прицел — нет', () => {
  const hit = (leanAt, backAt, to = 0, u = .9) => {
    const { room } = table(3);
    deal(room, { p1: ['4s'], p2: ['5s'], p3: ['6s', '7h'] }, 'p1', 0); room.play('p1', ['4s'], 0); room.play('p2', ['5s'], 0);
    room.game.flick.head.sway = Infinity; room.aim('p1', 1000);
    if (leanAt) room.lean('p3', 1, leanAt);
    if (backAt) room.lean('p3', 0, backAt);
    room.flick('p1', { u, to }, 3000);
    return room.game.flick.hits[0].kind;
  };
  assert.equal(hit(), 'bull');
  assert.equal(hit(2800), 'miss', 'ушёл вовремя');
  assert.equal(hit(2990), 'bull', 'поздно');
  assert.equal(hit(2400, 2600), 'bull', 'рано вернулся');
  assert.equal(hit(1500), 'bull', 'держал слишком долго, шея устала');
  assert.equal(hit(2800, 0, 1), 'bull', 'угадали сторону');
  assert.equal(hit(2900), 'graze');
});

test('шея устаёт и отдыхает, голова не выходит за пределы', () => {
  const h = newHead(1500); h.dir = -1; let leaning = 0;
  for (let t = 0; t < 20_000; t += 16) { advance(h, 16); leaning += Math.abs(headX(h)) > .5; assert.ok(Math.abs(headX(h)) <= 1 && h.breath >= 0 && h.breath <= 1); }
  assert.ok(leaning * 16 / 20_000 > .2 && leaning * 16 / 20_000 < .5, 'держать наклон можно меньше половины времени');
});

test('боты бьют и уворачиваются: попадают часто, но не всегда, живому можно спастись', () => {
  const rate = dodge => {
    let hits = 0, all = 0;
    for (let seed = 1; seed < 50; seed++) {
      const { room, ids } = table(1, seed), r = rng(seed);
      for (let i = 0; i < 3; i++) room.addBot(ids[0], 0);
      room.start(ids[0], 0); let now = 0;
      while (room.status !== 'finished') {
        now += 50; room.tick(now);
        const { flick, loser } = room.game;
        if (!dodge || room.status !== 'flicks' || loser !== ids[0] || !flick.plan) continue;
        const tell = flick.aimAt + flick.plan.end - 430; // заметил рывок и через четверть секунды наклонился
        room.lean(loser, dodge === 'sharp' ? Number(now > tell + 250) : flick.pull.u > .7 ? (r(18) ? flick.head.dir : r(3) - 1) : 0, now);
      }
      const { flick, loser } = room.game;
      assert.equal(flick.hits.length, 3); assert.ok(!flick.hits.some(h => h.by === loser));
      for (const h of flick.hits) if (h.by !== ids[0] && (loser === ids[0]) === (dodge !== null)) { all++; hits += pain(h.kind) > 0; }
    }
    return hits / all;
  };
  const bots = rate(null), still = rate(false), moving = rate('random'), sharp = rate('sharp');
  assert.ok(bots > .3 && bots < .85, `бот по боту ${bots}`); assert.ok(still > .9, `по неподвижному ${still}`); assert.ok(moving < .85 && sharp < .45 && sharp < moving, `по увёртливому ${moving}, ${sharp}`);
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
  while (room.status !== 'finished') { now += 31_000; room.tick(now); }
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
  room.leave(ids[3], 2);
  assert.equal(room.status, 'flicks', 'сбежать от щелбанов нельзя');
  for (let i = 1; i <= 3; i++) room.tick(i * 60_000);
  assert.equal(room.status, 'finished');
  assert.ok(room.view(ids[0], 2).players.some(p => p.id === ids[3]));
  room.start(ids[0], 200_000);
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
      switch (r(19)) {
        case 0: quiet(() => people.push(room.join('Г', now))); break;
        case 1: if (people.length > 1) { room.leave(id, now); people = people.filter(p => p !== id); } break;
        case 2: case 3: room.setOnline(id, false, now); break;
        case 4: case 5: case 6: room.setOnline(id, true, now); break;
        case 7: quiet(() => room.start(id, now)); break;
        case 8: quiet(() => room.toLobby(id, now)); break;
        case 9: quiet(() => room.addBot(id, now)); break;
        case 10: room.setAutopass(id, r(2), now); break;
        case 11: room.setQueued(id, r(2), now); break;
        case 13: quiet(() => room.aim(id, now)); break;
        case 14: quiet(() => room.flick(id, { u: r(120) / 100, to: r(3) - 1, slip: !r(5) }, now)); break;
        case 16: quiet(() => room.over(id, now)); break;
        case 17: quiet(() => room.reset(id, now)); break;
        case 15: room.lean(id, r(3) - 1, now); room.pull(id, r(100) / 100, r(3) - 1); break;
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
        else if (room.status === 'flicks') assert.ok(room.seat(room.game.flick.queue[0]) && room.game.flick.queue.length + room.game.flick.hits.length === order.length - 1, at);
        else assert.equal(places.length, order.length, at);
        games = Math.max(games, room.gameNo);
      }
      for (const p of people) if (room.person(p)) room.view(p, now);
    }
  }
});
