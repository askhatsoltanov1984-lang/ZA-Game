import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Room, GameError } from './public/shared/room.js';

const PORT = Number(process.env.PORT ?? 3000);
// STATE_FILE — переменная прежней версии на Railway: её папка и есть подключённый том.
const DATA_DIR = path.resolve(process.env.DATA_DIR || (process.env.STATE_FILE ? path.dirname(process.env.STATE_FILE) : 'data'), 'tables');
const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const MAX_TABLES = 500;
const HOUR = 3_600_000;
const CODE_CHARS = 'ACDEFGHJKLMNPQRTUVWXY3479'; // без похожих друг на друга знаков
const CODE = /^ZA-[A-Z2-9]{4}$/;

/** code → {room, tokens: {idИгрока: sha256}, sockets: Map(id → ws)} */
const tables = new Map();
let storageOk = true;
const hash = token => crypto.createHash('sha256').update(token).digest('hex');
const random = n => crypto.randomInt(n);

// ── Хранение: один файл на стол, запись через временный файл ──

const fileOf = code => path.join(DATA_DIR, `${code}.json`);
function save({ room, tokens }) {
  try {
    fs.writeFileSync(`${fileOf(room.code)}.tmp`, JSON.stringify({ version: 1, room, tokens }), { mode: 0o600 });
    fs.renameSync(`${fileOf(room.code)}.tmp`, fileOf(room.code));
    storageOk = true;
  } catch (error) {
    // Диск недоступен — игру не останавливаем, она живёт в памяти.
    if (storageOk) console.error('Не удалось сохранить стол:', error.message);
    storageOk = false;
  }
}
function load() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    for (const name of fs.readdirSync(DATA_DIR)) {
      if (!name.endsWith('.json')) continue;
      try {
        const { version, room, tokens } = JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8'));
        if (version !== 1 || !CODE.test(room.code)) throw new Error('неизвестный формат');
        tables.set(room.code, { room: new Room({ random, saved: room }), tokens, sockets: new Map() });
      } catch (error) {
        console.error(`Стол ${name} не прочитан, отложен:`, error.message);
        fs.renameSync(path.join(DATA_DIR, name), path.join(DATA_DIR, `${name}.broken`));
      }
    }
  } catch (error) {
    storageOk = false;
    console.error('Хранилище недоступно, столы только в памяти:', error.message);
  }
}
function drop(code) {
  for (const ws of tables.get(code).sockets.values()) { send(ws, { t: 'gone', reason: 'Стол закрыт' }); ws.at = null; }
  tables.delete(code);
  try { fs.rmSync(fileOf(code), { force: true }); } catch (error) { console.error('Не удалось удалить стол:', error.message); }
}

// ── HTTP ──

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const FILES = new Map();
(function scan(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) scan(full);
    else FILES.set('/' + path.relative(PUBLIC, full).split(path.sep).join('/'), full);
  }
})(PUBLIC);

const server = http.createServer((req, res) => {
  const pathname = req.url.split('?')[0]; // не new URL: на адресе «//» он бросает исключение
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  if (pathname === '/health') {
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ ok: true, storage: storageOk, tables: tables.size }));
  }
  const file = FILES.get(pathname === '/' ? '/index.html' : pathname);
  if (!file || !['GET', 'HEAD'].includes(req.method)) { res.statusCode = 404; return res.end('Не найдено'); }
  const body = fs.readFileSync(file);
  const etag = `"${hash(body).slice(0, 20)}"`;
  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', 'no-cache');
  if (req.headers['if-none-match'] === etag) { res.statusCode = 304; return res.end(); }
  res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
  res.setHeader('Content-Security-Policy', "default-src 'self'; connect-src 'self' ws: wss:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; frame-ancestors 'self'");
  res.end(req.method === 'HEAD' ? undefined : body);
});

// ── Игровой протокол ──

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 8192 });
const send = (ws, message) => { if (ws.readyState === 1) ws.send(JSON.stringify(message)); };

/** Движения пальца и головы: мимо диска и общего состояния. */
function relay(table) {
  for (const fx of table.room.takeFx()) for (const [id, ws] of table.sockets) if (id !== fx.from) send(ws, { t: 'fx', ...fx });
}
function publish(table) {
  relay(table);
  save(table);
  const now = Date.now();
  for (const [id, ws] of table.sockets) send(ws, { t: 'state', state: table.room.view(id, now) });
}

const lobbyList = () => [...tables.values()].filter(t => t.room.humansOnline()).map(t => t.room.summary()).slice(0, 50);
let lastList = '';
function publishList(ws) {
  const list = lobbyList();
  if (ws) return send(ws, { t: 'tables', list });
  const text = JSON.stringify(list);
  if (text === lastList) return;
  lastList = text;
  for (const client of wss.clients) if (!client.at) send(client, { t: 'tables', list });
}

function attach(ws, table, id) {
  const old = table.sockets.get(id);
  if (old && old !== ws) { old.at = null; send(old, { t: 'gone', reason: 'Игра открыта в другом окне', moved: true }); old.close(); }
  table.sockets.set(id, ws);
  ws.at = { table, id };
}
function detach(ws, leave) {
  if (!ws.at) return;
  const { table, id } = ws.at;
  ws.at = null;
  table.sockets.delete(id);
  if (leave) { table.room.leave(id, Date.now()); delete table.tokens[id]; } else table.room.setOnline(id, false, Date.now());
  if (!table.room.seats.some(s => !s.bot && !s.left)) drop(table.room.code); else publish(table);
}
function sit(ws, table, name) {
  const id = table.room.join(name, Date.now());
  const token = crypto.randomBytes(24).toString('base64url');
  table.tokens[id] = hash(token);
  detach(ws, true);
  attach(ws, table, id);
  send(ws, { t: 'seat', code: table.room.code, token });
  publish(table);
}
function findTable(code) {
  const table = typeof code === 'string' && tables.get(code.trim().toUpperCase());
  if (!table) throw new GameError('Стол не найден. Проверьте код');
  return table;
}

