// Сцена щелбанов: голова проигравшего, рука того, чья очередь, натяжение и удар.
import { MAX_HOLD, PERFECT, HIT, bumpsFor, pull } from './shared/flick.js';
import { headInner, skinOf, sleeveOf } from './head.js';

const $ = id => document.getElementById(id);
const wait = ms => new Promise(ok => setTimeout(ok, ms));
const INK = '#2a1a16';

/** Рука сбоку. p — натяжение 0..1, out — палец распрямлён 0..1, dx — сдвиг кисти. */
function hand(p, out, dx) {
  const mix = (a, b) => a + (b - a) * out, rad = a => a * Math.PI / 180;
  const a1 = rad(mix(128 - 14 * p, 184)), a2 = rad(mix(22 - 22 * p, 180)); // суставы: согнут → прямой
  const k = [262, 116], m = [k[0] + 54 * Math.cos(a1), k[1] + 54 * Math.sin(a1)], t = [m[0] + 46 * Math.cos(a2), m[1] + 46 * Math.sin(a2)];
  const finger = `M${k}L${m}L${t}`;
  $('flick-finger-ink').setAttribute('d', finger); $('flick-finger').setAttribute('d', finger);
  $('flick-hand').setAttribute('transform', `translate(${dx} -26) rotate(${3 * p} 330 150)`);
}
function buildHand(id) {
  const skin = skinOf(id), limb = (d, w) => `<path d="${d}" fill="none" stroke="${INK}" stroke-width="${w + 8}" stroke-linecap="round" stroke-linejoin="round"/><path d="${d}" fill="none" stroke="${skin}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
  $('flick-hand').innerHTML = `<path d="M338 104H1400V214H338Z" fill="${sleeveOf(id)}" stroke="${INK}" stroke-width="4"/><path d="M334 96H356V222H334Z" fill="#fffdf7" stroke="${INK}" stroke-width="4" stroke-linejoin="round"/>`
    + limb('M286 196L262 204L276 214', 22) + limb('M282 178L248 186L262 200', 23)
    + `<path d="M264 96C290 84 326 98 338 108V210C318 222 288 220 274 204C262 188 250 108 264 96Z" fill="${skin}" stroke="${INK}" stroke-width="4"/>`
    + `<path id="flick-finger-ink" fill="none" stroke="${INK}" stroke-width="34" stroke-linecap="round" stroke-linejoin="round"/><path id="flick-finger" fill="none" stroke="${skin}" stroke-width="26" stroke-linecap="round" stroke-linejoin="round"/>`
    + limb('M300 176C286 186 272 182 262 166', 25);
  hand(0, 0, 0);
}

export function flickStage({ nameOf, send, thump, buzz }) {
  let state = null, game = 0, seen = 0, done = 0, striking = false, hold = null, handOf = '', headKey = '', frame = 0;
  const loser = () => state.players.find(p => p.id === state.game.loser);

  function drawHead(bumps, mood) {
    const key = `${state.game.loser}:${bumps}:${mood}`;
    if (key !== headKey) { headKey = key; $('flick-head').innerHTML = headInner(state.game.loser, bumps, mood); }
  }
  const gauge = p => { $('flick-mark').style.left = `${p * 100}%`; };
  function stop() { cancelAnimationFrame(frame); hold = null; $('flick-go').classList.remove('held'); }
  function start(mine, at) {
    hold = { mine, at, tempo: state.game.flick.tempo };
    const step = now => {
      if (!hold) return;
      const ms = Math.max(0, now - hold.at), p = pull(ms, hold.tempo);
      gauge(p); hand(p, 0, 34 * p + (p > .6 ? Math.sin(now / 14) * 2.5 * p : 0));
      if (ms < MAX_HOLD) frame = requestAnimationFrame(step); else if (hold.mine) release(hold.at + MAX_HOLD);
    };
    frame = requestAnimationFrame(step);
  }

  async function strike(hit, total) {
    striking = true;
    const before = total - hit.bumps, landed = hit.bumps > 0;
    const { power } = hit, short = landed ? 0 : 62; // слабый удар до лба не достаёт
    stop(); if (!hit.skip) gauge(power);
    drawHead(before, 'scared');
    if (hit.skip) $('flick-word').textContent = 'Пропуск';
    else {
      const from = performance.now();
      await new Promise(ok => { const step = now => { const k = Math.min(1, Math.max(0, now - from) / 80); hand(power * (1 - k), k, 34 * power * (1 - k) + (short - 6) * k); if (k < 1) requestAnimationFrame(step); else ok(); }; requestAnimationFrame(step); });
      if (landed) {
        const strong = hit.bumps > 1;
        thump(power); buzz(strong ? [90, 40, 220] : [130]);
        drawHead(total, 'hit');
        $('flick').classList.add(strong ? 'boom' : 'bam');
        $('flick-word').textContent = strong ? 'В ЯБЛОЧКО!' : 'БАМ!';
      } else { thump(0); $('flick-word').textContent = power > .4 ? 'Погладил' : 'Мимо'; }
    }
    $('flick-word').classList.toggle('soft', !landed); $('flick-word').classList.add('on');
    await wait(1150);
    $('flick').classList.remove('boom', 'bam'); $('flick-word').classList.remove('on');
    striking = false; gauge(0);
    if (state) render(state);
  }

  function release(at) {
    if (!hold?.mine) return;
    const ms = Math.max(0, at - hold.at), power = pull(ms, hold.tempo), bumps = bumpsFor(power);
    done = game; seen++;
    strike({ power, bumps }, loser().bumps + bumps); // не ждём сервер: он посчитает так же
    send('flick', { ms });
  }
  const canFlick = () => state?.status === 'flicks' && state.game.flick.by === state.me.id && done !== game && !striking && !hold;
  const press = e => { if (!canFlick()) return; e.preventDefault(); $('flick-go').classList.add('held'); $('flick-go').textContent = 'Тяните…'; start(true, e.timeStamp); send('aim'); };
  const go = $('flick-go');
  go.addEventListener('pointerdown', e => { if (e.button) return; try { go.setPointerCapture(e.pointerId); } catch { /* палец уже поднят */ } press(e); });
  for (const type of ['pointerup', 'pointercancel']) go.addEventListener(type, e => release(e.timeStamp));
  go.addEventListener('contextmenu', e => e.preventDefault());
  go.addEventListener('keydown', e => { if ([' ', 'Enter'].includes(e.key)) { e.preventDefault(); if (!e.repeat) press(e); } });
  go.addEventListener('keyup', e => { if ([' ', 'Enter'].includes(e.key)) release(e.timeStamp); });

  function render(next) {
    state = next;
    const on = state && ['flicks', 'finished'].includes(state.status) && loser();
    $('flick').hidden = !on;
    if (!on) { stop(); game = 0; return; }
    const { me, game: { flick } } = state, mineHead = state.game.loser === me.id;
    if (game !== state.gameNo) { game = state.gameNo; seen = flick.hits.length; done = 0; stop(); gauge(0); }
    const fresh = flick.hits.slice(seen); seen = Math.max(seen, flick.hits.length);
    if (fresh.length) strike(fresh.at(-1), loser().bumps);
    if (striking) { go.disabled = true; return; }

    const by = flick.by, my = by === me.id && done !== game;
    if (by && by !== handOf) { handOf = by; buildHand(by); }
    else if (by && !hold) hand(0, 0, 0); // после прошлого удара палец снова согнут
    if (!hold) drawHead(loser().bumps, by ? 'scared' : 'sore');
    if (flick.aiming && !hold && by !== me.id) start(false, performance.now());
    if (!flick.aiming && hold && !hold.mine) stop();
    $('flick-title').textContent = mineHead ? 'Подставляйте лоб' : `Проигрывает ${nameOf(state.game.loser)}`;
    $('flick-turn').textContent = !by ? '' : by === me.id ? 'Ваш щелбан' : `Щелбан ставит ${nameOf(by)}`;
    go.hidden = !my; go.disabled = false;
    if (my && !hold) go.textContent = 'Зажмите и тяните';
    $('flick-note').textContent = my ? 'Отпустите, когда метка в жёлтой зоне' : mineHead && by ? 'Терпите' : '';
  }
  $('flick-zone').style.left = `${HIT * 100}%`; $('flick-best').style.left = `${PERFECT * 100}%`;
  buildHand('p1');
  return render;
}
