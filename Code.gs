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
    ['deleted', 'bool', '已刪除'],
    ['sectionId', 'text', '位置ID']   // 收納點裡的哪個位置（對應收納點「位置清單」的 id）
  ];
  var SPOT_FIELDS = [
    ['id', 'text', 'ID'],
    ['name', 'text', '名稱'],
    ['layers', 'num', '層數'],        // 舊版欄位：沒有位置清單時，顯示成第 1～N 層
    ['order', 'num', '排序'],
    ['updatedAt', 'num', '更新時間'],
    ['updatedBy', 'text', '更新者'],
    ['deleted', 'bool', '已刪除'],
    ['sections', 'json', '位置清單']  // [{"id":"x1","name":"門邊"}, ...]，空白代表舊資料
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
    'rateDays', 'rateAmount', 'buyAmount', 'deleted', 'sectionId'];
  var SPOT_EDITABLE = ['name', 'layers', 'order', 'deleted', 'sections'];
  var MAX_SECTIONS = 40;
  var SECTION_NAME_MAX = 30;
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
    if (type === 'json') return str(v, 6000);
    return str(v, 500);
  }

  /* ---------- 收納點裡的位置（使用者自己命名，例如「門邊」「蔬果室」） ----------
   * 收納點的 sections 存成 JSON 文字：[{id, name}, ...]，順序就是顯示順序。
   * 品項用 sectionId 指到其中一個位置，所以改名不必動到品項。
   * 舊資料相容：sections 空白時，依 layers 產生「第 1 層」…「第 N 層」，id 為 L1…LN；
   * 舊品項的 slot = n 對應到 id「Ln」。使用者第一次編輯後，L1…LN 這些 id 會保留下來。
   */
  function cleanSections(v) {
    var arr = v;
    if (typeof v === 'string') {
      if (!v.trim()) return [];
      try { arr = JSON.parse(v); } catch (e) { return []; }
    }
    if (!Array.isArray(arr)) return [];
    var out = [], seen = {};
    for (var i = 0; i < arr.length && out.length < MAX_SECTIONS; i++) {
      var e = arr[i];
      if (typeof e === 'string') e = { name: e };
      if (!e || typeof e !== 'object') continue;
      var name = str(e.name, SECTION_NAME_MAX);
      if (!name) continue;
      var id = str(e.id, 40).replace(/[^A-Za-z0-9_-]/g, '');
      if (!id || seen[id]) {
        var n = out.length + 1;
        do { id = 'n' + n++; } while (seen[id]);
      }
      seen[id] = true;
      out.push({ id: id, name: name });
    }
    return out;
  }
  function serializeSections(list) { return JSON.stringify(cleanSections(list)); }
  function legacySections(layers) {
    var out = [];
    var n = Math.min(50, Math.max(0, Math.round(num(layers))));
    for (var i = 1; i <= n; i++) out.push({ id: 'L' + i, name: '第 ' + i + ' 層' });
    return out;
  }
  // 收納點目前的位置清單
  function spotSections(spot) {
    if (!spot) return [];
    if (typeof spot.sections === 'string' && spot.sections.trim()) return cleanSections(spot.sections);
    if (Array.isArray(spot.sections)) return cleanSections(spot.sections);
    return legacySections(spot.layers);
  }
  // 品項指到的位置 id（含舊版 slot 相容）
  function itemSectionRef(item) {
    if (!item) return '';
    if (item.sectionId) return String(item.sectionId);
    var sl = Math.round(num(item.slot));
    return sl > 0 ? 'L' + sl : '';
  }
  // 品項所在的位置物件；找不到（未指定或已被刪除）回傳 null
  function itemSection(item, spot) {
    var ref = itemSectionRef(item);
    if (!ref || !spot) return null;
    var list = spotSections(spot);
    for (var i = 0; i < list.length; i++) if (list[i].id === ref) return list[i];
    return null;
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
        var v = k === 'sections' ? serializeSections(patch[k]) : coerce(types[k], patch[k]);
        if (k === 'sectionId') v = str(v, 40).replace(/[^A-Za-z0-9_-]/g, '');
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
      // 舊版畫面只送 slot，或換了收納點卻沒指定位置：清掉舊的位置 id，避免指到別的收納點
      if ('sectionId' in p) p.slot = 0; // 新版畫面：以 sectionId 為準，不再看舊的 slot
      else if ('slot' in p || ('spotId' in p && p.spotId !== item.spotId)) p.sectionId = '';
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
      // 位置被移除（或舊版層數變少）時，原本放在那裡的東西改成「未指定位置」，品項本身保留
      if ('sections' in sp || 'layers' in sp) {
        var valid = {};
        var secs = spotSections(spot);
        for (var si = 0; si < secs.length; si++) valid[secs[si].id] = true;
        for (var iid in state.items) {
          var it = state.items[iid];
          if (it.spotId !== id) continue;
          var ref = itemSectionRef(it);
          if (ref && !valid[ref]) {
            it.slot = 0; it.sectionId = ''; it.updatedAt = now; it.updatedBy = who;
            changed.push({ kind: 'item', id: iid });
          }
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
          it2.spotId = ''; it2.slot = 0; it2.sectionId = ''; it2.updatedAt = now; it2.updatedBy = who;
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
    cleanSections: cleanSections,
    serializeSections: serializeSections,
    legacySections: legacySections,
    spotSections: spotSections,
    itemSectionRef: itemSectionRef,
    itemSection: itemSection,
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
// 新試算表的預設收納點與裡面的位置（之後可在網頁上自由改名、增減、排序）
var DEFAULT_SPOTS = [
  ['冰箱', ['冷藏上層', '冷藏下層', '蔬果室', '門邊', '冷凍庫']],
  ['洗手台', ['檯面', '鏡櫃', '下方櫃子']],
  ['淋浴間', ['置物架', '地上']],
  ['流理臺', ['上櫃', '下櫃', '抽屜']],
  ['儲藏櫃', ['上層', '中層', '下層']]
];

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
  if (sheet.getLastRow() > 0) upgradeHeader_(sheet, fields);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, fields.length).setValues([fields.map(function (f) { return f[2]; })]);
    sheet.setFrozenRows(1);
    // 文字欄設成純文字，避免像「1/2」被自動變成日期
    for (var i = 0; i < fields.length; i++) {
      if (fields[i][1] === 'text' || fields[i][1] === 'json') sheet.getRange(1, i + 1, sheet.getMaxRows(), 1).setNumberFormat('@');
    }
    if (name === SHEET_SPOTS && isNew) {
      var now = Date.now();
      var rows = DEFAULT_SPOTS.map(function (d, idx) {
        var secs = d[1].map(function (n, k) { return { id: 'd' + (k + 1), name: n }; });
        return toRow_({ id: 's' + now.toString(36) + idx, name: d[0], layers: secs.length, order: idx + 1,
          updatedAt: now, updatedBy: '系統', deleted: false, sections: HS.serializeSections(secs) }, fields);
      });
      sheet.getRange(2, 1, rows.length, fields.length).setValues(rows);
    }
  }
  return sheet;
}

