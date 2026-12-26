// Щелбан. Палец натягивается, доходит до предела и слабеет, снова и снова, каждый раз быстрее.
// Сервер считает удар этой же функцией по времени удержания, поэтому силу подделать нельзя.

export const MAX_HOLD = 5_000;  // дольше палец не удержать
export const HIT = 0.85;        // слабее — просто погладил
export const PERFECT = 0.95;    // отсюда — в яблочко

/** Сила 0..1 через ms миллисекунд. tempo — за сколько палец натягивается в первый раз. */
export function pull(ms, tempo) {
  if (!(ms > 0) || ms >= MAX_HOLD) return 0;
  let left = ms, half = tempo, up = true;
  while (left > half) { left -= half; half = Math.max(260, half * 0.85); up = !up; }
  return up ? left / half : 1 - left / half;
}

/** Сколько шишек вскочит. */
export const bumpsFor = power => (power >= PERFECT ? 2 : power >= HIT ? 1 : 0);
