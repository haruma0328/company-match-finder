// 実行: node tests/logic.test.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const vm = require("vm");
const path = require("path");

const sandbox = { window: {} };
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/data.js"), "utf8"), sandbox);
const companies = sandbox.window.COMPANIES;
const meta = sandbox.window.COMPANY_DATA_META;
const qualifications = sandbox.window.QUALIFICATIONS;
const L = require("../js/logic.js");

let passed = 0;
function ok(name, fn) { fn(); passed++; console.log("ok -", name); }

ok("収録企業・必須フィールド・拡張フィールド", () => {
  assert.ok(companies.length >= 28);
  assert.strictEqual(new Set(companies.map((c) => c.id)).size, companies.length, "ID重複なし");
  for (const c of companies) {
    assert.ok(c.id && c.name && c.industry, c.id);
    assert.ok(c.rank == null || ["S", "A", "B", "C"].includes(c.rank), c.id);
    assert.ok(Array.isArray(c.jobAxes) && c.jobAxes.length, c.id);
    assert.ok(["tokyo-kanagawa", "tokyo-possible", "nationwide", "unknown"].includes(c.locationCat), c.id);
    assert.ok(c.recruit29 && "deadline" in c.recruit29 && "englishRequirement" in c.recruit29, c.id);
    assert.ok(Array.isArray(c.sourceUrls), c.id);
  }
  assert.ok(meta.dataVersion && Array.isArray(meta.changelog) && meta.changelog.length >= 1);
});

ok("条件未指定では全社表示・マッチ度null", () => {
  const r = L.filterCompanies(companies, { includeUnknown: true });
  assert.strictEqual(r.length, companies.length);
  assert.strictEqual(r[0].evaluation.matchRate, null);
});

ok("プリセット相当: 東京可能性以上+転勤高め除外+英語優先", () => {
  // app.js と同じプリセット定義（HARUMA_PRESET）を使う
  const r = L.filterCompanies(companies, { ...L.HARUMA_PRESET });
  const ids = r.map((x) => x.company.id);
  assert.ok(ids.includes("orix"), "オリックスは残る");
  assert.ok(!ids.includes("sojitz"), "双日（転勤・海外前提）は除外");
  assert.ok(!ids.includes("keyence"), "キーエンス（全国配属）は除外");
  const orix = r.find((x) => x.company.id === "orix");
  assert.strictEqual(orix.evaluation.matchRate, 100);
  assert.strictEqual(orix.evaluation.coverage, 100);
  // 監査中1: コンサル4社が職種軸だけを理由に除外されない
  const axisOnly = L.filterCompanies(companies, { jobAxes: L.HARUMA_PRESET.jobAxes, includeUnknown: true })
    .map((x) => x.company.id);
  for (const id of ["abeam", "sigmaxyz", "accenture", "baycurrent"]) {
    assert.ok(axisOnly.includes(id), id + " は職種軸では除外されない");
  }
  // フルプリセットでもアビーム・シグマクシス・ベイカレントは残る
  // （アクセンチュアは全国配属・転勤高めという条件面で除外されるのは正当）
  for (const id of ["abeam", "sigmaxyz", "baycurrent"]) assert.ok(ids.includes(id), id + " はプリセットで残る");
  assert.ok(!ids.includes("accenture"), "アクセンチュアは勤務地・転勤条件で除外");
});

ok("未確認は不一致にしない（includeUnknown切替）", () => {
  const base = { overtimeMax: 20 };
  const withUnknown = L.filterCompanies(companies, { ...base, includeUnknown: true });
  const without = L.filterCompanies(companies, { ...base, includeUnknown: false });
  // 残業確認済みは5社のみ。未確認表示ONの方が多い
  assert.ok(withUnknown.length > without.length);
  // 残業22時間のSCSKは上限20で除外、9時間の日鉄ソリューションズは残る
  assert.ok(!withUnknown.some((x) => x.company.id === "scsk"));
  assert.ok(withUnknown.some((x) => x.company.id === "nssol"));
  const unknown = withUnknown.find((x) => x.company.overtime == null);
  assert.strictEqual(unknown.evaluation.checks[0].status, "unknown");
  assert.strictEqual(unknown.evaluation.matchRate, null); // 判定材料なし
});

ok("年収下限: 未確認（非上場等）は落とさない", () => {
  const r = L.filterCompanies(companies, { salaryMin: 1000, includeUnknown: true });
  const ids = r.map((x) => x.company.id);
  assert.ok(ids.includes("abeam"), "平均年収未確認のアビームは残る");
  assert.ok(!ids.includes("rakus"), "664.7万円のラクスは除外");
  assert.ok(ids.includes("nri"));
});

ok("キーワード・業界・ランクのハードフィルタ", () => {
  assert.ok(L.filterCompanies(companies, { keyword: "台湾", includeUnknown: true }).some((x) => x.company.id === "macnica"));
  const fin = L.filterCompanies(companies, { industries: ["金融"], includeUnknown: true });
  assert.ok(fin.length >= 4 && fin.every((x) => x.company.industry === "金融"));
  const s = L.filterCompanies(companies, { ranks: ["S"], includeUnknown: true });
  assert.ok(s.every((x) => x.company.rank === "S"));
});

ok("資格ピックアップ: TOCFL/簿記/基本情報/営業経験", () => {
  const tocfl = L.qualificationPickup(companies, "tocfl");
  assert.strictEqual(tocfl[0].strength, 3);
  assert.ok(tocfl.some((x) => x.company.id === "macnica" && x.evidence === "note"));
  assert.ok(tocfl.every((x) => x.reason && x.evidence));
  const bk = L.qualificationPickup(companies, "bookkeeping");
  assert.ok(bk.some((x) => x.company.id === "freee" && x.strength === 3));
  const fe = L.qualificationPickup(companies, "fe");
  assert.ok(fe.length >= 8);
  const sales = L.qualificationPickup(companies, "sales");
  assert.ok(sales.some((x) => x.company.id === "kddi" && x.strength === 3));
  const gpa = L.qualificationPickup(companies, "gpa");
  assert.ok(gpa.length >= 3 && gpa.every((x) => x.reason.includes("公式") || x.reason.includes("未確認")));
});

ok("TOEIC: 入口障壁と要確認を分け、低スコアで全社「活きそう」にしない", () => {
  const low = L.qualificationPickup(companies, "toeic", { toeicScore: 350 });
  const high = L.qualificationPickup(companies, "toeic", { toeicScore: 800 });
  assert.strictEqual(low.length, companies.length); // 全社に何らかの見立てを返す
  // 監査中2: 基準なし確認済みは「強く活きそう」ではなく「入口障壁が低い」
  const orixLow = low.find((x) => x.company.id === "orix");
  assert.ok(orixLow.label.includes("入口障壁が低い"), orixLow.label);
  assert.ok(!orixLow.label.includes("活きそう"));
  // 低スコア時、基準未確認22社は「要確認」で、理由文（不利になりうる）と矛盾しない
  const unknownLow = low.filter((x) => x.company.englishCat === "unknown");
  assert.ok(unknownLow.length >= 22);
  for (const x of unknownLow) {
    assert.ok(x.label.startsWith("要確認"), x.company.id + ": " + x.label);
    assert.ok(!x.label.includes("活きそう"), x.company.id);
    assert.ok(x.reason.includes("不利になりうる") && x.reason.includes("未確認"), x.company.id);
  }
  // 全社が同じラベルで並ばない
  assert.ok(new Set(low.map((x) => x.label)).size >= 3);
  const nriLow = low.find((x) => x.company.id === "nri");
  const nriHigh = high.find((x) => x.company.id === "nri");
  assert.ok(nriHigh.strength > nriLow.strength);
  assert.ok(nriHigh.label.includes("未確認") && nriHigh.reason.includes("未確認"), "公式基準未確認を明示");
  // 500点台も「活きそう」系にしない
  const mid = L.qualificationPickup(companies, "toeic", { toeicScore: 550 });
  assert.ok(mid.filter((x) => x.company.englishCat === "unknown").every((x) => x.label.startsWith("要確認")));
});

ok("根拠区分: 推定は inference（MRI GPA・freee/MF簿記）", () => {
  const byId = (id) => companies.find((c) => c.id === id);
  assert.strictEqual(byId("mri").qualLinks.gpa.evidence, "inference");
  assert.strictEqual(byId("freee").qualLinks.bookkeeping.evidence, "inference");
  assert.strictEqual(byId("moneyforward").qualLinks.bookkeeping.evidence, "inference");
});

ok("並び順: マッチ度同点時は情報カバー率の高い順", () => {
  const mk = (id, rank, matchRate, coverage) => ({
    company: { id, rank, salary: null }, evaluation: { matchRate, coverage },
  });
  const sorted = L.sortConditionResults([
    mk("thin100", "S", 100, 33), mk("solid100", "B", 100, 100), mk("mid", "S", 50, 100),
  ], "match");
  assert.deepStrictEqual(sorted.map((x) => x.company.id), ["solid100", "thin100", "mid"]);
  // 実データでも同点グループ内はカバー率降順
  const real = L.sortConditionResults(L.filterCompanies(companies, { ...L.HARUMA_PRESET }), "match");
  for (let i = 1; i < real.length; i++) {
    if (real[i].evaluation.matchRate === real[i - 1].evaluation.matchRate) {
      assert.ok(real[i - 1].evaluation.coverage >= real[i].evaluation.coverage);
    }
  }
});

ok("B→A書き出し: 共通仕様 schemaVersion 1 の形式", () => {
  const targets = companies.filter((c) => ["nri", "abeam"].includes(c.id));
  const payload = L.buildExportPayload(targets, { exportedAt: "2026-12-21", checkedAt: meta.confirmedAt });
  assert.strictEqual(payload.schemaVersion, 1);
  assert.strictEqual(payload.exportedAt, "2026-12-21");
  assert.strictEqual(payload.source, "company-match-finder");
  assert.strictEqual(payload.companies.length, 2);
  const nri = payload.companies.find((c) => c.id === "nri");
  assert.deepStrictEqual(Object.keys(nri),
    ["id", "name", "industry", "axes", "summary", "avgSalaryManYen", "salaryNote", "hq", "listed", "officialUrl", "sourceUrls", "checkedAt", "confidence", "employees", "avgAge", "avgTenureYears", "deadlines", "deepDive"]);
  assert.ok(nri.salaryNote.includes("2026年3月期有報・提出会社単体"), nri.salaryNote);
  assert.strictEqual(JSON.stringify(nri.axes), JSON.stringify(["ITコンサル・上流SIer"])); // vm経由配列のためJSON比較
  assert.strictEqual(nri.avgSalaryManYen, 1332.6);
  assert.strictEqual(nri.checkedAt, "2026-12-21");
  assert.strictEqual(nri.confidence, "shallow");
  // v0.6.1: 既存28社も本社・上場区分・公式URL・出典URLを整備済み
  assert.strictEqual(nri.hq, "東京都千代田区");
  assert.strictEqual(nri.listed, "東証プライム");
  assert.ok(/^https:\/\//.test(nri.officialUrl));
  assert.strictEqual(nri.sourceUrls.length, 1);
  assert.ok(nri.sourceUrls[0].startsWith("https://disclosure2dl.edinet-fsa.go.jp/searchdocument/pdf/"));
  // 平均年収未確認は null のまま
  const abeam = payload.companies.find((c) => c.id === "abeam");
  assert.strictEqual(abeam.avgSalaryManYen, null);
});

ok("B→A書き出し: 空・配列コピーで元データを壊さない", () => {
  const empty = L.buildExportPayload([], { exportedAt: "2026-12-21", checkedAt: meta.confirmedAt });
  assert.deepStrictEqual(empty.companies, []);
  const payload = L.buildExportPayload([companies[0]], { exportedAt: "2026-12-21", checkedAt: meta.confirmedAt });
  payload.companies[0].axes.push("改変");
  payload.companies[0].sourceUrls.push("https://example.invalid/");
  assert.ok(!companies[0].jobAxes.includes("改変"));
  assert.strictEqual(companies[0].sourceUrls.length, 1);
  assert.ok(!companies[0].sourceUrls.includes("https://example.invalid/"));
});

ok("収録450万円以上・初期表示700万円", () => {
  assert.strictEqual(L.COLLECTION_SALARY_MIN, 450);
  assert.strictEqual(L.INITIAL_SALARY_MIN, 700);
  const initial = L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true });
  assert.ok(initial.every((x) => x.company.salary == null || x.company.salary >= 700));
  const wide = L.filterCompanies(companies, { salaryMin: L.COLLECTION_SALARY_MIN, includeUnknown: true });
  assert.ok(wide.length >= initial.length);
  assert.strictEqual(L.countBelowSalary(companies, 700),
    companies.filter((c) => c.salary != null && c.salary < 700).length);
  // 平均年収未確認は初期表示でも落とさない（includeUnknown ON）
  assert.ok(initial.some((x) => x.company.id === "abeam"));
});

ok("パイロット追加企業: 公式出典・450万円以上・未評価", () => {
  const pilot = companies.filter((c) => c.rank === null);
  assert.strictEqual(pilot.length, 2172, "パイロット第1〜第24バッチ＋完全網羅第1〜第34回50社バッチ計2172社: " + pilot.length);
  for (const c of pilot) {
    assert.ok(c.salary >= 450, c.id + " salary=" + c.salary);
    assert.ok(c.salaryNote, c.id + " salaryNote");
    assert.ok(c.hq && c.listed && c.officialUrl, c.id + " hq/listed/officialUrl");
    assert.ok(Array.isArray(c.sourceUrls) && c.sourceUrls.length >= 1, c.id + " sourceUrls");
    assert.ok(c.sourceUrls.every((u) => /^https?:\/\//.test(u)), c.id + " sourceUrls http(s)");
    assert.strictEqual(c.rank, null, c.id + " ランクは推測で付けない");
    assert.deepStrictEqual(Object.keys(c.qualLinks || {}), [], c.id + " 資格リンクは推測で付けない");
  }
  // 新企業でもB→A書き出しが仕様どおり（salaryNote含む）
  const payload = L.buildExportPayload(pilot, { exportedAt: "2026-12-22", checkedAt: meta.confirmedAt });
  assert.strictEqual(payload.schemaVersion, 1);
  for (const e of payload.companies) {
    assert.ok(e.avgSalaryManYen >= 450 && e.salaryNote && e.hq && e.listed && e.officialUrl, e.id);
    assert.ok(["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27", "2026-12-28"].includes(e.checkedAt), e.id + " checkedAt=" + e.checkedAt);
    assert.strictEqual(e.confidence, "shallow", e.id);
    assert.ok(e.sourceUrls.length >= 1, e.id);
  }
});

ok("第2〜第14バッチ: 計300社・450〜700万円帯を重点追加・初期表示164社", () => {
  assert.strictEqual(companies.length, 2200);
  const batch2Ids = ["infomart", "mjs", "en-japan", "dip", "zigexn", "orico", "credit-saison",
    "sugimoto-shoji", "alsok", "ks-holdings", "marudai-foods", "jr-kyushu", "his", "systena",
    "crowdworks", "meiko-network", "yappli", "shimamura", "kato-sangyo", "marusan-securities"];
  const batch2 = companies.filter((c) => batch2Ids.includes(c.id));
  assert.strictEqual(batch2.length, 20);
  const band = batch2.filter((c) => c.salary >= 450 && c.salary < 700);
  assert.ok(band.length >= 15, "450〜700万円帯は15社以上: " + band.length);
  assert.strictEqual(band.length, 16);
  // 帯域分布（全220社）: 450〜700万円帯96社／700万円以上121社／未確認3社
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  // 初期表示（700万円以上＋未確認含む）124社、下限450万円で全220社
  const initial = L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true });
  assert.strictEqual(initial.length, 1047);
  assert.strictEqual(L.countBelowSalary(companies, 700), 1153);
  const wide = L.filterCompanies(companies, { salaryMin: L.COLLECTION_SALARY_MIN, includeUnknown: true });
  assert.strictEqual(wide.length, 2200);
  // 第2バッチもB→A書き出しが仕様どおり（salaryNote含む）
  const payload = L.buildExportPayload(batch2, { exportedAt: "2026-12-21", checkedAt: meta.confirmedAt });
  assert.strictEqual(payload.companies.length, 20);
  for (const e of payload.companies) {
    assert.ok(e.avgSalaryManYen >= 450 && e.salaryNote && e.hq && e.listed && e.officialUrl, e.id);
    assert.ok(/^https:\/\//.test(e.officialUrl), e.id + " officialUrlはhttps");
    assert.ok(["2026-12-21", "2026-12-24"].includes(e.checkedAt), e.id + " checkedAt=" + e.checkedAt);
  }
  // 前回監査の低指摘: 公式URLのhttps化・MUFG salaryNote補記
  const byId = (id) => companies.find((c) => c.id === id);
  assert.ok(byId("mizuho-fg").officialUrl.startsWith("https://"));
  assert.ok(byId("ms-ad-hd").officialUrl.startsWith("https://"));
  assert.ok(byId("mufg").salaryNote.includes("出向者"), "MUFG salaryNoteに算出対象の詳細");
});

ok("第3バッチ: 20社追加・450〜700万円帯12社・出典はEDINET原文PDF・未評価", () => {
  const batch3Ids = ["sms", "toho-holdings", "arata", "hamakyorex", "kyoritsu-maintenance",
    "yamazaki-baking", "vector", "focus-systems", "tochigi-bank", "shimane-bank", "kanachu",
    "starflyer", "otsuka-shokai", "fuyo-lease", "shimadzu", "kepco", "hakuhodo-dy-holdings",
    "obayashi", "mitsui-fudosan", "daiichi-life-group"];
  const batch3 = companies.filter((c) => batch3Ids.includes(c.id));
  assert.strictEqual(batch3.length, 20);
  assert.strictEqual(batch3.filter((c) => c.salary >= 450 && c.salary < 700).length, 12);
  assert.strictEqual(batch3.filter((c) => c.salary >= 700).length, 8);
  for (const c of batch3) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id + " officialUrlはhttps");
    // 出典1件目はEDINET原文PDF直リンク。注記対応の公式出典は2件目以降に併記可（v0.8.1）
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]),
      c.id + " 出典1件目はEDINET原文PDF直リンク: " + c.sourceUrls);
    assert.ok(c.sourceUrls.every((u) => /^https:\/\//.test(u)), c.id + " 出典は全てhttps");
    assert.strictEqual(c.rank, null, c.id);
    assert.deepStrictEqual(Object.keys(c.qualLinks || {}), [], c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id + " scores未評価");
    assert.ok(["2026-12-21", "2026-12-24"].includes(c.checkedAt), c.id + " checkedAt=" + c.checkedAt);
  }
  // 新規軸「建設・不動産」はプリセットに含まれず、既存プリセット結果の軸条件を変えない
  assert.ok(!L.HARUMA_PRESET.jobAxes.includes("建設・不動産"));
  const payload = L.buildExportPayload(batch3, { exportedAt: "2026-12-21", checkedAt: meta.confirmedAt });
  assert.strictEqual(payload.companies.length, 20);
  for (const e of payload.companies) {
    assert.ok(e.avgSalaryManYen >= 450 && e.salaryNote && e.hq && e.listed && e.officialUrl, e.id);
    assert.ok(["2026-12-21", "2026-12-24"].includes(e.checkedAt), e.id + " checkedAt=" + e.checkedAt);
  }
});

ok("第4バッチ: 12社追加で100社到達・450〜700万円帯6社・出典はEDINET原文PDF・未評価", () => {
  const batch4Ids = ["kohnan-shoji", "mos-food-services", "transcosmos", "charm-care",
    "waseda-academy", "sakai-moving", "keio", "shionogi", "shin-etsu-chemical",
    "tokyo-gas", "kajima", "tkc"];
  const batch4 = companies.filter((c) => batch4Ids.includes(c.id));
  assert.strictEqual(batch4.length, 12);
  assert.strictEqual(batch4.filter((c) => c.salary >= 450 && c.salary < 700).length, 6);
  assert.strictEqual(batch4.filter((c) => c.salary >= 700).length, 6);
  for (const c of batch4) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id + " officialUrlはhttps");
    // 出典1件目はEDINET原文PDF直リンク。注記対応の公式出典は2件目以降に併記可（v0.8.1）
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]),
      c.id + " 出典1件目はEDINET原文PDF直リンク: " + c.sourceUrls);
    assert.ok(c.sourceUrls.every((u) => /^https:\/\//.test(u)), c.id + " 出典は全てhttps");
    assert.strictEqual(c.rank, null, c.id);
    assert.deepStrictEqual(Object.keys(c.qualLinks || {}), [], c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id + " scores未評価");
    assert.ok(["2026-12-21", "2026-12-24"].includes(c.checkedAt), c.id + " checkedAt=" + c.checkedAt);
  }
  const payload = L.buildExportPayload(batch4, { exportedAt: "2026-12-21", checkedAt: meta.confirmedAt });
  assert.strictEqual(payload.companies.length, 12);
  for (const e of payload.companies) {
    assert.ok(e.avgSalaryManYen >= 450 && e.salaryNote && e.hq && e.listed && e.officialUrl, e.id);
    assert.ok(["2026-12-21", "2026-12-24"].includes(e.checkedAt), e.id + " checkedAt=" + e.checkedAt);
  }
});

ok("v0.6.1: 既存28社の出典URL・本社・上場区分・公式URL整備と低指摘対応", () => {
  const legacyIds = ["nri", "nttdata", "kddi", "orix", "nomura", "nssol", "dbj", "sojitz", "scsk",
    "tokyocentury", "mri", "docomo", "abeam", "sigmaxyz", "sansan", "recruit", "accenture",
    "baycurrent", "ibm", "freee", "macnica", "cybozu", "itochu", "disco", "keyence",
    "moneyforward", "rakus", "cyberagent"];
  const legacy = companies.filter((c) => legacyIds.includes(c.id));
  assert.strictEqual(legacy.length, 28);
  for (const c of legacy) {
    assert.ok(c.hq && c.listed && c.officialUrl && c.salaryNote, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id + " officialUrlはhttps");
    assert.ok(Array.isArray(c.sourceUrls) && c.sourceUrls.length >= 1, c.id + " sourceUrls");
    assert.ok(c.sourceUrls.every((u) => /^https:\/\//.test(u)), c.id + " sourceUrls https");
    assert.ok(!c.sourceUrls.some((u) => u.includes("WZEK0040") || u.includes("workers.dev")), c.id + " 非公式/ビューアURLなし");
    assert.ok(["2026-12-21", "2026-12-24"].includes(c.checkedAt), c.id + " checkedAt=" + c.checkedAt);
  }
  // 全220社で出典URLが空の企業はない
  assert.strictEqual(companies.filter((c) => !c.sourceUrls.length).length, 0);
  // 平均年収未確認3社はnull維持・出典は会社概要である旨を明記
  const byId = (id) => companies.find((c) => c.id === id);
  for (const id of ["abeam", "accenture", "ibm"]) {
    assert.strictEqual(byId(id).salary, null, id);
    assert.ok(byId(id).salaryNote.includes("年収の根拠ではない"), id);
  }
  // 差異・年度違いの明記
  assert.ok(byId("docomo").salaryNote.includes("921.2万円"), "ドコモ原文値");
  assert.ok(byId("mri").salaryNote.includes("1,217.0万円"), "MRI新年度値");
  assert.ok(byId("cyberagent").salaryNote.includes("916.4万円"), "サイバーエージェント新年度値");
  assert.strictEqual(byId("scsk").listed.includes("上場廃止"), true, "SCSK上場廃止を反映");
  // 前回監査の低指摘3件
  assert.ok(byId("tokyo-gas").salaryNote.includes("管理職の地位にある者を算定対象に含まない"));
  assert.ok(byId("transcosmos").salaryNote.includes("無期労働契約従業員を除いて"));
  assert.strictEqual(byId("shionogi").hq, "大阪府大阪市北区");
  assert.ok(byId("shionogi").locationLabel.includes("登記上の本店は大阪府大阪市中央区"));
  assert.strictEqual(byId("kohnan-shoji").hq, "大阪府大阪市淀川区");
  assert.ok(byId("kohnan-shoji").locationLabel.includes("登記上の本店は大阪府堺市西区"));
  assert.ok(byId("tkc").locationLabel.includes("東京本社は東京都新宿区"));
  // 帯域分布・初期表示（第10バッチ追加後の現在値）
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  // 既存28社のB→A書き出し（sourceUrls含む）
  const payload = L.buildExportPayload(legacy, { exportedAt: "2026-12-21", checkedAt: meta.confirmedAt });
  assert.strictEqual(payload.companies.length, 28);
  for (const e of payload.companies) {
    assert.ok(e.hq && e.listed && e.officialUrl && e.salaryNote, e.id);
    assert.ok(e.sourceUrls.length >= 1, e.id);
    assert.ok(["2026-12-21", "2026-12-24"].includes(e.checkedAt), e.id + " checkedAt=" + e.checkedAt);
  }
  assert.strictEqual(meta.changelog[0].version, meta.dataVersion, "バージョン整合");
});


ok("v0.6.2: 監査指摘修正（NTTデータ原文照合・注記中新値の出典追加）", () => {
  const byId = (id) => companies.find((c) => c.id === id);
  // 企業数値は不変
  assert.strictEqual(byId("nttdata").salary, 898.9);
  assert.strictEqual(byId("docomo").salary, 921.2);
  assert.strictEqual(byId("mri").salary, 1217.0);
  assert.strictEqual(byId("cyberagent").salary, 916.4);
  // NTTデータ: 公式掲載ページ＋発行プレスリリース転載、未確認事項を注記に明記
  assert.strictEqual(byId("nttdata").sourceUrls.length, 2);
  assert.ok(byId("nttdata").sourceUrls[0].includes("nttdata.com/global/ja/about-us/sustainability/report/"));
  assert.ok(byId("nttdata").sourceUrls[1].includes("IMNEWS1=6180381"));
  assert.ok(byId("nttdata").salaryNote.includes("8,989,000円＝898.9万円"));
  assert.ok(byId("nttdata").salaryNote.includes("原文照合済み"));
  assert.ok(byId("nttdata").salaryNote.includes("直リンクは未取得"));
  assert.ok(byId("nttdata").salaryNote.includes("開通は確認環境では未確認"));
  // 注記中の新値に対応する出典URL（複数URL・配列形式維持）
  assert.ok(byId("docomo").sourceUrls.some((u) => u.includes("csr2026w_007.pdf")), "ドコモ2026年版PDF");
  assert.ok(byId("docomo").salaryNote.includes("9,212千円"));
  assert.ok(byId("mri").sourceUrls.some((u) => u.includes("S100ZNAP.pdf")), "MRI 2026年9月期EDINET");
  assert.ok(byId("cyberagent").sourceUrls.some((u) => u.includes("S100ZP41.pdf")), "CA 2026年9月期EDINET");
  for (const id of ["nttdata", "docomo", "mri", "cyberagent"]) {
    // ドコモはリンク切れの2025年版出典を外し2026年版のみ（v0.32.1）
    assert.strictEqual(byId(id).sourceUrls.length, id === "docomo" ? 1 : 2, id);
    assert.ok(byId(id).sourceUrls.every((u) => /^https:\/\//.test(u)), id);
  }
  // 帯域分布・初期表示（第10バッチ追加後の現在値）
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(companies.filter((c) => c.salary != null && c.salary < 450).length, 0);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: 450, includeUnknown: true }).length, 2200);
  // B→A書き出しで複数sourceUrlsがそのまま渡る
  const payload = L.buildExportPayload([byId("nttdata"), byId("docomo"), byId("mri"), byId("cyberagent")],
    { exportedAt: "2026-12-21", checkedAt: meta.confirmedAt });
  for (const e of payload.companies) assert.strictEqual(e.sourceUrls.length, e.id === "docomo" ? 1 : 2, e.id);
  assert.strictEqual(meta.changelog[0].version, meta.dataVersion, "バージョン整合");
  assert.strictEqual(meta.changelog[58].version, "0.16.1");
  assert.strictEqual(meta.changelog[59].version, "0.16.0");
});

ok("第5バッチ: 20社追加で120社・450〜700万円帯10社・出典はEDINET原文PDF・未評価・新規軸メーカー", () => {
  const batch5Ids = ["life-corp", "cosmos-pharmaceutical", "sundrug", "ohsho-food-service",
    "iseki", "aoyama-shoji", "fujiya", "gnavi", "nojima", "monogatari-corp",
    "tobu-railway", "yamaguchi-fg", "toyota-motor", "hitachi", "nintendo",
    "mitsui-osk-lines", "nippon-steel", "takeda-pharmaceutical", "resona-holdings", "nec"];
  const batch5 = companies.filter((c) => batch5Ids.includes(c.id));
  assert.strictEqual(batch5.length, 20);
  assert.strictEqual(batch5.filter((c) => c.salary >= 450 && c.salary < 700).length, 10);
  assert.strictEqual(batch5.filter((c) => c.salary >= 700).length, 10);
  for (const c of batch5) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id + " officialUrlはhttps");
    // 出典1件目はEDINET原文PDF直リンク。注記対応の公式出典は2件目以降に併記可（v0.8.1）
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]),
      c.id + " 出典1件目はEDINET原文PDF直リンク: " + c.sourceUrls);
    assert.ok(c.sourceUrls.every((u) => /^https:\/\//.test(u)), c.id + " 出典は全てhttps");
    assert.strictEqual(c.rank, null, c.id);
    assert.deepStrictEqual(Object.keys(c.qualLinks || {}), [], c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id + " scores未評価");
    assert.ok(["2026-12-21", "2026-12-24"].includes(c.checkedAt), c.id + " checkedAt=" + c.checkedAt);
    assert.deepStrictEqual([...c.unconfirmed],
      ["勤務地・配属", "転勤・海外駐在", "残業", "英語要件", "裁量・成長環境", "29卒要項"], c.id);
  }
  // 新規軸「メーカー」はプリセットに含まれない。プリセット軸を持つ追加は金融2社＋NECのみ（意図的）
  assert.ok(!L.HARUMA_PRESET.jobAxes.includes("メーカー"));
  const presetAxis = batch5.filter((c) =>
    c.jobAxes.some((a) => L.HARUMA_PRESET.jobAxes.includes(a))).map((c) => c.id).sort();
  assert.strictEqual(JSON.stringify(presetAxis), JSON.stringify(["nec", "resona-holdings", "yamaguchi-fg"])); // vm経由配列のためJSON比較
  // 持株会社は最大人員会社の参考値をsalaryNoteに併記
  const byId = (id) => companies.find((c) => c.id === id);
  assert.ok(byId("yamaguchi-fg").salaryNote.includes("山口銀行") &&
    byId("yamaguchi-fg").salaryNote.includes("653.9万円"));
  assert.ok(byId("resona-holdings").salaryNote.includes("りそな銀行") &&
    byId("resona-holdings").salaryNote.includes("741.3万円"));
  // 実務拠点と登記上本店の区別
  assert.ok(byId("nojima").locationLabel.includes("登記上の本店は神奈川県相模原市中央区"));
  assert.ok(byId("takeda-pharmaceutical").locationLabel.includes("登記上の本店は大阪府大阪市中央区"));
  assert.ok(byId("iseki").locationLabel.includes("登記上の本店は愛媛県松山市"));
  // B→A書き出し（salaryNote含む）
  const payload = L.buildExportPayload(batch5, { exportedAt: "2026-12-21", checkedAt: meta.confirmedAt });
  assert.strictEqual(payload.companies.length, 20);
  for (const e of payload.companies) {
    assert.ok(e.avgSalaryManYen >= 450 && e.salaryNote && e.hq && e.listed && e.officialUrl, e.id);
    assert.ok(["2026-12-21", "2026-12-24"].includes(e.checkedAt), e.id + " checkedAt=" + e.checkedAt);
    assert.strictEqual(e.confidence, "shallow", e.id);
  }
});

ok("第6バッチ: 20社追加で140社・450〜700万円帯10社・出典はEDINET原文PDF・未評価", () => {
  const batch6Ids = ["kusuri-aoki-holdings", "will-group", "bic-camera", "arclands", "litalico",
    "ibj", "secom", "joshin", "hiday-hidaka", "izumi",
    "senko-group-holdings", "jr-east", "mitsubishi-estate", "taisei", "sony-group",
    "kao", "ajinomoto", "fujitsu", "eneos-holdings", "bandai-namco-holdings"];
  const batch6 = companies.filter((c) => batch6Ids.includes(c.id));
  assert.strictEqual(batch6.length, 20);
  assert.strictEqual(batch6.filter((c) => c.salary >= 450 && c.salary < 700).length, 10);
  assert.strictEqual(batch6.filter((c) => c.salary >= 700).length, 10);
  for (const c of batch6) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id + " officialUrlはhttps");
    // 出典1件目はEDINET原文PDF直リンク。注記対応の公式出典は2件目以降に併記可（v0.8.1）
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]),
      c.id + " 出典1件目はEDINET原文PDF直リンク: " + c.sourceUrls);
    assert.ok(c.sourceUrls.every((u) => /^https:\/\//.test(u)), c.id + " 出典は全てhttps");
    assert.strictEqual(c.rank, null, c.id);
    assert.deepStrictEqual(Object.keys(c.qualLinks || {}), [], c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id + " scores未評価");
    assert.ok(["2026-12-21", "2026-12-24"].includes(c.checkedAt), c.id + " checkedAt=" + c.checkedAt);
    assert.deepStrictEqual([...c.unconfirmed],
      ["勤務地・配属", "転勤・海外駐在", "残業", "英語要件", "裁量・成長環境", "29卒要項"], c.id);
  }
  // プリセット軸を持つ追加は法人営業2社＋富士通のみ（意図的）。新規軸の追加なし
  const presetAxis = batch6.filter((c) =>
    c.jobAxes.some((a) => L.HARUMA_PRESET.jobAxes.includes(a))).map((c) => c.id).sort();
  assert.strictEqual(JSON.stringify(presetAxis), JSON.stringify(["fujitsu", "secom", "will-group"]));
  // 持株会社は最大人員会社の参考値をsalaryNoteに併記
  const byId = (id) => companies.find((c) => c.id === id);
  assert.ok(byId("will-group").salaryNote.includes("ウィルオブ・ワーク") &&
    byId("will-group").salaryNote.includes("398.7万円"));
  assert.ok(byId("senko-group-holdings").salaryNote.includes("センコー株式会社") &&
    byId("senko-group-holdings").salaryNote.includes("561.9万円"));
  assert.ok(byId("bandai-namco-holdings").salaryNote.includes("バンダイナムコスタジオ") &&
    byId("bandai-namco-holdings").salaryNote.includes("969.8万円"));
  assert.ok(byId("eneos-holdings").salaryNote.includes("1,005.0万円"));
  // 算出対象の特殊性・実務拠点と登記上本店の区別
  assert.ok(byId("arclands").salaryNote.includes("ナショナル社員（総合職）"));
  assert.ok(byId("mitsubishi-estate").salaryNote.includes("正社員（社外への出向者を含む）に変更"));
  assert.ok(byId("bic-camera").locationLabel.includes("登記上の本店は高田三丁目"));
  assert.ok(byId("kusuri-aoki-holdings").locationLabel.includes("登記上の本店は石川県白山市松本町"));
  assert.strictEqual(byId("kusuri-aoki-holdings").listed, "東証スタンダード");
  // B→A書き出し（salaryNote含む）
  const payload = L.buildExportPayload(batch6, { exportedAt: "2026-12-21", checkedAt: meta.confirmedAt });
  assert.strictEqual(payload.companies.length, 20);
  for (const e of payload.companies) {
    assert.ok(e.avgSalaryManYen >= 450 && e.salaryNote && e.hq && e.listed && e.officialUrl, e.id);
    assert.ok(["2026-12-21", "2026-12-24"].includes(e.checkedAt), e.id + " checkedAt=" + e.checkedAt);
    assert.strictEqual(e.confidence, "shallow", e.id);
  }
});

