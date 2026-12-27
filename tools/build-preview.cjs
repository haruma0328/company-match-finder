// 単一ファイルプレビュー生成（v0.32.2）
// index.html + css/style.css + js/data.js + js/logic.js + js/app.js を1ファイルに束ねる。
// 保存キーはプレビュー専用接頭辞 company-match-finder-preview: へ隔離し、
// 本番キー（company-match-finder-profiles-v1 / -prefs-v2）には一切触れない。
// app.js は window.COMPANY_MATCH_FINDER_STORAGE_PREFIX を読んでキーを組み立てる。
//
// 使い方（プロジェクトルートで）:
//   node tools/build-preview.cjs [出力先]
// 既定の出力先: ~/workspace/your_files/company-match-finder-preview.html
// データ（js/data.js）を更新したら、このスクリプトを再実行してプレビューを作り直すこと。
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
const out = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(os.homedir(), 'workspace', 'your_files', 'company-match-finder-preview.html');
const PREVIEW_PREFIX = 'company-match-finder-preview:';

function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }
function mustReplace(html, needle, replacement, label) {
  const count = html.split(needle).length - 1;
  if (count !== 1) throw new Error(label + ': 置換対象が' + count + '件（期待1件）: ' + needle);
  return html.replace(needle, replacement);
}
// インライン化するJS中の </script> でタグが早期終了しないよう逃がす
function inlineJs(code) { return code.split('</script').join('<\\/script'); }

let html = read('index.html');
html = mustReplace(html, '<link rel="stylesheet" href="css/style.css">',
  '<style>\n' + read('css/style.css') + '\n</style>', 'CSS');
html = mustReplace(html, '<script src="js/data.js"></script>',
  '<script>\n' + inlineJs(read('js/data.js')) + '\n</script>', 'data.js');
html = mustReplace(html, '<script src="js/metrics.js"></script>',
  '<script>\n' + inlineJs(read('js/metrics.js')) + '\n</script>', 'metrics.js');
for (const rel of ['js/deadlines.js', 'js/financials.js', 'js/industry-guide.js', 'js/deep-dive.js']) {
  html = mustReplace(html, '<script src="' + rel + '"></script>',
    '<script>\n' + inlineJs(read(rel)) + '\n</script>', rel);
}
html = mustReplace(html, '<script src="js/logic.js"></script>',
  '<script>\n' + inlineJs(read('js/logic.js')) + '\n</script>', 'logic.js');
// 保存キー隔離: app.js より前にプレビュー専用接頭辞を注入する
html = mustReplace(html, '<script src="js/app.js"></script>',
  '<script>window.COMPANY_MATCH_FINDER_STORAGE_PREFIX = ' + JSON.stringify(PREVIEW_PREFIX) + ';</script>\n' +
  '<script>\n' + inlineJs(read('js/app.js')) + '\n</script>', 'app.js');

if (html.includes('src="js/') || html.includes('href="css/')) {
  throw new Error('外部ファイル参照が残っています');
}
if (!html.includes('COMPANY_MATCH_FINDER_STORAGE_PREFIX = "' + PREVIEW_PREFIX + '"')) {
  throw new Error('プレビュー専用保存キー接頭辞の注入に失敗しました');
}
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, html);
console.log('preview written: ' + out + ' (' + html.length + ' chars, storage prefix: ' + PREVIEW_PREFIX + ')');
