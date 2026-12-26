// Звук и отдача. Телефон разрешает звук только после касания, поэтому включаем его на каждом жесте.
let ctx, out, muted = () => false;
export const muteWhen = test => { muted = test; };
function unlock() {
  try {
    // Иначе айфон глушит звук беззвучным режимом. Выключили звук в игре — не мешаем чужой музыке.
    if (navigator.audioSession) navigator.audioSession.type = muted() ? 'ambient' : 'playback';
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      const squash = ctx.createDynamicsCompressor(); squash.threshold.value = -14; squash.ratio.value = 6; squash.attack.value = .001;
      out = ctx.createGain(); out.gain.value = 1.5; const vol = ctx.createGain(); vol.gain.value = .55; out.connect(squash).connect(vol).connect(ctx.destination);
    }
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
  } catch { /* без звука */ }
}
for (const type of ['pointerdown', 'pointerup', 'touchend', 'click']) addEventListener(type, unlock, { passive: true, capture: true });
export const soundOn = () => ctx?.state === 'running';

function tone(from, to, time, gain, type = 'sine', at = 0) {
  if (!ctx || muted()) return;
  const t = ctx.currentTime + at, osc = ctx.createOscillator(), g = ctx.createGain();
  osc.type = type; osc.frequency.setValueAtTime(from, t); osc.frequency.exponentialRampToValueAtTime(to, t + time);
  g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(.001, t + time);
  osc.connect(g).connect(out); osc.start(t); osc.stop(t + time + .02);
}
function noise(time, gain, freq, type = 'highpass', at = 0) {
  if (!ctx || muted()) return;
  const t = ctx.currentTime + at, n = Math.ceil(ctx.sampleRate * time), buffer = ctx.createBuffer(1, n, ctx.sampleRate), d = buffer.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n) ** 2;
  const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
  src.buffer = buffer; f.type = type; f.frequency.value = freq; g.gain.value = gain; src.connect(f).connect(g).connect(out); src.start(t);
}
/** Короткие ноты: ваш ход, звук включён. */
export const beep = (...notes) => notes.forEach((freq, i) => tone(freq, freq, .2, .22, 'triangle', i * .1));
/** Щелчок натяжения: чем сильнее, тем выше. */
export const tick = u => { tone(180 + 520 * u, 120 + 420 * u, .045, .25 + .35 * u, 'triangle'); noise(.02, .15 + .2 * u, 2500); };
export const whoosh = () => noise(.11, .5, 900, 'bandpass');
export function smack(power, strong) {
  noise(.05, 1.2, 1800); noise(.09, 1, 700, 'bandpass');
  tone(330, 95, .17, 1.1, 'triangle'); tone(170, 70, .24, 1.3); // низ на полной громкости слегка трясёт корпус
  if (strong) { tone(170, 165, .3, .8, 'square', .02); tone(620, 240, .5, .45, 'triangle', .1); tone(950, 420, .32, .35, 'sawtooth', .13); }
  else tone(780, 430, .2, .3, 'sawtooth', .1);
}

let vib = null; // null — не пробовали, true — принял, false — отказ
export const vibration = () => vib;
export function buzz(pattern) { if (navigator.vibrate) { const ok = navigator.vibrate(pattern); if (pattern !== 0) vib = ok; } }
/** Айфоны до iOS 26.4: толчок даёт системный переключатель, но только прямо в момент касания. */
export function tapSwitch() {
  if (navigator.vibrate) return;
  const label = document.createElement('label'), input = document.createElement('input');
  label.style.display = 'none'; input.type = 'checkbox'; input.setAttribute('switch', ''); label.append(input); document.body.append(label); label.click(); label.remove();
}