ok("v0.8.1: 監査指摘修正（ENEOS商号変更・味の素本社移転の出典URL追加）", () => {
  const byId = (id) => companies.find((c) => c.id === id);
  // 企業数値は不変
  assert.strictEqual(byId("eneos-holdings").salary, 1137.7);
  assert.strictEqual(byId("ajinomoto").salary, 1061.3);
  // 注記に対応する出典URLが2件目として追加されている
  assert.strictEqual(byId("eneos-holdings").sourceUrls.length, 2);
  assert.ok(byId("eneos-holdings").sourceUrls[1].includes("release.tdnet.info/inbs/140120261218599121.pdf"));
  assert.ok(byId("eneos-holdings").salaryNote.includes("株主総会承認が条件"));
  assert.strictEqual(byId("ajinomoto").sourceUrls.length, 2);
  assert.ok(byId("ajinomoto").sourceUrls[1].includes("news.ajinomoto.co.jp/2026/06/2026_07_01.pdf"));
  assert.ok(byId("ajinomoto").locationLabel.includes("京橋一丁目7番1号"));
  // 帯域分布・初期表示は不変
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: 450, includeUnknown: true }).length, 2200);
  // B→A書き出しで複数sourceUrlsがそのまま渡る
  const payload = L.buildExportPayload([byId("eneos-holdings"), byId("ajinomoto")],
    { exportedAt: "2026-12-21", checkedAt: meta.confirmedAt });
  for (const e of payload.companies) assert.strictEqual(e.sourceUrls.length, e.id === "docomo" ? 1 : 2, e.id);
  assert.ok(meta.dataVersion && meta.changelog[0].version === meta.dataVersion, "バージョン整合");
  assert.strictEqual(meta.changelog[58].version, "0.16.1");
});

ok("第7バッチ: 20社追加で160社・450〜700万円帯10社・出典はEDINET原文PDF・未評価", () => {
  const batch7Ids = ["yamada-holdings", "colowide", "fujita-kanko", "resorttrust", "kurasushi",
    "belc", "fukuyama-transporting", "koike-ya", "daio-paper", "jast",
    "nomura-holdings", "fukuoka-fg", "td-holdings", "biprogy", "obc",
    "ana-holdings", "nyk-line", "chubu-electric-power", "komatsu", "toho"];
  const batch7 = companies.filter((c) => batch7Ids.includes(c.id));
  assert.strictEqual(batch7.length, 20);
  assert.strictEqual(batch7.filter((c) => c.salary >= 450 && c.salary < 700).length, 10);
  assert.strictEqual(batch7.filter((c) => c.salary >= 700).length, 10);
  for (const c of batch7) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id + " officialUrlはhttps");
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]),
      c.id + " 出典1件目はEDINET原文PDF直リンク: " + c.sourceUrls);
    assert.ok(c.sourceUrls.every((u) => /^https:\/\//.test(u)), c.id + " 出典は全てhttps");
    assert.strictEqual(c.rank, null, c.id);
    assert.deepStrictEqual(Object.keys(c.qualLinks || {}), [], c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id + " scores未評価");
    assert.ok(["2026-12-21", "2026-12-24"].includes(c.checkedAt), c.id + " checkedAt=" + c.checkedAt);
    assert.deepStrictEqual([...c.unconfirmed],
      ["勤務地・配属", "転勤・海外駐在", "残業", "英語要件", "裁量・成長環境", "29卒要項"], c.id);
  }
  // プリセット軸を持つ追加は本命軸6社のみ（意図的）。新規軸の追加なし
  const presetAxis = batch7.filter((c) =>
    c.jobAxes.some((a) => L.HARUMA_PRESET.jobAxes.includes(a))).map((c) => c.id).sort();
  assert.strictEqual(JSON.stringify(presetAxis),
    JSON.stringify(["biprogy", "fukuoka-fg", "jast", "nomura-holdings", "obc", "td-holdings"]));
  // 持株会社は最大人員会社の参考値をsalaryNoteに併記
  const byId = (id) => companies.find((c) => c.id === id);
  assert.ok(byId("yamada-holdings").salaryNote.includes("ヤマダデンキ") &&
    byId("yamada-holdings").salaryNote.includes("476.0万円"));
  assert.ok(byId("colowide").salaryNote.includes("レインズインターナショナル") &&
    byId("colowide").salaryNote.includes("510.1万円"));
  assert.ok(byId("nomura-holdings").salaryNote.includes("野村證券") &&
    byId("nomura-holdings").salaryNote.includes("1,325.3万円"));
  assert.ok(byId("fukuoka-fg").salaryNote.includes("福岡銀行") &&
    byId("fukuoka-fg").salaryNote.includes("774.7万円"));
  assert.ok(byId("ana-holdings").salaryNote.includes("全日本空輸") &&
    byId("ana-holdings").salaryNote.includes("1,172.1万円"));
  // 本社体制など有報以外の事実を注記した企業は公式出典URLを併記
  for (const id of ["fukuyama-transporting", "koike-ya", "daio-paper", "jast"]) {
    assert.strictEqual(byId(id).sourceUrls.length, 2, id + " 公式出典併記");
  }
  assert.ok(byId("kurasushi").locationLabel.includes("登記上の本店は大阪府堺市中区"));
  assert.ok(byId("daio-paper").locationLabel.includes("登記上の本店は愛媛県四国中央市三島紙屋町"));
  assert.ok(byId("nomura-holdings").locationLabel.includes("登記上本店は日本橋"));
  assert.strictEqual(byId("koike-ya").listed, "東証スタンダード");
  // B→A書き出し（salaryNote含む）
  const payload = L.buildExportPayload(batch7, { exportedAt: "2026-12-21", checkedAt: meta.confirmedAt });
  assert.strictEqual(payload.companies.length, 20);
  for (const e of payload.companies) {
    assert.ok(e.avgSalaryManYen >= 450 && e.salaryNote && e.hq && e.listed && e.officialUrl, e.id);
    assert.ok(["2026-12-21", "2026-12-24"].includes(e.checkedAt), e.id + " checkedAt=" + e.checkedAt);
    assert.strictEqual(e.confidence, "shallow", e.id);
  }
});


ok("第8バッチ: 20社追加で180社・450〜700万円帯10社・全国バランス・薄い軸補強・出典はEDINET原文PDF・未評価", () => {
  const batch8Ids = ["anabuki-kosan", "fuji-jutaku", "the-fuji", "world-holdings", "ministop",
    "ryukyu-bank", "tsukuba-bank", "tottori-bank", "komatsu-matere", "starzen",
    "jgc-holdings", "chiyoda-corp", "asia-air-survey", "shimizu-corp", "daiwa-house",
    "funai-soken-holdings", "aeon", "fanuc", "capcom", "murata-manufacturing"];
  const batch8 = companies.filter((c) => batch8Ids.includes(c.id));
  assert.strictEqual(batch8.length, 20);
  assert.strictEqual(batch8.filter((c) => c.salary >= 450 && c.salary < 700).length, 10);
  assert.strictEqual(batch8.filter((c) => c.salary >= 700).length, 10);
  for (const c of batch8) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id + " officialUrlはhttps");
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]),
      c.id + " 出典1件目はEDINET原文PDF直リンク: " + c.sourceUrls);
    assert.ok(c.sourceUrls.every((u) => /^https:\/\//.test(u)), c.id + " 出典は全てhttps");
    assert.strictEqual(c.rank, null, c.id);
    assert.deepStrictEqual(Object.keys(c.qualLinks || {}), [], c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id + " scores未評価");
    assert.ok(["2026-12-21", "2026-12-24"].includes(c.checkedAt), c.id + " checkedAt=" + c.checkedAt);
    assert.deepStrictEqual([...c.unconfirmed],
      ["勤務地・配属", "転勤・海外駐在", "残業", "英語要件", "裁量・成長環境", "29卒要項"], c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id + " 本社≠勤務地を明示");
  }
  // 薄い軸の補強: 建設・不動産6社、コンサル2社（合計8社）。新規軸の追加なし
  const byId = (id) => companies.find((c) => c.id === id);
  assert.strictEqual(batch8.filter((c) => c.jobAxes.includes("建設・不動産")).length, 6);
  assert.strictEqual(batch8.filter((c) => c.jobAxes.includes("コンサル")).length, 2);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("建設・不動産")).length, 179); // 第9・第10・第11・第12バッチで増加
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("コンサル")).length, 33); // 第9・第10・第12バッチで増加
  // 全国バランス: 神奈川本社（実務拠点）はノルマではなく結果として3社、東京都は3社のみ
  assert.strictEqual(batch8.filter((c) => c.hq.startsWith("神奈川県")).length, 3);
  assert.strictEqual(batch8.filter((c) => c.hq.startsWith("東京都")).length, 3);
  assert.strictEqual(batch8.filter((c) => c.hq.startsWith("大阪府")).length, 3);
  // プリセット軸を持つ追加は7社のみ（意図的）
  const presetAxis = batch8.filter((c) =>
    c.jobAxes.some((a) => L.HARUMA_PRESET.jobAxes.includes(a))).map((c) => c.id).sort();
  assert.strictEqual(JSON.stringify(presetAxis),
    JSON.stringify(["asia-air-survey", "funai-soken-holdings", "ryukyu-bank", "starzen",
      "tottori-bank", "tsukuba-bank", "world-holdings"]));
  // 持株会社は最大人員会社の参考値、または記載なしである旨を明記
  assert.ok(byId("jgc-holdings").salaryNote.includes("日揮グローバル") &&
    byId("jgc-holdings").salaryNote.includes("1,049.5万円"));
  for (const id of ["world-holdings", "funai-soken-holdings", "aeon"]) {
    assert.ok(byId(id).salaryNote.includes("最大人員会社の平均年間給与の記載は有報になし"), id);
    assert.ok(byId(id).salaryNote.includes("持株会社単体"), id);
  }
  // 実務拠点と登記上本店の区別
  assert.ok(byId("the-fuji").locationLabel.includes("登記上の本店は愛媛県松山市"));
  assert.ok(byId("world-holdings").locationLabel.includes("登記上の本店は福岡県北九州市小倉北区"));
  assert.ok(byId("tsukuba-bank").locationLabel.includes("登記上の本店は茨城県土浦市"));
  assert.ok(byId("asia-air-survey").locationLabel.includes("登記上の本店は東京都新宿区"));
  assert.ok(byId("daiwa-house").locationLabel.includes("東京本社は東京都千代田区"));
  assert.ok(byId("funai-soken-holdings").locationLabel.includes("大阪本社は大阪府大阪市北区"));
  assert.strictEqual(byId("anabuki-kosan").listed, "東証スタンダード");
  assert.strictEqual(byId("ryukyu-bank").listed, "東証プライム・福岡証券取引所");
  // B→A書き出し（salaryNote含む）
  const payload = L.buildExportPayload(batch8, { exportedAt: "2026-12-21", checkedAt: meta.confirmedAt });
  assert.strictEqual(payload.companies.length, 20);
  for (const e of payload.companies) {
    assert.ok(e.avgSalaryManYen >= 450 && e.salaryNote && e.hq && e.listed && e.officialUrl, e.id);
    assert.ok(["2026-12-21", "2026-12-24"].includes(e.checkedAt), e.id + " checkedAt=" + e.checkedAt);
    assert.strictEqual(e.confidence, "shallow", e.id);
    assert.ok(e.sourceUrls[0].startsWith("https://disclosure2dl.edinet-fsa.go.jp/searchdocument/pdf/"), e.id);
  }
  assert.ok(meta.dataVersion && meta.changelog[0].version === meta.dataVersion, "バージョン整合");
  assert.strictEqual(meta.changelog[58].version, "0.16.1");
});


ok("第9バッチ: 20社追加で200社・450〜700万円帯10社・全国バランス・薄い軸補強・出典はEDINET原文PDF・未評価", () => {
  const batch9Ids = ["link-and-motivation", "spiderplus", "terrasky", "userlocal", "gunze",
    "nishitetsu", "meitetsu", "kameda-seika", "daiei-environment", "konoike-transport",
    "toyota-tsusho", "kanematsu", "dream-incubator", "strike-group", "wingarc1st",
    "sekisui-house", "jal", "osaka-gas", "kubota", "tokyo-electron"];
  const batch9 = companies.filter((c) => batch9Ids.includes(c.id));
  assert.strictEqual(batch9.length, 20);
  assert.strictEqual(batch9.filter((c) => c.salary >= 450 && c.salary < 700).length, 10);
  assert.strictEqual(batch9.filter((c) => c.salary >= 700).length, 10);
  for (const c of batch9) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id + " officialUrlはhttps");
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]),
      c.id + " 出典1件目はEDINET原文PDF直リンク: " + c.sourceUrls);
    assert.ok(c.sourceUrls.every((u) => /^https:\/\//.test(u)), c.id + " 出典は全てhttps");
    assert.strictEqual(c.rank, null, c.id);
    assert.deepStrictEqual(Object.keys(c.qualLinks || {}), [], c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id + " scores未評価");
    assert.ok(["2026-12-21", "2026-12-24"].includes(c.checkedAt), c.id + " checkedAt=" + c.checkedAt);
    assert.deepStrictEqual([...c.unconfirmed],
      ["勤務地・配属", "転勤・海外駐在", "残業", "英語要件", "裁量・成長環境", "29卒要項"], c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id + " 本社≠勤務地を明示");
  }
  // 薄い軸の補強: コンサル3社、総合商社2社、SaaS4社、建設・不動産1社。新規軸の追加なし
  const byId = (id) => companies.find((c) => c.id === id);
  assert.strictEqual(batch9.filter((c) => c.jobAxes.includes("コンサル")).length, 3);
  assert.strictEqual(batch9.filter((c) => c.jobAxes.includes("総合商社")).length, 2);
  assert.strictEqual(batch9.filter((c) => c.jobAxes.includes("SaaS")).length, 4);
  assert.strictEqual(batch9.filter((c) => c.jobAxes.includes("建設・不動産")).length, 1);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("コンサル")).length, 33);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("総合商社")).length, 8);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("SaaS")).length, 71);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("建設・不動産")).length, 179);
  // 全国バランス: 追加20社の本社は東京10社・大阪5社・愛知2社・福岡/新潟/兵庫各1社。
  // SaaS・コンサルが東京に集まるため東京が半数だが、全220社では東京133社で比率は下がる
  assert.strictEqual(batch9.filter((c) => c.hq.startsWith("東京都")).length, 10);
  assert.strictEqual(batch9.filter((c) => c.hq.startsWith("大阪府")).length, 5);
  assert.strictEqual(batch9.filter((c) => c.hq.startsWith("愛知県")).length, 2);
  assert.strictEqual(companies.filter((c) => c.hq && c.hq.startsWith("東京都")).length, 902);
  // プリセット軸を持つ追加は4社のみ（意図的）
  const presetAxis = batch9.filter((c) =>
    c.jobAxes.some((a) => L.HARUMA_PRESET.jobAxes.includes(a))).map((c) => c.id).sort();
  assert.strictEqual(JSON.stringify(presetAxis),
    JSON.stringify(["dream-incubator", "link-and-motivation", "strike-group", "terrasky"]));
  // 持株会社は最大人員会社の参考値、または記載なしである旨を明記
  assert.ok(byId("strike-group").salaryNote.includes("株式会社ストライク") &&
    byId("strike-group").salaryNote.includes("1,790.5万円"));
  assert.ok(byId("strike-group").salaryNote.includes("持株会社"));
  for (const id of ["osaka-gas", "tokyo-electron"]) {
    assert.ok(byId(id).salaryNote.includes("最大人員会社の平均年間給与の記載は有報になし"), id);
  }
  // 実務拠点と登記上本店・二本社制の区別
  assert.ok(byId("gunze").locationLabel.includes("登記上の本店は京都府綾部市"));
  assert.ok(byId("meitetsu").locationLabel.includes("登記上の本店は名古屋市中村区名駅一丁目"));
  assert.ok(byId("daiei-environment").locationLabel.includes("登記上の本店は大阪府和泉市"));
  assert.ok(byId("kanematsu").locationLabel.includes("登記上の本店は兵庫県神戸市中央区"));
  assert.ok(byId("konoike-transport").locationLabel.includes("東京本社は東京都中央区"));
  assert.ok(byId("toyota-tsusho").locationLabel.includes("東京本社は東京都港区"));
  assert.ok(byId("kubota").locationLabel.includes("東京本社は東京都中央区"));
  assert.strictEqual(byId("spiderplus").listed, "東証グロース");
  // B→A書き出し（salaryNote含む）
  const payload = L.buildExportPayload(batch9, { exportedAt: "2026-12-21", checkedAt: meta.confirmedAt });
  assert.strictEqual(payload.companies.length, 20);
  for (const e of payload.companies) {
    assert.ok(e.avgSalaryManYen >= 450 && e.salaryNote && e.hq && e.listed && e.officialUrl, e.id);
    assert.ok(["2026-12-21", "2026-12-24"].includes(e.checkedAt), e.id + " checkedAt=" + e.checkedAt);
    assert.strictEqual(e.confidence, "shallow", e.id);
    assert.ok(e.sourceUrls[0].startsWith("https://disclosure2dl.edinet-fsa.go.jp/searchdocument/pdf/"), e.id);
  }
  assert.ok(meta.dataVersion && meta.changelog[0].version === meta.dataVersion, "バージョン整合");
  assert.strictEqual(meta.changelog[58].version, "0.16.1");
});


ok("第10バッチ: 20社追加で220社・450〜700万円帯10社・全国バランス・薄い軸補強・出典はEDINET原文PDF・未評価", () => {
  const batch10Ids = ["oro", "neo-japan", "honeys-holdings", "arcs", "heiwado", "san-a",
    "hiroshima-electric-railway", "akita-bank", "fukui-bank", "shikoku-bank",
    "tanabe-consulting-group", "ma-capital-partners", "nagase", "daito-kentaku",
    "nomura-real-estate-holdings", "tohoku-epco", "jr-central", "hokkaido-epco", "daikin", "yaskawa"];
  const batch10 = companies.filter((c) => batch10Ids.includes(c.id));
  assert.strictEqual(batch10.length, 20);
  assert.strictEqual(batch10.filter((c) => c.salary >= 450 && c.salary < 700).length, 10);
  assert.strictEqual(batch10.filter((c) => c.salary >= 700).length, 10);
  for (const c of batch10) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id + " officialUrlはhttps");
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]),
      c.id + " 出典1件目はEDINET原文PDF直リンク: " + c.sourceUrls);
    assert.ok(c.sourceUrls.every((u) => /^https:\/\//.test(u)), c.id + " 出典は全てhttps");
    assert.strictEqual(c.rank, null, c.id);
    assert.deepStrictEqual(Object.keys(c.qualLinks || {}), [], c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id + " scores未評価");
    assert.ok(["2026-12-21", "2026-12-24"].includes(c.checkedAt), c.id + " checkedAt=" + c.checkedAt);
    assert.deepStrictEqual([...c.unconfirmed],
      ["勤務地・配属", "転勤・海外駐在", "残業", "英語要件", "裁量・成長環境", "29卒要項"], c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id + " 本社≠勤務地を明示");
  }
  // 薄い軸の補強: コンサル2社、SaaS2社、建設・不動産2社。新規軸の追加なし
  const byId = (id) => companies.find((c) => c.id === id);
  assert.strictEqual(batch10.filter((c) => c.jobAxes.includes("コンサル")).length, 2);
  assert.strictEqual(batch10.filter((c) => c.jobAxes.includes("SaaS")).length, 2);
  assert.strictEqual(batch10.filter((c) => c.jobAxes.includes("建設・不動産")).length, 2);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("コンサル")).length, 33);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("総合商社")).length, 8);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("SaaS")).length, 71);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("建設・不動産")).length, 179);
  // 全国バランス: 追加20社の本社は東京4社・大阪3社・北海道2社・他11県各1社。
  // 全220社では東京133社（約60%）で比率は下がる
  assert.strictEqual(batch10.filter((c) => c.hq.startsWith("東京都")).length, 4);
  assert.strictEqual(batch10.filter((c) => c.hq.startsWith("大阪府")).length, 3);
  assert.strictEqual(batch10.filter((c) => c.hq.startsWith("北海道")).length, 2);
  assert.strictEqual(companies.filter((c) => c.hq && c.hq.startsWith("東京都")).length, 902);
  // プリセット軸を持つ追加は6社のみ（意図的。長瀬産業は法人営業軸）
  const presetAxis = batch10.filter((c) =>
    c.jobAxes.some((a) => L.HARUMA_PRESET.jobAxes.includes(a))).map((c) => c.id).sort();
  assert.strictEqual(JSON.stringify(presetAxis),
    JSON.stringify(["akita-bank", "fukui-bank", "ma-capital-partners", "nagase", "shikoku-bank", "tanabe-consulting-group"]));
  // 持株会社は最大人員会社の参考値、または記載なしである旨を明記
  assert.ok(byId("tanabe-consulting-group").salaryNote.includes("株式会社タナベコンサルティング") &&
    byId("tanabe-consulting-group").salaryNote.includes("795.5万円"));
  assert.ok(byId("nomura-real-estate-holdings").salaryNote.includes("野村不動産パートナーズ") &&
    byId("nomura-real-estate-holdings").salaryNote.includes("728.5万円"));
  for (const id of ["honeys-holdings", "arcs"]) {
    assert.ok(byId(id).salaryNote.includes("最大人員会社の平均年間給与の記載は有報になし"), id);
  }
  // 二本社制の区別
  assert.ok(byId("tanabe-consulting-group").locationLabel.includes("東京本社は東京都千代田区"));
  assert.ok(byId("nagase").locationLabel.includes("東京本社との二本社制"));
  assert.ok(byId("jr-central").locationLabel.includes("東京本社は東京都港区"));
  assert.strictEqual(byId("hiroshima-electric-railway").listed, "東証スタンダード");
  // B→A書き出し（salaryNote含む）
  const payload = L.buildExportPayload(batch10, { exportedAt: "2026-12-21", checkedAt: meta.confirmedAt });
  assert.strictEqual(payload.companies.length, 20);
  for (const e of payload.companies) {
    assert.ok(e.avgSalaryManYen >= 450 && e.salaryNote && e.hq && e.listed && e.officialUrl, e.id);
    assert.ok(["2026-12-21", "2026-12-24"].includes(e.checkedAt), e.id + " checkedAt=" + e.checkedAt);
    assert.strictEqual(e.confidence, "shallow", e.id);
    assert.ok(e.sourceUrls[0].startsWith("https://disclosure2dl.edinet-fsa.go.jp/searchdocument/pdf/"), e.id);
  }
  assert.ok(meta.dataVersion && meta.changelog[0].version === meta.dataVersion, "バージョン整合");
  assert.strictEqual(meta.changelog[58].version, "0.16.1");
});

ok("v0.12.1: 監査指摘修正（JR東海の二本社制注記に公式出典URL追加）", () => {
  const jr = companies.find((c) => c.id === "jr-central");
  // 企業数値は不変
  assert.strictEqual(jr.salary, 860.6);
  assert.ok(jr.locationLabel.includes("東京本社は東京都港区"));
  // 出典1件目はEDINET原文、2件目に公式会社概要
  assert.strictEqual(jr.sourceUrls.length, 2);
  assert.ok(jr.sourceUrls[0].startsWith("https://disclosure2dl.edinet-fsa.go.jp/searchdocument/pdf/"));
  assert.strictEqual(jr.sourceUrls[1], "https://company.jr-central.co.jp/about/outline/");
  // B→A書き出しで複数sourceUrlsがそのまま渡る
  const payload = L.buildExportPayload([jr], { exportedAt: "2026-12-21", checkedAt: meta.confirmedAt });
  assert.strictEqual(payload.companies[0].sourceUrls.length, 2);
  assert.strictEqual(payload.companies[0].sourceUrls[1], "https://company.jr-central.co.jp/about/outline/");
  // 帯域分布・初期表示は不変
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: 450, includeUnknown: true }).length, 2200);
  assert.ok(meta.dataVersion && meta.changelog[0].version === meta.dataVersion, "バージョン整合");
  assert.strictEqual(meta.changelog[58].version, "0.16.1");
});


ok("第11バッチ: 20社追加で240社・450〜700万円帯10社・全国バランス・薄い軸補強・出典はEDINET原文PDF・未評価", () => {
  const batch11Ids = ["smaregi", "proship", "okuwa", "halows", "seria", "yamagata-bank",
    "miyazaki-bank", "kobe-electric-railway", "sanyo-electric-railway", "system-integrator",
    "hanwa", "sumitomo-realty", "eslead", "valor-holdings", "sotetsu-holdings", "nanto-bank",
    "yokohama-fg", "denso", "omron", "tsuruha-holdings"];
  const batch11 = companies.filter((c) => batch11Ids.includes(c.id));
  assert.strictEqual(batch11.length, 20);
  assert.strictEqual(batch11.filter((c) => c.salary >= 450 && c.salary < 700).length, 10);
  assert.strictEqual(batch11.filter((c) => c.salary >= 700).length, 10);
  for (const c of batch11) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id + " officialUrlはhttps");
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]),
      c.id + " 出典1件目はEDINET原文PDF直リンク: " + c.sourceUrls);
    assert.ok(c.sourceUrls.every((u) => /^https:\/\//.test(u)), c.id + " 出典は全てhttps");
    assert.strictEqual(c.rank, null, c.id);
    assert.deepStrictEqual(Object.keys(c.qualLinks || {}), [], c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id + " scores未評価");
    assert.ok(["2026-12-21", "2026-12-24"].includes(c.checkedAt), c.id + " checkedAt=" + c.checkedAt);
    assert.deepStrictEqual([...c.unconfirmed],
      ["勤務地・配属", "転勤・海外駐在", "残業", "英語要件", "裁量・成長環境", "29卒要項"], c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id + " 本社≠勤務地を明示");
  }
  const byId = (id) => companies.find((c) => c.id === id);
  // 薄い軸の補強: SaaS3社、建設・不動産2社。新規軸の追加なし
  assert.strictEqual(batch11.filter((c) => c.jobAxes.includes("SaaS")).length, 3);
  assert.strictEqual(batch11.filter((c) => c.jobAxes.includes("建設・不動産")).length, 2);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("SaaS")).length, 71);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("建設・不動産")).length, 179);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("コンサル")).length, 33);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("総合商社")).length, 8);
  // 全国バランス: 追加20社の本社は東京4社・大阪2社・岐阜2社・兵庫2社・他10県各1社。
  // 全260社では東京142社（約55%）で比率は下がる
  assert.strictEqual(batch11.filter((c) => c.hq.startsWith("東京都")).length, 4);
  assert.strictEqual(batch11.filter((c) => c.hq.startsWith("大阪府")).length, 2);
  assert.strictEqual(batch11.filter((c) => c.hq.startsWith("岐阜県")).length, 2);
  assert.strictEqual(batch11.filter((c) => c.hq.startsWith("兵庫県")).length, 2);
  assert.strictEqual(companies.filter((c) => c.hq && c.hq.startsWith("東京都")).length, 902);
  // プリセット軸を持つ追加は5社のみ（意図的。阪和興業は法人営業軸）
  const presetAxis = batch11.filter((c) =>
    c.jobAxes.some((a) => L.HARUMA_PRESET.jobAxes.includes(a))).map((c) => c.id).sort();
  assert.strictEqual(JSON.stringify(presetAxis),
    JSON.stringify(["hanwa", "miyazaki-bank", "nanto-bank", "yamagata-bank", "yokohama-fg"]));
  // 持株会社は最大人員会社の参考値、または記載なしである旨を明記
  assert.ok(byId("valor-holdings").salaryNote.includes("株式会社バロー") &&
    byId("valor-holdings").salaryNote.includes("564.3万円"));
  assert.ok(byId("sotetsu-holdings").salaryNote.includes("相模鉄道株式会社") &&
    byId("sotetsu-holdings").salaryNote.includes("720.6万円"));
  assert.ok(byId("yokohama-fg").salaryNote.includes("株式会社横浜銀行") &&
    byId("yokohama-fg").salaryNote.includes("860.6万円"));
  assert.ok(byId("tsuruha-holdings").salaryNote.includes("最大人員会社の平均年間給与の記載は有報になし"));
  // 実務拠点と登記上本店・二本社制の区別、有報以外の事実には公式出典URLを併記
  assert.ok(byId("halows").locationLabel.includes("登記上の本店は広島県福山市"));
  assert.ok(byId("hanwa").locationLabel.includes("登記上の本店は大阪府大阪市中央区で二本社制"));
  assert.ok(byId("valor-holdings").locationLabel.includes("登記上の本店は岐阜県恵那市"));
  assert.ok(byId("tsuruha-holdings").locationLabel.includes("東京本社は東京都港区との二本社体制"));
  for (const id of ["yamagata-bank", "eslead", "valor-holdings", "tsuruha-holdings"]) {
    assert.ok(byId(id).sourceUrls.length >= 2, id + " 有報以外の注記に公式出典URL併記");
  }
  assert.strictEqual(byId("smaregi").listed, "東証グロース");
  assert.strictEqual(byId("seria").listed, "東証スタンダード");
  assert.strictEqual(byId("kobe-electric-railway").listed, "東証スタンダード");
  assert.strictEqual(byId("system-integrator").listed, "東証スタンダード");
  // B→A書き出し（salaryNote含む）
  const payload = L.buildExportPayload(batch11, { exportedAt: "2026-12-21", checkedAt: meta.confirmedAt });
  assert.strictEqual(payload.companies.length, 20);
  for (const e of payload.companies) {
    assert.ok(e.avgSalaryManYen >= 450 && e.salaryNote && e.hq && e.listed && e.officialUrl, e.id);
    assert.ok(["2026-12-21", "2026-12-24"].includes(e.checkedAt), e.id + " checkedAt=" + e.checkedAt);
    assert.strictEqual(e.confidence, "shallow", e.id);
    assert.ok(e.sourceUrls[0].startsWith("https://disclosure2dl.edinet-fsa.go.jp/searchdocument/pdf/"), e.id);
  }
  assert.ok(meta.dataVersion && meta.changelog[0].version === meta.dataVersion, "バージョン整合");
  assert.strictEqual(meta.changelog[58].version, "0.16.1");
});

ok("第12バッチ: 20社追加で260社・450〜700万円帯10社・全国バランス・薄い軸補強・出典は有報原文・未評価", () => {
  const batch12Ids = ["kobe-bussan", "fujicco", "ki-star-real-estate", "jaic", "sb-foods",
    "tdc-soft", "system-research", "toho-bank", "daikokuten-bussan", "imuraya-group",
    "yamada-consulting-group", "tokyu-fudosan-holdings", "chugoku-epco", "shikoku-epco",
    "toho-gas", "kyoto-fg", "kikkoman", "iwatani", "okaya", "kokuyo"];
  const batch12 = companies.filter((c) => batch12Ids.includes(c.id));
  assert.strictEqual(batch12.length, 20);
  assert.strictEqual(batch12.filter((c) => c.salary >= 450 && c.salary < 700).length, 10);
  assert.strictEqual(batch12.filter((c) => c.salary >= 700).length, 10);
  // 出典1件目はEDINET原文PDF直リンク16社、公式IR掲載の有報PDF4社（東邦銀行・大黒天物産・井村屋グループ・四国電力）
  const officialIrIds = ["toho-bank", "daikokuten-bussan", "imuraya-group", "shikoku-epco"];
  for (const c of batch12) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https?:\/\//.test(c.officialUrl), c.id + " officialUrlはhttp(s)");
    if (officialIrIds.includes(c.id)) {
      assert.ok(/\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典1件目は公式IR有報PDF: " + c.sourceUrls);
    } else {
      assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]),
        c.id + " 出典1件目はEDINET原文PDF直リンク: " + c.sourceUrls);
    }
    assert.ok(c.sourceUrls.every((u) => /^https?:\/\//.test(u)), c.id + " 出典は全てhttp(s)");
    assert.strictEqual(c.rank, null, c.id);
    assert.deepStrictEqual(Object.keys(c.qualLinks || {}), [], c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id + " scores未評価");
    assert.ok(["2026-12-22", "2026-12-24"].includes(c.checkedAt), c.id + " checkedAt=" + c.checkedAt);
    assert.deepStrictEqual([...c.unconfirmed],
      ["勤務地・配属", "転勤・海外駐在", "残業", "英語要件", "裁量・成長環境", "29卒要項"], c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id + " 本社≠勤務地を明示");
  }
  const byId = (id) => companies.find((c) => c.id === id);
  // 薄い軸の補強: コンサル2社、建設・不動産2社、ITコンサル・上流SIer2社。新規軸の追加なし
  assert.strictEqual(batch12.filter((c) => c.jobAxes.includes("コンサル")).length, 2);
  assert.strictEqual(batch12.filter((c) => c.jobAxes.includes("建設・不動産")).length, 2);
  assert.strictEqual(batch12.filter((c) => c.jobAxes.includes("ITコンサル・上流SIer")).length, 2);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("コンサル")).length, 33);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("建設・不動産")).length, 179);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("ITコンサル・上流SIer")).length, 129);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("SaaS")).length, 71);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("総合商社")).length, 8);
  // 全国バランス: 追加20社の本社は東京5社・愛知3社・兵庫2社・大阪2社・他8県各1社。
  // 全260社では東京142社（約55%）で比率は下がる
  assert.strictEqual(batch12.filter((c) => c.hq.startsWith("東京都")).length, 5);
  assert.strictEqual(batch12.filter((c) => c.hq.startsWith("愛知県")).length, 3);
  assert.strictEqual(batch12.filter((c) => c.hq.startsWith("兵庫県")).length, 2);
  assert.strictEqual(batch12.filter((c) => c.hq.startsWith("大阪府")).length, 2);
  assert.strictEqual(companies.filter((c) => c.hq && c.hq.startsWith("東京都")).length, 902);
  // プリセット軸を持つ追加は8社で意図的（岩谷産業・岡谷鋼機は法人営業軸）
  const presetAxis = batch12.filter((c) =>
    c.jobAxes.some((a) => L.HARUMA_PRESET.jobAxes.includes(a))).map((c) => c.id).sort();
  assert.strictEqual(JSON.stringify(presetAxis),
    JSON.stringify(["iwatani", "jaic", "kyoto-fg", "okaya", "system-research", "tdc-soft",
      "toho-bank", "yamada-consulting-group"]));
  // 持株会社は最大人員会社の参考値をsalaryNoteに併記
  assert.ok(byId("imuraya-group").salaryNote.includes("井村屋株式会社609名") &&
    byId("imuraya-group").salaryNote.includes("571.9万円"));
  assert.ok(byId("tokyu-fudosan-holdings").salaryNote.includes("東急コミュニティー4,630人") &&
    byId("tokyu-fudosan-holdings").salaryNote.includes("581.6万円"));
  assert.ok(byId("kyoto-fg").salaryNote.includes("京都銀行3,314人") &&
    byId("kyoto-fg").salaryNote.includes("711.5万円"));
  assert.ok(byId("kikkoman").salaryNote.includes("キッコーマン食品株式会社911人") &&
    byId("kikkoman").salaryNote.includes("841.8万円"));
  // 算出対象の特殊性
  assert.ok(byId("sb-foods").salaryNote.includes("正社員を対象"));
  assert.ok(byId("daikokuten-bussan").salaryNote.includes("新入社員を除き"));
  assert.ok(byId("toho-gas").salaryNote.includes("監督もしくは管理の地位にある者を算出対象に含まない"));
  assert.ok(byId("toho-gas").salaryNote.includes("再雇用者を算出対象から除いて"));
  // 実務拠点と登記上本店・二本社等の区別、有報以外の事実には公式出典URLを併記
  assert.ok(byId("ki-star-real-estate").locationLabel.includes("東京本社は東京都中央区"));
  assert.ok(byId("kikkoman").locationLabel.includes("東京本社は東京都港区"));
  assert.ok(byId("iwatani").locationLabel.includes("東京本社は東京都港区との二本社制"));
  assert.ok(byId("okaya").locationLabel.includes("東京本店は東京都千代田区"));
  assert.ok(byId("kokuyo").locationLabel.includes("本店登記住所は2026年5月1日付け"));
  for (const id of ["toho-bank", "kokuyo"]) {
    assert.ok(byId(id).sourceUrls.length >= 2, id + " 有報以外の注記に公式出典URL併記");
  }
  assert.ok(byId("toho-bank").salaryNote.includes("将来・条件付き事実"));
  assert.strictEqual(byId("jaic").listed, "東証グロース");
  assert.strictEqual(byId("sb-foods").listed, "東証スタンダード");
  assert.strictEqual(byId("okaya").listed, "名証プレミア");
  // B→A書き出し（salaryNote含む）
  const payload = L.buildExportPayload(batch12, { exportedAt: "2026-12-22", checkedAt: meta.confirmedAt });
  assert.strictEqual(payload.companies.length, 20);
  for (const e of payload.companies) {
    assert.ok(e.avgSalaryManYen >= 450 && e.salaryNote && e.hq && e.listed && e.officialUrl, e.id);
    assert.ok(["2026-12-22", "2026-12-24"].includes(e.checkedAt), e.id + " checkedAt=" + e.checkedAt);
    assert.strictEqual(e.confidence, "shallow", e.id);
    assert.ok(/\.pdf$/.test(e.sourceUrls[0]), e.id + " 出典1件目は有報PDF");
  }
  assert.ok(meta.dataVersion && meta.changelog[0].version === meta.dataVersion, "バージョン整合");
  assert.strictEqual(meta.changelog[58].version, "0.16.1");
});

