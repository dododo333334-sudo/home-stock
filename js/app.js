/* 家庭日用品庫存｜畫面 */
/* global HS, Sync */
(function () {
  'use strict';
  var K_USER = 'hs_user_v1';
  var K_TAB = 'hs_tab_v1';

  /* ---------- 小工具 ---------- */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function user() { return localStorage.getItem(K_USER) || ''; }
  window.HS_USER = user;
  function now() { return Date.now(); }
  var toastTimer;
  function toast(msg) {
    var t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2200);
  }
  function relTime(at) {
    var d = (now() - at) / 1000;
    if (d < 60) return '剛剛';
    if (d < 3600) return Math.floor(d / 60) + ' 分鐘前';
    if (d < 86400) return Math.floor(d / 3600) + ' 小時前';
    if (d < 86400 * 7) return Math.floor(d / 86400) + ' 天前';
    var dt = new Date(at);
    return (dt.getMonth() + 1) + '/' + dt.getDate();
  }
  function fmtDays(d) {
    if (d === null) return '';
    if (d < 1) return '不到 1 天';
    return Math.round(d) + ' 天';
  }

  var ICONS = [
    [/火腿|培根|香腸|肉/, '🍖'], [/蛋/, '🥚'], [/起司|乳酪/, '🧀'], [/牛奶|鮮奶|優格/, '🥛'],
    [/米/, '🍚'], [/麵/, '🍜'], [/油/, '🫒'], [/鹽|糖|醬|醋/, '🧂'], [/咖啡/, '☕'], [/茶/, '🍵'],
    [/水果|蘋果|香蕉/, '🍎'], [/菜/, '🥬'], [/麵包|吐司/, '🍞'],
    [/衛生紙|面紙|廁紙|紙巾/, '🧻'], [/牙膏|牙刷|牙線/, '🪥'], [/沐浴|洗髮|潤髮|乳液/, '🧴'],
    [/刮鬍/, '🪒'], [/洗碗|菜瓜布|海綿/, '🧽'], [/洗衣|柔軟/, '🫧'], [/垃圾袋/, '🗑️'],
    [/貓|狗|飼料|砂/, '🐾'], [/電池/, '🔋'], [/燈泡/, '💡'], [/藥|OK繃/, '💊']
  ];
  var CAT_ICON = { '衛浴': '🛁', '廚房': '🍳', '清潔': '🧹', '食品': '🥫', '其他': '📦' };
  function iconOf(it) {
    for (var i = 0; i < ICONS.length; i++) if (ICONS[i][0].test(it.name)) return ICONS[i][1];
    return CAT_ICON[it.category] || '📦';
  }

  /* ---------- 衍生資料 ---------- */
  var data = { items: [], spots: [], logs: [] };
  var spotById = {};

  function locText(it) {
    var s = spotById[it.spotId];
    if (!s) return '未指定位置';
    var sec = HS.itemSection(it, s);
    return s.name + (sec ? '・' + sec.name : '');
  }
  function enrich(it) {
    var t = now();
    var cur = HS.currentQty(it, t);
    return {
      it: it,
      cur: cur,
      low: HS.needsRestock(it, t),
      days: HS.daysToThreshold(it, t),
      hasRate: HS.rate(it) > 0
    };
  }
  function sortedGroups() {
    var rows = data.items.map(enrich);
    var low = rows.filter(function (r) { return r.low; });
    var ok = rows.filter(function (r) { return !r.low; });
    low.sort(function (a, b) {
      return (a.cur / (a.it.threshold || 1)) - (b.cur / (b.it.threshold || 1)) || a.it.name.localeCompare(b.it.name, 'zh-Hant');
    });
    ok.sort(function (a, b) {
      if (a.hasRate !== b.hasRate) return a.hasRate ? -1 : 1;
      if (a.hasRate) return a.days - b.days;
      return a.it.name.localeCompare(b.it.name, 'zh-Hant');
    });
    return { low: low, ok: ok, all: rows };
  }

  function barHtml(r) {
    var it = r.it;
    var max = Math.max(HS.num(it.qty), HS.num(it.threshold) * 2, r.cur, 1);
    var pct = Math.min(100, (r.cur / max) * 100);
    var mark = Math.min(100, (HS.num(it.threshold) / max) * 100);
    var cls = r.low ? 'low' : (r.days !== null && r.days < 14 ? 'warn' : 'ok');
    return '<div class="bar ' + cls + '"><i style="width:' + pct.toFixed(1) + '%"></i>' +
      '<b style="left:' + mark.toFixed(1) + '%" title="補貨門檻"></b></div>';
  }
  function tagHtml(r) {
    if (r.low) return '<span class="tag low">' + (r.cur <= 0.005 ? '用完了' : '偏低') + '</span>';
    if (r.hasRate) return '<span class="tag days">' + fmtDays(r.days) + '</span>';
    return '<span class="tag none">不自動扣</span>';
  }
  function itemHtml(r, showLoc) {
    var it = r.it;
    return '<div class="item' + (r.low ? ' is-low' : '') + '" data-action="edit" data-id="' + esc(it.id) + '">' +
      '<div class="ico">' + iconOf(it) + '</div>' +
      '<div class="mid">' +
        '<div class="row1"><span class="nm">' + esc(it.name) + '</span>' +
          '<span class="qty"><b>' + HS.fmtQty(r.cur) + '</b> ' + esc(it.unit) + '</span>' + tagHtml(r) + '</div>' +
        (showLoc ? '<div class="loc">📍 ' + esc(locText(it)) + '</div>' : '') +
        '<div class="row2">' + barHtml(r) +
          '<div class="step"><button type="button" data-action="dec" data-id="' + esc(it.id) + '" aria-label="減少">−</button>' +
          '<button type="button" data-action="inc" data-id="' + esc(it.id) + '" aria-label="增加">＋</button></div>' +
        '</div>' +
        (r.hasRate && !r.low ? '<div class="sub">約 ' + Math.round(r.days) + ' 天後到門檻</div>' : '') +
      '</div></div>';
  }

  /* ---------- 頁面登錄表 ----------
   * 之後要加 3D 房子，只要在這裡多加一個 { id: 'house', label: '房子', icon: '🏡', mount, render }，
   * 例如 mount 時建立 <canvas> 並載入 three.js，render 時依 data.spots 的品項數量更新標籤。
   */
  var VIEWS = [
    { id: 'stock', label: '庫存', icon: '📋', mount: mountStock, render: renderStock },
    { id: 'spots', label: '收納點', icon: '🗄️', mount: mountSpots, render: renderSpots },
    { id: 'shop', label: '採購清單', icon: '🛒', mount: mountShop, render: renderShop },
    { id: 'log', label: '紀錄', icon: '🕘', mount: mountLog, render: renderLog }
  ];
  var current = localStorage.getItem(K_TAB) || 'stock';
  if (!VIEWS.some(function (v) { return v.id === current; })) current = 'stock';

  /* ---------- 庫存 ---------- */
  var query = '';
  function mountStock(root) {
    root.innerHTML =
      '<div class="search"><input id="q" type="search" placeholder="搜尋用品，例如：衛生紙" autocomplete="off" enterkeyhint="search">' +
      '<button type="button" id="qClear" aria-label="清除">✕</button></div>' +
      '<div id="stockList"></div>';
    var q = $('#q', root);
    q.addEventListener('input', function () { query = q.value.trim(); renderStock(); });
    $('#qClear', root).addEventListener('click', function () { q.value = ''; query = ''; renderStock(); q.focus(); });
  }
  function renderStock() {
    var box = $('#stockList');
    if (!box) return;
    $('#qClear').style.visibility = query ? 'visible' : 'hidden';
    var g = sortedGroups();
    if (query) {
      var ql = query.toLowerCase();
      var hits = g.all.filter(function (r) {
        var it = r.it;
        return (it.name + ' ' + it.category + ' ' + it.note + ' ' + locText(it)).toLowerCase().indexOf(ql) >= 0;
      });
      box.innerHTML = '<div class="sec-title">搜尋「' + esc(query) + '」：' + hits.length + ' 項</div>' +
        (hits.length ? '<div class="list">' + hits.map(function (r) { return itemHtml(r, true); }).join('') + '</div>'
          : '<div class="empty">找不到符合的用品。<button type="button" class="link" data-action="add" data-name="' + esc(query) + '">新增「' + esc(query) + '」</button></div>');
      return;
    }
    var html = '';
    if (!data.items.length) {
      html = '<div class="empty">還沒有任何用品。<br><button type="button" class="btn primary" data-action="add">＋ 新增第一個用品</button></div>';
    } else {
      if (g.low.length) {
        html += '<div class="sec-title red">需要補貨（' + g.low.length + '）</div><div class="list low-list">' +
          g.low.map(function (r) { return itemHtml(r, true); }).join('') + '</div>';
      }
      html += '<div class="sec-title"><span>其他用品（' + g.ok.length + '）・依剩餘天數排序</span>' +
        '<button type="button" class="btn small primary" data-action="add">＋ 新增</button></div>' +
        '<div class="list">' + g.ok.map(function (r) { return itemHtml(r, true); }).join('') + '</div>';
    }
    box.innerHTML = html;
  }

  /* ---------- 收納點 ---------- */
  var openSpot = null;
  function mountSpots(root) { root.innerHTML = '<div id="spotList"></div>'; }
  function renderSpots() {
    var box = $('#spotList');
    if (!box) return;
    var rows = data.items.map(enrich);
    var html = '<div class="sec-title"><span>收納點（' + data.spots.length + '）</span>' +
      '<button type="button" class="btn small primary" data-action="add-spot">＋ 新增收納點</button></div>';
    var groups = data.spots.map(function (s) {
      return { spot: s, rows: rows.filter(function (r) { return r.it.spotId === s.id; }) };
    });
    var none = rows.filter(function (r) { return !spotById[r.it.spotId]; });
    html += groups.map(function (gr) {
      var s = gr.spot;
      var lowN = gr.rows.filter(function (r) { return r.low; }).length;
      var open = openSpot === s.id;
      var inner = '';
      var secs = HS.spotSections(s);
      if (open) {
        var placed = {};
        secs.forEach(function (sec) {
          var rs = gr.rows.filter(function (r) { return HS.itemSectionRef(r.it) === sec.id; });
          rs.forEach(function (r) { placed[r.it.id] = 1; });
          inner += layerHtml(sec.name, rs);
        });
        var rest = gr.rows.filter(function (r) { return !placed[r.it.id]; });
        if (rest.length || !secs.length) inner += layerHtml(secs.length ? '未指定位置' : '', rest);
      }
      return '<div class="spot' + (open ? ' open' : '') + '">' +
        '<div class="spot-head" data-action="toggle-spot" data-id="' + esc(s.id) + '">' +
          '<div class="spot-name">' + esc(s.name) + ' <span class="pill">' + gr.rows.length + '</span>' +
            (lowN ? ' <span class="pill red">' + lowN + ' 項要補</span>' : '') + '</div>' +
          '<div class="spot-meta">' + (secs.length ? secs.length + ' 個位置' : '') + ' <span class="chev">' + (open ? '▴' : '▾') + '</span></div>' +
        '</div>' +
        (open ? '<div class="spot-body">' + inner +
          '<div class="spot-actions"><button type="button" class="btn small" data-action="edit-spot" data-id="' + esc(s.id) + '">✏️ 編輯名稱與位置</button>' +
          '<button type="button" class="btn small" data-action="add" data-spot="' + esc(s.id) + '">＋ 在這裡新增用品</button></div></div>' : '') +
        '</div>';
    }).join('');
    if (none.length) {
      html += '<div class="spot open"><div class="spot-head"><div class="spot-name">未指定位置 <span class="pill">' + none.length + '</span></div></div>' +
        '<div class="spot-body">' + layerHtml('', none) + '</div></div>';
    }
    if (!data.spots.length) html += '<div class="empty">還沒有收納點，按「新增收納點」開始，例如冰箱、洗手台。</div>';
    box.innerHTML = html;
  }
  function layerHtml(title, rows) {
    return '<div class="layer">' + (title ? '<div class="layer-title">' + esc(title) + '</div>' : '') +
      (rows.length ? rows.map(function (r) {
        return '<button type="button" class="chip' + (r.low ? ' low' : '') + '" data-action="edit" data-id="' + esc(r.it.id) + '">' +
          iconOf(r.it) + ' ' + esc(r.it.name) + ' <b>' + HS.fmtQty(r.cur) + '</b>' + esc(r.it.unit) + '</button>';
      }).join('') : '<span class="muted">（空）</span>') + '</div>';
  }

  /* ---------- 採購清單 ---------- */
  function mountShop(root) {
    root.innerHTML = '<div id="shopList"></div>';
  }
  function shopRows() {
    var t = now();
    return sortedGroups().low.map(function (r) { r.buy = HS.suggestBuy(r.it, t); return r; });
  }
  function shopText() {
    var d = new Date();
    var rows = shopRows();
    return '採購清單 ' + (d.getMonth() + 1) + '/' + d.getDate() + '\n' + rows.map(function (r, i) {
      return (i + 1) + '. ' + r.it.name + ' ' + HS.fmtQty(r.buy) + ' ' + r.it.unit;
    }).join('\n');
  }
  function renderShop() {
    var box = $('#shopList');
    if (!box) return;
    var rows = shopRows();
    if (!rows.length) {
      box.innerHTML = '<div class="empty big">🎉 目前沒有需要補貨的東西</div>';
      return;
    }
    box.innerHTML = '<div class="sec-title"><span>需要補貨（' + rows.length + '）</span>' +
      '<button type="button" class="btn small primary" data-action="copy-list">📋 複製清單</button></div>' +
      '<div class="list">' + rows.map(function (r) {
        var it = r.it;
        return '<div class="shop-row">' +
          '<div class="ico">' + iconOf(it) + '</div>' +
          '<div class="mid"><div class="nm">' + esc(it.name) + '</div>' +
          '<div class="sub">剩 ' + HS.fmtQty(r.cur) + ' ' + esc(it.unit) + '・門檻 ' + HS.fmtQty(it.threshold) + '・📍 ' + esc(locText(it)) + '</div></div>' +
          '<div class="buy">建議買<br><b>' + HS.fmtQty(r.buy) + '</b> ' + esc(it.unit) + '</div>' +
          '<button type="button" class="btn small" data-action="bought" data-id="' + esc(it.id) + '">買到了</button>' +
          '</div>';
      }).join('') + '</div>' +
      '<pre class="preview" id="shopPreview">' + esc(shopText()) + '</pre>' +
      '<p class="hint">按「複製清單」後，到 LINE 或購物 App 直接貼上。按「買到了」後輸入實際買到的數量，會加回庫存。</p>';
  }
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).catch(function () { return fallbackCopy(text); });
    }
    return fallbackCopy(text);
  }
  function fallbackCopy(text) {
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      if (ok) resolve(); else reject(new Error('copy failed'));
    });
  }

  /* ---------- 紀錄 ---------- */
  function mountLog(root) { root.innerHTML = '<div id="logList"></div>'; }
  function renderLog() {
    var box = $('#logList');
    if (!box) return;
    var html = '<div class="me">你目前的名字：<b>' + esc(user() || '未設定') + '</b>' +
      '<button type="button" class="btn small" data-action="rename-me">更改</button></div>';
    html += '<div class="sec-title">最近的變動</div>';
    if (!data.logs.length) html += '<div class="empty">還沒有紀錄</div>';
    html += '<div class="logs">' + data.logs.slice(0, 100).map(function (l) {
      return '<div class="log' + (l.pending ? ' pending' : '') + '">' +
        '<div class="log-top"><b>' + esc(l.who || '某人') + '</b> ' + esc(l.action) + ' <span class="tgt">' + esc(l.target) + '</span>' +
        '<span class="when">' + (l.pending ? '待同步' : relTime(l.at)) + '</span></div>' +
        (l.detail ? '<div class="log-detail">' + esc(l.detail) + '</div>' : '') + '</div>';
    }).join('') + '</div>';
    if (Sync.isDemo()) {
      html += '<div class="demo-tools"><button type="button" class="btn small" data-action="reset-demo">重設示範資料</button></div>';
    }
    box.innerHTML = html;
  }

  /* ---------- 上方摘要 ---------- */
  function renderStats() {
    var g = sortedGroups();
    var total = g.all.length;
    var okN = g.ok.length;
    var next = g.ok.filter(function (r) { return r.hasRate; })[0];
    var pct = total ? Math.round(okN / total * 100) : 100;
    $('#stats').innerHTML =
      '<div class="stat"><small>庫存充足率</small><b>' + pct + '%</b><em>' + okN + ' / ' + total + ' 項充足</em></div>' +
      '<div class="stat' + (g.low.length ? ' alert' : '') + '" data-action="goto" data-view="shop"><small>需要補貨</small><b>' + g.low.length + ' 項</b><em>已低於門檻</em></div>' +
      '<div class="stat"><small>下一個要補</small><b class="nm">' + (next ? esc(next.it.name) : '—') + '</b><em>' +
        (next ? '約 ' + Math.round(next.days) + ' 天後到門檻' : '沒有自動扣量的用品') + '</em></div>';
    var badge = $('#tab-shop .count');
    if (badge) { badge.textContent = g.low.length; badge.style.display = g.low.length ? '' : 'none'; }
  }
  function renderSync() {
    var b = $('#syncBadge');
    var s = Sync.status();
    var map = { synced: ['已同步', 'ok'], syncing: ['同步中', 'busy'], offline: ['離線', 'off'] };
    if (s === 'synced' && Sync.pending()) s = 'syncing'; // 還有操作沒送出時不顯示已同步
    var m = map[s] || map.syncing;
    var label = m[0];
    if (s === 'offline' && Sync.pending()) label += '・' + Sync.pending() + ' 筆待送';
    if (Sync.isDemo() && s === 'synced') label = '已同步（示範）';
    b.textContent = label;
    b.className = 'badge ' + m[1];
    $('#who').textContent = user() || '我';
  }

  function renderAll() {
    var v = Sync.view();
    data = v;
    spotById = {};
    v.spots.forEach(function (s) { spotById[s.id] = s; });
    renderSync();
    renderStats();
    VIEWS.forEach(function (vw) { if (vw.id === current) vw.render(); });
    if (sheetRefresh) sheetRefresh();
  }

  /* ---------- 底部分頁 ---------- */
  function buildTabs() {
    var nav = $('#tabs');
    var main = $('#views');
    nav.innerHTML = VIEWS.map(function (v) {
      return '<button type="button" id="tab-' + v.id + '" data-action="goto" data-view="' + v.id + '">' +
        '<span class="ti">' + v.icon + '</span><span>' + v.label + '</span>' +
        (v.id === 'shop' ? '<span class="count"></span>' : '') + '</button>';
    }).join('');
    VIEWS.forEach(function (v) {
      var sec = document.createElement('section');
      sec.className = 'view';
      sec.id = 'view-' + v.id;
      main.appendChild(sec);
      v.mount(sec);
    });
    showView(current);
  }
  function showView(id) {
    current = id;
    localStorage.setItem(K_TAB, id);
    VIEWS.forEach(function (v) {
      $('#view-' + v.id).hidden = v.id !== id;
      $('#tab-' + v.id).classList.toggle('active', v.id === id);
    });
    var vw = VIEWS.filter(function (v) { return v.id === id; })[0];
    if (vw) vw.render();
    window.scrollTo(0, 0);
  }

  /* ---------- 底部編輯面板 ---------- */
  var sheetRefresh = null;
  function openSheet(html, onMount) {
    var sh = $('#sheet');
    // 每次換一個新的容器，避免上一次的事件監聽殘留
    var old = $('#sheetBody');
    var body = old.cloneNode(false);
    old.parentNode.replaceChild(body, old);
    body.innerHTML = html;
    sh.hidden = false;
    document.body.classList.add('noscroll');
    requestAnimationFrame(function () { sh.classList.add('show'); });
    if (onMount) onMount($('#sheetBody'));
  }
  function closeSheet() {
    var sh = $('#sheet');
    sh.classList.remove('show');
    sh.hidden = true;
    sheetRefresh = null;
    document.body.classList.remove('noscroll');
  }

  function categories() {
    var set = {};
    HS.DEFAULT_CATEGORIES.forEach(function (c) { set[c] = 1; });
    data.items.forEach(function (it) { if (it.category) set[it.category] = 1; });
    return Object.keys(set);
  }
  function spotOptions(sel) {
    return '<option value="">未指定</option>' + data.spots.map(function (s) {
      return '<option value="' + esc(s.id) + '"' + (s.id === sel ? ' selected' : '') + '>' + esc(s.name) + '</option>';
    }).join('');
  }
  function sectionOptions(spotId, sel) {
    var s = spotById[spotId];
    var secs = HS.spotSections(s);
    var html = '<option value="">未指定</option>';
    secs.forEach(function (sec) {
      html += '<option value="' + esc(sec.id) + '"' + (sec.id === sel ? ' selected' : '') + '>' + esc(sec.name) + '</option>';
    });
    return html;
  }
  // 品項目前在收納點裡的位置 id（找不到就當未指定）
  function curSectionId(it) {
    var sec = HS.itemSection(it, spotById[it.spotId]);
    return sec ? sec.id : '';
  }

  function openItemEditor(id, preset) {
    var it = id ? data.items.filter(function (x) { return x.id === id; })[0] : null;
    if (id && !it) return;
    preset = preset || {};
    var isNew = !it;
    var base = it || { name: preset.name || '', category: '其他', qty: 1, unit: '個', threshold: 1, spotId: preset.spotId || '', slot: 0, sectionId: preset.sectionId || '', note: '', rateDays: 0, rateAmount: 0, buyAmount: 0 };
    var cur = it ? HS.round2(HS.currentQty(it, now())) : base.qty;
    var auto = HS.rate(base) > 0;
    var baseSection = curSectionId(base);
    var html =
      '<h2>' + (isNew ? '新增用品' : '編輯用品') + '</h2>' +
      '<form id="itemForm" autocomplete="off">' +
      '<label>名稱<input name="name" required maxlength="40" value="' + esc(base.name) + '" placeholder="例如：衛生紙"></label>' +
      '<div class="grid2">' +
        '<label>分類<input name="category" list="catList" maxlength="20" value="' + esc(base.category) + '"></label>' +
        '<label>單位<input name="unit" maxlength="10" value="' + esc(base.unit) + '" placeholder="瓶、包、個"></label>' +
      '</div>' +
      '<datalist id="catList">' + categories().map(function (c) { return '<option value="' + esc(c) + '">'; }).join('') + '</datalist>' +
      '<div class="grid2">' +
        '<label>目前數量<input name="qty" type="number" inputmode="decimal" step="any" min="0" value="' + HS.fmtQty(cur) + '"></label>' +
        '<label>補貨門檻<input name="threshold" type="number" inputmode="decimal" step="any" min="0" value="' + HS.fmtQty(base.threshold) + '"></label>' +
      '</div>' +
      '<p class="hint">數量小於或等於門檻時會變紅字，並出現在採購清單。</p>' +
      '<div class="grid2">' +
        '<label>收納點<select name="spotId">' + spotOptions(base.spotId) + '</select></label>' +
        '<label>位置<select name="sectionId">' + sectionOptions(base.spotId, baseSection) + '</select></label>' +
      '</div>' +
      '<label class="switch"><input type="checkbox" name="auto"' + (auto ? ' checked' : '') + '> 自動扣量（依使用速度每天自動減少）</label>' +
      '<div class="auto-row"' + (auto ? '' : ' hidden') + '>每 <input name="rateDays" type="number" inputmode="decimal" step="any" min="0" value="' + (base.rateDays || 30) + '"> 天用 ' +
        '<input name="rateAmount" type="number" inputmode="decimal" step="any" min="0" value="' + (base.rateAmount || 1) + '"> <span class="unit-echo">' + esc(base.unit) + '</span></div>' +
      '<label>每次購買量（選填，留空就自動建議）<input name="buyAmount" type="number" inputmode="decimal" step="any" min="0" value="' + (base.buyAmount ? HS.fmtQty(base.buyAmount) : '') + '"></label>' +
      '<label>備註<input name="note" maxlength="100" value="' + esc(base.note) + '" placeholder="例如：買無香精的"></label>' +
      (it ? '<p class="hint">最後由 ' + esc(it.updatedBy || '某人') + ' 於 ' + relTime(it.updatedAt) + '修改</p>' : '') +
      '<div class="actions">' +
        (isNew ? '' : '<button type="button" class="btn danger" data-action="del-item">刪除</button>') +
        '<button type="button" class="btn" data-action="close">取消</button>' +
        '<button type="submit" class="btn primary">儲存</button>' +
      '</div></form>';
    openSheet(html, function (root) {
      var f = $('#itemForm', root);
      f.spotId.addEventListener('change', function () { f.sectionId.innerHTML = sectionOptions(f.spotId.value, ''); });
      f.auto.addEventListener('change', function () { $('.auto-row', root).hidden = !f.auto.checked; });
      f.unit.addEventListener('input', function () { $('.unit-echo', root).textContent = f.unit.value; });
      if (isNew) setTimeout(function () { if (!f.name.value) f.name.focus(); }, 50);
      var delArmed = false;
      root.addEventListener('click', function (e) {
        var b = e.target.closest('[data-action="del-item"]');
        if (!b) return;
        if (!delArmed) { delArmed = true; b.textContent = '再按一次確認刪除'; return; }
        Sync.push({ type: 'item.upsert', id: it.id, patch: { deleted: true }, summary: '' });
        closeSheet();
        toast('已刪除「' + it.name + '」');
      });
      f.addEventListener('submit', function (e) {
        e.preventDefault();
        var name = f.name.value.trim();
        if (!name) { f.name.focus(); return; }
        var v = {
          name: name,
          category: f.category.value.trim() || '其他',
          unit: f.unit.value.trim(),
          threshold: HS.num(f.threshold.value),
          spotId: f.spotId.value,
          sectionId: f.sectionId.value,
          note: f.note.value.trim(),
          rateDays: f.auto.checked ? HS.num(f.rateDays.value) : 0,
          rateAmount: f.auto.checked ? HS.num(f.rateAmount.value) : 0,
          buyAmount: HS.num(f.buyAmount.value)
        };
        var newQty = HS.round2(HS.num(f.qty.value));
        var patch = {};
        var changes = [];
        var labels = { name: '名稱', category: '分類', unit: '單位', threshold: '門檻', spotId: '位置', sectionId: '位置', note: '備註', rateDays: '扣量', rateAmount: '扣量', buyAmount: '購買量' };
        if (isNew) {
          patch = v; patch.qty = newQty; patch.slot = 0;
          changes.push(HS.fmtQty(newQty) + ' ' + v.unit + '・' + locText({ spotId: v.spotId, sectionId: v.sectionId }));
        } else {
          Object.keys(v).forEach(function (k) {
            var old = k === 'sectionId' ? baseSection : base[k];
            if (v[k] !== old) { patch[k] = v[k]; if (changes.indexOf(labels[k]) < 0) changes.push(labels[k]); }
          });
          // 只有數量真的被改過才重設（避免自動扣量的小數被覆蓋）
          if (newQty !== HS.round2(cur)) { patch.qty = newQty; changes.unshift('數量 ' + HS.fmtQty(cur) + ' → ' + HS.fmtQty(newQty)); }
          if (!Object.keys(patch).length) { closeSheet(); return; }
        }
        Sync.push({
          type: 'item.upsert', id: isNew ? Sync.newId('i') : it.id, patch: patch,
          summary: isNew ? changes.join('') : '改了' + changes.join('、')
        });
        closeSheet();
        toast(isNew ? '已新增「' + name + '」' : '已儲存');
      });
    });
  }

  function openSpotEditor(id) {
    var s = id ? spotById[id] : null;
    var isNew = !s;
    var orig = s ? HS.spotSections(s) : [];
    // 編輯中的位置清單；按「儲存」才會送出，按「取消」不會改到任何東西
    var secs = orig.map(function (x) { return { id: x.id, name: x.name }; });
    var counts = {};
    if (s) data.items.forEach(function (it) {
      if (it.spotId === s.id) { var r = HS.itemSectionRef(it); counts[r] = (counts[r] || 0) + 1; }
    });
    var html = '<h2>' + (isNew ? '新增收納點' : '編輯收納點') + '</h2>' +
      '<form id="spotForm" autocomplete="off">' +
      '<label>名稱<input name="name" required maxlength="20" value="' + esc(s ? s.name : '') + '" placeholder="例如：冰箱、洗手台下"></label>' +
      '<div class="sec-edit-title">裡面的位置 <small>自己取名，例如：上層、門邊、蔬果室</small></div>' +
      '<div id="secList"></div>' +
      '<div class="sec-add"><input id="secNew" maxlength="30" placeholder="新增位置，例如：門邊" enterkeyhint="done">' +
        '<button type="button" class="btn small" data-sec="add">＋ 新增</button></div>' +
      '<p class="hint">用 ↑ ↓ 調整順序。改名不會影響裡面的東西；刪掉某個位置時，放在那裡的東西會變成「未指定位置」，不會被刪除。' +
        (s ? '刪除整個收納點時，裡面的東西會改成「未指定位置」。' : '') + '</p>' +
      '<div class="actions">' +
        (isNew ? '' : '<button type="button" class="btn danger" data-action="del-spot">刪除</button>') +
        '<button type="button" class="btn" data-action="close">取消</button>' +
        '<button type="submit" class="btn primary">儲存</button>' +
      '</div></form>';
    openSheet(html, function (root) {
      var f = $('#spotForm', root);
      var list = $('#secList', root);
      var addInput = $('#secNew', root);
      var delArmed = false;
      function readInputs() {
        var ins = list.querySelectorAll('.sec-name');
        for (var i = 0; i < ins.length; i++) if (secs[i]) secs[i].name = ins[i].value;
      }
      function drawList() {
        if (!secs.length) { list.innerHTML = '<div class="sec-empty">還沒有位置，東西會直接放在「' + esc(f.name.value.trim() || '這個收納點') + '」裡。</div>'; return; }
        list.innerHTML = secs.map(function (x, i) {
          var c = counts[x.id] || 0;
          return '<div class="sec-row" data-i="' + i + '">' +
            '<input class="sec-name" maxlength="30" value="' + esc(x.name) + '" placeholder="位置名稱" aria-label="位置名稱">' +
            '<span class="sec-count">' + (c ? c + ' 件' : '') + '</span>' +
            '<button type="button" data-sec="up" aria-label="上移"' + (i === 0 ? ' disabled' : '') + '>↑</button>' +
            '<button type="button" data-sec="down" aria-label="下移"' + (i === secs.length - 1 ? ' disabled' : '') + '>↓</button>' +
            '<button type="button" data-sec="del" class="del" aria-label="刪除這個位置">✕</button></div>';
        }).join('');
      }
      function addSection() {
        var n = addInput.value.trim();
        if (!n) { addInput.focus(); return; }
        readInputs();
        secs.push({ id: Sync.newId('x'), name: n.slice(0, 30) });
        addInput.value = '';
        drawList();
        addInput.focus();
      }
      drawList();
      addInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addSection(); }
      });
      root.addEventListener('click', function (e) {
        var sb = e.target.closest('[data-sec]');
        if (sb) {
          var act = sb.getAttribute('data-sec');
          if (act === 'add') { addSection(); return; }
          readInputs();
          var i = parseInt(sb.closest('.sec-row').getAttribute('data-i'), 10);
          if (act === 'up' && i > 0) secs.splice(i - 1, 0, secs.splice(i, 1)[0]);
          if (act === 'down' && i < secs.length - 1) secs.splice(i + 1, 0, secs.splice(i, 1)[0]);
          if (act === 'del') secs.splice(i, 1);
          drawList();
          return;
        }
        var b = e.target.closest('[data-action="del-spot"]');
        if (!b) return;
        if (!delArmed) { delArmed = true; b.textContent = '再按一次確認刪除'; return; }
        Sync.push({ type: 'spot.delete', id: s.id, summary: '' });
        if (openSpot === s.id) openSpot = null;
        closeSheet();
        toast('已刪除收納點「' + s.name + '」');
      });
      if (isNew) setTimeout(function () { f.name.focus(); }, 50);
      f.addEventListener('submit', function (e) {
        e.preventDefault();
        var name = f.name.value.trim();
        if (!name) return;
        readInputs();
        var pendingNew = addInput.value.trim(); // 打了名字但忘了按「新增」也一起存
        if (pendingNew) secs.push({ id: Sync.newId('x'), name: pendingNew.slice(0, 30) });
        var finalSecs = HS.cleanSections(secs.map(function (x) { return { id: x.id, name: x.name.trim() }; }));
        var changes = [];
        var oldById = {};
        orig.forEach(function (x) { oldById[x.id] = x.name; });
        var keep = {};
        finalSecs.forEach(function (x) {
          keep[x.id] = 1;
          if (!(x.id in oldById)) changes.push('新增位置「' + x.name + '」');
          else if (oldById[x.id] !== x.name) changes.push('位置「' + oldById[x.id] + '」改名為「' + x.name + '」');
        });
        orig.forEach(function (x) { if (!keep[x.id]) changes.push('移除位置「' + x.name + '」'); });
        var oldOrder = orig.filter(function (x) { return keep[x.id]; }).map(function (x) { return x.id; }).join(',');
        var newOrder = finalSecs.filter(function (x) { return x.id in oldById; }).map(function (x) { return x.id; }).join(',');
        if (oldOrder !== newOrder) changes.push('調整位置順序');
        var secsChanged = isNew || HS.serializeSections(finalSecs) !== HS.serializeSections(orig);
        var patch = {};
        if (isNew) {
          var maxOrder = data.spots.reduce(function (m, x) { return Math.max(m, x.order || 0); }, 0);
          patch = { name: name, order: maxOrder + 1 };
          changes = [finalSecs.length ? '位置：' + finalSecs.map(function (x) { return x.name; }).join('、') : '沒有分位置'];
        } else if (name !== s.name) {
          patch.name = name;
          changes.unshift('改名 ' + s.name + ' → ' + name);
        }
        if (secsChanged) {
          patch.sections = finalSecs;
          patch.layers = Math.max(1, finalSecs.length); // 給還沒更新的舊版畫面看
        }
        if (!Object.keys(patch).length) { closeSheet(); return; }
        var newId = isNew ? Sync.newId('s') : s.id;
        Sync.push({ type: 'spot.upsert', id: newId, patch: patch, summary: changes.join('、').slice(0, 290) });
        if (isNew) openSpot = newId;
        closeSheet();
        toast(isNew ? '已新增收納點「' + name + '」' : '已儲存');
      });
    });
  }

  function askName(force) {
    if (user() && !force) return;
    var html = '<h2>請問你是誰？</h2>' +
      '<p class="hint">每次修改都會記下名字，家人才知道是誰動過。只會存在這支手機上。</p>' +
      '<form id="nameForm" autocomplete="off"><label>名字<input name="name" required maxlength="20" value="' + esc(user()) + '" placeholder="例如：Adam、媽媽"></label>' +
      '<div class="actions">' + (user() ? '<button type="button" class="btn" data-action="close">取消</button>' : '') +
      '<button type="submit" class="btn primary">確定</button></div></form>';
    openSheet(html, function (root) {
      var f = $('#nameForm', root);
      setTimeout(function () { f.name.focus(); }, 50);
      f.addEventListener('submit', function (e) {
        e.preventDefault();
        var n = f.name.value.trim();
        if (!n) return;
        localStorage.setItem(K_USER, n);
        closeSheet();
        renderAll();
        toast('你好，' + n);
      });
    });
    $('#sheet').classList.toggle('locked', !user());
  }


  var K_LAST_BUY = 'hs_last_buy_v1';
  function lastBuyAmt(id) {
    try {
      var m = JSON.parse(localStorage.getItem(K_LAST_BUY) || '{}');
      var n = parseInt(m[id], 10);
      return n >= 1 ? n : 1;
    } catch (e) { return 1; }
  }
  function saveLastBuyAmt(id, n) {
    try {
      var m = JSON.parse(localStorage.getItem(K_LAST_BUY) || '{}');
      m[id] = n;
      localStorage.setItem(K_LAST_BUY, JSON.stringify(m));
    } catch (e) { /* 空間不足時忽略 */ }
  }
  function parsePosInt(raw) {
    var s = String(raw === null || raw === undefined ? '' : raw).trim();
    if (!/^[1-9]\d{0,8}$/.test(s)) return null;
    var n = parseInt(s, 10);
    return n >= 1 ? n : null;
  }
  function openRestockSheet(id) {
    var it = data.items.filter(function (x) { return x.id === id; })[0];
    if (!it) return;
    var t = now();
    var cur = HS.round2(HS.currentQty(it, t));
    var suggest = HS.suggestBuy(it, t);
    var prefill = lastBuyAmt(id);
    var html = '<h2>補貨「' + esc(it.name) + '」</h2>' +
      '<p class="hint">目前剩 ' + HS.fmtQty(cur) + ' ' + esc(it.unit) +
        '・建議買 ' + HS.fmtQty(suggest) + ' ' + esc(it.unit) + '</p>' +
      '<form id="restockForm" autocomplete="off" novalidate>' +
        '<label>實際買到的數量（' + esc(it.unit) + '）' +
          '<div class="stepper">' +
            '<button type="button" data-step="-1" aria-label="減少">−</button>' +
            '<input name="amt" type="number" inputmode="numeric" pattern="[0-9]*" min="1" step="1" required value="' + prefill + '">' +
            '<button type="button" data-step="1" aria-label="增加">＋</button>' +
          '</div></label>' +
        '<p class="field-err" id="restockErr" hidden>請輸入正整數，例如 1、2、3</p>' +
        '<div class="actions">' +
          '<button type="button" class="btn" data-action="close">取消</button>' +
          '<button type="submit" class="btn primary" id="restockSubmit">加回庫存</button>' +
        '</div></form>';
    openSheet(html, function (root) {
      var f = $('#restockForm', root);
      var inp = f.amt;
      var err = $('#restockErr', root);
      var btn = $('#restockSubmit', root);
      var done = false;
      setTimeout(function () { inp.focus(); inp.select(); }, 50);
      var steps = root.querySelectorAll('[data-step]');
      for (var i = 0; i < steps.length; i++) {
        steps[i].addEventListener('click', function () {
          var curN = parsePosInt(inp.value) || 0;
          var next = curN + Number(this.getAttribute('data-step'));
          if (next < 1) next = 1;
          inp.value = String(next);
          err.hidden = true;
          inp.classList.remove('invalid');
        });
      }
      f.addEventListener('submit', function (e) {
        e.preventDefault();
        if (done) return;
        var amt = parsePosInt(inp.value);
        if (!amt) {
          err.hidden = false;
          inp.classList.add('invalid');
          inp.focus();
          return;
        }
        err.hidden = true;
        inp.classList.remove('invalid');
        done = true;
        btn.classList.add('busy');
        btn.disabled = true;
        btn.innerHTML = '<span class="spin" aria-hidden="true"></span>';
        Sync.push({ type: 'item.adjust', id: id, delta: amt });
        saveLastBuyAmt(id, amt);
        setTimeout(function () {
          btn.classList.remove('busy');
          btn.classList.add('is-done');
          btn.textContent = '完成';
          setTimeout(function () {
            closeSheet();
            toast('已加回 ' + HS.fmtQty(amt) + ' ' + it.unit);
          }, 450);
        }, 350);
      });
    });
  }

  /* ---------- 事件 ---------- */
  function adjust(id, delta) {
    Sync.push({ type: 'item.adjust', id: id, delta: delta });
  }
  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-action]');
    if (!el) return;
    var a = el.getAttribute('data-action');
    var id = el.getAttribute('data-id');
    if (a === 'inc' || a === 'dec') { e.stopPropagation(); adjust(id, a === 'inc' ? 1 : -1); return; }
    if (a === 'edit') { openItemEditor(id); return; }
    if (a === 'add') { openItemEditor(null, { name: el.getAttribute('data-name') || '', spotId: el.getAttribute('data-spot') || '' }); return; }
    if (a === 'goto') { showView(el.getAttribute('data-view')); return; }
    if (a === 'toggle-spot') { openSpot = openSpot === id ? null : id; renderSpots(); return; }
    if (a === 'edit-spot') { openSpotEditor(id); return; }
    if (a === 'add-spot') { openSpotEditor(null); return; }
    if (a === 'close') { if (user()) closeSheet(); return; }
    if (a === 'copy-list') {
      copyText(shopText()).then(function () { toast('已複製採購清單，可以貼到 LINE 了'); },
        function () { toast('無法自動複製，請長按下方文字複製'); });
      return;
    }
    if (a === 'bought') {
      openRestockSheet(id);
      return;
    }
    if (a === 'rename-me') { askName(true); return; }
    if (a === 'reset-demo') { Sync.resetDemo().then(function () { toast('已重設示範資料'); }); return; }
  });
  $('#sheet').addEventListener('click', function (e) {
    if (e.target.id === 'sheet' && user()) closeSheet();
  });
  $('#syncBadge').addEventListener('click', function () {
    Sync.sync();
    if (Sync.status() === 'offline' && Sync.lastError()) toast('連線失敗：' + Sync.lastError());
  });
  $('#who').addEventListener('click', function () { askName(true); });

  /* ---------- 啟動 ---------- */
  if (Sync.isDemo()) $('#demoBanner').hidden = false;
  buildTabs();
  Sync.onChange(renderAll);
  renderAll();
  Sync.start();
  setInterval(renderAll, 60000); // 自動扣量的數字每分鐘更新
  askName(false);
})();
