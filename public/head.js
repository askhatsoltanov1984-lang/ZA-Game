// Голова игрока рисуется из его id: у каждого своя, у всех за столом одинаковая. Шишки на лбу — сколько раз проиграл.

const SKIN = ['#f3c9a0', '#e8b48a', '#d79a6d', '#f7d7b8'];
const HAIR = ['#231a17', '#4a2c1a', '#7a3f1d', '#8d9499', '#17212b'];
const INK = '#2a1a16';
const num = id => Number(id.slice(1)); // p1, p2… — соседи за столом получаются разными
export const skinOf = id => SKIN[(num(id) * 3 + (num(id) >> 2)) % SKIN.length];
export const sleeveOf = id => ['#b4233c', '#0f6472', '#5b3a8c', '#20603d', '#c4591a', '#1d3f8f'][num(id) % 6];

// Шишки стоят на лбу рядами по пять, снизу вверх. После третьего ряда лоб растёт, чтобы все поместились.
const ROW = 5, STEP = 20;
const rowsOf = bumps => Math.ceil(bumps / ROW);
export const tall = bumps => STEP * Math.max(0, Math.min(8, rowsOf(bumps)) - 3);
function bumpsOnBrow(bumps) {
  const rows = rowsOf(bumps), k = Math.min(1, 8 / rows);
  return Array.from({ length: bumps }, (_, i) => {
    const row = Math.floor(i / ROW), inRow = Math.min(ROW, bumps - row * ROW);
    const x = 100 + (i % ROW - (inRow - 1) / 2) * 23, y = 85 - row * STEP * k;
    return `<g class="bump${i === bumps - 1 ? ' last' : ''}"><circle cx="${x}" cy="${y}" r="${9.6 * k}" fill="#ee7a63" stroke="#8f2c20" stroke-width="2.6"/><ellipse cx="${x - 3}" cy="${y - 3.5 * k}" rx="3" ry="${2.2 * k}" fill="#ffd9cc"/></g>`;
  }).join('');
}
const face = h => `M100 ${18 - h}C150 ${18 - h} 173 ${56 - h} 173 100C173 132 164 152 150 172C138 189 120 198 100 198C80 198 62 189 50 172C36 152 27 132 27 100C27 ${56 - h} 50 ${18 - h} 100 ${18 - h}Z`;
const hairs = [
  c => `<path d="M92 20C88 6 80 4 76 8M100 18C100 2 108 0 112 4M108 20C114 8 124 8 126 14" fill="none" stroke="${c}" stroke-width="4" stroke-linecap="round"/>`,
  c => `<path d="M26 104C20 40 54 8 100 8C146 8 180 40 174 104C170 82 166 66 156 52C120 40 80 40 44 52C34 66 30 82 26 104Z" fill="${c}"/>`,
  c => `<path d="M28 112C14 100 14 66 34 54C36 76 34 92 28 112ZM172 112C186 100 186 66 166 54C164 76 166 92 172 112Z" fill="${c}"/>`,
  c => `<path d="M70 26C74 4 108 -10 134 4C124 6 122 12 130 18C122 16 116 20 118 28C102 20 84 20 70 26Z" fill="${c}"/>`,
  c => [[44, 46], [62, 28], [84, 18], [106, 16], [128, 22], [148, 36], [160, 54], [34, 66]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="16" fill="${c}"/>`).join(''),
];
const line = (d, w = 5) => `<path d="${d}" fill="none" stroke="${INK}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
const eyes = (dx, dy, r = 13) => [70, 130].map(x => `<ellipse cx="${x}" cy="126" rx="${r}" ry="${r + 2}" fill="#fff" stroke="${INK}" stroke-width="3"/><circle cx="${x + dx}" cy="${126 + dy}" r="6" fill="${INK}"/>`).join('');
const MOODS = {
  calm: () => eyes(0, 1) + line('M56 106C62 100 76 100 82 105M118 105C124 100 138 100 144 106') + line('M80 172C92 178 108 178 120 172'),
  scared: () => eyes(5, -6, 15) + line('M52 104C58 94 74 92 82 98M118 98C126 92 142 94 148 104') + line('M74 174C80 166 86 180 93 172C100 164 107 180 114 172C119 167 123 170 126 174') + '<path d="M168 96C178 110 178 120 169 121C160 120 160 110 168 96Z" fill="#8fd6ff" stroke="#2f7ea8" stroke-width="2"/>',
  hit: () => line('M56 114L82 126L56 138M144 114L118 126L144 138', 7) + `<path d="M72 164C80 156 120 156 128 164C130 186 118 192 100 192C82 192 70 186 72 164Z" fill="#6d1522" stroke="${INK}" stroke-width="4"/><path d="M84 184C90 174 110 174 116 184C110 190 90 190 84 184Z" fill="#f0788a"/>`,
  sore: () => eyes(0, 4) + line('M56 110C64 100 74 98 82 98M118 98C126 98 136 100 144 110') + line('M80 178C90 168 110 168 120 178') + '<path d="M62 142C70 154 69 162 62 163C55 162 54 154 62 142Z" fill="#8fd6ff" stroke="#2f7ea8" stroke-width="2"/>',
};

/** Содержимое svg с полем 200×210, лоб может быть выше на tall(bumps). */
export function headInner(id, bumps, mood = bumps >= 5 ? 'sore' : 'calm') {
  const n = num(id), skin = skinOf(id), hair = HAIR[n * 2 % HAIR.length], h = tall(bumps);
  return `<ellipse cx="27" cy="124" rx="13" ry="19" fill="${skin}" stroke="${INK}" stroke-width="4"/><ellipse cx="173" cy="124" rx="13" ry="19" fill="${skin}" stroke="${INK}" stroke-width="4"/>`
    + `<path d="${face(h)}" fill="${skin}" stroke="${INK}" stroke-width="4"/><g transform="translate(0 ${-h})">${hairs[n % hairs.length](hair)}</g>`
    + `<ellipse cx="52" cy="152" rx="12" ry="7" fill="#e2563f" opacity=".25"/><ellipse cx="148" cy="152" rx="12" ry="7" fill="#e2563f" opacity=".25"/>`
    + line('M98 132C90 148 92 152 104 151', 4) + MOODS[mood]() + bumpsOnBrow(bumps);
}
export const headBox = bumps => ({ y: -8 - tall(bumps), height: 214 + tall(bumps) });
export const headSvg = (id, bumps, mood) => { const { y, height } = headBox(bumps); return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 ${y} 200 ${height}" width="200" height="${height}" aria-hidden="true">${headInner(id, bumps, mood)}</svg>`; };