// 舊版建立的工作表少了新欄位（例如「位置清單」「位置ID」）：在標題列後面補上，舊資料不動
function upgradeHeader_(sheet, fields) {
  var head = sheet.getRange(1, 1, 1, fields.length).getValues()[0];
  for (var i = 0; i < fields.length; i++) {
    if (String(head[i] || '') !== '') continue;
    sheet.getRange(1, i + 1, 1, 1).setValues([[fields[i][2]]]);
    if (fields[i][1] === 'text' || fields[i][1] === 'json') sheet.getRange(1, i + 1, sheet.getMaxRows(), 1).setNumberFormat('@');
  }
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

/* ======================================================================
 * 補貨通知：每天 8:55 檢查，剛掉到補貨門檻的用品傳 Telegram，並在「家庭」日曆的當週週六 09:00–09:30 建立提醒。
 * Telegram 機器人 token 與聊天室 ID 存在「指令碼屬性」，不寫在程式裡。
 * 每個用品只通知一次；補回到門檻以上就清掉記錄，下次再低於才會再通知。
 * ====================================================================== */
var NOTIFY_HOUR = 8;
var NOTIFY_MINUTE = 55;
var CALENDAR_NAME = '家庭';
var REMINDER_PREFIX = '補貨：';
var PROP_TG_TOKEN = 'TELEGRAM_BOT_TOKEN';
var PROP_TG_CHAT = 'TELEGRAM_CHAT_ID';
var PROP_NOTIFIED = 'LOW_STOCK_NOTIFIED';

// 設定用：手動執行一次。安裝每天的觸發條件（重複執行不會重複安裝）、授權日曆權限、傳一則測試訊息
function setupNotify() {
  installDailyTrigger_();
  var cal = findCalendar_();
  sendTelegram_('HomeStock 補貨通知已接上 ✅\n每天 ' + NOTIFY_HOUR + ':' + (NOTIFY_MINUTE < 10 ? '0' : '') + NOTIFY_MINUTE +
    ' 檢查，低於補貨門檻時會通知一次，並在「' + cal.name + '」日曆的當週週六早上 9:00 加上提醒。');
  return '完成：觸發條件已安裝，日曆＝' + cal.name;
}

// 觸發條件執行的函式
function checkLowStock() {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    return runLowStockCheck_(Date.now());
  } finally {
    lock.releaseLock();
  }
}

