// 条件マッチ・資格マッチの純粋ロジック（ブラウザ / Node 両対応、テスト可能）
// 原則: 未確認項目は「不一致」にしない。マッチ度は確認できた範囲で計算し、情報カバー率を併記する。
// 合否・適性を断定するものではない。
(function (root) {
  "use strict";

  var TRANSFER_LABEL = {
    low: "転勤・海外駐在の可能性は低め",
    medium: "転勤の可能性あり",
    high: "転勤・海外駐在の可能性が高め／前提",
    unknown: "未確認",
  };
  var ENGLISH_LABEL = {
    "none-confirmed": "英語基準なし／必須でない旨を確認",
    "none-found": "応募必須の英語基準を確認できず",
    unknown: "英語要件は未確認",
  };
  var DISCRETION_LABEL = { high: "若手裁量の記述あり", medium: "裁量・成長が見込める（推定）", unknown: "未確認" };
  var EVIDENCE_LABEL = { note: "検証資料に根拠あり", inference: "事業特性からの推定", official: "公式確認済み" };
  var STRENGTH_LABEL = { 3: "強く活きそう", 2: "活きそう", 1: "補助材料になりうる", 0: "要確認" };

  // 地域→都道府県の区分（本社所在地フィルター v0.19.0 用）。
  // 本社所在地フィルターでは収録のある都道府県だけを社数付きで出す（hqRegions）。
  var PREFECTURE_REGIONS = [
    { region: "北海道・東北", prefectures: ["北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県"] },
    { region: "関東", prefectures: ["茨城県", "栃木県", "群馬県", "埼玉県", "千葉県", "東京都", "神奈川県"] },
    { region: "中部", prefectures: ["新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県", "岐阜県", "静岡県", "愛知県"] },
    { region: "関西", prefectures: ["三重県", "滋賀県", "京都府", "大阪府", "兵庫県", "奈良県", "和歌山県"] },
    { region: "中国・四国", prefectures: ["鳥取県", "島根県", "岡山県", "広島県", "山口県", "徳島県", "香川県", "愛媛県", "高知県"] },
    { region: "九州・沖縄", prefectures: ["福岡県", "佐賀県", "長崎県", "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県"] },
  ];
  var ALL_PREFECTURES = PREFECTURE_REGIONS.reduce(function (acc, r) { return acc.concat(r.prefectures); }, []);

  // はるまの希望条件プリセット（app.js とテストで共用する単一の定義）
  // 職種軸に「コンサル」を含める理由: 本命軸は「ITコンサル・上流SIer・シンクタンク」だが、
  // 検証資料の分類ではアビーム等のコンサル4社は「コンサル」軸であり、出典資料でも
  // アビームは「コンサル群では条件に最も近い」とされる。4社を「ITコンサル・上流SIer」に
  // 再分類すると分類が実態より広くなり不正確なため、分類はそのままに、プリセット側で
  // 隣接軸「コンサル」を拾う。転勤等の条件評価は従来どおり別途かかる。
  var COLLECTION_SALARY_MIN = 450; // 収録下限（平均年収・万円）
  var INITIAL_SALARY_MIN = 700; // 初期表示の下限（平均年収・万円）

  var HARUMA_PRESET = {
    jobAxes: ["法人営業・ソリューション営業", "金融", "ITコンサル・上流SIer", "コンサル"],
    // v0.20.2: 勤務地の希望を本社所在地に一本化したため、勤務地・本社所在地の条件は含めない。
    // 本社を東京・神奈川に絞ると61社まで減り、本社≠勤務地のため東京勤務可能性のある
    // 地方本社企業まで落としてしまう。条件なしでも従来どおり78社（同一集合）を維持できる。
    transferPref: "medium",
    englishPref: "none-confirmed", includeUnknown: true, sortBy: "match",
  };

  function check(key, label, status, detail) {
    return { key: key, label: label, status: status, detail: detail };
  }

  // prefs: {
  //   transferPref: "any"|"low"|"medium"(中以下まで許容),
  //   overtimeMax: number|null, salaryMin: number|null(万円),
  //   englishPref: "any"|"none-confirmed", discretionPref: "any"|"medium"|"high"
  // }
  function evaluateConditions(company, prefs) {
    var checks = [];

    if (prefs.transferPref && prefs.transferPref !== "any") {
      var tc = company.transferCat;
      var tst = "unknown";
      if (tc !== "unknown") {
        if (prefs.transferPref === "low") tst = tc === "low" ? "pass" : tc === "medium" ? "partial" : "fail";
        else tst = tc === "high" ? "fail" : "pass"; // medium 以下許容
      }
      checks.push(check("transfer", "転勤・海外駐在", tst, company.transferLabel + "（分類: " + TRANSFER_LABEL[tc] + "）"));
    }

    if (prefs.overtimeMax != null) {
      if (company.overtime == null) {
        checks.push(check("overtime", "残業", "unknown", "月平均残業は未確認（" + company.overtimeNote + "）"));
      } else {
        checks.push(check("overtime", "残業", company.overtime <= prefs.overtimeMax ? "pass" : "fail",
          "月平均 " + company.overtime + "時間（" + company.overtimeNote + "）／上限 " + prefs.overtimeMax + "時間"));
      }
    }

    if (prefs.salaryMin != null) {
      if (company.salary == null) {
        checks.push(check("salary", "平均年収", "unknown", "平均年収は未確認（" + company.salaryNote + "）"));
      } else {
        checks.push(check("salary", "平均年収", company.salary >= prefs.salaryMin ? "pass" : "fail",
          "全社員平均 " + company.salary.toLocaleString() + "万円（新卒給与ではない）／下限 " + prefs.salaryMin + "万円"));
      }
    }

    if (prefs.tenureMin != null) {
      var tv = company.avgTenureYears;
      checks.push(check("tenure", "平均勤続年数", tv == null ? "unknown" : tv >= prefs.tenureMin ? "pass" : "fail",
        tv == null ? "平均勤続年数は未確認" : "平均勤続 " + tv + "年（平均年収と同じ対象）／下限 " + prefs.tenureMin + "年"));
    }
    if (prefs.employeesMin != null) {
      var ev2 = company.employees;
      checks.push(check("employees", "従業員数", ev2 == null ? "unknown" : ev2 >= prefs.employeesMin ? "pass" : "fail",
        ev2 == null ? "従業員数は未確認" : "従業員 " + ev2.toLocaleString() + "人（平均年収と同じ対象）／下限 " + prefs.employeesMin.toLocaleString() + "人"));
    }

    if (prefs.englishPref === "none-confirmed") {
      var ec = company.englishCat;
      var est = ec === "none-confirmed" ? "pass" : ec === "none-found" ? "partial" : "unknown";
      checks.push(check("english", "英語要件", est, company.englishLabel + "（分類: " + ENGLISH_LABEL[ec] + "）"));
    }

    if (prefs.discretionPref && prefs.discretionPref !== "any") {
      var dl = company.discretion.level;
      var dst = "unknown";
      if (dl !== "unknown") {
        if (prefs.discretionPref === "high") dst = dl === "high" ? "pass" : "partial";
        else dst = "pass"; // medium 以上
      }
      checks.push(check("discretion", "裁量・成長環境", dst, company.discretion.note + "（分類: " + DISCRETION_LABEL[dl] + "）"));
    }

    var known = checks.filter(function (c) { return c.status !== "unknown"; });
    var score = known.reduce(function (sum, c) { return sum + (c.status === "pass" ? 1 : c.status === "partial" ? 0.5 : 0); }, 0);
    return {
      checks: checks,
      // 確認できた条件の中でのマッチ度（%）。条件未指定 or 全て未確認なら null
      matchRate: known.length ? Math.round((score / known.length) * 100) : null,
      // 指定条件のうち確認できた割合（%）
      coverage: checks.length ? Math.round((known.length / checks.length) * 100) : 100,
      hasFail: checks.some(function (c) { return c.status === "fail"; }),
      unknownCount: checks.length - known.length,
    };
  }

  // ---------- キーワード検索（v0.21.0 で強化） ----------
  // 企業名・業種・職種軸・本社所在地（都道府県含む）・概要への部分一致。
  // 全角/半角（NFKC）・大文字小文字・カタカナ/ひらがなのゆれを吸収し、
  // 空白区切りの複数語はすべて含む企業だけを残す（AND）。
  function normalizeSearchText(text) {
    var s = String(text == null ? "" : text);
    if (s.normalize) s = s.normalize("NFKC");
    return s.toLowerCase().replace(/[ァ-ヶ]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0x60); // カタカナ→ひらがな
    });
  }
  function matchesKeyword(company, keyword) {
    var terms = normalizeSearchText(keyword).split(/\s+/).filter(Boolean);
    if (!terms.length) return true;
    var hay = normalizeSearchText([
      company.name, company.industry, company.note,
      (company.jobAxes || []).join(" "), company.hq || "",
      prefectureOfHq(company.hq) || "",
    ].join(" "));
    return terms.every(function (t) { return hay.indexOf(t) !== -1; });
  }

  // ハードフィルタ（キーワード・業界・職種軸・ランク）＋条件評価で絞り込む
  // includeUnknown=true なら未確認条件のある企業も残す（誤って落とさない）
  function filterCompanies(companies, prefs) {
    return companies
      .filter(function (c) {
        if (!matchesKeyword(c, prefs.keyword)) return false;
        if (prefs.industries && prefs.industries.length && prefs.industries.indexOf(c.industry) === -1) return false;
        if (prefs.jobAxes && prefs.jobAxes.length && !c.jobAxes.some(function (a) { return prefs.jobAxes.indexOf(a) !== -1; })) return false;
        if (prefs.ranks && prefs.ranks.length && prefs.ranks.indexOf(c.rank || "unrated") === -1) return false;
        if (prefs.hqPrefectures && prefs.hqPrefectures.length &&
            prefs.hqPrefectures.indexOf(prefectureOfHq(c.hq)) === -1) return false;
        return true;
      })
      .map(function (c) { return { company: c, evaluation: evaluateConditions(c, prefs) }; })
      .filter(function (r) {
        if (r.evaluation.hasFail) return false;
        if (!prefs.includeUnknown && r.evaluation.unknownCount > 0) return false;
        return true;
      });
  }

  // ---------- 軸連動の業種チップ（v0.18.0） ----------
  // 業種は600社で216種類と細かいため、職種軸を選んだ後に「その軸の中の業種」だけを出す。
  // 戻り値: [{industry, count}] 社数の多い順（同数は業種名順）。count は選択軸（OR）に
  // 属する収録企業数で、年収下限など他の条件では変動させない（チップの並びを安定させる）。
  function industriesForAxes(companies, jobAxes) {
    var axes = jobAxes || [];
    if (!axes.length) return [];
    var counts = {};
    (companies || []).forEach(function (c) {
      if (!c.jobAxes.some(function (a) { return axes.indexOf(a) !== -1; })) return;
      counts[c.industry] = (counts[c.industry] || 0) + 1;
    });
    return Object.keys(counts)
      .map(function (industry) { return { industry: industry, count: counts[industry] }; })
      .sort(function (a, b) {
        if (b.count !== a.count) return b.count - a.count;
        return a.industry < b.industry ? -1 : a.industry > b.industry ? 1 : 0;
      });
  }

  // 保存済み条件の業種選択を軸連動UIに合わせて正規化する（保存値の読み込み時専用）。
  // - 存在しない業種名は落とす
  // - 軸未選択で業種だけ選ばれている旧保存値は、その業種の企業が属する軸を補う
  //   （軸OR＋業種ORのANDでも絞り込み結果は業種のみ指定と同一になるため、結果を変えず引き継げる）
  // - 選択軸の中に無い業種は外す（外した業種は removedIndustries で返す）
  // options.completeAxes === false のときは軸補完をしない（軸変更操作用。resolveAxisChange 経由）。
  // ユーザーが軸を全て外した操作まで「旧保存値」とみなして軸を復活させないための区別。
  function normalizeIndustrySelection(companies, jobAxes, industries, options) {
    var axes = (jobAxes || []).filter(function (a, i, arr) { return arr.indexOf(a) === i; });
    var known = {};
    (companies || []).forEach(function (c) { known[c.industry] = true; });
    var selected = (industries || []).filter(function (ind, i, arr) {
      return known[ind] && arr.indexOf(ind) === i;
    });
    var addedAxes = [];
    if (!(options && options.completeAxes === false) && !axes.length && selected.length) {
      (companies || []).forEach(function (c) {
        if (selected.indexOf(c.industry) === -1) return;
        c.jobAxes.forEach(function (a) {
          if (axes.indexOf(a) === -1) { axes.push(a); addedAxes.push(a); }
        });
      });
    }
    var available = {};
    industriesForAxes(companies, axes).forEach(function (e) { available[e.industry] = true; });
    var kept = selected.filter(function (ind) { return available[ind]; });
    var removed = selected.filter(function (ind) { return !available[ind]; });
    return { jobAxes: axes, industries: kept, removedIndustries: removed, addedAxes: addedAxes };
  }

  // ユーザーの軸変更操作を解決する。旧保存補完は適用しない:
  // 軸を全て外したら選択中業種も解除する（removedIndustries で通知用に返す）。
  // 軸を切り替えた場合も、新しい軸の中に無い業種だけを外す。
  function resolveAxisChange(companies, jobAxes, industries) {
    return normalizeIndustrySelection(companies, jobAxes, industries, { completeAxes: false });
  }

  // ---------- 本社所在地フィルター（v0.19.0） ----------
  // 現データで確実に分かるのは本社所在地（hq）であり、勤務地・配属先は大半未確認。
  // 本社を勤務地と誤認させないため、フィルター名は「本社所在地」とし、画面でも明記する。
  // hq 文字列（例:「東京都千代田区」）の先頭から都道府県を解析する。データ自体は変更しない。
  // 地域区分は PREFECTURE_REGIONS。

  // hq から都道府県を取り出す。解析できない場合は null（推測しない）。
  function prefectureOfHq(hq) {
    if (!hq) return null;
    for (var i = 0; i < ALL_PREFECTURES.length; i++) {
      if (String(hq).indexOf(ALL_PREFECTURES[i]) === 0) return ALL_PREFECTURES[i];
    }
    return null;
  }

  // 地域→都道府県の2段階チップ用集計。収録のある都道府県だけを社数付きで返す。
  // count は収録社数で、年収下限など他の条件では変動させない（業種チップと同じ方針）。
  function hqRegions(companies) {
    var counts = {};
    (companies || []).forEach(function (c) {
      var p = prefectureOfHq(c.hq);
      if (p) counts[p] = (counts[p] || 0) + 1;
    });
    return PREFECTURE_REGIONS.map(function (r) {
      var prefs = r.prefectures
        .filter(function (p) { return counts[p]; })
        .map(function (p) { return { prefecture: p, count: counts[p] }; })
        .sort(function (a, b) {
          if (b.count !== a.count) return b.count - a.count;
          return a.prefecture < b.prefecture ? -1 : 1;
        });
      return {
        region: r.region,
        count: prefs.reduce(function (s, e) { return s + e.count; }, 0),
        prefectures: prefs,
      };
    }).filter(function (r) { return r.count > 0; });
  }

  // 保存済み条件の本社所在地選択を正規化する（存在しない都道府県名・重複を落とす）。
  function normalizeHqSelection(prefectures) {
    return (prefectures || []).filter(function (p, i, arr) {
      return ALL_PREFECTURES.indexOf(p) !== -1 && arr.indexOf(p) === i;
    });
  }

  // TOEIC想定スコアに対する見立て（企業別基準値は未確認が多いため一般的な目安）
  // 他資格の「活きそう」とは意味が違うため、専用ラベル（label）で表示を分ける:
  // - 基準なし確認済み = 資格が活きるのではなく「入口障壁が低い」
  // - 基準未確認でスコアが低い = 「活きそう」ではなく「要確認」（理由文と矛盾させない）
  function toeicAssessment(company, score) {
    if (company.englishCat === "none-confirmed") {
      return { strength: 3, label: "入口障壁が低い（基準なし確認済み）", evidence: "note",
        reason: "英語基準なし／必須でない旨を確認済み（" + company.englishLabel + "）。TOEICスコアが入口の障壁になりにくい（資格が活きるという意味ではない）。" };
    }
    if (company.englishCat === "none-found") {
      return { strength: 2, label: "入口障壁は低そう（要確認）", evidence: "note",
        reason: "応募必須の英語基準を確認できず（" + company.englishLabel + "）。ただし英語面接等の有無は未確認のため、入口障壁が低いと断定はできない。" };
    }
    if (score >= 800) {
      return { strength: 2, label: "基準を満たしそう（公式基準は未確認）", evidence: "inference",
        reason: "想定スコア " + score + "点: 800点以上なら英語要件面は概ね安心圏と推定されるが、この企業の公式基準は未確認。" };
    }
    if (score >= 650) {
      return { strength: 2, label: "基準を満たしそう（公式基準は未確認）", evidence: "inference",
        reason: "想定スコア " + score + "点: 650点以上で多くの企業の入口基準を超える水準と推定されるが、この企業の公式基準は未確認。" };
    }
    if (score >= 500) {
      return { strength: 1, label: "要確認（基準次第）", evidence: "inference",
        reason: "想定スコア " + score + "点: 500点台は企業により入口基準に届かない可能性がある。この企業の公式基準は未確認のため要確認。" };
    }
    return { strength: 0, label: "要確認（不利になりうる）", evidence: "inference",
      reason: "想定スコア " + score + "点: 500点未満は英語基準のある企業で不利になりうる。この企業の公式基準は未確認のため要確認。" };
  }

  // 資格・スキルから企業をピックアップ。戻り値: [{company, strength, reason, evidence}] 強さ順
  function qualificationPickup(companies, qualId, opts) {
    opts = opts || {};
    var results = [];
    companies.forEach(function (c) {
      if (qualId === "toeic") {
        var a = toeicAssessment(c, opts.toeicScore || 350);
        results.push({ company: c, strength: a.strength, label: a.label, reason: a.reason, evidence: a.evidence });
      } else {
        var link = c.qualLinks && c.qualLinks[qualId];
        if (link) results.push({ company: c, strength: link.strength, reason: link.reason, evidence: link.evidence });
      }
    });
    var rankOrder = { S: 0, A: 1, B: 2, C: 3 };
    results.sort(function (x, y) {
      if (y.strength !== x.strength) return y.strength - x.strength;
      return (rankOrder[x.company.rank] || 9) - (rankOrder[y.company.rank] || 9);
    });
    return results;
  }

  // ---------- 並び替え（v0.20.0 で拡充） ----------
  // 既定は従来どおり条件マッチ度順。保存済みの旧値 "salary" は平均年収の高い順として引き継ぐ。
  // 平均年収が未確認の企業（3社）は、年収順（高い順・低い順とも）では末尾に置く。
  var SORT_VALUES = ["match", "coverage", "salary", "salary-asc", "tenure", "employees", "deadline", "name", "rank"];
  function normalizeSortBy(sortBy) {
    return SORT_VALUES.indexOf(sortBy) !== -1 ? sortBy : "match";
  }

  // 条件検索結果の並び替え。マッチ度順では同点時に情報カバー率の高い順にし、
  // 根拠の薄い（未確認の多い）100%が上位を占めないようにする。
  function sortConditionResults(results, sortBy) {
    var rankOrder = { S: 0, A: 1, B: 2, C: 3 };
    var byName = function (a, b) { return a.company.name.localeCompare(b.company.name, "ja"); };
    var byRank = function (a, b) {
      var ra = rankOrder[a.company.rank] == null ? 9 : rankOrder[a.company.rank];
      var rb = rankOrder[b.company.rank] == null ? 9 : rankOrder[b.company.rank];
      return ra - rb; // 同ランクは元の順序を保つ（既定の並びを変えない）
    };
    return results.slice().sort(function (a, b) {
      if (sortBy === "salary" || sortBy === "salary-asc") {
        var sa = a.company.salary, sb = b.company.salary;
        if (sa == null && sb == null) return byName(a, b);
        if (sa == null) return 1; // 年収未確認は末尾
        if (sb == null) return -1;
        var diff = sortBy === "salary" ? sb - sa : sa - sb;
        return diff !== 0 ? diff : byName(a, b);
      }
      if (sortBy === "tenure" || sortBy === "employees") {
        var key = sortBy === "tenure" ? "avgTenureYears" : "employees";
        var va = a.company[key], vb = b.company[key];
        if (va == null && vb == null) return byName(a, b);
        if (va == null) return 1;
        if (vb == null) return -1;
        return vb - va !== 0 ? vb - va : byName(a, b);
      }
      if (sortBy === "deadline") {
        var da = nearestDeadline(a.company), db = nearestDeadline(b.company);
        if (!da && !db) return byName(a, b);
        if (!da) return 1; // 締切未確認・終了のみは末尾
        if (!db) return -1;
        return da.date < db.date ? -1 : da.date > db.date ? 1 : byName(a, b);
      }
      if (sortBy === "name") return byName(a, b);
      if (sortBy === "rank") return byRank(a, b);
      if (sortBy === "coverage") {
        if (b.evaluation.coverage !== a.evaluation.coverage) return b.evaluation.coverage - a.evaluation.coverage;
        var ca = a.evaluation.matchRate == null ? -1 : a.evaluation.matchRate;
        var cb = b.evaluation.matchRate == null ? -1 : b.evaluation.matchRate;
        if (cb !== ca) return cb - ca;
        return byRank(a, b);
      }
      var ma = a.evaluation.matchRate == null ? -1 : a.evaluation.matchRate;
      var mb = b.evaluation.matchRate == null ? -1 : b.evaluation.matchRate;
      if (mb !== ma) return mb - ma;
      if (b.evaluation.coverage !== a.evaluation.coverage) return b.evaluation.coverage - a.evaluation.coverage;
      return byRank(a, b);
    });
  }

  // 平均年収が下限未満で（初期表示では）隠れる企業数。未確認は数えない。
  function countBelowSalary(companies, salaryMin) {
    return (companies || []).filter(function (c) { return c.salary != null && c.salary < salaryMin; }).length;
  }

  // ---------- 指標の構造化（フェーズ1） ----------
  // js/metrics.js の値を企業オブジェクトへ付ける（元の企業レコードは変更しない）。
  function attachMetrics(companies, metrics) {
    return (companies || []).map(function (c) {
      var m = (metrics || {})[c.id] || {};
      return Object.assign({}, c, {
        employees: m.employees == null ? null : m.employees,
        avgAge: m.avgAge == null ? null : m.avgAge,
        avgTenureYears: m.avgTenureYears == null ? null : m.avgTenureYears,
      });
    });
  }

  // ---------- 締切スキーマ（フェーズ1: 枠のみ、データ投入はフェーズ2） ----------
  // company.deadlines: [{type:"本選考"|"インターン"|"説明会"|"イベント申込", date:"YYYY-MM-DD",
  //   target, sourceUrl（公式採用ページ）, confirmedAt, note}]
  // 既存 recruit29.deadline（単一）も後方互換で読み取る。
  var DEADLINE_TYPES = ["本選考", "インターン", "説明会", "イベント申込"];
  var DEADLINE_STALE_DAYS = 30;
  function normalizeDeadlines(company) {
    var list = [];
    ((company && company.deadlines) || []).forEach(function (d) {
      if (!d || parseDateOnly(d.date) == null) return;
      list.push({
        type: DEADLINE_TYPES.indexOf(d.type) !== -1 ? d.type : "本選考",
        date: String(d.date).slice(0, 10),
        target: d.target || null,
        sourceUrl: /^https?:\/\//.test(d.sourceUrl || "") ? d.sourceUrl : null,
        confirmedAt: parseDateOnly(d.confirmedAt) == null ? null : String(d.confirmedAt).slice(0, 10),
        note: d.note || null,
      });
    });
    var r29 = (company && company.recruit29) || {};
    if (!list.length && parseDateOnly(r29.deadline) != null) {
      list.push({ type: "本選考", date: String(r29.deadline).slice(0, 10), target: null,
        sourceUrl: /^https?:\/\//.test(r29.sourceUrl || "") ? r29.sourceUrl : null,
        confirmedAt: parseDateOnly(r29.confirmedAt) == null ? null : String(r29.confirmedAt).slice(0, 10),
        note: null });
    }
    return list.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
  }
  // 締切1件の状態: ended（終了）/ today / upcoming。要再確認は確認日から30日超。
  function deadlineStatus(deadline, today) {
    var to = parseDateOnly(today == null ? new Date() : today);
    var at = parseDateOnly(deadline && deadline.date);
    if (at == null || to == null) return { state: "unknown", daysLeft: null, stale: false };
    var daysLeft = Math.round((at - to) / 86400000);
    var conf = parseDateOnly(deadline.confirmedAt);
    return {
      state: daysLeft < 0 ? "ended" : daysLeft === 0 ? "today" : "upcoming",
      daysLeft: daysLeft,
      stale: conf == null || Math.round((to - conf) / 86400000) > DEADLINE_STALE_DAYS,
    };
  }
  function nearestDeadline(company, today) {
    var list = normalizeDeadlines(company).filter(function (d) {
      return deadlineStatus(d, today).state !== "ended";
    });
    return list.length ? list[0] : null;
  }

  // ---------- 締切・業績データの分離ファイル読み込み（フェーズ2） ----------
  // js/deadlines.js: {companyId: {status, recruitPageUrl, deadlines[], confirmedAt, note}}
  // data.js の企業レコードは変更せず、表示・書き出し用に付ける。
  function attachDeadlines(companies, deadlineData) {
    return (companies || []).map(function (c) {
      var d = (deadlineData || {})[c.id];
      if (!d) return Object.assign({}, c, { recruitInfo: null });
      return Object.assign({}, c, {
        deadlines: Array.isArray(d.deadlines) ? d.deadlines : [],
        recruitInfo: {
          status: d.status || null,
          recruitPageUrl: /^https?:\/\//.test(d.recruitPageUrl || "") ? d.recruitPageUrl : null,
          confirmedAt: parseDateOnly(d.confirmedAt) == null ? null : String(d.confirmedAt).slice(0, 10),
          note: d.note || null,
        },
      });
    });
  }

  // js/financials.js: {companyId: {salesLabel, periods:[{label, sales,
  //   operatingProfit, operatingMargin}], sourceNote, checkedAt}}
  // 値は百万円単位。妥当性チェックを通った企業だけが入る前提で、
  // ここでも数値でない項目は null に落として誤表示を防ぐ。
  function normalizeFinancials(fin) {
    if (!fin || !Array.isArray(fin.periods) || !fin.periods.length) return null;
    var periods = fin.periods.filter(function (p) { return p && p.label; }).map(function (p) {
      var num = function (v) { return typeof v === "number" && isFinite(v) ? v : null; };
      return { label: String(p.label), sales: num(p.sales),
        operatingProfit: num(p.operatingProfit), operatingMargin: num(p.operatingMargin) };
    });
    if (!periods.length || periods.every(function (p) { return p.sales == null; })) return null;
    return { salesLabel: fin.salesLabel || "売上高", basis: fin.basis || null, periods: periods,
      sourceNote: fin.sourceNote || null, checkedAt: fin.checkedAt || null };
  }
  function attachFinancials(companies, financialData) {
    return (companies || []).map(function (c) {
      return Object.assign({}, c, {
        financials: normalizeFinancials((financialData || {})[c.id]),
      });
    });
  }
  // 同業種・同売上ラベル・同連結／単体で業績データのある収録企業内での、決算期が会社ごとに異なる直近期同士の売上規模の相対位置。
  // 市場シェアではなく「収録企業内」の順位であることを表示側で明示する。
  function financialRelativePosition(companies, company) {
    var fin = company && company.financials;
    if (!fin) return null;
    var latest = fin.periods[fin.periods.length - 1];
    if (!latest || latest.sales == null) return null;
    var peers = (companies || []).filter(function (c) {
      return c.industry === company.industry && c.financials &&
        c.financials.salesLabel === fin.salesLabel && c.financials.basis === fin.basis &&
        c.financials.periods.length &&
        c.financials.periods[c.financials.periods.length - 1].sales != null;
    });
    if (peers.length < 2) return null;
    var rank = 1 + peers.filter(function (c) {
      return c.financials.periods[c.financials.periods.length - 1].sales > latest.sales;
    }).length;
    return { rank: rank, total: peers.length, salesLabel: fin.salesLabel };
  }

  // ---------- 深掘り情報（フェーズ3） ----------
  // js/deep-dive.js: {companyId: {checkedAt, retention, schools, reportNotes, analysis}}
  // 離職率・定着率は定義ゆれが大きいため、順位付け・並び替え・フィルターには使わない。
  // 採用実績校は公式公開分のみで、学歴フィルターには使わない。
  function safeUrl(u) { return /^https?:\/\//.test(u || "") ? u : null; }
  function normalizeDeepDive(dd) {
    if (!dd || typeof dd !== "object") return null;
    var ret = dd.retention && typeof dd.retention === "object" ? dd.retention : {};
    var sch = dd.schools && typeof dd.schools === "object" ? dd.schools : {};
    var notes = (Array.isArray(dd.reportNotes) ? dd.reportNotes : [])
      .filter(function (n) { return n && n.text; })
      .map(function (n) { return { text: String(n.text), sourceUrl: safeUrl(n.sourceUrl) }; });
    var ana = dd.analysis && typeof dd.analysis === "object" ? dd.analysis : {};
    return {
      checkedAt: parseDateOnly(dd.checkedAt) == null ? null : String(dd.checkedAt).slice(0, 10),
      retention: {
        status: ret.status === "confirmed" && ret.value ? "confirmed" : "unconfirmed",
        label: ret.label || null,
        value: ret.status === "confirmed" && ret.value ? String(ret.value) : null,
        definition: ret.definition || null,
        scope: ret.scope || null,
        period: ret.period || null,
        sourceUrl: safeUrl(ret.sourceUrl),
        note: ret.note || null,
      },
      schools: {
        status: sch.status === "confirmed" && Array.isArray(sch.schools) && sch.schools.length
          ? "confirmed" : "unconfirmed",
        schools: sch.status === "confirmed" && Array.isArray(sch.schools)
          ? sch.schools.filter(Boolean).map(String) : [],
        scope: sch.scope || null,
        sourceUrl: safeUrl(sch.sourceUrl),
        note: sch.note || null,
      },
      reportNotes: notes,
      analysis: {
        text: ana.text ? String(ana.text) : null,
        sourceUrls: (Array.isArray(ana.sourceUrls) ? ana.sourceUrls : [])
          .map(safeUrl).filter(Boolean),
      },
    };
  }
  function attachDeepDive(companies, deepDiveData) {
    return (companies || []).map(function (c) {
      return Object.assign({}, c, {
        deepDive: normalizeDeepDive((deepDiveData || {})[c.id]),
      });
    });
  }

  // B→A連携エクスポート（company-search-suite/INTEGRATION.md, schemaVersion 1）
  // 既存データに無い hq / listed / officialUrl は推測せず null。confidence は
  // B側の浅い情報として "shallow"（A側の深い検証済み項目を上書きしないため）。
  function toExportCompany(company, checkedAt) {
    return {
      id: company.id,
      name: company.name,
      industry: company.industry || null,
      axes: (company.jobAxes || []).slice(),
      summary: company.note || null,
      avgSalaryManYen: company.salary == null ? null : company.salary,
      salaryNote: company.salaryNote || null,
      hq: company.hq || null,
      listed: company.listed || null,
      officialUrl: company.officialUrl || null,
      sourceUrls: (company.sourceUrls || []).slice(),
      checkedAt: company.checkedAt || checkedAt || null,
      confidence: "shallow",
      employees: company.employees == null ? null : company.employees,
      avgAge: company.avgAge == null ? null : company.avgAge,
      avgTenureYears: company.avgTenureYears == null ? null : company.avgTenureYears,
      deadlines: normalizeDeadlines(company),
      deepDive: normalizeDeepDive(company.deepDive),
    };
  }

  function buildExportPayload(companies, opts) {
    opts = opts || {};
    return {
      schemaVersion: 1,
      exportedAt: opts.exportedAt || null,
      source: "company-match-finder",
      companies: (companies || []).map(function (c) { return toExportCompany(c, opts.checkedAt); }),
    };
  }

  // ---------- 大衆向け化（v0.17.0）: 画面ルーティングとお気に入り ----------
  // ハッシュルーティング: #view/home|filter|results|compare|favorites|profile、#view/company/<id>
  var VIEW_NAMES = ["home", "filter", "results", "compare", "favorites", "profile", "guide"];
  function parseViewHash(hash) {
    var m = String(hash || "").match(/^#view\/([a-z]+)(?:\/(.+))?$/);
    if (!m) return { view: "home", id: null };
    if (m[1] === "company" && m[2]) {
      var id = m[2];
      try { id = decodeURIComponent(id); } catch (e) { /* そのまま使う */ }
      return { view: "company", id: id };
    }
    if (VIEW_NAMES.indexOf(m[1]) !== -1) return { view: m[1], id: null };
    return { view: "home", id: null };
  }

  // お気に入りID配列の追加/解除（元の配列は変更しない）
  function toggleFavoriteId(favoriteIds, companyId) {
    var list = (favoriteIds || []).slice();
    var i = list.indexOf(companyId);
    if (i === -1) list.push(companyId);
    else list.splice(i, 1);
    return list;
  }

  // ---------- 比べやすさパック（v0.20.0）: 横並び比較と確認チェックリスト ----------
  // 比較は2〜3社。数値の優劣で勝敗を断定せず、未確認は未確認のまま並べる。
  // 比較選択・チェック状態はプロフィールごとの個人情報で、B→A書き出しには含めない。
  var COMPARE_LIMIT = 3;

  // 保存済みの比較選択を正規化する（存在しないID・重複を落とし、上限3社まで）。
  function normalizeCompareIds(companies, ids) {
    var known = {};
    (companies || []).forEach(function (c) { known[c.id] = true; });
    return (ids || []).filter(function (id, i, arr) {
      return known[id] && arr.indexOf(id) === i;
    }).slice(0, COMPARE_LIMIT);
  }

  // 比較対象の追加/解除（元の配列は変更しない）。
  // 3社選択中に4社目を足そうとした場合は追加せず full: true を返す（画面で案内する）。
  function toggleCompareId(compareIds, companyId) {
    var list = (compareIds || []).slice();
    var i = list.indexOf(companyId);
    if (i !== -1) {
      list.splice(i, 1);
      return { ids: list, added: false, removed: true, full: false };
    }
    if (list.length >= COMPARE_LIMIT) return { ids: list, added: false, removed: false, full: true };
    list.push(companyId);
    return { ids: list, added: true, removed: false, full: false };
  }

  // 比較対象の入れ替え（元の配列は変更しない）。入れ替え先が既に選択中なら変更しない。
  function replaceCompareId(compareIds, fromId, toId) {
    var list = (compareIds || []).slice();
    var i = list.indexOf(fromId);
    if (i === -1 || !toId || list.indexOf(toId) !== -1) return list;
    list[i] = toId;
    return list;
  }

  // 「次に確認すること」は企業の未確認項目そのものから作る（推測で項目を増やさない）。
  function checklistItemsFor(company) {
    var seen = {};
    return ((company && company.unconfirmed) || []).filter(function (item) {
      if (!item || seen[item]) return false;
      seen[item] = true;
      return true;
    });
  }

  // 保存済みチェック状態 {企業ID: [確認済み項目]} を正規化する。
  // 存在しない企業・その企業の未確認項目に無い項目は落とす。
  function normalizeChecklists(companies, checklists) {
    var byId = {};
    (companies || []).forEach(function (c) { byId[c.id] = c; });
    var out = {};
    Object.keys(checklists || {}).forEach(function (id) {
      var company = byId[id];
      if (!company || !Array.isArray(checklists[id])) return;
      var items = checklistItemsFor(company);
      var kept = checklists[id].filter(function (item, i, arr) {
        return items.indexOf(item) !== -1 && arr.indexOf(item) === i;
      });
      if (kept.length) out[id] = kept;
    });
    return out;
  }

  // チェックの付け外し（元のオブジェクトは変更しない）。未確認項目に無い項目は受け付けない。
  function toggleChecklistItem(checklists, company, item) {
    var out = {};
    Object.keys(checklists || {}).forEach(function (id) { out[id] = (checklists[id] || []).slice(); });
    if (!company || checklistItemsFor(company).indexOf(item) === -1) return out;
    var list = out[company.id] || [];
    var i = list.indexOf(item);
    if (i === -1) list.push(item);
    else list.splice(i, 1);
    if (list.length) out[company.id] = list;
    else delete out[company.id];
    return out;
  }

  // ---------- 探しやすさパック（v0.21.0）: 条件の名前付き保存・プロフィール入出力 ----------
  // 保存済み条件とプロフィールは個人情報で、プロフィールごとにブラウザ内のみ保存する。
  // B→A書き出しには含めない。読み込み時は存在しない値を落とし、不正形式は拒否する。
  var QUAL_STATUS_VALUES = ["未保有／未指定", "保有", "取得予定"];
  var PROFILE_EXPORT_FORMAT = "company-match-finder-profile";
  var PROFILE_EXPORT_SCHEMA = 1;

  function isPlainObject(v) { return !!v && typeof v === "object" && !Array.isArray(v); }
  function cloneJSON(v) { return JSON.parse(JSON.stringify(v)); }
  function cleanName(name, maxLen) {
    return String(name == null ? "" : name).trim().slice(0, maxLen || 40);
  }
  function defaultConditionPrefs() {
    return {
      keyword: "", jobAxes: [], industries: [], ranks: [], hqPrefectures: [],
      transferPref: "any", overtimeMax: null, salaryMin: INITIAL_SALARY_MIN,
      englishPref: "any", discretionPref: "any", includeUnknown: true, sortBy: "match",
      tenureMin: null, employeesMin: null,
    };
  }
  function pickEnum(value, allowed, fallback) {
    return allowed.indexOf(value) !== -1 ? value : fallback;
  }
  function pickNumber(value, min, max, fallback) {
    var n = Number(value);
    if (value == null || value === "" || !isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }
  // 条件一式（prefs）を検証して正規化する。存在しない軸・業種・ランク・都道府県は落とす。
  function normalizePrefs(companies, prefs) {
    var src = isPlainObject(prefs) ? prefs : {};
    var out = defaultConditionPrefs();
    var knownAxes = {};
    (companies || []).forEach(function (c) {
      (c.jobAxes || []).forEach(function (a) { knownAxes[a] = true; });
    });
    out.keyword = typeof src.keyword === "string" ? src.keyword.slice(0, 100) : "";
    out.jobAxes = (Array.isArray(src.jobAxes) ? src.jobAxes : []).filter(function (a, i, arr) {
      return knownAxes[a] && arr.indexOf(a) === i;
    });
    var norm = normalizeIndustrySelection(companies, out.jobAxes,
      Array.isArray(src.industries) ? src.industries : []);
    out.jobAxes = norm.jobAxes;
    out.industries = norm.industries;
    out.ranks = (Array.isArray(src.ranks) ? src.ranks : []).filter(function (r, i, arr) {
      return ["S", "A", "B", "C", "unrated"].indexOf(r) !== -1 && arr.indexOf(r) === i;
    });
    out.hqPrefectures = normalizeHqSelection(Array.isArray(src.hqPrefectures) ? src.hqPrefectures : []);
    out.transferPref = pickEnum(src.transferPref, ["any", "low", "medium"], "any");
    out.overtimeMax = src.overtimeMax == null ? null : pickNumber(src.overtimeMax, 0, 200, null);
    out.salaryMin = src.salaryMin == null ? null : pickNumber(src.salaryMin, 0, 10000, INITIAL_SALARY_MIN);
    out.englishPref = pickEnum(src.englishPref, ["any", "none-confirmed"], "any");
    out.discretionPref = pickEnum(src.discretionPref, ["any", "medium", "high"], "any");
    out.includeUnknown = src.includeUnknown !== false;
    out.sortBy = normalizeSortBy(src.sortBy);
    out.tenureMin = src.tenureMin == null ? null : pickNumber(src.tenureMin, 0, 45, null);
    out.employeesMin = src.employeesMin == null ? null : pickNumber(src.employeesMin, 0, 500000, null);
    return out;
  }
  function normalizeQualStatus(qualStatus, qualIds) {
    var src = isPlainObject(qualStatus) ? qualStatus : {};
    var out = {};
    (qualIds || []).forEach(function (id) {
      if (QUAL_STATUS_VALUES.indexOf(src[id]) !== -1) out[id] = src[id];
    });
    return out;
  }
  // 現在の条件一式のスナップショットを検証して正規化する（保存・呼び出し・読み込みで共用）。
  function normalizeConditionSnapshot(companies, snapshot, qualIds) {
    var src = isPlainObject(snapshot) ? snapshot : {};
    var ids = qualIds || [];
    return {
      prefs: normalizePrefs(companies, src.prefs),
      qualStatus: normalizeQualStatus(src.qualStatus, ids),
      toeicScore: pickNumber(src.toeicScore, 350, 900, 600),
      mode: pickEnum(src.mode, ["condition", "qualification"], "condition"),
      qualId: ids.indexOf(src.qualId) !== -1 ? src.qualId : (ids[0] || "tocfl"),
      qualApplyConditions: !!src.qualApplyConditions,
    };
  }
  var SAVED_CONDITION_LIMIT = 50; // 保存できる条件の上限（プロフィールごと）
  // 保存済み条件の一覧を正規化する（名前なし・重複IDは落とし、上限50件）。
  function normalizeSavedConditions(companies, list, qualIds) {
    var seen = {};
    var out = [];
    (Array.isArray(list) ? list : []).forEach(function (entry, i) {
      if (!isPlainObject(entry) || out.length >= SAVED_CONDITION_LIMIT) return;
      var name = cleanName(entry.name);
      if (!name) return;
      var id = typeof entry.id === "string" && entry.id ? entry.id : "saved-" + i;
      if (seen[id]) return;
      seen[id] = true;
      out.push(Object.assign(
        { id: id, name: name },
        normalizeConditionSnapshot(companies, entry, qualIds)));
    });
    return out;
  }
  // 名前付き条件を保存する。同名があればその条件を上書きし、無ければ追加する。
  // 上限（50件）に達した状態で新しい名前を保存しようとした場合は追加せず、
  // limitReached: true を返して呼び出し側が案内できるようにする（黙って落とさない）。
  // 同名の上書きは上限に達していても可能。戻り値 {list, replaced, limitReached}。
  function upsertSavedCondition(list, entry) {
    var out = (list || []).slice();
    var i = out.findIndex(function (e) { return e.name === entry.name; });
    if (i !== -1) {
      out[i] = Object.assign({}, entry, { id: out[i].id });
      return { list: out, replaced: true, limitReached: false };
    }
    if (out.length >= SAVED_CONDITION_LIMIT) {
      return { list: out, replaced: false, limitReached: true };
    }
    out.push(entry);
    return { list: out, replaced: false, limitReached: false };
  }
  // プロフィール書き出しペイロード（個人情報を含む。B→A形式とは別物）。
  function buildProfileExport(profile, exportedAt) {
    var pr = profile || {};
    return {
      format: PROFILE_EXPORT_FORMAT,
      schemaVersion: PROFILE_EXPORT_SCHEMA,
      exportedAt: exportedAt || null,
      profile: {
        name: pr.name || "プロフィール",
        prefs: cloneJSON(pr.prefs || {}),
        qualStatus: cloneJSON(pr.qualStatus || {}),
        toeicScore: pr.toeicScore == null ? 600 : pr.toeicScore,
        // モード情報（v0.22.0）: 保存した条件と同じ項目を持ち、読み込みで復元する。
        // 旧形式ファイルには無いため、読み込み側は既定値で補う（後方互換）。
        mode: pickEnum(pr.mode, ["condition", "qualification"], "condition"),
        qualId: typeof pr.qualId === "string" && pr.qualId ? pr.qualId : null,
        qualApplyConditions: !!pr.qualApplyConditions,
        favorites: (pr.favorites || []).slice(),
        compareIds: (pr.compareIds || []).slice(),
        checklists: cloneJSON(pr.checklists || {}),
        savedConditions: cloneJSON(pr.savedConditions || []),
      },
    };
  }
  // 既存名と衝突しない名前を作る（上書きはせず別名で追加する）。
  function uniqueProfileName(name, existingNames) {
    var base = cleanName(name) || "プロフィール";
    var taken = {};
    (existingNames || []).forEach(function (n) { taken[n] = true; });
    if (!taken[base]) return base;
    var candidate = base + "（読み込み）";
    var n = 2;
    while (taken[candidate]) { candidate = base + "（読み込み" + n + "）"; n++; }
    return candidate;
  }
  // プロフィール読み込みの検証。形式が違うものは ok:false で拒否し、
  // 既存データを壊さない（呼び出し側は ok のときだけ追加する）。
  // 同名プロフィールがあっても上書きせず、別名（〜（読み込み））で返す。
  function parseProfileImport(companies, payload, qualIds, existingNames) {
    if (!isPlainObject(payload) || payload.format !== PROFILE_EXPORT_FORMAT) {
      return { ok: false, error: "このツールで書き出したプロフィールファイルではありません。" };
    }
    if (payload.schemaVersion !== PROFILE_EXPORT_SCHEMA) {
      return { ok: false, error: "対応していないプロフィール形式のバージョンです。" };
    }
    if (!isPlainObject(payload.profile)) {
      return { ok: false, error: "プロフィールの中身が見つかりません。" };
    }
    var src = payload.profile;
    var name = cleanName(src.name);
    if (!name) return { ok: false, error: "プロフィール名がありません。" };
    var known = {};
    (companies || []).forEach(function (c) { known[c.id] = true; });
    var snapshot = normalizeConditionSnapshot(companies, src, qualIds);
    var unique = uniqueProfileName(name, existingNames);
    return {
      ok: true,
      renamed: unique !== name,
      profile: {
        name: unique,
        kind: "custom", // 読み込みは常にカスタムとして追加（標準・はるまを上書きしない）
        prefs: snapshot.prefs,
        qualStatus: snapshot.qualStatus,
        toeicScore: snapshot.toeicScore,
        // モード情報。旧形式（項目なし）は snapshot の既定値（条件モード等）で補う。
        mode: snapshot.mode,
        qualId: snapshot.qualId,
        qualApplyConditions: snapshot.qualApplyConditions,
        favorites: (Array.isArray(src.favorites) ? src.favorites : []).filter(function (id, i, arr) {
          return known[id] && arr.indexOf(id) === i;
        }),
        compareIds: normalizeCompareIds(companies, src.compareIds),
        checklists: normalizeChecklists(companies, src.checklists),
        savedConditions: normalizeSavedConditions(companies, src.savedConditions, qualIds),
      },
    };
  }

  // ---------- データ鮮度（v0.22.0） ----------
  // 確認日（checkedAt）から90日を超えたら「要再確認」。情報が古い可能性の目安であり、
  // ツールが自動で最新化するわけではない（更新は依頼タイミングでデータファイルを書き換える）。
  var STALE_AFTER_DAYS = 90;
  function parseDateOnly(value) {
    if (value instanceof Date) {
      return isNaN(value.getTime()) ? null
        : Date.UTC(value.getFullYear(), value.getMonth(), value.getDate());
    }
    var m = String(value == null ? "" : value).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return null;
    var t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    var d = new Date(t);
    // 2026-02-30 のような存在しない日付は弾く
    if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 ||
        d.getUTCDate() !== Number(m[3])) return null;
    return t;
  }
  // checkedAt と today（"YYYY-MM-DD" または Date）から鮮度を返す。
  // 日付が読めない場合は days: null / stale: false（推測で古いと決めつけない）。
  function freshnessInfo(checkedAt, today) {
    var from = parseDateOnly(checkedAt);
    var to = parseDateOnly(today == null ? new Date() : today);
    if (from == null || to == null) {
      return { checkedAt: checkedAt || null, days: null, stale: false, staleAfterDays: STALE_AFTER_DAYS };
    }
    var days = Math.round((to - from) / 86400000);
    return {
      checkedAt: checkedAt, days: days,
      stale: days > STALE_AFTER_DAYS, staleAfterDays: STALE_AFTER_DAYS,
    };
  }
  function isStaleChecked(checkedAt, today) { return freshnessInfo(checkedAt, today).stale; }
  function staleCompanyCount(companies, today) {
    return (companies || []).filter(function (c) { return isStaleChecked(c.checkedAt, today); }).length;
  }

  // ---------- 結果一覧の描画上限（v0.33.0） ----------
  // 完全網羅（平均年収450万円以上の全国区企業、推定約3,490社）へ拡大しても
  // 一度に全カードを描画しないよう、結果一覧はまず100件だけ描画し、
  // 「もっと見る」で100件ずつ追加する。絞り込み・並び替え・書き出しの対象は
  // 描画上限とは別に全件のままで、ここでは描画する範囲だけを決める。
  var RESULTS_PAGE_SIZE = 100;
  function normalizeResultsVisibleCount(visibleCount, total) {
    var n = Math.floor(Number(visibleCount));
    if (!isFinite(n) || n < RESULTS_PAGE_SIZE) n = RESULTS_PAGE_SIZE;
    if (total != null && isFinite(Number(total))) n = Math.min(n, Math.max(0, Math.floor(Number(total))));
    return n;
  }
  // results の先頭 visibleCount 件を描画対象として切り出す（元の配列は変更しない）。
  function paginateResults(results, visibleCount) {
    var list = results || [];
    var total = list.length;
    var shown = total === 0 ? 0 : normalizeResultsVisibleCount(visibleCount, total);
    return {
      items: list.slice(0, shown),
      total: total,
      shown: shown,
      remaining: total - shown,
      hasMore: shown < total,
      nextVisibleCount: Math.min(total, shown + RESULTS_PAGE_SIZE),
    };
  }
  function nextResultsVisibleCount(visibleCount, total) {
    var shown = total === 0 ? 0 : normalizeResultsVisibleCount(visibleCount, total);
    return Math.min(Math.max(0, total || 0), shown + RESULTS_PAGE_SIZE);
  }
  // 結果一覧の表示件数をリセットすべきかを判定する署名。
  // 呼び出し側はモード・プロフィール・条件（並び替え含む）・資格選択など
  // 「結果の集合や順序が変わる要素」だけを渡す。お気に入り・比較・書き出し選択の
  // ような結果を変えない操作は含めないため、それらでは表示件数が維持される。
  function resultsViewSignature(parts) {
    return JSON.stringify(parts == null ? null : parts);
  }
  function shouldResetResultsView(previousSignature, nextSignature) {
    return previousSignature !== nextSignature;
  }

  var api = {
    TRANSFER_LABEL: TRANSFER_LABEL, ENGLISH_LABEL: ENGLISH_LABEL,
    DISCRETION_LABEL: DISCRETION_LABEL, EVIDENCE_LABEL: EVIDENCE_LABEL, STRENGTH_LABEL: STRENGTH_LABEL,
    HARUMA_PRESET: HARUMA_PRESET,
    COLLECTION_SALARY_MIN: COLLECTION_SALARY_MIN, INITIAL_SALARY_MIN: INITIAL_SALARY_MIN,
    countBelowSalary: countBelowSalary,
    evaluateConditions: evaluateConditions, filterCompanies: filterCompanies,
    industriesForAxes: industriesForAxes, normalizeIndustrySelection: normalizeIndustrySelection,
    resolveAxisChange: resolveAxisChange,
    PREFECTURE_REGIONS: PREFECTURE_REGIONS, ALL_PREFECTURES: ALL_PREFECTURES,
    HQ_REGIONS: PREFECTURE_REGIONS, prefectureOfHq: prefectureOfHq,
    hqRegions: hqRegions, normalizeHqSelection: normalizeHqSelection,
    toeicAssessment: toeicAssessment, qualificationPickup: qualificationPickup,
    SORT_VALUES: SORT_VALUES, normalizeSortBy: normalizeSortBy,
    sortConditionResults: sortConditionResults,
    attachMetrics: attachMetrics,
    DEADLINE_TYPES: DEADLINE_TYPES, DEADLINE_STALE_DAYS: DEADLINE_STALE_DAYS,
    normalizeDeadlines: normalizeDeadlines, deadlineStatus: deadlineStatus,
    nearestDeadline: nearestDeadline,
    attachDeadlines: attachDeadlines, attachFinancials: attachFinancials,
    normalizeFinancials: normalizeFinancials,
    financialRelativePosition: financialRelativePosition,
    normalizeDeepDive: normalizeDeepDive, attachDeepDive: attachDeepDive,
    toExportCompany: toExportCompany, buildExportPayload: buildExportPayload,
    parseViewHash: parseViewHash, toggleFavoriteId: toggleFavoriteId,
    COMPARE_LIMIT: COMPARE_LIMIT, normalizeCompareIds: normalizeCompareIds,
    toggleCompareId: toggleCompareId, replaceCompareId: replaceCompareId,
    checklistItemsFor: checklistItemsFor, normalizeChecklists: normalizeChecklists,
    toggleChecklistItem: toggleChecklistItem,
    normalizeSearchText: normalizeSearchText, matchesKeyword: matchesKeyword,
    QUAL_STATUS_VALUES: QUAL_STATUS_VALUES,
    PROFILE_EXPORT_FORMAT: PROFILE_EXPORT_FORMAT, PROFILE_EXPORT_SCHEMA: PROFILE_EXPORT_SCHEMA,
    defaultConditionPrefs: defaultConditionPrefs, normalizePrefs: normalizePrefs,
    normalizeConditionSnapshot: normalizeConditionSnapshot,
    SAVED_CONDITION_LIMIT: SAVED_CONDITION_LIMIT,
    normalizeSavedConditions: normalizeSavedConditions,
    upsertSavedCondition: upsertSavedCondition,
    buildProfileExport: buildProfileExport, uniqueProfileName: uniqueProfileName,
    parseProfileImport: parseProfileImport,
    STALE_AFTER_DAYS: STALE_AFTER_DAYS, freshnessInfo: freshnessInfo,
    isStaleChecked: isStaleChecked, staleCompanyCount: staleCompanyCount,
    RESULTS_PAGE_SIZE: RESULTS_PAGE_SIZE,
    normalizeResultsVisibleCount: normalizeResultsVisibleCount,
    paginateResults: paginateResults, nextResultsVisibleCount: nextResultsVisibleCount,
    resultsViewSignature: resultsViewSignature, shouldResetResultsView: shouldResetResultsView,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.MatchLogic = api;
})(typeof window !== "undefined" ? window : globalThis);
