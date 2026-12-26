import { DECK, detect, sortCards, whyNot } from './rules.js';
import { chooseMove } from './bot.js';
import { MAX_HOLD, bumpsFor, pull } from './flick.js';

export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 8;
export const MAX_WATCHERS = 32;
export const TURN_MS = 30_000;
const AWAY_MS = 6_000;      // ход того, кто уже пропускал ходы или без связи
const LEFT_MS = 1_200;      // ход за того, кто совсем ушёл
const AUTOPASS_MS = 700;
export const FLICK_MS = 12_000; // за это время нужно начать натягивать щелбан
const SHOW_MS = 1_900;      // показать карты или предыдущий удар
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
    this.seats = [];      // {id, name, bot, host, online, left, autopass, misses, bumps}
    this.watchers = [];   // {id, name, online, queued}
    this.status = 'lobby'; // → playing → flicks → finished → …
    this.game = null;
    this.gameNo = 0;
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
    const seat = { host: false, bot: false, online: true, left: false, autopass: false, misses: 0, bumps: 0, ...person };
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
    else if (this.status === 'lobby') this.seats = this.seats.filter(s => s.id !== id);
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

  heal(byId, now) {
    this.needHost(byId);
    if (this.status !== 'lobby') fail('Лечат шишки между партиями');
    for (const s of this.seats) s.bumps = 0;
    this.change(now);
  }

  // ── Партия ──

  start(byId, now) {
    this.needHost(byId);
    if (this.status === 'playing') fail('Партия уже идёт');
    if (this.status === 'flicks') fail('Сначала щелбаны');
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
    this.game = { hands, order, turn: first, table: null, passes: 0, places: [], log: [], logNo: 0, turnNo: 1, deadline: null, limit: 0, loser: null, flick: null };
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
      game.flick.aimAt = null;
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

  /** Партия сыграна: каждый по очереди, начиная с победителя, ставит проигравшему щелбан. */
  finish(now) {
    const { game } = this;
    game.loser = this.active()[0];
    game.places.push(game.loser);
    game.turn = null;
    game.flick = { queue: game.places.slice(0, -1), hits: [], tempo: 0, aimAt: null };
    this.status = 'flicks';
    this.nextFlick(now);
  }

  // ── Щелбаны ──

  nextFlick(now) {
    const { game } = this;
    if (game.flick.queue.length) {
      game.flick.tempo = 500 + this.random(400); // у каждого удара свой темп, наизусть не выучить
      this.startClock(now);
    } else {
      this.status = 'finished';
      game.deadline = null;
    }
    this.change(now);
  }

  needFlick(id) { if (this.status !== 'flicks' || !this.isTurnOf(id)) fail('Сейчас щелбан не ваш'); }

  /** Палец натягивается: это видят все, проигравший тоже. */
  aim(id, now) {
    this.needFlick(id);
    const { game } = this;
    if (game.flick.aimAt !== null) return;
    game.flick.aimAt = now;
    game.limit = MAX_HOLD + 2_000;
    game.deadline = now + game.limit;
    this.change(now);
  }

  /** Отпустил через ms миллисекунд. */
  flick(id, ms, now) {
    this.needFlick(id);
    const { flick, loser } = this.game;
    if (flick.aimAt === null || typeof ms !== 'number' || !(ms >= 0)) fail('Сначала натяните палец');
    const power = pull(Math.min(ms, now - flick.aimAt + 1_000), flick.tempo); // секунда — запас на связь
    const bumps = bumpsFor(power);
    this.seat(id).misses = 0;
    this.seat(loser).bumps += bumps;
    this.landed({ by: id, power, bumps }, now);
  }

  landed(hit, now) {
    this.game.flick.hits.push(hit);
    this.game.flick.queue.shift();
    this.nextFlick(now);
  }

  tickFlick(now) {
    const { flick } = this.game;
    const seat = this.seat(flick.queue[0]);
    if (!seat.bot) return this.landed({ by: seat.id, power: 0, bumps: 0, skip: true }, now);
    if (flick.aimAt !== null) return this.flick(seat.id, flick.botMs, now);
    this.aim(seat.id, now);
    flick.botMs = Math.round(flick.tempo * (0.78 + this.random(42) / 100)); // боты попадают не всегда
    this.game.deadline = now + flick.botMs;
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
    if (now < game.deadline) return false;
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
      watchers: this.watchers.filter(w => w.online).map(w => ({ name: w.name, queued: w.queued })),
      game: game && {
        order: game.order, turn: game.turn, turnNo: game.turnNo, table: game.table,
        places: game.places, log: game.log, loser: game.loser,
        flick: game.flick && { by: game.flick.queue[0] ?? null, left: game.flick.queue.length, hits: game.flick.hits, tempo: game.flick.tempo, aiming: game.flick.aimAt !== null },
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
