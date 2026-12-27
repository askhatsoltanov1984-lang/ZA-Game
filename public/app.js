import { detect, whyNot, legalMoves, isJoker, rankOf, suitOf } from './shared/rules.js';
import { chooseMove } from './shared/bot.js';
import { pain } from './shared/flick.js';
import { MIN_PLAYERS, MAX_PLAYERS } from './shared/room.js';
import { OnlineTable, SoloTable } from './net.js';
import { headSvg } from './head.js';
import { flickStage } from './flick.js';
import { drawResults } from './results.js';
import { beep, muteWhen } from './sound.js';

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
const saved = { name: store('localStorage', 'za_player_name2'), seat: store('sessionStorage', 'za2_seat'), last: store('localStorage', 'za2_last'), solo: store('localStorage', 'za3_solo'), bots: store('localStorage', 'za2_bots'), mute: store('localStorage', 'za2_mute') };
const ONLINE = document.querySelector('meta[name=za-online]').content === 'yes';

let state = null, online = null, solo = null, busy = false;
let selected = new Set(), hints = null, handKey = '', turnKey = '', tableKey = '', logSeen = 0;
const link = () => solo || online;
const send = (a, m) => link().send(a, m);

// ── Мелочи: сообщения, звук ──

let toastTimer;
function toast(text) { $('toast').textContent = text; $('toast').classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('on'), 2600); }

muteWhen(() => Boolean(saved.mute.get()));

function ask(text, yes) {
  $('confirm-text').textContent = text; $('confirm-yes').textContent = yes;
  $('confirm').returnValue = 'no'; $('confirm').showModal();
  return new Promise(ok => $('confirm').addEventListener('close', () => ok($('confirm').returnValue === 'yes'), { once: true }));
}

// ── Карты и головы ──

function cardFace(id, as, tag = 'div') {
  const joker = isJoker(id), suit = suitOf(id);
  const card = el(tag, { className: `card${joker ? ' joker' : ''}${suit === 'h' || suit === 'd' || id === 'JOK1' ? ' red' : ''}` });
  card.append(el('b', { textContent: joker ? 'ДЖОКЕР' : rankOf(id) }), joker ? '' : el('i', { textContent: SUIT[suit] }), el('em', { textContent: joker ? '★\uFE0E' : SUIT[suit] }));
  if (as) card.append(el('span', { className: 'as', textContent: as }));
  return card;
}
const cardName = id => (isJoker(id) ? 'Джокер' : `${rankOf(id)} ${SUIT_NAME[suitOf(id)]}`);
const slots = list => list.map(s => el('div', { className: 'slot' }, cardFace(s.id, s.as)));

const bumpsText = n => `${n} ${plural(n, 'шишка', 'шишки', 'шишек')}`;
function head(p) {
  const box = el('span', { className: 'head', innerHTML: headSvg(p.id, p.bumps) });
  box.setAttribute('role', 'img'); box.setAttribute('aria-label', p.bumps ? bumpsText(p.bumps) : 'Шишек нет');
  if (p.bumps) box.append(el('b', { textContent: p.bumps }));
  return box;
}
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
    const doing = t.status === 'lobby' ? 'собираются' : 'идёт игра';
    return el('li', {}, el('span', {}, el('b', { textContent: t.host || t.code }), el('small', { textContent: `${t.count} из ${t.max} · ${doing}` })), btn);
  }));
}

// ── Лобби ──

function personRow(p, ...tail) {
  const notes = [p.host && 'ведущий', p.bot && 'бот', p.bot && p.left && 'уйдёт после партии', !p.online && 'нет связи', p.bumps && bumpsText(p.bumps)].filter(Boolean).join(' · ');
  return el('li', {}, head(p), el('span', { className: 'who' }, mine(p.id, `${p.name}${p.name === 'Вы' ? '' : ' (вы)'}`, p.name), notes && el('small', { textContent: notes })), ...tail);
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
  $('lobby-over').hidden = !me.host || !state.gameNo;
}
$('start').onclick = () => send('start');
$('again').onclick = () => send('start');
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
    const note = p.place ? `${p.place} место` : p.left ? (p.bot ? 'уходит' : 'ушёл, играет бот') : !p.online ? 'нет связи' : p.away ? 'отошёл' : '';
    const box = el('div', { className: `rival${turn ? ' turn' : ''}${p.place ? ' out' : ''}` },
      el('div', { className: 'fanlet' }, head(p), ...Array.from({ length: p.backs }, () => el('span', { className: 'back' }))),
      el('strong', { className: p.name.length > 10 ? 'long' : '', textContent: p.name, title: p.name }), note && el('small', { textContent: note }));
    if (turn) { const i = el('i'); i.style.animation = drain(game.left, game.limit); box.append(el('div', { className: 'bar-time' }, i)); }
    return box;
  }));
}

