import { Room, GameError } from './shared/room.js';

const MOVES = ['pull', 'lean']; // мелкие движения щелбана: их много, и потерять одно не страшно

/** Стол на сервере. Сам переподключается и возвращает на своё место. */
export class OnlineTable {
  constructor(onMessage, onLink, seat) {
    Object.assign(this, { onMessage, onLink, seat, delay: 500, closed: false, queue: [] });
    this.connect();
    addEventListener('online', this.wake = () => { if (this.ws?.readyState !== 1) this.connect(true); });
    document.addEventListener('visibilitychange', this.show = () => { if (!document.hidden) this.wake(); });
  }
  connect(now) {
    clearTimeout(this.timer);
    if (this.closed || (this.ws && this.ws.readyState === 0 && !now)) return;
    if (this.ws) { this.ws.onclose = null; this.ws.close(); }
    const ws = this.ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onopen = () => {
      this.delay = 500;
      if (this.seat) this.raw({ a: 'resume', ...this.seat });
      this.queue.splice(0).forEach(m => this.raw(m));
      this.onLink(true);
    };
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.t === 'seat') this.seat = { code: m.code, token: m.token };
      if (m.t === 'gone' || m.t === 'left') this.seat = null;
      this.onMessage(m);
    };
    ws.onclose = () => {
      this.onLink(false);
      this.timer = setTimeout(() => this.connect(), this.delay);
      this.delay = Math.min(this.delay * 1.7, 8000);
    };
  }
  raw(m) { this.ws.send(JSON.stringify(m)); }
  /** Ход без связи не копим: он устареет. Вход и создание стола — дождутся соединения. */
  send(a, data = {}) {
    if (this.ws?.readyState === 1) return this.raw({ a, ...data });
    if (MOVES.includes(a)) return;
    if (['create', 'join', 'resume'].includes(a)) this.queue = [{ a, ...data }];
    else this.onMessage({ t: 'error', message: 'Нет связи. Действие не отправлено' });
  }
}

/** Тот же стол, но прямо в браузере и с ботами. */
export class SoloTable {
  constructor(onMessage, store, bots) {
    Object.assign(this, { onMessage, store });
    const random = n => { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; };
    const saved = !bots && store.get();
    if (saved) {
      this.room = new Room({ random, saved });
      this.me = this.room.seats.find(s => !s.bot).id;
      this.room.setOnline(this.me, true, Date.now());
    } else {
      this.room = new Room({ code: 'Боты', random });
      this.me = this.room.join('Вы', Date.now());
      for (let i = 0; i < bots; i++) this.room.addBot(this.me, Date.now());
      this.room.start(this.me, Date.now());
    }
    this.timer = setInterval(() => { if (!document.hidden) { if (this.room.tick(Date.now())) this.publish(); else this.relay(); } }, 50);
    // Вкладку свернули — партия с ботами ждёт.
    document.addEventListener('visibilitychange', this.show = () => {
      if (['playing', 'flicks'].includes(this.room.status) && !document.hidden) { this.room.startClock(Date.now()); this.publish(); }
    });
    queueMicrotask(() => this.publish());
  }
  relay() { for (const fx of this.room.takeFx()) if (fx.from !== this.me) this.onMessage({ t: 'fx', ...fx }); }
  publish() { this.relay(); this.store.set(this.room); this.onMessage({ t: 'state', state: this.room.view(this.me, Date.now()) }); }
  send(a, m = {}) {
    const { room, me } = this, now = Date.now();
    if (a === 'leave') { this.stop(); this.store.set(null); return this.onMessage({ t: 'left' }); }
    try {
      ({ start: () => room.start(me, now), lobby: () => room.toLobby(me, now), play: () => room.play(me, m.cards, now, m.turnNo), pass: () => room.pass(me, now, m.turnNo),
        autopass: () => room.setAutopass(me, m.on, now), aim: () => room.aim(me, now), flick: () => room.flick(me, m, now), pull: () => room.pull(me, m.u, m.to), lean: () => room.lean(me, m.dir, now), over: () => room.over(me, now), reset: () => room.reset(me, now),
        bot: () => room.addBot(me, now), kick: () => room.kick(me, m.id, now) })[a]?.();
    } catch (error) {
      if (!(error instanceof GameError)) throw error;
      this.onMessage({ t: 'error', message: error.message });
    }
    if (MOVES.includes(a)) this.relay(); else this.publish();
  }
  stop() { clearInterval(this.timer); document.removeEventListener('visibilitychange', this.show); }
}
