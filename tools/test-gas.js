// 用模擬的 Apps Script 環境測試 Code.gs 的邏輯
const assert = require('assert');
const { loadGas } = require('./gas-mock');
const HS = require('../js/core.js');

const g = loadGas();
let r = g.get();
assert.strictEqual(r.result, 'success');
assert.deepStrictEqual(Object.keys(g.sheets).sort(), ['收納點', '用品', '紀錄'].sort(), '三個工作表要自動建立');
assert.strictEqual(r.state.spots.length, 5, '預設 5 個收納點');
assert.strictEqual(g.sheets['用品'].data[0][1], '名稱');
const fridge = r.state.spots.find(s => s.name === '冰箱');

// 新增品項（名稱看起來像數字、帶小數數量）
r = g.post({ ops: [
  { opId: 'a1', type: 'item.upsert', id: 'i1', who: 'Adam', patch: { name: '衛生紙', category: '衛浴', qty: 18, unit: '包', threshold: 6, spotId: fridge.id, slot: 2, rateDays: 4, rateAmount: 1 }, summary: '新增' },
  { opId: 'a2', type: 'item.upsert', id: 'i2', who: 'Adam', patch: { name: '001', qty: 1.5, unit: '瓶', threshold: 1 } },
  { opId: 'a3', type: 'item.upsert', id: 'bad', who: 'Adam', patch: { qty: 3 } } // 沒名稱：忽略
] });
assert.strictEqual(r.result, 'success');
assert.strictEqual(r.state.items.length, 2);
const i2 = r.state.items.find(i => i.id === 'i2');
assert.strictEqual(i2.name, '001', '文字欄要保持文字');
assert.strictEqual(i2.qty, 1.5);
assert.strictEqual(r.state.logs.length, 2);
assert.strictEqual(r.state.logs[0].target, '001', '最新紀錄在最前面');

// 重送同一個 opId 不會重複套用
r = g.post({ ops: [{ opId: 'b1', type: 'item.adjust', id: 'i2', delta: 1, who: 'Jenny' }] });
r = g.post({ ops: [{ opId: 'b1', type: 'item.adjust', id: 'i2', delta: 1, who: 'Jenny' }] });
assert.strictEqual(r.state.items.find(i => i.id === 'i2').qty, 2.5, '重送不重複加');
assert.ok(r.applied.includes('b1'));

// 兩人同時改不同欄位：都保留
r = g.post({ ops: [
  { opId: 'c1', type: 'item.upsert', id: 'i2', who: 'Adam', patch: { note: '買大瓶' } },
  { opId: 'c2', type: 'item.upsert', id: 'i2', who: 'Jenny', patch: { threshold: 2 } },
  { opId: 'c3', type: 'item.adjust', id: 'i2', delta: -1, who: 'Jenny' },
  { opId: 'c4', type: 'item.adjust', id: 'i2', delta: -1, who: 'Adam' }
] });
let it = r.state.items.find(i => i.id === 'i2');
assert.strictEqual(it.note, '買大瓶');
assert.strictEqual(it.threshold, 2);
assert.strictEqual(it.qty, 0.5, '兩個 −1 都要算到');
assert.strictEqual(it.updatedBy, 'Adam');

// 不會扣到負數
r = g.post({ ops: [{ opId: 'c5', type: 'item.adjust', id: 'i2', delta: -5, who: 'Adam' }] });
assert.strictEqual(r.state.items.find(i => i.id === 'i2').qty, 0);

// 自動扣量計算
const t0 = 1_700_000_000_000;
const ham = { qty: 3, rateDays: 3, rateAmount: 1, qtySetAt: t0, threshold: 2 };
assert.strictEqual(HS.round2(HS.currentQty(ham, t0 + 0.21 * HS.DAY_MS)), 2.93);
assert.strictEqual(HS.needsRestock(ham, t0), false);
assert.ok(Math.abs(HS.daysToThreshold(ham, t0) - 3) < 1e-9);
assert.strictEqual(HS.currentQty(ham, t0 + 100 * HS.DAY_MS), 0, '不低於 0');
assert.strictEqual(HS.needsRestock(ham, t0 + 4 * HS.DAY_MS), true);
assert.strictEqual(HS.daysToThreshold({ qty: 3 }, t0), null, '沒設扣量回傳 null');
assert.strictEqual(HS.fmtQty(1.9333), '1.93');