ok("v0.13.0: 375px横はみ出し修正（出典URL等の長い文字列を折るCSS）", () => {
  const css = fs.readFileSync(path.join(__dirname, "../css/style.css"), "utf8");
  assert.ok(css.includes("overflow-wrap: anywhere"), "長いURLを折り返す");
  assert.ok(css.includes("minmax(min(320px, 100%), 1fr)"), "カード最小幅が画面幅を超えない");
  assert.ok(css.includes("min-width: 0"), "グリッド子要素の最小幅制御");
});

ok("v0.14.1: 監査指摘修正（井村屋グループ出典URL・東邦瓦斯公式URLのhttps化）", () => {
  const byId = (id) => companies.find((c) => c.id === id);
  // 企業数値は不変
  assert.strictEqual(byId("imuraya-group").salary, 641.3);
  assert.strictEqual(byId("toho-gas").salary, 733.2);
  assert.strictEqual(byId("imuraya-group").sourceUrls[0],
    "https://www.imuraya-group.com/common_files/media/2026/06/89houkokusyo.pdf");
  assert.strictEqual(byId("toho-gas").officialUrl, "https://www.tohogas.co.jp/");
  // changelogの旧記述が実態に合わせて修正されている
  assert.ok(!meta.changelog[62].change.includes("httpsで開通せずhttpへ戻る"));
  assert.ok(meta.changelog[61].change.includes("https化"));
  // 帯域分布・初期表示は不変
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(companies.filter((c) => c.salary != null && c.salary < 450).length, 0);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: 450, includeUnknown: true }).length, 2200);
  // B→A書き出しでhttps URLがそのまま渡る
  const payload = L.buildExportPayload([byId("imuraya-group"), byId("toho-gas")],
    { exportedAt: "2026-12-22", checkedAt: meta.confirmedAt });
  assert.strictEqual(payload.companies[0].sourceUrls[0],
    "https://www.imuraya-group.com/common_files/media/2026/06/89houkokusyo.pdf");
  assert.strictEqual(payload.companies[1].officialUrl, "https://www.tohogas.co.jp/");
  assert.ok(meta.dataVersion && meta.changelog[0].version === meta.dataVersion, "バージョン整合");
  assert.strictEqual(meta.changelog[58].version, "0.16.1");
});

ok("第13バッチ: 20社追加（当時280社）・450〜700万円帯10社・全国バランス・薄い軸補強・出典は有報原文・未評価", () => {
  const ids = ["nankai", "komeri", "cresco", "tomato-bank", "chofu-seisakusho", "itoen",
    "noritz", "fukushima-bank", "nishimatsuya-chain", "wesco-holdings", "axis-consulting",
    "okumura-gumi", "hulic", "inabata", "chori", "shizuoka-fg", "hirogin-holdings",
    "brother-industries", "seiko-epson", "brains-technology"];
  const added = ids.map((id) => companies.find((c) => c.id === id));
  assert.ok(added.every(Boolean), "第13バッチ20社が全て存在");
  assert.strictEqual(new Set(companies.map((c) => c.id)).size, companies.length, "ID重複なし");
  assert.strictEqual(companies.length, 2200);
  // 帯域バランス: 追加20社のうち10社が450〜700万円帯、10社が700万円超
  assert.strictEqual(added.filter((c) => c.salary >= 450 && c.salary < 700).length, 10);
  assert.strictEqual(added.filter((c) => c.salary >= 700).length, 10);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(companies.filter((c) => c.salary != null && c.salary < 450).length, 0);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: 450, includeUnknown: true }).length, 2200);
  for (const c of added) {
    // 必須フィールドと未評価（推測ランク・スコア・資格リンクなし）
    assert.ok(c.name && c.industry && c.jobAxes.length >= 1 && c.hq && c.listed, c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.strictEqual(JSON.stringify(Object.values(c.scores)), "[null,null,null,null]", c.id);
    assert.strictEqual(Object.keys(c.qualLinks).length, 0, c.id);
    assert.ok(c.salaryNote.includes("提出会社単体"), c.id);
    assert.ok(["2026-12-22", "2026-12-24"].includes(c.checkedAt), c.id + " checkedAt=" + c.checkedAt);
    assert.strictEqual(JSON.stringify(c.unconfirmed), JSON.stringify(["勤務地・配属", "転勤・海外駐在", "残業", "英語要件", "裁量・成長環境", "29卒要項"]), c.id);
    // 本社＝勤務地と誤解させない
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
    // 出典は有報原文（EDINET直リンクまたは公式サイト掲載の有報PDF）
    assert.ok(c.sourceUrls.length >= 1, c.id);
    assert.ok(c.sourceUrls[0].startsWith("https://disclosure2dl.edinet-fsa.go.jp/searchdocument/pdf/")
      || c.sourceUrls[0].startsWith("https://www.wescohd.co.jp/"), c.id);
    assert.ok(c.officialUrl.startsWith("https://"), c.id);
  }
  // 薄い軸の補強（コンサル・建設不動産・ITコンサル・SaaS）
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("コンサル")).length, 33);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("建設・不動産")).length, 179);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("ITコンサル・上流SIer")).length, 129);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("SaaS")).length, 71);
  // 全国バランス: 追加20社で東京本社は5社、全280社では東京147社（約53%）で比率は下がる
  assert.strictEqual(added.filter((c) => c.hq.startsWith("東京都")).length, 5);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("東京都")).length, 902);
  // プリセット軸を持つ追加は意図した9社
  const preset = ["法人営業・ソリューション営業", "金融", "ITコンサル・上流SIer", "コンサル"];
  assert.strictEqual(JSON.stringify(
    added.filter((c) => c.jobAxes.some((a) => preset.includes(a))).map((c) => c.id).sort()),
    JSON.stringify(["axis-consulting", "chori", "cresco", "fukushima-bank", "hirogin-holdings", "inabata",
     "shizuoka-fg", "tomato-bank", "wesco-holdings"].sort()));
  // 専門商社・コンサル人材紹介は総合商社／コンサル軸に入れない
  const byId = (id) => companies.find((c) => c.id === id);
  assert.ok(!byId("inabata").jobAxes.includes("総合商社") && byId("inabata").industry.includes("専門商社"));
  assert.ok(!byId("chori").jobAxes.includes("総合商社") && byId("chori").industry.includes("専門商社"));
  assert.ok(!byId("axis-consulting").jobAxes.includes("コンサル")
    && byId("axis-consulting").note.includes("コンサルティングファーム自体ではなく"));
  // 持株会社単体は最大人員会社の参考値を明記
  for (const id of ["wesco-holdings", "shizuoka-fg", "hirogin-holdings"]) {
    assert.ok(byId(id).salaryNote.includes("最大人員会社"), id);
  }
  // 実務拠点と登記上本店・二本社等の区別と公式出典の併記
  assert.ok(byId("nankai").locationLabel.includes("登記上の本店")
    && byId("nankai").salaryNote.includes("分社化前")
    && byId("nankai").sourceUrls.some((u) => u.includes("nankai.co.jp/lib/company/news")));
  assert.ok(byId("noritz").locationLabel.includes("東京本社")
    && byId("noritz").sourceUrls.some((u) => u.includes("noritz.co.jp/company/csr")));
  assert.ok(byId("okumura-gumi").locationLabel.includes("東京本社")
    && byId("okumura-gumi").sourceUrls.some((u) => u.includes("okumuragumi.co.jp/ir/")));
  assert.ok(byId("inabata").locationLabel.includes("両本社制")
    && byId("inabata").sourceUrls.some((u) => u.includes("inabata.co.jp/themes/")));
  assert.ok(byId("chori").locationLabel.includes("東西両本社制")
    && byId("chori").sourceUrls.some((u) => u.includes("chori.co.jp/company/pdf/")));
  assert.ok(byId("seiko-epson").hq.startsWith("長野県")
    && byId("seiko-epson").locationLabel.includes("登記上の本店は東京都新宿区"));
  // 将来・条件付き事実はその旨と公式出典を明示
  assert.ok(byId("shizuoka-fg").salaryNote.includes("将来・条件付き事実")
    && byId("shizuoka-fg").sourceUrls.some((u) => u.includes("shizuoka-fg.co.jp/pdf/ir/")));
  // B→A書き出しでsalaryNote・出典がそのまま渡る
  const payload = L.buildExportPayload(added, { exportedAt: "2026-12-22", checkedAt: meta.confirmedAt });
  assert.strictEqual(payload.companies.length, 20);
  assert.ok(payload.companies.every((c) => c.salaryNote && c.sourceUrls.length >= 1));
  assert.ok(meta.dataVersion && meta.changelog[0].version === meta.dataVersion, "バージョン整合");
  assert.strictEqual(meta.changelog[58].version, "0.16.1");
});


ok("第14バッチ: 20社追加で目標300社到達・450〜700万円帯10社・全国バランス・薄い軸補強・出典は有報原文・未評価", () => {
  const ids = ["shift", "shikigaku", "fujikyu", "keifuku", "kawai", "toyo-warehouse",
    "maxvalu-tokai", "kochi-bank", "hagoromo-foods", "saga-bank", "sakura-internet",
    "frontier-management", "asanuma", "escon", "nitto-denko", "rohm",
    "hachijuni-nagano-bank", "mazda", "sugi-holdings", "workman"];
  const added = ids.map((id) => companies.find((c) => c.id === id));
  assert.ok(added.every(Boolean), "第14バッチ20社が全て存在");
  assert.strictEqual(new Set(companies.map((c) => c.id)).size, companies.length, "ID重複なし");
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(added.filter((c) => c.salary >= 450 && c.salary < 700).length, 10);
  assert.strictEqual(added.filter((c) => c.salary >= 700).length, 10);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(companies.filter((c) => c.salary != null && c.salary < 450).length, 0);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: 450, includeUnknown: true }).length, 2200);
  for (const c of added) {
    assert.ok(c.name && c.industry && c.jobAxes.length >= 1 && c.hq && c.listed, c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.strictEqual(JSON.stringify(Object.values(c.scores)), "[null,null,null,null]", c.id);
    assert.strictEqual(Object.keys(c.qualLinks).length, 0, c.id);
    assert.ok(c.salaryNote.includes("提出会社単体"), c.id);
    assert.ok(["2026-12-22", "2026-12-24"].includes(c.checkedAt), c.id + " checkedAt=" + c.checkedAt);
    assert.strictEqual(JSON.stringify(c.unconfirmed), JSON.stringify(["勤務地・配属", "転勤・海外駐在", "残業", "英語要件", "裁量・成長環境", "29卒要項"]), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
    assert.ok(c.sourceUrls.length >= 1, c.id);
    assert.ok(c.sourceUrls[0].startsWith("https://disclosure2dl.edinet-fsa.go.jp/searchdocument/pdf/")
      || c.sourceUrls[0].startsWith("https://www.kochi-bank.co.jp/")
      || c.sourceUrls[0].startsWith("https://www.workman.co.jp/"), c.id);
    assert.ok(c.officialUrl.startsWith("https://"), c.id);
    assert.ok(!c.sourceUrls.some((u) => u.startsWith("http://")), c.id);
  }
  // 薄い軸の補強（コンサル・建設不動産・ITコンサル・SaaS）
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("コンサル")).length, 33);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("建設・不動産")).length, 179);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("ITコンサル・上流SIer")).length, 129);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("SaaS")).length, 71);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("総合商社")).length, 8);
  // 全国バランス: 追加20社で東京本社は4社、全300社では東京151社（約50%）で比率は下がる
  assert.strictEqual(added.filter((c) => c.hq.startsWith("東京都")).length, 4);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("東京都")).length, 902);
  // プリセット軸を持つ追加は意図した6社
  const preset = ["法人営業・ソリューション営業", "金融", "ITコンサル・上流SIer", "コンサル"];
  assert.strictEqual(JSON.stringify(
    added.filter((c) => c.jobAxes.some((a) => preset.includes(a))).map((c) => c.id).sort()),
    JSON.stringify(["frontier-management", "hachijuni-nagano-bank", "kochi-bank", "saga-bank", "shift", "shikigaku"].sort()));
  const byId = (id) => companies.find((c) => c.id === id);
  // 持株会社・算出対象の特殊性
  assert.ok(byId("sugi-holdings").salaryNote.includes("最大人員会社") && byId("sugi-holdings").salaryNote.includes("記載なし"));
  assert.ok(byId("fujikyu").salaryNote.includes("最大人員会社の開示は有報内に確認できず記載なし"));
  assert.ok(byId("maxvalu-tokai").salaryNote.includes("約4倍"));
  assert.ok(byId("hagoromo-foods").salaryNote.includes("現業員140名"));
  assert.ok(byId("workman").salaryNote.includes("フランチャイズ加盟店の従業員は含まれない"));
  assert.ok(byId("toyo-warehouse").salaryNote.includes("算定方法を一部変更"));
  // 実務拠点と登記上本店・二本社等の区別と公式出典の併記
  assert.ok(byId("escon").locationLabel.includes("二本社表記") && byId("escon").sourceUrls.length >= 2);
  assert.ok(byId("nitto-denko").locationLabel.includes("登記上の本店は大阪府茨木市"));
  assert.ok(byId("hagoromo-foods").locationLabel.includes("登記上の本店は同市清水区"));
  assert.ok(byId("sugi-holdings").locationLabel.includes("登記上の本店は愛知県安城市"));
  assert.ok(byId("workman").locationLabel.includes("登記上の本店"));
  assert.ok(byId("asanuma").locationLabel.includes("東京本店は東京都港区"));
  // 有報以外の事実・将来の予定は公式出典を併記
  assert.ok(byId("keifuku").salaryNote.includes("本社移転予定") && byId("keifuku").sourceUrls.some((u) => u.includes("keifuku.co.jp/cms/")));
  assert.ok(byId("frontier-management").salaryNote.includes("市場区分を変更") && byId("frontier-management").sourceUrls.some((u) => u.includes("jpx.co.jp/listing/stocks/transfers")));
  assert.ok(byId("mazda").salaryNote.includes("訂正有価証券報告書") && byId("mazda").sourceUrls.length >= 2);
  assert.ok(byId("sugi-holdings").salaryNote.includes("セキ薬品を連結子会社化") && byId("sugi-holdings").sourceUrls.length >= 2);
  assert.strictEqual(byId("frontier-management").listed, "東証スタンダード");
  assert.strictEqual(byId("shikigaku").listed, "東証グロース");
  assert.strictEqual(byId("sugi-holdings").listed, "東証プライム・名証プレミア");
  // B→A書き出しでsalaryNote・出典がそのまま渡る
  const payload = L.buildExportPayload(added, { exportedAt: "2026-12-22", checkedAt: meta.confirmedAt });
  assert.strictEqual(payload.companies.length, 20);
  assert.ok(payload.companies.every((c) => c.salaryNote && c.sourceUrls.length >= 1 && c.checkedAt === "2026-12-22"));
  assert.strictEqual(meta.changelog[0].version, meta.dataVersion, "バージョン整合");
  assert.strictEqual(meta.changelog[58].version, "0.16.1");
  assert.strictEqual(meta.changelog[59].version, "0.16.0");
  assert.ok(meta.changelog[59].change.includes("目標300社に到達"));
});

ok("v0.16.1: 監査指摘修正（表記誤り・上場区分補完・出典URL差し替え・注記補完、数値不変）", () => {
  const byId = (id) => companies.find((c) => c.id === id);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(byId("toyo-warehouse").listed, "東証スタンダード・名証プレミア");
  assert.strictEqual(byId("saga-bank").listed, "東証プライム・福岡証券取引所（市場区分名は未確認）");
  assert.ok(byId("keifuku").sourceUrls.includes("https://www.keifuku.co.jp/cms/?p=10432"));
  assert.ok(byId("frontier-management").salaryNote.includes("重要な不確実性は認められないと会社は判断"));
  assert.ok(byId("fujikyu").salaryNote.includes("全社（共通）90名は提出会社ベース（連結は91名）"));
  assert.ok(meta.dataVersion && meta.changelog[0].version === meta.dataVersion, "バージョン整合");
  assert.strictEqual(meta.changelog[58].version, "0.16.1");
});

ok("v0.17.0: 大衆向け化（画面ルーティング・お気に入り・初期表示と書き出し不変）", () => {
  // ハッシュルーティング
  assert.deepStrictEqual(L.parseViewHash(""), { view: "home", id: null });
  assert.deepStrictEqual(L.parseViewHash("#view/home"), { view: "home", id: null });
  assert.deepStrictEqual(L.parseViewHash("#view/filter"), { view: "filter", id: null });
  assert.deepStrictEqual(L.parseViewHash("#view/results"), { view: "results", id: null });
  assert.deepStrictEqual(L.parseViewHash("#view/favorites"), { view: "favorites", id: null });
  assert.deepStrictEqual(L.parseViewHash("#view/profile"), { view: "profile", id: null });
  assert.deepStrictEqual(L.parseViewHash("#view/company/nri"), { view: "company", id: "nri" });
  assert.deepStrictEqual(L.parseViewHash("#view/unknown"), { view: "home", id: null });
  assert.deepStrictEqual(L.parseViewHash("#garbage"), { view: "home", id: null });
  // お気に入りの追加/解除（元配列は不変・重複なし）
  const fav0 = [];
  const fav1 = L.toggleFavoriteId(fav0, "nri");
  assert.deepStrictEqual(fav0, []);
  assert.deepStrictEqual(fav1, ["nri"]);
  assert.deepStrictEqual(L.toggleFavoriteId(fav1, "orix"), ["nri", "orix"]);
  assert.deepStrictEqual(L.toggleFavoriteId(fav1, "nri"), []);
  // データ・初期表示・帯域は不変
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.COLLECTION_SALARY_MIN, includeUnknown: true }).length, 2200);
  // B→A書き出し形式は従来どおり（プロフィール情報は含めない）
  const payload = L.buildExportPayload(companies.slice(0, 3), { exportedAt: "2026-12-22", checkedAt: meta.confirmedAt });
  assert.strictEqual(payload.schemaVersion, 1);
  assert.strictEqual(payload.source, "company-match-finder");
  assert.ok(!("profile" in payload) && !("favorites" in payload));
  assert.ok(meta.dataVersion && meta.changelog[0].version === meta.dataVersion, "バージョン整合");
  assert.strictEqual(meta.changelog[54].version, "0.18.1");
  assert.ok(meta.changelog[54].change.includes("軸を全て外す"));
  assert.ok(meta.changelog[55].change.includes("軸連動の業種チップ"));
});

ok("v0.17.1: 標準プロフィール中立化（資格初期値・文言・プリセット隔離、数値不変）", () => {
  // 標準（大衆向け）の資格初期値は全て中立、はるまだけ従来初期値
  assert.ok(qualifications.every((q) => q.statusDefault === "未保有／未指定"), "標準は全資格 未保有／未指定");
  const harumaDefaults = Object.fromEntries(qualifications.map((q) => [q.id, q.harumaStatusDefault]));
  assert.deepStrictEqual(harumaDefaults, {
    tocfl: "保有", toeic: "取得予定", gpa: "保有",
    bookkeeping: "取得予定", fe: "取得予定", sales: "保有",
  });
  // ラベル・説明は大衆向け中立、個人経歴前提は haruma* 側だけ
  const byQual = (id) => qualifications.find((q) => q.id === id);
  assert.strictEqual(byQual("gpa").label, "GPA（学業）");
  assert.strictEqual(byQual("gpa").harumaLabel, "GPA 3.3〜3.4（学業）");
  for (const q of qualifications) {
    assert.ok(!q.label.includes("3.3") && !q.desc.includes("台湾留学") && !q.desc.includes("テレアポ"), q.id + " 中立文言");
  }
  assert.ok(byQual("tocfl").harumaDesc.includes("台湾留学"));
  assert.ok(byQual("sales").harumaDesc.includes("テレアポ・展示会・SNS運用"));
  // フッター案内文（updatePolicy）は中立
  assert.ok(!meta.updatePolicy.includes("Muse") && !meta.updatePolicy.includes("はるまの依頼"));
  // app.js / index.html の隔離実装
  const app = fs.readFileSync(path.join(__dirname, "../js/app.js"), "utf8");
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(html.includes('id="presetBox" hidden'), "プリセットは初期非表示");
  assert.ok(app.includes('$("presetBox").hidden = pr.kind !== "haruma"'), "はるま使用中だけ表示");
  assert.ok(app.includes('activeProfile().kind !== "haruma") return'), "標準を上書きしないガード");
  assert.ok(!app.includes("Museに「企業マッチのデータを更新して」と依頼"), "フッター個人向け文なし");
  assert.ok(app.includes("hideDetailLink: true"), "詳細画面では自己リンク非表示");
  assert.ok(app.includes("isLegacyHarumaQualStatus"), "v0.17.0保存の標準プロフィール中立化");
  // 旧キー移行時の初期表示明記
  const readme = fs.readFileSync(path.join(__dirname, "../README.md"), "utf8");
  const design = fs.readFileSync(path.join(__dirname, "../PUBLIC_VERSION_DESIGN.md"), "utf8");
  assert.ok(readme.includes("移行時は初期表示が「これまでの設定」プロフィールになる"));
  assert.ok(design.includes("移行時はその「これまでの設定」プロフィールが初期表示になる"));
  // 件数・書き出しは不変（初期164・450万円で300・はるま78）
  const basePrefs = {
    keyword: "", jobAxes: [], industries: [], ranks: [], locationPref: "any",
    transferPref: "any", overtimeMax: null, salaryMin: L.INITIAL_SALARY_MIN,
    englishPref: "any", discretionPref: "any", includeUnknown: true, sortBy: "match",
  };
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(L.filterCompanies(companies, basePrefs).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { ...basePrefs, salaryMin: 450 }).length, 2200);
  assert.strictEqual(L.filterCompanies(companies, { ...basePrefs, ...L.HARUMA_PRESET }).length, 277);
  const payload = L.buildExportPayload(companies.slice(0, 3), { exportedAt: "2026-12-22", checkedAt: meta.confirmedAt });
  assert.strictEqual(payload.schemaVersion, 1);
  assert.strictEqual(payload.source, "company-match-finder");
  assert.ok(payload.companies.every((c) => c.salaryNote !== undefined && Array.isArray(c.sourceUrls)));
  assert.ok(meta.dataVersion && meta.changelog[0].version === meta.dataVersion, "バージョン整合");
  assert.strictEqual(meta.changelog[54].version, "0.18.1");
});

ok("v0.18.0: 軸連動の業種チップ（軸内業種・件数・AND/OR・軸変更時の自動解除・旧保存互換）", () => {
  // 業種は216種類と細かい。軸を選ぶとその軸の中の業種だけになる
  assert.strictEqual(new Set(companies.map((c) => c.industry)).size, 222);
  assert.deepStrictEqual(L.industriesForAxes(companies, []), [], "軸未選択では業種を出さない");
  const kinds = Object.fromEntries(
    [...new Set(companies.flatMap((c) => c.jobAxes))].map((a) => [a, L.industriesForAxes(companies, [a]).length]));
  assert.deepStrictEqual(kinds, {
    "ITコンサル・上流SIer": 15, "法人営業・ソリューション営業": 41, "金融": 12, "総合商社": 1,
    "コンサル": 18, "SaaS": 20, "小売・サービス": 46, "インフラ・交通": 32,
    "建設・不動産": 22, "メーカー": 64,
  });
  // 社数の多い順＋件数付き
  const fin = L.industriesForAxes(companies, ["金融"]);
  assert.deepStrictEqual(fin[0], { industry: "地方銀行", count: 34 });
  assert.deepStrictEqual(fin[1], { industry: "銀行業（EDINET業種）", count: 33 });
  assert.ok(fin.every((e, i) => i === 0 || fin[i - 1].count >= e.count), "社数の多い順");
  // 複数軸は和集合（重複カウントなし）
  assert.strictEqual(L.industriesForAxes(companies, ["金融", "総合商社"]).length, 13);
  // 絞り込み: 軸とAND、業種同士はOR
  const base = { salaryMin: 450, includeUnknown: true };
  assert.strictEqual(L.filterCompanies(companies, { ...base, jobAxes: ["金融"], industries: ["地方銀行"] }).length, 34);
  assert.strictEqual(L.filterCompanies(companies, { ...base, jobAxes: ["金融"], industries: ["地方銀行", "金融"] }).length, 56);
  // 軸変更で対象外になった業種は自動で外す（結果0件で迷子にしない）
  const pruned = L.normalizeIndustrySelection(companies, ["メーカー"], ["地方銀行"]);
  assert.deepStrictEqual(pruned.industries, []);
  assert.deepStrictEqual(pruned.removedIndustries, ["地方銀行"]);
  // 軸を全て外した場合も業種選択は残らない
  assert.deepStrictEqual(L.normalizeIndustrySelection(companies, [], []).industries, []);
  // v0.18.1監査修正: 業種選択中に軸を全て外す操作では旧保存補完を適用しない
  // （金融＋地方銀行から金融を外す→軸は復活せず、業種も解除され、通知用に removed へ入る）
  const cleared = L.resolveAxisChange(companies, [], ["地方銀行"]);
  assert.deepStrictEqual(cleared.jobAxes, [], "軸を全て外したら軸は空のまま（復活しない）");
  assert.deepStrictEqual(cleared.industries, [], "軸を全て外したら業種も解除");
  assert.deepStrictEqual(cleared.removedIndustries, ["地方銀行"], "解除した業種は通知用に返す");
  assert.deepStrictEqual(cleared.addedAxes, [], "軸変更操作では軸を補完しない");
  // 軸切り替えでも補完なしで対象外業種だけ外す／対象内は残す
  const switched = L.resolveAxisChange(companies, ["メーカー"], ["地方銀行"]);
  assert.deepStrictEqual(switched.jobAxes, ["メーカー"]);
  assert.deepStrictEqual(switched.industries, []);
  assert.deepStrictEqual(switched.removedIndustries, ["地方銀行"]);
  const keptSel = L.resolveAxisChange(companies, ["金融", "メーカー"], ["地方銀行"]);
  assert.deepStrictEqual(keptSel.industries, ["地方銀行"]);
  assert.deepStrictEqual(keptSel.removedIndustries, []);
  // 旧保存値（業種のみ指定）は軸を補って引き継ぎ、絞り込み結果は変わらない
  const legacy = L.normalizeIndustrySelection(companies, [], ["地方銀行"]);
  assert.deepStrictEqual(legacy.jobAxes, ["金融"]);
  assert.deepStrictEqual(legacy.industries, ["地方銀行"]);
  assert.strictEqual(
    L.filterCompanies(companies, { ...base, industries: ["地方銀行"] }).length,
    L.filterCompanies(companies, { ...base, jobAxes: legacy.jobAxes, industries: legacy.industries }).length);
  // 存在しない業種名・重複は落とす
  assert.deepStrictEqual(
    L.normalizeIndustrySelection(companies, ["金融"], ["地方銀行", "地方銀行", "存在しない業種"]).industries,
    ["地方銀行"]);
  // UI実装（チップ・もっと見る・通知）と件数不変
  const app = fs.readFileSync(path.join(__dirname, "../js/app.js"), "utf8");
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(html.includes('id="industryChips"') && html.includes("この軸の中の業種"), "業種チップ欄");
  assert.ok(!html.includes('id="industryChecks"'), "旧・全業種チェックボックスは廃止");
  assert.ok(app.includes("renderIndustryChips") && app.includes("INDUSTRY_CHIP_LIMIT"), "上位表示＋もっと見る");
  assert.ok(app.includes("対象外の業種"), "軸変更時の自動解除を通知");
  // v0.18.1: 軸変更ハンドラは補完なしの resolveAxisChange を使い、表示と状態を syncUI で同期する。
  // 補完ありの normalizeIndustrySelection は読み込み時（applyProfile）だけに残す。
  assert.ok(app.includes("L.resolveAxisChange(companies, axes, state.prefs.industries)"), "軸変更は補完なし");
  assert.strictEqual((app.match(/normalizeIndustrySelection/g) || []).length, 1, "補完は applyProfile のみ");
  const handlerAt = app.indexOf("L.resolveAxisChange");
  assert.ok(app.slice(handlerAt, handlerAt + 600).includes("syncUI(); save(); render();"), "軸変更後に表示と状態を同期");
  const basePrefs = {
    keyword: "", jobAxes: [], industries: [], ranks: [], locationPref: "any",
    transferPref: "any", overtimeMax: null, salaryMin: L.INITIAL_SALARY_MIN,
    englishPref: "any", discretionPref: "any", includeUnknown: true, sortBy: "match",
  };
  assert.strictEqual(L.filterCompanies(companies, basePrefs).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { ...basePrefs, salaryMin: 450 }).length, 2200);
  assert.strictEqual(L.filterCompanies(companies, { ...basePrefs, ...L.HARUMA_PRESET }).length, 277);
});

ok("v0.19.0: 本社所在地フィルター（地域→都道府県・本社≠勤務地の明記・件数不変）", () => {
  // hq 解析: 300社全社が都道府県に解析できる（データ自体は変更していない）
  for (const c of companies) assert.ok(L.prefectureOfHq(c.hq), c.id + " hq=" + c.hq);
  assert.strictEqual(L.prefectureOfHq("東京都千代田区"), "東京都");
  assert.strictEqual(L.prefectureOfHq(""), null);
  assert.strictEqual(L.prefectureOfHq(null), null);
  assert.strictEqual(L.prefectureOfHq("不明"), null);
  // 地域集計の独立再計算（hq 先頭一致で直接数える）
  const regions = L.hqRegions(companies);
  assert.strictEqual(regions.reduce((sum, r) => sum + r.count, 0), 2200);
  const prefTotal = regions.reduce((sum, r) => sum + r.prefectures.length, 0);
  assert.strictEqual(prefTotal, 47, "収録のある都道府県は47（全都道府県）");
  for (const r of regions) {
    assert.strictEqual(r.count, r.prefectures.reduce((sum, e) => sum + e.count, 0), r.region);
    for (const e of r.prefectures) {
      const direct = companies.filter((c) => c.hq.startsWith(e.prefecture)).length;
      assert.strictEqual(e.count, direct, e.prefecture);
    }
  }
  const tokyo = regions.flatMap((r) => r.prefectures).find((e) => e.prefecture === "東京都");
  assert.strictEqual(tokyo.count, 902);
  // 絞り込み: 都道府県同士OR・他条件とAND
  const base = { salaryMin: 450, includeUnknown: true };
  assert.strictEqual(L.filterCompanies(companies, { ...base, hqPrefectures: ["東京都"] }).length, 902);
  const osaka = companies.filter((c) => c.hq.startsWith("大阪府")).length;
  assert.strictEqual(
    L.filterCompanies(companies, { ...base, hqPrefectures: ["東京都", "大阪府"] }).length, 902 + osaka);
  // 軸とAND（金融軸かつ東京都本社）
  const finTokyo = companies.filter((c) => c.jobAxes.includes("金融") && c.hq.startsWith("東京都")).length;
  assert.strictEqual(
    L.filterCompanies(companies, { ...base, jobAxes: ["金融"], hqPrefectures: ["東京都"] }).length, finTokyo);
  // 保存値の正規化: 存在しない都道府県名・重複を落とす
  assert.deepStrictEqual(L.normalizeHqSelection(["東京都", "東京都", "存在しない県"]), ["東京都"]);
  assert.deepStrictEqual(L.normalizeHqSelection(undefined), []);
  // UI: フィルター名は「本社所在地」で、本社≠勤務地を明記（勤務地フィルターと誤認させない）
  const app = fs.readFileSync(path.join(__dirname, "../js/app.js"), "utf8");
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(html.includes("<legend>本社所在地</legend>"), "フィルター名は本社所在地");
  assert.ok(html.includes("本社は勤務地・配属先とは限りません"), "本社≠勤務地を明記");
  assert.ok(html.includes("勤務地・配属先は企業詳細で確認できます"), "勤務地は企業詳細で確認できると案内");
  assert.ok(html.includes('id="hqRegionChips"') && html.includes('id="hqPrefectureChips"'), "地域→都道府県チップ");
  assert.ok(app.includes("renderHqChips"), "本社所在地チップの描画");
  assert.deepStrictEqual(L.defaultConditionPrefs().hqPrefectures, [], "初期値は未選択");
  assert.ok(app.includes("normalizeHqSelection"), "保存値の正規化");
  // 件数不変（本社所在地未選択では従来どおり）
  const basePrefs = {
    keyword: "", jobAxes: [], industries: [], ranks: [], hqPrefectures: [], locationPref: "any",
    transferPref: "any", overtimeMax: null, salaryMin: L.INITIAL_SALARY_MIN,
    englishPref: "any", discretionPref: "any", includeUnknown: true, sortBy: "match",
  };
  assert.strictEqual(L.filterCompanies(companies, basePrefs).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { ...basePrefs, salaryMin: 450 }).length, 2200);
  assert.strictEqual(L.filterCompanies(companies, { ...basePrefs, ...L.HARUMA_PRESET }).length, 277);
});


