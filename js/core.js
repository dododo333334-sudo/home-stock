/*
 * 家庭日用品庫存｜共用核心邏輯
 * 前端（示範模式與畫面計算）與 Apps Script 後端（Code.gs）共用同一份程式。
 * 修改後請執行 node tools/build-code-gs.js 重新產生 Code.gs。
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
