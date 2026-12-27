import { DECK, detect, sortCards, whyNot } from './rules.js';
import { chooseMove } from './bot.js';
import { MAX_HOLD, advance, botPlan, headX, newHead, planAt, strike } from './flick.js';

export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 8;
export const MAX_WATCHERS = 32;
export const TURN_MS = 30_000;
const AWAY_MS = 6_000;      // ход того, кто уже пропускал ходы или без связи
const LEFT_MS = 1_200;      // ход за того, кто совсем ушёл
const AUTOPASS_MS = 700;
export const FLICK_MS = 12_000; // за это время нужно начать натягивать щелбан
const MAX_AIM = 1.25;       // дальше вбок не прицелиться
const BOT_LAG = 200;
const SHOW_MS = 1_900;      // показать карты или предыдущий удар
const SHOWN_BACKS = 10;     // точное число карт соперника не раскрываем
const BOT_NAMES = ['Леонардо', 'Донателло', 'Рафаэль', 'Микеланджело', 'Сплинтер', 'Эйприл', 'Кейси']; // черепашки-ниндзя и их друзья

export class GameError extends Error {}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const fail = message => { throw new GameError(message); };

const sameName = (a, b) => a.toLocaleLowerCase('ru') === b.toLocaleLowerCase('ru');

export function cleanName(name) {
  const text = typeof name === 'string' ? name.replace(/[\p{C}\s]+/gu, ' ').trim() : '';
  if (!text) fail('Введите имя');
  return [...text].slice(0, 20).join('');
}

/**
 * Один стол. Не знает ни о сети, ни о диске: время приходит в tick(now), случайность — в random(n).
 * Все методы либо меняют состояние целиком, либо бросают GameError, ничего не изменив.
 */
export class Room {
  constructor({ code, random, now = Date.now(), saved }) {
    this.random = random;
    this.code = code;
    this.seats = [];      // {id, name, bot, host, online, left, autopass, misses, bumps, games}; bumps — сколько раз проиграл
    this.watchers = [];   // {id, name, online, queued}
    this.gone = [];       // {name, id, bumps, games} — ушли, но в итогах остаются
    this.status = 'lobby'; // → playing → flicks → finished → … → over (итоги)
    this.game = null;
    this.gameNo = 0;
    this.winner = null;   // вышел первым в прошлой партии — начинает следующую
    this.nextId = 1;
    this.rev = 0;
    this.touched = now;
    this.fx = [];
    if (saved) {
      Object.assign(this, saved);
      for (const s of this.seats) s.online = Boolean(s.bot);
      this.watchers = [];
      if (this.game) this.game.deadline = null;
    }
  }

  toJSON() {
    const { random, watchers, fx, ...state } = this;
    return state;
  }

  // ── Кто за столом ──

  person(id) { return this.seats.find(s => s.id === id) || this.watchers.find(w => w.id === id); }
  seat(id) { return this.seats.find(s => s.id === id); }
  host() { return this.seats.find(s => s.host); }
  humansOnline() { return this.seats.some(s => !s.bot && !s.left && s.online); }

  change(now) { this.rev++; this.touched = now; }
  needHost(id) { if (!this.seat(id)?.host) fail('Это может только ведущий стола'); }

  uniqueName(name) {
    const taken = new Set([...this.seats, ...this.watchers].map(p => p.name.toLocaleLowerCase('ru')));
    if (!taken.has(name.toLocaleLowerCase('ru'))) return name;
    for (let i = 2; ; i++) if (!taken.has(`${name} ${i}`.toLocaleLowerCase('ru'))) return `${name} ${i}`;
  }

  addSeat(person) {
    const seat = { host: false, bot: false, online: true, left: false, autopass: false, misses: 0, bumps: 0, games: 0, ...person };
    const past = this.gone.find(g => sameName(g.name, seat.name)); // вышел и вернулся — шишки при нём
    if (past && past.id === this.winner) this.winner = seat.id;
    if (past) { seat.bumps = past.bumps; seat.games = past.games; this.gone = this.gone.filter(g => g !== past); }
    this.seats.push(seat);
    this.passHostOn();
  }

