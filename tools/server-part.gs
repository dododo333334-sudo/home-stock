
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