ok("v0.20.0: 比べやすさパック（横並び比較・並び替え・確認チェックリスト・件数不変）", () => {
  // 画面ルーティング: 比較画面
  assert.deepStrictEqual(L.parseViewHash("#view/compare"), { view: "compare", id: null });
  // 比較選択: 追加・解除・上限3社・入れ替え・正規化（元の配列は変更しない）
  const c0 = [];
  const c1 = L.toggleCompareId(c0, "nri");
  assert.deepStrictEqual(c1, { ids: ["nri"], added: true, removed: false, full: false });
  assert.deepStrictEqual(c0, [], "元の配列は変更しない");
  const c3 = L.toggleCompareId(L.toggleCompareId(c1.ids, "orix").ids, "abeam").ids;
  assert.deepStrictEqual(c3, ["nri", "orix", "abeam"]);
  const full = L.toggleCompareId(c3, "ibm");
  assert.strictEqual(full.full, true, "4社目は追加できない");
  assert.deepStrictEqual(full.ids, c3);
  assert.deepStrictEqual(L.toggleCompareId(c3, "orix").ids, ["nri", "abeam"], "解除できる");
  assert.deepStrictEqual(L.replaceCompareId(c3, "orix", "ibm"), ["nri", "ibm", "abeam"], "入れ替えできる");
  assert.deepStrictEqual(L.replaceCompareId(c3, "orix", "nri"), c3, "選択中への入れ替えはしない");
  assert.deepStrictEqual(L.normalizeCompareIds(companies, ["nri", "nri", "存在しない", "orix", "abeam", "ibm"]),
    ["nri", "orix", "abeam"], "重複・存在しないIDを落として上限3社");
  assert.deepStrictEqual(L.normalizeCompareIds(companies, undefined), []);
  // チェックリスト: 未確認項目そのものから作り、推測で増やさない
  const nri = companies.find((c) => c.id === "nri");
  assert.strictEqual(JSON.stringify(L.checklistItemsFor(nri)), JSON.stringify([...nri.unconfirmed]));
  assert.deepStrictEqual(L.checklistItemsFor({ unconfirmed: ["残業", "残業", ""] }), ["残業"]);
  assert.deepStrictEqual(L.checklistItemsFor(null), []);
  const item = nri.unconfirmed[0];
  const checked = L.toggleChecklistItem({}, nri, item);
  assert.deepStrictEqual(checked, { nri: [item] });
  assert.deepStrictEqual(L.toggleChecklistItem(checked, nri, item), {}, "外すと空になる");
  assert.deepStrictEqual(L.toggleChecklistItem({}, nri, "推測で増やした項目"), {}, "未確認項目に無い項目は受け付けない");
  assert.deepStrictEqual(
    L.normalizeChecklists(companies, { nri: [item, item, "推測項目"], "存在しない": ["残業"], orix: "不正" }),
    { nri: [item] }, "保存値の正規化");
  assert.deepStrictEqual(L.normalizeChecklists(companies, undefined), {});
  // 並び替え: 既定は条件マッチ度順、旧値 salary は高い順、年収未確認3社は年収順で末尾
  assert.strictEqual(L.normalizeSortBy("salary"), "salary");
  assert.strictEqual(L.normalizeSortBy("salary-asc"), "salary-asc");
  assert.strictEqual(L.normalizeSortBy("不正な値"), "match");
  assert.strictEqual(L.normalizeSortBy(undefined), "match");
  const basePrefs = {
    keyword: "", jobAxes: [], industries: [], ranks: [], hqPrefectures: [], locationPref: "any",
    transferPref: "any", overtimeMax: null, salaryMin: 450,
    englishPref: "any", discretionPref: "any", includeUnknown: true, sortBy: "match",
  };
  const all = L.filterCompanies(companies, basePrefs);
  assert.strictEqual(all.length, 2200);
  const bySalaryDesc = L.sortConditionResults(all, "salary");
  const salariesDesc = bySalaryDesc.map((r) => r.company.salary);
  assert.strictEqual(JSON.stringify(salariesDesc.slice(-3)), "[null,null,null]", "年収未確認3社は高い順でも末尾");
  const knownDesc = salariesDesc.filter((v) => v != null);
  assert.ok(knownDesc.every((v, i) => i === 0 || knownDesc[i - 1] >= v), "高い順に並ぶ");
  const bySalaryAsc = L.sortConditionResults(all, "salary-asc");
  const salariesAsc = bySalaryAsc.map((r) => r.company.salary);
  assert.strictEqual(JSON.stringify(salariesAsc.slice(-3)), "[null,null,null]", "年収未確認3社は低い順でも末尾");
  const knownAsc = salariesAsc.filter((v) => v != null);
  assert.ok(knownAsc.every((v, i) => i === 0 || knownAsc[i - 1] <= v), "低い順に並ぶ");
  assert.strictEqual(knownAsc[0], Math.min(...knownDesc));
  // 情報の揃い具合順（情報カバー率の高い順）
  const condPrefs = { ...basePrefs, salaryMin: L.INITIAL_SALARY_MIN, englishPref: "none-confirmed" };
  const byCoverage = L.sortConditionResults(L.filterCompanies(companies, condPrefs), "coverage");
  assert.ok(byCoverage.every((r, i) => i === 0 || byCoverage[i - 1].evaluation.coverage >= r.evaluation.coverage),
    "情報カバー率の高い順に並ぶ");
  // 会社名順
  const byName = L.sortConditionResults(all, "name");
  assert.ok(byName.every((r, i) => i === 0 || byName[i - 1].company.name.localeCompare(r.company.name, "ja") <= 0),
    "会社名順に並ぶ");
  // 既定（match）の並びは従来どおりマッチ度→情報カバー率
  const byMatch = L.sortConditionResults(L.filterCompanies(companies, condPrefs), "match");
  assert.ok(byMatch.every((r, i) => {
    if (i === 0) return true;
    const prev = byMatch[i - 1].evaluation, cur = r.evaluation;
    const pm = prev.matchRate == null ? -1 : prev.matchRate;
    const cm = cur.matchRate == null ? -1 : cur.matchRate;
    return pm > cm || (pm === cm && prev.coverage >= cur.coverage);
  }), "既定の並びはマッチ度→情報カバー率");
  // B→A書き出しに比較選択・チェック状態等の個人情報を混ぜない
  const payload = L.buildExportPayload([nri], { exportedAt: "2026-12-22", checkedAt: meta.confirmedAt });
  assert.deepStrictEqual(Object.keys(payload).sort(), ["companies", "exportedAt", "schemaVersion", "source"]);
  for (const key of ["compareIds", "checklists", "favorites", "profile", "sortBy"]) {
    assert.ok(!(key in payload.companies[0]), key + " を書き出しに含めない");
  }
  // UI: 比較画面・並び替え選択肢・チェックリスト・外部送信なしの明記
  const app = fs.readFileSync(path.join(__dirname, "../js/app.js"), "utf8");
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(html.includes('data-view="compare"') && html.includes('href="#view/compare"'), "比較画面と導線");
  assert.ok(html.includes("数値の大小で優劣や合否を断定する表ではありません"), "勝敗を断定しない明記");
  for (const v of ["coverage", "salary", "salary-asc", "name"]) {
    assert.ok(html.includes('<option value="' + v + '">'), "並び替え選択肢 " + v);
  }
  assert.ok(html.includes("平均年収が未確認の企業（3社）は、年収順（高い順・低い順とも）では末尾"), "年収未確認の扱いを明記");
  assert.ok(app.includes("次に確認すること") && app.includes("data-checklist-item"), "確認チェックリスト");
  assert.ok(app.includes("外部へ送信されません"), "外部送信なしを明記");
  assert.ok(app.includes("compareIds: []") && app.includes("checklists: {}"), "プロフィールごとの初期値");
  assert.ok(app.includes("normalizeCompareIds") && app.includes("normalizeChecklists"), "保存値の正規化");
  // 件数不変
  const initialPrefs = { ...basePrefs, salaryMin: L.INITIAL_SALARY_MIN };
  assert.strictEqual(L.filterCompanies(companies, initialPrefs).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { ...initialPrefs, ...L.HARUMA_PRESET }).length, 277);
});

ok("v0.20.2: 本社所在地に一本化（勤務地UI・判定の廃止・旧保存値の無視・件数不変）", () => {
  // 地域区分は本社所在地フィルター用に6地域・47都道府県すべてを維持
  assert.strictEqual(L.PREFECTURE_REGIONS.length, 6);
  assert.strictEqual(L.ALL_PREFECTURES.length, 47);
  assert.strictEqual(new Set(L.ALL_PREFECTURES).size, 47, "都道府県の重複なし");
  assert.deepStrictEqual(L.PREFECTURE_REGIONS.map((r) => r.region),
    ["北海道・東北", "関東", "中部", "関西", "中国・四国", "九州・沖縄"]);
  assert.strictEqual(L.HQ_REGIONS, L.PREFECTURE_REGIONS, "本社所在地の地域区分");
  // 勤務地分類のデータ自体は残す（企業詳細・チェックリストで確認するため）
  const catCount = (cat) => companies.filter((c) => c.locationCat === cat).length;
  assert.strictEqual(catCount("tokyo-kanagawa"), 8);
  assert.strictEqual(catCount("tokyo-possible"), 7);
  assert.strictEqual(catCount("nationwide"), 7);
  assert.strictEqual(catCount("unknown"), 2178);
  // 勤務地の希望の判定関数は廃止
  assert.strictEqual(L.evaluateLocation, undefined);
  assert.strictEqual(L.migrateLocationPref, undefined);
  assert.strictEqual(L.normalizeLocationSelection, undefined);
  // 旧保存値が prefs に残っていても無視され、判定・絞り込みに影響しない
  const basePrefs = {
    keyword: "", jobAxes: [], industries: [], ranks: [], hqPrefectures: [],
    transferPref: "any", overtimeMax: null, salaryMin: 450,
    englishPref: "any", discretionPref: "any", includeUnknown: true, sortBy: "match",
  };
  const legacyPrefs = { ...basePrefs, locationPrefectures: ["大阪府"], locationPref: "tokyo-kanagawa" };
  assert.strictEqual(L.filterCompanies(companies, legacyPrefs).length, 2200, "旧保存値で絞り込まれない");
  const tokyoCat = companies.find((c) => c.locationCat === "tokyo-kanagawa");
  const legacyEv = L.evaluateConditions(tokyoCat, legacyPrefs);
  assert.ok(!legacyEv.checks.some((c) => c.key === "location"), "勤務地チェックは判定に含めない");
  // はるまプリセットは勤務地・本社所在地の条件なしで78社を維持
  // （本社を東京・神奈川に絞ると61社まで減り、東京勤務可能性のある地方本社企業まで落とすため）
  assert.ok(!("locationPrefectures" in L.HARUMA_PRESET), "勤務地条件を持たない");
  assert.ok(!("locationPref" in L.HARUMA_PRESET), "旧形式を持たない");
  assert.ok(!("hqPrefectures" in L.HARUMA_PRESET), "本社所在地条件を持たない");
  const initialPrefs = { ...basePrefs, salaryMin: L.INITIAL_SALARY_MIN };
  assert.strictEqual(L.filterCompanies(companies, { ...initialPrefs, ...L.HARUMA_PRESET }).length, 277);
  assert.strictEqual(L.filterCompanies(companies,
    { ...initialPrefs, ...L.HARUMA_PRESET, hqPrefectures: ["東京都", "神奈川県"] }).length, 171,
    "本社東京・神奈川に絞った場合の件数（採用しない根拠）");
  // UI: 地域UIは本社所在地だけ。勤務地の希望UIは無い
  const app = fs.readFileSync(path.join(__dirname, "../js/app.js"), "utf8");
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(html.includes('id="hqRegionChips"') && html.includes('id="hqPrefectureChips"'), "本社所在地UI");
  assert.ok(!html.includes("勤務地の希望"), "勤務地の希望UIは廃止");
  assert.ok(!html.includes('id="locationRegionChips"') && !html.includes('id="locationPrefectureChecks"'),
    "勤務地の地域UIは無い");
  assert.strictEqual((html.match(/<legend>本社所在地<\/legend>/g) || []).length, 1, "地域UIは1つだけ");
  assert.ok(html.includes("本社は勤務地・配属先とは限りません。勤務地・配属先は企業詳細で確認できます"),
    "本社所在地フィルターの簡潔な案内");
  assert.ok(!app.includes("renderLocationChips") && !app.includes("data-location-prefecture"),
    "勤務地UIの描画・ハンドラは無い");
  assert.ok(app.includes("stripLegacyLocationPrefs") &&
    app.includes("delete prefs.locationPrefectures") && app.includes("delete prefs.locationPref"),
    "旧保存値は読み込み時に無視して保存時に消える");
  // 企業詳細の勤務地表示とチェックリストは維持
  assert.ok(app.includes('"<dt>勤務地</dt><dd>" + esc(c.locationLabel)'), "企業詳細の勤務地表示を維持");
  assert.ok(app.includes("次に確認すること") && app.includes("data-checklist-item"), "確認チェックリストを維持");
  assert.ok(app.includes("比較項目の列は固定表示です"), "比較表ヒントの文言を維持");
  // ヘッダー右上のプロフィールボタン（現在のプロフィール名表示・ナビ／入口カードの段ずれ解消）
  assert.ok(html.includes('class="profile-button" href="#view/profile" data-nav="profile"'), "右上プロフィールボタン");
  assert.ok(html.includes('id="activeProfileName"') && html.includes('id="activeProfileInitial"'),
    "現在のプロフィール名と頭文字を表示");
  assert.ok(!html.includes('class="profile-line"'), "旧プロフィール行は廃止");
  assert.strictEqual((html.match(/class="entry-card"/g) || []).length, 4, "入口カードは4枚で段ずれなし");
  assert.ok(!html.includes('<a class="entry-card" href="#view/profile">'), "プロフィールの入口カードは廃止");
  assert.strictEqual((html.match(/data-nav="profile"/g) || []).length, 1, "プロフィール導線は右上ボタンだけ");
  const css = fs.readFileSync(path.join(__dirname, "../css/style.css"), "utf8");
  assert.ok(css.includes(".header-top") && css.includes(".profile-button") && css.includes("@media (max-width: 600px)"),
    "右上ボタンのレイアウトとスマホ対応");
  assert.ok(app.includes('$("activeProfileInitial").textContent'), "プロフィール切り替えで頭文字も更新");
  // 件数不変（初期164・450万円で300・はるま78）
  assert.strictEqual(L.filterCompanies(companies, initialPrefs).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, basePrefs).length, 2200);
  assert.ok(meta.dataVersion && meta.changelog[0].version === meta.dataVersion, "バージョン整合");
});

ok("v0.21.0: 探しやすさパック（キーワード検索・保存した条件・プロフィール入出力・件数不変）", () => {
  const base = { ...L.defaultConditionPrefs(), salaryMin: 450 };
  // キーワード: 全角/半角・大文字小文字・カタカナ/ひらがなのゆれを吸収
  assert.strictEqual(L.normalizeSearchText("ＳａａＳ"), "saas");
  assert.strictEqual(L.filterCompanies(companies, { ...base, keyword: "ＳａａＳ" }).length, 72);
  assert.strictEqual(L.filterCompanies(companies, { ...base, keyword: "saas" }).length, 72);
  assert.strictEqual(L.filterCompanies(companies, { ...base, keyword: "リソナ" }).length, 1);
  assert.strictEqual(L.filterCompanies(companies, { ...base, keyword: "りそな" }).length, 1);
  // 業種・本社都道府県でも引ける。他条件とAND、複数語もAND
  assert.strictEqual(L.filterCompanies(companies, { ...base, keyword: "地方銀行" }).length, 53);
  assert.strictEqual(L.filterCompanies(companies, { ...base, keyword: "大阪府" }).length, 312);
  const osakaBanks = companies.filter((c) => c.industry === "地方銀行" && c.hq.startsWith("大阪府")).length;
  // 紀陽銀行は概要に「大阪府を主要営業エリアとする地方銀行」とあるため、本社が和歌山県でも両語に一致する
  assert.strictEqual(
    L.filterCompanies(companies, { ...base, keyword: "地方銀行 大阪府" }).length, osakaBanks + 1);
  assert.strictEqual(
    L.filterCompanies(companies, { ...base, keyword: "大阪府", jobAxes: ["金融"] }).length,
    companies.filter((c) => c.hq.startsWith("大阪府") && c.jobAxes.includes("金融")).length + 1); // 紀陽銀行の概要一致分
  assert.strictEqual(L.filterCompanies(companies, { ...base, keyword: "存在しないキーワードxyz" }).length, 0);
  // 条件の正規化: 存在しない軸・業種・ランク・都道府県・不正な列挙値を落とす
  const qualIds = qualifications.map((q) => q.id);
  const snap = L.normalizeConditionSnapshot(companies, {
    prefs: { keyword: "金融", jobAxes: ["金融", "存在しない軸"], industries: ["地方銀行", "存在しない業種"],
      ranks: ["S", "X"], hqPrefectures: ["大阪府", "存在しない県"], salaryMin: 800,
      transferPref: "不正", sortBy: "不正", locationPref: "tokyo-kanagawa" },
    qualStatus: { tocfl: "保有", toeic: "不正な状態", unknownQual: "保有" },
    toeicScore: 1200, mode: "qualification", qualId: "toeic", qualApplyConditions: true,
  }, qualIds);
  assert.deepStrictEqual(snap.prefs.jobAxes, ["金融"]);
  assert.deepStrictEqual(snap.prefs.industries, ["地方銀行"]);
  assert.deepStrictEqual(snap.prefs.ranks, ["S"]);
  assert.deepStrictEqual(snap.prefs.hqPrefectures, ["大阪府"]);
  assert.strictEqual(snap.prefs.transferPref, "any");
  assert.strictEqual(snap.prefs.sortBy, "match");
  assert.ok(!("locationPref" in snap.prefs), "旧保存キーは持ち込まない");
  assert.deepStrictEqual(snap.qualStatus, { tocfl: "保有" });
  assert.strictEqual(snap.toeicScore, 900, "TOEICは上限に丸める");
  // 保存した条件: 正規化（名前なし・重複IDを落とす）と同名上書き
  const saved = L.normalizeSavedConditions(companies, [
    { id: "a", name: "関西の金融", prefs: { salaryMin: 800 } },
    { id: "a", name: "重複ID", prefs: {} },
    { id: "b", name: "  ", prefs: {} },
    "不正な要素",
  ], qualIds);
  assert.strictEqual(saved.length, 1);
  assert.strictEqual(saved[0].prefs.salaryMin, 800);
  const up1 = L.upsertSavedCondition(saved, { id: "new", name: "関西の金融", prefs: { salaryMin: 700 } });
  assert.strictEqual(up1.replaced, true);
  assert.strictEqual(up1.list.length, 1);
  assert.strictEqual(up1.list[0].id, "a", "上書き時は元のIDを保つ");
  assert.strictEqual(saved[0].prefs.salaryMin, 800, "元の配列は変更しない");
  const up2 = L.upsertSavedCondition(saved, { id: "c", name: "別の条件", prefs: {} });
  assert.strictEqual(up2.replaced, false);
  assert.strictEqual(up2.list.length, 2);
  // プロフィール書き出し→読み込み: 往復で中身が保たれ、同名は別名になる
  const profile = {
    name: "関西希望", kind: "custom",
    prefs: { ...L.defaultConditionPrefs(), keyword: "大阪府", salaryMin: 800 },
    qualStatus: { tocfl: "保有" }, toeicScore: 650,
    favorites: ["nri", "存在しない企業"], compareIds: ["nri", "orix"],
    checklists: { nri: [companies.find((c) => c.id === "nri").unconfirmed[0]] },
    savedConditions: saved,
  };
  const payload = L.buildProfileExport(profile, "2026-12-22");
  assert.strictEqual(payload.format, "company-match-finder-profile");
  assert.ok(!("companies" in payload), "B→A形式とは別物");
  const imported = L.parseProfileImport(companies, payload, qualIds, ["標準（大衆向け）", "はるま"]);
  assert.strictEqual(imported.ok, true);
  assert.strictEqual(imported.renamed, false);
  assert.strictEqual(imported.profile.kind, "custom");
  assert.strictEqual(imported.profile.prefs.keyword, "大阪府");
  assert.deepStrictEqual(imported.profile.favorites, ["nri"], "存在しない企業IDは落とす");
  assert.deepStrictEqual(imported.profile.compareIds, ["nri", "orix"]);
  assert.strictEqual(imported.profile.savedConditions.length, 1);
  const renamed = L.parseProfileImport(companies, payload, qualIds, ["関西希望", "関西希望（読み込み）"]);
  assert.strictEqual(renamed.ok, true);
  assert.strictEqual(renamed.renamed, true);
  assert.strictEqual(renamed.profile.name, "関西希望（読み込み2）", "同名は上書きせず別名");
  // 不正ファイルは拒否する（既存データを壊さない前提）
  for (const bad of [null, "文字列", {}, { format: "other", schemaVersion: 1, profile: { name: "x" } },
    { format: "company-match-finder-profile", schemaVersion: 99, profile: { name: "x" } },
    { format: "company-match-finder-profile", schemaVersion: 1, profile: { name: " " } },
    { format: "company-match-finder-profile", schemaVersion: 1 }]) {
    assert.strictEqual(L.parseProfileImport(companies, bad, qualIds, []).ok, false);
  }
  // B→A書き出しに検索語・保存条件・プロフィール情報を含めない
  const exportPayload = L.buildExportPayload(companies.slice(0, 3), { exportedAt: "2026-12-22" });
  const exportText = JSON.stringify(exportPayload);
  for (const key of ["keyword", "savedConditions", "favorites", "qualStatus", "checklists"]) {
    assert.ok(!exportText.includes('"' + key + '"'), "書き出しに " + key + " を含めない");
  }
  // UI: 結果一覧の検索欄・保存した条件・プロフィール入出力と個人情報の明示
  const app = fs.readFileSync(path.join(__dirname, "../js/app.js"), "utf8");
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(html.includes('id="keyword"') && html.includes('id="resultsKeyword"'), "検索欄はフィルターと結果一覧の両方");
  assert.ok(html.includes('id="savedConditionName"') && html.includes('id="saveConditionBtn"'), "条件の名前付き保存");
  assert.ok(html.includes("保存先は現在のプロフィールごとにこのブラウザの中だけ"), "保存先と外部送信なしを明記");
  assert.ok(html.includes('id="exportProfileBtn"') && html.includes('id="importProfileFile"'), "プロフィール入出力");
  assert.ok(html.includes("個人情報が含まれるため、取り扱いに注意"), "個人情報を含む旨を明記");
  assert.ok(html.includes("上書きせず、「〜（読み込み）」という別名で追加"), "同名時の扱いを明記");
  assert.ok(app.includes("parseProfileImport") && app.includes("buildProfileExport"), "入出力の検証と書き出し");
  assert.ok(app.includes("既存のプロフィールは変更していません"), "不正ファイル時の案内");
  // 件数不変（初期164・450万円で300・はるま78・TOCFL B2で7社）
  assert.strictEqual(L.filterCompanies(companies, L.defaultConditionPrefs()).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, base).length, 2200);
  assert.strictEqual(
    L.filterCompanies(companies, { ...L.defaultConditionPrefs(), ...L.HARUMA_PRESET }).length, 277);
  assert.strictEqual(L.qualificationPickup(companies, "tocfl").length, 7);
  assert.ok(meta.changelog.some((e) => e.version === "0.21.0"), "v0.21.0の履歴を残す");
});

ok("v0.22.0: 公開準備パック（低推奨修正・鮮度バッジ・利用条件・件数不変）", () => {
  const qualIds = qualifications.map((q) => q.id);
  const base = { ...L.defaultConditionPrefs(), salaryMin: 450 };
  // 保存した条件の上限: 50件で新しい名前は追加せず limitReached、同名上書きは可能
  assert.strictEqual(L.SAVED_CONDITION_LIMIT, 50);
  const full = Array.from({ length: 50 }, (_, i) => ({ id: "s" + i, name: "条件" + i, prefs: {} }));
  const blocked = L.upsertSavedCondition(full, { id: "new", name: "51件目", prefs: {} });
  assert.strictEqual(blocked.limitReached, true);
  assert.strictEqual(blocked.replaced, false);
  assert.strictEqual(blocked.list.length, 50, "上限では追加しない（黙って落とさない）");
  const overwrite = L.upsertSavedCondition(full, { id: "new", name: "条件0", prefs: { salaryMin: 800 } });
  assert.strictEqual(overwrite.limitReached, false);
  assert.strictEqual(overwrite.replaced, true);
  assert.strictEqual(overwrite.list.length, 50);
  assert.strictEqual(overwrite.list[0].id, "s0");
  // プロフィール書き出しにモード情報を含め、読み込みで復元する
  const profile = {
    name: "資格モード希望", kind: "custom",
    prefs: { ...L.defaultConditionPrefs(), keyword: "大阪府" },
    qualStatus: { toeic: "取得予定" }, toeicScore: 700,
    mode: "qualification", qualId: "toeic", qualApplyConditions: true,
    favorites: ["nri"], compareIds: [], checklists: {}, savedConditions: [],
  };
  const payload = L.buildProfileExport(profile, "2026-12-22");
  assert.strictEqual(payload.profile.mode, "qualification");
  assert.strictEqual(payload.profile.qualId, "toeic");
  assert.strictEqual(payload.profile.qualApplyConditions, true);
  const imported = L.parseProfileImport(companies, payload, qualIds, []);
  assert.strictEqual(imported.ok, true);
  assert.strictEqual(imported.profile.mode, "qualification", "モードを復元");
  assert.strictEqual(imported.profile.qualId, "toeic", "資格選択を復元");
  assert.strictEqual(imported.profile.qualApplyConditions, true, "併用フラグを復元");
  // 旧形式（モード情報なし）も読み込めて既定値で補う。不正なモード値は既定に戻す
  const legacy = JSON.parse(JSON.stringify(payload));
  delete legacy.profile.mode; delete legacy.profile.qualId; delete legacy.profile.qualApplyConditions;
  const legacyImported = L.parseProfileImport(companies, legacy, qualIds, []);
  assert.strictEqual(legacyImported.ok, true, "旧形式ファイルも読み込める");
  assert.strictEqual(legacyImported.profile.mode, "condition");
  assert.strictEqual(legacyImported.profile.qualApplyConditions, false);
  const badMode = JSON.parse(JSON.stringify(payload));
  badMode.profile.mode = "不正"; badMode.profile.qualId = "存在しない資格";
  const badImported = L.parseProfileImport(companies, badMode, qualIds, []);
  assert.strictEqual(badImported.profile.mode, "condition");
  assert.ok(qualIds.includes(badImported.profile.qualId));
  // データ鮮度: 確認日から90日超で要再確認（境界・不正日付・実データ）
  assert.strictEqual(L.STALE_AFTER_DAYS, 90);
  assert.deepStrictEqual(
    (({ days, stale }) => ({ days, stale }))(L.freshnessInfo("2026-12-22", "2026-12-22")),
    { days: 0, stale: false });
  assert.strictEqual(L.freshnessInfo("2026-09-23", "2026-12-22").days, 90);
  assert.strictEqual(L.isStaleChecked("2026-09-23", "2026-12-22"), false, "90日ちょうどはまだ付けない");
  assert.strictEqual(L.isStaleChecked("2026-09-22", "2026-12-22"), true, "91日で要再確認");
  assert.strictEqual(L.freshnessInfo("未確認", "2026-12-22").days, null);
  assert.strictEqual(L.isStaleChecked(null, "2026-12-22"), false, "読めない日付は推測で古いとしない");
  assert.strictEqual(L.isStaleChecked("2026-02-30", "2026-12-22"), false, "存在しない日付は弾く");
  assert.strictEqual(L.staleCompanyCount(companies, "2026-12-22"), 0,
    "2026-12-22時点で要再確認は0社（確認日は2026-12-21/22）");
  assert.strictEqual(L.staleCompanyCount(companies, "2027-03-25"), 850,
    "将来日では全社が要再確認になる");
  // UI文言: 二本社制・概要検索・上限案内・利用条件・メタ情報
  const app = fs.readFileSync(path.join(__dirname, "../js/app.js"), "utf8");
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const css = fs.readFileSync(path.join(__dirname, "../css/style.css"), "utf8");
  assert.ok(html.includes("二本社制等の企業は代表本社の所在地で数えます"), "二本社制の数え方を明記");
  assert.ok(html.includes("本社所在地・概要で部分一致"), "概要も検索対象と明記");
  assert.ok(html.includes("保存できる条件はプロフィールごとに50件まで"), "保存上限を明記");
  assert.ok(app.includes("limitReached") && app.includes("不要な保存条件を削除するか、同名で上書き"),
    "上限到達時の案内");
  assert.ok(app.includes("hqClosedRegions") && app.includes("aria-expanded"),
    "選択中でも地域チップを閉じられる");
  assert.ok(app.includes("staleBadgeHTML") && app.includes("要再確認（確認日から"), "鮮度バッジ");
  assert.ok(html.includes("利用条件・データ方針"), "利用条件セクション");
  for (const phrase of ["平均年収は全社員平均です", "出典と確認日を明示します",
    "合否・適性は断定しません", "本社所在地は勤務地・配属先とは限りません",
    "情報の正確性・最新性は保証しません", "個人情報はブラウザ内のみに保存します",
    "プロフィール書き出しファイルには個人情報が含まれます", "自動で最新化することはありません"]) {
    assert.ok(html.includes(phrase), "利用条件: " + phrase);
  }
  assert.ok(html.includes('name="description"') && html.includes('property="og:title"'),
    "メタ情報の下準備");
  assert.ok(html.includes('rel="canonical" href="https://haruma0328.github.io/company-match-finder/"') &&
    html.includes('property="og:url"') && html.includes('property="og:image"'),
    "公開URL確定後のcanonical/og:url/og:image（工程4）");
  assert.ok(html.includes("© 2026 Haruma Hiraoka. All rights reserved."), "著作権表記");
  assert.ok(css.includes(".stale-badge") && css.includes(".terms") &&
    css.includes("grid-auto-rows: 1fr"), "バッジ・利用条件・入口カード高さ");
  // B→A書き出しにモード情報・個人情報を含めない
  const exportText = JSON.stringify(L.buildExportPayload(companies.slice(0, 3),
    { exportedAt: "2026-12-22" }));
  for (const key of ["mode", "qualId", "qualApplyConditions", "savedConditions", "favorites"]) {
    assert.ok(!exportText.includes('"' + key + '"'), "書き出しに " + key + " を含めない");
  }
  // 件数不変（初期164・450万円で300・はるま78・TOCFL B2で7社）
  assert.strictEqual(L.filterCompanies(companies, L.defaultConditionPrefs()).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, base).length, 2200);
  assert.strictEqual(
    L.filterCompanies(companies, { ...L.defaultConditionPrefs(), ...L.HARUMA_PRESET }).length, 277);
  assert.strictEqual(L.qualificationPickup(companies, "tocfl").length, 7);
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
});


ok("第15バッチ: 20社追加（当時320社）・450〜700万円帯10社・全国バランス・薄い軸補強・出典は有報原文・未評価", () => {
  const batch15Ids = ["alpha-systems", "stmn", "wantedly", "quick", "coconala",
    "raccoon-holdings", "boutix", "careerlink", "tsumugu-holdings", "kiyo-bank",
    "tokyo-tatemono", "sumitomo-forestry", "trend-micro", "yamaha", "horiba",
    "plaid", "hokuyo-bank", "77-bank", "iyogin-holdings", "okinawa-fg"];
  const batch15 = companies.filter((c) => batch15Ids.includes(c.id));
  assert.strictEqual(batch15.length, 20);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch15.filter((c) => c.salary >= 450 && c.salary < 700).length, 10);
  assert.strictEqual(batch15.filter((c) => c.salary >= 700).length, 10);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: 450, includeUnknown: true }).length, 2200);
  for (const c of batch15) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id + " officialUrlはhttps");
    assert.ok(c.sourceUrls.every((u) => /^https:\/\//.test(u)), c.id + " 出典は全てhttps");
    assert.strictEqual(c.rank, null, c.id);
    assert.deepStrictEqual(Object.keys(c.qualLinks || {}), [], c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id + " scores未評価");
    assert.ok(["2026-12-22", "2026-12-24"].includes(c.checkedAt), c.id + " checkedAt=" + c.checkedAt);
    assert.deepStrictEqual([...c.unconfirmed],
      ["勤務地・配属", "転勤・海外駐在", "残業", "英語要件", "裁量・成長環境", "29卒要項"], c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id + " 本社≠勤務地を明示");
  }
  // 出典: EDINET原文PDF直リンク18社・公式サイト掲載の有報PDF2社
  const edinet = batch15.filter((c) =>
    /^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]));
  assert.strictEqual(edinet.length, 18);
  const byId = (id) => companies.find((c) => c.id === id);
  assert.ok(byId("horiba").sourceUrls[0].startsWith("https://static.horiba.com/"));
  assert.ok(byId("okinawa-fg").sourceUrls[0].startsWith("https://www.okinawafg.co.jp/"));
  // 全国バランス: 第15バッチ追加20社の代表本社は東京9社・北海道2社・その他9県各1社（全社件数は第16バッチ追加後の現在値）
  assert.strictEqual(batch15.filter((c) => c.hq.startsWith("東京都")).length, 9);
  assert.strictEqual(batch15.filter((c) => c.hq.startsWith("北海道")).length, 2);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("東京都")).length, 902);
  assert.strictEqual(new Set(companies.map((c) => L.prefectureOfHq(c.hq))).size, 47);
  // 薄い軸の補強
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("SaaS")).length, 71);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("金融")).length, 135);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("法人営業・ソリューション営業")).length, 287);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("建設・不動産")).length, 179);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("ITコンサル・上流SIer")).length, 129);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("コンサル")).length, 33);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("メーカー")).length, 953);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("総合商社")).length, 8);
  // 持株会社は最大人員会社の参考値を併記
  for (const [id, ref] of [["raccoon-holdings", "636.5万円"], ["tsumugu-holdings", "522.6万円"],
    ["iyogin-holdings", "752.6万円"], ["okinawa-fg", "582.9万円"]]) {
    assert.ok(byId(id).salaryNote.includes("最大人員会社") && byId(id).salaryNote.includes(ref), id);
  }
  // 算出対象の特殊性・将来の条件付き事実の明示
  assert.ok(byId("careerlink").salaryNote.includes("就業スタッフ（登録型雇用労働者）は含まれない"));
  assert.ok(byId("trend-micro").salaryNote.includes("ストックオプションによる株式報酬費用は除く"));
  assert.ok(byId("plaid").salaryNote.includes("2025年9月期"));
  assert.ok(byId("iyogin-holdings").salaryNote.includes("許認可等が前提"));
  assert.ok(byId("tsumugu-holdings").salaryNote.includes("2026年9月29日に商号"));
  // はるまプロフィール（第16バッチ追加後の現在値）
  assert.strictEqual(
    L.filterCompanies(companies, { ...L.defaultConditionPrefs(), ...L.HARUMA_PRESET }).length, 277);
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[47].change.includes("第15バッチ"));
});

ok("第16バッチ: 20社追加（当時340社）・450〜700万円帯10社・全国バランス・薄い軸補強・出典はEDINET原文・未評価", () => {
  const batch16Ids = ["towa-pharmaceutical", "business-coach", "lancers", "medical-ikkou-group",
    "enigmo", "rokko-butter", "skymark", "joyfull", "jms", "hachiban",
    "yondenko", "okinawa-electric", "ain-holdings", "system-support-holdings", "sysmex",
    "jr-west", "rohto", "ctie", "okinawa-cellular", "visional"];
  const batch16 = companies.filter((c) => batch16Ids.includes(c.id));
  assert.strictEqual(batch16.length, 20);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch16.filter((c) => c.salary >= 450 && c.salary < 700).length, 10);
  assert.strictEqual(batch16.filter((c) => c.salary >= 700).length, 10);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: 450, includeUnknown: true }).length, 2200);
  for (const c of batch16) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id + " officialUrlはhttps");
    assert.ok(c.sourceUrls.every((u) => /^https:\/\//.test(u)), c.id + " 出典は全てhttps");
    assert.strictEqual(c.rank, null, c.id);
    assert.deepStrictEqual(Object.keys(c.qualLinks || {}), [], c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id + " scores未評価");
    assert.ok(["2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"].includes(c.checkedAt), c.id + " checkedAt=" + c.checkedAt);
    assert.deepStrictEqual([...c.unconfirmed],
      ["勤務地・配属", "転勤・海外駐在", "残業", "英語要件", "裁量・成長環境", "29卒要項"], c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id + " 本社≠勤務地を明示");
  }
  // 出典: 全20社EDINET原文PDF直リンク
  const edinet = batch16.filter((c) =>
    /^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]));
  assert.strictEqual(edinet.length, 20);
  const byId = (id) => companies.find((c) => c.id === id);
  // 全国バランス: 追加20社の本社は東京6社・大阪3社・兵庫2社・石川2社・沖縄2社・その他5県各1社、全340社で東京166社（48.8%）
  assert.strictEqual(batch16.filter((c) => c.hq.startsWith("東京都")).length, 6);
  assert.strictEqual(batch16.filter((c) => c.hq.startsWith("大阪府")).length, 3);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("東京都")).length, 902);
  assert.strictEqual(new Set(companies.map((c) => L.prefectureOfHq(c.hq))).size, 47);
  // 薄い軸の補強（コンサル・ITコンサル・建設・不動産・SaaS）
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("コンサル")).length, 33);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("ITコンサル・上流SIer")).length, 129);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("建設・不動産")).length, 179);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("SaaS")).length, 71);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("総合商社")).length, 8);
  // 持株会社は最大人員会社の参考値または記載なしを併記
  for (const [id, ref] of [["ain-holdings", "461.0万円"], ["system-support-holdings", "563.1万円"],
    ["visional", "723.0万円"]]) {
    assert.ok(byId(id).salaryNote.includes("最大人員会社") && byId(id).salaryNote.includes(ref), id);
  }
  assert.ok(byId("medical-ikkou-group").salaryNote.includes("最大人員会社") &&
    byId("medical-ikkou-group").salaryNote.includes("記載はない"));
  assert.ok(byId("business-coach").salaryNote.includes("最大人員会社") &&
    byId("business-coach").salaryNote.includes("別掲はない"));
  // 算出対象の特殊性・将来の条件付き事実の明示
  assert.ok(byId("skymark").salaryNote.includes("平均年間給与の算出からは除かれている"));
  assert.ok(byId("ain-holdings").salaryNote.includes("通勤手当を含まない"));
  assert.ok(byId("joyfull").salaryNote.includes("2026年10月1日に吸収合併した"));
  assert.ok(byId("sysmex").salaryNote.includes("移転予定"));
  assert.ok(byId("jms").salaryNote.includes("二本社"));
  // はるまプロフィールはコンサル・法人営業・ITコンサル軸の700万円超4社の追加で86社
  assert.strictEqual(
    L.filterCompanies(companies, { ...L.defaultConditionPrefs(), ...L.HARUMA_PRESET }).length, 277);
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[46].change.includes("第16バッチ"));
});

