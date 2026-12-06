// 瀏覽器測試：手機寬度 390px，示範模式 + 接上模擬後端的兩人同步
// 執行：NODE_PATH=/workspace/hs-test/node_modules node tools/test-browser.js
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright-core');
const { loadGas } = require('./gas-mock');

const root = path.join(__dirname, '..');
const shots = path.join(root, 'screens');
fs.mkdirSync(shots, { recursive: true });
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
// 後端用「舊版 Code.gs 建立的試算表」再換成新版，模擬正式環境的升級
const oldGas = loadGas({ file: path.join(__dirname, 'legacy', 'Code-v1.gs') });
const oldFridge = oldGas.get().state.spots.find(s => s.name === '冰箱');
oldGas.post({ ops: [{ opId: 'old1', type: 'item.upsert', id: 'old-i1', who: 'Adam', patch: { name: '奶油', category: '食品', qty: 2, unit: '條', threshold: 0, spotId: oldFridge.id, slot: 2 } }] });
const gas = loadGas({ sheets: oldGas.sheets });
let apiDown = false;
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api') {
    if (apiDown) { res.writeHead(503); res.end('down'); return; }
    const send = obj => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.method === 'GET') return send(gas.get());
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      assert.ok(String(req.headers['content-type']).startsWith('text/plain'), 'POST 要用 text/plain');
      send(gas.post(Buffer.concat(chunks).toString('utf8')));
    });
    return;
  }
  const file = path.join(root, path.normalize(u.pathname === '/' ? '/index.html' : u.pathname));
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' });
  let body = fs.readFileSync(file);
  // 測試一律不碰正式試算表：把 index.html 的網址換回示範用的佔位字
  if (file.endsWith('index.html')) body = body.toString('utf8').replace(/window\.SCRIPT_URL\s*=\s*"[^"]*"/, 'window.SCRIPT_URL = "YOUR_SCRIPT_URL"');
  res.end(body);
});

