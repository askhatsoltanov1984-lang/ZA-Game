// Правила ZA. Чистые функции: одинаковы на сервере, в браузере и у ботов.
// Карта — строка: ранг + масть ('4s', '10h') или джокер 'JOK1' / 'JOK2'.

export const RANKS = ['4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2', '3'];
export const SUITS = ['s', 'h', 'd', 'c'];
export const JOKER_VALUE = 14;
const STRAIGHT_TOP = 11; // туз: 2, 3 и джокер в стрите рангом быть не могут

export const DECK = [...RANKS.flatMap(r => SUITS.map(s => r + s)), 'JOK1', 'JOK2'];

export const isJoker = c => c === 'JOK1' || c === 'JOK2';
export const rankOf = c => (isJoker(c) ? 'JOK' : c.slice(0, -1));
export const suitOf = c => (isJoker(c) ? null : c.slice(-1));
export const valueOf = c => (isJoker(c) ? JOKER_VALUE : RANKS.indexOf(rankOf(c)) + 1);
export const sortCards = cards =>
  [...cards].sort((a, b) => valueOf(a) - valueOf(b) || SUITS.indexOf(suitOf(a)) - SUITS.indexOf(suitOf(b)));

const MANY = {
  4: 'четвёрок', 5: 'пятёрок', 6: 'шестёрок', 7: 'семёрок', 8: 'восьмёрок', 9: 'девяток', 10: 'десяток',
  J: 'вальтов', Q: 'дам', K: 'королей', A: 'тузов', 2: 'двоек', 3: 'троек',
};
const TYPE_ACC = { single: 'одну карту', pair: 'пару', straight: 'стрит', za: 'ЗА', po: 'ПО', vangog: 'ВанГог' };

function label(type, rank, length) {
  const name = RANKS[rank - 1];
  if (type === 'single') return rank === JOKER_VALUE ? 'Джокер' : name;
  if (type === 'pair') return rank === JOKER_VALUE ? 'Пара джокеров' : `Пара ${MANY[name]}`;
  if (type === 'straight') return `Стрит ${RANKS[rank - length]}–${name}`;
  if (type === 'za') return `ЗА ${MANY[name]}`;
  if (type === 'po') return `ПО ${MANY[name]}`;
  return `ВанГог ${RANKS[rank - 3]}–${RANKS[rank - 2]}–${name}`;
}

// slots — карты в том порядке, в каком они лежат на столе; as — кого изображает джокер.
function combo(type, rank, need, cards) {
  const normals = sortCards(cards.filter(c => !isJoker(c)));
  const jokers = cards.filter(isJoker);
  const slots = need.map(value => {
    const i = normals.findIndex(c => valueOf(c) === value);
    if (i >= 0) return { id: normals.splice(i, 1)[0] };
    return { id: jokers.shift(), as: value === JOKER_VALUE ? null : RANKS[value - 1] };
  });
  return { type, rank, length: cards.length, slots, label: label(type, rank, cards.length) };
}

/** Что за комбинация собрана. При выборе у джокеров всегда берётся старший вариант. null — не комбинация. */
export function detect(cards) {
  const n = cards.length;
  if (!n) return null;
  const values = cards.filter(c => !isJoker(c)).map(valueOf);
  const jokers = n - values.length;
  const same = new Set(values).size <= 1;

  if (n <= 4 && same) {
    if (!values.length) return n <= 2 ? combo(n === 1 ? 'single' : 'pair', JOKER_VALUE, Array(n).fill(JOKER_VALUE), cards) : null;
    return combo(['single', 'pair', 'za', 'po'][n - 1], values[0], Array(n).fill(values[0]), cards);
  }
  if (n === 6) {
    for (let top = RANKS.length; top >= 3; top--) {
      const trio = [top - 2, top - 1, top];
      if (values.every(v => trio.includes(v)) && trio.every(t => values.filter(v => v === t).length <= 2)) {
        return combo('vangog', top, trio.flatMap(v => [v, v]), cards);
      }
    }
  }
  if (n >= 4 && n <= STRAIGHT_TOP && new Set(values).size === values.length && Math.max(...values) <= STRAIGHT_TOP) {
    // Самое высокое окно длиной n, накрывающее все обычные карты.
    const start = Math.min(...values, STRAIGHT_TOP - n + 1);
    if (start >= 1 && start + n - 1 >= Math.max(...values)) {
      return combo('straight', start + n - 1, Array.from({ length: n }, (_, i) => start + i), cards);
    }
  }
  return null;
}

/** Можно ли положить move на table. null — можно, иначе причина отказа. */
export function whyNot(move, table) {
  if (!move) return 'Это не комбинация';
  if (!table) return null;
  const older = move.rank > table.rank;
  if (table.type === 'vangog') return move.type === 'vangog' && older ? null : 'ВанГог бьёт только старший ВанГог';
  if (move.type === 'vangog') return 'ВанГогом можно только начать круг';
  if (table.type === 'po') return move.type === 'po' && older ? null : 'ПО бьёт только старшее ПО';
  if (move.type === 'po') return null;
  if (table.type === 'za') return move.type === 'za' && older ? null : 'ЗА бьёт только старшее ЗА или ПО';
  if (move.type === 'za') return null;
  if (move.type !== table.type) return `На столе ${TYPE_ACC[table.type]} — нужно то же, но старше`;
  if (move.type === 'straight' && move.length !== table.length) return `Нужен стрит ровно из ${table.length} карт`;
  return older ? null : 'Нужно старше';
}

/** Все осмысленно разные ходы рукой hand по столу table (для подсказок и ботов). */
export function legalMoves(hand, table = null) {
  const jokers = hand.filter(isJoker);
  const by = new Map();
  for (const c of sortCards(hand)) if (!isJoker(c)) by.set(valueOf(c), [...(by.get(valueOf(c)) || []), c]);
  const sets = [];
  const take = need => {
    // need: [ранг, сколько]; недостающее закрывают джокеры
    const cards = [];
    for (const [value, count] of need) cards.push(...(by.get(value) || []).slice(0, count));
    const missing = need.reduce((sum, [, count]) => sum + count, 0) - cards.length;
    if (cards.length && missing <= jokers.length) sets.push([...cards, ...jokers.slice(0, missing)]);
  };
  for (const value of by.keys()) for (let count = 1; count <= 4; count++) take([[value, count]]);
  if (jokers.length) sets.push(jokers.slice(0, 1));
  if (jokers.length === 2) sets.push(jokers);
  for (let length = 4; length <= STRAIGHT_TOP; length++) {
    for (let start = 1; start + length - 1 <= STRAIGHT_TOP; start++) take(Array.from({ length }, (_, i) => [start + i, 1]));
  }
  for (let start = 1; start + 2 <= RANKS.length; start++) take([[start, 2], [start + 1, 2], [start + 2, 2]]);

  const seen = new Set();
  const moves = [];
  for (const cards of sets) {
    const move = detect(cards);
    const key = move && `${move.type}:${move.rank}:${move.length}`;
    if (!move || seen.has(key) || whyNot(move, table)) continue;
    seen.add(key);
    moves.push({ ...move, cards });
  }
  return moves;
}