// 改扣量速度時保留已扣掉的量
const st = { items: { x: { id: 'x', name: 'x', qty: 10, rateDays: 1, rateAmount: 1, qtySetAt: t0, threshold: 0, deleted: false } }, spots: {} };
HS.applyOp(st, { type: 'item.upsert', id: 'x', patch: { rateDays: 2 } }, t0 + 4 * HS.DAY_MS);
assert.strictEqual(st.items.x.qty, 6);
assert.strictEqual(st.items.x.qtySetAt, t0 + 4 * HS.DAY_MS);

// 收納點：減少層數、刪除時品項不會被刪
r = g.post({ ops: [{ opId: 'd1', type: 'spot.upsert', id: fridge.id, who: 'Adam', patch: { layers: 1, name: '大冰箱' } }] });
it = r.state.items.find(i => i.id === 'i1');
assert.strictEqual(it.slot, 0, '超出層數的改為未指定層');
assert.strictEqual(r.state.spots.find(s => s.id === fridge.id).name, '大冰箱');
r = g.post({ ops: [{ opId: 'd2', type: 'spot.delete', id: fridge.id, who: 'Adam' }] });
assert.strictEqual(r.state.spots.length, 4);
it = r.state.items.find(i => i.id === 'i1');
assert.strictEqual(it.spotId, '', '刪除收納點後品項變未指定位置');
r = g.post({ ops: [{ opId: 'd3', type: 'spot.upsert', id: 'snew', who: 'Adam', patch: { name: '鞋櫃', layers: 3, order: 9 } }] });
assert.ok(r.state.spots.find(s => s.name === '鞋櫃' && s.layers === 3));

// 刪除品項（墓碑），之後別人的修改不會讓它復活
r = g.post({ ops: [{ opId: 'e1', type: 'item.upsert', id: 'i2', who: 'Adam', patch: { deleted: true } }] });
assert.ok(!r.state.items.find(i => i.id === 'i2'));
r = g.post({ ops: [{ opId: 'e2', type: 'item.adjust', id: 'i2', delta: 1, who: 'Jenny' }, { opId: 'e3', type: 'item.upsert', id: 'i2', who: 'Jenny', patch: { note: 'x' } }] });
assert.ok(!r.state.items.find(i => i.id === 'i2'));

// 不合法內容
assert.strictEqual(g.post('not json').result, 'error');
r = g.post({ ops: [{ opId: 'f1', type: 'hack', id: 'i1' }, { opId: 'f2', type: 'item.upsert', id: 'i1', who: 'A', patch: { qty: -3, updatedBy: 'x', evil: 1 } }] });
it = r.state.items.find(i => i.id === 'i1');
assert.strictEqual(it.qty, 0, '負數變 0');
assert.strictEqual(it.evil, undefined);
assert.strictEqual(it.updatedBy, 'A');

// 試算表內容與重新讀取一致
const g2rows = g.sheets['用品'].data.length;
assert.strictEqual(g2rows, 3, '標題 + 2 筆（含已刪除墓碑）');
console.log('logs rows:', g.sheets['紀錄'].data.length - 1);
console.log('Code.gs 測試全部通過');

