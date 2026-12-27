import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import WebSocket from 'ws';
import { chooseMove } from '../public/shared/bot.js';

async function app(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'za-'));
  let child, port;
  const sockets = [];
  const start = async () => {
    child = spawn(process.execPath, ['server.js'], { cwd: path.join(import.meta.dirname, '..'), env: { ...process.env, PORT: '0', DATA_DIR: dir, STATE_FILE: '' } });
    port = await new Promise((ok, no) => { child.stdout.on('data', d => { const m = /localhost:(\d+)/.exec(d); if (m) ok(m[1]); }); child.stderr.on('data', d => process.stderr.write(d)); child.once('exit', code => no(new Error('exit ' + code))); });
  };
  const kill = signal => new Promise(ok => { child.once('exit', ok); child.kill(signal); });
  await start();
  t.after(async () => { sockets.forEach(s => s.terminate()); await kill('SIGKILL'); fs.rmSync(dir, { recursive: true, force: true }); });
  const connect = () => new Promise(ok => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    sockets.push(ws);
    const c = { ws, inbox: [], waits: [], do: (a, m = {}) => ws.send(typeof a === 'string' ? JSON.stringify({ a, ...m }) : a), 
      wait: (test, what = '') => new Promise((ok, no) => {
        const i = c.inbox.findIndex(test); if (i >= 0) return ok(c.inbox.splice(0, i + 1).at(-1));
        const w = { test, ok, timer: setTimeout(() => no(new Error('не дождались ' + (what || test))), 5000) }; c.waits.push(w);
      }) };
    ws.on('message', d => {
      const m = JSON.parse(d); if (m.t === 'state') c.state = m.state; if (m.t === 'seat') c.seat = m;
      const w = c.waits.find(w => w.test(m)); if (w) { clearTimeout(w.timer); c.waits.splice(c.waits.indexOf(w), 1); w.ok(m); } else c.inbox.push(m);
    });
    ws.on('open', () => ok(c));
  });
  return { connect, start, kill, dir, get port() { return port; } };
}
const T = type => m => m.t === type;
async function party(t, n = 3) {
  const a = await app(t), ps = [];
  for (let i = 0; i < n; i++) ps.push(await a.connect());
  ps[0].do('create', { name: 'Асель' });
  const { code } = await ps[0].wait(T('seat'));
  for (let i = 1; i < n; i++) { ps[i].do('join', { code: code.toLowerCase(), name: 'Гость' }); await ps[i].wait(T('seat')); }
  ps[0].do('start');
  await Promise.all(ps.map(p => p.wait(m => m.t === 'state' && m.state.status === 'playing')));
  return { a, ps, code };
}

test('партия на троих по сети до конца и следующая партия', async t => {
  const { ps } = await party(t);
  assert.equal(new Set(ps.flatMap(p => p.state.game.hand)).size, 54);
  for (let i = 0; i < 1000 && ps[0].state.status === 'playing'; i++) {
    const { game } = ps[0].state, p = ps.find(p => p.state.me.id === game.turn);
    const cards = chooseMove(p.state.game.hand, game.table);
    p.do(cards ? 'play' : 'pass', { cards, turnNo: game.turnNo });
    await Promise.all(ps.map(q => q.wait(m => m.t === 'state' && m.state.game?.log && (m.state.status !== 'playing' || m.state.game.turnNo > game.turnNo))));
  }
  const { state } = ps[0];
  assert.equal(state.status, 'flicks');
  const victim = ps.find(p => p.state.me.id === state.game.loser);
  for (let i = 0; i < 2; i++) { // щелбаны: палец и голову видят все остальные, попал ли — решает сервер
    const { by } = ps[0].state.game.flick, p = ps.find(p => p.state.me.id === by), rest = ps.filter(q => q !== p);
    p.do('aim'); await Promise.all(ps.map(q => q.wait(m => m.t === 'state' && m.state.game?.flick?.aiming)));
    p.do('pull', { u: .9, to: 0 }); await Promise.all(rest.map(q => q.wait(m => m.t === 'fx' && m.pull?.u === .9 && m.from === by)));
    if (i) { victim.do('lean', { dir: 1 }); await p.wait(m => m.t === 'fx' && m.lean === 1); await new Promise(ok => setTimeout(ok, 300)); }
    p.do('flick', { u: .9, to: 0 });
    await Promise.all(ps.map(q => q.wait(m => m.t === 'state' && m.state.game?.flick?.hits.length === i + 1)));
  }
  assert.match(ps[0].state.game.flick.hits[0].kind, /bull|bam/); assert.equal(ps[0].state.game.flick.hits[1].kind, 'miss', 'увернулся');
  assert.ok(!ps.some(p => p.inbox.some(m => m.t === 'fx' && m.from === p.state.me.id)), 'своё эхо не приходит');
  assert.equal(ps[0].state.status, 'finished');
  assert.equal(ps[0].state.players.find(p => p.id === state.game.loser).bumps, 1);
  ps[1].do('over'); await ps[1].wait(T('error'));
  ps[0].do('over'); await Promise.all(ps.map(q => q.wait(m => m.t === 'state' && m.state.status === 'over')));
  assert.deepEqual(ps[2].state.results.map(p => p.bumps), [0, 0, 1]);
  ps[0].do('start');
  await ps[1].wait(m => m.t === 'state' && m.state.status === 'playing' && m.state.gameNo === 2);
  assert.equal(ps[1].state.game.turn, state.game.places[0], 'вторую партию начинает победитель первой');
});