ok("第17バッチ: 20社追加（当時360社）・450〜700万円帯10社・全国バランス・薄い軸補強・出典はEDINET原文・未評価", () => {
  const batch17Ids = ["toyama-first-bank", "snbl", "ix-knowledge", "gmo-pepabo", "oriental-land",
    "plus-alpha-consulting", "tohoku-bank", "awa-paper", "yamax", "kayac",
    "iwate-bank", "awa-bank", "hirata", "comture", "meiho-facility-works",
    "exeo-group", "kinden", "daidan", "ono-pharmaceutical", "hankyu-hanshin-holdings"];
  const batch17 = companies.filter((c) => batch17Ids.includes(c.id));
  assert.strictEqual(batch17.length, 20);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch17.filter((c) => c.salary >= 450 && c.salary < 700).length, 10);
  assert.strictEqual(batch17.filter((c) => c.salary >= 700).length, 10);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: 450, includeUnknown: true }).length, 2200);
  for (const c of batch17) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id + " officialUrlはhttps");
    assert.ok(c.sourceUrls.every((u) => /^https:\/\//.test(u)), c.id + " 出典は全てhttps");
    assert.strictEqual(c.rank, null, c.id);
    assert.deepStrictEqual(Object.keys(c.qualLinks || {}), [], c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id + " scores未評価");
    assert.ok(["2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"].includes(c.checkedAt), c.id + " checkedAt=" + c.checkedAt);
    assert.deepStrictEqual([...c.unconfirmed],
      ["勤務地・配属", "転勤・海外駐在", "残業", "英語要件", "裁量・成長環境", "29卒要項"], c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id + " 本社≠勤務地を明示");
  }
  const edinet = batch17.filter((c) =>
    /^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]));
  assert.strictEqual(edinet.length, 20);
  const byId = (id) => companies.find((c) => c.id === id);
  // 全国バランス: 追加20社の本社は東京6社・大阪4社・岩手2社・徳島2社・熊本2社・その他4県各1社、全360社で東京172社（47.8%）、45都道府県
  assert.strictEqual(batch17.filter((c) => c.hq.startsWith("東京都")).length, 6);
  assert.strictEqual(batch17.filter((c) => c.hq.startsWith("大阪府")).length, 4);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("東京都")).length, 902);
  assert.strictEqual(new Set(companies.map((c) => L.prefectureOfHq(c.hq))).size, 47);
  // 薄い軸の補強（コンサル・ITコンサル・建設・不動産・SaaS）
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("コンサル")).length, 33);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("ITコンサル・上流SIer")).length, 129);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("建設・不動産")).length, 179);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("SaaS")).length, 71);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("総合商社")).length, 8);
  // 持株会社・算出対象の特殊性・将来の予定の明示
  assert.ok(byId("hankyu-hanshin-holdings").salaryNote.includes("最大人員会社") &&
    byId("hankyu-hanshin-holdings").salaryNote.includes("794.4万円"));
  assert.ok(byId("daidan").salaryNote.includes("無期雇用従業員のみ"));
  assert.ok(byId("ono-pharmaceutical").salaryNote.includes("算入開始"));
  assert.ok(byId("comture").salaryNote.includes("百万円単位"));
  assert.ok(byId("snbl").salaryNote.includes("2本社体制"));
  assert.ok(byId("oriental-land").salaryNote.includes("運航開始予定"));
  assert.ok(byId("plus-alpha-consulting").salaryNote.includes("再確認が望ましい"));
  // はるまプロフィールは金融・ITコンサル・コンサル軸の700万円超4社の追加で90社
  assert.strictEqual(
    L.filterCompanies(companies, { ...L.defaultConditionPrefs(), ...L.HARUMA_PRESET }).length, 277);
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[38].change.includes("第24バッチ"));
});

ok("第18バッチ: 20社追加で380社・450〜700万円帯10社・47都道府県・薄い軸補強・出典はEDINET原文・未評価", () => {
  const batch18Ids = ["okamura-foods", "saibugas-holdings", "tokai-holdings", "ogaki-kyoritsu-bank",
    "atled", "gmo-media", "itmedia", "yamanashi-chuo-bank", "hiroshima-gas", "yamazawa",
    "ringer-hut", "gmo-payment-gateway", "m3", "bengo4", "avant-group",
    "musashino-bank", "toda", "infroneer", "keisei", "ines"];
  const batch18 = companies.filter((c) => batch18Ids.includes(c.id));
  assert.strictEqual(batch18.length, 20);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch18.filter((c) => c.salary >= 450 && c.salary < 700).length, 10);
  assert.strictEqual(batch18.filter((c) => c.salary >= 700).length, 10);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: 450, includeUnknown: true }).length, 2200);
  for (const c of batch18) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id + " officialUrlはhttps");
    assert.ok(c.sourceUrls.every((u) => /^https:\/\//.test(u)), c.id + " 出典は全てhttps");
    assert.strictEqual(c.rank, null, c.id);
    assert.deepStrictEqual(Object.keys(c.qualLinks || {}), [], c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id + " scores未評価");
    assert.ok(["2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"].includes(c.checkedAt), c.id + " checkedAt=" + c.checkedAt);
    assert.deepStrictEqual([...c.unconfirmed],
      ["勤務地・配属", "転勤・海外駐在", "残業", "英語要件", "裁量・成長環境", "29卒要項"], c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id + " 本社≠勤務地を明示");
  }
  const edinet = batch18.filter((c) =>
    /^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]));
  assert.strictEqual(edinet.length, 20);
  const byId = (id) => companies.find((c) => c.id === id);
  // 全国バランス: 第18バッチ追加20社の本社は東京10社・その他10県各1社、47都道府県すべて
  assert.strictEqual(batch18.filter((c) => c.hq.startsWith("東京都")).length, 10);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("東京都")).length, 902);
  assert.strictEqual(new Set(companies.map((c) => L.prefectureOfHq(c.hq))).size, 47);
  assert.ok(byId("okamura-foods").hq.startsWith("青森県"), "未収録だった青森県を追加");
  assert.ok(byId("ringer-hut").hq.startsWith("長崎県"), "未収録だった長崎県を追加（登記上本店基準）");
  // 薄い軸の補強（ITコンサル・建設・不動産・SaaS・インフラ・交通）
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("コンサル")).length, 33);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("ITコンサル・上流SIer")).length, 129);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("建設・不動産")).length, 179);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("SaaS")).length, 71);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("インフラ・交通")).length, 140);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("総合商社")).length, 8);
  // 持株会社・算出対象の特殊性・将来の予定の明示
  assert.ok(byId("avant-group").salaryNote.includes("最大人員会社") &&
    byId("avant-group").salaryNote.includes("620.2万円"));
  assert.ok(byId("infroneer").salaryNote.includes("1,048.5万円"));
  assert.ok(byId("saibugas-holdings").salaryNote.includes("管理職の地位にある者は算定対象に含まれていない"));
  assert.ok(byId("hiroshima-gas").salaryNote.includes("管理職の地位にある者を算定対象に含まない"));
  assert.ok(byId("ogaki-kyoritsu-bank").salaryNote.includes("746.6万円"));
  assert.ok(byId("ringer-hut").salaryNote.includes("最大人員会社の給与は有報に記載なし"));
  assert.ok(byId("bengo4").salaryNote.includes("移転") && byId("bengo4").sourceUrls.length >= 2);
  // はるまプロフィールは第21バッチで98社
  assert.strictEqual(
    L.filterCompanies(companies, { ...L.defaultConditionPrefs(), ...L.HARUMA_PRESET }).length, 277);
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[38].change.includes("第24バッチ"));
});

ok("第19バッチ: 20社追加で400社・450〜700万円帯10社・東京比率低下・薄い軸補強・出典はEDINET原文・未評価", () => {
  const batch19Ids = ["second-retailing", "gakujo", "shuei-yobiko", "tsuchiya-holdings",
    "ichishin-holdings", "haruyama-holdings", "sanyohomes", "cb-asahi", "kyoshin", "aeon-hokkaido",
    "kyocera", "unicharm", "sumitomo-electric", "toto", "kintetsu-group-holdings",
    "seibu-holdings", "seino-holdings", "zenitaka", "saizeriya", "bookoff-group-holdings"];
  const batch19 = companies.filter((c) => batch19Ids.includes(c.id));
  assert.strictEqual(batch19.length, 20);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch19.filter((c) => c.salary >= 450 && c.salary < 700).length, 10);
  assert.strictEqual(batch19.filter((c) => c.salary > 700).length, 10);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: 450, includeUnknown: true }).length, 2200);
  for (const c of batch19) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id + " officialUrlはhttps");
    assert.ok(c.sourceUrls.every((u) => /^https:\/\//.test(u)), c.id + " 出典は全てhttps");
    assert.strictEqual(c.rank, null, c.id);
    assert.deepStrictEqual(Object.keys(c.qualLinks || {}), [], c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id + " scores未評価");
    assert.ok(["2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"].includes(c.checkedAt), c.id + " checkedAt=" + c.checkedAt);
    assert.deepStrictEqual([...c.unconfirmed],
      ["勤務地・配属", "転勤・海外駐在", "残業", "英語要件", "裁量・成長環境", "29卒要項"], c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id + " 本社≠勤務地を明示");
  }
  const edinet = batch19.filter((c) =>
    /^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]));
  assert.strictEqual(edinet.length, 20);
  const byId = (id) => companies.find((c) => c.id === id);
  // 全国バランス: 第19バッチ追加20社の本社は東京2社、全440社で東京202社（45.9%）、47都道府県すべて
  assert.strictEqual(batch19.filter((c) => c.hq.startsWith("東京都")).length, 2);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("東京都")).length, 902);
  assert.strictEqual(new Set(companies.map((c) => L.prefectureOfHq(c.hq))).size, 47);
  // 薄い軸の補強（建設・不動産・インフラ・交通・法人営業）
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("コンサル")).length, 33);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("ITコンサル・上流SIer")).length, 129);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("建設・不動産")).length, 179);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("SaaS")).length, 71);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("インフラ・交通")).length, 140);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("法人営業・ソリューション営業")).length, 287);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("総合商社")).length, 8);
  // 持株会社・算出対象の特殊性・商号変更・登記上本店の明示
  assert.ok(byId("second-retailing").salaryNote.includes("商号変更") &&
    byId("second-retailing").sourceUrls.length >= 2);
  assert.ok(byId("unicharm").locationLabel.includes("登記上本店") &&
    byId("unicharm").locationLabel.includes("東京都港区"));
  assert.ok(byId("zenitaka").salaryNote.includes("総合職"));
  assert.ok(byId("saizeriya").salaryNote.includes("1年以上在籍"));
  assert.ok(byId("kyoshin").salaryNote.includes("変則決算"));
  assert.ok(byId("tsuchiya-holdings").salaryNote.includes("記載なし"));
  assert.ok(byId("kintetsu-group-holdings").salaryNote.includes("640.5万円"));
  assert.ok(byId("bookoff-group-holdings").salaryNote.includes("484.5万円"));
  // はるまプロフィールは第21バッチで98社
  assert.strictEqual(
    L.filterCompanies(companies, { ...L.defaultConditionPrefs(), ...L.HARUMA_PRESET }).length, 277);
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[38].change.includes("第24バッチ"));
});


ok("第20バッチ: 20社追加で420社・450〜700万円帯10社・東京比率維持・薄い軸補強・出典はEDINET原文・未評価", () => {
  const batch20Ids = ["cec", "cmc", "token-corporation", "nihon-joho-create", "hamee", "wacoal-holdings", "livesense", "oisix", "gumi", "klab", "screen-holdings", "panasonic-holdings", "mitsubishi-electric", "heiwa-real-estate", "hazama-ando", "sra-holdings", "simplex-holdings", "yahagi-construction", "gs-yuasa", "takara-holdings"];
  const batch20 = companies.filter((c) => batch20Ids.includes(c.id));
  assert.strictEqual(batch20.length, 20);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch20.filter((c) => c.salary >= 450 && c.salary < 700).length, 10);
  assert.strictEqual(batch20.filter((c) => c.salary > 700).length, 10);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: 450, includeUnknown: true }).length, 2200);
  for (const c of batch20) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id + " officialUrlはhttps");
    assert.ok(c.sourceUrls.every((u) => /^https:\/\//.test(u)), c.id + " 出典は全てhttps");
    assert.strictEqual(c.rank, null, c.id);
    assert.deepStrictEqual(Object.keys(c.qualLinks || {}), [], c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id + " scores未評価");
    assert.ok(["2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"].includes(c.checkedAt), c.id + " checkedAt=" + c.checkedAt);
    assert.deepStrictEqual([...c.unconfirmed],
      ["勤務地・配属", "転勤・海外駐在", "残業", "英語要件", "裁量・成長環境", "29卒要項"], c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id + " 本社≠勤務地を明示");
  }
  const edinet = batch20.filter((c) =>
    /^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]));
  assert.strictEqual(edinet.length, 20);
  const byId = (id) => companies.find((c) => c.id === id);
  // 全国バランス: 追加20社の本社は東京9社、全440社で東京202社（45.9%）、47都道府県すべて
  assert.strictEqual(batch20.filter((c) => c.hq.startsWith("東京都")).length, 9);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("東京都")).length, 902);
  assert.strictEqual(new Set(companies.map((c) => L.prefectureOfHq(c.hq))).size, 47);
  // 薄い軸の補強（コンサル・ITコンサル・建設・不動産・SaaS）
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("コンサル")).length, 33);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("ITコンサル・上流SIer")).length, 129);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("建設・不動産")).length, 179);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("SaaS")).length, 71);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("総合商社")).length, 8);
  // 持株会社・算出対象の特殊性・商号変更・登記上本店の明示
  assert.ok(byId("wacoal-holdings").salaryNote.includes("412.9万円"));
  assert.ok(byId("oisix").salaryNote.includes("商号") && byId("oisix").sourceUrls.length >= 2);
  assert.ok(byId("panasonic-holdings").salaryNote.includes("名証プレミアは2025年11月17日付で上場廃止") &&
    byId("panasonic-holdings").sourceUrls.length >= 2);
  assert.ok(byId("nihon-joho-create").salaryNote.includes("二本社制"));
  assert.ok(byId("cec").salaryNote.includes("百万円単位"));
  assert.ok(byId("livesense").salaryNote.includes("725.8万円"));
  assert.ok(byId("sra-holdings").salaryNote.includes("676.5万円"));
  assert.ok(byId("takara-holdings").salaryNote.includes("697.1万円"));
  // はるまプロフィールはITコンサル・コンサル軸の700万円超2社の追加で98社
  assert.strictEqual(
    L.filterCompanies(companies, { ...L.defaultConditionPrefs(), ...L.HARUMA_PRESET }).length, 277);
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[38].change.includes("第24バッチ"));
});


ok("第21バッチ: 20社追加で440社・450〜700万円帯10社・東京比率低下・薄い軸補強・出典はEDINET原文・未評価", () => {
  const batch21Ids = ["rikudenko", "intloop", "ncd", "alps-giken", "aeon-kyushu", "daiichi", "creek-and-river", "torigoe", "nitto-fuji", "ebara-foods", "yurtec", "chudenko", "itoham-yonekyu-holdings", "asteria", "glico", "house-foods-group", "keihanshin-building", "rise-consulting-group", "bridge-consulting-group", "haseko"];
  const batch21 = companies.filter((c) => batch21Ids.includes(c.id));
  assert.strictEqual(batch21.length, 20);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch21.filter((c) => c.salary >= 450 && c.salary < 700).length, 10);
  assert.strictEqual(batch21.filter((c) => c.salary > 700).length, 10);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: 450, includeUnknown: true }).length, 2200);
  for (const c of batch21) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id + " officialUrlはhttps");
    assert.ok(c.sourceUrls.every((u) => /^https:\/\//.test(u)), c.id + " 出典は全てhttps");
    assert.strictEqual(c.rank, null, c.id);
    assert.deepStrictEqual(Object.keys(c.qualLinks || {}), [], c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id + " scores未評価");
    assert.ok(["2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"].includes(c.checkedAt), c.id + " checkedAt=" + c.checkedAt);
    assert.deepStrictEqual([...c.unconfirmed],
      ["勤務地・配属", "転勤・海外駐在", "残業", "英語要件", "裁量・成長環境", "29卒要項"], c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id + " 本社≠勤務地を明示");
  }
  const edinet = batch21.filter((c) =>
    /^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]));
  assert.strictEqual(edinet.length, 20);
  const byId = (id) => companies.find((c) => c.id === id);
  // 全国バランス: 追加20社の本社は東京9社、全440社で東京202社（45.9%）、47都道府県すべて
  assert.strictEqual(batch21.filter((c) => c.hq.startsWith("東京都")).length, 9);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("東京都")).length, 902);
  assert.strictEqual(new Set(companies.map((c) => L.prefectureOfHq(c.hq))).size, 47);
  // 薄い軸の補強（コンサル・ITコンサル・建設・不動産・SaaS）
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("コンサル")).length, 33);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("ITコンサル・上流SIer")).length, 129);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("建設・不動産")).length, 179);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("SaaS")).length, 71);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("総合商社")).length, 8);
  // 持株会社・算出対象の特殊性・商号変更・合併・二本社制・予定の明示
  assert.ok(byId("house-foods-group").salaryNote.includes("706.6万円"));
  assert.ok(byId("house-foods-group").note.includes("予定として公表") && byId("house-foods-group").sourceUrls.length >= 3);
  assert.ok(byId("itoham-yonekyu-holdings").salaryNote.includes("記載なし"));
  assert.ok(byId("bridge-consulting-group").note.includes("予定として公表") && byId("bridge-consulting-group").sourceUrls.length >= 2);
  assert.ok(byId("ncd").note.includes("社名変更") && byId("ncd").sourceUrls.length >= 2);
  assert.ok(byId("rise-consulting-group").salaryNote.includes("総課税給与額"));
  assert.ok(byId("daiichi").listed.includes("札幌証券取引所"));
  assert.ok(byId("torigoe").listed.includes("福岡証券取引所"));
  // はるまプロフィールはコンサル・ITコンサル軸の700万円超2社の追加で98社
  assert.strictEqual(
    L.filterCompanies(companies, { ...L.defaultConditionPrefs(), ...L.HARUMA_PRESET }).length, 277);
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[38].change.includes("第24バッチ"));
});

ok("第22バッチ: 20社追加で460社・450〜700万円帯10社・東京比率低下・薄い軸補強・出典はEDINET原文・未評価", () => {
  const batch22Ids = ["iwatsuka-seika", "i3-systems", "elecom", "sanco-holdings", "cyber-links", "hokuriku-gas", "onward-holdings", "buffalo", "unitika", "fusic", "keikyu", "keihan-holdings", "hyakugo-bank", "kagome", "monotaro", "takasago-thermal", "prored-partners", "ondeck", "nipponham", "densan"];
  const batch22 = companies.filter((c) => batch22Ids.includes(c.id));
  assert.strictEqual(batch22.length, 20);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch22.filter((c) => c.salary >= 450 && c.salary < 700).length, 10);
  assert.strictEqual(batch22.filter((c) => c.salary > 700).length, 10);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: 450, includeUnknown: true }).length, 2200);
  for (const c of batch22) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id + " officialUrlはhttps");
    assert.ok(c.sourceUrls.every((u) => /^https:\/\//.test(u)), c.id + " 出典は全てhttps");
    assert.strictEqual(c.rank, null, c.id);
    assert.deepStrictEqual(Object.keys(c.qualLinks || {}), [], c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id + " scores未評価");
    assert.ok(["2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"].includes(c.checkedAt), c.id + " checkedAt=" + c.checkedAt);
    assert.deepStrictEqual([...c.unconfirmed],
      ["勤務地・配属", "転勤・海外駐在", "残業", "英語要件", "裁量・成長環境", "29卒要項"], c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id + " 本社≠勤務地を明示");
  }
  const edinet = batch22.filter((c) =>
    /^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]));
  assert.strictEqual(edinet.length, 20);
  const byId = (id) => companies.find((c) => c.id === id);
  // 全国バランス: 第22バッチ追加20社の本社は東京4社（現在は全500社で東京211社・43.3%）、47都道府県すべて
  assert.strictEqual(batch22.filter((c) => c.hq.startsWith("東京都")).length, 4);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("東京都")).length, 902);
  assert.strictEqual(new Set(companies.map((c) => L.prefectureOfHq(c.hq))).size, 47);
  // 薄い軸の補強（コンサル・ITコンサル・建設・不動産・SaaS）
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("コンサル")).length, 33);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("ITコンサル・上流SIer")).length, 129);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("建設・不動産")).length, 179);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("SaaS")).length, 71);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("総合商社")).length, 8);
  // 持株会社・算出対象の特殊性・商号変更・重複上場・市場区分変更の明示
  assert.ok(byId("sanco-holdings").salaryNote.includes("551.0万円"));
  assert.ok(byId("keihan-holdings").salaryNote.includes("699.7万円"));
  assert.ok(byId("onward-holdings").salaryNote.includes("記載なし"));
  assert.ok(byId("buffalo").note.includes("商号変更") && byId("buffalo").sourceUrls.length >= 2);
  assert.ok(byId("fusic").listed.includes("Q-Board"));
  assert.ok(byId("hokuriku-gas").salaryNote.includes("基準外賃金への言及はない"));
  assert.ok(byId("takasago-thermal").salaryNote.includes("無期雇用者"));
  // はるまプロフィールは現在255社（第23バッチで金融・ITコンサル・コンサル軸の700万円超2社追加）
  assert.strictEqual(
    L.filterCompanies(companies, { ...L.defaultConditionPrefs(), ...L.HARUMA_PRESET }).length, 277);
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[38].change.includes("第24バッチ"));
});

ok("第23バッチ: 20社追加（当時480社）・450〜700万円帯10社・東京比率低下・薄い軸補強・出典はEDINET原文・未評価", () => {
  const batch23Ids = ["ags", "system-d", "mksystem", "grandy-house", "starts-corporation", "sata-construction", "keiyo-gas", "taiko-bank", "ishizuka-glass", "shima-seiki", "applied-technology", "hennge", "kraftia", "fukuda", "shiga-bank", "hokkaido-gas", "hokuriku-epco", "sumitomo-pharma", "santen", "kobayashi-pharmaceutical"];
  const batch23 = companies.filter((c) => batch23Ids.includes(c.id));
  assert.strictEqual(batch23.length, 20);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch23.filter((c) => c.salary >= 450 && c.salary < 700).length, 10);
  assert.strictEqual(batch23.filter((c) => c.salary > 700).length, 10);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: 450, includeUnknown: true }).length, 2200);
  for (const c of batch23) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id + " officialUrlはhttps");
    assert.ok(c.sourceUrls.every((u) => /^https:\/\//.test(u)), c.id + " 出典は全てhttps");
    assert.strictEqual(c.rank, null, c.id);
    assert.deepStrictEqual(Object.keys(c.qualLinks || {}), [], c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id + " scores未評価");
    assert.ok(["2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"].includes(c.checkedAt), c.id + " checkedAt=" + c.checkedAt);
    assert.deepStrictEqual([...c.unconfirmed],
      ["勤務地・配属", "転勤・海外駐在", "残業", "英語要件", "裁量・成長環境", "29卒要項"], c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id + " 本社≠勤務地を明示");
  }
  const edinet = batch23.filter((c) =>
    /^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]));
  assert.strictEqual(edinet.length, 20);
  const byId = (id) => companies.find((c) => c.id === id);
  // 全国バランス: 追加20社の本社は東京2社、全500社で東京211社（43.3%）、47都道府県すべて
  assert.strictEqual(batch23.filter((c) => c.hq.startsWith("東京都")).length, 2);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("東京都")).length, 902);
  assert.strictEqual(new Set(companies.map((c) => L.prefectureOfHq(c.hq))).size, 47);
  // 薄い軸の補強（コンサル・ITコンサル・建設・不動産・SaaS・金融・インフラ・メーカー）
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("コンサル")).length, 33);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("ITコンサル・上流SIer")).length, 129);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("建設・不動産")).length, 179);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("SaaS")).length, 71);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("金融")).length, 135);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("インフラ・交通")).length, 140);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("メーカー")).length, 953);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("総合商社")).length, 8);
  // 持株会社参考値・算出対象の特殊性・商号変更・重複上場・市場区分変更・両本社制の明示
  assert.ok(byId("starts-corporation").salaryNote.includes("509.1万円"));
  assert.ok(byId("keiyo-gas").salaryNote.includes("管理職の地位にある者を算定対象に含まない"));
  assert.ok(byId("hokkaido-gas").salaryNote.includes("管理職の地位にある者を算定対象に含む"));
  assert.ok(byId("kraftia").note.includes("商号変更") && byId("kraftia").listed.includes("福証"));
  assert.ok(byId("hennge").note.includes("市場区分変更"));
  assert.ok(byId("sumitomo-pharma").locationLabel.includes("東西両本社制"));
  assert.ok(byId("fukuda").locationLabel.includes("東京本社・東京本店"));
  // はるまプロフィールは金融・ITコンサル・コンサル軸の700万円超2社の追加で255社
  assert.strictEqual(
    L.filterCompanies(companies, { ...L.defaultConditionPrefs(), ...L.HARUMA_PRESET }).length, 277);
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[38].change.includes("第24バッチ"));
  assert.ok(meta.changelog[38].change.includes("監査条件2件を修正"));
});

ok("第24バッチ: 20社追加で500社・450〜700万円帯10社・東京比率低下・出典はEDINET原文・未評価", () => {
  const batch24Ids = ["alpen", "cawachi", "kintetsu-department-store", "sumitomo-rubber", "saint-marc-holdings", "mitsuba", "futaba-sangyo", "kasai", "chikaranomoto-holdings", "himalaya", "hyakujushi-bank", "keiyo-bank", "teamspirit", "suzuki", "nippon-paint-holdings", "nippon-shinyaku", "kissei", "ibiden", "zozo", "daiho"];
  const batch24 = companies.filter((c) => batch24Ids.includes(c.id));
  assert.strictEqual(batch24.length, 20);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch24.filter((c) => c.salary >= 450 && c.salary < 700).length, 10);
  assert.strictEqual(batch24.filter((c) => c.salary > 700).length, 10);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: 450, includeUnknown: true }).length, 2200);
  for (const c of batch24) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id + " officialUrlはhttps");
    assert.ok(c.sourceUrls.every((u) => /^https:\/\//.test(u)), c.id + " 出典は全てhttps");
    assert.strictEqual(c.rank, null, c.id);
    assert.deepStrictEqual(Object.keys(c.qualLinks || {}), [], c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id + " scores未評価");
    assert.ok(["2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"].includes(c.checkedAt), c.id + " checkedAt=" + c.checkedAt);
    assert.deepStrictEqual([...c.unconfirmed],
      ["勤務地・配属", "転勤・海外駐在", "残業", "英語要件", "裁量・成長環境", "29卒要項"], c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id + " 本社≠勤務地を明示");
  }
  const edinet = batch24.filter((c) =>
    /^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]));
  assert.strictEqual(edinet.length, 20);
  const byId = (id) => companies.find((c) => c.id === id);
  // 全国バランス: 追加20社の本社は東京3社、全500社で東京211社（42.2%）、47都道府県すべて
  assert.strictEqual(batch24.filter((c) => c.hq.startsWith("東京都")).length, 3);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("東京都")).length, 902);
  assert.strictEqual(new Set(companies.map((c) => L.prefectureOfHq(c.hq))).size, 47);
  assert.strictEqual(new Set(companies.map((c) => c.industry)).size, 222);
  // 軸別（金融・SaaS・建設・メーカー・小売を補強、コンサル・総合商社は追加なし）
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("コンサル")).length, 33);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("ITコンサル・上流SIer")).length, 129);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("建設・不動産")).length, 179);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("SaaS")).length, 71);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("金融")).length, 135);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("インフラ・交通")).length, 140);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("メーカー")).length, 953);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("小売・サービス")).length, 310);
  assert.strictEqual(companies.filter((c) => c.jobAxes.includes("総合商社")).length, 8);
  // 持株会社参考値・算出対象の特殊性・二本社体制・登記上本店との区別の明示
  assert.ok(byId("chikaranomoto-holdings").salaryNote.includes("445.1万円"));
  assert.ok(byId("nippon-paint-holdings").salaryNote.includes("記載なし"));
  assert.ok(byId("nippon-shinyaku").salaryNote.includes("正規従業員平均"));
  assert.ok(byId("zozo").salaryNote.includes("株式報酬費用は含んでいない"));
  assert.ok(byId("sumitomo-rubber").locationLabel.includes("登記上本店"));
  assert.ok(!byId("sumitomo-rubber").salaryNote.includes("二本社"));
  assert.strictEqual(byId("saint-marc-holdings").hq, "京都府京都市下京区");
  assert.ok(byId("saint-marc-holdings").locationLabel.includes("京都本社"));
  assert.ok(byId("saint-marc-holdings").locationLabel.includes("登記上本店・岡山事務所は岡山県岡山市北区"));
  assert.ok(byId("saint-marc-holdings").sourceUrls.includes("https://www.saint-marc-hd.com/hd/company_info/ci/"));
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("岡山県")).length, 18);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("京都府")).length, 44);
  assert.ok(byId("keiyo-bank").locationLabel.includes("登記上の本店"));
  assert.ok(byId("chikaranomoto-holdings").locationLabel.includes("登記上の本店"));
  // はるまプロフィールは金融軸の700万円超2社の追加で255社
  assert.strictEqual(
    L.filterCompanies(companies, { ...L.defaultConditionPrefs(), ...L.HARUMA_PRESET }).length, 277);
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[38].change.includes("第24バッチ"));
  assert.ok(meta.changelog[38].change.includes("監査条件2件を修正"));
  assert.ok(meta.changelog[38].change.includes("OGP画像を500社表記へ差し替え"));
  // v0.32.2: 更新履歴は画面に表示しない（changelog自体は履歴として保持）
  assert.ok(meta.changelog[36].change.includes("更新履歴（changelog）の表示を外した"));
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const appJs = fs.readFileSync(path.join(__dirname, "../js/app.js"), "utf8");
  const styleCss = fs.readFileSync(path.join(__dirname, "../css/style.css"), "utf8");
  assert.ok(!indexHtml.includes("changelogBody") && !indexHtml.includes("更新履歴"), "indexに更新履歴表示なし");
  assert.ok(!appJs.includes("changelogBody") && !appJs.includes("meta.changelog"), "app.jsに更新履歴描画なし");
  assert.ok(!styleCss.includes(".changelog"), "cssに更新履歴用スタイルなし");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes('id="sourceLine"'), "バージョン表記と出典行は維持");
});


ok("v0.33.0: 結果一覧の描画上限（初期100件＋もっと見る）とPDL1.0表記", () => {
  assert.strictEqual(L.RESULTS_PAGE_SIZE, 100);
  const items = Array.from({ length: 264 }, (_, i) => i);
  const first = L.paginateResults(items, L.RESULTS_PAGE_SIZE);
  assert.strictEqual(first.total, 264);
  assert.strictEqual(first.shown, 100);
  assert.strictEqual(first.items.length, 100);
  assert.strictEqual(first.items[99], 99);
  assert.strictEqual(first.remaining, 164);
  assert.strictEqual(first.hasMore, true);
  assert.strictEqual(first.nextVisibleCount, 200);
  const second = L.paginateResults(items, first.nextVisibleCount);
  assert.strictEqual(second.shown, 200);
  assert.strictEqual(second.remaining, 64);
  const all = L.paginateResults(items, second.nextVisibleCount);
  assert.strictEqual(all.shown, 264);
  assert.strictEqual(all.hasMore, false);
  assert.strictEqual(all.nextVisibleCount, 264);
  assert.strictEqual(items.length, 264, "元の配列は変更しない");
  assert.strictEqual(L.paginateResults(items.slice(0, 50), 100).shown, 50);
  assert.strictEqual(L.paginateResults([], 100).shown, 0);
  assert.strictEqual(L.paginateResults(items, 0).shown, 100);
  assert.strictEqual(L.paginateResults(items, NaN).shown, 100);
  assert.strictEqual(L.paginateResults(items, 9999).shown, 264);
  assert.strictEqual(L.nextResultsVisibleCount(100, 264), 200);
  assert.strictEqual(L.nextResultsVisibleCount(200, 264), 264);
  assert.strictEqual(L.nextResultsVisibleCount(264, 264), 264);
  // リセット判定: フィルター・並び替え・プロフィール・モードが変わればリセット、
  // 同じ署名（お気に入り・比較等の操作）ではリセットしない
  const base = ["public", "condition", { salaryMin: 700, sortBy: "match" }];
  const sig = L.resultsViewSignature(base);
  assert.strictEqual(L.shouldResetResultsView(sig, L.resultsViewSignature(base)), false);
  assert.strictEqual(L.shouldResetResultsView(sig,
    L.resultsViewSignature(["public", "condition", { salaryMin: 450, sortBy: "match" }])), true, "フィルター変更");
  assert.strictEqual(L.shouldResetResultsView(sig,
    L.resultsViewSignature(["public", "condition", { salaryMin: 700, sortBy: "salary" }])), true, "並び替え変更");
  assert.strictEqual(L.shouldResetResultsView(sig,
    L.resultsViewSignature(["haruma", "condition", { salaryMin: 700, sortBy: "match" }])), true, "プロフィール変更");
  assert.strictEqual(L.shouldResetResultsView(sig,
    L.resultsViewSignature(["public", "qualification", { salaryMin: 700, sortBy: "match" }])), true, "モード変更");
  // 実データ: 初期対象307社のうち描画は100件だが、書き出し対象は全307社
  const results = L.sortConditionResults(
    L.filterCompanies(companies, L.defaultConditionPrefs()), "match");
  assert.strictEqual(results.length, 1047);
  assert.strictEqual(L.paginateResults(results, 100).items.length, 100);
  const payload = L.buildExportPayload(results.map((r) => r.company), { exportedAt: "2026-12-24" });
  assert.strictEqual(payload.companies.length, 1047, "書き出しは描画上限に関係なく対象全件");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const appJs = fs.readFileSync(path.join(__dirname, "../js/app.js"), "utf8");
  assert.ok(indexHtml.includes('id="resultsMoreBtn"') && indexHtml.includes('id="resultsMoreStatus"'));
  assert.ok(indexHtml.includes("企業データは金融庁EDINET等の公開情報を基に、Haruma Hiraokaが編集・加工して作成しています（公共データ利用規約PDL1.0）"));
  assert.ok(indexHtml.includes("© 2026 Haruma Hiraoka. All rights reserved."));
  assert.ok(!indexHtml.includes("changelogBody") && !indexHtml.includes("更新履歴"), "更新履歴は表示しない");
  assert.ok(appJs.includes("prepareResultsPage(results)"), "条件・資格の両モードで描画上限を適用");
  assert.ok(appJs.includes("state.visibleIds = results.map"), "書き出し対象は全件のまま");
  assert.ok(appJs.includes("対象の全"), "書き出し文言は対象全件と明示");
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[35].change.includes("完全網羅"));
  assert.ok(meta.changelog[35].change.includes("50社バッチ"));
  assert.ok(meta.changelog[35].change.includes("描画上限"));
  assert.strictEqual(companies.length, 2200, "企業データは変更なし");
});