/* ===== 收納點的位置：自訂名稱 ===== */
{
  const g3 = loadGas();
  let s = g3.get();
  const fr = s.state.spots.find(x => x.name === '冰箱');
  assert.deepStrictEqual(HS.spotSections(fr).map(x => x.name), ['冷藏上層', '冷藏下層', '蔬果室', '門邊', '冷凍庫'], '新試算表的預設位置有名稱');
  assert.strictEqual(g3.sheets['收納點'].data[0][7], '位置清單');
  assert.strictEqual(g3.sheets['用品'].data[0][16], '位置ID');

  // 自訂名稱新增收納點（含 0 個位置的）
  s = g3.post({ ops: [
    { opId: 'n1', type: 'spot.upsert', id: 'sk', who: 'Adam', patch: { name: '鞋櫃', order: 9, sections: [{ id: 'a1', name: '上層' }, { id: 'a2', name: '拖鞋區' }, { id: 'a3', name: '  ' }] } },
    { opId: 'n2', type: 'spot.upsert', id: 'sz', who: 'Adam', patch: { name: '玄關抽屜', order: 10, sections: [] } },
    { opId: 'n3', type: 'item.upsert', id: 'k1', who: 'Adam', patch: { name: '鞋油', qty: 1, unit: '罐', threshold: 0, spotId: 'sk', sectionId: 'a2', slot: 0 } },
    { opId: 'n4', type: 'item.upsert', id: 'k2', who: 'Adam', patch: { name: '電池', qty: 4, unit: '顆', threshold: 2, spotId: 'sz', sectionId: '' } }
  ] });
  const sk = s.state.spots.find(x => x.id === 'sk');
  assert.deepStrictEqual(HS.spotSections(sk), [{ id: 'a1', name: '上層' }, { id: 'a2', name: '拖鞋區' }], '空白名稱被略過');
  assert.deepStrictEqual(HS.spotSections(s.state.spots.find(x => x.id === 'sz')), [], '可以沒有位置');
  let k1 = s.state.items.find(i => i.id === 'k1');
  assert.strictEqual(HS.itemSection(k1, sk).name, '拖鞋區');

  // 改名＋排序：品項還在同一個位置
  s = g3.post({ ops: [{ opId: 'n5', type: 'spot.upsert', id: 'sk', who: 'Jenny', patch: { sections: [{ id: 'a2', name: '室內拖' }, { id: 'a1', name: '最上層' }] } }] });
  k1 = s.state.items.find(i => i.id === 'k1');
  assert.strictEqual(HS.itemSection(k1, s.state.spots.find(x => x.id === 'sk')).name, '室內拖', '改名後品項不會掉');
  assert.strictEqual(k1.updatedBy, 'Adam', '改名不會動到品項');

  // 改名同時別人改了品項數量：兩邊都保留
  s = g3.post({ ops: [
    { opId: 'n6', type: 'item.adjust', id: 'k1', delta: 1, who: 'Jenny' },
    { opId: 'n7', type: 'spot.upsert', id: 'sk', who: 'Adam', patch: { sections: [{ id: 'a2', name: '拖鞋' }, { id: 'a1', name: '最上層' }] } }
  ] });
  k1 = s.state.items.find(i => i.id === 'k1');
  assert.strictEqual(k1.qty, 2);
  assert.strictEqual(HS.itemSection(k1, s.state.spots.find(x => x.id === 'sk')).name, '拖鞋');

  // 刪掉位置：品項留在收納點，但變成未指定位置
  s = g3.post({ ops: [{ opId: 'n8', type: 'spot.upsert', id: 'sk', who: 'Adam', patch: { sections: [{ id: 'a1', name: '最上層' }] } }] });
  k1 = s.state.items.find(i => i.id === 'k1');
  assert.strictEqual(k1.spotId, 'sk');
  assert.strictEqual(k1.sectionId, '');
  assert.strictEqual(HS.itemSection(k1, s.state.spots.find(x => x.id === 'sk')), null);

  // 換收納點但沒給位置：舊的位置 id 清掉
  s = g3.post({ ops: [
    { opId: 'n9', type: 'item.upsert', id: 'k1', who: 'Adam', patch: { sectionId: 'a1' } },
    { opId: 'n10', type: 'item.upsert', id: 'k1', who: 'Adam', patch: { spotId: fr.id } }
  ] });
  assert.strictEqual(s.state.items.find(i => i.id === 'k1').sectionId, '');

  // 惡意內容
  s = g3.post({ ops: [{ opId: 'n11', type: 'spot.upsert', id: 'sk', who: 'A', patch: { sections: 'not json' } },
    { opId: 'n12', type: 'item.upsert', id: 'k2', who: 'A', patch: { sectionId: '<script>' } }] });
  assert.deepStrictEqual(HS.spotSections(s.state.spots.find(x => x.id === 'sk')), []);
  assert.strictEqual(s.state.items.find(i => i.id === 'k2').sectionId, 'script');
  assert.strictEqual(HS.cleanSections(Array.from({ length: 99 }, (_, i) => ({ id: 'x' + i, name: 'n' + i }))).length, 40, '最多 40 個位置');
  assert.deepStrictEqual(HS.cleanSections([{ id: 'a', name: '甲' }, { id: 'a', name: '乙' }]).map(x => x.id), ['a', 'n2'], '重複 id 會換一個');
}

