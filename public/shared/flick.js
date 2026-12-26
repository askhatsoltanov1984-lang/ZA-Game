// Щелбан как поединок. Один тянет палец и целится, другой уворачивается.
// Единица длины — полный наклон головы вбок. Те же расчёты идут на сервере, в браузере и у ботов.

export const MAX_HOLD = 6_000;  // дольше палец не удержать
export const TIGHT = 0.82;      // отсюда палец дрожит и вот-вот сорвётся
const WEAK = 0.45, STRONG = 0.75;                 // сила: ниже — не больно, выше — может быть в яблочко
export const EAR = 0.91, FOREHEAD = 0.41;         // на сколько можно промахнуться: ухо, лоб
const CENTER = 0.16;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** Чем кончился удар силой power, пришедший в off от середины лба. */
export function strike(power, off) {
  if (off > EAR) return 'miss';
  if (off > FOREHEAD) return 'graze';
  if (power < WEAK) return 'weak';
  return power >= STRONG && off < CENTER ? 'bull' : 'bam';
}

/** Насколько больно: 0 — мимо или слабо, 2 — в яблочко. Шишка от этого не зависит, она одна за проигрыш. */
export const pain = kind => ({ bam: 1, bull: 2 })[kind] || 0;

/** Голова: dir — куда наклоняют, breath — сколько ещё шея выдержит, tired — выдохся и выпрямился. */
export const newHead = sway => ({ x: 0, dir: 0, breath: 1, tired: false, t: 0, sway });
const STEP = 10, LEAN_MS = 170, HOLD_MS = 900, REST_MS = 1_600;
export function advance(h, ms) {
  for (let left = clamp(ms, 0, 10_000); left > 0; left -= STEP) {
    const dt = Math.min(STEP, left);
    h.t += dt;
    h.breath = clamp(h.breath + (h.dir && !h.tired ? -dt / HOLD_MS : dt / REST_MS), 0, 1);
    if (h.breath === 0) h.tired = true; else if (h.breath >= .5) h.tired = false;
    h.x += clamp((h.tired ? 0 : h.dir) - h.x, -dt / LEAN_MS, dt / LEAN_MS);
  }
  return h;
}
/** Где голова сейчас. Прямо она тоже немного качается, чтобы в яблочко попадали вовремя. */
export const headX = h => h.x + 0.24 * (1 - Math.abs(h.x)) * Math.sin(h.t * 2 * Math.PI / h.sway);

/** План бота: натянуть, иногда обманно приотпустить, подержать. Перед ударом рука выдаёт себя рывком. */
const TELL = 430; // успеть заметить и наклониться
export function botPlan(random) {
  const top = .77 + random(20) / 100, keys = [[0, 0], [450 + random(500), top]];
  const at = ms => keys.at(-1)[0] + ms;
  if (random(10) < 4) { keys.push([at(150 + random(300)), top], [at(260), top + .04]); keys.push([at(160), .4 + random(20) / 100]); keys.push([at(200 + random(250)), top]); }
  const jerk = at(100 + random(1_100));
  keys.push([jerk, top - .05], [jerk + TELL / 4, top + .04]);
  return { keys, end: jerk + TELL, chase: random(10) < 3, patient: random(10) < 4 };
}
export function planAt(keys, t) {
  const i = keys.findIndex(k => k[0] > t);
  if (i < 0) return keys.at(-1)[1];
  const [a, b] = [keys[i - 1], keys[i]];
  return a[1] + (b[1] - a[1]) * (t - a[0]) / (b[0] - a[0]);
}
