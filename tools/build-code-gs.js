// 把 js/core.js 與 tools/server-part.gs 合併成 Code.gs（讓使用者只需貼一個檔案）
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const header = `/**
 * 家庭日用品庫存｜Google 試算表同步服務（Apps Script）
 * 請從要存資料的試算表開啟「擴充功能 > Apps Script」，把本檔全部貼上後部署為網頁應用程式。
 * 第一次執行會自動建立「用品」「收納點」「紀錄」三個工作表。
 * 本檔由 tools/build-code-gs.js 產生，前半段與網頁的 js/core.js 相同。
 */
`;
const core = fs.readFileSync(path.join(root, 'js/core.js'), 'utf8')
  .replace(/^\/\*[\s\S]*?\*\/\n/, '');
const server = fs.readFileSync(path.join(__dirname, 'server-part.gs'), 'utf8');
fs.writeFileSync(path.join(root, 'Code.gs'), header + core + server);
console.log('Code.gs written');