ok("v0.34.0完全網羅初回50社バッチ: 機械生成50社追加で550社・帯域27/23・原文照合済み・未評価", () => {
  const batchIds = ["sec-3388", "sec-3895", "sec-4102", "sec-5953", "sec-6245", "sec-6493", "sec-6894", "sec-7791", "sec-9229", "sec-3839", "sec-6989", "sec-9639", "sec-2790", "sec-7208", "sec-7896", "sec-8614", "sec-6623", "sec-7417", "sec-8769", "sec-7813", "sec-4444", "sec-7721", "sec-6932", "sec-4248", "sec-7596", "sec-7670", "sec-5142", "sec-1723", "sec-3405", "sec-4552", "sec-5033", "sec-5805", "sec-6141", "sec-7915", "sec-9934", "sec-2001", "sec-5192", "sec-3402", "sec-6809", "sec-3659", "sec-4461", "sec-6240", "sec-7762", "sec-8511", "sec-3878", "sec-4519", "sec-8869", "sec-9449", "sec-7353", "sec-6369"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 27);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 23);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(L.filterCompanies(companies, L.defaultConditionPrefs()).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { ...L.defaultConditionPrefs(), salaryMin: 450 }).length, 2200);
  assert.strictEqual(
    L.filterCompanies(companies, { ...L.defaultConditionPrefs(), ...L.HARUMA_PRESET }).length, 277);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("東京都")).length, 902);
  assert.strictEqual(new Set(companies.map((c) => L.prefectureOfHq(c.hq))).size, 47);
  assert.strictEqual(new Set(companies.map((c) => c.industry)).size, 222);
  for (const c of batch) {
    assert.ok(/^sec-[0-9a-z]+$/.test(c.id), c.id + " 証券コードベースid");
    assert.ok(c.industry.endsWith("（EDINET業種）"), c.id + " 機械分類を明示");
    assert.strictEqual(c.jobAxes.length, 1, c.id + " 軸は機械割当1つ");
    assert.ok(["sec-5033", "sec-9449"].includes(c.id) || !["コンサル", "SaaS", "総合商社"].includes(c.jobAxes[0]),
      c.id + " 判定できない3軸は機械割当しない（個別上書き2社を除く）");
    assert.ok(c.note.includes("gBizINFO掲載情報は更新日が古い場合があり、現在の事業内容と異なる可能性があります"),
      c.id + " gBizINFO情報の古さ注意");
    assert.ok(c.salary >= 450 && c.salaryNote.includes("機械生成バッチ"), c.id);
    assert.ok(c.salaryNote.includes("提出会社単体") && c.salaryNote.includes("原文"), c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id + " officialUrlはhttps");
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/
      .test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.sourceUrls[1], c.officialUrl, c.id);
    assert.strictEqual(c.checkedAt, "2026-12-24", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.deepStrictEqual(Object.keys(c.qualLinks || {}), [], c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id + " scores未評価");
    assert.deepStrictEqual([...c.unconfirmed],
      ["勤務地・配属", "転勤・海外駐在", "残業", "英語要件", "裁量・成長環境", "29卒要項"], c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id + " 本社≠勤務地を明示");
    assert.ok(c.note.includes("精査は未実施"), c.id + " 事業内容の精査未実施を明示");
  }
  // B→A書き出しに新50社が含まれ形式不変
  const payload = L.buildExportPayload(companies, { exportedAt: "2026-12-24" });
  assert.strictEqual(payload.schemaVersion, 1);
  assert.strictEqual(payload.companies.length, 2200);
  const exportedBatch = payload.companies.filter((e) => batchIds.includes(e.id));
  assert.strictEqual(exportedBatch.length, 50);
  for (const e of exportedBatch) {
    assert.ok(e.avgSalaryManYen >= 450 && e.salaryNote && e.hq && e.listed && e.officialUrl, e.id);
    assert.strictEqual(e.confidence, "shallow", e.id);
    assert.strictEqual(e.checkedAt, "2026-12-24", e.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[34].change.includes("初回50社バッチ"));
  assert.ok(meta.changelog[34].change.includes("450〜700万円帯27社／700万円以上23社"));
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
  assert.ok(!indexHtml.includes("更新履歴"), "更新履歴は表示しない");
  assert.ok(indexHtml.includes("機械生成バッチ分（業種が「○○（EDINET業種）」表記の企業）は、職種軸をEDINET業種から粗く割り当てており、事業実態と異なる場合があります"),
    "職種軸フィルター欄に機械割当の粗さを明記");
  // 個別上書き4社（理由は tools/BATCH_PIPELINE.md）
  const axisOf = (id) => [...companies.find((c) => c.id === id).jobAxes];
  assert.deepStrictEqual(axisOf("sec-3659"), ["メーカー"], "ネクソンはメーカー軸");
  assert.deepStrictEqual(axisOf("sec-5033"), ["SaaS"], "ヌーラボはSaaS軸");
  assert.deepStrictEqual(axisOf("sec-9449"), ["SaaS"], "GMOインターネットグループはSaaS軸");
  assert.deepStrictEqual(axisOf("sec-4444"), ["法人営業・ソリューション営業"], "インフォネットグループは法人営業軸");
  const axisCount = (axis) => companies.filter((c) => c.jobAxes.includes(axis)).length;
  assert.strictEqual(axisCount("メーカー"), 953);
  assert.strictEqual(axisCount("小売・サービス"), 310);
  assert.strictEqual(axisCount("法人営業・ソリューション営業"), 287);
  assert.strictEqual(axisCount("金融"), 135);
  assert.strictEqual(axisCount("インフラ・交通"), 140);
  assert.strictEqual(axisCount("建設・不動産"), 179);
  assert.strictEqual(axisCount("SaaS"), 71);
  assert.strictEqual(axisCount("ITコンサル・上流SIer"), 129);
  assert.strictEqual(axisCount("コンサル"), 33);
  assert.strictEqual(axisCount("総合商社"), 8);
});

