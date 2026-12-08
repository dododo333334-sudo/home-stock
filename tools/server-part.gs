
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
