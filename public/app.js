import { detect, whyNot, legalMoves, isJoker, rankOf, suitOf } from './shared/rules.js';
import { chooseMove } from './shared/bot.js';
import { MIN_PLAYERS, MAX_PLAYERS } from './shared/room.js';
import { OnlineTable, SoloTable } from './net.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter(k => k != null && k !== false)); return n; };
const plural = (n, one, few, many) => { const a = n % 100, b = n % 10; return a > 10 && a < 15 ? many : b === 1 ? one : b > 1 && b < 5 ? few : many; };
const SUIT = { s: '♠\uFE0E', h: '♥\uFE0E', d: '♦\uFE0E', c: '♣\uFE0E' };
const SUIT_NAME = { s: 'пик', h: 'червей', d: 'бубен', c: 'треф' };

// Хранилище может быть запрещено — тогда просто без памяти.
const store = (area, key) => ({
  get() { try { return JSON.parse(window[area].getItem(key)); } catch { return null; } },
  set(v) { try { if (v == null) window[area].removeItem(key); else window[area].setItem(key, JSON.stringify(v)); } catch { /* без памяти */ } },
});
const saved = { name: store('localStorage', 'za_player_name2'), seat: store('sessionStorage', 'za2_seat'), last: store('localStorage', 'za2_last'), solo: store('localStorage', 'za2_solo'), bots: store('localStorage', 'za2_bots'), mute: store('localStorage', 'za2_mute') };
const ONLINE = document.querySelector('meta[name=za-online]').content === 'yes';

let state = null, online = null, solo = null, busy = false;
let selected = new Set(), hints = null, handKey = '', turnKey = '', tableKey = '', logSeen = 0;
const link = () => solo || online;
const send = (a, m) => link().send(a, m);

// ── Мелочи: сообщения, звук ──

let toastTimer;
function toast(text) { $('toast').textContent = text; $('toast').classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('on'), 2600); }

let audio;
addEventListener('pointerdown', () => { try { audio ||= new AudioContext(); audio.resume(); } catch { /* без звука */ } }, { passive: true });
function beep(...notes) {
  if (saved.mute.get() || !audio) return;
  notes.forEach((freq, i) => {
    const t = audio.currentTime + i * .1, osc = audio.createOscillator(), gain = audio.createGain();
    osc.type = 'triangle'; osc.frequency.value = freq;
    gain.gain.setValueAtTime(.0001, t); gain.gain.exponentialRampToValueAtTime(.16, t + .015); gain.gain.exponentialRampToValueAtTime(.0001, t + .2);
    osc.connect(gain).connect(audio.destination); osc.start(t); osc.stop(t + .22);
  });
}

function ask(text, yes) {
  $('confirm-text').textContent = text; $('confirm-yes').textContent = yes;
  $('confirm').returnValue = 'no'; $('confirm').showModal();
  return new Promise(ok => $('confirm').addEventListener('close', () => ok($('confirm').returnValue === 'yes'), { once: true }));
}

// ── Карты и болты ──

function cardFace(id, as, tag = 'div') {
  const joker = isJoker(id), suit = suitOf(id);
  const card = el(tag, { className: `card${joker ? ' joker' : ''}${suit === 'h' || suit === 'd' || id === 'JOK1' ? ' red' : ''}` });
  card.append(el('b', { textContent: joker ? 'ДЖОКЕР' : rankOf(id) }), joker ? '' : el('i', { textContent: SUIT[suit] }), el('em', { textContent: joker ? '★\uFE0E' : SUIT[suit] }));
  if (as) card.append(el('span', { className: 'as', textContent: as }));
  return card;
}
const cardName = id => (isJoker(id) ? 'Джокер' : `${rankOf(id)} ${SUIT_NAME[suitOf(id)]}`);
const slots = list => list.map(s => el('div', { className: 'slot' }, cardFace(s.id, s.as)));