function runLowStockCheck_(now) {
  var props = PropertiesService.getScriptProperties();
  var items = loadTable_(getTable_(getSpreadsheet_(), SHEET_ITEMS, HS.ITEM_FIELDS), HS.ITEM_FIELDS).byId;
  var notified = readNotified_(props);
  var fresh = [], next = {};
  for (var id in items) {
    var it = items[id];
    if (it.deleted || !HS.needsRestock(it, now)) continue;
    if (notified[id]) next[id] = true; else fresh.push(it);
  }
  fresh.sort(function (a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : 0; });
  writeNotified_(props, next); // 已補貨的用品在這裡被清掉
  if (!fresh.length) return { notified: 0 };
  sendTelegram_(buildLowStockMessage_(fresh, now)); // 失敗會丟出錯誤，這時不記錄，明天再試
  for (var i = 0; i < fresh.length; i++) next[fresh[i].id] = true;
  writeNotified_(props, next);
  var failed = addCalendarReminders_(fresh, now);
  if (failed) {
    try { sendTelegram_('⚠️ 行事曆提醒沒建立成功，請手動加上：' + REMINDER_PREFIX + fresh.map(function (it) { return it.name; }).join('、')); } catch (e) { /* 通知已送出，不再重試 */ }
  }
  return { notified: fresh.length, calendarFailed: failed };
}

function buildLowStockMessage_(items, now) {
  var lines = ['🛒 HomeStock 補貨提醒（' + items.length + ' 項）'];
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    var unit = it.unit || '';
    lines.push('・' + it.name + '：剩 ' + HS.fmtQty(HS.currentQty(it, now)) + unit + '（補貨門檻 ' + HS.fmtQty(it.threshold) + unit + '）');
  }
  return lines.join('\n');
}

// 提醒放在「當週週六早上 09:00–09:30」（偵測到的當天若是週日，就放下一個週六）。
// 台灣沒有日光節約時間，直接用 UTC+8 計算，不受指令碼時區影響。
function saturdayReminderStart_(now) {
  var tw = new Date(now + 8 * 3600 * 1000);
  var dow = tw.getUTCDay(); // 0=週日
  var add = dow === 0 ? 6 : 6 - dow;
  return new Date(Date.UTC(tw.getUTCFullYear(), tw.getUTCMonth(), tw.getUTCDate() + add, 9, 0) - 8 * 3600 * 1000);
}

// 同一個週六已經有「補貨：…」提醒就把新品項加進標題，不重複建立；回傳失敗數（0 或 1）
function addCalendarReminders_(items, now) {
  var start = saturdayReminderStart_(now);
  var end = new Date(start.getTime() + 30 * 60 * 1000);
  var names = items.map(function (it) { return it.name; });
  try {
    var cal = findCalendar_().calendar;
    var existing = cal.getEvents(start, end);
    for (var i = 0; i < existing.length; i++) {
      var title = existing[i].getTitle();
      if (title.indexOf(REMINDER_PREFIX) !== 0) continue;
      var have = title.slice(REMINDER_PREFIX.length).split('、');
      var add = names.filter(function (n) { return have.indexOf(n) < 0; });
      if (add.length) existing[i].setTitle(REMINDER_PREFIX + have.concat(add).join('、'));
      return 0;
    }
    var ev = cal.createEvent(REMINDER_PREFIX + names.join('、'), start, end,
      { description: 'HomeStock 自動提醒：庫存已低於補貨門檻。' });
    ev.addPopupReminder(0);
    return 0;
  } catch (e) {
    return 1;
  }
}

// 優先用名為「家庭」的日曆；找不到才退回預設日曆
function findCalendar_() {
  var list = CalendarApp.getCalendarsByName(CALENDAR_NAME);
  if (list && list.length) return { calendar: list[0], name: CALENDAR_NAME };
  return { calendar: CalendarApp.getDefaultCalendar(), name: '預設日曆（找不到「' + CALENDAR_NAME + '」）' };
}

function sendTelegram_(text) {
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty(PROP_TG_TOKEN);
  var chat = props.getProperty(PROP_TG_CHAT);
  if (!token || !chat) throw new Error('尚未設定 Telegram token / 聊天室 ID（指令碼屬性）');
  var res;
  try {
    res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      payload: JSON.stringify({ chat_id: chat, text: text })
    });
  } catch (e) {
    throw new Error('Telegram 連線失敗'); // 不帶出原始錯誤，避免網址裡的 token 進到記錄
  }
  if (res.getResponseCode() !== 200) throw new Error('Telegram 傳送失敗：HTTP ' + res.getResponseCode());
}

function readNotified_(props) {
  var out = {};
  try {
    var arr = JSON.parse(props.getProperty(PROP_NOTIFIED) || '[]');
    for (var i = 0; i < arr.length; i++) out[String(arr[i])] = true;
  } catch (e) { /* 壞掉的記錄當作空的 */ }
  return out;
}

function writeNotified_(props, set) {
  props.setProperty(PROP_NOTIFIED, JSON.stringify(Object.keys(set)));
}

function installDailyTrigger_() {
  var all = ScriptApp.getProjectTriggers();
  for (var i = 0; i < all.length; i++) {
    if (all[i].getHandlerFunction() === 'checkLowStock') ScriptApp.deleteTrigger(all[i]);
  }
  ScriptApp.newTrigger('checkLowStock').timeBased().everyDays(1).atHour(NOTIFY_HOUR).nearMinute(NOTIFY_MINUTE)
    .inTimezone('Asia/Taipei').create();
}
