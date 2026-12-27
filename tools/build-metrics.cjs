#!/usr/bin/env node
// salaryNote（有報原文で確認済みの文章）から従業員数・平均年齢・平均勤続年数を
// 構造化して js/metrics.js を生成する。data.js の企業レコード自体は変更しない
// （週次バッチとの競合回避と既存レコード不変性のため分離ファイル）。
// 値の対象は平均年収と同じ対象（提出会社単体、または最大人員会社等で
// salaryNote冒頭に記載された対象）。最大人員会社・連結・臨時等の後段の数値は拾わない。
// 取得できない項目は null（未確認）とし、推測で埋めない。
"use strict";
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
global.window = {};
require(path.join(root, "js/data.js"));
const companies = window.COMPANIES;

function num(s) { return Number(String(s).replace(/,/g, "")); }
function round1(n) { return Math.round(n * 10) / 10; }

// 最大人員会社・連結従業員など「別の対象」の数値が始まる位置で切り取る。
// ただし冒頭自体が最大人員会社対象（初期28社等）の場合は切り取らない。
function headSegment(note) {
  let cut = note.length;
  const markers = ["最大人員会社", "連結従業員", "連結では", "事業子会社"];
  for (const m of markers) {
    const i = note.indexOf(m);
    if (i > 40 && i < cut) cut = i;
  }
  return note.slice(0, cut);
}

function parseEmployees(seg) {
  // 候補を出現順に集め、臨時・外数・出向等の文脈を除外して最初の妥当値を採る
  const re = /([0-9][0-9,]*)(?:\s*[\[\(（][0-9,]+[\]\)）])?\s*(?:人|名)/g;
  let m;
  while ((m = re.exec(seg)) !== null) {
    const before = seg.slice(Math.max(0, m.index - 24), m.index);
    const after = seg.slice(m.index + m[0].length, m.index + m[0].length + 16);
    if (/臨時|外数|出向|休職|兼務|契約社員|嘱託|派遣|パート|年間平均|平均臨時/.test(before)) continue;
    if (/^は外数|^を外数|^は対象外/.test(after)) continue;
    // 「2026人事データ」のように「人」が人数でなく語の一部（人事等）の候補を除外
    if (/^事/.test(after)) continue;
    const v = num(m[1]);
    if (v >= 1 && v <= 500000) return v;
  }
  return null;
}
function parseAge(seg) {
  let m = seg.match(/平均(?:年齢)?\s*([0-9]+(?:\.[0-9]+)?)\s*(?:歳|才)\s*([0-9]+)\s*(?:か月|ヶ月|ヵ月)/);
  if (m) return round1(Number(m[1]) + Number(m[2]) / 12);
  m = seg.match(/平均(?:年齢)?\s*([0-9]+(?:\.[0-9]+)?)\s*(?:歳|才)/);
  if (m) { const v = Number(m[1]); if (v >= 18 && v <= 70) return v; }
  return null;
}
function parseTenure(seg) {
  let m = seg.match(/平均勤続(?:年数)?\s*([0-9]+(?:\.[0-9]+)?)\s*年\s*([0-9]+)\s*(?:か月|ヶ月|ヵ月)/);
  if (m) return round1(Number(m[1]) + Number(m[2]) / 12);
  m = seg.match(/平均勤続(?:年数)?\s*([0-9]+(?:\.[0-9]+)?)\s*年/);
  if (m) { const v = Number(m[1]); if (v >= 0 && v <= 45) return v; }
  m = seg.match(/勤続\s*([0-9]+(?:\.[0-9]+)?)\s*年\s*([0-9]+)\s*(?:か月|ヶ月|ヵ月)/);
  if (m) return round1(Number(m[1]) + Number(m[2]) / 12);
  return null;
}

const metrics = {};
let cov = { employees: 0, avgAge: 0, avgTenureYears: 0, any: 0, all: 0 };
const missing = { employees: [], avgAge: [], avgTenureYears: [] };
for (const c of companies) {
  const seg = headSegment(c.salaryNote || "");
  const e = parseEmployees(seg), a = parseAge(seg), t = parseTenure(seg);
  if (e != null) cov.employees++; else missing.employees.push(c.id);
  if (a != null) cov.avgAge++; else missing.avgAge.push(c.id);
  if (t != null) cov.avgTenureYears++; else missing.avgTenureYears.push(c.id);
  if (e != null || a != null || t != null) cov.any++;
  if (e != null && a != null && t != null) cov.all++;
  metrics[c.id] = { employees: e, avgAge: a, avgTenureYears: t };
}
const meta = {
  source: "各社 salaryNote（有価証券報告書等の公式出典で確認済みの記載）から機械抽出。対象は平均年収と同じ対象（提出会社単体、または最大人員会社等）。持株会社単体の場合は事業会社の実態と異なる場合があるため salaryNote の注記を併せて確認すること",
  generatedBy: "tools/build-metrics.cjs",
  total: companies.length,
  coverage: cov,
};
const out = "// 従業員数・平均年齢・平均勤続年数の構造化データ（フェーズ1、2026-12-27）\n" +
  "// tools/build-metrics.cjs が js/data.js の salaryNote から生成する。手で編集しない。\n" +
  "// null は未確認（推測で埋めない）。対象は平均年収と同じ対象。\n" +
  "window.COMPANY_METRICS_META = " + JSON.stringify(meta, null, 1) + ";\n" +
  "window.COMPANY_METRICS = " + JSON.stringify(metrics) + ";\n";
fs.writeFileSync(path.join(root, "js/metrics.js"), out);
console.log(JSON.stringify({ total: companies.length, coverage: cov,
  missingEmployees: missing.employees.length,
  missingAge: missing.avgAge.slice(0, 20),
  missingTenureCount: missing.avgTenureYears.length }, null, 1));