const bolt = color => { const t = document.createElement('template'); t.innerHTML = `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 1l8 4.5v9L10 19l-8-4.5v-9z" fill="${color}" stroke="#0006" stroke-width="1"/><path d="M6 12.4L13 6l1.4 1.6-7 6.4z" fill="#0008"/></svg>`; return t.content.firstChild; };
function bolts(p) {
  const box = el('span', { className: 'bolts' });
  box.setAttribute('role', 'img');
  box.setAttribute('aria-label', `Болтов: ${p.bolts}, закрытых троек: ${p.trios}, золотых проигрышей: ${p.golden}`);
  const grey = '#d5dde0';
  for (let i = 0; i < Math.min(p.trios, 3); i++) box.append(el('span', { className: 'trio' }, bolt(grey), bolt(grey), bolt(grey)));
  if (p.trios > 3) box.append(`+${p.trios - 3}`);
  for (let i = 0; i < p.bolts; i++) box.append(bolt(grey));
  for (let i = 0; i < Math.min(p.golden, 3); i++) box.append(bolt('#ffc83d'));
  if (p.golden > 3) box.append(`+${p.golden - 3}`);
  return box;
}
const flicksText = p => (p.flicks ? `${p.flicks} ${plural(p.flicks, 'щелбан', 'щелбана', 'щелбанов')}` : '');
const byId = id => state.players.find(p => p.id === id);
const nameOf = id => (id === state.me.id ? 'Вы' : byId(id)?.name || 'Игрок');
const mine = (id, me, other) => (id === state.me.id ? me : other);

// ── Главная ──

const cleanCode = text => { const c = text.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^ZA/, ''); return c ? `ZA-${c}` : ''; };
function playerName() {
  const name = $('name').value.trim();
  if (!name) { $('name').focus(); toast('Введите имя'); return null; }
  saved.name.set(name);
  return name;
}
function enter(a, data) {
  const name = playerName();
  if (!name || busy) return;
  busy = true; setTimeout(() => { busy = false; }, 1500);
  send(a, { name, ...data });
}
function refreshHome() {
  const invite = cleanCode(new URLSearchParams(location.search).get('room') || '');
  if (invite) $('code').value = invite;
  $('enter').textContent = invite ? `Сесть за стол ${invite}` : 'Создать стол';
  $('enter').dataset.code = invite;
  $('code-row').hidden = Boolean(invite);
  const last = saved.last.get();
  $('back').hidden = !last;
  if (last) $('back').textContent = `Вернуться за стол ${last.code}`;
  $('solo').textContent = saved.solo.get() ? 'Продолжить с ботами' : 'Сыграть с ботами';
  document.querySelector('.stepper').hidden = Boolean(saved.solo.get());
}
$('home-form').onsubmit = e => { e.preventDefault(); const { code } = $('enter').dataset; enter(code ? 'join' : 'create', code ? { code } : {}); };
$('join').onclick = () => { const code = cleanCode($('code').value); if (code) enter('join', { code }); else { $('code').focus(); toast('Введите код стола'); } };
$('code').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('join').click(); } };
$('back').onclick = () => { const last = saved.last.get(); if (last) send('resume', { code: last.code, token: last.token }); };
let botCount = Math.min(7, Math.max(2, saved.bots.get() || 3));
const setBots = n => { botCount = Math.min(MAX_PLAYERS - 1, Math.max(2, n)); $('bots').value = botCount; saved.bots.set(botCount); };
$('bots-less').onclick = () => setBots(botCount - 1);
$('bots-more').onclick = () => setBots(botCount + 1);
$('solo').onclick = () => {
  try { solo = new SoloTable(receive, saved.solo, saved.solo.get() ? 0 : botCount); } catch { saved.solo.set(null); solo = new SoloTable(receive, saved.solo, botCount); }
};

function renderTables(list) {
  $('tables').hidden = !list.length;
  $('tables-list').replaceChildren(...list.map(t => {
    const open = t.status === 'lobby' && t.count < t.max;
    const btn = el('button', { className: 'btn', textContent: open ? 'Сесть' : 'Смотреть', onclick: () => enter('join', { code: t.code }) });
    const doing = t.status === 'lobby' ? 'собираются' : t.golden ? 'золотая игра' : 'идёт игра';
    return el('li', {}, el('span', {}, el('b', { textContent: t.host || t.code }), el('small', { textContent: `${t.count} из ${t.max} · ${doing}` })), btn);
  }));
}