ok("v0.35.0完全網羅第2回50社バッチ: 機械生成50社追加で600社・帯域30/20・URL個別確認33社・原文照合済み・未評価", () => {
  const batchIds = ["sec-2585", "sec-274a", "sec-5918", "sec-6266", "sec-6658", "sec-7887", "sec-8228", "sec-9361", "sec-9729", "sec-4772", "sec-5122", "sec-5979", "sec-6224", "sec-7244", "sec-5541", "sec-7715", "sec-4624", "sec-7122", "sec-5253", "sec-7897", "sec-9158", "sec-5900", "sec-6262", "sec-6770", "sec-7608", "sec-7863", "sec-9612", "sec-6870", "sec-7551", "sec-6440", "sec-1787", "sec-3708", "sec-4118", "sec-6272", "sec-9068", "sec-2109", "sec-7466", "sec-1793", "sec-3467", "sec-4543", "sec-5232", "sec-6845", "sec-7033", "sec-9173", "sec-2117", "sec-4004", "sec-6361", "sec-6952", "sec-9074", "sec-9960"];
  // 公式URLを個別確認して採用した33社（gBizINFOに掲載なし／httpのみ。URL_OVERRIDES）
  const urlOverrideIds = ["sec-2585", "sec-274a", "sec-5918", "sec-8228", "sec-9729", "sec-4772", "sec-5122", "sec-6224", "sec-5541", "sec-7715", "sec-4624", "sec-5253", "sec-9158", "sec-5900", "sec-6262", "sec-7608", "sec-1787", "sec-3708", "sec-4118", "sec-6272", "sec-2109", "sec-7466", "sec-3467", "sec-5232", "sec-6845", "sec-7033", "sec-9173", "sec-2117", "sec-4004", "sec-6361", "sec-6952", "sec-9074", "sec-9960"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 30);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 20);
  assert.ok(!companies.some((c) => c.id === "sec-3276"), "上場廃止予定のJPMCは収録しない");
  for (const c of batch) {
    assert.ok(c.industry.endsWith("（EDINET業種）"), c.id + " 機械分類を明示");
    assert.strictEqual(c.jobAxes.length, 1, c.id + " 軸は機械割当1つ");
    assert.ok(c.id === "sec-7033" || !["コンサル", "SaaS", "総合商社"].includes(c.jobAxes[0]),
      c.id + " 判定できない3軸は機械割当しない（個別上書きのマネジメントソリューションズを除く）");
    assert.ok(c.salary >= 450 && c.salaryNote.includes("機械生成バッチ"), c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id + " officialUrlはhttps");
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/
      .test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.sourceUrls[1], c.officialUrl, c.id);
    assert.strictEqual(c.checkedAt, "2026-12-24", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id + " scores未評価");
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id + " 本社≠勤務地を明示");
    assert.ok(c.note.includes("精査は未実施"), c.id + " 事業内容の精査未実施を明示");
    if (urlOverrideIds.includes(c.id)) {
      assert.ok(c.note.includes("公式サイトを個別に確認して採用しています"),
        c.id + " 公式URL個別確認を明示");
    }
  }
  // 軸の個別上書き4社（理由は tools/BATCH_PIPELINE.md）
  const axisOf = (id) => [...companies.find((c) => c.id === id).jobAxes];
  assert.deepStrictEqual(axisOf("sec-7033"), ["コンサル"], "マネジメントソリューションズはコンサル軸");
  assert.deepStrictEqual(axisOf("sec-5253"), ["小売・サービス"], "カバーは小売・サービス軸");
  assert.deepStrictEqual(axisOf("sec-4772"), ["小売・サービス"], "SM ENTERTAINMENT JAPANは小売・サービス軸");
  assert.deepStrictEqual(axisOf("sec-9612"), ["建設・不動産"], "ラックランドは建設・不動産軸");
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[16].change.includes("第19回50社バッチ"));
  assert.ok(meta.changelog[16].change.includes("450〜700万円帯25社:"));
  assert.strictEqual(meta.changelog[32].version, "0.36.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("v0.36.0完全網羅第3回50社バッチ: 要確認層目視処理を経て50社追加で650社・帯域27/23・補正値・未評価", () => {
  const batchIds = ["sec-2134", "sec-2693", "sec-2705", "sec-2984", "sec-6484", "sec-7228", "sec-9035", "sec-3646", "sec-4040", "sec-7127", "sec-7807", "sec-9895", "sec-4651", "sec-5280", "sec-3970", "sec-6167", "sec-7090", "sec-4060", "sec-8138", "sec-5884", "sec-9713", "sec-4482", "sec-9818", "sec-7578", "sec-4487", "sec-2002", "sec-2788", "sec-6330", "sec-6613", "sec-7189", "sec-9843", "sec-219a", "sec-2980", "sec-3758", "sec-6659", "sec-7322", "sec-3861", "sec-8214", "sec-4901", "sec-7782", "sec-2998", "sec-3849", "sec-4571", "sec-3238", "sec-4058", "sec-5535", "sec-9478", "sec-9766", "sec-624a", "sec-7619"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 27);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 23);
  assert.ok(!companies.some((c) => c.id === "sec-195a"), "上場廃止可能性開示のMUSCAT GROUPは見送り");
  assert.ok(!companies.some((c) => c.id === "sec-7181"), "単一平均のないかんぽ生命は保留");
  const byId = (id) => companies.find((c) => c.id === id);
  // 目視補正: クリアル単位換算誤り、駅探市場変更、最大人員会社併記
  assert.strictEqual(byId("sec-2998").salary, 855.4);
  assert.ok(byId("sec-2998").salaryNote.includes("補正"));
  assert.strictEqual(byId("sec-3646").listed, "東証スタンダード");
  assert.ok(byId("sec-2002").salaryNote.includes("最大人員会社（日清製粉㈱、858名）"));
  assert.ok(byId("sec-3970").salaryNote.includes("株式会社シャノン"));
  assert.ok(byId("sec-7189").salaryNote.includes("西日本シティ銀行"));
  // 公式URL強制上書き（gBizINFO旧ドメイン・子会社サイト）
  assert.strictEqual(byId("sec-4571").officialUrl, "https://www.nano-hd.com/");
  for (const c of batch) {
    assert.ok(c.industry.endsWith("（EDINET業種）"), c.id);
    assert.ok(c.salary >= 450 && c.salaryNote.includes("機械生成バッチ"), c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id);
    assert.strictEqual(c.checkedAt, "2026-12-24", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[16].change.includes("第19回50社バッチ"));
  assert.strictEqual(meta.changelog[32].version, "0.36.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("v0.37.0完全網羅第4回50社バッチ: APIなし手作業選定38社＋プール残候補12社で700社・帯域25/25・未評価", () => {
  const batchIds = ["sec-8039", "sec-8275", "sec-9445", "sec-4838", "sec-4845", "sec-4564", "sec-9416", "sec-6177", "sec-3998", "sec-9271", "sec-7031", "sec-554a", "sec-7636", "sec-3733", "sec-8364", "sec-8551", "sec-7513", "sec-5909", "sec-1384", "sec-2816", "sec-2058", "sec-8919", "sec-8142", "sec-2485", "sec-2874", "sec-7259", "sec-7012", "sec-5406", "sec-7011", "sec-4503", "sec-4186", "sec-9143", "sec-3635", "sec-3774", "sec-4689", "sec-4324", "sec-3382", "sec-1893", "sec-7167", "sec-7380", "sec-7272", "sec-9983", "sec-6383", "sec-7381", "sec-6920", "sec-8233", "sec-9303", "sec-9107", "sec-1605", "sec-8609"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.ok(!companies.some((c) => c.id === "sec-6594"), "特別注意銘柄指定中のニデックは不採用");
  assert.ok(!companies.some((c) => c.id === "sec-8541"), "上場廃止予定の愛媛銀行は不採用");
  for (const c of batch) {
    assert.ok(c.salary >= 450, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(c.sourceUrls.length >= 2 && c.sourceUrls.every((u) => /^https:\/\//.test(u)), c.id);
    assert.strictEqual(c.checkedAt, "2026-12-24", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[16].change.includes("第19回50社バッチ"));
  assert.strictEqual(meta.changelog[32].version, "0.36.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("v0.38.0完全網羅第5回50社バッチ: APIなし手作業選定50社で750社・帯域25/25・未評価", () => {
  const batchIds = ["sec-8522", "sec-8559", "sec-8563", "sec-4216", "sec-6643", "sec-5845", "sec-7187", "sec-3671", "sec-1431", "sec-6648", "sec-8037", "sec-7504", "sec-6656", "sec-6653", "sec-9474", "sec-1379", "sec-2217", "sec-9083", "sec-7475", "sec-6395", "sec-7856", "sec-3694", "sec-1381", "sec-8398", "sec-8558", "sec-4043", "sec-4208", "sec-6857", "sec-4523", "sec-4568", "sec-4021", "sec-6841", "sec-7751", "sec-7013", "sec-7202", "sec-6754", "sec-6728", "sec-8392", "sec-5463", "sec-6875", "sec-5471", "sec-7282", "sec-6473", "sec-6814", "sec-6965", "sec-6866", "sec-6966", "sec-5832", "sec-8377", "sec-7180"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.ok(!companies.some((c) => c.id === "sec-8541"), "上場廃止予定の愛媛銀行は不採用");
  assert.ok(!companies.some((c) => c.id === "sec-8331"), "上場廃止予定の千葉銀行は不採用");
  assert.ok(!companies.some((c) => c.id === "sec-8334"), "上場廃止予定の群馬銀行は不採用");
  assert.ok(!companies.some((c) => c.id === "sec-4088"), "特別注意銘柄指定中のエア・ウォーターは不採用");
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-24", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[16].change.includes("第19回50社バッチ"));
  assert.strictEqual(meta.changelog[31].version, "0.37.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("v0.39.0完全網羅第6回50社バッチ: APIなし手作業選定50社で800社・帯域25/25・未評価", () => {
  const batchIds = ["sec-6340", "sec-7446", "sec-6208", "sec-5446", "sec-3504", "sec-2208", "sec-9994", "sec-2747", "sec-9012", "sec-8203", "sec-8365", "sec-2814", "sec-7287", "sec-6217", "sec-7949", "sec-9322", "sec-8554", "sec-8560", "sec-7987", "sec-7898", "sec-2551", "sec-7723", "sec-6223", "sec-6998", "sec-2877", "sec-8616", "sec-9065", "sec-5333", "sec-5482", "sec-7201", "sec-6455", "sec-4202", "sec-4204", "sec-4114", "sec-6651", "sec-9543", "sec-6273", "sec-6723", "sec-7741", "sec-2914", "sec-9501", "sec-6113", "sec-8066", "sec-6592", "sec-6407", "sec-6136", "sec-7747", "sec-7979", "sec-7476", "sec-5411"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.ok(!companies.some((c) => c.id === "sec-8541"), "上場廃止予定の愛媛銀行は不採用");
  assert.ok(!companies.some((c) => c.id === "sec-8331"), "上場廃止予定の千葉銀行は不採用");
  assert.ok(!companies.some((c) => c.id === "sec-8707"), "単体給与記載なしの岩井コスモHDは不採用");
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-24", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[16].change.includes("第19回50社バッチ"));
  assert.strictEqual(meta.changelog[29].version, "0.39.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("完全網羅工程第7回50社バッチ（v0.40.0）", () => {
  const batchIds = ["sec-6218", "sec-5906", "sec-2218", "sec-2224", "sec-2286", "sec-2291", "sec-2293", "sec-2573", "sec-2818", "sec-2820", "sec-2919", "sec-2924", "sec-5905", "sec-5940", "sec-5945", "sec-5951", "sec-5966", "sec-5974", "sec-5984", "sec-7515", "sec-9028", "sec-5985", "sec-9085", "sec-9835", "sec-9903", "sec-4613", "sec-5214", "sec-2897", "sec-6479", "sec-6103", "sec-8600", "sec-7389", "sec-2269", "sec-4578", "sec-7733", "sec-4188", "sec-6504", "sec-7270", "sec-9432", "sec-4151", "sec-4540", "sec-6305", "sec-5108", "sec-8566", "sec-9064", "sec-5201", "sec-7936", "sec-6586", "sec-5947", "sec-7327"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.ok(!companies.some((c) => c.id === "sec-4530"), "上場廃止済みの久光製薬は不採用");
  assert.ok(!companies.some((c) => c.id === "sec-9508"), "上場廃止済みの九州電力は不採用");
  assert.ok(!companies.some((c) => c.id === "sec-6472"), "共同持株会社設立予定のNTNは不採用");
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-24", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[16].change.includes("第19回50社バッチ"));
  assert.strictEqual(meta.changelog[29].version, "0.39.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("完全網羅工程第8回50社バッチ（v0.41.0）", () => {
  const batchIds = ["sec-9319", "sec-9307", "sec-9368", "sec-9450", "sec-4825", "sec-2674", "sec-2734", "sec-2750", "sec-2753", "sec-2752", "sec-2751", "sec-1375", "sec-1376", "sec-1401", "sec-3246", "sec-1436", "sec-1433", "sec-2294", "sec-2341", "sec-5932", "sec-6874", "sec-5988", "sec-7271", "sec-5939", "sec-5997", "sec-6104", "sec-6762", "sec-7729", "sec-6951", "sec-7731", "sec-3407", "sec-8425", "sec-3941", "sec-9364", "sec-3116", "sec-7994", "sec-6324", "sec-7224", "sec-8381", "sec-5334", "sec-6323", "sec-6465", "sec-9987", "sec-8714", "sec-7004", "sec-7267", "sec-7453", "sec-6302", "sec-1861", "sec-6457"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.ok(!companies.some((c) => c.id === "sec-4088"), "特別注意銘柄指定中のエア・ウォーターは不採用");
  assert.ok(!companies.some((c) => c.id === "sec-8331"), "上場廃止予定の千葉銀行は不採用");
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-25", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[16].change.includes("第19回50社バッチ"));
  assert.strictEqual(meta.changelog[28].version, "0.40.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("完全網羅工程第9回50社バッチ（v0.42.0）", () => {
  const batchIds = ["sec-9355", "sec-6055", "sec-2993", "sec-2195", "sec-5658", "sec-6568", "sec-3396", "sec-3075", "sec-5983", "sec-5185", "sec-7847", "sec-6804", "sec-8165", "sec-9385", "sec-4172", "sec-6317", "sec-4667", "sec-7780", "sec-9249", "sec-6150", "sec-5843", "sec-6444", "sec-3495", "sec-9890", "sec-4241", "sec-6995", "sec-6753", "sec-8242", "sec-3401", "sec-5195", "sec-6914", "sec-8358", "sec-4206", "sec-6436", "sec-5851", "sec-1869", "sec-7102", "sec-7313", "sec-7222", "sec-5444", "sec-9007", "sec-5713", "sec-2503", "sec-8309", "sec-2502", "sec-4911", "sec-9005", "sec-9023", "sec-8304", "sec-5631"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.ok(!companies.some((c) => c.id === "sec-9384"), "上場廃止済みの内外トランスラインは不採用");
  assert.ok(!companies.some((c) => c.id === "sec-6201"), "上場廃止予定の豊田自動織機は不採用");
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-25", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[16].change.includes("第19回50社バッチ"));
  assert.strictEqual(meta.changelog[27].version, "0.41.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("完全網羅工程第10回50社バッチ（v0.43.0）", () => {
  const batchIds = ["sec-4231", "sec-3080", "sec-3490", "sec-3326", "sec-3807", "sec-189a", "sec-2882", "sec-6322", "sec-7354", "sec-8144", "sec-9353", "sec-2689", "sec-6248", "sec-8904", "sec-9982", "sec-3439", "sec-1999", "sec-4827", "sec-4512", "sec-4801", "sec-6424", "sec-7749", "sec-6923", "sec-7247", "sec-1795", "sec-7309", "sec-8022", "sec-3569", "sec-7283", "sec-5451", "sec-4028", "sec-2607", "sec-9405", "sec-1377", "sec-5019", "sec-5021", "sec-4005", "sec-4183", "sec-5714", "sec-5803", "sec-5423", "sec-2267", "sec-1332", "sec-9793", "sec-9706", "sec-4549", "sec-4554", "sec-9407", "sec-7944", "sec-5440"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.ok(!companies.some((c) => c.id === "sec-3276"), "上場廃止予定のJPMCは不採用");
  assert.ok(!companies.some((c) => c.id === "sec-8331"), "上場廃止予定の千葉銀行は不採用");
  assert.ok(!companies.some((c) => c.id === "sec-3628"), "公開買付け公表のデータホライゾンは不採用");
  assert.ok(!companies.some((c) => c.id === "sec-9508"), "上場廃止済みの九州電力は不採用");
  assert.ok(!companies.some((c) => c.id === "sec-4530"), "上場廃止済みの久光製薬は不採用");
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-25", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[16].change.includes("第19回50社バッチ"));
  assert.strictEqual(meta.changelog[26].version, "0.42.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("完全網羅工程第11回50社バッチ（v0.44.0）", () => {
  const batchIds = ["sec-4022", "sec-7480", "sec-5363", "sec-5491", "sec-2335", "sec-3178", "sec-8086", "sec-7278", "sec-9165", "sec-5973", "sec-6371", "sec-3109", "sec-6820", "sec-5816", "sec-5941", "sec-5331", "sec-3320", "sec-7953", "sec-8230", "sec-7931", "sec-9823", "sec-4463", "sec-6905", "sec-4350", "sec-6897", "sec-5801", "sec-4912", "sec-5929", "sec-4109", "sec-5461", "sec-5991", "sec-6363", "sec-4046", "sec-5233", "sec-5711", "sec-5706", "sec-6508", "sec-6005", "sec-1946", "sec-3107", "sec-1885", "sec-1867", "sec-8075", "sec-9513", "sec-4534", "sec-4091", "sec-9119", "sec-9301", "sec-2501", "sec-7182"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-25", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[16].change.includes("第19回50社バッチ"));
  assert.strictEqual(meta.changelog[25].version, "0.43.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("完全網羅工程第12回50社バッチ（v0.45.0）", () => {
  const batchIds = ["sec-5101", "sec-5105", "sec-6432", "sec-3101", "sec-7014", "sec-5464", "sec-7305", "sec-5949", "sec-6099", "sec-8713", "sec-9686", "sec-9347", "sec-7442", "sec-7245", "sec-4027", "sec-7217", "sec-4558", "sec-9850", "sec-9063", "sec-9723", "sec-4124", "sec-7610", "sec-9381", "sec-6797", "sec-8045", "sec-5480", "sec-5602", "sec-5410", "sec-5408", "sec-4368", "sec-4099", "sec-4617", "sec-9402", "sec-5449", "sec-4041", "sec-4061", "sec-6460", "sec-9684", "sec-6622", "sec-9324", "sec-7752", "sec-167a", "sec-4205", "sec-4042", "sec-4182", "sec-9130", "sec-9304", "sec-4023", "sec-4471", "sec-4187"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("東京都")).length, 14);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("大阪府")).length, 17);
  assert.ok(!companies.some((c) => c.id === "sec-1438"), "監理銘柄・公開買付け上場廃止予定の岐阜造園は不採用");
  assert.ok(!companies.some((c) => c.id === "sec-7161"), "単体2名のじもとホールディングスは不採用");
  assert.ok(companies.find((c) => c.id === "sec-8136").salary < 700, "原文699.9923万円のサンリオは700万円以上帯に入れない（第25回で450〜700万円帯として収録）");
  // 監査必須修正4件
  assert.ok(!companies.some((c) => c.id === "sec-9110"), "監理銘柄・公開買付け上場廃止予定のNSユナイテッド海運は収録しない");
  const daihen = companies.find((c) => c.id === "sec-6622");
  assert.strictEqual(daihen.salary, 973.2); assert.strictEqual(daihen.hq, "大阪府大阪市淀川区");
  assert.strictEqual(daihen.listed, "東証プライム・福岡証券取引所");
  assert.strictEqual(companies.find((c) => c.id === "sec-9130").listed, "東証スタンダード");
  assert.strictEqual(companies.find((c) => c.id === "sec-5449").listed, "東証スタンダード・福岡証券取引所（本則市場）");
  assert.ok(companies.find((c) => c.id === "sec-4124").sourceUrls.includes("https://www.release.tdnet.info/inbs/140120261119583151.pdf"), "大阪油化工業の名証メイン出典");
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-25", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[16].change.includes("第19回50社バッチ"));
  assert.strictEqual(meta.changelog[24].version, "0.44.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("完全網羅工程第13回50社バッチ（v0.46.0）", () => {
  const batchIds = ["sec-7443", "sec-6743", "sec-2907", "sec-3106", "sec-3201", "sec-4524", "sec-3501", "sec-6488", "sec-7435", "sec-7266", "sec-2207", "sec-4097", "sec-6229", "sec-4100", "sec-6125", "sec-6143", "sec-4093", "sec-1897", "sec-4120", "sec-3551", "sec-5644", "sec-7413", "sec-7212", "sec-7981", "sec-5697", "sec-4113", "sec-4887", "sec-2590", "sec-2222", "sec-9310", "sec-6282", "sec-5659", "sec-6247", "sec-1892", "sec-6492", "sec-7607", "sec-1799", "sec-4045", "sec-4401", "sec-4403", "sec-4272", "sec-4521", "sec-4559", "sec-4539", "sec-1888", "sec-8174", "sec-9171", "sec-9308", "sec-4548", "sec-4966"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("東京都")).length, 14);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("大阪府")).length, 13);
  assert.ok(!companies.some((c) => c.id === "sec-6472"), "共同持株会社設立最終契約・上場廃止予定のNTNは収録しない");
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-25", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[16].change.includes("第19回50社バッチ"));
  assert.strictEqual(meta.changelog[23].version, "0.45.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("完全網羅工程第14回50社バッチ（v0.47.0）", () => {
  const batchIds = ["sec-1762", "sec-1814", "sec-1866", "sec-1879", "sec-1967", "sec-2292", "sec-2910", "sec-2915", "sec-4008", "sec-4044", "sec-4078", "sec-4221", "sec-4229", "sec-4611", "sec-4686", "sec-4732", "sec-4919", "sec-4968", "sec-4971", "sec-6013", "sec-6118", "sec-6134", "sec-6138", "sec-6155", "sec-6203", "sec-6306", "sec-6315", "sec-6339", "sec-6379", "sec-6381", "sec-6467", "sec-6498", "sec-6637", "sec-6652", "sec-6718", "sec-6737", "sec-6742", "sec-6794", "sec-6806", "sec-6810", "sec-6947", "sec-6986", "sec-7414", "sec-7871", "sec-7971", "sec-8005", "sec-8052", "sec-8159", "sec-8285", "sec-9678"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("東京都")).length, 7);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("大阪府")).length, 11);
  assert.ok(!companies.some((c) => c.id === "sec-4626"), "監理銘柄（確認中）指定中の太陽ホールディングスは収録しない");
  assert.ok(companies.some((c) => c.id === "sec-6718"), "差し替え先アイホンを収録");
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-25", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[16].change.includes("第19回50社バッチ"));
  assert.strictEqual(meta.changelog[22].version, "0.46.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("完全網羅工程第15回50社バッチ（v0.48.0）", () => {
  const batchIds = ["sec-1718", "sec-1828", "sec-1850", "sec-1960", "sec-1963", "sec-1966", "sec-1972", "sec-2813", "sec-3571", "sec-4025", "sec-4633", "sec-4680", "sec-4923", "sec-4980", "sec-5161", "sec-5287", "sec-5607", "sec-5726", "sec-5741", "sec-5820", "sec-5971", "sec-6158", "sec-6264", "sec-6301", "sec-6325", "sec-6370", "sec-6526", "sec-6701", "sec-6707", "sec-6785", "sec-6832", "sec-7018", "sec-7214", "sec-7218", "sec-7292", "sec-7461", "sec-7646", "sec-8051", "sec-8359", "sec-8596", "sec-9021", "sec-9022", "sec-9115", "sec-9359", "sec-9532", "sec-9534", "sec-9709", "sec-9795", "sec-9955", "sec-9996"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("東京都")).length, 6);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("大阪府")).length, 9);
  assert.ok(!companies.some((c) => c.id === "sec-9366"), "監理銘柄・公開買付け・上場廃止予定のサンリツは収録しない");
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-25", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[16].change.includes("第19回50社バッチ"));
  assert.strictEqual(meta.changelog[18].version, "0.50.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("完全網羅工程第16回50社バッチ（v0.49.0）", () => {
  const batchIds = ["sec-2055", "sec-2806", "sec-2872", "sec-2894", "sec-2903", "sec-3947", "sec-4462", "sec-4616", "sec-4627", "sec-5186", "sec-5357", "sec-5922", "sec-5952", "sec-5957", "sec-5969", "sec-6018", "sec-6022", "sec-6111", "sec-6346", "sec-6962", "sec-6996", "sec-7265", "sec-7601", "sec-8190", "sec-9846", "sec-9531", "sec-3088", "sec-3563", "sec-9360", "sec-4634", "sec-5542", "sec-7613", "sec-7128", "sec-4563", "sec-6254", "sec-7988", "sec-6787", "sec-6677", "sec-6844", "sec-6871", "sec-9357", "sec-8700", "sec-5970", "sec-4228", "sec-6378", "sec-6632", "sec-6638", "sec-6524", "sec-6834", "sec-6490"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("東京都")).length, 8);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("大阪府")).length, 9);
  assert.ok(!companies.some((c) => c.id === "sec-4615"), "株式交換で上場廃止予定の神東塗料は収録しない");
  assert.ok(!companies.some((c) => c.id === "sec-6727"), "監理銘柄（確認中）のワコムは収録しない");
  // 監査必須修正・低指摘（集計・数値は不変）
  const byId16 = (id) => companies.find((c) => c.id === id);
  assert.ok(byId16("sec-5357").note.includes("改善期間中（2027年3月まで）") && byId16("sec-5357").note.includes("34.2%") && byId16("sec-5357").note.includes("2027-10-01上場廃止の可能性") && byId16("sec-5357").note.includes("2027年3月時点で再確認が必要"));
  assert.ok(byId16("sec-5357").sourceUrls.includes("https://www.release.tdnet.info/inbs/140120260629582856.pdf"));
  assert.ok(byId16("sec-5969").salaryNote.includes("84名") && byId16("sec-5969").salaryNote.includes("代表性は限られる"));
  assert.ok(byId16("sec-5952").salaryNote.includes("87名") && byId16("sec-5952").salaryNote.includes("代表性は限られる"));
  assert.ok(byId16("sec-7128").salaryNote.includes("従業員数の算出方法を一部変更") && byId16("sec-7128").salaryNote.includes("兼務者を除外"));
  assert.ok(byId16("sec-8190").note.includes("岡谷不動産") && byId16("sec-8190").note.includes("10.002%") && byId16("sec-8190").sourceUrls.includes("https://www.release.tdnet.info/inbs/140120260817522045.pdf"));
  assert.ok(byId16("sec-3088").salaryNote.includes("最大人員会社はココカラファインヘルスケアであり、マツモトキヨシではない"));
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-25", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[16].change.includes("第19回50社バッチ"));
  assert.strictEqual(meta.changelog[18].version, "0.50.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});


ok("完全網羅工程第17回50社バッチ（v0.50.0）", () => {
  const batchIds = ["sec-2923", "sec-3111", "sec-3447", "sec-3529", "sec-3951", "sec-3953", "sec-4026", "sec-4112", "sec-4212", "sec-4623", "sec-4960", "sec-5218", "sec-5273", "sec-5343", "sec-5367", "sec-5603", "sec-5933", "sec-6294", "sec-6345", "sec-6351", "sec-6474", "sec-6496", "sec-6969", "sec-7279", "sec-7716", "sec-2060", "sec-3433", "sec-3950", "sec-4362", "sec-4465", "sec-4587", "sec-4956", "sec-4977", "sec-5018", "sec-5344", "sec-5384", "sec-5702", "sec-5753", "sec-5819", "sec-6101", "sec-6277", "sec-6418", "sec-6745", "sec-6800", "sec-6960", "sec-7003", "sec-7226", "sec-7231", "sec-7296", "sec-7943"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("東京都")).length, 8);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("大阪府")).length, 20);
  assert.ok(!companies.some((c) => c.id === "sec-5337"), "単体10名で代表性不足のダントーホールディングスは収録しない");
  assert.ok(!companies.some((c) => c.id === "sec-7743"), "上場廃止決定・整理銘柄のシードは収録しない");
  const byId17 = (id) => companies.find((c) => c.id === id);
  assert.ok(byId17("sec-3111").salaryNote.includes("40名") && byId17("sec-3111").salaryNote.includes("代表性"));
  assert.ok(byId17("sec-5753").salaryNote.includes("92名") && byId17("sec-5753").salaryNote.includes("代表性"));
  assert.strictEqual(byId17("sec-5018").jobAxes[0], "インフラ・交通");
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-25", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[16].change.includes("第19回50社バッチ"));
  assert.strictEqual(meta.changelog[16].version, "0.52.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("完全網羅工程第18回50社バッチ（v0.51.0）", () => {
  const batchIds = ["sec-7421", "sec-3317", "sec-3536", "sec-9976", "sec-3020", "sec-3059", "sec-6195", "sec-6565", "sec-3977", "sec-372a", "sec-8594", "sec-7325", "sec-297a", "sec-9057", "sec-9362", "sec-9365", "sec-1764", "sec-1832", "sec-2983", "sec-8225", "sec-8089", "sec-7590", "sec-3988", "sec-4439", "sec-9471", "sec-8255", "sec-141a", "sec-1835", "sec-7175", "sec-2760", "sec-3199", "sec-9193", "sec-9090", "sec-8617", "sec-3360", "sec-7730", "sec-7740", "sec-1820", "sec-2678", "sec-9830", "sec-8057", "sec-8793", "sec-8628", "sec-9470", "sec-1848", "sec-8130", "sec-6788", "sec-7220", "sec-9837", "sec-9824"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("東京都")).length, 10);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("大阪府")).length, 5);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("メーカー")).length, 4);
  assert.ok(!companies.some((c) => c.id === "sec-8798"), "監理銘柄のアドバンスクリエイトは収録しない");
  assert.ok(!companies.some((c) => c.id === "sec-9366"), "監理銘柄・公開買付けのサンリツは収録しない");
  assert.ok(!companies.some((c) => c.id === "sec-3191"), "上場廃止予定のジョイフル本田は収録しない");
  assert.strictEqual(companies.find((c) => c.id === "sec-8225").listed, "東証スタンダード・名証メイン");
  const byId18 = (id) => companies.find((c) => c.id === id);
  assert.strictEqual(byId18("sec-9471").jobAxes[0], "法人営業・ソリューション営業");
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-26", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[16].change.includes("第19回50社バッチ"));
  assert.strictEqual(meta.changelog[16].version, "0.52.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("完全網羅工程第19回50社バッチ（v0.52.0）", () => {
  const batchIds = ["sec-4245", "sec-7820", "sec-7827", "sec-3892", "sec-5074", "sec-4814", "sec-5244", "sec-634a", "sec-6470", "sec-7227", "sec-5704", "sec-9959", "sec-7604", "sec-3169", "sec-3221", "sec-3172", "sec-7682", "sec-9539", "sec-1997", "sec-9914", "sec-7427", "sec-7486", "sec-9145", "sec-9326", "sec-7804", "sec-3662", "sec-4440", "sec-6276", "sec-8118", "sec-6590", "sec-8076", "sec-7947", "sec-1964", "sec-9880", "sec-7065", "sec-3252", "sec-7173", "sec-8157", "sec-8060", "sec-8622", "sec-9302", "sec-7433", "sec-9147", "sec-9551", "sec-7148", "sec-7164", "sec-4082", "sec-4365", "sec-4366", "sec-4369"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("東京都")).length, 13);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("大阪府")).length, 8);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("メーカー")).length, 16);
  assert.ok(!companies.some((c) => c.id === "sec-2612"), "監理銘柄のかどや製油は収録しない");
  assert.ok(!companies.some((c) => c.id === "sec-3276"), "上場廃止予定のJPMCは収録しない");
  assert.ok(!companies.some((c) => c.id === "sec-3628"), "監理・TOB対象のデータホライゾンは収録しない");
  assert.ok(companies.find((c) => c.id === "sec-8136").salary < 700, "原文699.9923万円で700万円未満のサンリオは700万円以上帯に入れない（第25回で450〜700万円帯として収録）");
  assert.ok(!companies.some((c) => c.id === "sec-9142"), "九州旅客鉄道は既収録jr-kyushuと重複するため収録しない");
  assert.ok(!companies.some((c) => c.id === "sec-9201"), "日本航空は既収録jalと重複するため収録しない");
  assert.ok(!companies.some((c) => c.id === "sec-9020"), "東日本旅客鉄道は既収録jr-eastと重複するため収録しない");
  const byId19 = (id) => companies.find((c) => c.id === id);
  assert.deepStrictEqual([...byId19("sec-634a").jobAxes], ["SaaS"], "レイヤードはSaaS軸（個別上書き）");
  assert.deepStrictEqual([...byId19("sec-9880").jobAxes], ["法人営業・ソリューション営業"], "イノテックは法人営業軸（個別上書き）");
  assert.deepStrictEqual([...byId19("sec-9551").jobAxes], ["インフラ・交通"], "メタウォーターはインフラ・交通軸（個別上書き）");
  assert.deepStrictEqual([...byId19("sec-7065").jobAxes], ["インフラ・交通"], "ユーピーアールはインフラ・交通軸（個別上書き）");
  assert.strictEqual(byId19("sec-7065").hq, "東京都千代田区");
  assert.ok(byId19("sec-7065").locationLabel.includes("登記本店は山口県宇部市"));
  assert.ok(byId19("sec-9959").salaryNote.includes("439.8万円で450万円未満"));
  assert.ok(byId19("sec-3662").salaryNote.includes("528.3万円で700万円未満"));
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-26", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[16].change.includes("第19回50社バッチ"));
  assert.strictEqual(meta.changelog[16].version, "0.52.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("完全網羅工程第20回50社バッチ（v0.53.0）", () => {
  const batchIds = ["sec-7997", "sec-5967", "sec-3058", "sec-3066", "sec-3184", "sec-9885", "sec-9902", "sec-4246", "sec-4251", "sec-4361", "sec-6316", "sec-7746", "sec-7291", "sec-6584", "sec-7806", "sec-6292", "sec-2917", "sec-9367", "sec-9687", "sec-1873", "sec-9872", "sec-9312", "sec-6364", "sec-6744", "sec-3877", "sec-2726", "sec-2270", "sec-1942", "sec-1777", "sec-6507", "sec-4985", "sec-7911", "sec-7912", "sec-2264", "sec-6368", "sec-2432", "sec-9468", "sec-8154", "sec-2201", "sec-6178", "sec-6135", "sec-5703", "sec-9962", "sec-8708", "sec-3291", "sec-4927", "sec-5301", "sec-4203", "sec-7966", "sec-1982"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("東京都")).length, 31);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("大阪府")).length, 6);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("メーカー")).length, 29);
  assert.ok(!companies.some((c) => c.id === "sec-4088"), "特別注意銘柄のエア・ウォーターは収録しない");
  assert.ok(!batchIds.includes("sec-4098"), "チタン工業は第20回に含めない（第21回でhttps到達確認後に収録）");
  assert.ok(!companies.some((c) => c.id === "sec-9508"), "上場廃止した九州電力は収録しない");
  assert.ok(!batchIds.includes("sec-2501"), "サッポロホールディングスは既収録サッポロビールと重複するため第20回に含めない");
  assert.ok(!companies.some((c) => c.id === "sec-8541"), "上場廃止予定の愛媛銀行は収録しない");
  assert.ok(!batchIds.includes("sec-7322") && !batchIds.includes("sec-4208"), "既収録の三十三FG・UBEは第20回に含めない");
  const byId20 = (id) => companies.find((c) => c.id === id);
  assert.deepStrictEqual([...byId20("sec-2432").jobAxes], ["小売・サービス"], "ディー・エヌ・エーは小売・サービス軸（個別上書き）");
  assert.deepStrictEqual([...byId20("sec-9468").jobAxes], ["小売・サービス"], "KADOKAWAは小売・サービス軸（個別上書き）");
  assert.strictEqual(byId20("sec-2270").hq, "東京都港区");
  assert.ok(byId20("sec-2270").locationLabel.includes("登記本店は北海道札幌市東区"));
  assert.strictEqual(byId20("sec-2270").listed, "東証プライム・札証");
  assert.ok(byId20("sec-3058").salaryNote.includes("429.2万円") && byId20("sec-3058").salaryNote.includes("450万円未満"));
  assert.ok(byId20("sec-6178").salaryNote.includes("650.3万円") && byId20("sec-6178").salaryNote.includes("700万円未満"));
  assert.ok(byId20("sec-2432").salaryNote.includes("特別報奨金"));
  // 第20回監査必須修正
  assert.strictEqual(byId20("sec-6584").hq, "茨城県古河市");
  assert.ok(byId20("sec-6584").locationLabel.includes("東京本社は東京都渋谷区の営業拠点"));
  assert.strictEqual(byId20("sec-5703").hq, "東京都港区");
  assert.strictEqual(byId20("sec-3184").listed, "東証スタンダード・名証メイン");
  assert.ok(byId20("sec-3184").salaryNote.includes("グループにおける勤続年数を通算"));
  assert.ok(byId20("sec-3877").sourceUrls[0].endsWith("S100YJ03.pdf"));
  assert.strictEqual(byId20("sec-3877").salary, 649);
  assert.ok(byId20("sec-4361").salaryNote.includes("賞与及び時間外割増"));
  assert.ok(byId20("sec-6744").salaryNote.includes("基準賃金に賞与"));
  assert.ok(byId20("sec-9962").salaryNote.includes("注記は原文にない"));
  assert.ok(byId20("sec-3291").salaryNote.includes("注記は原文にない"));
  assert.ok(byId20("sec-3066").salaryNote.includes("パート・アルバイト等の数値は含まれていない"));
  assert.ok(byId20("sec-9687").salaryNote.includes("常用パート従業員が含まれている"));
  assert.ok(byId20("sec-3058").sourceUrls.some((u) => u.includes("nse.or.jp")));
  assert.ok(byId20("sec-1777").sourceUrls.some((u) => u.includes("140120261223501248")));
  assert.ok(byId20("sec-2726").sourceUrls.some((u) => u.includes("140120261208593063")));
  assert.ok(byId20("sec-7911").locationLabel.includes("登記本店は東京都台東区"));
  assert.ok(!byId20("sec-1982").salaryNote.includes("訂正報告書"));
  assert.ok(byId20("sec-6364").salaryNote.includes("公式URLは直接到達を確認できておらず"));
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-26", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[15].change.includes("第20回50社バッチ"));
  assert.strictEqual(meta.changelog[16].version, "0.52.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});


ok("完全網羅工程第21回50社バッチ（v0.54.0）", () => {
  const batchIds = ["sec-8584", "sec-6976", "sec-9828", "sec-2332", "sec-6481", "sec-6999", "sec-5986", "sec-9656", "sec-604a", "sec-7554", "sec-5724", "sec-6159", "sec-1771", "sec-280a", "sec-3434", "sec-3359", "sec-4995", "sec-3091", "sec-7412", "sec-6090", "sec-4098", "sec-7711", "sec-7254", "sec-5279", "sec-7771", "sec-6333", "sec-6144", "sec-7525", "sec-2354", "sec-3166", "sec-7510", "sec-5994", "sec-6430", "sec-2053", "sec-8931", "sec-5304", "sec-3004", "sec-7460", "sec-6331", "sec-3477", "sec-5079", "sec-8085", "sec-7972", "sec-1952", "sec-7211", "sec-5838", "sec-3288", "sec-6417", "sec-8624", "sec-1961"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("東京都")).length, 14);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("大阪府")).length, 2);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("メーカー")).length, 23);
  assert.ok(!companies.some((c) => c.id === "sec-7630"), "監理銘柄の壱番屋は収録しない");
  assert.ok(!companies.some((c) => c.id === "sec-6727"), "監理銘柄のワコムは収録しない");
  assert.ok(!companies.some((c) => c.id === "sec-4626"), "監理銘柄の太陽ホールディングスは収録しない");
  const byId21 = (id) => companies.find((c) => c.id === id);
  assert.ok(byId21("sec-4098").officialUrl.startsWith("https://"), "チタン工業はhttps到達確認後に収録");
  assert.ok(byId21("sec-3166").salaryNote.includes("491.9万円") && byId21("sec-3166").salaryNote.includes("700万円未満"));
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-26", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  assert.ok(meta.changelog[14].change.includes("第21回50社バッチ"));
  assert.strictEqual(meta.changelog[15].version, "0.53.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});


ok("完全網羅工程第22回50社バッチ（v0.55.0）", () => {
  const batchIds = ["sec-5616", "sec-7779", "sec-3539", "sec-3293", "sec-211A", "sec-2974", "sec-7673", "sec-7567", "sec-9906", "sec-4392", "sec-3967", "sec-9311", "sec-2916", "sec-7409", "sec-5208", "sec-7841", "sec-6928", "sec-5356", "sec-6338", "sec-559A", "sec-6663", "sec-6289", "sec-6666", "sec-6521", "sec-7264", "sec-9027", "sec-2930", "sec-5885", "sec-5445", "sec-5989", "sec-218A", "sec-3443", "sec-9790", "sec-7821", "sec-1780", "sec-6284", "sec-7369", "sec-5698", "sec-2902", "sec-4569", "sec-7965", "sec-2153", "sec-1407", "sec-1518", "sec-646A", "sec-409A", "sec-4595", "sec-6402", "sec-3046", "sec-6235"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("東京都")).length, 8);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("大阪府")).length, 1);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("メーカー")).length, 28);
  assert.ok(!companies.some((c) => c.id === "sec-3191"), "上場廃止予定のジョイフル本田は収録しない");
  assert.ok(!companies.some((c) => c.id === "sec-6594"), "特別注意銘柄のニデックは収録しない");
  assert.ok(!companies.some((c) => c.id === "sec-4530"), "上場廃止済みの久光製薬は収録しない");
  const byId22 = (id) => companies.find((c) => c.id === id);
  assert.deepStrictEqual([...byId22("sec-5616").jobAxes], ["小売・サービス"], "雨風太陽は小売・サービス軸（個別上書き）");
  assert.ok(byId22("sec-5616").officialUrl.includes("ame-kaze-taiyo.jp"));
  assert.ok(!companies.some((c) => c.id === "sec-6674"), "ジーエス・ユアサは既収録gs-yuasaと重複するため収録しない");
  assert.strictEqual(new Set(companies.map((c) => c.name)).size, companies.length, "社名重複なし");
  assert.ok(byId22("sec-9027").salaryNote.includes("475.7万円"));
  assert.ok(byId22("sec-3046").salaryNote.includes("477.6万円") && byId22("sec-3046").salaryNote.includes("700万円未満"));
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-26", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[13].version, "0.55.0");
  assert.ok(meta.changelog[13].change.includes("第22回50社バッチ"));
  assert.strictEqual(meta.changelog[14].version, "0.54.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});


ok("完全網羅工程第23回50社バッチ（v0.56.0）", () => {
  const batchIds = ["sec-6464", "sec-8920", "sec-1380", "sec-7444", "sec-7593", "sec-5852", "sec-8145", "sec-7538", "sec-8018", "sec-7130", "sec-5184", "sec-7810", "sec-9643", "sec-1716", "sec-4345", "sec-2445", "sec-1770", "sec-6517", "sec-9856", "sec-9708", "sec-7918", "sec-7458", "sec-3151", "sec-7482", "sec-8252", "sec-8041", "sec-7483", "sec-1976", "sec-7481", "sec-7609", "sec-7488", "sec-9857", "sec-5857", "sec-4665", "sec-4658", "sec-8996", "sec-1914", "sec-1788", "sec-1798", "sec-1768", "sec-2999", "sec-8410", "sec-8572", "sec-8698", "sec-4886", "sec-4337", "sec-8237", "sec-7860", "sec-4816", "sec-7575"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("東京都")).length, 18);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("大阪府")).length, 13);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("メーカー")).length, 8);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("法人営業・ソリューション営業")).length, 14);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("小売・サービス")).length, 13);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("建設・不動産")).length, 12);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("金融")).length, 3);
  assert.ok(!companies.some((c) => c.id === "sec-5757"), "提出会社従業員0名のCKサンエツは収録しない");
  assert.ok(!companies.some((c) => c.id === "sec-9760"), "単体4名の進学会ホールディングスは収録しない");
  assert.ok(!companies.some((c) => c.id === "sec-8918"), "単体11名のランドは収録しない");
  assert.ok(!companies.some((c) => c.id === "sec-7570"), "提出会社単体の平均給与開示がない橋本総業ホールディングスは収録しない");
  assert.ok(!companies.some((c) => c.id === "sec-1853"), "監理銘柄の森組は収録しない");
  assert.ok(!companies.some((c) => c.id === "sec-7630"), "監理銘柄の壱番屋は収録しない");
  assert.ok(!companies.some((c) => c.id === "sec-6594"), "特別注意銘柄のニデックは収録しない");
  const byId23 = (id) => companies.find((c) => c.id === id);
  assert.strictEqual(byId23("sec-6464").hq, "大阪府大阪市中央区");
  assert.ok(byId23("sec-6464").locationLabel.includes("登記上の本店所在地は奈良県葛城市"));
  assert.strictEqual(byId23("sec-2999").hq, "東京都中央区");
  assert.ok(byId23("sec-2999").locationLabel.includes("登記上の本店所在地は静岡県静岡市清水区"));
  assert.strictEqual(byId23("sec-1788").hq, "滋賀県栗東市");
  assert.strictEqual(byId23("sec-5184").salary, 699.1);
  assert.strictEqual(byId23("sec-6517").salary, 679.9);
  assert.ok(byId23("sec-7593").salaryNote.includes("ホンダカーズ東海432名"));
  assert.ok(byId23("sec-8698").salaryNote.includes("コインチェック231名"));
  assert.ok(byId23("sec-7918").salaryNote.includes("含否は原文注記に記載がない"));
  assert.deepStrictEqual([...byId23("sec-4345").jobAxes], ["建設・不動産"], "シーティーエスは建設・不動産軸（個別上書き）");
  assert.deepStrictEqual([...byId23("sec-7860").jobAxes], ["小売・サービス"], "エイベックスは小売・サービス軸（個別上書き）");
  assert.deepStrictEqual([...byId23("sec-4816").jobAxes], ["小売・サービス"], "東映アニメーションは小売・サービス軸（個別上書き）");
  assert.strictEqual(new Set(companies.map((c) => c.name)).size, companies.length, "社名重複なし");
  assert.strictEqual(new Set(companies.map((c) => c.id)).size, companies.length, "ID重複なし");
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-26", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.ok(byId23("sec-8018").salaryNote.includes("通勤手当を含んでおりません"), "三共生興 注記4完結");
  assert.ok(byId23("sec-8018").salaryNote.includes("従業員数が43名増加") && byId23("sec-8018").salaryNote.includes("三共生興アパレルファッション株式会社を吸収合併"), "三共生興 注記5併記");
  assert.strictEqual(byId23("sec-5184").hq, "兵庫県神戸市中央区", "ニチリン hq維持");
  assert.ok(byId23("sec-5184").locationLabel.includes("登記上の本店所在地") && byId23("sec-5184").locationLabel.includes("姫路市別所町佐土1118番地"), "ニチリン 登記本店・連絡場所併記");
  assert.ok(byId23("sec-9708").note.includes("流通株式比率は26.11%"), "帝国ホテル 流通株式比率note");
  assert.ok(byId23("sec-2445").note.includes("2026年3月30日付で東証プライム市場からスタンダード市場へ"), "タカミヤ 市場区分変更note");
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[12].version, "0.56.0");
  assert.ok(meta.changelog[12].change.includes("第23回50社バッチ"));
  assert.strictEqual(meta.changelog[13].version, "0.55.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("完全網羅工程第24回50社バッチ（v0.57.0）", () => {
  const batchIds = ["sec-7521", "sec-7456", "sec-9034", "sec-9363", "sec-9036", "sec-9388", "sec-7508", "sec-3542", "sec-8160", "sec-6547", "sec-7494", "sec-5283", "sec-8104", "sec-3321", "sec-7438", "sec-3835", "sec-4430", "sec-4447", "sec-5257", "sec-6439", "sec-6408", "sec-6286", "sec-6482", "sec-9780", "sec-6564", "sec-4771", "sec-8179", "sec-8046", "sec-3241", "sec-3355", "sec-8117", "sec-9619", "sec-5071", "sec-4820", "sec-3965", "sec-7246", "sec-5013", "sec-6859", "sec-6226", "sec-6822", "sec-9633", "sec-8091", "sec-8032", "sec-9716", "sec-9733", "sec-9755", "sec-9832", "sec-5075", "sec-3173", "sec-6946"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { ...L.defaultConditionPrefs(), ...L.HARUMA_PRESET }).length, 277);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("東京都")).length, 11);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("大阪府")).length, 13);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("メーカー")).length, 9);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("小売・サービス")).length, 15);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("法人営業・ソリューション営業")).length, 13);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("ITコンサル・上流SIer")).length, 6);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("インフラ・交通")).length, 5);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("建設・不動産")).length, 2);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("東京都")).length, 902);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("大阪府")).length, 310);
  assert.strictEqual(new Set(companies.map((c) => c.industry)).size, 222);
  assert.strictEqual(new Set(companies.map((c) => L.prefectureOfHq(c.hq))).size, 47);
  // 除外判断（整理・監理・特別注意・TOB・非上場・代表性不足・単体開示なし）
  for (const id of ["sec-1382", "sec-7522", "sec-8798", "sec-4933", "sec-6391", "sec-2371",
    "sec-4626", "sec-6727", "sec-4088", "sec-6594", "sec-8806", "sec-4917", "sec-2475",
    "sec-2935", "sec-7679", "sec-4072"]) {
    assert.ok(!companies.some((c) => c.id === id), id + " は収録しない");
  }
  // スラッグidで既収録の3社は重複追加されていない
  for (const id of ["toho-gas", "sotetsu-holdings", "sumitomo-realty"]) {
    assert.strictEqual(companies.filter((c) => c.id === id).length, 1, id);
  }
  assert.strictEqual(new Set(companies.map((c) => c.name)).size, companies.length, "社名重複なし");
  assert.strictEqual(new Set(companies.map((c) => c.id)).size, companies.length, "ID重複なし");
  const byId24 = (id) => companies.find((c) => c.id === id);
  assert.strictEqual(byId24("sec-8179").hq, "東京都世田谷区");
  assert.ok(byId24("sec-8179").locationLabel.includes("登記本店は福岡県福岡市博多区"));
  assert.strictEqual(byId24("sec-6946").hq, "神奈川県横浜市都筑区");
  assert.ok(byId24("sec-6946").locationLabel.includes("登記本店は神奈川県横浜市瀬谷区"));
  assert.deepStrictEqual([...byId24("sec-9388").jobAxes], ["小売・サービス"], "パパネッツは小売・サービス軸（個別上書き）");
  assert.deepStrictEqual([...byId24("sec-6564").jobAxes], ["インフラ・交通"], "ミダックホールディングスはインフラ・交通軸（個別上書き）");
  assert.ok(byId24("sec-9034").salaryNote.includes("賞与・基準外賃金の含否は従業員表注記に記"));
  assert.strictEqual(byId24("sec-3173").salary, 710.0);
  assert.ok(byId24("sec-3173").salaryNote.includes("7.1百万円"));
  assert.ok(byId24("sec-9733").note.includes("東進ドットコム内の会社ページ"));
  assert.strictEqual(byId24("sec-5075").listed, "名証ネクスト");
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-26", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[11].version, "0.57.0");
  assert.ok(meta.changelog[11].change.includes("第24回50社バッチ"));
  assert.strictEqual(meta.changelog[12].version, "0.56.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("完全網羅工程第25回50社バッチ（v0.58.0）", () => {
  const batchIds = ["sec-6570", "sec-9913", "sec-7640", "sec-6342", "sec-6347", "sec-6149", "sec-6327", "sec-6615", "sec-9313", "sec-6614", "sec-6629", "sec-6635", "sec-6668", "sec-6736", "sec-6763", "sec-6907", "sec-6961", "sec-6908", "sec-9888", "sec-8136", "sec-2698", "sec-9073", "sec-3865", "sec-8111", "sec-5817", "sec-7725", "sec-7235", "sec-6393", "sec-6678", "sec-4107", "sec-7544", "sec-6209", "sec-6777", "sec-6915", "sec-6912", "sec-6877", "sec-8137", "sec-5078", "sec-7505", "sec-9908", "sec-8150", "sec-3036", "sec-3139", "sec-8097", "sec-8074", "sec-6463", "sec-4579", "sec-9127", "sec-5537", "sec-8508"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { ...L.defaultConditionPrefs(), ...L.HARUMA_PRESET }).length, 277);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("東京都")).length, 23);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("大阪府")).length, 0);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("メーカー")).length, 29);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("法人営業・ソリューション営業")).length, 11);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("小売・サービス")).length, 4);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("インフラ・交通")).length, 3);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("金融")).length, 1);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("建設・不動産")).length, 2);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("東京都")).length, 902);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("大阪府")).length, 310);
  assert.strictEqual(new Set(companies.map((c) => c.industry)).size, 222);
  assert.strictEqual(new Set(companies.map((c) => L.prefectureOfHq(c.hq))).size, 47);
  // 除外判断（上場廃止予定・持株会社化・MBO・単体開示なし・代表性不足・非上場・450万円未満）
  for (const id of ["sec-8334", "sec-8331", "sec-8337", "sec-8541", "sec-9508", "sec-3544", "sec-7384",
    "sec-8281", "sec-9435", "sec-8917", "sec-2730"]) {
    assert.ok(!companies.some((c) => c.id === id), id + " は収録しない");
  }
  // スラッグidで既収録の7社は重複追加されていない
  for (const id of ["arcs", "brother-industries", "yokohama-fg", "unicharm", "toyota-tsusho",
    "awa-bank", "kyoto-fg"]) {
    assert.strictEqual(companies.filter((c) => c.id === id).length, 1, id);
  }
  assert.strictEqual(new Set(companies.map((c) => c.name)).size, companies.length, "社名重複なし");
  assert.strictEqual(new Set(companies.map((c) => c.id)).size, companies.length, "ID重複なし");
  const byId25 = (id) => companies.find((c) => c.id === id);
  // 実質本社判定（登記本店と連絡場所・実質本社の併記）
  assert.strictEqual(byId25("sec-3865").hq, "東京都中央区");
  assert.ok(byId25("sec-3865").locationLabel.includes("登記本店は新潟県長岡市"));
  assert.strictEqual(byId25("sec-6736").hq, "愛知県名古屋市中村区");
  assert.ok(byId25("sec-6736").locationLabel.includes("登記本店は愛知県江南市"));
  assert.strictEqual(byId25("sec-7725").hq, "神奈川県横浜市金沢区");
  assert.ok(byId25("sec-7725").locationLabel.includes("横浜市中区山下町2"));
  assert.strictEqual(byId25("sec-8111").hq, "東京都港区");
  assert.ok(byId25("sec-8111").locationLabel.includes("富山県小矢部市清沢210"));
  assert.ok(byId25("sec-8111").sourceUrls.includes("https://about.goldwin.co.jp/about/company"));
  assert.strictEqual(byId25("sec-8097").hq, "東京都千代田区");
  assert.ok(byId25("sec-8097").locationLabel.includes("東京都品川区東大井5-22-5"));
  // 監査必須修正: 重複上場4社
  assert.strictEqual(byId25("sec-6615").listed, "東証プライム・名証メイン");
  assert.strictEqual(byId25("sec-6342").listed, "東証スタンダード・名証メイン");
  assert.strictEqual(byId25("sec-9913").listed, "東証スタンダード・名証メイン");
  assert.strictEqual(byId25("sec-9073").listed, "東証スタンダード・名証メイン");
  // 監査必須修正: 算出対象注記27社は原文どおり（明記なし表記を残さない）
  for (const id of ["sec-6570", "sec-6149", "sec-6614", "sec-6635", "sec-6736", "sec-6907",
    "sec-6961", "sec-6908", "sec-9888", "sec-9073", "sec-3865", "sec-7725", "sec-7235",
    "sec-6393", "sec-7544", "sec-6915", "sec-5078", "sec-7505", "sec-9908", "sec-8150",
    "sec-3036", "sec-3139", "sec-8097", "sec-8074", "sec-6463", "sec-8137", "sec-4107"]) {
    assert.ok(!byId25(id).salaryNote.includes("記載なし") && !byId25(id).salaryNote.includes("明記なし"), id);
    assert.ok(byId25(id).salaryNote.includes("含んでおります") || byId25(id).salaryNote.includes("含んでいる") || byId25(id).salaryNote.includes("含めております"), id);
  }
  assert.ok(byId25("sec-7640").note.includes("流通時価総額が10億円未満"));
  assert.ok(byId25("sec-8136").salaryNote.includes("正社員及び専門正社員"));
  // 原文700万円未満は低帯域（丸めで700.0にしない）
  assert.strictEqual(byId25("sec-8136").salary, 699.9);
  assert.ok(byId25("sec-8136").salaryNote.includes("6,999,923円"));
  assert.strictEqual(byId25("sec-6908").salary, 699.9);
  // 持株会社の最大人員会社併記・帯域下限注意
  assert.ok(byId25("sec-6209").salaryNote.includes("株式会社リケン"));
  assert.ok(byId25("sec-6777").salaryNote.includes("santec LIS"));
  assert.ok(byId25("sec-6777").salaryNote.includes("700万円"));
  assert.ok(byId25("sec-6912").salaryNote.includes("菊水電子工業"));
  assert.ok(byId25("sec-7544").salaryNote.includes("最大人員会社の給与開示はなし"));
  assert.ok(byId25("sec-6877").salaryNote.includes("最大人員会社の給与開示はなし"));
  assert.ok(byId25("sec-8508").salaryNote.includes("最大人員会社の給与開示はなし"));
  // 単体100人未満の代表性注意
  for (const id of ["sec-6347", "sec-9313", "sec-7725", "sec-7544", "sec-6777",
    "sec-6912", "sec-6877", "sec-4579", "sec-9127", "sec-8508"]) {
    assert.ok(byId25(id).salaryNote.includes("代表性に注意"), id);
  }
  assert.strictEqual(byId25("sec-5537").listed, "東証グロース");
  assert.strictEqual(byId25("sec-4579").listed, "東証グロース");
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-26", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[10].version, "0.58.0");
  assert.ok(meta.changelog[10].change.includes("第25回50社バッチ"));
  assert.strictEqual(meta.changelog[11].version, "0.57.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});



ok("完全網羅工程第26回50社バッチ（v0.59.0）", () => {
  const batchIds = ["sec-9060", "sec-1994", "sec-9767", "sec-9647", "sec-9930", "sec-9327", "sec-8771", "sec-6772", "sec-6864", "sec-6867", "sec-6855", "sec-6899", "sec-6166", "sec-6233", "sec-6230", "sec-7185", "sec-9628", "sec-8125", "sec-9761", "sec-7527", "sec-1444", "sec-2875", "sec-2229", "sec-9997", "sec-1758", "sec-4922", "sec-4928", "sec-2602", "sec-2004", "sec-2281", "sec-1301", "sec-1419", "sec-1333", "sec-2784", "sec-7459", "sec-4902", "sec-8050", "sec-8570", "sec-1662", "sec-8747", "sec-9699", "sec-5715", "sec-3099", "sec-8071", "sec-3176", "sec-8061", "sec-8023", "sec-1736", "sec-4761", "sec-6231"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { ...L.defaultConditionPrefs(), ...L.HARUMA_PRESET }).length, 277);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("東京都")).length, 30);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("大阪府")).length, 8);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("メーカー")).length, 22);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("小売・サービス")).length, 7);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("法人営業・ソリューション営業")).length, 7);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("建設・不動産")).length, 5);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("金融")).length, 4);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("ITコンサル・上流SIer")).length, 3);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("インフラ・交通")).length, 2);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("東京都")).length, 902);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("大阪府")).length, 310);
  assert.strictEqual(new Set(companies.map((c) => c.industry)).size, 222);
  assert.strictEqual(new Set(companies.map((c) => L.prefectureOfHq(c.hq))).size, 47);
  for (const id of ["sec-1853", "sec-2533", "sec-2498", "sec-4626", "sec-6472"]) {
    assert.ok(!companies.some((c) => c.id === id), id + " は収録しない");
  }
  assert.strictEqual(new Set(companies.map((c) => c.name)).size, companies.length, "社名重複なし");
  assert.strictEqual(new Set(companies.map((c) => c.id)).size, companies.length, "ID重複なし");
  const byId26 = (id) => companies.find((c) => c.id === id);
  assert.strictEqual(byId26("sec-6899").listed, "東証スタンダード・名証メイン重複上場");
  assert.ok(byId26("sec-6899").sourceUrls.includes("https://www.release.tdnet.info/inbs/140120260916537207.pdf"));
  assert.strictEqual(byId26("sec-1444").listed, "東証グロース・名証ネクスト重複上場");
  assert.strictEqual(byId26("sec-1419").listed, "東証プライム・福証本則重複上場");
  assert.strictEqual(byId26("sec-8071").listed, "名証メイン");
  assert.strictEqual(byId26("sec-1736").hq, "東京都千代田区");
  assert.ok(byId26("sec-1736").salaryNote.includes("2026年7月22日"));
  assert.strictEqual(byId26("sec-7527").hq, "福岡県福岡市中央区");
  assert.ok(byId26("sec-7527").salaryNote.includes("賞与の含否は注記に明記なし"));
  assert.strictEqual(byId26("sec-7185").salary, 699.8);
  assert.strictEqual(byId26("sec-2875").salary, 698.6);
  assert.ok(byId26("sec-4922").salaryNote.includes("7,269,021円"));
  assert.ok(byId26("sec-9628").salaryNote.includes("家族葬のファミーユ") && byId26("sec-9628").salaryNote.includes("450万円未満"));
  assert.ok(byId26("sec-7459").salaryNote.includes("メディスケット") && byId26("sec-7459").salaryNote.includes("限定職"));
  assert.ok(byId26("sec-7459").salaryNote.includes("賞与・基準外賃金に関する注記はなし"));
  assert.ok(byId26("sec-3099").salaryNote.includes("直接雇用従業員が不在"));
  assert.ok(byId26("sec-6864").salaryNote.includes("名称は推定しない"));
  assert.deepStrictEqual([...byId26("sec-8023").jobAxes], ["ITコンサル・上流SIer"]);
  for (const id of ["sec-9767", "sec-6772", "sec-6864", "sec-6867", "sec-6166", "sec-7185",
    "sec-9628", "sec-7527", "sec-1444", "sec-4928", "sec-2784", "sec-9699"]) {
    assert.ok(byId26(id).salaryNote.includes("代表性に注意"), id);
  }
  for (const id of ["sec-9767", "sec-6772", "sec-6166", "sec-3099"]) {
    assert.ok(byId26(id).salaryNote.includes("直接到達は未確認"), id);
  }
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-27", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.changelog[8].version, "0.60.0");
  assert.ok(meta.changelog[8].change.includes("第27回50社バッチ"));
  assert.strictEqual(meta.changelog[10].version, "0.58.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("完全網羅工程第27回50社バッチ（v0.60.0）", () => {
  const batchIds = ["sec-7975", "sec-7894", "sec-7888", "sec-4538", "sec-6382", "sec-6161", "sec-6994", "sec-6964", "sec-7769", "sec-7713", "sec-7284", "sec-6267", "sec-8077", "sec-2668", "sec-3065", "sec-4341", "sec-3816", "sec-2156", "sec-2163", "sec-4577", "sec-6036", "sec-3863", "sec-7606", "sec-4931", "sec-2927", "sec-6387", "sec-4599", "sec-6246", "sec-4685", "sec-1810", "sec-1882", "sec-1975", "sec-1938", "sec-9743", "sec-2216", "sec-4404", "sec-4116", "sec-4526", "sec-4951", "sec-5938", "sec-5930", "sec-6287", "sec-6941", "sec-7734", "sec-8007", "sec-8081", "sec-8706", "sec-4832", "sec-9640", "sec-9601"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { ...L.defaultConditionPrefs(), ...L.HARUMA_PRESET }).length, 277);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("東京都")).length, 24);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("大阪府")).length, 11);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("メーカー")).length, 29);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("法人営業・ソリューション営業")).length, 7);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("建設・不動産")).length, 5);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("小売・サービス")).length, 4);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("ITコンサル・上流SIer")).length, 4);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("金融")).length, 1);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("東京都")).length, 902);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("大阪府")).length, 310);
  assert.strictEqual(new Set(companies.map((c) => c.industry)).size, 222);
  assert.strictEqual(new Set(companies.map((c) => L.prefectureOfHq(c.hq))).size, 47);
  // 除外判断（単体4名で代表性不足）
  assert.ok(!companies.some((c) => c.id === "sec-4671"), "sec-4671 は収録しない");
  assert.strictEqual(new Set(companies.map((c) => c.name)).size, companies.length, "社名重複なし");
  assert.strictEqual(new Set(companies.map((c) => c.id)).size, companies.length, "ID重複なし");
  const byId27 = (id) => companies.find((c) => c.id === id);
  // 重複上場・単独上場
  assert.strictEqual(byId27("sec-7975").listed, "東証スタンダード・名証メイン");
  assert.strictEqual(byId27("sec-6267").listed, "東証スタンダード・名証メイン");
  assert.strictEqual(byId27("sec-6036").listed, "東証プライム・名証プレミア");
  assert.strictEqual(byId27("sec-5938").listed, "東証プライム・名証プレミア");
  assert.strictEqual(byId27("sec-9601").listed, "東証プライム・福岡証券取引所・札幌証券取引所");
  assert.strictEqual(byId27("sec-7894").listed, "福岡証券取引所");
  assert.strictEqual(byId27("sec-6246").listed, "東証スタンダード");
  assert.strictEqual(byId27("sec-4685").listed, "東証スタンダード");
  // 実質本社判定
  assert.strictEqual(byId27("sec-4341").hq, "大阪府大阪市北区");
  assert.ok(byId27("sec-4341").locationLabel.includes("兵庫県伊丹市"));
  assert.strictEqual(byId27("sec-7713").hq, "埼玉県日高市");
  assert.ok(byId27("sec-7713").locationLabel.includes("東京本社"));
  assert.strictEqual(byId27("sec-3863").hq, "東京都千代田区");
  assert.ok(byId27("sec-3863").locationLabel.includes("東京都北区王子"));
  assert.strictEqual(byId27("sec-4404").hq, "東京都墨田区");
  assert.ok(byId27("sec-4404").locationLabel.includes("東京都葛飾区"));
  // 持株会社移行・合併・代表性注意・算出対象注記
  assert.ok(byId27("sec-7606").salaryNote.includes("持株会社移行前"));
  assert.ok(byId27("sec-7606").salaryNote.includes("最大人員会社の開示はなし"));
  assert.ok(byId27("sec-6287").salaryNote.includes("吸収合併"));
  assert.ok(byId27("sec-6287").salaryNote.includes("賞与の含否は算出対象注記に明記なし"));
  assert.ok(byId27("sec-4599").salaryNote.includes("代表性に注意"));
  assert.ok(byId27("sec-1810").salaryNote.includes("契約社員を除く"));
  assert.ok(byId27("sec-3863").salary, 692.1);
  // 職種軸の個別上書き5社
  assert.deepStrictEqual([...byId27("sec-4341").jobAxes], ["法人営業・ソリューション営業"]);
  assert.deepStrictEqual([...byId27("sec-2156").jobAxes], ["法人営業・ソリューション営業"]);
  assert.deepStrictEqual([...byId27("sec-2163").jobAxes], ["法人営業・ソリューション営業"]);
  assert.deepStrictEqual([...byId27("sec-9743").jobAxes], ["建設・不動産"]);
  assert.deepStrictEqual([...byId27("sec-9601").jobAxes], ["小売・サービス"]);
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-27", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.tool, "company-match-finder v0.72.0");
  assert.strictEqual(meta.changelog[7].version, "0.61.0");
  assert.ok(meta.changelog[7].change.includes("第28回50社バッチ"));
  assert.strictEqual(meta.changelog[8].version, "0.60.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});


ok("完全網羅工程第28回50社バッチ（v0.61.0）", () => {
  const batchIds = ["sec-2204", "sec-7276", "sec-5707", "sec-7914", "sec-3374", "sec-7294", "sec-2198", "sec-2735", "sec-3186", "sec-6513", "sec-6480", "sec-7532", "sec-3160", "sec-8115", "sec-7565", "sec-9896", "sec-7463", "sec-9929", "sec-8079", "sec-9867", "sec-8030", "sec-8226", "sec-7487", "sec-3157", "sec-9972", "sec-3110", "sec-3537", "sec-9763", "sec-8101", "sec-7681", "sec-4448", "sec-4666", "sec-9404", "sec-9401", "sec-1979", "sec-1417", "sec-4716", "sec-7500", "sec-2737", "sec-8151", "sec-197A", "sec-2120", "sec-7157", "sec-8158", "sec-8065", "sec-9991", "sec-3105", "sec-9413", "sec-7552", "sec-8133"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { ...L.defaultConditionPrefs(), ...L.HARUMA_PRESET }).length, 277);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("東京都")).length, 39);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("大阪府")).length, 4);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("メーカー")).length, 10);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("法人営業・ソリューション営業")).length, 25);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("小売・サービス")).length, 9);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("建設・不動産")).length, 3);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("SaaS")).length, 2);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("金融")).length, 1);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("東京都")).length, 902);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("大阪府")).length, 310);
  assert.strictEqual(new Set(companies.map((c) => c.industry)).size, 222);
  assert.strictEqual(new Set(companies.map((c) => L.prefectureOfHq(c.hq))).size, 47);
  // 除外判断（既収録重複・非上場・代表性不足・450万円未満）
  assert.ok(!companies.some((c) => c.id === "sec-2681"), "sec-2681 は既収録second-retailingと重複のため新規収録しない");
  assert.strictEqual(companies.filter((c) => c.name.includes("セカンドリテイリング")).length, 1);
  for (const id of ["sec-7945", "sec-3612", "sec-9267", "sec-4926", "sec-3791", "sec-9889", "sec-4671"]) {
    assert.ok(!companies.some((c) => c.id === id), id + " は収録しない");
  }
  assert.strictEqual(new Set(companies.map((c) => c.name)).size, companies.length, "社名重複なし");
  assert.strictEqual(new Set(companies.map((c) => c.id)).size, companies.length, "ID重複なし");
  const byId28 = (id) => companies.find((c) => c.id === id);
  // 重複上場・単独上場
  assert.strictEqual(byId28("sec-3186").listed, "東証プライム・名古屋証券取引所");
  assert.strictEqual(byId28("sec-3105").listed, "東証プライム");
  assert.strictEqual(byId28("sec-6480").salary, 686.6);
  // 実質本社判定
  assert.strictEqual(byId28("sec-2198").hq, "福岡県糟屋郡志免町");
  assert.ok(byId28("sec-2198").locationLabel.includes("佐賀県伊万里市"));
  assert.strictEqual(byId28("sec-3110").hq, "東京都千代田区");
  assert.ok(byId28("sec-3110").locationLabel.includes("福島県福島市"));
  // 持株会社・代表性注意・算出対象注記
  for (const id of ["sec-2198", "sec-2735", "sec-7487", "sec-3157", "sec-3537"]) {
    assert.ok(byId28(id).salaryNote.includes("代表性に注意"), id);
  }
  assert.ok(byId28("sec-3186").salaryNote.includes("営業担当社員を対象"));
  assert.ok(byId28("sec-3157").salaryNote.includes("算出対象注記の記載なし"));
  assert.ok(byId28("sec-4448").salaryNote.includes("年間換算額"));
  assert.ok(byId28("sec-7532").salaryNote.includes("最大人員会社は株式会社ドン・キホーテ"));
  // 職種軸の個別上書き・既存マッピング
  assert.deepStrictEqual([...byId28("sec-4716").jobAxes], ["SaaS"]);
  assert.deepStrictEqual([...byId28("sec-9404").jobAxes], ["小売・サービス"]);
  assert.deepStrictEqual([...byId28("sec-2120").jobAxes], ["小売・サービス"]);
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-27", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.tool, "company-match-finder v0.72.0");
  assert.strictEqual(meta.changelog[7].version, "0.61.0");
  assert.ok(meta.changelog[7].change.includes("第28回50社バッチ"));
  assert.ok(meta.changelog[7].change.includes("監査条件付きPASSの必須修正2件"));
  assert.ok(meta.changelog[7].change.includes("公式URLは48社"));
  // 監査必須修正・低指摘の反映
  for (const id of ["sec-9896", "sec-9929"]) {
    assert.ok(byId28(id).salaryNote.includes("公式URLは監査時・2026-12-27再確認時とも直接到達できず未確認"), id);
    assert.ok(byId28(id).salaryNote.includes("リンク切れとは断定しない"), id);
  }
  assert.ok(!byId28("sec-4448").salaryNote.includes("注記（原文）:注記（原文）"));
  assert.strictEqual(byId28("sec-3537").hq, "大阪府大阪市中央区");
  assert.ok(byId28("sec-9401").salaryNote.includes("448.6万円で、収録下限450万円を下回る"));
  assert.ok(byId28("sec-5707").salaryNote.includes("2026年6月の定時株主総会で承認済み"));
  assert.ok(byId28("sec-5707").salaryNote.includes("2027年4月1日"));
  assert.ok(byId28("sec-5707").sourceUrls.includes("https://www.toho-zinc.co.jp/eng/company/"));
  assert.ok(byId28("sec-4448").sourceUrls.some((u) => u.includes("houjin-bangou.nta.go.jp")));
  assert.ok(byId28("sec-2737").sourceUrls.some((u) => u.includes("houjin-bangou.nta.go.jp")));
  assert.strictEqual(meta.changelog[8].version, "0.60.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("完全網羅工程第29回50社バッチ（v0.62.0）", () => {
  const batchIds = ["sec-4301", "sec-3891", "sec-5992", "sec-7076", "sec-7675", "sec-7318", "sec-485a", "sec-4335", "sec-6239", "sec-4406", "sec-3153", "sec-8103", "sec-3023", "sec-8093", "sec-7637", "sec-8059", "sec-8084", "sec-2676", "sec-3156", "sec-7537", "sec-8070", "sec-1926", "sec-3168", "sec-5563", "sec-287a", "sec-3802", "sec-4441", "sec-1724", "sec-4125", "sec-9221", "sec-4199", "sec-7368", "sec-3958", "sec-4691", "sec-9428", "sec-6228", "sec-3943", "sec-4885", "sec-2435", "sec-3824", "sec-3035", "sec-2669", "sec-550a", "sec-3386", "sec-7555", "sec-7628", "sec-7085", "sec-9270", "sec-3159", "sec-3387"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { ...L.defaultConditionPrefs(), ...L.HARUMA_PRESET }).length, 277);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("東京都")).length, 23);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("大阪府")).length, 3);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("愛知県")).length, 16);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("法人営業・ソリューション営業")).length, 19);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("メーカー")).length, 12);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("小売・サービス")).length, 10);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("ITコンサル・上流SIer")).length, 7);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("建設・不動産")).length, 2);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("東京都")).length, 902);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("大阪府")).length, 310);
  assert.strictEqual(new Set(companies.map((c) => c.industry)).size, 222);
  assert.strictEqual(new Set(companies.map((c) => L.prefectureOfHq(c.hq))).size, 47);
  // 除外判断（既収録重複・監理・上場廃止・代表性不足・450万円未満・単体開示なし）
  for (const id of ["sec-9507", "sec-8387", "sec-9932", "sec-8386", "sec-8416", "sec-6391", "sec-4464", "sec-9223", "sec-7605", "sec-8254", "sec-8281", "sec-8260", "sec-9267", "sec-3385"]) {
    assert.ok(!companies.some((c) => c.id === id), id + " は収録しない");
  }
  for (const id of ["shikoku-epco", "shikoku-bank", "sugimoto-shoji", "hyakujushi-bank", "kochi-bank"]) {
    assert.strictEqual(companies.filter((c) => c.id === id).length, 1, id + " はスラッグidで1件のみ");
  }
  assert.strictEqual(new Set(companies.map((c) => c.name)).size, companies.length, "社名重複なし");
  assert.strictEqual(new Set(companies.map((c) => c.id)).size, companies.length, "ID重複なし");
  const byId29 = (id) => companies.find((c) => c.id === id);
  // 重複上場・単独上場
  assert.strictEqual(byId29("sec-9428").listed, "東証スタンダード・名証プレミア");
  assert.strictEqual(byId29("sec-7076").listed, "名証メイン");
  assert.strictEqual(byId29("sec-3824").listed, "福証Q-Board");
  assert.strictEqual(byId29("sec-4406").salary, 730.1);
  // 実質本社判定
  assert.strictEqual(byId29("sec-4301").hq, "東京都港区");
  assert.ok(byId29("sec-4301").locationLabel.includes("山梨県"));
  assert.strictEqual(byId29("sec-485a").hq, "東京都港区");
  assert.ok(byId29("sec-485a").locationLabel.includes("岡山県玉野市"));
  assert.strictEqual(byId29("sec-4406").hq, "大阪府大阪市中央区");
  assert.ok(byId29("sec-4406").locationLabel.includes("京都府京都市伏見区"));
  // 持株会社・代表性注意・算出対象注記
  for (const id of ["sec-7076", "sec-7675", "sec-7318", "sec-4335", "sec-6239", "sec-287a", "sec-3802", "sec-7085", "sec-9270", "sec-3159"]) {
    assert.ok(byId29(id).salaryNote.includes("代表性に注意"), id);
  }
  assert.ok(byId29("sec-7318").salaryNote.includes("429.3万円"));
  assert.ok(byId29("sec-7085").salaryNote.includes("442.2万円"));
  assert.ok(byId29("sec-3035").salaryNote.includes("算出対象注記"));
  assert.ok(byId29("sec-6228").salaryNote.includes("特別調査委員会"));
  // 監査必須修正3件・低指摘
  assert.ok(byId29("sec-6228").salaryNote.includes("再審査に係る猶予期間入り（2026年6月18日〜2027年6月18日"));
  assert.ok(byId29("sec-6228").salaryNote.includes("適合しない場合は上場廃止"));
  assert.ok(byId29("sec-6228").sourceUrls.includes("https://www.jpx.co.jp/news/1023/20260618-12.html"));
  assert.ok(byId29("sec-3159").salaryNote.includes("流通株式比率24.9%"));
  assert.ok(byId29("sec-3159").salaryNote.includes("改善期間入り"));
  assert.ok(byId29("sec-3159").salaryNote.includes("2027年8月1日に上場廃止"));
  assert.ok(byId29("sec-3159").sourceUrls.some((u) => u.includes("140120260407599225")));
  for (const id of ["sec-8070", "sec-3802"]) {
    assert.ok(byId29(id).salaryNote.includes("公式URLは監査実測で直接到達できず未確認"), id);
    assert.ok(byId29(id).salaryNote.includes("リンク切れとは断定しない"), id);
  }
  assert.strictEqual((byId29("sec-3035").salaryNote.match(/算出対象注記なし/g) || []).length, 1);
  assert.ok(byId29("sec-485a").locationLabel.includes("赤坂九丁目7番1号ミッドタウン・タワー43階"));
  assert.ok(byId29("sec-7368").locationLabel.includes("東京本社は東京都港区"));
  assert.ok(byId29("sec-3156").salaryNote.includes("契約社員・嘱託社員を従業員に含める"));
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-27", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.tool, "company-match-finder v0.72.0");
  assert.strictEqual(meta.changelog[6].version, "0.62.0");
  assert.ok(meta.changelog[6].change.includes("第29回50社バッチ"));
  assert.ok(meta.changelog[6].change.includes("公式URLは監査実測で48社"));
  assert.strictEqual(meta.changelog[7].version, "0.61.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("完全網羅工程第30回50社バッチ（v0.63.0）", () => {
  const batchIds = ["sec-173a", "sec-9237", "sec-2215", "sec-2384", "sec-2978", "sec-4415", "sec-3021", "sec-3161", "sec-3421", "sec-5576", "sec-3864", "sec-4222", "sec-5010", "sec-5262", "sec-6156", "sec-6626", "sec-7196", "sec-7819", "sec-9369", "sec-2471", "sec-2815", "sec-3222", "sec-3300", "sec-3436", "sec-4224", "sec-1430", "sec-2158", "sec-3086", "sec-3299", "sec-3687", "sec-6365", "sec-7837", "sec-8119", "sec-9519", "sec-1450", "sec-2337", "sec-3741", "sec-6392", "sec-7956", "sec-8864", "sec-9882", "sec-1904", "sec-3793", "sec-6535", "sec-7990", "sec-1905", "sec-3848", "sec-7043", "sec-1921", "sec-3964"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("東京都")).length, 48);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("大阪府")).length, 2);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("メーカー")).length, 17);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("建設・不動産")).length, 10);
  // 除外判断（監理銘柄・上場廃止予定）
  for (const id of ["sec-3628", "sec-1853", "sec-4417", "sec-4714", "sec-2612", "sec-9110", "sec-2371", "sec-6472"]) {
    assert.ok(!companies.some((c) => c.id === id), id + " は収録しない");
  }
  const byId30 = (id) => companies.find((c) => c.id === id);
  // 本社移転（4415）・軸上書き・公式URL未確認明記
  assert.strictEqual(byId30("sec-4415").hq, "東京都中央区");
  assert.ok(byId30("sec-4415").locationLabel.includes("大阪府大阪市から本社・本店を移転"));
  assert.ok(byId30("sec-4415").sourceUrls.some((u) => u.includes("houjin-bangou.nta.go.jp")));
  assert.strictEqual(JSON.stringify(byId30("sec-4415").jobAxes), JSON.stringify(["法人営業・ソリューション営業"]));
  assert.strictEqual(JSON.stringify(byId30("sec-2337").jobAxes), JSON.stringify(["建設・不動産"]));
  assert.strictEqual(JSON.stringify(byId30("sec-9882").jobAxes), JSON.stringify(["小売・サービス"]));
  assert.strictEqual(JSON.stringify(byId30("sec-7043").jobAxes), JSON.stringify(["コンサル"]));
  assert.ok(byId30("sec-3021").salaryNote.includes("直接到達できず未確認"));
  assert.ok(byId30("sec-3021").salaryNote.includes("リンク切れとは断定しない"));
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-27", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
    assert.ok(c.salaryNote.includes("機械生成バッチ"), c.id);
  }
  assert.strictEqual(meta.changelog[5].version, "0.63.0");
  assert.ok(meta.changelog[5].change.includes("第30回50社バッチ"));
});

