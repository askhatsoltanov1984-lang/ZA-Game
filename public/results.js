// Картинка с итогами: голова, имя и шишки каждого, кто играл.
import { headBox, headSvg } from './head.js';

const W = 1080, PAD = 40, TOP = 270;

const picture = src => new Promise((ok, no) => { const img = new Image(); img.onload = () => ok(img); img.onerror = no; img.src = src; });
function fit(c, text, width) {
  if (c.measureText(text).width <= width) return text;
  const chars = [...text];
  while (chars.length && c.measureText(`${chars.join('')}…`).width > width) chars.pop();
  return `${chars.join('')}…`;
}

export async function drawResults(players, games, bumpsText) {
  const cols = players.length <= 4 ? 2 : 3, cell = (W - 2 * PAD) / cols, size = cols === 2 ? 360 : 260;
  const heads = await Promise.all(players.map(p => picture(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(headSvg(p.id, p.bumps))}`)));
  // Без сети шрифты не придут — рисуем системными.
  await Promise.race([Promise.all(['800 90px Unbounded', '600 40px "Golos Text"'].map(f => document.fonts.load(f, 'Ая1'))).catch(() => {}), new Promise(ok => setTimeout(ok, 1500))]);

  const rows = [];
  for (let i = 0; i < players.length; i += cols) rows.push(players.slice(i, i + cols));
  const heightOf = p => size * headBox(p.bumps).height / 200, rowHeight = row => Math.max(...row.map(heightOf)) + 160;
  const canvas = document.createElement('canvas'), c = canvas.getContext('2d');
  canvas.width = W; canvas.height = Math.ceil(TOP + rows.reduce((sum, r) => sum + rowHeight(r), 0) + 20);

  c.fillStyle = '#0f6472'; c.fillRect(0, 0, W, canvas.height);
  c.fillStyle = '#b4233c'; c.fillRect(0, 0, W, 210);
  c.fillStyle = '#ffc83d'; c.fillRect(0, 210, W, 10);
  c.fillStyle = '#fff'; c.textBaseline = 'alphabetic';
  c.font = '800 110px Unbounded, system-ui, sans-serif'; c.fillText('ZA', PAD + 20, 145);
  c.textAlign = 'right'; c.font = '600 40px "Golos Text", system-ui, sans-serif';
  c.fillText(`Сыграно партий: ${games}`, W - PAD - 20, 100);
  c.fillText(new Date().toLocaleDateString('ru', { day: 'numeric', month: 'long', year: 'numeric' }), W - PAD - 20, 155);

  c.textAlign = 'center';
  let y = TOP, n = 0;
  for (const row of rows) {
    const base = y + rowHeight(row) - 160, left = (W - row.length * cell) / 2; // головы ряда стоят на одной линии
    row.forEach((p, i) => {
      const x = left + (i + .5) * cell, h = heightOf(p);
      c.drawImage(heads[n++], x - size / 2, base - h, size, h);
      c.fillStyle = '#fff'; c.font = `600 ${cols === 2 ? 44 : 36}px "Golos Text", system-ui, sans-serif`;
      c.fillText(fit(c, p.name, cell - 20), x, base + 54);
      c.fillStyle = '#ffc83d'; c.font = `800 ${cols === 2 ? 34 : 28}px Unbounded, system-ui, sans-serif`;
      c.fillText(p.bumps ? bumpsText(p.bumps) : 'Без шишек', x, base + 104);
    });
    y += rowHeight(row);
  }
  return canvas;
}