  /** Освободить места. Кто успел сыграть, остаётся в итогах. */
  drop(test) {
    for (const s of this.seats) if (test(s) && s.games) this.gone.push({ id: s.id, name: s.name, bumps: s.bumps, games: s.games });
    this.seats = this.seats.filter(s => !test(s));
  }

  /** Сесть за стол; если партия уже идёт или мест нет — стать зрителем в очереди. */
  join(name, now) {
    name = this.uniqueName(cleanName(name));
    const id = `p${this.nextId}`;
    if (this.status === 'lobby' && this.seats.length < MAX_PLAYERS) {
      this.addSeat({ id, name });
    } else {
      if (this.watchers.length >= MAX_WATCHERS) this.watchers = this.watchers.filter(w => w.online);
      if (this.watchers.length >= MAX_WATCHERS) fail('Зрителей слишком много');
      this.watchers.push({ id, name, online: true, queued: true });
      this.fillIn(now);
    }
    this.nextId++;
    this.change(now);
    return id;
  }

  addBot(byId, now) {
    this.needHost(byId);
    if (this.status !== 'lobby') fail('Бота можно посадить между партиями');
    if (this.seats.length >= MAX_PLAYERS) fail('За столом нет мест');
    const used = new Set(this.seats.map(s => s.name));
    const name = this.uniqueName(BOT_NAMES.find(n => !used.has(n)) || 'Бот');
    this.addSeat({ id: `p${this.nextId++}`, name, bot: true });
    this.change(now);
  }

  kick(byId, id, now) {
    this.needHost(byId);
    const seat = this.seat(id);
    if (byId === id || !seat) fail('Этого игрока убрать нельзя');
    if (this.status === 'lobby') this.drop(s => s === seat);
    else {
      if (!seat.bot || !this.game) fail('Убрать игрока можно между партиями');
      if (seat.left) return;
      const staying = this.seats.filter(s => s.online && !s.left).length - 1 + this.watchers.filter(w => w.online && w.queued).length;
      if (staying < MIN_PLAYERS) fail(`Без бота не хватит игроков: нужно минимум ${MIN_PLAYERS}`);
      seat.left = true; // доиграет партию и уйдёт, если его место не займут раньше
      this.fillIn(now);
    }
    this.change(now);
  }

  /** Кто ждёт места, сразу садится вместо уходящего бота и играет его картами. */
  fillIn(now) {
    if (this.status !== 'playing') return;
    const { game } = this;
    for (const bot of this.seats.filter(s => s.bot && s.left && !game.places.includes(s.id))) {
      const person = this.watchers.find(w => w.online && w.queued);
      if (!person) return;
      const { id, name } = person, at = this.seats.indexOf(bot);
      this.watchers = this.watchers.filter(w => w !== person);
      this.drop(s => s === bot);
      this.addSeat({ id, name });
      this.seats.splice(at, 0, this.seats.pop());
      game.order = game.order.map(p => (p === bot.id ? id : p));
      game.hands[id] = game.hands[bot.id];
      delete game.hands[bot.id];
      if (game.table?.by === bot.id) game.table.by = id;
      game.log = game.log.map(e => (e.p === bot.id ? { ...e, name: bot.name } : e));
      this.say({ t: 'sub', p: id, bot: bot.name });
      if (game.turn === bot.id) this.nextTurn(id, now);
    }
  }

  setOnline(id, online, now) {
    const person = this.person(id);
    if (!person || person.online === online) return;
    person.online = online;
    if (online) {
      person.misses = 0;
      if (person.owner && !person.host) { // связь моргнула — стол снова его
        const host = this.host();
        if (host) host.host = false;
        person.host = true;
      }
      this.passHostOn(); // ведущий мог пропасть, когда передать права было некому
      if (this.isTurnOf(id)) this.startClock(now);
    } else {
      this.passHostOn();
    }
    this.change(now);
  }

  /** Ведущий без связи не должен запирать стол: права переходят к тому, кто на месте. */
  passHostOn() {
    const host = this.host();
    if (host && host.online && !host.left) return;
    const next = this.seats.find(s => !s.bot && !s.left && s.online);
    if (!next) return;
    if (host) host.host = false;
    next.host = true;
    if (!host || host.left) { if (host) host.owner = false; next.owner = true; }
  }