// ── Лобби ──

function personRow(p, ...tail) {
  const notes = [p.host && 'ведущий', p.bot && 'бот', !p.online && 'нет связи', flicksText(p)].filter(Boolean).join(' · ');
  return el('li', {}, el('span', { className: 'who' }, mine(p.id, `${p.name}${p.name === 'Вы' ? '' : ' (вы)'}`, p.name), notes && el('small', { textContent: notes })), bolts(p), ...tail);
}
function renderLobby() {
  const { me, players, watchers } = state;
  $('code-card').hidden = Boolean(solo);
  $('lobby-code').textContent = state.code;
  $('seats').replaceChildren(...players.map(p => personRow(p, me.host && p.id !== me.id && el('button', { className: 'link', textContent: 'Убрать', ariaLabel: `Убрать: ${p.name}`, onclick: () => send('kick', { id: p.id }) }))));
  $('lobby-watchers').textContent = watchers.length ? `Смотрят: ${watchers.map(w => w.name).join(', ')}` : '';
  document.querySelector('.host-tools').hidden = !me.host;
  document.querySelector('[data-act=bot]').disabled = players.length >= MAX_PLAYERS;
  const ready = players.filter(p => p.online).length;
  $('start').hidden = !me.host;
  $('start').disabled = ready < MIN_PLAYERS;
  $('lobby-note').textContent = ready < MIN_PLAYERS ? `Нужно ещё ${MIN_PLAYERS - ready}: позовите друзей или посадите бота` : me.host ? '' : 'Ждём, когда ведущий раздаст карты';
  $('reset-score').hidden = !me.host || !players.some(p => p.losses);
}
$('start').onclick = () => send('start');
$('again').onclick = () => send('start');
$('reset-score').onclick = async () => { if (await ask('Обнулить болты и щелбаны у всех за столом?', 'Обнулить')) send('resetScore'); };
$('share').onclick = async () => {
  const url = `${location.origin}/?room=${state.code}`;
  if (navigator.share) { try { return await navigator.share({ title: 'ZA', text: `Садись за стол ${state.code}`, url }); } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(url); toast('Ссылка скопирована'); } catch { toast(url); }
};

// ── Стол ──

const drain = (left, limit) => (left === null ? '' : `drain ${limit}ms linear ${left - limit}ms forwards`);

function renderRivals() {
  const { game, players, me } = state;
  const start = game.order.indexOf(me.id);
  // По часовой стрелке: следующий за вами — первый слева.
  const order = [...game.order.slice(start + 1), ...game.order.slice(0, Math.max(start, 0))];
  $('rivals').replaceChildren(...order.map(byId).filter(Boolean).map(p => {
    const turn = game.turn === p.id;
    const note = p.place ? `${p.place} место` : p.left ? 'ушёл, играет бот' : !p.online ? 'нет связи' : p.away ? 'отошёл' : '';
    const box = el('div', { className: `rival${turn ? ' turn' : ''}${p.place ? ' out' : ''}` },
      el('div', { className: 'fanlet' }, ...Array.from({ length: p.backs }, () => el('span', { className: 'back' }))),
      el('strong', { textContent: p.name, title: p.name }), note && el('small', { textContent: note }), p.losses ? bolts(p) : null);
    if (turn) { const i = el('i'); i.style.animation = drain(game.left, game.limit); box.append(el('div', { className: 'bar-time' }, i)); }
    return box;
  }));
}

