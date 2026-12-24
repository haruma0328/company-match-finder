// 3,500社規模のデータサイズ・フィルター性能の試算（調査用。実データは変更しない）
// 使い方: node tools/estimate-scale.cjs [目標社数=3500]
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const root = path.join(__dirname, '..');
global.window = {};
require(path.join(root, 'js', 'data.js'));
const L = require(path.join(root, 'js', 'logic.js'));
const companies = window.COMPANIES;
const target = Number(process.argv[2] || 3500);
const dataJsBytes = fs.statSync(path.join(root, 'js', 'data.js')).size;
const companiesJson = JSON.stringify(companies);
console.log(`現在 ${companies.length}社 data.js=${dataJsBytes} bytes gzip=${zlib.gzipSync(fs.readFileSync(path.join(root, 'js', 'data.js'))).length} bytes`);
console.log(`企業配列JSON=${Buffer.byteLength(companiesJson)} bytes 1社平均=${Math.round(Buffer.byteLength(companiesJson) / companies.length)} bytes`);

// ダミー拡張（id/nameだけ変えた複製。サイズ・性能の上限見積り用）
const dummy = [];
for (let i = 0; dummy.length < target; i++) {
  const c = companies[i % companies.length];
  dummy.push({ ...c, id: c.id + '-' + Math.floor(i / companies.length), name: c.name + '（ダミー' + i + '）' });
}
const dummyJson = JSON.stringify(dummy);
console.log(`目標 ${target}社 企業配列JSON=${Buffer.byteLength(dummyJson)} bytes gzip=${zlib.gzipSync(dummyJson).length} bytes`);
console.log(`data.js外挿 ≒ ${Math.round(dataJsBytes / companies.length * target)} bytes（メタ/履歴込み単純比例）`);

// パース時間
for (const [label, json] of [['現在', companiesJson], ['目標', dummyJson]]) {
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 20; i++) JSON.parse(json);
  console.log(`${label} JSON.parse 平均 ${(Number(process.hrtime.bigint() - t0) / 1e6 / 20).toFixed(1)} ms`);
}
// フィルター＋ソート時間（初期表示: 年収700万以上）
const prefs = { salaryMin: 700, jobAxes: [], industries: [], hqPrefectures: [], ranks: [],
  keyword: '', includeUnknown: true, sortBy: 'match' };
for (const [label, arr] of [['現在', companies], ['目標', dummy]]) {
  let n = 0;
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 50; i++) n = L.sortConditionResults(L.filterCompanies(arr, prefs), 'match').length;
  console.log(`${label} filter+sort 平均 ${(Number(process.hrtime.bigint() - t0) / 1e6 / 50).toFixed(1)} ms（表示${n}社）`);
}
// カードHTML文字列の概算（app.js cardHTML相当の主要テキスト量）
function cardChars(c) {
  return 900 + (c.name || '').length + (c.industry || '').length + (c.note || '').length +
    (c.salaryNote || '').length + (c.sourceUrls || []).join('').length * 2 + (c.officialUrl || '').length * 2;
}
const visible = dummy.filter(c => c.salary == null || c.salary >= 700);
console.log(`初期表示（700万以上＋未確認）目標規模で約${visible.length}社、カードHTML概算 ${Math.round(visible.reduce((a, c) => a + cardChars(c), 0) / 1024)} KB を一括innerHTML`);
// B→A書き出しJSON概算（基本形+salaryNote）
const exp = dummy.map(c => ({ id: c.id, name: c.name, industry: c.industry, axes: c.jobAxes,
  summary: c.note, avgSalaryManYen: c.salary, salaryNote: c.salaryNote, hq: c.hq,
  listed: c.listed, officialUrl: c.officialUrl, sourceUrls: c.sourceUrls,
  checkedAt: c.checkedAt, confidence: 'shallow' }));
console.log(`B→A書き出し全件JSON概算 ${Buffer.byteLength(JSON.stringify({ schemaVersion: 1, companies: exp }))} bytes（ツールAはlocalStorage保存のため全件取り込みは容量上限に注意）`);