const actions = {
  list: ws => publishList(ws),
  create(ws, { name }) {
    if (tables.size >= MAX_TABLES) throw new GameError('Все столы заняты, попробуйте позже');
    let code;
    do code = 'ZA-' + Array.from({ length: 4 }, () => CODE_CHARS[random(CODE_CHARS.length)]).join(''); while (tables.has(code));
    const table = { room: new Room({ code, random }), tokens: {}, sockets: new Map() };
    sit(ws, table, name);
    tables.set(code, table);
  },
  join(ws, { code, name }) {
    const table = findTable(code);
    if (ws.at?.table === table) throw new GameError('Вы уже за этим столом');
    sit(ws, table, name);
  },
  resume(ws, { code, token }) {
    const table = typeof code === 'string' && tables.get(code);
    const id = table && typeof token === 'string' && Object.keys(table.tokens).find(k => table.tokens[k] === hash(token));
    if (!id || !table.room.person(id)) return send(ws, { t: 'gone', reason: 'Этот стол уже закрыт' });
    if (ws.at && ws.at.id !== id) detach(ws, true);
    attach(ws, table, id);
    table.room.setOnline(id, true, Date.now());
    send(ws, { t: 'seat', code, token });
    publish(table);
  },
  leave(ws) { detach(ws, true); send(ws, { t: 'left' }); publishList(ws); },
};
const roomActions = {
  start: (room, id, m, now) => room.start(id, now),
  lobby: (room, id, m, now) => room.toLobby(id, now),
  play: (room, id, m, now) => room.play(id, m.cards, now, m.turnNo),
  pass: (room, id, m, now) => room.pass(id, now, m.turnNo),
  autopass: (room, id, m, now) => room.setAutopass(id, m.on, now),
  aim: (room, id, m, now) => room.aim(id, now),
  flick: (room, id, m, now) => room.flick(id, m, now),
  over: (room, id, m, now) => room.over(id, now),
  reset: (room, id, m, now) => room.reset(id, now),
  bot: (room, id, m, now) => room.addBot(id, now),
  kick: (room, id, m, now) => room.kick(id, m.id, now),
  queue: (room, id, m, now) => room.setQueued(id, m.on, now),
};

const moves = {
  pull: (room, id, m) => room.pull(id, m.u, m.to),
  lean: (room, id, m, now) => room.lean(id, m.dir, now),
};

wss.on('connection', ws => {
  ws.at = null;
  ws.alive = true;
  let windowStart = 0, count = 0, moved = 0;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});
  ws.on('close', () => detach(ws, false));
  ws.on('message', data => {
    const now = Date.now();
    if (now - windowStart > 10_000) { windowStart = now; count = moved = 0; }
    if (count >= 80) return send(ws, { t: 'error', message: 'Слишком много действий, подождите' });
    try {
      let m;
      try { m = JSON.parse(data); } catch { count++; throw new GameError('Непонятное сообщение'); }
      if (typeof m?.a === 'string' && Object.hasOwn(moves, m.a)) {
        // Их много, и потерять одно не страшно: лишние молча пропускаем.
        if (++moved > 300 || !ws.at) return;
        moves[m.a](ws.at.table.room, ws.at.id, m, now);
        return relay(ws.at.table);
      }
      count++;
      if (!m || typeof m !== 'object' || typeof m.a !== 'string') throw new GameError('Непонятное сообщение');
      if (Object.hasOwn(actions, m.a)) actions[m.a](ws, m);
      else if (Object.hasOwn(roomActions, m.a)) {
        if (!ws.at) throw new GameError('Вы не за столом');
        const { table, id } = ws.at;
        roomActions[m.a](table.room, id, m, now);
        if (m.a === 'kick') {
          const kicked = table.sockets.get(m.id);
          if (kicked) { kicked.at = null; table.sockets.delete(m.id); send(kicked, { t: 'gone', reason: 'Ведущий освободил ваше место' }); }
          delete table.tokens[m.id];
        }
        publish(table);
      } else throw new GameError('Неизвестное действие');
      publishList();
    } catch (error) {
      if (!(error instanceof GameError)) console.error('Ошибка действия:', error);
      send(ws, { t: 'error', message: error instanceof GameError ? error.message : 'Что-то пошло не так' });
      if (ws.at) send(ws, { t: 'state', state: ws.at.table.room.view(ws.at.id, now) });
    }
  });
  publishList(ws);
});

const timers = [
  setInterval(() => {
    const now = Date.now();
    for (const table of tables.values()) {
      try { if (table.room.tick(now)) publish(table); else relay(table); } catch (error) { console.error(`Стол ${table.room.code}:`, error); }
    }
  }, 50),
  setInterval(() => {
    for (const ws of wss.clients) { if (!ws.alive) ws.terminate(); else { ws.alive = false; ws.ping(); } }
    publishList();
  }, 10_000),
  setInterval(() => {
    // Пустой стол живёт полчаса, стол, за которым уже играли, — сутки.
    for (const [code, { room }] of tables) {
      if (!room.humansOnline() && Date.now() - room.touched > (room.gameNo ? 24 * HOUR : HOUR / 2)) drop(code);
    }
  }, 60_000),
];

load();
server.listen(PORT, () => console.log(`ZA: http://localhost:${server.address().port}`));

for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
  timers.forEach(clearInterval);
  for (const table of tables.values()) save(table);
  for (const ws of wss.clients) ws.terminate();
  server.close(() => process.exit(0));
});
