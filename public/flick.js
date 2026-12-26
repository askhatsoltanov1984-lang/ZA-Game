// Сцена щелбанов. Бьющий тянет палец на себя, целится и отпускает, проигравший уворачивается, остальные смотрят.
// Свои движения видны сразу, чужие приходят через move(). Попал или нет, решает стол.
import { EAR, FOREHEAD, MAX_HOLD, TIGHT, advance, headX, newHead, pain } from './shared/flick.js';
import { headInner, skinOf, sleeveOf, tall } from './head.js';
import { beep, buzz, smack, tapSwitch, tick, whoosh } from './sound.js';

const $ = id => document.getElementById(id), INK = '#2a1a16';
const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), mix = (a, b, k) => a + (b - a) * k;
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const FLY = 80, REST = 1250, LOST = 2500;
const WORDS = { bull: 'В ЯБЛОЧКО!', bam: 'БАМ!', graze: 'Вскользь', miss: 'Мимо!', weak: 'Слабо', slip: 'Сорвалось!', skip: 'Пропуск' };

export function flickStage({ nameOf, send }) {
  const stage = $('flick');
  let W, H, s, K, L, drag, topY, reach, big;           // размеры сцены
  let state = null, running = false, gameNo = 0, seen = 0, turnAt = 0, by = null, bumps = 0;
  let openAt = 0;                                       // сцена выезжает не сразу
  let mode = 'idle', clock = 0, last = 0, t0 = 0;       // idle → pull (тяну сам) или watch (тянет другой) → fly → rest
  let u = 0, to = 0, want = { u: 0, to: 0 };            // натяжение, прицел и то, куда их ведёт чужая рука
  let from = null, keys = null, aimed = false, sentAt = 0, sent = '', tense = 0, slipAt = 1, notch = 0;
  let wish = 0;                                          // куда проигравший наклоняет голову сейчас
  let shot = null, head = newHead(1500), ease = null, faceKey = '', shake = 0, flash = 0, stars = [];
  const kick = { x: 0, y: 0, r: 0, vx: 0, vy: 0, vr: 0 };
  const loser = () => state.players.find(p => p.id === state.game.loser);
  const iHit = () => state?.status === 'flicks' && state.game.flick.by === state.me.id, iDodge = () => state?.game.loser === state?.me.id;

  // ── Рисунок ──

  function layout() {
    ({ width: W, height: H } = stage.getBoundingClientRect());
    if (!W) return;
    $('flick-svg').setAttribute('viewBox', `0 0 ${W} ${H}`);
    const extra = state ? tall(loser().bumps) : 0;
    s = Math.min(W * .47 / 200, H * .3 / (210 + extra), 1.5); reach = 108 * s; big = clamp(H / 760, .6, 1.1);
    L = clamp(H * .16, 62, 135); topY = Math.max(H * .12, 56) + extra * s; K = { x: W / 2, y: H * .6 }; drag = clamp(H * .3, 100, 260);
    $('flick-breath').style.top = `${topY - extra * s - 15}px`;
    drawArm();
  }
  function drawArm() {
    const id = shot?.by || by;
    if (!W || !id) return;
    const skin = skinOf(id), limb = (d, w) => `<path d="${d}" fill="none" stroke="${INK}" stroke-width="${w + 8}" stroke-linecap="round"/><path d="${d}" fill="none" stroke="${skin}" stroke-width="${w}" stroke-linecap="round"/>`;
    $('flick-arm').innerHTML = `<g transform="translate(${K.x} ${K.y}) scale(${big})">`
      + `<path d="M-4 170H128L150 1400H-26Z" fill="${sleeveOf(id)}" stroke="${INK}" stroke-width="4"/><path d="M-12 148H136V184H-12Z" fill="#fffdf7" stroke="${INK}" stroke-width="4" stroke-linejoin="round"/>`
      + limb('M-4 104C-34 86 -42 58 -34 26', 30)
      + `<path d="M-22 4C-24 -18 20 -22 30 -10C40 -24 66 -22 72 -8C84 -18 108 -14 112 2C126 -4 144 6 142 24C142 70 134 110 128 152H-4C-8 110 -22 50 -22 4Z" fill="${skin}" stroke="${INK}" stroke-width="4" stroke-linejoin="round"/>`
      + `<path d="M31 -6C34 6 33 16 30 24M73 -4C76 8 75 18 72 26M112 6C114 16 113 24 110 32" fill="none" stroke="${INK}" stroke-width="3.5" stroke-linecap="round"/></g>`;
    $('finger').setAttribute('stroke', skin); $('tip').dataset.skin = skin;
  }
  function finger(tip, bend) {
    const top = k => K.y - L * k, c1 = [mix(K.x, tip.x, .33), mix(K.y, tip.y, .33)], c2 = [mix(K.x, tip.x, .66), mix(K.y, tip.y, .66)];
    if (bend) { c1[0] = K.x - 12 * bend; c1[1] = top(.33 + .75 * bend); c2[0] = tip.x + 12 * bend; c2[1] = top(.66 + .42 * bend); }
    const d = `M${K.x} ${K.y + 6}C${c1} ${c2} ${tip.x} ${tip.y}`, width = 38 * big, r = width / 2 * (1 + .42 * bend);
    $('finger-ink').setAttribute('d', d); $('finger').setAttribute('d', d); $('finger-ink').setAttribute('stroke-width', width + 8); $('finger').setAttribute('stroke-width', width);
    for (const [id, rr] of [['tip-ink', r + 4], ['tip', r]]) { $(id).setAttribute('cx', tip.x); $(id).setAttribute('cy', tip.y); $(id).setAttribute('r', rr); }
    $('nail').style.display = bend > .25 ? 'none' : ''; $('nail').setAttribute('cx', tip.x); $('nail').setAttribute('cy', tip.y + 2);
    const { skin } = $('tip').dataset, hot = Math.round(Math.max(0, bend - .55) / .45 * 65); // палец наливается красным
    $('tip').setAttribute('fill', hot ? `color-mix(in srgb, #e2412c ${hot}%, ${skin})` : skin);
  }
  const pulled = (k, side) => { const e = 1 - (1 - k) ** 1.5; return { x: K.x + 52 * big * e - side * reach * .5, y: K.y - L + (L + drag * .72) * e }; };
  function face(mood) { const key = `${state.game.loser}${mood}${bumps}`; if (key !== faceKey) { faceKey = key; $('flick-head').innerHTML = headInner(state.game.loser, bumps, mood); } }
  function say(text, soft) { const w = $('flick-word'); w.className = ''; w.textContent = text; void w.offsetWidth; w.className = soft ? 'on soft' : 'on'; $('flick-title').className = 'off'; }

  // ── Бью ──

  const grab = () => { mode = 'pull'; aimed = false; tense = 0; notch = 0; slipAt = .9 + Math.random() * .8; t0 = clock; stage.classList.add('pulling'); $('flick-hint').textContent = ''; };
  function let_go(slip) {
    from = keys = null; stage.classList.remove('pulling');
    if (u < .12) { mode = 'idle'; if (aimed) send('pull', { u: 0, to: 0 }); u = to = 0; return; } // просто коснулся
    shot = { by, u0: u, to0: to, to, hit: null, done: false };
    mode = 'fly'; t0 = clock; whoosh(); tapSwitch(); // айфон принимает толчок только внутри касания
    send('flick', { u, to, slip });
  }
  function steer(dx, dy) { u = clamp(dy / drag, 0, 1); to = clamp(-dx * 1.1 / reach, -1.25, 1.25); }

  // ── Уворачиваюсь ──

  function lean(dir) {
    if (wish === dir) return;
    wish = dir;
    if (mode !== 'fly' && mode !== 'rest') { head.dir = dir; send('lean', { dir }); }
    if (dir) { buzz(12); $('flick-hint').textContent = ''; }
    for (const b of $('flick-dodge').children) b.classList.toggle('on', Number(b.dataset.dir) === dir);
  }
  const half = e => (e.clientX - stage.getBoundingClientRect().left < W / 2 ? -1 : 1);

  stage.addEventListener('pointerdown', e => {
    if (e.button || !state || from || performance.now() < openAt) return;
    const hit = iHit() && mode === 'idle';
    if (!hit && !iDodge()) return;
    try { stage.setPointerCapture(e.pointerId); } catch { /* палец уже поднят */ }
    from = { id: e.pointerId, x: e.clientX, y: e.clientY, hit };
    if (hit) grab(); else lean(half(e));
  });
  stage.addEventListener('pointermove', e => {
    if (e.pointerId !== from?.id) return;
    if (!from.hit) lean(half(e)); else if (mode === 'pull') steer(e.clientX - from.x, e.clientY - from.y);
  });
  const up = e => {
    if (e.pointerId !== from?.id) return;
    const { hit } = from; from = null;
    if (!hit) return lean(0);
    if (mode !== 'pull') return;
    if (e.type === 'pointercancel') u = 0; // звонок или жест системы — не удар
    let_go(false);
  };
  stage.addEventListener('pointerup', up); stage.addEventListener('pointercancel', up);
  // С клавиатуры: стрелки вбок, пробел тянет и отпускает
  const KEY = { ArrowLeft: -1, ArrowRight: 1 };
  addEventListener('keydown', e => {
    if (!running || document.querySelector('dialog[open]') || e.repeat) return;
    if (e.key === ' ' && iHit() && mode === 'idle' && !from) { e.preventDefault(); grab(); keys = { dir: 0 }; }
    else if (e.key in KEY && keys) keys.dir = KEY[e.key];
    else if (e.key in KEY && iDodge() && !from) lean(KEY[e.key]);
  });
  addEventListener('keyup', e => {
    if (e.key === ' ' && keys && mode === 'pull') let_go(false);
    else if (e.key in KEY && keys) keys.dir = 0;
    else if (e.key in KEY && iDodge() && !from) lean(0);
  });
  addEventListener('resize', () => { if (running) layout(); });

  // ── Удар ──

  function land() {
    const { hit } = shot, touch = Math.abs(hit.to - hit.x) <= EAR && hit.kind !== 'slip', got = pain(hit.kind), side = Math.sign(hit.x - hit.to) || 1;
    shot.done = true; t0 = clock; mode = 'rest';
    const dodged = !got && !['weak', 'slip'].includes(hit.kind) && Math.abs(hit.x) > .45;
    say(dodged ? (iDodge() ? 'Увернулись!' : 'Увернулся!') : WORDS[hit.kind], !got);
    if (!touch) return;
    const hard = got ? .45 + hit.power * (got > 1 ? .95 : .6) : .2;
    kick.vy -= 900 * hard; kick.vx += 520 * hard * side; kick.vr += (got > 1 ? 520 : 330) * hard * side;
    smack(hit.power, got > 1);
    if (!got) return buzz(25);
    buzz(got > 1 ? [120, 40, 260] : [150]);
    shake = got > 1 ? 16 : 8; flash = got > 1 ? .85 : .45;
    const n = got > 1 ? 12 : 6, x = W / 2 + hit.to * reach, y = topY + 62 * s;
    stars = Array.from({ length: n }, (_, i) => { const a = (i + Math.random() * .5) / n * 6.28, v = 260 + Math.random() * 260; return { x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 120, r: 10 + Math.random() * 10, life: 1 }; });
  }
  function nextTurn() {
    const keep = shot?.hit?.x ?? (head ? headX(head) : 0);
    ease = { x: keep, at: clock };
    const gained = shot && state.status === 'finished' && loser().bumps > bumps; // отбили все — вот и шишка
    mode = 'idle'; shot = null; u = to = 0; want = { u: 0, to: 0 }; notch = 0; bumps = loser().bumps;
    head = advance(newHead(state.game.flick.sway), performance.now() - turnAt); head.dir = wish;
    if (wish && iDodge()) send('lean', { dir: wish });
    by = state.game.flick.by || by; drawArm(); $('flick-word').className = ''; caption();
    stage.classList.toggle('done', Boolean(gained));
    if (gained) { layout(); say('+1 шишка'); beep(262, 392); buzz(80); }
  }
  function caption() {
    const { flick } = state.game, hitter = iHit(), victim = iDodge() && Boolean(flick.by);
    stage.classList.toggle('hitter', hitter); stage.classList.toggle('victim', victim);
    $('flick-title').className = '';
    $('flick-title').textContent = !flick.by ? '' : hitter ? `Ваш щелбан. ${nameOf(state.game.loser)} уворачивается` : `Бьёт ${nameOf(flick.by)}`;
    $('flick-hint').textContent = hitter ? 'Тяните палец вниз, на себя, и отпустите в лоб' : victim ? 'Уворачивайтесь! Держите стрелку' : '';
    $('flick-dodge').hidden = $('flick-breath').hidden = !victim;
  }

  function frame(now) {
    if (!running) return;
    const dt = Math.min(.05, (now - last) / 1000); last = now; clock += dt * 1000;
    if (W !== stage.clientWidth || H !== stage.clientHeight) layout();
    if (!W) return requestAnimationFrame(frame);
    if (mode !== 'rest') advance(head, dt * 1000);
    let hx = headX(head), aim = 0;

    if (mode === 'pull') {
      if (keys) { u = Math.min(.95, u + dt * .9); to = clamp(to + keys.dir * dt * 2.2, -1.25, 1.25); }
      if (u > .12 && !aimed) { aimed = true; send('aim'); }
      const key = `${u.toFixed(2)} ${to.toFixed(2)}`;
      if (aimed && key !== sent && now - sentAt > 60) { sent = key; sentAt = now; send('pull', { u, to }); }
      tense = u > TIGHT ? tense + dt : Math.max(0, tense - dt * 2);
      if (tense > slipAt || clock - t0 > MAX_HOLD) let_go(true);
    } else if (mode === 'watch') { const k = 1 - Math.exp(-dt * 20); u = mix(u, want.u, k); to = mix(to, want.to, k); }
    if (mode === 'pull' || mode === 'watch') { const n = Math.floor(u * 11); if (n > notch) { tick(u); buzz(6 + n); } notch = n; }

    if (mode === 'idle') { const breathe = Math.sin(clock / 420) * 3; finger({ x: K.x + breathe * .4, y: K.y - L + breathe }, 0); }
    else if (mode === 'pull' || mode === 'watch') {
      const j = (u > TIGHT ? 3 + Math.min(5, 5 * tense / slipAt) : u * 1.6) * (calm ? .3 : 1), p = pulled(u, to);
      finger({ x: p.x + (Math.random() - .5) * 2 * j, y: p.y + (Math.random() - .5) * 2 * j }, u); aim = clamp((u - .1) * 3, 0, 1);
    } else {
      const { hit } = shot, target = hit ? hit.to : shot.to, near = !hit || Math.abs(target - hit.x) <= EAR;
      const p = pulled(shot.u0, shot.to0), far = { x: W / 2 + target * reach, y: topY + 62 * s + (near ? 8 : -20) };
      if (mode === 'fly') {
        const k = Math.min((clock - t0) / FLY, hit ? 1 : .93), e = k * k; // ответа стола ещё нет — палец почти долетел
        finger({ x: mix(p.x, far.x, e), y: mix(p.y, far.y, e) }, shot.u0 * (1 - e));
        if (hit) hx = mix(hx, hit.x, k);
        if (k === 1) land(); else if (clock - t0 > LOST) nextTurn();
      }
      if (mode === 'rest') {
        const a = (clock - t0) / 1000, back = clamp((a - .13) / .22, 0, 1), wob = Math.sin(a * 38) * 16 * Math.exp(-a * 5);
        if (hit.kind === 'skip') finger({ x: K.x, y: K.y - L }, 0); else finger({ x: mix(far.x, K.x, back) + (back ? wob : 0), y: mix(far.y, K.y - L, back) }, 0);
        hx = hit.x ?? hx;
        if (a * 1000 > REST) nextTurn();
      }
    }
    if (ease && mode !== 'rest') { const k = clamp((clock - ease.at) / 350, 0, 1); hx = mix(ease.x, hx, k); if (k === 1) ease = null; }

    // голова на пружине
    for (const [p, v, stiff, damp] of [['x', 'vx', 190, 11], ['y', 'vy', 190, 11], ['r', 'vr', 150, 9]]) { kick[v] += (-stiff * kick[p] - damp * kick[v]) * dt; kick[p] += kick[v] * dt; }
    const fight = mode === 'pull' || mode === 'watch' || mode === 'fly';
    face(mode === 'rest' && pain(shot.hit.kind) ? 'hit' : head.tired && fight ? 'sore' : fight ? 'scared' : bumps >= 5 ? 'sore' : 'calm');
    const cx = W / 2 + hx * reach + kick.x, cy = topY + kick.y, squash = clamp(-kick.y / 260, -.12, .16), dive = Math.abs(hx) * 14 * s;
    $('flick-head').setAttribute('transform', `translate(${cx} ${cy + dive + 200 * s}) rotate(${kick.r * .35 + hx * 13}) scale(${s * (1 + squash)} ${s * (1 - squash)}) translate(-100 -200)`);
    const ny = topY + dive + 176 * s, sx = W / 2 + hx * reach * .4;
    $('flick-shirt').setAttribute('d', `M${sx - 125 * s} ${topY + 272 * s}C${sx - 118 * s} ${topY + 222 * s} ${cx - 50 * s} ${ny + 34 * s} ${cx - 32 * s} ${ny + 6 * s}H${cx + 32 * s}C${cx + 50 * s} ${ny + 34 * s} ${sx + 118 * s} ${topY + 222 * s} ${sx + 125 * s} ${topY + 272 * s}Z`);

    $('flick-aim').style.opacity = aim * .9;
    if (aim) { const x = W / 2 + to * reach, y = topY + 62 * s, ring = $('aim-ring'); $('aim-line').setAttribute('d', `M${K.x} ${K.y - L * .9}L${x} ${y + 24}`); ring.setAttribute('cx', x); ring.setAttribute('cy', y); ring.setAttribute('r', 26 - 8 * u); ring.classList.toggle('on', Math.abs(to - hx) < FOREHEAD); }
    if (!$('flick-breath').hidden) { $('flick-breath').firstChild.style.transform = `scaleX(${head.breath})`; $('flick-breath').classList.toggle('tired', head.tired); }

    for (const p of stars) { p.vy += 900 * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt * 1.5; }
    stars = stars.filter(p => p.life > 0);
    $('flick-stars').innerHTML = stars.map(p => `<path transform="translate(${p.x} ${p.y}) rotate(${p.life * 400}) scale(${p.r / 10 * Math.min(1, p.life * 2)})" d="M0 -10L3 -3L10 -3L4 2L6 9L0 5L-6 9L-4 2L-10 -3L-3 -3Z" fill="#ffe04d" stroke="${INK}" stroke-width="1.6"/>`).join('');
    shake *= Math.exp(-dt * 9); flash *= Math.exp(-dt * 14);
    const q = calm ? 0 : shake; $('flick-svg').style.transform = q > .3 ? `translate(${(Math.random() - .5) * 2 * q}px, ${(Math.random() - .5) * 2 * q}px)` : '';
    $('flick-flash').style.opacity = calm ? 0 : flash; $('flick-red').style.opacity = (mode === 'pull' || mode === 'watch') && u > .6 ? (u - .6) * 1.6 : 0;
    requestAnimationFrame(frame);
  }

  return {
    /** Новое состояние стола. */
    render(next) {
      const on = next && ['flicks', 'finished'].includes(next.status) && next.players.some(p => p.id === next.game.loser);
      stage.hidden = !on;
      if (!on) { running = false; state = null; gameNo = 0; from = keys = null; return; }
      state = next;
      const { flick } = state.game;
      if (gameNo !== state.gameNo) {
        gameNo = state.gameNo; seen = flick.hits.length; turnAt = performance.now(); from = keys = null; wish = 0; by = flick.by || flick.hits.at(-1)?.by;
        openAt = turnAt + 900; shot = null; nextTurn(); ease = null; layout();
      }
      if (flick.hits.length > seen) {
        const hit = flick.hits.at(-1); seen = flick.hits.length; turnAt = performance.now(); if (!iDodge()) wish = 0;
        if (hit.kind === 'skip') { shot = { by: hit.by, hit, u0: 0, to0: 0, to: 0 }; from = keys = null; stage.classList.remove('pulling'); mode = 'rest'; t0 = clock; say(WORDS.skip, true); }
        else if (mode === 'fly' && !shot.hit) shot.hit = hit;
        else { shot = { by: hit.by, u0: hit.power, to0: hit.to, to: hit.to, hit }; mode = 'fly'; t0 = clock; whoosh(); drawArm(); }
      } else if (mode === 'watch' && !flick.aiming) { mode = 'idle'; u = to = 0; }
      if (mode === 'idle' || mode === 'pull' || mode === 'watch') { bumps = loser().bumps; if (mode === 'idle') caption(); }
      if (!running) { running = true; last = performance.now(); requestAnimationFrame(frame); }
    },
    /** Чужое движение: палец или голова. */
    move({ from: id, pull, lean: dir }) {
      if (!state) return;
      if (dir !== undefined && id === state.game.loser) { wish = dir; head.dir = dir; }
      if (pull && id === state.game.flick.by && (mode === 'idle' || mode === 'watch')) { want = pull; mode = 'watch'; tense = 0; $('flick-hint').textContent = ''; }
    },
  };
}
