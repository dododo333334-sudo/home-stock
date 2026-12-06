/**
 * 家庭日用品庫存｜Google 試算表同步服務（Apps Script）
 * 請從要存資料的試算表開啟「擴充功能 > Apps Script」，把本檔全部貼上後部署為網頁應用程式。
 * 第一次執行會自動建立「用品」「收納點」「紀錄」三個工作表。
 * 本檔由 tools/build-code-gs.js 產生，前半段與網頁的 js/core.js 相同。
 */
/* eslint-disable no-var */
var HS = (function () {
  var DAY_MS = 86400000;

  // 欄位定義：key、型別、試算表欄名
  var ITEM_FIELDS = [
    ['id', 'text', 'ID'],
    ['name', 'text', '名稱'],
    ['category', 'text', '分類'],
    ['qty', 'num', '數量'],
    ['unit', 'text', '單位'],
    ['threshold', 'num', '補貨門檻'],
    ['spotId', 'text', '收納點ID'],
    ['slot', 'num', '層格'],
    ['note', 'text', '備註'],
    ['rateDays', 'num', '扣量天數'],
    ['rateAmount', 'num', '扣量數量'],
    ['buyAmount', 'num', '每次購買量'],
    ['qtySetAt', 'num', '數量設定時間'],
    ['updatedAt', 'num', '更新時間'],
    ['updatedBy', 'text', '更新者'],
    ['deleted', 'bool', '已刪除']
  ];
  var SPOT_FIELDS = [
    ['id', 'text', 'ID'],
    ['name', 'text', '名稱'],
    ['layers', 'num', '層數'],
    ['order', 'num', '排序'],
    ['updatedAt', 'num', '更新時間'],
    ['updatedBy', 'text', '更新者'],
    ['deleted', 'bool', '已刪除']
  ];
  var LOG_FIELDS = [
    ['at', 'num', '時間戳'],
    ['time', 'text', '時間'],
    ['opId', 'text', '操作編號'],
    ['who', 'text', '誰'],
    ['action', 'text', '動作'],
    ['target', 'text', '品項'],
    ['detail', 'text', '內容']
  ];
  // 使用者可以修改的欄位（id、時間、更新者由系統填）
  var ITEM_EDITABLE = ['name', 'category', 'qty', 'unit', 'threshold', 'spotId', 'slot', 'note',
    'rateDays', 'rateAmount', 'buyAmount', 'deleted'];
  var SPOT_EDITABLE = ['name', 'layers', 'order', 'deleted'];
  var DEFAULT_CATEGORIES = ['衛浴', '廚房', '清潔', '食品', '其他'];

  function num(v, def) {
    var n = typeof v === 'number' ? v : parseFloat(v);
    return isFinite(n) ? n : (def === undefined ? 0 : def);
  }
  function round2(n) { return Math.round(n * 100) / 100; }
  function str(v, max) {
    var s = v === null || v === undefined ? '' : String(v);
    s = s.replace(/[\u0000-\u001f]/g, ' ').trim();
    return max ? s.slice(0, max) : s;
  }

  function fieldMap(fields) {
    var m = {};
    for (var i = 0; i < fields.length; i++) m[fields[i][0]] = fields[i][1];
    return m;
  }
  var ITEM_TYPES = fieldMap(ITEM_FIELDS);
  var SPOT_TYPES = fieldMap(SPOT_FIELDS);

  function coerce(type, v) {
    if (type === 'num') return num(v, 0);
    if (type === 'bool') return v === true || v === 'TRUE' || v === 'true' || v === 1 || v === '1';
    return str(v, 500);
  }

  // 每天消耗量（沒設定自動扣量時回傳 0）
  function rate(item) {
    var d = num(item.rateDays), a = num(item.rateAmount);
    return d > 0 && a > 0 ? a / d : 0;
  }
  // 目前數量 = 上次設定數量 − 經過天數 × 每天消耗量（不低於 0）
  function currentQty(item, now) {
    var q = num(item.qty);
    var r = rate(item);
    if (!r) return Math.max(0, q);
    var days = Math.max(0, (now - num(item.qtySetAt, now)) / DAY_MS);
    return Math.max(0, q - days * r);
  }
  function needsRestock(item, now) {
    return round2(currentQty(item, now)) <= num(item.threshold);
  }
  // 距離到達補貨門檻還有幾天；沒有自動扣量回傳 null，已經低於門檻回傳 0
  function daysToThreshold(item, now) {
    var r = rate(item);
    if (!r) return null;
    var left = currentQty(item, now) - num(item.threshold);
    return left <= 0 ? 0 : left / r;
  }
  // 建議購買量
  function suggestBuy(item, now) {
    var cur = currentQty(item, now);
    if (num(item.buyAmount) > 0) return num(item.buyAmount);
    var th = num(item.threshold);
    var target = Math.max(th * 2, th + 1) + rate(item) * 14; // 門檻的兩倍，再多兩週用量
    return Math.max(1, Math.ceil(target - cur));
  }
  function fmtQty(n) {
    var r = round2(n);
    return String(r);
  }

  function sanitizePatch(kind, patch) {
    var allowed = kind === 'item' ? ITEM_EDITABLE : SPOT_EDITABLE;
    var types = kind === 'item' ? ITEM_TYPES : SPOT_TYPES;
    var out = {};
    if (!patch || typeof patch !== 'object') return out;
    for (var i = 0; i < allowed.length; i++) {
      var k = allowed[i];
      if (Object.prototype.hasOwnProperty.call(patch, k)) {
        var v = coerce(types[k], patch[k]);
        if (types[k] === 'num') {
          v = Math.max(0, v);
          if (k === 'layers' || k === 'slot') v = Math.min(50, Math.round(v));
          v = round2(Math.min(v, 1e9));
        }
        out[k] = v;
      }
    }
    return out;
  }

  function blank(kind, id) {
    var fields = kind === 'item' ? ITEM_FIELDS : SPOT_FIELDS;
    var o = {};
    for (var i = 0; i < fields.length; i++) {
      var t = fields[i][1];
      o[fields[i][0]] = t === 'num' ? 0 : (t === 'bool' ? false : '');
    }
    o.id = id;
    if (kind === 'spot') o.layers = 1;
    return o;
  }

  /*
   * 套用一個操作到 state（就地修改）。
   * state = { items: {id: item}, spots: {id: spot} }
   * op = { opId, type, id, patch, delta, who, at, summary, target }
   *   type: 'item.upsert' | 'item.adjust' | 'spot.upsert' | 'spot.delete'
   * 回傳 { changed: [{kind, id}], log: {...} } 或 null（操作無效）。
   * 以「單一品項、單一欄位」合併，不會整份覆蓋：兩人同時改不同欄位都會保留；
   * 加減數量用差值（delta）套在伺服器當下的數量上，同時按 + 不會互相吃掉。
   */
  function applyOp(state, op, now) {
    if (!op || typeof op !== 'object') return null;
    var id = str(op.id, 80);
    if (!id) return null;
    var who = str(op.who, 40) || '某人';
    var changed = [];
    var action = '';
    var target = '';
    var item, spot;
    var summary = str(op.summary, 300);

    if (op.type === 'item.upsert') {
      var p = sanitizePatch('item', op.patch);
      item = state.items[id];
      if (!item) {
        if (!p.name) return null; // 新增時一定要有名稱
        item = blank('item', id);
        item.qtySetAt = now;
        state.items[id] = item;
        action = '新增';
      } else if (item.deleted && p.deleted !== false) {
        return null; // 已被別人刪除的品項不再接受修改
      } else {
        action = p.deleted ? '刪除' : '修改';
      }
      var rateChanged = ('rateDays' in p && p.rateDays !== item.rateDays) ||
        ('rateAmount' in p && p.rateAmount !== item.rateAmount);
      if ('qty' in p) {
        item.qtySetAt = now;
      } else if (rateChanged) {
        // 改扣量速度前，先把舊速度扣到現在，保留已經用掉的量
        item.qty = round2(currentQty(item, now));
        item.qtySetAt = now;
      }
      for (var k in p) if (Object.prototype.hasOwnProperty.call(p, k)) item[k] = p[k];
      item.updatedAt = now;
      item.updatedBy = who;
      target = item.name;
      changed.push({ kind: 'item', id: id });
    } else if (op.type === 'item.adjust') {
      item = state.items[id];
      if (!item || item.deleted) return null;
      var delta = num(op.delta);
      if (!delta) return null;
      var before = currentQty(item, now);
      item.qty = round2(Math.max(0, before + delta));
      item.qtySetAt = now;
      item.updatedAt = now;
      item.updatedBy = who;
      action = delta > 0 ? '增加' : '減少';
      target = item.name;
      changed.push({ kind: 'item', id: id });
      if (!summary) summary = fmtQty(before) + ' → ' + fmtQty(item.qty) + ' ' + item.unit;
    } else if (op.type === 'spot.upsert') {
      var sp = sanitizePatch('spot', op.patch);
      spot = state.spots[id];
      if (!spot) {
        if (!sp.name) return null;
        spot = blank('spot', id);
        state.spots[id] = spot;
        action = '新增收納點';
      } else if (spot.deleted) {
        return null;
      } else {
        action = '修改收納點';
      }
      for (var k2 in sp) if (Object.prototype.hasOwnProperty.call(sp, k2)) spot[k2] = sp[k2];
      if (spot.layers < 1) spot.layers = 1;
      spot.updatedAt = now;
      spot.updatedBy = who;
      target = spot.name;
      changed.push({ kind: 'spot', id: id });
      // 層數變少時，放在被移除層的東西改成「未指定層」
      for (var iid in state.items) {
        var it = state.items[iid];
        if (it.spotId === id && it.slot > spot.layers) {
          it.slot = 0; it.updatedAt = now; it.updatedBy = who;
          changed.push({ kind: 'item', id: iid });
        }
      }
    } else if (op.type === 'spot.delete') {
      spot = state.spots[id];
      if (!spot || spot.deleted) return null;
      spot.deleted = true;
      spot.updatedAt = now;
      spot.updatedBy = who;
      action = '刪除收納點';
      target = spot.name;
      changed.push({ kind: 'spot', id: id });
      // 原本放在這裡的東西改成「未指定位置」
      for (var iid2 in state.items) {
        var it2 = state.items[iid2];
        if (it2.spotId === id) {
          it2.spotId = ''; it2.slot = 0; it2.updatedAt = now; it2.updatedBy = who;
          changed.push({ kind: 'item', id: iid2 });
        }
      }
    } else {
      return null;
    }

    return {
      changed: changed,
      log: {
        at: now,
        time: '',
        opId: str(op.opId, 80),
        who: who,
        action: action,
        target: target,
        detail: summary
      }
    };
  }

  var api = {
    DAY_MS: DAY_MS,
    ITEM_FIELDS: ITEM_FIELDS,
    SPOT_FIELDS: SPOT_FIELDS,
    LOG_FIELDS: LOG_FIELDS,
    DEFAULT_CATEGORIES: DEFAULT_CATEGORIES,
    num: num,
    str: str,
    round2: round2,
    coerce: coerce,
    rate: rate,
    currentQty: currentQty,
    needsRestock: needsRestock,
    daysToThreshold: daysToThreshold,
    suggestBuy: suggestBuy,
    fmtQty: fmtQty,
    sanitizePatch: sanitizePatch,
    applyOp: applyOp
  };
  return api;
})();
if (typeof module !== 'undefined' && module.exports) module.exports = HS;