ok("完全網羅工程第31回50社バッチ（v0.64.0）", () => {
  const batchIds = ["sec-5269", "sec-6157", "sec-6771", "sec-7115", "sec-7198", "sec-7833", "sec-2488", "sec-3329", "sec-4234", "sec-5351", "sec-5958", "sec-6445", "sec-6890", "sec-7472", "sec-7839", "sec-2326", "sec-264a", "sec-4249", "sec-5391", "sec-5982", "sec-7677", "sec-7946", "sec-9876", "sec-300a", "sec-3622", "sec-4625", "sec-5987", "sec-9849", "sec-3641", "sec-4767", "sec-7874", "sec-3673", "sec-6033", "sec-3674", "sec-6063", "sec-3678", "sec-6069", "sec-3766", "sec-6073", "sec-3775", "sec-6184", "sec-3799", "sec-4069", "sec-4284", "sec-431a", "sec-9213", "sec-4371", "sec-4414", "sec-9166", "sec-1981"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  // 高帯域クリーン候補不足のため帯域48/2（品質ゲートは緩めていない）
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 48);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 2);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { ...L.defaultConditionPrefs(), ...L.HARUMA_PRESET }).length, 277);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("東京都")).length, 50);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("メーカー")).length, 16);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("小売・サービス")).length, 14);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("ITコンサル・上流SIer")).length, 11);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("東京都")).length, 902);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("大阪府")).length, 310);
  assert.strictEqual(new Set(companies.map((c) => c.industry)).size, 222);
  assert.strictEqual(new Set(companies.map((c) => L.prefectureOfHq(c.hq))).size, 47);
  assert.strictEqual(new Set(companies.map((c) => c.name)).size, companies.length, "社名重複なし");
  assert.strictEqual(new Set(companies.map((c) => c.id)).size, companies.length, "ID重複なし");
  const byId31 = (id) => companies.find((c) => c.id === id);
  assert.strictEqual(JSON.stringify(byId31("sec-3641").jobAxes), JSON.stringify(["小売・サービス"]));
  assert.strictEqual(JSON.stringify(byId31("sec-3674").jobAxes), JSON.stringify(["SaaS"]));
  for (const id of ["sec-7198", "sec-6445", "sec-3674"]) {
    assert.ok(byId31(id).salaryNote.includes("未確認"), id);
    assert.ok(byId31(id).salaryNote.includes("リンク切れとは断定しない"), id);
  }
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-27", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
    assert.ok(c.salaryNote.includes("機械生成バッチ"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.tool, "company-match-finder v0.72.0");
  assert.strictEqual(meta.changelog[4].version, "0.64.0");
  assert.ok(meta.changelog[4].change.includes("第31回50社バッチ"));
  assert.strictEqual(meta.changelog[5].version, "0.63.0");
  assert.strictEqual(meta.changelog[6].version, "0.62.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("完全網羅工程第32回50社バッチ（v0.65.0）", () => {
  const batchIds = ["sec-7864", "sec-6824", "sec-4574", "sec-8163", "sec-5310", "sec-3193", "sec-9273", "sec-190a", "sec-206a", "sec-4594", "sec-2871", "sec-4631", "sec-6849", "sec-6925", "sec-6588", "sec-6741", "sec-6268", "sec-6349", "sec-6454", "sec-285a", "sec-6525", "sec-6413", "sec-5016", "sec-1515", "sec-6523", "sec-2809", "sec-6357", "sec-6458", "sec-6307", "sec-5923", "sec-5936", "sec-4628", "sec-8135", "sec-7273", "sec-7717", "sec-5187", "sec-6384", "sec-7314", "sec-6627", "sec-6469", "sec-7215", "sec-7774", "sec-6142", "sec-6846", "sec-6225", "sec-4998", "sec-7822", "sec-3955", "sec-4177", "sec-3944"];
  const batch = companies.filter((c) => batchIds.includes(c.id));
  assert.strictEqual(batch.length, 50);
  assert.strictEqual(companies.length, 2200);
  assert.strictEqual(batch.filter((c) => c.salary >= 450 && c.salary < 700).length, 25);
  assert.strictEqual(batch.filter((c) => c.salary >= 700).length, 25);
  assert.strictEqual(companies.filter((c) => c.salary >= 450 && c.salary < 700).length, 1153);
  assert.strictEqual(companies.filter((c) => c.salary >= 700).length, 1044);
  assert.strictEqual(companies.filter((c) => c.salary == null).length, 3);
  assert.strictEqual(L.filterCompanies(companies, { salaryMin: L.INITIAL_SALARY_MIN, includeUnknown: true }).length, 1047);
  assert.strictEqual(L.filterCompanies(companies, { ...L.defaultConditionPrefs(), ...L.HARUMA_PRESET }).length, 277);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("東京都")).length, 19);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("大阪府")).length, 17);
  assert.strictEqual(batch.filter((c) => c.hq.startsWith("神奈川県")).length, 10);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("メーカー")).length, 46);
  assert.strictEqual(batch.filter((c) => c.jobAxes.includes("小売・サービス")).length, 2);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("東京都")).length, 902);
  assert.strictEqual(companies.filter((c) => c.hq.startsWith("大阪府")).length, 310);
  assert.strictEqual(new Set(companies.map((c) => c.industry)).size, 222);
  assert.strictEqual(new Set(companies.map((c) => L.prefectureOfHq(c.hq))).size, 47);
  assert.strictEqual(new Set(companies.map((c) => c.name)).size, companies.length, "社名重複なし");
  assert.strictEqual(new Set(companies.map((c) => c.id)).size, companies.length, "ID重複なし");
  // 除外判断（既収録重複・単体1名・450万円未満・監理銘柄）
  for (const id of ["sec-3132", "sec-9278", "sec-7702", "sec-7384", "sec-1443", "sec-6929", "sec-2911", "sec-4933", "sec-2730"]) {
    assert.ok(!companies.some((c) => c.id === id), id + " は収録しない");
  }
  const byId32 = (id) => companies.find((c) => c.id === id);
  assert.ok(byId32("sec-9273").salaryNote.includes("423.7万円は収録下限450万円未満"));
  assert.ok(byId32("sec-7273").salaryNote.includes("持株会社体制へ移行"));
  assert.ok(byId32("sec-5016").salaryNote.includes("算出対象の特記注記は原文で確認できていないため未確認"));
  assert.ok(byId32("sec-4177").salaryNote.includes("算出対象の特記注記は原文で確認できていないため未確認"));
  for (const id of ["sec-7864", "sec-8163", "sec-3193", "sec-9273", "sec-190a", "sec-206a", "sec-4594", "sec-6225"]) {
    assert.ok(byId32(id).salaryNote.includes("代表性は限られる"), id);
  }
  for (const c of batch) {
    assert.ok(c.salary >= 450 && c.salaryNote && c.hq && c.listed, c.id);
    assert.ok(/^https:\/\//.test(c.officialUrl), c.id);
    assert.ok(/^https:\/\/disclosure2dl\.edinet-fsa\.go\.jp\/searchdocument\/pdf\/S[0-9A-Z]+\.pdf$/.test(c.sourceUrls[0]), c.id + " 出典はEDINET原文PDF直リンク");
    assert.strictEqual(c.checkedAt, "2026-12-27", c.id);
    assert.strictEqual(c.rank, null, c.id);
    assert.ok(Object.values(c.scores).every((v) => v === null), c.id);
    assert.ok(c.unconfirmed.includes("29卒要項"), c.id);
    assert.ok(c.locationLabel.includes("勤務地・配属は未確認"), c.id);
    assert.ok(c.salaryNote.includes("手作業バッチ"), c.id);
  }
  assert.strictEqual(meta.dataVersion, "0.72.0");
  assert.strictEqual(meta.tool, "company-match-finder v0.72.0");
  assert.strictEqual(meta.changelog[3].version, "0.65.0");
  assert.ok(meta.changelog[3].change.includes("第32回50社バッチ"));
  assert.strictEqual(meta.changelog[4].version, "0.64.0");
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.ok(indexHtml.includes("v0.72.0") && indexHtml.includes("企業2200社を収録"));
});

ok("フェーズ1: 指標構造化（metrics.js）と絞り込み・並び替え", () => {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/metrics.js"), "utf8"), sandbox);
  const metrics = sandbox.window.COMPANY_METRICS;
  const mmeta = sandbox.window.COMPANY_METRICS_META;
  assert.strictEqual(mmeta.total, companies.length);
  assert.ok(mmeta.coverage.employees >= 2000, "従業員数カバー率");
  assert.ok(mmeta.coverage.avgTenureYears >= 2000, "平均勤続カバー率");
  const withM = L.attachMetrics(companies, metrics);
  assert.ok(!("employees" in companies[0]), "元の企業レコードは変更しない");
  const nri = withM.find((c) => c.id === "nri");
  assert.strictEqual(nri.employees, 7982);
  assert.strictEqual(nri.avgAge, 39.7);
  const ab = withM.find((c) => c.id === "abeam");
  assert.strictEqual(ab.employees, null, "未確認はnull");
  // 監査必須修正: 「2026人事データ」の2026を人数と誤認しない（正しくは9,876名）
  assert.strictEqual(withM.find((c) => c.id === "docomo").employees, 9876, "ドコモ従業員数");
  // 監査必須修正: 平均年齢「才」表記の取りこぼし防止
  assert.strictEqual(mmeta.coverage.avgAge, 2171, "平均年齢カバー率（才表記7社含む）");
  for (const id of ["yamaha", "sec-9890", "sec-7414", "sec-5857", "sec-4886", "sec-4816", "sec-7521"]) {
    assert.ok(metrics[id].avgAge != null, id + " 平均年齢（才表記）");
  }
  const r = L.filterCompanies(withM, { salaryMin: 450, tenureMin: 15, includeUnknown: true });
  assert.ok(r.length > 0 && r.every((x) => x.company.avgTenureYears == null || x.company.avgTenureYears >= 15));
  const sorted = L.sortConditionResults(
    L.filterCompanies(withM, { salaryMin: 450, includeUnknown: true }), "tenure");
  assert.ok(sorted[0].company.avgTenureYears >= sorted[1].company.avgTenureYears);
  assert.strictEqual(sorted[sorted.length - 1].company.avgTenureYears, null, "未確認は末尾");
  const norm = L.normalizePrefs(withM, { tenureMin: 10, employeesMin: 1000, sortBy: "deadline" });
  assert.strictEqual(norm.tenureMin, 10);
  assert.strictEqual(norm.employeesMin, 1000);
  assert.strictEqual(norm.sortBy, "deadline");
});

ok("フェーズ1: 締切スキーマ（終了判定・要再確認・締切順・後方互換）", () => {
  const sample = { id: "sample", name: "サンプル", deadlines: [
    { type: "インターン", date: "2027-01-10", sourceUrl: "https://example.com/", confirmedAt: "2026-12-20" },
    { type: "本選考", date: "2026-12-01", sourceUrl: "javascript:alert(1)", confirmedAt: "2026-10-01" },
  ]};
  const ds = L.normalizeDeadlines(sample);
  assert.strictEqual(ds.length, 2);
  assert.strictEqual(ds[0].date, "2026-12-01", "日付順");
  assert.strictEqual(ds[0].sourceUrl, null, "http/https以外は除去");
  assert.strictEqual(L.deadlineStatus(ds[0], "2026-12-27").state, "ended");
  assert.strictEqual(L.deadlineStatus(ds[0], "2026-12-27").stale, true, "確認日から30日超は要再確認");
  assert.strictEqual(L.deadlineStatus(ds[1], "2026-12-27").daysLeft, 14);
  assert.strictEqual(L.nearestDeadline(sample, "2026-12-27").date, "2027-01-10", "終了は除く");
  // 既存recruit29.deadlineの後方互換
  const legacy = { recruit29: { deadline: "2027-02-01", sourceUrl: "https://example.com/", confirmedAt: "2026-12-25" } };
  assert.strictEqual(L.normalizeDeadlines(legacy)[0].type, "本選考");
  assert.deepStrictEqual(L.normalizeDeadlines({ recruit29: { deadline: null } }), []);
  // 締切順: 未確認は末尾
  const mk = (id, date) => ({ company: { id, name: id, deadlines: date ? [{ type: "本選考", date }] : [] },
    evaluation: { matchRate: null, coverage: 100 } });
  const sorted = L.sortConditionResults([mk("b", null), mk("a", "2027-03-01"), mk("c", "2027-01-01")], "deadline");
  assert.deepStrictEqual(sorted.map((x) => x.company.id), ["c", "a", "b"]);
  // 本番データに架空締切が入っていない
  assert.ok(companies.every((c) => !c.deadlines || c.deadlines.length === 0));
});

ok("フェーズ1: B→A書き出しに指標・締切の任意項目が入る（schemaVersion 1維持）", () => {
  const payload = L.buildExportPayload(
    [{ id: "x", name: "X社", jobAxes: [], employees: 100, avgAge: 40.1, avgTenureYears: 12.3,
       deadlines: [{ type: "本選考", date: "2027-01-10", sourceUrl: "https://example.com/", confirmedAt: "2026-12-20" }] }],
    { exportedAt: "2026-12-27" });
  assert.strictEqual(payload.schemaVersion, 1);
  assert.strictEqual(payload.companies[0].employees, 100);
  assert.strictEqual(payload.companies[0].deadlines[0].date, "2027-01-10");
});


ok("フェーズ2: 締切・業績の分離データ読み込みと相対位置", () => {
  const withD = L.attachDeadlines(
    [{ id: "a", name: "A", industry: "X" }, { id: "b", name: "B", industry: "X" }],
    { a: { status: "29卒未公表", recruitPageUrl: "https://example.com/recruit",
           deadlines: [], confirmedAt: "2026-12-27", note: null },
      b: { status: "公表", recruitPageUrl: "javascript:alert(1)",
           deadlines: [{ type: "インターン", date: "2027-01-10",
                         sourceUrl: "https://example.com/", confirmedAt: "2026-12-27" }],
           confirmedAt: "2026-12-27" } });
  assert.strictEqual(withD[0].recruitInfo.status, "29卒未公表");
  assert.strictEqual(withD[1].recruitInfo.recruitPageUrl, null, "http/https以外は除去");
  assert.strictEqual(L.normalizeDeadlines(withD[1])[0].date, "2027-01-10");
  const fin = { salesLabel: "売上高", periods: [
    { label: "2025年3月期", sales: 100000, operatingProfit: 10000, operatingMargin: 10 }] };
  const withF = L.attachFinancials(withD, {
    a: fin,
    b: { salesLabel: "売上高", periods: [
      { label: "2025年3月期", sales: 300000, operatingProfit: null, operatingMargin: "x" }] },
  });
  assert.strictEqual(withF[0].financials.periods[0].operatingMargin, 10);
  assert.strictEqual(withF[1].financials.periods[0].operatingMargin, null, "数値でない項目はnull");
  const rel = L.financialRelativePosition(withF, withF[0]);
  assert.deepStrictEqual([rel.rank, rel.total], [2, 2], "同業種・同ラベル内の相対位置");
  assert.strictEqual(L.normalizeFinancials({ periods: [{ label: "x", sales: null }] }), null);
  assert.strictEqual(L.parseViewHash("#view/guide").view, "guide", "業界知識ルート");
  // 優先275社拡大第1弾: 締切分離データは61社、公表締切は富士通イベント申込1件のみ
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/deadlines.js"), "utf8"), sandbox);
  const dlData = sandbox.window.COMPANY_DEADLINES;
  assert.strictEqual(Object.keys(dlData).length, 61, "締切確認61社");
  assert.strictEqual(sandbox.window.COMPANY_DEADLINES_META.confirmedDeadlines, 1);
  const withDL = L.attachDeadlines(companies, dlData);
  const fujitsu = withDL.find((c) => c.id === "fujitsu");
  assert.strictEqual(L.normalizeDeadlines(fujitsu)[0].type, "イベント申込", "イベントを本選考と誤表示しない");
  assert.strictEqual(L.normalizeDeadlines(fujitsu)[0].date, "2027-01-20");
  assert.strictEqual(fujitsu.recruitInfo.confirmedAt, "2026-12-28");
  assert.strictEqual(withDL.find((c) => c.id === "nri").recruitInfo.confirmedAt, "2026-12-27", "既存13社の確認日を上書きしない");
  // 監査必須修正: 確認範囲を超えて「未公表」と断定しない
  for (const id of ["ms-ad-hd", "mizuho-fg", "chori", "otsuka-shokai"]) {
    const ri = withDL.find((c) => c.id === id).recruitInfo;
    assert.ok(ri.status.includes("未確認") && !ri.status.includes("未公表"), id + " は未確認表記");
  }
  assert.strictEqual(withDL.find((c) => c.id === "ms-ad-hd").recruitInfo.recruitPageUrl, null,
    "MS&ADはトップページを公式採用ページとして表示しない");
  const appJs = fs.readFileSync(path.join(__dirname, "../js/app.js"), "utf8");
  assert.strictEqual((appJs.match(/締切（本選考・インターン・イベント等）/g) || []).length, 2,
    "締切見出しは詳細・比較ともイベント等を含む");
  assert.ok(appJs.includes("深掘り13社＋優先275社拡大第1・2弾48社の61社"), "深掘り案内は37社現状に合わせる");
});

ok("フェーズ3: 深掘り情報の分離データ読み込みと未確認・URL検証", () => {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/deep-dive.js"), "utf8"), sandbox);
  const ddData = sandbox.window.COMPANY_DEEP_DIVE;
  const ddMeta = sandbox.window.COMPANY_DEEP_DIVE_META;
  const ids = Object.keys(ddData);
  assert.strictEqual(ids.length, 61, "深掘り13社＋優先拡大第1・2弾48社");
  assert.strictEqual(ddMeta.coverage.total, 61);
  assert.strictEqual(ddMeta.coverage.retentionConfirmed, 40, "離職率確認40社");
  assert.strictEqual(ddMeta.coverage.schoolsConfirmed, 2, "採用実績校は公式公開2社のみ");
  const withDD = L.attachDeepDive(companies, ddData);
  assert.ok(!("deepDive" in companies[0]), "元の企業レコードは変更しない");
  for (const id of ids) {
    const c = withDD.find((x) => x.id === id);
    assert.ok(c && c.deepDive, id);
    assert.ok(["2026-12-28","2026-12-30"].includes(c.deepDive.checkedAt), id);
    const ret = c.deepDive.retention;
    if (ret.status === "confirmed") {
      assert.ok(ret.value && ret.definition && ret.scope && ret.period && ret.sourceUrl, id + " 離職率は定義・対象・期間・出典必須");
    } else {
      assert.strictEqual(ret.value, null, id + " 未確認は値なし");
    }
    const sch = c.deepDive.schools;
    if (sch.status === "confirmed") {
      assert.ok(sch.schools.length && sch.sourceUrl, id + " 採用実績校は公式出典必須");
    } else {
      assert.deepStrictEqual(sch.schools, [], id + " 未確認は学校名なし");
    }
    for (const n of c.deepDive.reportNotes) assert.ok(n.text && n.sourceUrl, id + " 特質メモは出典必須");
    assert.ok(c.deepDive.analysis.text, id + " 編集分析あり");
  }
  assert.strictEqual(withDD.filter((c) => c.deepDive).length, 61, "それ以外は遅延深掘り対象で未投入");
  // 不正URL・値なしconfirmedは未確認へ落とす
  const bad = L.normalizeDeepDive({ checkedAt: "2026-12-28",
    retention: { status: "confirmed", value: null, sourceUrl: "javascript:alert(1)" },
    schools: { status: "confirmed", schools: [], sourceUrl: "javascript:alert(1)" },
    reportNotes: [{ text: "x", sourceUrl: "javascript:alert(1)" }],
    analysis: { text: "y", sourceUrls: ["javascript:alert(1)", "https://example.com/"] } });
  assert.strictEqual(bad.retention.status, "unconfirmed");
  assert.strictEqual(bad.retention.sourceUrl, null);
  assert.strictEqual(bad.schools.status, "unconfirmed");
  assert.strictEqual(bad.reportNotes[0].sourceUrl, null);
  assert.deepStrictEqual(bad.analysis.sourceUrls, ["https://example.com/"]);
  // B→A書き出しに任意項目として入る（schemaVersion 1維持）
  const payload = L.buildExportPayload(withDD.filter((c) => c.id === "nri"), {});
  assert.strictEqual(payload.schemaVersion, 1);
  assert.ok(payload.companies[0].deepDive, "deepDive任意項目");
  // 離職率・学歴を並び替え・フィルターに使っていない
  assert.ok(!L.SORT_VALUES.some((v) => /retention|turnover|school/.test(v)));
});

console.log(`\n${passed} tests passed`);
