// 在 node 裡模擬 Apps Script 環境，載入 Code.gs（給測試用，不需部署）
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function makeSheet(name) {
  const sh = {
    name, data: [], frozen: 0, formats: {},
    getLastRow() { return sh.data.length; },
    getMaxRows() { return 1000; },
    setFrozenRows(n) { sh.frozen = n; },
    getRange(row, col, nrows = 1, ncols = 1) {
      return {
        setValues(vals) {
          if (vals.length !== nrows || vals.some(r => r.length !== ncols)) throw new Error('setValues 維度不符 ' + name);
          for (let r = 0; r < nrows; r++) {
            while (sh.data.length < row + r) sh.data.push([]);
            const line = sh.data[row + r - 1];
            for (let c = 0; c < ncols; c++) {
              let v = vals[r][c];
              // 模擬試算表：沒設純文字格式的欄位，看起來像數字的字串會被轉成數字
              if (typeof v === 'string' && sh.formats[col + c] !== '@' && v !== '' && !isNaN(Number(v))) v = Number(v);
              line[col + c - 1] = v;
            }
          }
        },
        getValues() {
          const out = [];
          for (let r = 0; r < nrows; r++) {
            const line = sh.data[row + r - 1] || [];
            const o = [];
            for (let c = 0; c < ncols; c++) o.push(line[col + c - 1] === undefined ? '' : line[col + c - 1]);
            out.push(o);
          }
          return out;
        },
        setNumberFormat(f) { for (let c = 0; c < ncols; c++) sh.formats[col + c] = f; }
      };
    }
  };
  return sh;
}

function loadGas(opts = {}) {
  // opts.sheets：沿用另一個模擬試算表（測試舊資料升級）；opts.file：改載入其他版本的 Code.gs
  const sheets = opts.sheets || {};
  const ss = {
    getSheetByName: n => sheets[n] || null,
    insertSheet: n => (sheets[n] = makeSheet(n))
  };
  let locked = false;
  // 補貨通知用的模擬服務：指令碼屬性、Telegram 呼叫紀錄、日曆、觸發條件
  const props = opts.props || {};
  const fetchLog = opts.fetchLog || { calls: [], status: 200, fail: false };
  const mkCal = () => ({
    events: [],
    createEvent(title, start, end, o) {
      if (this.broken) throw new Error('cal');
      const ev = { title, start, end, o, reminders: [], getTitle() { return this.title; }, setTitle(x) { this.title = x; },
        addPopupReminder(m) { this.reminders.push(m); return this; } };
      this.events.push(ev);
      return ev;
    },
    getEvents(start, end) {
      if (this.broken) throw new Error('cal');
      return this.events.filter(e => e.start < end && e.end > start);
    }
  });
  const calendars = opts.calendars || { '家庭': mkCal(), '(default)': mkCal() };
  const triggers = opts.triggers || [];
  const ctx = {
    console, JSON, Math, Date, Object, Array, String, Number, isFinite, parseFloat, parseInt, isNaN,
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, openById: () => ss },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: k => (k in props ? props[k] : null),
      setProperty: (k, v) => { props[k] = String(v); }
    }) },
    UrlFetchApp: {
      fetch: (url, o) => {
        if (fetchLog.fail) throw new Error('network down ' + url);
        fetchLog.calls.push({ url, body: JSON.parse(o.payload) });
        return { getResponseCode: () => fetchLog.status };
      }
    },
    CalendarApp: {
      getCalendarsByName: n => (calendars[n] ? [calendars[n]] : []),
      getDefaultCalendar: () => calendars['(default)']
    },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: t => { triggers.splice(triggers.indexOf(t), 1); },
      newTrigger: fn => {
        const t = { fn, getHandlerFunction: () => fn };
        const b = {
          timeBased: () => b, everyDays: n => { t.days = n; return b; }, atHour: h => { t.hour = h; return b; },
          nearMinute: m => { t.minute = m; return b; }, inTimezone: z => { t.tz = z; return b; },
          create: () => { triggers.push(t); return t; }
        };
        return b;
      }
    },
    LockService: { getScriptLock: () => ({ waitLock() { if (locked) throw new Error('locked'); locked = true; }, releaseLock() { locked = false; } }) },
    ContentService: {
      MimeType: { JSON: 'json', TEXT: 'text' },
      createTextOutput: s => ({ content: s, setMimeType() { return this; } })
    },
    Utilities: { formatDate: d => d.toISOString().replace('T', ' ').slice(0, 19) },
    Session: { getScriptTimeZone: () => 'Asia/Taipei' }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(opts.file || path.join(__dirname, '..', 'Code.gs'), 'utf8'), ctx, { filename: 'Code.gs' });
  return {
    ctx, sheets, props, fetchLog, calendars, triggers,
    get: () => JSON.parse(ctx.doGet({ parameter: {} }).content),
    post: body => JSON.parse(ctx.doPost({ postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) } }).content)
  };
}
module.exports = { loadGas };