/* ======================================================================
 * 以下是 Apps Script 後端（試算表讀寫）
 * ====================================================================== */
var SHEET_ITEMS = '用品';
var SHEET_SPOTS = '收納點';
var SHEET_LOGS = '紀錄';
var LOG_RETURN_LIMIT = 100;   // 回傳給網頁的最近紀錄筆數
var OPID_CHECK_ROWS = 500;    // 檢查重複送出的最近紀錄筆數
var DEFAULT_SPOTS = [['冰箱', 3], ['洗手台', 2], ['淋浴間', 2], ['流理臺', 3], ['儲藏櫃', 4]];

// 第一次使用時可手動執行一次：建立三個工作表並完成授權
function setup() {
  var ss = getSpreadsheet_();
  getTable_(ss, SHEET_ITEMS, HS.ITEM_FIELDS);
  getTable_(ss, SHEET_SPOTS, HS.SPOT_FIELDS);
  getTable_(ss, SHEET_LOGS, HS.LOG_FIELDS);
  return '完成';
}

function doGet(e) {
  try {
    var ss = getSpreadsheet_();
    return jsonOutput_({ result: 'success', state: readState_(ss), serverTime: Date.now() });
  } catch (err) {
    return jsonOutput_({ result: 'error', error: '讀取失敗：' + err.message });
  }
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (err) {
    return jsonOutput_({ result: 'error', error: '目前太多人同時修改，請稍後再試。' });
  }
  try {
    var body = parsePayload_(e);
    var ops = Array.isArray(body.ops) ? body.ops.slice(0, 200) : [];
    var ss = getSpreadsheet_();
    var items = loadTable_(getTable_(ss, SHEET_ITEMS, HS.ITEM_FIELDS), HS.ITEM_FIELDS);
    var spots = loadTable_(getTable_(ss, SHEET_SPOTS, HS.SPOT_FIELDS), HS.SPOT_FIELDS);
    var logSheet = getTable_(ss, SHEET_LOGS, HS.LOG_FIELDS);
    var seen = recentOpIds_(logSheet);
    var state = { items: items.byId, spots: spots.byId };
    var dirtyItems = {}, dirtySpots = {};
    var newLogs = [];
    var applied = [];
    for (var i = 0; i < ops.length; i++) {
      var op = ops[i];
      var opId = HS.str(op && op.opId, 80);
      if (opId && seen[opId]) { applied.push(opId); continue; } // 重送的操作不重複套用
      var now = Date.now();
      var res = HS.applyOp(state, op, now);
      if (opId) { seen[opId] = true; applied.push(opId); }
      if (!res) continue;
      for (var c = 0; c < res.changed.length; c++) {
        var ch = res.changed[c];
        if (ch.kind === 'item') dirtyItems[ch.id] = true; else dirtySpots[ch.id] = true;
      }
      res.log.time = Utilities.formatDate(new Date(now), Session.getScriptTimeZone(), 'yyyy/MM/dd HH:mm:ss');
      newLogs.push(res.log);
    }
    saveDirty_(items, dirtyItems, HS.ITEM_FIELDS);
    saveDirty_(spots, dirtySpots, HS.SPOT_FIELDS);
    if (newLogs.length) {
      var rows = newLogs.map(function (l) { return toRow_(l, HS.LOG_FIELDS); });
      logSheet.getRange(logSheet.getLastRow() + 1, 1, rows.length, HS.LOG_FIELDS.length).setValues(rows);
    }
    return jsonOutput_({ result: 'success', applied: applied, state: readState_(ss), serverTime: Date.now() });
  } catch (err) {
    return jsonOutput_({ result: 'error', error: '伺服器暫時無法寫入：' + err.message });
  } finally {
    lock.releaseLock();
  }
}

