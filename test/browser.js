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
  // Щелбаны: первый бьёт в неподвижную голову, от второго проигравший уворачивается
  await host.waitForTimeout(1000);
  let flicked = 0;
  const victim = async () => { for (const p of pages) if (await p.locator('#flick.victim').count()) return p; };
  for (let i = 0; i < 100 && flicked < 2; i++) {
    for (const page of pages) {
      if (!await page.locator('#flick.hitter').count() || !await page.textContent('#flick-hint')) continue;
      const box = await page.locator('#flick').boundingBox(), x = box.x + box.width / 2, y = box.y + box.height * .5, d = Math.min(260, Math.max(100, box.height * .3));
      await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x, y + d * .8, { steps: 8 });
      const v = await victim();
      await v.waitForFunction(() => document.querySelector('#flick-aim').style.opacity > .5); // чужой палец виден
      if (!flicked && shots) await Promise.all(pages.map((p, i) => snap(p, `pull-${i}`)));
      if (flicked) {
        const b = await v.locator('#flick').boundingBox(); await v.mouse.move(b.x + b.width * .9, b.y + b.height * .8); await v.mouse.down();
        await page.waitForFunction(() => /rotate\((1[0-9]|[6-9])/.test(document.querySelector('#flick-head').getAttribute('transform'))); // наклон виден бьющему
      }
      await page.mouse.up(); flicked++;
      const words = await Promise.all(pages.map(async p => { await p.waitForSelector('#flick-word.on', { timeout: 1500 }); return p.textContent('#flick-word'); }));
      assert.ok(words.every(w => flicked === 1 ? /БАМ|ЯБЛОЧКО/.test(w) : /Увернул/.test(w)), String(words));
      await snap(host, `hit-${flicked}`); await v.mouse.up();
    }
    await host.waitForTimeout(150);
  }
  assert.equal(flicked, 2);
  await Promise.all(pages.map(p => p.waitForFunction(() => /\+1 шишка/.test(document.querySelector('#flick-word').textContent)))); await snap(host, 'bump');
  assert.equal(await host.locator('#flick-head .bump').count(), 1);
  await host.waitForTimeout(2300);
  await snap(host, 'result');
  assert.equal(await host.locator('#places .loser').count(), 1);
  const winner = (await host.locator('#places li .who').first().innerText()).split('\n')[0].replace(' (вы)', '');
  assert.equal(await host.locator('#places .bump').count(), 1, 'одна шишка за проигрыш');
  // Итоги видят все, картинка сохраняется
  await host.click('#result [data-act=over]');
  await Promise.all(pages.map(p => p.waitForFunction(() => { const i = document.querySelector('#picture'); return i.naturalWidth === 1080 && !document.querySelector('#save').disabled; })));
  for (const [i, p] of pages.entries()) { await noOverflow(p, 'итоги'); await snap(p, `over-${i}`); }
  assert.match(await third.getAttribute('#picture', 'alt'), /1 шишка/);
  const [file] = await Promise.all([second.waitForEvent('download'), second.click('#save')]);
  assert.equal(file.suggestedFilename(), 'za-itogi.png'); if (shots) await file.saveAs(path.join(shots, 'saved.png'));
  await host.click('#over-host [data-act=lobby]'); await host.waitForSelector('#lobby:not([hidden])');
  assert.equal(await host.locator('#seats .bump').count(), 1, 'играть дальше — шишка на месте');
  await host.click('#start');
  await second.waitForFunction(() => document.querySelector('#round').textContent.includes('2') && document.querySelectorAll('#hand .card').length === 18);

  await snap(host, 'second');
  const starts = await host.textContent('#turn');
  assert.ok(winner === 'Айдар' ? /^Вы победили/.test(starts) : starts === `Начинает победитель: ${winner}`, `${winner}: ${starts}`);

  // Ссылка-приглашение по ходу партии: гость смотрит и ждёт места
  const late = await open({ width: 360, height: 640 }, `${url}/?room=${code}`);
  await late.fill('#name', 'Поздний'); await late.click('#enter');
  await late.waitForSelector('#watch-bar:not([hidden])'); await noOverflow(late, 'зритель'); await snap(late, 'watcher');

  // Два человека и два бота: ведущий убирает ботов посреди партии
  const boss = await open({ width: 360, height: 640 });
  await boss.fill('#name', 'Ведущий'); await boss.click('#enter'); await boss.waitForSelector('#lobby:not([hidden])');
  const link = `${url}/?room=${await boss.textContent('#lobby-code')}`;
  const guest = await open({ width: 390, height: 844 }, link);
  await guest.fill('#name', 'Гость'); await guest.click('#enter'); await guest.waitForSelector('#lobby:not([hidden])');
  await boss.click('[data-act=bot]'); await boss.click('[data-act=bot]'); await boss.click('#start'); await boss.waitForSelector('#hand .card');
  const fresh = await open({ width: 390, height: 844 }, link);
  await fresh.fill('#name', 'Новенький'); await fresh.click('#enter'); await fresh.waitForSelector('#watch-bar:not([hidden])');
  await boss.waitForSelector('#waiting:not([hidden])'); await noOverflow(boss, 'ждут место'); await snap(boss, 'waiting');
  await guest.click('[data-open=people]'); assert.equal(await guest.locator('#people-list button').count(), 0, 'убирает только ведущий'); await guest.click('#people .close');
  await boss.click('[data-open=people]'); await snap(boss, 'people');
  assert.notEqual(...await boss.evaluate(() => ['#people-list button', '#play'].map(q => getComputedStyle(document.querySelector(q)).color).with(1, getComputedStyle(document.body).color)), 'кнопка видна на светлом');
  await boss.click('#people-list button >> nth=0');
  await fresh.waitForSelector('#hand .card'); await snap(fresh, 'sat');
  assert.match(await boss.textContent('#people-list'), /Новенький/); assert.doesNotMatch(await boss.textContent('#people-list'), /Леонардо/);
  await boss.click('#people-list button'); await boss.waitForFunction(() => /уйдёт после партии/.test(document.querySelector('#people-list').textContent)); await snap(boss, 'leaving');
  await boss.click('#people .close'); await boss.waitForTimeout(300); await snap(boss, 'leaving-table');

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
