import { DECK, detect, sortCards, whyNot } from './rules.js';
import { chooseMove } from './bot.js';
import { addLoss, stats } from './score.js';

export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 8;
export const MAX_WATCHERS = 32;
export const TURN_MS = 30_000;
const AWAY_MS = 6_000;      // ход того, кто уже пропускал ходы или без связи
const LEFT_MS = 1_200;      // ход за того, кто совсем ушёл
const AUTOPASS_MS = 700;
const SHOWN_BACKS = 10;     // точное число карт соперника не раскрываем
const BOT_NAMES = ['Ерлан', 'Дана', 'Арман', 'Жанна', 'Тимур', 'Алия', 'Санжар', 'Мадина'];

export class GameError extends Error {}
const fail = message => { throw new GameError(message); };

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
    this.seats = [];      // {id, name, bot, host, online, left, autopass, misses}
    this.watchers = [];   // {id, name, online, queued}
    this.golden = false;
    this.status = 'lobby';
    this.game = null;
    this.gameNo = 0;
    this.losses = [];
    this.nextId = 1;
    this.rev = 0;
    this.touched = now;
    if (saved) {
      Object.assign(this, saved);
      for (const s of this.seats) s.online = Boolean(s.bot);
      this.watchers = [];
      if (this.game) this.game.deadline = null;
    }
  }

  toJSON() {
    const { random, watchers, ...state } = this;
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
    const seat = { host: false, bot: false, online: true, left: false, autopass: false, misses: 0, ...person };
    this.seats.push(seat);
    this.passHostOn();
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
    if (this.status !== 'lobby') fail('Убрать игрока можно между партиями');
    if (byId === id || !this.seat(id)) fail('Этого игрока убрать нельзя');
    this.seats = this.seats.filter(s => s.id !== id);
    this.change(now);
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
    else if (this.status === 'playing' && !this.game.places.includes(id)) {
      seat.left = true;     // карты доиграет бот, чтобы не ломать партию остальным
      seat.online = false;
      this.passHostOn();
      if (this.isTurnOf(id)) this.startClock(now);
    } else {
      // До конца показа итогов имя вышедшего ещё нужно; место освободит toLobby.
      if (this.status !== 'lobby') { seat.left = true; seat.online = false; } else this.seats = this.seats.filter(s => s.id !== id);
      this.passHostOn();
    }
    this.change(now);
  }

  setQueued(id, queued, now) {
    const watcher = this.watchers.find(w => w.id === id);
    if (!watcher) return;
    watcher.queued = Boolean(queued);
    this.seatQueue();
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

  setGolden(byId, on, now) {
    this.needHost(byId);
    if (this.status === 'playing') fail('Золотую игру включают между партиями');
    this.golden = Boolean(on);
    this.change(now);
  }

  resetScore(byId, now) {
    this.needHost(byId);
    if (this.status === 'playing') fail('Счёт сбрасывают между партиями');
    this.losses = [];
    this.change(now);
  }

  // ── Партия ──

  start(byId, now) {
    this.needHost(byId);
    if (this.status === 'playing') fail('Партия уже идёт');
    if (this.status === 'finished') this.toLobby(byId, now);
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
    const first = order.find(id => hands[id].includes('4s'));
    this.gameNo++;
    this.status = 'playing';
    this.game = { golden: this.golden, hands, order, turn: first, table: null, passes: 0, places: [], log: [], logNo: 0, turnNo: 1, deadline: null, limit: 0, result: null };
    this.say({ t: 'start', p: first });
    this.startClock(now);
    this.change(now);
  }

  toLobby(byId, now) {
    this.needHost(byId);
    if (this.status !== 'finished') fail('Партия ещё не закончена');
    this.status = 'lobby';
    this.game = null;
    this.seats = this.seats.filter(s => !s.left);
    this.watchers = this.watchers.filter(w => w.online);
    this.seatQueue();
    this.change(now);
  }

  say(entry) {
    this.game.log = [...this.game.log, { n: ++this.game.logNo, ...entry }].slice(-12);
  }

  isTurnOf(id) { return this.status === 'playing' && this.game.turn === id; }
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
    const seat = this.seat(game.turn);
    let limit = TURN_MS;
    if (seat.left) limit = LEFT_MS;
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

  finish(now) {
    const { game } = this;
    const loser = this.active()[0];
    game.places.push(loser);
    this.losses = addLoss(this.losses, { playerId: loser, golden: game.golden, others: game.order.length - 1, game: this.gameNo });
    game.result = { loser, golden: game.golden, flicks: this.losses.at(-1).flicks };
    game.turn = null;
    game.deadline = null;
    this.status = 'finished';
    this.change(now);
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
    if (this.status !== 'playing') return false;
    const { game } = this;
    // Никого из живых игроков нет — партия ждёт, карты целы.
    if (!this.humansOnline()) { game.deadline = null; return false; }
    if (game.deadline === null) { this.startClock(now); this.change(now); return true; }
    if (now < game.deadline) return false;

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
      code: this.code, status: this.status, golden: this.golden, gameNo: this.gameNo,
      me: me && { id, name: me.name, host: Boolean(seat?.host), watching: !seat, queued: Boolean(me.queued), autopass: Boolean(seat?.autopass) },
      players: this.seats.map(s => ({
        id: s.id, name: s.name, bot: s.bot, host: s.host, online: s.online, left: s.left, away: !s.bot && s.misses >= 2,
        inGame: Boolean(game?.order.includes(s.id)),
        backs: game?.hands[s.id] ? Math.min(SHOWN_BACKS, game.hands[s.id].length) : 0,
        place: game ? game.places.indexOf(s.id) + 1 : 0,
        ...stats(this.losses, s.id),
      })),
      watchers: this.watchers.filter(w => w.online).map(w => ({ name: w.name, queued: w.queued })),
      game: game && {
        golden: game.golden, order: game.order, turn: game.turn, turnNo: game.turnNo, table: game.table,
        places: game.places, log: game.log, result: game.result,
        hand: inGame ? game.hands[id] : [],
        left: game.deadline === null ? null : Math.max(0, game.deadline - now), limit: game.limit,
      },
    };
  }

  summary() {
    return {
      code: this.code, status: this.status, golden: this.golden,
      host: this.host()?.name || '', count: this.seats.filter(s => s.online).length, max: MAX_PLAYERS,
    };
  }
}