function parsePayload_(e) {
  if (!e || !e.postData || !e.postData.contents) throw new Error('缺少內容');
  return JSON.parse(e.postData.contents);
}

function getSpreadsheet_() {
  var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('找不到試算表');
  return ss;
}

// 取得工作表；不存在就建立並寫入標題列
function getTable_(ss, name, fields) {
  var sheet = ss.getSheetByName(name);
  var isNew = false;
  if (!sheet) { sheet = ss.insertSheet(name); isNew = true; }
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, fields.length).setValues([fields.map(function (f) { return f[2]; })]);
    sheet.setFrozenRows(1);
    // 文字欄設成純文字，避免像「1/2」被自動變成日期
    for (var i = 0; i < fields.length; i++) {
      if (fields[i][1] === 'text') sheet.getRange(1, i + 1, sheet.getMaxRows(), 1).setNumberFormat('@');
    }
    if (name === SHEET_SPOTS && isNew) {
      var now = Date.now();
      var rows = DEFAULT_SPOTS.map(function (d, idx) {
        return toRow_({ id: 's' + now.toString(36) + idx, name: d[0], layers: d[1], order: idx + 1,
          updatedAt: now, updatedBy: '系統', deleted: false }, fields);
      });
      sheet.getRange(2, 1, rows.length, fields.length).setValues(rows);
    }
  }
  return sheet;
}

