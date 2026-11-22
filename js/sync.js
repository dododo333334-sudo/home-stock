/*
 * 同步引擎：本機快取 + 待送佇列 + 後端（Apps Script 或示範模式）
 * 畫面看到的資料 = 伺服器最後一次回傳的資料 + 還沒送出的操作。
 */
/* global HS */
var Sync = (function () {
  var K_CACHE = 'hs_cache_v1';
  var K_QUEUE = 'hs_queue_v1';
  var K_DEMO = 'hs_demo_server_v2'; // v2：收納點改成自訂位置名稱
  var POLL_MS = 30000;

  var listeners = [];
  var status = 'syncing'; // 'synced' | 'syncing' | 'offline'
  var lastError = '';
  var inFlight = null;
  var again = false;
  var debounceTimer = null;

  function load(key, def) {
    try { var v = localStorage.getItem(key); return v ? JSON.parse(v) : def; } catch (e) { return def; }
  }
  function save(key, v) {
    try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* 空間不足時忽略 */ }
  }

  function endpoint() {
    return window.__HS_TEST_ENDPOINT || window.SCRIPT_URL || '';
  }
  function isDemo() {
    var u = endpoint();
    return !u || u === 'YOUR_SCRIPT_URL';
  }
  // 快取與佇列依「示範模式／實際網址」分開存，避免示範資料被送到正式試算表
  function modeKey() {
    if (isDemo()) return 'demo';
    var u = endpoint(), h = 0;
    for (var i = 0; i < u.length; i++) h = (h * 31 + u.charCodeAt(i)) | 0;
    return 'r' + (h >>> 0).toString(36);
  }
  K_CACHE += '_' + modeKey();
  K_QUEUE += '_' + modeKey();

  var cache = load(K_CACHE, null); // { items:[], spots:[], logs:[] }
  var queue = load(K_QUEUE, []);

  /* ---------- 後端：Apps Script ---------- */
  var remote = {
    get: function () {
      var u = endpoint();
      return fetch(u + (u.indexOf('?') >= 0 ? '&' : '?') + 'action=state&t=' + Date.now(), {
        method: 'GET', cache: 'no-store', redirect: 'follow'
      }).then(parseRes);
    },
    post: function (ops) {
      // 用 text/plain 送出，避免瀏覽器先送 CORS 預檢（Apps Script 不支援 OPTIONS）
      return fetch(endpoint(), {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ ops: ops }),
        redirect: 'follow'
      }).then(parseRes);
    }
  };
  function parseRes(res) {
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json().then(function (data) {
      if (!data || data.result !== 'success') throw new Error((data && data.error) || '伺服器回應異常');
      return data;
    });
  }

  /* ---------- 後端：示範模式（資料只存在這台裝置） ---------- */
  function demoSeed() {
    var now = Date.now();
    var spotDefs = [
      ['冰箱', ['冷藏上層', '冷藏下層', '蔬果室', '門邊', '冷凍庫']],
      ['洗手台', ['檯面', '鏡櫃', '下方櫃子']],
      ['淋浴間', ['置物架', '地上']],
      ['流理臺', ['上櫃', '下櫃', '抽屜']],
      ['儲藏櫃', ['上層', '中層', '下層']]
    ];
    var spots = spotDefs.map(function (d, i) {
      var secs = d[1].map(function (n, k) { return { id: 'd' + (k + 1), name: n }; });
      return { id: 'demo-s' + (i + 1), name: d[0], layers: secs.length, order: i + 1, updatedAt: now, updatedBy: '示範',
        deleted: false, sections: JSON.stringify(secs) };
    });
    // [名稱, 分類, 數量, 單位, 門檻, 收納點, 第幾個位置, 扣量天數, 扣量數量, 備註]
    var rows = [
      ['火腿', '食品', 1.93, '個', 2, 1, 2, 3, 1, ''],
      ['沐浴乳', '衛浴', 1, '瓶', 1, 3, 1, 0, 0, ''],
      ['洗髮精', '衛浴', 1, '瓶', 1, 3, 1, 0, 0, '買無矽靈的'],
      ['洗碗精', '清潔', 0.7, '瓶', 0.2, 4, 1, 400, 1, ''],
      ['貓砂（木薯砂）', '其他', 4, '包', 1, 5, 3, 0, 0, ''],
      ['蛋', '食品', 21, '顆', 6, 1, 4, 1, 1, ''],
      ['起司片', '食品', 5, '片', 2, 1, 2, 0, 0, ''],
      ['食用油', '廚房', 470, 'ml', 100, 4, 2, 0, 0, ''],
      ['牙膏', '衛浴', 3, '條', 1, 2, 1, 0, 0, ''],
      ['衛生紙', '衛浴', 18, '包', 6, 5, 2, 4, 1, '12 包裝'],
      ['刮鬍泡', '衛浴', 1.1, '罐', 0.5, 2, 2, 0, 0, '']
    ];
    var items = rows.map(function (r, i) {
      return {
        id: 'demo-i' + (i + 1), name: r[0], category: r[1], qty: r[2], unit: r[3], threshold: r[4],
        spotId: 'demo-s' + r[5], slot: 0, sectionId: 'd' + r[6], note: r[9], rateDays: r[7], rateAmount: r[8], buyAmount: 0,
        qtySetAt: now, updatedAt: now, updatedBy: '示範', deleted: false
      };
    });
    var st = { items: {}, spots: {}, logs: [] };
    items.forEach(function (it) { st.items[it.id] = it; });
    spots.forEach(function (s) { st.spots[s.id] = s; });
    st.logs.push({ at: now, time: '', opId: 'seed', who: '示範', action: '新增', target: '範例資料', detail: '示範模式的範例用品' });
    return st;
  }
  function demoState(st) {
    var items = [], spots = [];
    for (var a in st.items) if (!st.items[a].deleted) items.push(st.items[a]);
    for (var b in st.spots) if (!st.spots[b].deleted) spots.push(st.spots[b]);
    return { items: items, spots: spots, logs: st.logs.slice(0, 100) };
  }
  var demo = {
    load: function () {
      var st = load(K_DEMO, null);
      if (!st) { st = demoSeed(); save(K_DEMO, st); }
      return st;
    },
    get: function () {
      var st = demo.load();
      return delay({ result: 'success', state: demoState(st) });
    },
    post: function (ops) {
      var st = demo.load();
      var seen = {};
      st.logs.forEach(function (l) { if (l.opId) seen[l.opId] = true; });
      var applied = [];
      ops.forEach(function (op) {
        if (op.opId && seen[op.opId]) { applied.push(op.opId); return; }
        var res = HS.applyOp(st, JSON.parse(JSON.stringify(op)), Date.now());
        if (op.opId) { seen[op.opId] = true; applied.push(op.opId); }
        if (res) st.logs.unshift(res.log);
      });
      st.logs = st.logs.slice(0, 300);
      save(K_DEMO, st);
      return delay({ result: 'success', applied: applied, state: demoState(st) });
    },
    reset: function () { localStorage.removeItem(K_DEMO); }
  };
  function delay(v) { return new Promise(function (r) { setTimeout(function () { r(v); }, 120); }); }

  function backend() { return isDemo() ? demo : remote; }

  /* ---------- 畫面資料 ---------- */
  function view() {
    var base = cache || { items: [], spots: [], logs: [] };
    var st = { items: {}, spots: {} };
    base.items.forEach(function (it) { st.items[it.id] = Object.assign({}, it); });
    base.spots.forEach(function (s) { st.spots[s.id] = Object.assign({}, s); });
    var pendingLogs = [];
    queue.forEach(function (op) {
      var res = HS.applyOp(st, JSON.parse(JSON.stringify(op)), op.at || Date.now());
      if (res) { res.log.pending = true; pendingLogs.unshift(res.log); }
    });
    var items = [], spots = [];
    for (var a in st.items) if (!st.items[a].deleted) items.push(st.items[a]);
    for (var b in st.spots) if (!st.spots[b].deleted) spots.push(st.spots[b]);
    spots.sort(function (x, y) { return (x.order - y.order) || (x.name < y.name ? -1 : 1); });
    return { items: items, spots: spots, logs: pendingLogs.concat(base.logs || []), loaded: !!cache };
  }

  function setStatus(s, err) {
    status = s;
    lastError = err || '';
    emit();
  }
  function emit() { listeners.forEach(function (fn) { try { fn(); } catch (e) { console.error(e); } }); }

  function newId(prefix) {
    return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  // 加入一個操作：立刻反映在畫面，稍後送到伺服器
  function push(op) {
    op.opId = newId('op');
    op.at = Date.now();
    op.who = window.HS_USER ? window.HS_USER() : '';
    queue.push(op);
    save(K_QUEUE, queue);
    emit();
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(sync, 400);
  }

  function sync() {
    if (inFlight) { again = true; return inFlight; }
    setStatus('syncing');
    var be = backend();
    var sending = queue.slice(0, 50);
    var p = sending.length ? be.post(sending) : be.get();
    inFlight = p.then(function (data) {
      if (sending.length) {
        var done = {};
        (data.applied || sending.map(function (o) { return o.opId; })).forEach(function (id) { done[id] = true; });
        queue = queue.filter(function (o) { return !done[o.opId]; });
        save(K_QUEUE, queue);
      }
      cache = data.state;
      save(K_CACHE, cache);
      inFlight = null;
      if (queue.length || again) { again = false; return sync(); }
      setStatus('synced');
    }).catch(function (err) {
      inFlight = null;
      again = false;
      console.warn('同步失敗', err);
      setStatus('offline', String(err && err.message || err));
    });
    return inFlight;
  }

  function start() {
    sync();
    setInterval(function () { if (!document.hidden) sync(); }, POLL_MS);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) sync(); });
    window.addEventListener('focus', function () { sync(); });
    window.addEventListener('online', function () { sync(); });
  }

  return {
    start: start,
    sync: sync,
    push: push,
    view: view,
    newId: newId,
    isDemo: isDemo,
    pending: function () { return queue.length; },
    status: function () { return status; },
    lastError: function () { return lastError; },
    onChange: function (fn) { listeners.push(fn); },
    resetDemo: function () {
      demo.reset();
      localStorage.removeItem(K_CACHE);
      localStorage.removeItem(K_QUEUE);
      cache = null; queue = [];
      return sync();
    }
  };
})();