test('мусор, чужие права и подделка места не роняют сервер', async t => {
  const { a, ps, code } = await party(t);
  for (const bad of ['', '{', 'null', '[]', '{"a":"constructor"}', '{"a":"__proto__"}', '{"a":"play"}', '{"a":"play","cards":{}}', '{"a":"play","cards":[null]}', '{"a":"create","name":{}}', '{"a":"aim"}', '{"a":"flick","u":1e999}']) { ps[1].do(Buffer.from(bad)); await ps[1].wait(T('error'), bad); }
  ps[1].do('start'); await ps[1].wait(T('error'));
  const x = await a.connect();
  for (const m of [{ code, token: 'x' }, { code }, { code: {}, token: {} }]) { x.do('resume', m); await x.wait(T('gone')); }
  assert.equal(ps[1].state.game.hand.length, 18);
  assert.equal((await fetch(`http://127.0.0.1:${a.port}/health`)).status, 200);
  for (const p of ['/../server.js', '/%2e%2e/server.js', '/data', '/package.json']) assert.equal((await fetch(`http://127.0.0.1:${a.port}${p}`)).status, 404);
});

test('обрыв, жёсткая перезагрузка сервера, возврат на своё место', async t => {
  const { a, ps, code } = await party(t);
  const hands = ps.map(p => p.state.game.hand), seats = ps.map(p => p.seat);
  ps[0].ws.terminate();
  await ps[1].wait(m => m.t === 'state' && !m.state.players[0].online && m.state.me.host);
  await a.kill('SIGKILL'); await a.start();
  for (let i = 0; i < 3; i++) {
    const p = await a.connect(); p.do('resume', { code, token: seats[i].token });
    const { state } = await p.wait(T('state'));
    assert.deepEqual(state.game.hand, hands[i]);
    if (!i) assert.ok(state.me.host);
  }
});

test('то же место из второго окна: старое отключается', async t => {
  const { a, ps } = await party(t);
  const p = await a.connect(); p.do('resume', ps[0].seat);
  await ps[0].wait(m => m.t === 'gone' && m.moved);
  assert.equal((await p.wait(T('state'))).state.players.length, 3);
  assert.ok((await p.connect, p.state.players[0].online));
});

test('ведущий убирает игрока; последний ушёл — стол закрыт', async t => {
  const a = await app(t), h = await a.connect(), g = await a.connect();
  h.do('create', { name: 'А' }); const { code } = await h.wait(T('seat'));
  g.do('join', { code, name: 'Б' }); await g.wait(T('state'));
  h.do('kick', { id: g.state.me.id }); await g.wait(T('gone'));
  h.do('bot'); h.do('bot'); h.do('start'); await h.wait(m => m.t === 'state' && m.state.status === 'playing');
  h.do('leave'); await h.wait(T('left'));
  g.do('join', { code, name: 'Б' }); assert.match((await g.wait(T('error'))).message, /не найден/);
  assert.deepEqual(fs.readdirSync(path.join(a.dir, 'tables')).filter(f => f.endsWith('.json')), []);
});

test('кривые адреса и чужие пути сервер не роняют и файлов наружу не отдают', async t => {
  const a = await app(t);
  const raw = line => new Promise(ok => {
    let text = ''; const s = net.connect(a.port, '127.0.0.1', () => s.write(`${line} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
    s.on('data', d => { text += d; }); s.on('error', () => {}); s.on('close', () => ok(text));
  });
  for (const url of ['//', 'http://', '/%', '/../server.js', '/..%2fserver.js', '/shared/', '*']) assert.doesNotMatch(await raw(`GET ${url}`), / 200 /, url);
  assert.match(await raw('GET /health'), /"ok":true/);
});