function loadTable_(sheet, fields) {
  var last = sheet.getLastRow();
  var byId = {}, rowOf = {};
  if (last >= 2) {
    var values = sheet.getRange(2, 1, last - 1, fields.length).getValues();
    for (var r = 0; r < values.length; r++) {
      var obj = fromRow_(values[r], fields);
      if (!obj.id) continue;
      byId[obj.id] = obj;
      rowOf[obj.id] = r + 2;
    }
  }
  return { sheet: sheet, byId: byId, rowOf: rowOf, fields: fields };
}

function saveDirty_(table, dirty, fields) {
  var appendRows = [];
  for (var id in dirty) {
    if (!Object.prototype.hasOwnProperty.call(dirty, id)) continue;
    var row = toRow_(table.byId[id], fields);
    if (table.rowOf[id]) {
      table.sheet.getRange(table.rowOf[id], 1, 1, fields.length).setValues([row]);
    } else {
      appendRows.push(row);
    }
  }
  if (appendRows.length) {
    table.sheet.getRange(table.sheet.getLastRow() + 1, 1, appendRows.length, fields.length).setValues(appendRows);
  }
}

function fromRow_(row, fields) {
  var o = {};
  for (var i = 0; i < fields.length; i++) o[fields[i][0]] = HS.coerce(fields[i][1], row[i]);
  return o;
}
function toRow_(obj, fields) {
  return fields.map(function (f) {
    var v = obj[f[0]];
    if (f[1] === 'num') return HS.num(v, 0);
    if (f[1] === 'bool') return v === true;
    return v === undefined || v === null ? '' : String(v);
  });
}

