// 締切・採用情報の分離ファイル生成（フェーズ2）
// 入力: tools/deadline-research-YYYY-MM-DD.json（公式採用ページで裏取りした調査結果）
// 出力: js/deadlines.js（data.js の企業レコードは変更しない）
// 使い方: node tools/build-deadlines.cjs [調査JSONのパス]
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const input = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(root, 'tools', 'deadline-research-2026-12-28.json');
const research = JSON.parse(fs.readFileSync(input, 'utf8'));
const checkedAt = research.researchedAt || null;

const out = {};
let deadlineCount = 0;
for (const c of research.companies || []) {
  if (!c.id) continue;
  const deadlines = (c.deadlines || []).filter((d) =>
    d && /^\d{4}-\d{2}-\d{2}$/.test(d.date || '') && /^https?:\/\//.test(d.sourceUrl || ''));
  deadlineCount += deadlines.length;
  out[c.id] = {
    status: c.status || null,
    recruitPageUrl: /^https?:\/\//.test(c.recruitPageUrl || '') ? c.recruitPageUrl : null,
    deadlines: deadlines.map((d) => ({ ...d, confirmedAt: d.confirmedAt || c.confirmedAt || checkedAt })),
    confirmedAt: c.confirmedAt || checkedAt,
    note: c.note || null,
  };
}

const meta = {
  checkedAt,
  coverage: Object.keys(out).length,
  confirmedDeadlines: deadlineCount,
  note: '公式採用ページで裏取りできたものだけを載せる。29卒未公表はその旨を明示し、28卒締切を流用しない。',
};
const body =
  '// 締切・採用情報（フェーズ2）。公式採用ページで裏取りできたものだけを載せる。\n' +
  '// 生成: node tools/build-deadlines.cjs（入力: ' + path.basename(input) + '）\n' +
  'window.COMPANY_DEADLINES_META = ' + JSON.stringify(meta) + ';\n' +
  'window.COMPANY_DEADLINES = ' + JSON.stringify(out) + ';\n';
fs.writeFileSync(path.join(root, 'js', 'deadlines.js'), body);
console.log('deadlines.js written: coverage=' + meta.coverage +
  ' confirmedDeadlines=' + deadlineCount + ' checkedAt=' + checkedAt);