/* ===== 舊版（只有層數）的試算表升級 ===== */
{
  const path = require('path');
  const old = loadGas({ file: path.join(__dirname, 'legacy', 'Code-v1.gs') });
  let s = old.get();
  const fr = s.state.spots.find(x => x.name === '冰箱');
  assert.strictEqual(fr.layers, 3);
  old.post({ ops: [{ opId: 'o1', type: 'item.upsert', id: 'h1', who: 'Adam', patch: { name: '火腿', qty: 2, unit: '個', threshold: 1, spotId: fr.id, slot: 2 } }] });
  assert.strictEqual(old.sheets['收納點'].data[0].length, 7, '舊版只有 7 欄');

  // 換成新版 Code.gs，沿用同一份試算表
  const nw = loadGas({ sheets: old.sheets });
  s = nw.get();
  assert.strictEqual(old.sheets['收納點'].data[0][7], '位置清單', '標題列自動補上新欄位');
  assert.strictEqual(old.sheets['用品'].data[0][16], '位置ID');
  assert.strictEqual(old.sheets['收納點'].formats[8], '@', '新文字欄設成純文字');
  let spot = s.state.spots.find(x => x.id === fr.id);
  assert.strictEqual(spot.sections, '');
  assert.deepStrictEqual(HS.spotSections(spot).map(x => x.name), ['第 1 層', '第 2 層', '第 3 層'], '舊資料顯示成第 N 層');
  let h = s.state.items.find(i => i.id === 'h1');
  assert.strictEqual(HS.itemSection(h, spot).name, '第 2 層', '舊的 slot 對應到第 2 層');

  // 第一次改名：沿用 L1..L3 的 id，火腿還在原來那格
  s = nw.post({ ops: [{ opId: 'o2', type: 'spot.upsert', id: fr.id, who: 'Adam', patch: { sections: [{ id: 'L1', name: '冷藏上層' }, { id: 'L2', name: '門邊' }, { id: 'L3', name: '冷凍庫' }, { id: 'x9', name: '蔬果室' }] } }] });
  spot = s.state.spots.find(x => x.id === fr.id);
  h = s.state.items.find(i => i.id === 'h1');
  assert.strictEqual(HS.itemSection(h, spot).name, '門邊');
  assert.strictEqual(h.updatedBy, 'Adam');
  // 舊版畫面（快取的舊 app.js）送 slot：仍然可用
  s = nw.post({ ops: [{ opId: 'o3', type: 'item.upsert', id: 'h1', who: '舊手機', patch: { slot: 3 } }] });
  h = s.state.items.find(i => i.id === 'h1');
  assert.strictEqual(HS.itemSection(h, s.state.spots.find(x => x.id === fr.id)).name, '冷凍庫');
  // 舊資料用新版指定位置
  s = nw.post({ ops: [{ opId: 'o4', type: 'item.upsert', id: 'h1', who: 'Adam', patch: { sectionId: 'x9' } }] });
  h = s.state.items.find(i => i.id === 'h1');
  assert.strictEqual(h.slot, 0);
  assert.strictEqual(HS.itemSection(h, s.state.spots.find(x => x.id === fr.id)).name, '蔬果室');
  // 再讀一次試算表，資料一致
  const again = loadGas({ sheets: old.sheets }).get();
  assert.strictEqual(HS.itemSection(again.state.items[0], again.state.spots.find(x => x.id === fr.id)).name, '蔬果室');
}
console.log('位置自訂名稱與舊資料升級測試通過');