  leave(id, now) {
    const seat = this.seat(id);
    if (!seat) this.watchers = this.watchers.filter(w => w.id !== id);
    else if (!this.game) this.drop(s => s.id === id);
    else {
      // Карты доиграет бот, а голова проигравшего останется под щелбаны. Место освободит toLobby.
      seat.left = true;
      seat.online = false;
      if (this.isTurnOf(id)) this.startClock(now);
    }
    this.passHostOn();
    this.change(now);
  }

  setQueued(id, queued, now) {
    const watcher = this.watchers.find(w => w.id === id);
    if (!watcher) return;
    watcher.queued = Boolean(queued);
    this.seatQueue();
    this.fillIn(now);
    this.change(now);
  }

  seatQueue() {
    if (this.status !== 'lobby') return;
    for (const w of [...this.watchers]) {
      if (!w.queued || this.seats.length >= MAX_PLAYERS) continue;
      this.watchers = this.watchers.filter(x => x !== w);
      this.addSeat({ id: w.id, name: w.name });
    }
  }

  // ── Итоги ──

  /** Завершить игру: все видят, у кого сколько шишек. */
  over(byId, now) {
    this.needHost(byId);
    if (this.status !== 'finished' && this.status !== 'lobby') fail('Сначала доиграйте партию');
    if (!this.gameNo) fail('Ещё не сыграли ни одной партии');
    this.status = 'over';
    this.game = null;
    this.change(now);
  }

  /** Новая игра за тем же столом, все лбы чистые. */
  reset(byId, now) {
    this.needHost(byId);
    if (this.status !== 'over') fail('Сначала завершите игру');
    this.toLobby(byId, now);
    for (const s of this.seats) { s.bumps = 0; s.games = 0; }
    this.gone = [];
    this.gameNo = 0;
    this.winner = null;
  }

  results() {
    return [...this.seats, ...this.gone].filter(s => s.games).map(({ id, name, bumps }) => ({ id, name, bumps })).sort((a, b) => a.bumps - b.bumps);
  }

  // ── Партия ──