const HOT = ['za', 'po', 'vangog'];
function logText(e) {
  const who = byId(e.p) ? nameOf(e.p) : e.name || 'Игрок', you = e.p === state.me.id;
  if (e.t === 'start' && e.won) return you ? 'Вы победили в прошлой партии — вы начинаете' : `Начинает победитель: ${who}`;
  if (e.t === 'start') return you ? 'У вас 4♠\uFE0E — вы начинаете' : `${who} начинает: на руках 4♠\uFE0E`;
  if (e.t === 'play') return `${who}: ${e.label}`;
  if (e.t === 'pass') return `${who}: пас`;
  if (e.t === 'sub') return you ? `Вы сели вместо бота ${e.bot}` : `${who} вместо бота ${e.bot}`;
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
  else if (myTurn) advice = !game.table ? 'Ваш ход, любая комбинация' : canPlay ? 'Ваш ход' : 'Ваш ход, но бить нечем';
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
  $('round').textContent = innerWidth < 480 ? '' : solo ? `Партия ${state.gameNo}` : `${state.code} · партия ${state.gameNo}`;
  const turn = `${state.gameNo}:${game.turnNo}`;
  if (turn !== turnKey) {
    if (!turnKey.startsWith(`${state.gameNo}:`)) { selected.clear(); logSeen = 0; }
    turnKey = turn; hints = null;
    if (game.turn === me.id) { beep(587, 784); navigator.vibrate?.(40); }
  }
  renderPeople(); renderRivals(); renderFelt(); renderHand(); flicks.render(state);
  const own = byId(me.id); $('my-head').replaceChildren(...(own && !me.watching ? [head(own)] : []));
  const bar = $('clock').firstChild, mineNow = game.turn === me.id;
  $('clock').className = mineNow ? '' : 'idle';
  bar.style.animation = 'none'; void bar.offsetWidth; bar.style.animation = mineNow ? drain(game.left, game.limit) : 'none';
  for (const id of ['actions', 'autopass-row', 'advice', 'hand', 'clock']) $(id).hidden = !playing;
  $('autopass').checked = me.autopass;

  const watch = $('watch-bar');
  watch.hidden = playing || state.status !== 'playing';
  watch.replaceChildren(me.watching ? (me.queued ? 'Вы смотрите. За стол сядете в следующей партии' : 'Вы смотрите партию') : 'Карт больше нет — вы вышли. Щелбан за вами');
  if (me.watching) watch.append(el('button', { className: 'btn', textContent: me.queued ? 'Просто смотреть' : 'Сесть в следующей', onclick: () => send('queue', { on: !me.queued }) }));

  $('result').hidden = state.status !== 'finished';
  if (state.status === 'finished') renderResult();
}

let peopleKey = '';
function renderPeople() {
  const { me, players, watchers, status, gameNo } = state;
  const waiting = watchers.filter(w => w.queued).map(w => w.name);
  $('waiting').hidden = !me.host || !waiting.length; $('waiting').textContent = waiting.length; $('waiting').title = 'Ждут место';
  const key = JSON.stringify([me, waiting, status, gameNo, players.map(p => ({ ...p, backs: 0 }))]);
  if (key === peopleKey) return; // иначе кнопка пропадёт из-под пальца
  peopleKey = key;
  const bots = me.host && players.some(p => p.bot && !p.left);
  const enough = players.filter(p => p.online && !p.left).length - 1 + waiting.length >= MIN_PLAYERS;
  $('people-round').textContent = solo ? `Партия ${gameNo}` : `Стол ${state.code}, партия ${gameNo}`;
  $('people-list').replaceChildren(...players.map(p => personRow(p, bots && p.bot && !p.left && el('button', { className: 'link', textContent: 'Убрать', ariaLabel: `Убрать: ${p.name}`, disabled: !enough, onclick: () => send('kick', { id: p.id }) }))));
  $('people-queue').textContent = waiting.length ? `${waiting.length > 1 ? 'Ждут' : 'Ждёт'} место: ${waiting.join(', ')}` : '';
  $('people-hint').textContent = !bots ? '' : !enough ? `Бота пока не убрать: нужно минимум ${MIN_PLAYERS} игрока.`
    : status !== 'playing' ? 'Бот уйдёт перед следующей партией.'
    : waiting.length ? `Вместо бота сразу сядет ${waiting[0]} и возьмёт его карты. Если бот уже вышел, он уйдёт после партии.`
    : 'Бот доиграет эту партию и уйдёт.';
}