// 補貨通知：低於門檻只通知一次、補貨後重置、行事曆與觸發條件
{
  const n = loadGas({ props: { TELEGRAM_BOT_TOKEN: 'test-token', TELEGRAM_CHAT_ID: '123' } });
  const sent = () => n.fetchLog.calls;
  const events = () => n.calendars['家庭'].events;
  n.post({ ops: [
    { opId: 'n1', type: 'item.upsert', id: 'p1', who: 'Adam', patch: { name: '衛生紙', qty: 10, unit: '包', threshold: 3 } },
    { opId: 'n2', type: 'item.upsert', id: 'p2', who: 'Adam', patch: { name: '牙膏', qty: 5, unit: '條', threshold: 2 } }
  ] });

  // 都夠：不通知
  assert.strictEqual(n.ctx.checkLowStock().notified, 0);
  assert.strictEqual(sent().length, 0);

  // 衛生紙掉到門檻：通知一則，列出剩餘與門檻，日曆加全天提醒
  n.post({ ops: [{ opId: 'n3', type: 'item.adjust', id: 'p1', delta: -8, who: 'Adam' }] });
  let r = n.ctx.checkLowStock();
  assert.strictEqual(r.notified, 1);
  assert.strictEqual(sent().length, 1);
  assert.ok(sent()[0].url.includes('/bottest-token/sendMessage'));
  assert.strictEqual(sent()[0].body.chat_id, '123');
  assert.ok(sent()[0].body.text.includes('衛生紙：剩 2包（補貨門檻 3包）'), sent()[0].body.text);
  assert.ok(!sent()[0].body.text.includes('牙膏'));
  assert.deepStrictEqual(events().map(e => e.title), ['補貨：衛生紙']);
  assert.strictEqual(events()[0].start.getTime(), n.ctx.saturdayReminderStart_(Date.now()).getTime(), '提醒排在當週週六早上');
  assert.strictEqual(events()[0].end - events()[0].start, 30 * 60 * 1000, '長度 30 分鐘');
  assert.deepStrictEqual(events()[0].reminders, [0], '開始時跳出通知');
  assert.strictEqual(n.calendars['(default)'].events.length, 0, '有「家庭」日曆就不用預設日曆');

  // 隔天再檢查：還是低，不重複通知、不重複建立提醒
  n.ctx.checkLowStock();
  assert.strictEqual(sent().length, 1);
  assert.strictEqual(events().length, 1);

  // 另一項也掉下去：只通知新的那一項
  n.post({ ops: [{ opId: 'n4', type: 'item.adjust', id: 'p2', delta: -4, who: 'Adam' }] });
  n.ctx.checkLowStock();
  assert.strictEqual(sent().length, 2);
  assert.ok(sent()[1].body.text.includes('牙膏') && !sent()[1].body.text.includes('衛生紙'));
  assert.deepStrictEqual(events().map(e => e.title), ['補貨：衛生紙、牙膏'], '同一週的品項併進同一個週六事件');

  // 補貨回到門檻以上：清掉記錄，不通知；再掉下去才會再通知一次
  n.post({ ops: [{ opId: 'n5', type: 'item.adjust', id: 'p1', delta: 10, who: 'Adam' }] });
  n.ctx.checkLowStock();
  assert.strictEqual(sent().length, 2);
  assert.deepStrictEqual(JSON.parse(n.props.LOW_STOCK_NOTIFIED), ['p2']);
  n.post({ ops: [{ opId: 'n6', type: 'item.adjust', id: 'p1', delta: -11, who: 'Adam' }] });
  n.ctx.checkLowStock();
  assert.strictEqual(sent().length, 3);
  assert.deepStrictEqual(events().map(e => e.title), ['補貨：衛生紙、牙膏'], '已在標題裡的品項不重複加');
}
{
  // 週六日期：週一～週六用當週週六，週日用下一個週六；一律台北時間 09:00
  const g2 = loadGas();
  const sat = ts => g2.ctx.saturdayReminderStart_(Date.parse(ts)).toISOString();
  assert.strictEqual(sat('2026-12-07T10:00:00+08:00'), '2026-12-12T01:00:00.000Z', '週一→當週週六 09:00');
  assert.strictEqual(sat('2026-12-11T23:59:00+08:00'), '2026-12-12T01:00:00.000Z', '週五');
  assert.strictEqual(sat('2026-12-12T20:00:00+08:00'), '2026-12-12T01:00:00.000Z', '週六當天用今天');
  assert.strictEqual(sat('2026-12-13T00:30:00+08:00'), '2026-12-19T01:00:00.000Z', '週日→下個週六');
  assert.strictEqual(sat('2026-12-13T23:00:00+08:00'), '2026-12-19T01:00:00.000Z', '週日晚上');
  assert.strictEqual(sat('2026-12-12T23:30:00Z'), '2026-12-19T01:00:00.000Z', 'UTC 週六深夜＝台北週日');
  // 該週六已有人手動建立的「補貨：…」事件：併入，不另外建立
  const n = loadGas({ props: { TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1' } });
  const start = n.ctx.saturdayReminderStart_(Date.now());
  n.calendars['家庭'].createEvent('補貨：洗衣精', start, new Date(start.getTime() + 1800000));
  n.post({ ops: [{ opId: 'w1', type: 'item.upsert', id: 'p1', who: 'Adam', patch: { name: '電池', qty: 0, unit: '顆', threshold: 1 } }] });
  n.ctx.checkLowStock();
  assert.deepStrictEqual(n.calendars['家庭'].events.map(e => e.title), ['補貨：洗衣精、電池']);
}
{
  // Telegram 傳送失敗：不記錄已通知，下次還會再試，且不會先建立日曆提醒
  const n = loadGas({ props: { TELEGRAM_BOT_TOKEN: 'test-token', TELEGRAM_CHAT_ID: '123' } });
  n.post({ ops: [{ opId: 'f1', type: 'item.upsert', id: 'p1', who: 'Adam', patch: { name: '洗衣精', qty: 0, unit: '瓶', threshold: 1 } }] });
  n.fetchLog.status = 500;
  assert.throws(() => n.ctx.checkLowStock(), /Telegram 傳送失敗/);
  assert.strictEqual(n.calendars['家庭'].events.length, 0);
  n.fetchLog.status = 200;
  assert.strictEqual(n.ctx.checkLowStock().notified, 1);
  assert.strictEqual(n.calendars['家庭'].events.length, 1);
  // 連線錯誤的訊息不能帶出 token
  const m = loadGas({ props: { TELEGRAM_BOT_TOKEN: 'secret-xyz', TELEGRAM_CHAT_ID: '1' } });
  m.fetchLog.fail = true;
  m.post({ ops: [{ opId: 'f2', type: 'item.upsert', id: 'p1', who: 'Adam', patch: { name: 'A', qty: 0, unit: '個', threshold: 1 } }] });
  assert.throws(() => m.ctx.checkLowStock(), e => !String(e.message).includes('secret-xyz'));
  // 沒設定 token：丟出明確錯誤
  const u = loadGas();
  u.post({ ops: [{ opId: 'f3', type: 'item.upsert', id: 'p1', who: 'Adam', patch: { name: 'A', qty: 0, unit: '個', threshold: 1 } }] });
  assert.throws(() => u.ctx.checkLowStock(), /尚未設定 Telegram/);
}
{
  // 行事曆：找不到「家庭」退回預設日曆；日曆壞掉時通知照送並補一則警告
  const calendars = { '(default)': { events: [],
    createEvent(t) { const ev = { title: t, getTitle: () => t, setTitle() {}, addPopupReminder() {} }; this.events.push(ev); return ev; },
    getEvents() { return []; } } };
  const n = loadGas({ calendars, props: { TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1' } });
  n.post({ ops: [{ opId: 'c1', type: 'item.upsert', id: 'p1', who: 'Adam', patch: { name: '電池', qty: 0, unit: '顆', threshold: 1 } }] });
  n.ctx.checkLowStock();
  assert.deepStrictEqual(calendars['(default)'].events.map(e => e.title), ['補貨：電池']);
  const broken = loadGas({ props: { TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1' } });
  broken.calendars['家庭'].broken = true;
  broken.post({ ops: [{ opId: 'c2', type: 'item.upsert', id: 'p1', who: 'Adam', patch: { name: '電池', qty: 0, unit: '顆', threshold: 1 } }] });
  assert.strictEqual(broken.ctx.checkLowStock().calendarFailed, 1);
  assert.strictEqual(broken.fetchLog.calls.length, 2);
  assert.ok(broken.fetchLog.calls[1].body.text.includes('行事曆提醒沒建立成功'));
}
{
  // 觸發條件：重複執行 setupNotify 只會留下一個每天 8:55 的觸發條件，並傳測試訊息
  const n = loadGas({ props: { TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1' } });
  n.ctx.setupNotify();
  n.ctx.setupNotify();
  assert.strictEqual(n.triggers.length, 1);
  assert.deepStrictEqual([n.triggers[0].fn, n.triggers[0].days, n.triggers[0].hour, n.triggers[0].minute, n.triggers[0].tz], ['checkLowStock', 1, 8, 55, 'Asia/Taipei']);
  assert.ok(n.fetchLog.calls[0].body.text.startsWith('HomeStock 補貨通知已接上 ✅'));
}
console.log('補貨通知測試通過');
