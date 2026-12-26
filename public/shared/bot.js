import { isJoker, legalMoves, valueOf } from './rules.js';

// Оценка руки: сколько «слабых ходов» ещё осталось. Меньше — лучше.
// Старшие карты, ЗА и ПО стоят дешевле: они сами забирают круг.
function groupCost(value, count) {
  if (count === 4) return 0.2;
  if (count === 3) return 0.45;
  if (value >= 12) return 0.5;
  if (value >= 10) return 0.8;
  return 1.1 - value * 0.01;
}

export function handCost(hand) {
  const counts = new Map();
  let jokers = 0;
  for (const c of hand) if (isJoker(c)) jokers++; else counts.set(valueOf(c), (counts.get(valueOf(c)) || 0) + 1);
  const groups = map => [...map].reduce((sum, [value, count]) => sum + (count ? groupCost(value, count) : 0), 0);
  let best = groups(counts);
  // Попробовать вынуть один стрит из рангов, где это выгодно.
  for (let start = 1; start <= 8; start++) {
    const rest = new Map(counts);
    for (let end = start; end <= 11 && rest.get(end); end++) {
      rest.set(end, rest.get(end) - 1);
      if (end - start >= 3) best = Math.min(best, 0.8 + groups(rest));
    }
  }
  return best + jokers * 0.25;
}

/** Ход бота: массив карт или null (пас). danger — у кого-то из соперников мало карт. */
export function chooseMove(hand, table, danger = false) {
  const moves = legalMoves(hand, table);
  if (!moves.length) return null;
  const before = handCost(hand);
  let best = null;
  for (const move of moves) {
    const used = new Set(move.cards);
    const rest = hand.filter(c => !used.has(c));
    if (!rest.length) return move.cards;
    let score = before - handCost(rest);
    score -= move.cards.filter(isJoker).length * 0.35;
    if (!table) score += move.cards.length * 0.04 - move.rank * 0.01 + (danger && move.cards.length > 1 ? 0.3 : 0);
    if (!best || score > best.score) best = { score, cards: move.cards };
  }
  if (!table) return best.cards;
  return best.score > (danger || hand.length <= 5 ? -0.6 : 0.15) ? best.cards : null;
}