function renderResult() {
  const { game, me } = state, { loser } = game;
  const { hits } = game.flick, got = hits.filter(h => pain(h.kind)).length;
  $('result-title').textContent = loser === me.id ? 'Вы проиграли' : game.places[0] === me.id ? 'Вы вышли первым!' : `Проигрывает ${nameOf(loser)}`;
  $('result-text').textContent = `Плюс одна шишка на ${loser === me.id ? 'ваш лоб' : 'лоб'}. Щелбанов попало: ${got} из ${hits.length}.`;
  $('places').replaceChildren(...game.places.map((id, i) => {
    const p = byId(id) || { id, name: 'Игрок ушёл', bumps: 0, online: true };
    const row = personRow(p); row.prepend(el('span', { className: 'num', textContent: i + 1 }));
    if (id === loser) row.classList.add('loser');
    return row;
  }));
  document.querySelectorAll('.host-only').forEach(n => { n.hidden = !me.host; });
  $('result-wait').hidden = me.host;
}

// ── Итоги ──

let picture = null, pictureKey = '';
async function renderOver() {
  const { me, results, gameNo } = state, key = JSON.stringify([gameNo, results]);
  turnKey = tableKey = '';
  $('over-host').hidden = !me.host; $('over-wait').hidden = me.host;
  if (key === pictureKey) return;
  pictureKey = key; picture = null; $('save').disabled = true;
  const canvas = await drawResults(results, gameNo, bumpsText);
  if (key !== pictureKey) return; // пока рисовали, итоги изменились
  $('picture').src = canvas.toDataURL('image/png');
  $('picture').alt = `Итоги: ${results.map(p => `${p.name} — ${p.bumps ? bumpsText(p.bumps) : 'без шишек'}`).join(', ')}`;
  canvas.toBlob(blob => { if (key === pictureKey) { picture = new File([blob], 'za-itogi.png', { type: 'image/png' }); $('save').disabled = false; } }, 'image/png');
}
$('save').onclick = async () => {
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [picture] })) {
    try { return await navigator.share({ files: [picture] }); } catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(picture);
  el('a', { href: url, download: picture.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
};

// ── Приём состояния ──

const flicks = flickStage({ nameOf: id => nameOf(id), send });
let shown = '';
function render() {
  const screen = !state ? 'home' : ['lobby', 'over'].includes(state.status) ? state.status : 'table';
  for (const id of ['home', 'lobby', 'table', 'over']) $(id).hidden = id !== screen;
  if (screen !== shown) { shown = screen; scrollTo(0, 0); if (screen === 'home') refreshHome(); }
  if (screen === 'lobby') renderLobby();
  if (screen === 'over') renderOver();
  if (screen === 'table') renderTable(); else { flicks.render(null); if ($('people').open) $('people').close(); }
}
function receive(m) {
  if (m.t === 'fx') return flicks.move(m);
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
    handKey = turnKey = tableKey = peopleKey = ''; selected.clear();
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
    const text = solo ? 'Закончить игру с ботами? Шишки пропадут.' : mid ? 'Выйти посреди партии? Ваши карты доиграет бот, место пропадёт.' : 'Выйти из-за стола? Место пропадёт.';
    if ((mid || solo || state.gameNo) && !await ask(text, 'Выйти')) return;
  }
  if (a === 'reset' && !await ask('Начать новую игру? Все шишки обнулятся.', 'Начать')) return;
  if (link()) send(a);
});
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