const HOT = ['za', 'po', 'vangog'];
function logText(e) {
  const who = nameOf(e.p), you = e.p === state.me.id;
  if (e.t === 'start') return you ? 'У вас 4♠\uFE0E — вы начинаете' : `${who} начинает: на руках 4♠\uFE0E`;
  if (e.t === 'play') return `${who}: ${e.label}`;
  if (e.t === 'pass') return `${who}: пас`;
  if (e.t === 'take') return you ? 'Круг ваш' : `Новый круг начинает ${who}`;
  return you ? `Вы вышли — ${e.place} место` : `${who} — ${e.place} место, карт нет`;
}
function renderFelt() {
  const { game, me } = state;
  const key = `${state.gameNo}:${game.table ? game.table.slots.map(s => s.id) : ''}`;
  if (key !== tableKey) {
    tableKey = key;
    $('played').replaceChildren(...(game.table ? slots(game.table.slots) : []));
    $('played').style.setProperty('--from', game.table?.by === me.id ? '60px' : '-40px');
    $('played').classList.remove('fresh'); void $('played').offsetWidth; $('played').classList.add('fresh');
  }
  $('played-label').textContent = game.table ? game.table.label : '';
  $('played-label').classList.toggle('hot', HOT.includes(game.table?.type));
  const by = game.table && `${nameOf(game.table.by)}:`;
  const opening = !game.table && ['start', 'take'].includes(game.log.at(-1)?.t);
  $('turn').textContent = game.table ? by : opening ? logText(game.log.at(-1)) : '';
  $('log').replaceChildren(...(opening ? game.log.slice(0, -1) : game.log).slice(-2).map(e => el('li', { textContent: logText(e) })));
  const fresh = game.log.filter(e => e.n > logSeen);
  if (logSeen && fresh.some(e => HOT.includes(e.kind))) beep(392, 523, 659);
  else if (logSeen && fresh.some(e => e.t === 'play')) beep(300);
  logSeen = game.log.at(-1)?.n || 0;
}

function renderHand() {
  const { hand } = state.game;
  const wide = innerWidth >= 760 || innerHeight <= 520;
  const key = `${hand}|${wide}|${innerWidth < 760 ? innerWidth : ''}`;
  selected = new Set([...selected].filter(c => hand.includes(c)));
  if (key !== handKey) {
    handKey = key;
    const rows = hand.length > (wide ? 14 : 9) ? [hand.slice(0, Math.ceil(hand.length / 2)), hand.slice(Math.ceil(hand.length / 2))] : [hand];
    $('hand').replaceChildren(...rows.map(cards => el('div', { className: 'row' }, ...cards.map(id => {
      const card = cardFace(id, null, 'button');
      card.type = 'button'; card.dataset.card = id; card.setAttribute('aria-label', cardName(id));
      card.onclick = () => { if (selected.has(id)) selected.delete(id); else selected.add(id); hints = null; renderSelection(); };
      return el('div', { className: 'slot' }, card);
    }))));
  }
  renderSelection();
}

function renderSelection() {
  const { game, me } = state;
  for (const card of $('hand').querySelectorAll('.card')) card.setAttribute('aria-pressed', selected.has(card.dataset.card));
  const myTurn = game.turn === me.id;
  const cards = [...selected], move = detect(cards);
  const reason = cards.length ? whyNot(move, game.table) : null;
  const canPlay = myTurn && legalMoves(game.hand, game.table).length > 0;
  $('play').disabled = !myTurn || !cards.length || Boolean(reason);
  $('play').textContent = move ? `Сыграть: ${move.label}` : 'Сыграть';
  $('pass').disabled = !myTurn || !game.table;
  $('pass').classList.toggle('only', myTurn && !canPlay);
  $('hint').disabled = !canPlay;
  let advice = '';
  if (cards.length && reason) advice = reason;
  else if (myTurn) advice = !game.table ? 'Ваш ход — начните с любой комбинации' : canPlay ? 'Ваш ход' : 'Ваш ход, но бить нечем';
  else if (game.turn && game.hand.length) advice = `Ходит ${nameOf(game.turn)}`;
  $('advice').textContent = advice;
  $('advice').classList.toggle('go', myTurn && !(cards.length && reason));
}
$('hint').onclick = () => {
  const { hand, table } = state.game;
  if (!hints) {
    const best = chooseMove(hand, table);
    const rate = m => m.cards.filter(isJoker).length * 100 + (table ? HOT.indexOf(m.type) * 20 : -m.cards.length) + m.rank;
    const all = legalMoves(hand, table).sort((a, b) => rate(a) - rate(b)).map(m => m.cards);
    hints = best ? [best, ...all.filter(c => String([...c].sort()) !== String([...best].sort()))] : all;
  }
  selected = new Set(hints[0]);
  hints.push(hints.shift());
  renderSelection();
};
$('play').onclick = () => { send('play', { cards: [...selected], turnNo: state.game.turnNo }); };
$('pass').onclick = () => { send('pass', { turnNo: state.game.turnNo }); };
$('autopass').onchange = e => send('autopass', { on: e.target.checked });