const errors = [];
async function newPage(browser, endpoint) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'zh-TW', isMobile: true, hasTouch: true });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://127.0.0.1:8770' });
  const page = await ctx.newPage();
  if (endpoint) await page.addInitScript(e => { window.__HS_TEST_ENDPOINT = e; }, endpoint);
  page.on('pageerror', e => errors.push('pageerror: ' + e));
  await page.route(/script\.google(usercontent)?\.com/, r => { errors.push('不應連到正式後端：' + r.request().url()); r.abort(); });
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  return page;
}
const shot = (page, name) => page.screenshot({ path: path.join(shots, name), fullPage: false });
const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  await new Promise(r => server.listen(8770, '127.0.0.1', r));
  const browser = await chromium.launch({ channel: 'chrome', args: ['--no-sandbox'] });
  try {
    /* ===== 示範模式 ===== */
    const page = await newPage(browser);
    await page.goto('http://127.0.0.1:8770/');
    // 第一次開啟要問名字
    await page.waitForSelector('#nameForm');
    await shot(page, '01-ask-name.png');
    await page.fill('#nameForm input[name=name]', 'Adam');
    await page.click('#nameForm button[type=submit]');
    await page.waitForSelector('#sheet', { state: 'hidden' });
    await page.waitForFunction(() => document.querySelector('#syncBadge').textContent.includes('已同步'));
    assert.strictEqual(await page.textContent('#who'), 'Adam');
    assert.ok(await page.isVisible('#demoBanner'), '示範模式提示');
    const lowNames = await page.$$eval('.low-list .nm', els => els.map(e => e.textContent));
    assert.deepStrictEqual(lowNames.sort(), ['沐浴乳', '洗髮精', '火腿'].sort(), '低於門檻的排在需要補貨區');
    const hamText = await page.textContent('.low-list .item:has-text("火腿") .qty');
    assert.ok(hamText.includes('1.93'), '火腿顯示 1.93：' + hamText);
    const firstOk = await page.$$eval('.list:not(.low-list) .nm', els => els.map(e => e.textContent));
    assert.strictEqual(firstOk[0], '蛋', '其他用品依剩餘天數排序，最先到門檻的是蛋（15 天）');
    assert.ok((await page.textContent('#tab-shop .count')) === '3');
    await shot(page, '02-stock-list.png');
    await page.screenshot({ path: path.join(shots, '02b-stock-list-full.png'), fullPage: true });

    // 新增用品（含自動扣量）
    await page.click('.sec-title .btn[data-action=add]');
    await page.waitForSelector('#itemForm');
    await page.fill('#itemForm [name=name]', '洗衣精');
    await page.fill('#itemForm [name=category]', '清潔');
    await page.fill('#itemForm [name=unit]', '瓶');
    await page.fill('#itemForm [name=qty]', '2.5');
    await page.fill('#itemForm [name=threshold]', '1');
    await page.selectOption('#itemForm [name=spotId]', { label: '洗手台' });
    const secOpts = await page.$$eval('#itemForm [name=sectionId] option', els => els.map(e => e.textContent));
    assert.deepStrictEqual(secOpts, ['未指定', '檯面', '鏡櫃', '下方櫃子'], '位置選單是收納點自訂的名稱');
    await page.selectOption('#itemForm [name=sectionId]', { label: '下方櫃子' });
    await page.check('#itemForm [name=auto]');
    await page.fill('#itemForm [name=rateDays]', '30');
    await page.fill('#itemForm [name=rateAmount]', '1');
    await shot(page, '03-add-item.png');
    await page.click('#itemForm button[type=submit]');
    await page.waitForSelector('.item:has-text("洗衣精")');
    const detTxt = await page.textContent('.item:has-text("洗衣精")');
    assert.ok(detTxt.includes('2.5') && detTxt.includes('45 天') && detTxt.includes('洗手台・下方櫃子'), detTxt);

    // + / −
    const sel = '.item:has-text("牙膏")';
    await page.click(sel + ' [data-action=inc]');
    await page.click(sel + ' [data-action=inc]');
    await page.click(sel + ' [data-action=dec]');
    assert.ok((await page.textContent(sel + ' .qty b')) === '4', '牙膏 3 +1 +1 −1 = 4');
    // 把沐浴乳加到 2 → 離開需要補貨
    await page.click('.item:has-text("沐浴乳") [data-action=inc]');
    await page.waitForFunction(() => !document.querySelector('.low-list') || !document.querySelector('.low-list').textContent.includes('沐浴乳'));
    await page.waitForFunction(() => document.querySelector('#syncBadge').textContent.includes('已同步'));

    // 編輯
    await page.click('.item:has-text("洗髮精") .nm');
    await page.waitForSelector('#itemForm');
    assert.strictEqual(await page.inputValue('#itemForm [name=name]'), '洗髮精');
    await page.fill('#itemForm [name=qty]', '3');
    await page.fill('#itemForm [name=note]', '買無矽靈的大瓶');
    await page.click('#itemForm button[type=submit]');
    await page.waitForFunction(() => !document.querySelector('.low-list') || !document.querySelector('.low-list').textContent.includes('洗髮精'));
    assert.ok((await page.textContent('.item:has-text("洗髮精") .qty b')) === '3');

    // 搜尋
    await page.fill('#q', '衛生紙');
    await page.waitForSelector('.sec-title:has-text("搜尋「衛生紙」：1 項")');
    assert.ok((await page.textContent('#stockList .loc')).includes('儲藏櫃・中層'));
    await shot(page, '04-search.png');
    await page.fill('#q', '門邊');
    await page.waitForSelector('.sec-title:has-text("搜尋「門邊」：1 項")');
    assert.ok((await page.textContent('#stockList .nm')) === '蛋', '用位置名稱搜尋');
    await page.fill('#q', '找不到的東西');
    await page.waitForSelector('.empty:has-text("找不到符合的用品")');
    await page.click('#qClear');

    // 收納點
    await page.click('#tab-spots');
    await page.click('.spot-head:has-text("冰箱")');
    await page.waitForSelector('.spot.open .chip:has-text("火腿")');
    await shot(page, '05-spots.png');
    const titles = await page.$$eval('.spot.open .layer-title', els => els.map(e => e.textContent));
    assert.deepStrictEqual(titles, ['冷藏上層', '冷藏下層', '蔬果室', '門邊', '冷凍庫'], '依位置名稱分組');
    assert.ok((await page.textContent('.spot.open .layer:has-text("冷藏下層")')).includes('火腿'));
    assert.ok((await page.textContent('.spot.open .layer:has-text("門邊")')).includes('蛋'));
    // 編輯：改收納點名稱、位置改名、新增、排序、刪除
    await page.click('[data-action=edit-spot]');
    await page.waitForSelector('#spotForm .sec-row');
    await page.fill('#spotForm [name=name]', '大冰箱');
    await page.fill('#spotForm .sec-row[data-i="1"] .sec-name', '肉品區');
    await page.fill('#secNew', '飲料區');
    await page.press('#secNew', 'Enter'); // Enter 是新增位置，不會送出表單
    assert.ok(await page.isVisible('#spotForm'), 'Enter 不會關掉面板');
    await page.fill('#secNew', '醬料');
    await page.click('[data-sec=add]');
    await page.click('#spotForm .sec-row[data-i="6"] [data-sec=up]'); // 醬料 移到 飲料區 前面
    await page.click('#spotForm .sec-row[data-i="2"] [data-sec=del]'); // 刪掉 蔬果室
    let names = await page.$$eval('#spotForm .sec-name', els => els.map(e => e.value));
    assert.deepStrictEqual(names, ['冷藏上層', '肉品區', '門邊', '冷凍庫', '醬料', '飲料區']);
    assert.ok((await page.textContent('#spotForm .sec-row[data-i="1"]')).includes('2 件'), '顯示每個位置有幾件');
    await page.waitForFunction(() => !document.querySelector('#toast').classList.contains('show'), null, { timeout: 5000 });
    await wait(500);
    await shot(page, '11-spot-edit.png');
    await page.click('#spotForm button[type=submit]');
    await page.waitForSelector('.spot-head:has-text("大冰箱")');
    assert.ok((await page.textContent('.spot-head:has-text("大冰箱")')).includes('6 個位置'));
    const titles2 = await page.$$eval('.spot.open .layer-title', els => els.map(e => e.textContent));
    assert.deepStrictEqual(titles2, ['冷藏上層', '肉品區', '門邊', '冷凍庫', '醬料', '飲料區']);
    const meat = await page.textContent('.spot.open .layer:has-text("肉品區")');
    assert.ok(meat.includes('火腿') && meat.includes('起司片'), '改名後東西還在：' + meat);
    // 改名後用品的位置文字跟著變
    await page.click('.spot.open .chip:has-text("火腿")');
    await page.waitForSelector('#itemForm');
    assert.strictEqual(await page.$eval('#itemForm [name=sectionId]', e => e.selectedOptions[0].textContent), '肉品區');
    await page.selectOption('#itemForm [name=sectionId]', { label: '冷凍庫' });
    await page.click('#itemForm button[type=submit]');
    await page.waitForFunction(() => document.querySelector('.spot.open .layer:nth-child(4)').textContent.includes('火腿'));
    // 取消編輯不會改到東西
    await page.click('[data-action=edit-spot]');
    await page.click('#spotForm .sec-row[data-i="0"] [data-sec=del]');
    await page.click('#spotForm [data-action=close]');
    assert.ok((await page.textContent('.spot-head:has-text("大冰箱")')).includes('6 個位置'));
    // 新增自訂位置的收納點，並在指定位置放東西
    await page.click('[data-action=add-spot]');
    await page.fill('#spotForm [name=name]', '玄關鞋櫃');
    assert.ok((await page.textContent('#secList')).includes('還沒有位置'));
    await page.fill('#secNew', '上層');
    await page.press('#secNew', 'Enter');
    await page.fill('#secNew', '拖鞋區'); // 打了但沒按新增，儲存時也會加進去
    await page.click('#spotForm button[type=submit]');
    await page.waitForSelector('.spot.open .spot-head:has-text("玄關鞋櫃")');
    await page.click('.spot.open [data-action=add][data-spot]');
    await page.fill('#itemForm [name=name]', '鞋油');
    await page.fill('#itemForm [name=threshold]', '0');
    assert.strictEqual(await page.$eval('#itemForm [name=spotId]', e => e.selectedOptions[0].textContent), '玄關鞋櫃');
    await page.selectOption('#itemForm [name=sectionId]', { label: '拖鞋區' });
    await page.click('#itemForm button[type=submit]');
    await page.waitForSelector('.spot.open .layer:has-text("拖鞋區") .chip:has-text("鞋油")');
    await page.waitForFunction(() => document.querySelector('#syncBadge').textContent.includes('已同步'));
    await page.click('.spot-head:has-text("大冰箱")');
    await page.waitForSelector('.spot.open .layer:has-text("肉品區")');
    await page.waitForFunction(() => !document.querySelector('#toast').classList.contains('show'), null, { timeout: 5000 });
    await wait(500);
    await page.evaluate(() => document.querySelector('.spot.open').scrollIntoView({ block: 'start' }));
    await page.evaluate(() => window.scrollBy(0, -70));
    await shot(page, '12-spot-page.png');
    await page.screenshot({ path: path.join(shots, '12b-spot-page-full.png'), fullPage: true });
    // 沒有位置的收納點
    await page.click('[data-action=add-spot]');
    await page.fill('#spotForm [name=name]', '鞋櫃');
    await page.click('#spotForm button[type=submit]');
    await page.waitForFunction(() => [...document.querySelectorAll('.spot.open .spot-name')].some(e => e.firstChild.textContent.trim() === '鞋櫃'));
    assert.strictEqual(await page.$$eval('.spot.open .layer-title', els => els.length), 0, '沒有位置時不分組');
    await page.click('.spot.open [data-action=edit-spot]');
    await page.click('[data-action=del-spot]');
    await page.click('[data-action=del-spot]');
    await page.waitForFunction(() => !document.querySelector('#spotList').textContent.includes('鞋櫃\u00a0') && ![...document.querySelectorAll('.spot-name')].some(e => e.firstChild.textContent.trim() === '鞋櫃'));

    // 採購清單 + 複製
    await page.click('#tab-shop');
    await page.waitForSelector('.shop-row');
    const shopNames = await page.$$eval('.shop-row .nm', els => els.map(e => e.textContent));
    assert.deepStrictEqual(shopNames, ['火腿'], '只剩火腿要補：' + shopNames);
    await page.click('[data-action=copy-list]');
    await page.waitForSelector('#toast.show');
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(/^採購清單 \d+\/\d+\n1\. 火腿 \d+ 個$/.test(clip), '剪貼簿內容：' + JSON.stringify(clip));
    console.log('剪貼簿：', JSON.stringify(clip));
    await shot(page, '06-shopping.png');
    await page.click('[data-action=bought]');
    await page.waitForSelector('.empty:has-text("目前沒有需要補貨")');

    // 紀錄
    await page.click('#tab-log');
    await page.waitForFunction(() => document.querySelector('#syncBadge').textContent.includes('已同步'));
    const logs = await page.$$eval('.log', els => els.map(e => e.textContent));
    assert.ok(logs.length >= 8, '紀錄筆數 ' + logs.length);
    assert.ok(logs.some(l => l.includes('Adam') && l.includes('新增') && l.includes('洗衣精')));
    assert.ok(logs.some(l => l.includes('牙膏') && l.includes('→')));
    await shot(page, '07-log.png');

    // 重新整理後資料還在
    await page.reload();
    await page.waitForSelector('#tab-log.active');
    await page.click('#tab-stock');
    await page.waitForSelector('.item:has-text("洗衣精")');
    await shot(page, '08-after-reload.png');

    /* ===== 接上模擬 Apps Script 後端，兩人同步 ===== */
    const ep = 'http://127.0.0.1:8770/api';
    const a = await newPage(browser, ep);
    const b = await newPage(browser, ep);
    for (const [p, n] of [[a, '爸爸'], [b, '媽媽']]) {
      await p.goto('http://127.0.0.1:8770/');
      await p.fill('#nameForm input[name=name]', n);
      await p.click('#nameForm button[type=submit]');
      await p.waitForFunction(() => document.querySelector('#syncBadge').textContent === '已同步');
      assert.ok(!(await p.isVisible('#demoBanner')), '正式模式不顯示示範提示');
    }
    // 爸爸新增
    await a.click('[data-action=add]');
    await a.fill('#itemForm [name=name]', '米');
    await a.fill('#itemForm [name=unit]', '包');
    await a.fill('#itemForm [name=qty]', '2');
    await a.fill('#itemForm [name=threshold]', '1');
    await a.click('#itemForm button[type=submit]');
    await a.waitForFunction(() => document.querySelector('#syncBadge').textContent === '已同步');
    // 媽媽回到頁面（focus）後看到
    await b.evaluate(() => window.dispatchEvent(new Event('focus')));
    await b.waitForSelector('.item:has-text("米")');
    // 兩人同時按 +
    await Promise.all([a.click('.item:has-text("米") [data-action=inc]'), b.click('.item:has-text("米") [data-action=inc]')]);
    await wait(1500);
    await a.evaluate(() => window.dispatchEvent(new Event('focus')));
    await b.evaluate(() => window.dispatchEvent(new Event('focus')));
    await wait(800);
    assert.strictEqual(await a.textContent('.item:has-text("米") .qty b'), '4', '兩人各 +1 都算到（爸爸畫面）');
    assert.strictEqual(await b.textContent('.item:has-text("米") .qty b'), '4', '兩人各 +1 都算到（媽媽畫面）');
    // 離線：操作先存起來，恢復後補送
    apiDown = true;
    await b.click('.item:has-text("米") [data-action=dec]');
    await b.waitForFunction(() => document.querySelector('#syncBadge').textContent.startsWith('離線'));
    assert.strictEqual(await b.textContent('.item:has-text("米") .qty b'), '3', '離線時畫面先反映');
    await shot(b, '09-offline.png');
    apiDown = false;
    await b.click('#syncBadge');
    await b.waitForFunction(() => document.querySelector('#syncBadge').textContent === '已同步');
    const srv = gas.get().state.items.find(i => i.name === '米');
    assert.strictEqual(srv.qty, 3, '恢復連線後補送成功');
    assert.strictEqual(srv.updatedBy, '媽媽');
    await b.click('#tab-log');
    await shot(b, '10-sync-log.png');
    const blog = await b.$$eval('.log', els => els.map(e => e.textContent));
    assert.ok(blog.some(l => l.includes('爸爸') && l.includes('米')) && blog.some(l => l.includes('媽媽')));

    /* ===== 舊資料（只有層數）＋兩人同步改位置名稱 ===== */
    for (const p of [a, b]) { await p.click('#tab-spots'); await p.click('.spot-head:has-text("冰箱")'); }
    assert.deepStrictEqual(await a.$$eval('.spot.open .layer-title', els => els.map(e => e.textContent)), ['第 1 層', '第 2 層', '第 3 層'], '舊資料顯示第 N 層');
    assert.ok((await a.textContent('.spot.open .layer:has-text("第 2 層")')).includes('奶油'), '舊的層數對應正確');
    await a.click('.spot.open [data-action=edit-spot]');
    await a.fill('#spotForm .sec-row[data-i="0"] .sec-name', '冷藏上層');
    await a.fill('#spotForm .sec-row[data-i="1"] .sec-name', '門邊');
    await a.fill('#spotForm .sec-row[data-i="2"] .sec-name', '冷凍庫');
    await a.click('#spotForm button[type=submit]');
    await a.waitForFunction(() => document.querySelector('#syncBadge').textContent === '已同步');
    const srvSpot = gas.get().state.spots.find(x => x.name === '冰箱');
    assert.ok(srvSpot.sections.includes('門邊'), '寫進試算表：' + srvSpot.sections);
    await b.evaluate(() => window.dispatchEvent(new Event('focus')));
    await b.waitForSelector('.spot.open .layer:has-text("門邊") .chip:has-text("奶油")');
    assert.deepStrictEqual(await b.$$eval('.spot.open .layer-title', els => els.map(e => e.textContent)), ['冷藏上層', '門邊', '冷凍庫'], '另一支手機看到新名稱');
    // 媽媽把奶油移到冷凍庫，同時爸爸幫奶油 +1：兩邊都保留
    await b.click('.spot.open .chip:has-text("奶油")');
    await b.selectOption('#itemForm [name=sectionId]', { label: '冷凍庫' });
    await Promise.all([b.click('#itemForm button[type=submit]'), a.click('#tab-stock').then(() => a.click('.item:has-text("奶油") [data-action=inc]'))]);
    await wait(1500);
    for (const p of [a, b]) await p.evaluate(() => window.dispatchEvent(new Event('focus')));
    await wait(800);
    const butter = gas.get().state.items.find(i => i.name === '奶油');
    assert.strictEqual(butter.qty, 3);
    assert.strictEqual(butter.slot, 0);
    assert.ok((await a.textContent('.item:has-text("奶油") .loc')).includes('冰箱・冷凍庫'));

    console.log('errors:', errors);
    assert.deepStrictEqual(errors.filter(e => !e.includes('503') && !e.includes('Failed to load resource')), [], '不應有 console 錯誤');
    console.log('瀏覽器測試全部通過');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