  start(byId, now) {
    this.needHost(byId);
    if (this.status === 'playing') fail('Партия уже идёт');
    if (this.status === 'flicks') fail('Сначала щелбаны');
    if (this.status === 'finished' || this.status === 'over') this.toLobby(byId, now);
    // Кто не на связи к началу раздачи, пропускает партию, но место и счёт сохраняет.
    const players = this.seats.filter(s => s.online);
    if (players.length < MIN_PLAYERS) fail(`Нужно минимум ${MIN_PLAYERS} игрока`);

    const deck = [...DECK];
    for (let i = deck.length - 1; i > 0; i--) {
      const j = this.random(i + 1);
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    // 54 карты не делятся на 4, 5, 7 и 8: кому достанутся лишние, решает случай.
    const offset = this.random(players.length);
    const hands = Object.fromEntries(players.map(p => [p.id, []]));
    deck.forEach((card, i) => hands[players[(i + offset) % players.length].id].push(card));
    for (const id in hands) hands[id] = sortCards(hands[id]);

    for (const s of this.seats) { s.autopass = false; s.misses = 0; }
    const order = players.map(p => p.id);
    // Начинает победитель прошлой партии. В первой партии, или если он ушёл, — у кого 4♠.
    const won = order.includes(this.winner);
    const first = won ? this.winner : order.find(id => hands[id].includes('4s'));
    this.gameNo++;
    this.status = 'playing';
    this.game = { hands, order, turn: first, table: null, passes: 0, places: [], log: [], logNo: 0, turnNo: 1, deadline: null, limit: 0, loser: null, flick: null };
    this.say({ t: 'start', p: first, won });
    this.startClock(now);
    this.change(now);
  }

  toLobby(byId, now) {
    this.needHost(byId);
    if (this.status !== 'finished' && this.status !== 'over') fail('Партия ещё не закончена');
    this.status = 'lobby';
    this.game = null;
    this.drop(s => s.left);
    this.watchers = this.watchers.filter(w => w.online);
    this.seatQueue();
    this.change(now);
  }

  say(entry) {
    this.game.log = [...this.game.log, { n: ++this.game.logNo, ...entry }].slice(-12);
  }

  isTurnOf(id) { return this.status === 'playing' ? this.game.turn === id : this.status === 'flicks' && this.game.flick.queue[0] === id; }
  active() { return this.game.order.filter(id => !this.game.places.includes(id)); }

  after(id) {
    const { order, places } = this.game;
    for (let i = 1; i <= order.length; i++) {
      const next = order[(order.indexOf(id) + i) % order.length];
      if (!places.includes(next)) return next;
    }
  }

  startClock(now) {
    const { game } = this;
    const flicks = this.status === 'flicks';
    const seat = this.seat(flicks ? game.flick.queue[0] : game.turn);
    let limit = TURN_MS;
    if (flicks) {
      Object.assign(game.flick, { aimAt: null, plan: null, pull: { u: 0, to: 0 }, head: newHead(1_100 + this.random(900)), headAt: now, seen: [], dodgeAt: null });
      limit = SHOW_MS + (seat.bot ? 400 + this.random(700) : !seat.online ? 0 : seat.misses >= 2 ? AWAY_MS : FLICK_MS);
    } else if (seat.left) limit = LEFT_MS;
    else if (seat.bot) limit = 900 + this.random(900);
    else if (seat.autopass && game.table) limit = AUTOPASS_MS;
    else if (seat.misses >= 2 || (!seat.online && seat.misses >= 1)) limit = AWAY_MS;
    game.limit = limit;
    game.deadline = now + limit;
  }

  needTurn(id, turnNo) {
    if (this.status !== 'playing') fail('Партия не идёт');
    if (this.game.turn !== id) fail('Сейчас не ваш ход');
    if (turnNo !== undefined && turnNo !== this.game.turnNo) fail('Ход уже изменился');
  }

  play(id, cards, now, turnNo) {
    this.needTurn(id, turnNo);
    const { game } = this;
    const hand = game.hands[id];
    if (!Array.isArray(cards) || new Set(cards).size !== cards.length || !cards.every(c => hand.includes(c))) fail('У вас нет такой карты');
    const move = detect(cards);
    const reason = whyNot(move, game.table);
    if (reason) fail(reason);

    game.hands[id] = hand.filter(c => !cards.includes(c));
    game.table = { ...move, by: id };
    game.passes = 0;
    this.say({ t: 'play', p: id, label: move.label, kind: move.type });
    this.seat(id).misses = 0;
    if (!game.hands[id].length) {
      game.places.push(id);
      this.say({ t: 'out', p: id, place: game.places.length });
      if (this.active().length === 1) return this.finish(now);
    }
    this.nextTurn(this.after(id), now);
  }

  pass(id, now, turnNo) {
    this.needTurn(id, turnNo);
    const { game } = this;
    if (!game.table) fail('Вы начинаете круг — нужен ход');
    game.passes++;
    this.say({ t: 'pass', p: id });
    // Ответить должны все, кроме автора последней комбинации (если он ещё в игре).
    const author = game.table.by;
    const authorIn = !game.places.includes(author);
    if (game.passes < this.active().length - (authorIn ? 1 : 0)) return this.nextTurn(this.after(id), now);
    // Круг взят. Если автор уже вышел, начинает следующий за ним по кругу.
    const leader = authorIn ? author : this.after(author);
    game.table = null;
    game.passes = 0;
    this.say({ t: 'take', p: leader });
    this.nextTurn(leader, now);
  }

  nextTurn(id, now) {
    this.game.turn = id;
    this.game.turnNo++;
    this.startClock(now);
    this.change(now);
  }

  /** Партия сыграна: каждый по разу, начиная с победителя, бьёт проигравшему щелбан. */
  finish(now) {
    const { game } = this;
    this.winner = game.places[0];
    game.loser = this.active()[0];
    game.places.push(game.loser);
    game.turn = null;
    game.flick = { queue: game.places.slice(0, -1), hits: [] };
    this.status = 'flicks';
    this.nextFlick(now);
  }

  // ── Щелбаны ──

  nextFlick(now) {
    const { game } = this;
    if (game.flick.queue.length) this.startClock(now);
    else {
      // Проиграл — одна шишка, даже если от всех щелбанов увернулся.
      this.seat(game.loser).bumps++;
      for (const id of game.order) { const s = this.seat(id); s.games = (s.games || 0) + 1; }
      this.status = 'finished';
      game.deadline = null;
    }
    this.change(now);
  }

  needFlick(id) { if (this.status !== 'flicks' || !this.isTurnOf(id)) fail('Сейчас щелбан не ваш'); }

  /** Мелкие движения идут мимо общего состояния: их не сохраняют и шлют всем, кроме автора. */
  tell(from, data) { this.fx.push({ from, ...data }); if (this.fx.length > 100) this.fx.shift(); }
  takeFx() { return this.fx.splice(0); }

  moveHead(now) {
    const { flick } = this.game;
    advance(flick.head, now - flick.headAt);
    flick.headAt = Math.max(flick.headAt, now);
  }

  /** Взялся за палец. */
  aim(id, now) {
    this.needFlick(id);
    const { game } = this, { flick } = game;
    if (flick.aimAt !== null) return;
    flick.aimAt = now;
    if (this.seat(id).bot) flick.plan = botPlan(this.random);
    game.limit = MAX_HOLD + 6_000;
    game.deadline = now + game.limit;
    this.change(now);
  }

  /** Тянет: u — натяжение 0..1, to — куда целится. Опоздавшие сообщения не ошибка. */
  pull(id, u, to) {
    if (this.status !== 'flicks' || !this.isTurnOf(id) || this.game.flick.aimAt === null || !Number.isFinite(u) || !Number.isFinite(to)) return;
    this.game.flick.pull = { u: clamp(u, 0, 1), to: clamp(to, -MAX_AIM, MAX_AIM) };
    this.tell(id, { pull: this.game.flick.pull });
  }

  /** Проигравший наклоняет голову: -1 влево, 1 вправо, 0 прямо. */
  lean(id, dir, now) {
    if (this.status !== 'flicks' || this.game.loser !== id || ![-1, 0, 1].includes(dir) || this.game.flick.head.dir === dir) return;
    this.moveHead(now);
    this.game.flick.head.dir = dir;
    this.tell(id, { lean: dir });
  }

  /** Отпустил. Попал или нет, решает место головы в эту секунду. */
  flick(id, { u, to, slip } = {}, now) {
    this.needFlick(id);
    const { flick } = this.game;
    if (flick.aimAt === null || !Number.isFinite(u) || !Number.isFinite(to)) fail('Сначала натяните палец');
    this.moveHead(now);
    const x = headX(flick.head);
    const hit = { by: id, power: clamp(u, 0, 1), to: clamp(to, -MAX_AIM, MAX_AIM), x };
    if (slip) Object.assign(hit, { kind: 'slip', power: .3, to: this.random(2) ? MAX_AIM : -MAX_AIM });
    else hit.kind = strike(hit.power, Math.abs(hit.to - x));
    this.seat(id).misses = 0;
    this.landed(hit, now);
  }

  landed(hit, now) {
    this.game.flick.hits.push(hit);
    this.game.flick.queue.shift();
    this.nextFlick(now);
  }

  /** Время вышло: бот берётся за палец, человек пропускает удар. */
  tickFlick(now) {
    const { flick } = this.game;
    const seat = this.seat(flick.queue[0]);
    if (!seat.bot) this.landed({ by: seat.id, kind: 'skip' }, now);
    else if (flick.aimAt === null) this.aim(seat.id, now);
    else this.flick(seat.id, { u: planAt(flick.plan.keys, 1e9), to: 0 }, now);
  }

  /** Боты в поединке: уворачиваются и бьют. Видят голову с опозданием, как люди. */
  duel(now) {
    const { flick, loser } = this.game;
    if (flick.aimAt === null) return false;
    this.moveHead(now);
    flick.seen.push([now, headX(flick.head)]);
    while (flick.seen.length > 1 && flick.seen[1][0] <= now - BOT_LAG) flick.seen.shift();

    if (this.seat(loser).bot && (flick.pull.u > .5 || flick.head.dir)) {
      flick.dodgeAt ??= now + 100 + this.random(700);
      if (now >= flick.dodgeAt) {
        const back = flick.head.dir !== 0;
        this.lean(loser, back ? 0 : this.random(2) ? 1 : -1, now);
        flick.dodgeAt = now + (back ? 300 + this.random(700) : 230 + this.random(350));
      }
    }

    const { plan } = flick, id = flick.queue[0];
    if (!plan) return false;
    const t = now - flick.aimAt, seen = flick.seen[0][1], u = planAt(plan.keys, t);
    this.pull(id, u, flick.pull.to + ((plan.chase ? seen : 0) - flick.pull.to) * .3);
    if (t < plan.end || (plan.patient && Math.abs(seen - flick.pull.to) > .3 && t < plan.end + 900)) return false;
    this.flick(id, flick.pull, now);
    return true;
  }

  setAutopass(id, on, now) {
    const seat = this.seat(id);
    if (!seat || this.status !== 'playing') return;
    seat.autopass = Boolean(on);
    if (this.isTurnOf(id)) this.startClock(now);
    this.change(now);
  }

  /** Двигает время. Возвращает true, если состояние изменилось. */
  tick(now) {
    if (this.status !== 'playing' && this.status !== 'flicks') return false;
    const { game } = this;
    // Никого из живых игроков нет — партия ждёт, карты целы.
    if (!this.humansOnline()) { game.deadline = null; return false; }
    if (game.deadline === null) { this.startClock(now); this.change(now); return true; }
    if (now < game.deadline) return this.status === 'flicks' && this.duel(now);
    if (this.status === 'flicks') { this.tickFlick(now); return true; }

    const id = game.turn;
    const seat = this.seat(id);
    const hand = game.hands[id];
    if (seat.bot || seat.left) {
      const danger = this.active().some(p => p !== id && game.hands[p].length <= 3);
      const cards = chooseMove(hand, game.table, danger);
      if (cards) this.play(id, cards, now); else this.pass(id, now);
      return true;
    }
    if (!(seat.autopass && game.table)) seat.misses++;
    const { misses } = seat;
    // Время вышло: пас, а если пасовать нельзя — младшая карта. Партия никогда не встаёт.
    if (game.table) this.pass(id, now); else this.play(id, [hand[0]], now);
    seat.misses = misses;
    return true;
  }

  // ── Что видит человек ──

  view(id, now) {
    const { game } = this;
    const me = this.person(id);
    const seat = this.seat(id);
    const inGame = game && game.order.includes(id);
    return {
      code: this.code, status: this.status, gameNo: this.gameNo,
      me: me && { id, name: me.name, host: Boolean(seat?.host), watching: !seat, queued: Boolean(me.queued), autopass: Boolean(seat?.autopass) },
      players: this.seats.map(s => ({
        id: s.id, name: s.name, bot: s.bot, host: s.host, online: s.online, left: s.left, away: !s.bot && s.misses >= 2,
        inGame: Boolean(game?.order.includes(s.id)),
        backs: game?.hands[s.id] ? Math.min(SHOWN_BACKS, game.hands[s.id].length) : 0,
        place: game ? game.places.indexOf(s.id) + 1 : 0,
        bumps: s.bumps,
      })),
      results: this.status === 'over' ? this.results() : null,
      watchers: this.watchers.filter(w => w.online).map(w => ({ name: w.name, queued: w.queued })),
      game: game && {
        order: game.order, turn: game.turn, turnNo: game.turnNo, table: game.table,
        places: game.places, log: game.log, loser: game.loser,
        flick: game.flick && { by: game.flick.queue[0] ?? null, left: game.flick.queue.length, hits: game.flick.hits, aiming: game.flick.aimAt !== null, sway: game.flick.head.sway },
        hand: inGame ? game.hands[id] : [],
        left: game.deadline === null ? null : Math.max(0, game.deadline - now), limit: game.limit,
      },
    };
  }

  summary() {
    return {
      code: this.code, status: this.status,
      host: this.host()?.name || '', count: this.seats.filter(s => s.online).length, max: MAX_PLAYERS,
    };
  }
}