function renderTable() {
  const { game, me } = state;
  const playing = game.order.includes(me.id) && game.hand.length > 0 && state.status === 'playing';
  $('round').textContent = solo || innerWidth < 420 ? `Партия ${state.gameNo}` : `${state.code} · партия ${state.gameNo}`;
  const turn = `${state.gameNo}:${game.turnNo}`;
  if (turn !== turnKey) {
    if (!turnKey.startsWith(`${state.gameNo}:`)) { selected.clear(); logSeen = 0; }
    turnKey = turn; hints = null;
    if (game.turn === me.id) { beep(587, 784); navigator.vibrate?.(40); }
  }
  renderRivals(); renderFelt(); renderHand();
  const bar = $('clock').firstChild, mineNow = game.turn === me.id;
  $('clock').className = mineNow ? '' : 'idle';
  bar.style.animation = 'none'; void bar.offsetWidth; bar.style.animation = mineNow ? drain(game.left, game.limit) : 'none';
  for (const id of ['actions', 'autopass-row', 'advice', 'hand', 'clock']) $(id).hidden = !playing;
  $('autopass').checked = me.autopass;

  const watch = $('watch-bar');
  watch.hidden = playing || state.status !== 'playing';
  watch.replaceChildren(me.watching ? (me.queued ? 'Вы смотрите. За стол сядете в следующей партии' : 'Вы смотрите партию') : 'Карт больше нет — вы вышли. Смотрите, кому достанется болт');
  if (me.watching) watch.append(el('button', { className: 'btn', textContent: me.queued ? 'Просто смотреть' : 'Сесть в следующей', onclick: () => send('queue', { on: !me.queued }) }));

  $('result').hidden = state.status !== 'finished';
  if (state.status === 'finished') renderResult();
}

function renderResult() {
  const { game, me } = state, { loser, golden, flicks } = game.result;
  const lost = loser === me.id, won = game.places[0] === me.id;
  $('result-title').textContent = lost ? (golden ? 'Вы проиграли золотую' : 'Вам болт') : won ? 'Вы вышли первым!' : `${golden ? 'Золотую проигрывает' : 'Болт получает'} ${nameOf(loser)}`;
  const others = game.order.length - 1;
  $('result-text').textContent = flicks
    ? `${golden ? '' : 'Это третий болт. '}${lost ? 'Подставляйте лоб' : `${nameOf(loser)} подставляет лоб`}: по щелбану от каждого, всего ${others}.`
    : lost ? `До щелбанов осталось болтов: ${3 - (byId(loser)?.bolts ?? 0)}.` : won ? `${nameOf(loser)} получает болт.` : '';
  $('places').replaceChildren(...game.places.map((id, i) => {
    const p = byId(id) || { id, name: 'Игрок ушёл', bolts: 0, trios: 0, golden: 0, flicks: 0, online: true };
    const row = personRow(p); row.prepend(el('span', { className: 'num', textContent: i + 1 }));
    if (id === loser) row.classList.add('loser');
    return row;
  }));
  document.querySelectorAll('.host-only').forEach(n => { n.hidden = !me.host; });
  $('result-wait').hidden = me.host;
}

// ── Приём состояния ──

