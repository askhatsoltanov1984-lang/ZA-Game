// Полная партия через интерфейс: три независимых браузера и сервер. Нужен установленный Playwright.
// Запуск: node test/browser.js [папка для снимков]
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

let playwright;
try { playwright = await import('playwright'); } catch { playwright = createRequire('/')('playwright'); }
const shots = process.argv[2];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'za-ui-'));
const child = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: '0', DATA_DIR: dir, STATE_FILE: '' } });
const url = await new Promise(ok => child.stdout.on('data', d => ok(/http\S+/.exec(d)[0])));
const browser = await (playwright.chromium || playwright.default.chromium).launch();
const errors = [];
async function open(size, target = url, extra = {}) {
  const page = await (await browser.newContext({ viewport: size, ...extra })).newPage();
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => m.type() === 'error' && !/fonts\.g|ERR_|Failed to load/.test(m.text()) && errors.push(m.text()));
  await page.goto(target);
  return page;
}
const snap = (page, name) => shots && page.screenshot({ path: path.join(shots, `${name}.png`) });
const noOverflow = async (page, what) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `горизонтальная прокрутка: ${what}`);

try {
  const host = await open({ width: 390, height: 844 });
  await snap(host, 'home');
  await host.fill('#name', 'Айдар'); await host.click('#enter');
  await host.waitForSelector('#lobby:not([hidden])');
  const code = await host.textContent('#lobby-code');
  const second = await open({ width: 1280, height: 800 }, `${url}/?room=${code}`);
  await second.fill('#name', 'Сауле'); await second.click('#enter');
  const third = await open({ width: 740, height: 360 });
  await third.fill('#name', 'Тимур'); await third.click('#tables-list button');
  const pages = [host, second, third];
  await host.waitForFunction(() => document.querySelectorAll('#seats li').length === 3);
  await snap(host, 'lobby');
  await host.click('#start');
  await Promise.all(pages.map(p => p.waitForSelector('#hand .card')));
  assert.equal(await host.locator('#hand .card').count(), 18);
  for (const [i, p] of pages.entries()) { await noOverflow(p, i); await snap(p, `table-${i}`); }

  let turns = 0, reloaded = false;
  while (!await host.isVisible('#flick')) {
    assert.ok(++turns < 400, 'партия не заканчивается');
    for (const page of pages) {
      if (!await page.locator('#pass.only, #hint:not(:disabled)').count() || !await page.isVisible('#actions')) continue;
      if (await page.locator('#hint:not(:disabled)').count()) {
        await page.click('#hint'); 
        if (turns === 6) await snap(page, 'selected');
        await page.click('#play:not(:disabled)', { timeout: 2000 }).catch(() => {});
      } else await page.click('#pass:not(:disabled)', { timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(40);
    }
    if (turns === 5 && !reloaded) { // обновление страницы посреди партии
      reloaded = true;
      const before = await second.locator('#hand .card').count();
      await second.reload(); await second.waitForSelector('#hand .card');
      assert.ok(Math.abs(await second.locator('#hand .card').count() - before) <= 1);
    }
  }
  // Щелбаны: каждый зажимает кнопку и отпускает у края шкалы
  let flicked = 0;
  for (let i = 0; i < 60 && !await host.isVisible('#result'); i++) {
    for (const page of pages) {
      if (!await page.locator('#flick-go:not([hidden]):not(:disabled)').count()) continue;
      const mark = min => page.waitForFunction(v => parseFloat(document.querySelector('#flick-mark').style.left) > v, min);
      const box = await page.locator('#flick-go').boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
      if (!flicked && shots) { await mark(80); await Promise.all(pages.map((p, i) => snap(p, `pull-${i}`))); }
      await mark(84);
      await page.mouse.up(); flicked++;
      for (const p of pages) await p.waitForSelector('#flick-word.on', { timeout: 1500 }); // удар видят все
      await snap(host, `hit-${flicked}`);
    }
    await host.waitForTimeout(200);
  }
  assert.equal(flicked, 2);
  await host.waitForTimeout(1900);
  await snap(host, 'result');
  assert.equal(await host.locator('#places .loser').count(), 1);
  await host.click('#again');
  await second.waitForFunction(() => document.querySelector('#round').textContent.includes('2') && document.querySelectorAll('#hand .card').length === 18);

  // Ссылка-приглашение по ходу партии: гость смотрит и ждёт места
  const late = await open({ width: 360, height: 640 }, `${url}/?room=${code}`);
  await late.fill('#name', 'Поздний'); await late.click('#enter');
  await late.waitForSelector('#watch-bar:not([hidden])'); await noOverflow(late, 'зритель'); await snap(late, 'watcher');

  // Игра с ботами: все размеры, 7 соперников
  for (const [w, h] of [[320, 568], [360, 640], [390, 844], [430, 932], [768, 1024], [1440, 900], [844, 390]]) {
    const solo = await open({ width: w, height: h });
    for (let i = 0; i < 4; i++) await solo.click('#bots-more');
    await solo.click('#solo'); await solo.waitForSelector('#hand .card'); await solo.waitForTimeout(400);
    await noOverflow(solo, `${w}x${h}`);
    const bad = await solo.evaluate(() => {
      const out = [];
      for (const s of ['#actions .btn', '#hand .card', '.rival', '#turn']) for (const n of document.querySelectorAll(s)) {
        const r = n.getBoundingClientRect(); if (r.top < 0 || r.left < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) out.push(`${s} ${JSON.stringify(r)}`);
      }
      const felt = document.querySelector('#felt'); if (felt.scrollHeight > felt.clientHeight + 1) out.push(`стол не помещается ${felt.scrollHeight}>${felt.clientHeight}`);
      return out;
    });
    await snap(solo, `solo-${w}x${h}`);
    if (bad.length) console.log(`! ${w}x${h}:`, bad.slice(0, 3));
    await solo.reload(); await solo.click('#solo'); await solo.waitForSelector('#hand .card');
    await solo.context().close();
  }
  assert.deepEqual(errors, []);
  console.log(`Интерфейс: партия за ${turns} проходов, ошибок на страницах нет`);
} finally { await browser.close(); child.kill('SIGKILL'); fs.rmSync(dir, { recursive: true, force: true }); }