function recentOpIds_(logSheet) {
  var seen = {};
  var last = logSheet.getLastRow();
  if (last < 2) return seen;
  var start = Math.max(2, last - OPID_CHECK_ROWS + 1);
  var col = 3; // 操作編號欄
  var values = logSheet.getRange(start, col, last - start + 1, 1).getValues();
  for (var i = 0; i < values.length; i++) if (values[i][0]) seen[String(values[i][0])] = true;
  return seen;
}

function readState_(ss) {
  var items = loadTable_(getTable_(ss, SHEET_ITEMS, HS.ITEM_FIELDS), HS.ITEM_FIELDS).byId;
  var spots = loadTable_(getTable_(ss, SHEET_SPOTS, HS.SPOT_FIELDS), HS.SPOT_FIELDS).byId;
  var logSheet = getTable_(ss, SHEET_LOGS, HS.LOG_FIELDS);
  var outItems = [], outSpots = [], logs = [];
  for (var a in items) if (!items[a].deleted) outItems.push(items[a]);
  for (var b in spots) if (!spots[b].deleted) outSpots.push(spots[b]);
  var last = logSheet.getLastRow();
  if (last >= 2) {
    var start = Math.max(2, last - LOG_RETURN_LIMIT + 1);
    var values = logSheet.getRange(start, 1, last - start + 1, HS.LOG_FIELDS.length).getValues();
    for (var i = values.length - 1; i >= 0; i--) logs.push(fromRow_(values[i], HS.LOG_FIELDS));
  }
  return { items: outItems, spots: outSpots, logs: logs };
}

function jsonOutput_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