let shown = '';
function render() {
  const screen = !state ? 'home' : state.status === 'lobby' ? 'lobby' : 'table';
  for (const id of ['home', 'lobby', 'table']) $(id).hidden = id !== screen;
  document.body.classList.toggle('golden', Boolean(state && (state.status === 'playing' ? state.game.golden : state.golden)));
  document.querySelectorAll('.golden-input').forEach(i => { i.checked = Boolean(state?.golden); });
  if (screen !== shown) { shown = screen; scrollTo(0, 0); if (screen === 'home') refreshHome(); }
  if (screen === 'lobby') renderLobby();
  if (screen === 'table') renderTable();
  if (state) $('score-list').replaceChildren(...[...state.players].sort((a, b) => a.losses - b.losses).map(p => personRow(p)));
}
function receive(m) {
  if (m.t !== 'tables') busy = false;
  if (m.t === 'state') { state = m.state; render(); }
  else if (m.t === 'tables') renderTables(m.list);
  else if (m.t === 'error') toast(m.message);
  else if (m.t === 'seat') {
    const seat = { code: m.code, token: m.token };
    saved.seat.set(seat); saved.last.set(seat);
    history.replaceState(null, '', `/?room=${m.code}`);
  } else if (m.t === 'left' || m.t === 'gone') {
    const wasSolo = solo; solo = null; state = null;
    if (!wasSolo) { saved.seat.set(null); if (!m.moved) saved.last.set(null); history.replaceState(null, '', '/'); }
    handKey = turnKey = tableKey = ''; selected.clear();
    document.querySelectorAll('dialog[open]').forEach(d => d.close());
    shown = ''; render();
    if (m.reason) toast(m.reason);
  }
}

document.addEventListener('click', async e => {
  const open = e.target.closest('[data-open]'), act = e.target.closest('[data-act]');
  if (open) $(open.dataset.open).showModal();
  if (!act) { if (e.target.matches('dialog')) e.target.close(); return; }
  const a = act.dataset.act;
  if (a === 'leave') {
    const mid = state.status === 'playing' && state.game.hand.length > 0;
    const text = solo ? 'Закончить игру с ботами? Счёт пропадёт.' : mid ? 'Выйти посреди партии? Ваши карты доиграет бот, место и счёт пропадут.' : 'Выйти из-за стола? Место и счёт пропадут.';
    if ((mid || solo || state.gameNo) && !await ask(text, 'Выйти')) return;
  }
  if (link()) send(a);
});
document.querySelectorAll('.golden-input').forEach(i => { i.onchange = () => send('golden', { on: i.checked }); });
const showSound = () => $('sound').setAttribute('aria-pressed', !saved.mute.get());
$('sound').onclick = () => { saved.mute.set(saved.mute.get() ? null : true); showSound(); beep(587); };
let resizeTimer;
addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (state?.game) renderTable(); }, 120); });

// ── Правила в картинках и старт ──

$('rules-combos').replaceChildren(...[
  ['Одна карта', 'Бьётся любой старше.', ['9s']],
  ['Пара', 'Две одного ранга.', ['Qs', 'Qh']],
  ['Стрит', 'От четырёх подряд, до туза. Двойки и тройки не входят.', ['7s', '8h', '9d', '10c']],
  ['ЗА', 'Три одного ранга. Бьёт карту, пару и стрит.', ['7s', '7h', '7d']],
  ['ПО', 'Четыре одного ранга. Бьёт всё, кроме ВанГога.', ['Ks', 'Kh', 'Kd', 'Kc']],
  ['ВанГог', 'Три пары подряд. Только с начала круга; бьёт его лишь старший ВанГог.', ['5s', '5h', '6d', '6c', '7s', '7h']],
].map(([name, text, cards]) => el('div', { className: 'combo' }, el('div', {}, ...slots(cards.map(id => ({ id })))), el('span', {}, el('b', { className: 'name', textContent: name }), text))));
$('poster-fan').replaceChildren(...['7s', '7h', '7c'].map(id => cardFace(id)));

$('name').value = saved.name.get() || '';
setBots(botCount); showSound(); render();
document.body.classList.toggle('solo-only', !ONLINE);
if (ONLINE) {
  const last = saved.last.get(), invited = cleanCode(new URLSearchParams(location.search).get('room') || '');
  const seat = saved.seat.get() || (last && last.code === invited ? last : null);
  online = new OnlineTable(receive, up => { $('offline').hidden = up || !state || Boolean(solo); }, seat);
}
