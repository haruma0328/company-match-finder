// 深掘り情報（フェーズ3）の分離ファイル生成。
// 入力: tools/deep-dive-research-2026-12-30.json（公式一次情報で裏取りした調査記録）
// 出力: js/deep-dive.js（window.COMPANY_DEEP_DIVE）
// 使い方: node tools/build-deep-dive.cjs
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const input = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'deep-dive-research-2026-12-30.json'), 'utf8'));

const companies = input.companies || {};
const ids = Object.keys(companies);
const coverage = {
  total: ids.length,
  retentionConfirmed: ids.filter((id) => companies[id].retention &&
    companies[id].retention.status === 'confirmed').length,
  schoolsConfirmed: ids.filter((id) => companies[id].schools &&
    companies[id].schools.status === 'confirmed').length,
  reportNotes: ids.filter((id) => (companies[id].reportNotes || []).length).length,
  analysis: ids.filter((id) => companies[id].analysis &&
    companies[id].analysis.text).length,
};
const meta = {
  checkedAt: input.checkedAt || null,
  coverage,
  note: '優先対象（深掘り13社＋優先275社拡大第1弾24社＋第2弾24社＝61社）のみ。離職率・定着率は定義・対象・期間・出典を併記し順位付け・単純比較に使わない。採用実績校は公式公開分のみで学歴フィルターに使わない。それ以外はお気に入り遅延深掘りの対象。',
};
const out =
  '// 深掘り情報（フェーズ3）。優先対象のみ、公式一次情報で裏取りできたものだけを載せる。\n' +
  '// 生成: node tools/build-deep-dive.cjs（入力: deep-dive-research-2026-12-30.json）\n' +
  'window.COMPANY_DEEP_DIVE_META = ' + JSON.stringify(meta) + ';\n' +
  'window.COMPANY_DEEP_DIVE = ' + JSON.stringify(companies) + ';\n';
fs.writeFileSync(path.join(root, 'js', 'deep-dive.js'), out);
console.log('deep-dive.js written: ' + JSON.stringify(coverage));
