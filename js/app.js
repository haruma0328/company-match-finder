// 広域カバー企業情報ツール v0.35.0 画面ロジック（大衆向け化＋軸連動の業種チップ＋本社所在地フィルター＋比べやすさパック＋探しやすさパック＋公開準備パック＋結果一覧の描画上限）
// データは js/data.js（分離）、判定は js/logic.js。このファイルは表示と入力のみ。
(function () {
  "use strict";
  var L = window.MatchLogic;
  var companies = L.attachDeepDive(
    L.attachFinancials(
      L.attachDeadlines(
        L.attachMetrics(window.COMPANIES, window.COMPANY_METRICS || {}),
        window.COMPANY_DEADLINES || {}),
      window.COMPANY_FINANCIALS || {}),
    window.COMPANY_DEEP_DIVE || {});
  var meta = window.COMPANY_DATA_META;
  var qualifications = window.QUALIFICATIONS;
  // 保存キーの接頭辞。通常は本番キー（company-match-finder-*）。
  // 単一ファイルプレビュー生成時だけ window.COMPANY_MATCH_FINDER_STORAGE_PREFIX で
  // プレビュー専用接頭辞（company-match-finder-preview:）へ差し替え、本番保存に触れない。
  var STORAGE_PREFIX = (typeof window.COMPANY_MATCH_FINDER_STORAGE_PREFIX === "string" &&
    window.COMPANY_MATCH_FINDER_STORAGE_PREFIX) || "company-match-finder-";
  var STORAGE_KEY = STORAGE_PREFIX + "prefs-v2"; // 旧保存キー（v0.16.1以前。移行元として読むだけ）
  var PROFILE_KEY = STORAGE_PREFIX + "profiles-v1"; // v0.17.1: プロフィール保存（ブラウザ内のみ・外部送信なし）

  var state = {
    mode: "condition", // condition | qualification
    qualId: "tocfl",
    qualStatus: {}, // qualId -> 未保有／未指定 | 保有 | 取得予定（標準は未保有／未指定から開始）
    toeicScore: 600,
    qualApplyConditions: false,
    prefs: defaultPrefs(),
    selectedIds: new Set(), // B→A書き出し用に選んだ企業ID
    visibleIds: [], // 現在の条件・資格に合う全企業のID（描画上限とは無関係。未選択時の書き出し対象）
    resultsVisibleCount: L.RESULTS_PAGE_SIZE, // 結果一覧で描画する件数（初期100件、「もっと見る」で+100件）
    resultsSignature: null, // 結果の集合・順序を決める要素の署名（変わったら描画件数をリセット）
    profiles: [], // [{id,name,kind,prefs,qualStatus,toeicScore,favorites}]
    activeProfileId: "public",
    view: "home",
    detailId: null,
    industryExpanded: false, // 業種チップの「もっと見る」展開状態（保存しない）
    industryNotice: "", // 軸変更で業種を外したときの通知
    hqOpenRegions: [], // 本社所在地で明示的に開いた地域（保存しない）
    hqClosedRegions: [], // 選択中でもユーザーが閉じた地域（選択は常時表示で見える）
    compareNotice: "", // 比較が上限3社のときの案内（保存しない）
  };
  qualifications.forEach(function (q) { state.qualStatus[q.id] = q.statusDefault; });

  function defaultPrefs() { return L.defaultConditionPrefs(); }
  function qualIds() { return qualifications.map(function (q) { return q.id; }); }

  function clone(obj) { return JSON.parse(JSON.stringify(obj)); }
  var QUAL_STATUS_UNSET = "未保有／未指定";
  // 標準・カスタムは中立（全資格 未保有／未指定）、はるまプロフィールだけ従来の保有／取得予定を初期値にする
  function defaultQualStatus(kind) {
    var st = {};
    qualifications.forEach(function (q) {
      st[q.id] = kind === "haruma" ? (q.harumaStatusDefault || q.statusDefault) : q.statusDefault;
    });
    return st;
  }
  // v0.17.0で保存された標準プロフィールが旧初期値（はるまの保有状態）のままなら中立へ戻す
  function isLegacyHarumaQualStatus(st) {
    if (!st) return false;
    return qualifications.every(function (q) { return st[q.id] === (q.harumaStatusDefault || q.statusDefault); });
  }
  // 資格ラベル・説明は大衆向け中立が標準。はるま固有の表記ははるまプロフィール使用時だけ表示
  function qualLabel(q) {
    var pr = activeProfile();
    return pr && pr.kind === "haruma" && q.harumaLabel ? q.harumaLabel : q.label;
  }
  function qualDesc(q) {
    var pr = activeProfile();
    return pr && pr.kind === "haruma" && q.harumaDesc ? q.harumaDesc : q.desc;
  }
  function seedProfiles() {
    return [
      { id: "public", name: "標準（大衆向け）", kind: "public",
        prefs: defaultPrefs(), qualStatus: defaultQualStatus("public"), toeicScore: 600, favorites: [],
        compareIds: [], checklists: {}, savedConditions: [],
        mode: "condition", qualId: "tocfl", qualApplyConditions: false },
      { id: "haruma", name: "はるま", kind: "haruma",
        prefs: Object.assign(defaultPrefs(), clone(L.HARUMA_PRESET)),
        qualStatus: defaultQualStatus("haruma"), toeicScore: 600, favorites: [],
        compareIds: [], checklists: {}, savedConditions: [],
        mode: "condition", qualId: "tocfl", qualApplyConditions: false },
    ];
  }
  function activeProfile() {
    return state.profiles.find(function (pr) { return pr.id === state.activeProfileId; }) || state.profiles[0];
  }
  function favoriteIds() {
    var pr = activeProfile();
    return pr ? pr.favorites : [];
  }
  function isFavorite(id) { return favoriteIds().indexOf(id) !== -1; }
  function compareIds() {
    var pr = activeProfile();
    return pr && Array.isArray(pr.compareIds) ? pr.compareIds : [];
  }
  function isCompare(id) { return compareIds().indexOf(id) !== -1; }
  function checklists() {
    var pr = activeProfile();
    return pr && pr.checklists ? pr.checklists : {};
  }

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }
  function uniq(arr) { return Array.from(new Set(arr)); }

  // ---------- 初期表示（出典・バージョン） ----------
  $("dataNotice").textContent = meta.notice29;
  $("sourceLine").textContent =
    "データ出典: " + meta.source + "／データバージョン " + meta.dataVersion +
    "／最終更新 " + meta.dataUpdatedAt + "／収録 " + companies.length + "社" +
    "／収録下限 平均年収" + L.COLLECTION_SALARY_MIN + "万円以上・初期表示" + L.INITIAL_SALARY_MIN + "万円以上";

  // ---------- フィルタUI構築 ----------
  function buildChecks(containerId, values, prefKey, onChange) {
    var box = $(containerId);
    box.innerHTML = values.map(function (v) {
      return '<label><input type="checkbox" value="' + esc(v) + '"> ' + esc(v) + "</label>";
    }).join("");
    box.addEventListener("change", function () {
      var values2 = Array.from(box.querySelectorAll("input:checked")).map(function (i) { return i.value; });
      if (onChange) onChange(values2);
      else { state.prefs[prefKey] = values2; save(); render(); }
    });
  }
  // 軸変更時: 新しい軸の中に無い選択中業種は自動で外し、通知する（結果0件で迷子にしない）。
  // 旧保存補完（業種のみ→軸を補う）は読み込み時（applyProfile）だけに限定し、ここでは適用しない。
  // 軸を全て外した操作では業種も解除され、軸が勝手に復活しない。
  buildChecks("jobAxisChecks", uniq(companies.flatMap(function (c) { return c.jobAxes; })), "jobAxes", function (axes) {
    var norm = L.resolveAxisChange(companies, axes, state.prefs.industries);
    state.prefs.jobAxes = norm.jobAxes;
    state.prefs.industries = norm.industries;
    state.industryExpanded = false;
    state.industryNotice = norm.removedIndustries.length
      ? "職種軸の変更に合わせて、対象外の業種「" + norm.removedIndustries.join("」「") + "」の選択を外しました。"
      : "";
    syncUI(); save(); render(); // チェックボックス表示と内部状態を同期させる
  });
  buildChecks("rankChecks", ["S", "A", "B", "C", "unrated"], "ranks");

  // ---------- 軸連動の業種チップ（v0.18.0） ----------
  var INDUSTRY_CHIP_LIMIT = 12; // 先に出す業種チップ数（残りは「もっと見る」）
  function renderIndustryChips() {
    var axes = state.prefs.jobAxes || [];
    var selected = state.prefs.industries || [];
    var entries = L.industriesForAxes(companies, axes);
    var hint = $("industryHint");
    if (!axes.length) {
      hint.textContent = "職種軸を選ぶと、その軸の中の業種がここに表示されます。業種は600社で216種類あるため、まず大枠の職種軸から絞り込む形にしています。";
    } else {
      hint.textContent = "選択中の職種軸の中の業種 " + entries.length + "種類。チップの社数は軸の中での収録社数です。" +
        "業種は複数選べて、業種同士はOR・職種軸とはANDで絞り込みます。" +
        (selected.length ? "現在 " + selected.length + "種類を選択中。" : "");
    }
    var visible = state.industryExpanded ? entries : entries.filter(function (e, i) {
      return i < INDUSTRY_CHIP_LIMIT || selected.indexOf(e.industry) !== -1;
    });
    $("industryChips").innerHTML = visible.map(function (e) {
      var on = selected.indexOf(e.industry) !== -1;
      return '<button type="button" class="industry-chip' + (on ? " active" : "") + '" data-industry="' +
        esc(e.industry) + '" aria-pressed="' + on + '">' + esc(e.industry) +
        ' <span class="industry-count">' + e.count + "社</span></button>";
    }).join("");
    var moreBtn = $("industryMoreBtn");
    moreBtn.hidden = entries.length <= INDUSTRY_CHIP_LIMIT;
    moreBtn.textContent = state.industryExpanded
      ? "業種を閉じる"
      : "もっと見る（残り" + (entries.length - visible.length) + "種類）";
    $("industryClearBtn").hidden = selected.length === 0;
    $("industryNotice").textContent = state.industryNotice;
  }
  $("industryChips").addEventListener("click", function (event) {
    var btn = event.target.closest("[data-industry]");
    if (!btn) return;
    var ind = btn.dataset.industry;
    var selected = (state.prefs.industries || []).slice();
    var i = selected.indexOf(ind);
    if (i === -1) selected.push(ind);
    else selected.splice(i, 1);
    state.prefs.industries = selected;
    state.industryNotice = "";
    renderIndustryChips(); save(); render();
  });
  $("industryMoreBtn").addEventListener("click", function () {
    state.industryExpanded = !state.industryExpanded;
    renderIndustryChips();
  });
  $("industryClearBtn").addEventListener("click", function () {
    state.prefs.industries = [];
    state.industryNotice = "";
    renderIndustryChips(); save(); render();
  });
  // ---------- 本社所在地フィルター（v0.19.0、開閉はv0.22.0で改善） ----------
  // 地域チップを選ぶとその地域の都道府県チップが開く（業種チップと同じ操作感）。
  // 選択中の都道府県がある地域は自動で開くが、地域チップをもう一度押せば閉じられる。
  // 閉じても選択は地域チップの「N県選択中」と下の選択中表示で常時見える。
  // 本社は勤務地・配属先とは限らない旨は index.html のヒントに明記。
  function regionOfPrefecture(pref) {
    var found = null;
    L.PREFECTURE_REGIONS.forEach(function (r) {
      if (r.prefectures.indexOf(pref) !== -1) found = r.region;
    });
    return found;
  }
  function resetHqRegionState() { state.hqOpenRegions = []; state.hqClosedRegions = []; }
  function openHqRegions(regions, selected) {
    return regions.filter(function (r) {
      if (state.hqClosedRegions.indexOf(r.region) !== -1) return false;
      return state.hqOpenRegions.indexOf(r.region) !== -1 ||
        r.prefectures.some(function (e) { return selected.indexOf(e.prefecture) !== -1; });
    }).map(function (r) { return r.region; });
  }
  function renderHqChips() {
    var selected = state.prefs.hqPrefectures || [];
    var regions = L.hqRegions(companies);
    var openRegions = openHqRegions(regions, selected);
    $("hqRegionChips").innerHTML = regions.map(function (r) {
      var on = openRegions.indexOf(r.region) !== -1;
      var selCount = r.prefectures.filter(function (e) { return selected.indexOf(e.prefecture) !== -1; }).length;
      return '<button type="button" class="industry-chip' + (on ? " active" : "") + '" data-hq-region="' +
        esc(r.region) + '" aria-pressed="' + on + '" aria-expanded="' + on + '">' + esc(r.region) +
        ' <span class="industry-count">' + r.count + "社" + (selCount ? "・" + selCount + "県選択中" : "") + "</span></button>";
    }).join("");
    var prefEntries = [];
    regions.forEach(function (r) {
      if (openRegions.indexOf(r.region) === -1) return;
      r.prefectures.forEach(function (e) { prefEntries.push(e); });
    });
    $("hqPrefectureChips").innerHTML = prefEntries.map(function (e) {
      var on = selected.indexOf(e.prefecture) !== -1;
      return '<button type="button" class="industry-chip' + (on ? " active" : "") + '" data-hq-prefecture="' +
        esc(e.prefecture) + '" aria-pressed="' + on + '">' + esc(e.prefecture) +
        ' <span class="industry-count">' + e.count + "社</span></button>";
    }).join("");
    $("hqClearBtn").hidden = selected.length === 0;
    $("hqNotice").textContent = selected.length
      ? "本社所在地: " + selected.join("・") + " を選択中（本社は勤務地・配属先とは限りません）。"
      : "";
  }
  $("hqRegionChips").addEventListener("click", function (event) {
    var btn = event.target.closest("[data-hq-region]");
    if (!btn) return;
    var region = btn.dataset.hqRegion;
    var regions = L.hqRegions(companies);
    var isOpen = openHqRegions(regions, state.prefs.hqPrefectures || []).indexOf(region) !== -1;
    if (isOpen) {
      // 選択中でも閉じられる（選択自体は解除しない）
      state.hqOpenRegions = state.hqOpenRegions.filter(function (r) { return r !== region; });
      if (state.hqClosedRegions.indexOf(region) === -1) state.hqClosedRegions.push(region);
    } else {
      state.hqClosedRegions = state.hqClosedRegions.filter(function (r) { return r !== region; });
      if (state.hqOpenRegions.indexOf(region) === -1) state.hqOpenRegions.push(region);
    }
    renderHqChips();
  });
  $("hqPrefectureChips").addEventListener("click", function (event) {
    var btn = event.target.closest("[data-hq-prefecture]");
    if (!btn) return;
    var pref = btn.dataset.hqPrefecture;
    var selected = (state.prefs.hqPrefectures || []).slice();
    var i = selected.indexOf(pref);
    if (i === -1) {
      selected.push(pref);
      // 新しく選んだ都道府県の地域は開いて見せる
      var region = regionOfPrefecture(pref);
      state.hqClosedRegions = state.hqClosedRegions.filter(function (r) { return r !== region; });
    } else selected.splice(i, 1);
    state.prefs.hqPrefectures = selected;
    renderHqChips(); save(); render();
  });
  $("hqClearBtn").addEventListener("click", function () {
    state.prefs.hqPrefectures = [];
    renderHqChips(); save(); render();
  });
  Array.from($("rankChecks").querySelectorAll("label")).forEach(function (label) {
    if (label.textContent.trim() === "unrated") label.lastChild.textContent = " 未評価（広域パイロット）";
  });

  function bindSelect(id, key, parse) {
    $(id).addEventListener("change", function () {
      state.prefs[key] = parse ? parse(this.value) : this.value;
      save(); render();
    });
  }
  bindSelect("transferPref", "transferPref");
  bindSelect("englishPref", "englishPref");
  bindSelect("discretionPref", "discretionPref");
  bindSelect("sortBy", "sortBy");
  bindSelect("overtimeMax", "overtimeMax", function (v) { return v === "" ? null : Number(v); });
  bindSelect("salaryMin", "salaryMin", function (v) { return v === "" ? null : Number(v); });
  bindSelect("tenureMin", "tenureMin", function (v) { return v === "" ? null : Number(v); });
  bindSelect("employeesMin", "employeesMin", function (v) { return v === "" ? null : Number(v); });
  // キーワード検索は条件フィルターと結果一覧の両方から使える（同じ検索語を共有し、他条件とAND）
  $("keyword").addEventListener("input", function () {
    state.prefs.keyword = this.value;
    $("resultsKeyword").value = this.value;
    save(); render();
  });
  $("resultsKeyword").addEventListener("input", function () {
    state.prefs.keyword = this.value;
    $("keyword").value = this.value;
    save(); render();
  });
  $("clearKeywordBtn").addEventListener("click", function () {
    state.prefs.keyword = "";
    $("keyword").value = ""; $("resultsKeyword").value = "";
    save(); render();
  });
  $("includeUnknown").addEventListener("change", function () { state.prefs.includeUnknown = this.checked; save(); render(); });

  $("presetBtn").addEventListener("click", function () { // はるまプロフィール使用中だけ表示・適用（標準を上書きしない）
    if (!activeProfile() || activeProfile().kind !== "haruma") return;
    // プリセット定義は logic.js の HARUMA_PRESET が正（テストと共用）
    state.prefs = Object.assign(defaultPrefs(), JSON.parse(JSON.stringify(L.HARUMA_PRESET)));
    state.industryExpanded = false; state.industryNotice = ""; resetHqRegionState();
    syncUI(); save(); render();
  });
  $("resetBtn").addEventListener("click", function () {
    state.prefs = defaultPrefs();
    state.industryExpanded = false; state.industryNotice = ""; resetHqRegionState();
    syncUI(); save(); render();
  });

  // ---------- 資格UI構築 ----------
  function renderQualList() {
    $("qualList").innerHTML = qualifications.map(function (q) {
      var status = state.qualStatus[q.id];
      var badgeClass = status === "取得予定" ? " planned" : status === QUAL_STATUS_UNSET ? " unset" : "";
      return '<button type="button" class="qual-btn' + (state.qualId === q.id ? " active" : "") + '" data-qual="' + q.id + '">' +
        '<span class="q-label">' + esc(qualLabel(q)) +
        '<span class="status-badge' + badgeClass + '">' + esc(status) + "</span></span>" +
        '<span class="q-meta">' + esc(qualDesc(q)) + "</span></button>";
    }).join("");
    Array.from($("qualList").querySelectorAll(".qual-btn")).forEach(function (btn) {
      btn.addEventListener("click", function () {
        if (state.qualId === btn.dataset.qual) {
          // 同じ資格をもう一度押すと 未保有／未指定→保有→取得予定→未保有／未指定 と切り替え
          var cur = state.qualStatus[state.qualId];
          state.qualStatus[state.qualId] = cur === QUAL_STATUS_UNSET ? "保有" : cur === "保有" ? "取得予定" : QUAL_STATUS_UNSET;
        } else {
          state.qualId = btn.dataset.qual;
        }
        save(); renderQualList(); render();
      });
    });
    $("toeicBox").hidden = state.qualId !== "toeic";
  }
  $("toeicScore").addEventListener("input", function () {
    state.toeicScore = Number(this.value);
    $("toeicValue").textContent = this.value;
    save(); render();
  });
  $("qualApplyConditions").addEventListener("change", function () {
    state.qualApplyConditions = this.checked; save(); render();
  });

  // ---------- モード切替 ----------
  function setMode(mode) {
    state.mode = mode;
    [["tabCondition", "condition"], ["tabQualification", "qualification"]].forEach(function (pair) {
      var tab = $(pair[0]);
      var selected = mode === pair[1];
      tab.classList.toggle("active", selected);
      tab.setAttribute("aria-selected", selected ? "true" : "false");
      tab.tabIndex = selected ? 0 : -1; // roving tabindex（タブパターン）
    });
    $("conditionPanel").hidden = mode !== "condition";
    $("qualificationPanel").hidden = mode !== "qualification";
    var saved = save(); render();
    return saved;
  }
  $("tabCondition").addEventListener("click", function () { setMode("condition"); });
  $("tabQualification").addEventListener("click", function () { setMode("qualification"); });
  // タブのキーボード操作: 左右/Home/Endで移動して選択する（WAI-ARIAタブパターン）
  document.querySelector(".mode-tabs").addEventListener("keydown", function (event) {
    var tabs = [$("tabCondition"), $("tabQualification")];
    var i = tabs.indexOf(document.activeElement);
    if (i === -1) return;
    var next = null;
    if (event.key === "ArrowRight") next = tabs[(i + 1) % tabs.length];
    else if (event.key === "ArrowLeft") next = tabs[(i + tabs.length - 1) % tabs.length];
    else if (event.key === "Home") next = tabs[0];
    else if (event.key === "End") next = tabs[tabs.length - 1];
    if (!next) return;
    event.preventDefault();
    setMode(next.id === "tabCondition" ? "condition" : "qualification");
    next.focus();
  });

  // ---------- 保存・復元（プロフィール単位、ブラウザ内のみ） ----------
  function syncStateToProfile() {
    var pr = activeProfile();
    if (!pr) return;
    pr.prefs = clone(state.prefs);
    pr.qualStatus = clone(state.qualStatus);
    pr.toeicScore = state.toeicScore;
    pr.mode = state.mode;
    pr.qualId = state.qualId;
    pr.qualApplyConditions = state.qualApplyConditions;
  }
  function stripLegacyLocationPrefs(prefs) {
    // v0.20.2: 勤務地の希望は本社所在地に一本化。旧保存値が残っていても無視し、
    // 保存し直すと消える（エラーにしない）。
    if (prefs) { delete prefs.locationPrefectures; delete prefs.locationPref; }
    return prefs;
  }
  function applyProfile(pr) {
    state.activeProfileId = pr.id;
    state.prefs = Object.assign(defaultPrefs(), clone(pr.prefs || {}));
    var norm = L.normalizeIndustrySelection(companies, state.prefs.jobAxes, state.prefs.industries);
    state.prefs.jobAxes = norm.jobAxes;
    state.prefs.industries = norm.industries;
    state.industryExpanded = false;
    state.industryNotice = norm.removedIndustries.length
      ? "保存されていた業種「" + norm.removedIndustries.join("」「") + "」は選択中の職種軸の対象外のため、選択を外しました。"
      : norm.addedAxes.length
        ? "保存されていた業種の条件を引き継ぐため、職種軸「" + norm.addedAxes.join("」「") + "」を選択状態にしました。"
        : "";
    state.prefs.hqPrefectures = L.normalizeHqSelection(state.prefs.hqPrefectures);
    stripLegacyLocationPrefs(state.prefs);
    state.prefs.sortBy = L.normalizeSortBy(state.prefs.sortBy);
    pr.compareIds = L.normalizeCompareIds(companies, pr.compareIds);
    pr.checklists = L.normalizeChecklists(companies, pr.checklists);
    pr.savedConditions = L.normalizeSavedConditions(companies, pr.savedConditions, qualIds());
    resetHqRegionState();
   
    state.qualStatus = Object.assign(defaultQualStatus(pr.kind), clone(pr.qualStatus || {}));
    state.toeicScore = pr.toeicScore || 600;
    // モード情報（v0.22.0）: プロフィールに保存されていれば復元する。
    // 旧保存値（項目なし）では現在のモードを保つ（全体保存の mode 等を壊さない）。
    if (pr.mode === "condition" || pr.mode === "qualification") state.mode = pr.mode;
    if (pr.qualId && qualifications.some(function (q) { return q.id === pr.qualId; })) {
      state.qualId = pr.qualId;
    }
    if (typeof pr.qualApplyConditions === "boolean") {
      state.qualApplyConditions = pr.qualApplyConditions;
    }
  }
  // 保存失敗（容量超過等）は握り潰さず、画面下部の警告で知らせる（v0.32.1）。
  // 変更自体は現在の画面のメモリ上には残るが、再読み込み・終了で失われるため明示する。
  // 警告を閉じた後は、次に保存が成功するまで繰り返し出さない（キーワード入力等で連発しない）。
  var saveWarningDismissed = false;
  function showSaveWarning(error) {
    if (saveWarningDismissed) return;
    var quota = error && (error.name === "QuotaExceededError" || error.code === 22 ||
      error.name === "NS_ERROR_DOM_QUOTA_REACHED");
    $("saveWarningText").textContent = quota
      ? "保存できませんでした。ブラウザの保存容量が不足している可能性があります。" +
        "お気に入り・プロフィール・保存した条件などの変更は現在の画面には残っていますが、" +
        "再読み込みしたり画面を閉じたりすると失われます。" +
        "不要なプロフィールや保存した条件を削除するか、プロフィールを書き出してからブラウザの保存データを整理してください。"
      : "ブラウザに保存できませんでした（保存が無効化されている可能性があります）。" +
        "お気に入り・プロフィール・保存した条件などの変更は現在の画面には残っていますが、" +
        "再読み込みしたり画面を閉じたりすると失われます。";
    $("saveWarning").hidden = false;
  }
  function hideSaveWarning() {
    saveWarningDismissed = false;
    $("saveWarning").hidden = true;
  }
  $("saveWarningClose").addEventListener("click", function () {
    saveWarningDismissed = true;
    $("saveWarning").hidden = true;
  });
  function save() {
    syncStateToProfile();
    try {
      localStorage.setItem(PROFILE_KEY, JSON.stringify({
        activeProfileId: state.activeProfileId,
        mode: state.mode, qualId: state.qualId, qualApplyConditions: state.qualApplyConditions,
        profiles: state.profiles,
      }));
      hideSaveWarning();
      return true;
    } catch (e) {
      showSaveWarning(e);
      return false;
    }
  }
  function restore() {
    state.profiles = seedProfiles();
    try {
      var raw = localStorage.getItem(PROFILE_KEY);
      if (raw) {
        var saved = JSON.parse(raw);
        if (Array.isArray(saved.profiles) && saved.profiles.length) {
          // 標準・はるまプロフィールは常に存在させる（削除不可）
          var seeds = seedProfiles();
          seeds.forEach(function (seed) {
            if (!saved.profiles.some(function (pr) { return pr.id === seed.id; })) saved.profiles.unshift(seed);
          });
          state.profiles = saved.profiles.map(function (pr) {
            var kind = pr.kind || "custom";
            var qualStatus = Object.assign(defaultQualStatus(kind), pr.qualStatus || {});
            // v0.17.0の標準プロフィールに残った旧初期値（はるまの保有状態）は中立へ戻す
            if (kind === "public" && isLegacyHarumaQualStatus(pr.qualStatus)) {
              qualStatus = defaultQualStatus("public");
            }
            return {
              id: String(pr.id), name: String(pr.name || "プロフィール"),
              kind: kind,
              prefs: stripLegacyLocationPrefs(Object.assign(defaultPrefs(), pr.prefs || {})),
              qualStatus: qualStatus,
              toeicScore: pr.toeicScore || 600,
              favorites: Array.isArray(pr.favorites) ? pr.favorites.filter(function (id) {
                return companies.some(function (c) { return c.id === id; });
              }) : [],
              compareIds: L.normalizeCompareIds(companies, pr.compareIds),
              checklists: L.normalizeChecklists(companies, pr.checklists),
              savedConditions: L.normalizeSavedConditions(companies, pr.savedConditions, qualIds()),
              mode: pr.mode, qualId: pr.qualId,
              qualApplyConditions: pr.qualApplyConditions,
            };
          });
        }
        if (saved.mode) state.mode = saved.mode;
        if (saved.qualId) state.qualId = saved.qualId;
        state.qualApplyConditions = !!saved.qualApplyConditions;
        var act = state.profiles.find(function (pr) { return pr.id === saved.activeProfileId; });
        applyProfile(act || state.profiles[0]);
        return;
      }
      // 旧キーからの移行: これまでの設定を1プロフィールとして引き継ぐ
      var oldRaw = localStorage.getItem(STORAGE_KEY);
      if (oldRaw) {
        var old = JSON.parse(oldRaw);
        var migrated = {
          id: "migrated", name: "これまでの設定", kind: "custom",
          prefs: stripLegacyLocationPrefs(Object.assign(defaultPrefs(), old.prefs || {})),
          qualStatus: Object.assign(defaultQualStatus("custom"), old.qualStatus || {}),
          toeicScore: old.toeicScore || 600, favorites: [], compareIds: [], checklists: {}, savedConditions: [],
          mode: old.mode, qualId: old.qualId, qualApplyConditions: !!old.qualApplyConditions,
        };
        state.profiles.push(migrated);
        if (old.mode) state.mode = old.mode;
        if (old.qualId) state.qualId = old.qualId;
        state.qualApplyConditions = !!old.qualApplyConditions;
        applyProfile(migrated);
        save();
        return;
      }
    } catch (e) { /* 壊れた保存値は無視して初期値で起動 */ }
    applyProfile(state.profiles[0]); // 大衆向け標準が初期表示
  }
  function syncUI() {
    var p = state.prefs;
    $("keyword").value = p.keyword || "";
    $("resultsKeyword").value = p.keyword || "";
    [["jobAxisChecks", p.jobAxes], ["rankChecks", p.ranks]].forEach(function (pair) {
      Array.from($(pair[0]).querySelectorAll("input")).forEach(function (i) { i.checked = pair[1].indexOf(i.value) !== -1; });
    });
    $("transferPref").value = p.transferPref;
    $("englishPref").value = p.englishPref;
    $("discretionPref").value = p.discretionPref;
    $("sortBy").value = p.sortBy;
    $("overtimeMax").value = p.overtimeMax == null ? "" : String(p.overtimeMax);
    $("salaryMin").value = p.salaryMin == null ? "" : String(p.salaryMin);
    $("tenureMin").value = p.tenureMin == null ? "" : String(p.tenureMin);
    $("employeesMin").value = p.employeesMin == null ? "" : String(p.employeesMin);
    $("includeUnknown").checked = !!p.includeUnknown;
    $("toeicScore").value = state.toeicScore;
    $("toeicValue").textContent = state.toeicScore;
    $("qualApplyConditions").checked = state.qualApplyConditions;
    renderIndustryChips();
    renderHqChips();
  }

  // ---------- カード描画 ----------
  var STATUS_MARK = { pass: ["◎", "st-pass"], partial: ["△", "st-partial"], fail: ["×", "st-fail"], unknown: ["？", "st-unknown"] };

  // 業績サマリー（フェーズ2）: 妥当性チェックを通った企業だけ js/financials.js に入る。
  // 値は百万円単位。売上ラベルは会社ごとに異なるため、そのまま表示して単純比較しない。
  function formatMillionYen(v) {
    if (v == null) return "未確認";
    if (Math.abs(v) >= 100000) return (v / 100000).toLocaleString(undefined, { maximumFractionDigits: 2 }) + "兆円";
    if (Math.abs(v) >= 100) return (v / 100).toLocaleString(undefined, { maximumFractionDigits: 1 }) + "億円";
    return v.toLocaleString() + "百万円";
  }
  function financialSummaryHTML(c) {
    var fin = c.financials;
    if (!fin) return "未確認（業績データは段階的に整備中です）";
    var rows = fin.periods.map(function (p) {
      return esc(p.label) + " " + esc(fin.salesLabel) + " " + formatMillionYen(p.sales) +
        (p.operatingProfit == null ? "" : "／営業利益 " + formatMillionYen(p.operatingProfit)) +
        (p.operatingMargin == null ? "" : "／営業利益率 " + p.operatingMargin + "%");
    }).join("、");
    var rel = L.financialRelativePosition(companies, c);
    var relText = rel
      ? "／同業種・同ラベル・同連結／単体で業績データのある収録企業" + rel.total +
        "社中、決算期は会社ごとに異なる直近期同士で" + esc(rel.salesLabel) + "は" + rel.rank +
        "位（収録企業内の相対位置で、市場シェアではありません）"
      : "";
    return (fin.basis ? esc(fin.basis) + "／" : "") + rows + relText +
      (fin.sourceNote ? "（" + esc(fin.sourceNote) + "）" : "") +
      (fin.checkedAt ? "／確認日 " + esc(fin.checkedAt) : "");
  }

  // 深掘り情報（フェーズ3）: 優先対象のみ。離職率・定着率は定義・対象・期間・出典を
  // 必ず併記し、順位付けや単純比較には使わない。採用実績校は公式公開分のみで
  // 学歴フィルターには使わない。それ以外の企業はお気に入り遅延深掘りの対象。
  function sourceLinkHTML(url, label) {
    return url ? ' <a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' +
      esc(label || "公式出典") + "</a>" : "";
  }
  function deepDiveHTML(c) {
    var dd = c.deepDive;
    var head = '<section class="panel deep-dive"><h3>深掘り情報（優先対象のみ）</h3>';
    if (!dd) {
      return head + '<p class="hint">この企業はまだ深掘り対象に入っていません。' +
        "離職率・定着率、過去有報の特質メモ、採用実績校（公式公開分）、編集分析は、" +
        "お気に入りに登録して個人用ツールへ送り、深掘りを依頼した企業だけに" +
        "出典・確認日付きで後から反映されます（お気に入り登録の瞬間に自動で深掘りされるわけではありません）。</p></section>";
    }
    var ret = dd.retention;
    var retHTML = ret.status === "confirmed"
      ? esc((ret.label || "離職率・定着率") + " " + ret.value) +
        (ret.definition ? "／定義: " + esc(ret.definition) : "") +
        (ret.scope ? "／対象: " + esc(ret.scope) : "") +
        (ret.period ? "／期間: " + esc(ret.period) : "") +
        sourceLinkHTML(ret.sourceUrl) +
        '<br><span class="compare-note">定義・対象が会社ごとに異なるため、会社間の順位付けや単純比較には使っていません。</span>'
      : "未確認（公式開示で定義・対象・期間まで確認できる離職率・定着率は確認できませんでした）" +
        (ret.note ? "／" + esc(ret.note) : "") + sourceLinkHTML(ret.sourceUrl);
    var sch = dd.schools;
    var schHTML = sch.status === "confirmed"
      ? esc(sch.schools.join("、")) +
        (sch.scope ? "（" + esc(sch.scope) + "）" : "") + sourceLinkHTML(sch.sourceUrl, "公式採用ページ") +
        '<br><span class="compare-note">公式に公開されている採用実績校のみを事実として表示しています。学歴フィルター（絞り込み条件）には使っていません。</span>'
      : "未確認（公式採用ページで採用実績校の公開を確認できませんでした）" +
        (sch.note ? "／" + esc(sch.note) : "") + sourceLinkHTML(sch.sourceUrl, "公式採用ページ");
    var notesHTML = dd.reportNotes.length
      ? dd.reportNotes.map(function (n) {
          return esc(n.text) + sourceLinkHTML(n.sourceUrl);
        }).join("<br>")
      : "未確認（特記すべき開示事実を確認できませんでした）";
    var anaHTML = dd.analysis.text
      ? esc(dd.analysis.text) + dd.analysis.sourceUrls.map(function (u) {
          return sourceLinkHTML(u);
        }).join("")
      : "未確認";
    return head +
      '<dl class="detail-grid">' +
      "<dt>離職率・定着率</dt><dd>" + retHTML + "</dd>" +
      "<dt>過去有報の特質メモ</dt><dd>" + notesHTML + "</dd>" +
      "<dt>採用実績校（公式公開分）</dt><dd>" + schHTML + "</dd>" +
      "<dt>編集分析</dt><dd>" + anaHTML + "</dd>" +
      "</dl>" +
      '<p class="hint">確認日 ' + esc(dd.checkedAt || "未確認") +
      "。深掘り情報は優先対象（深掘り13社＋優先275社拡大第1・2弾48社の61社など）にのみ入れており、それ以外の企業は" +
      "お気に入り遅延深掘り（依頼した企業だけに後から反映）の対象です。" +
      "合否・適性を断定するものではありません。</p></section>";
  }

  function detailGrid(c) {
    var salary = c.salary == null ? "未確認" : "全社員平均 " + c.salary.toLocaleString() + "万円";
    var overtime = c.overtime == null ? "未確認" : "月平均 " + c.overtime + "時間";
    var r29 = c.recruit29 || {};
    var r29Text = r29.status || "未確認";
    if (r29.deadline) r29Text += "／締切 " + r29.deadline;
    if (r29.englishRequirement) r29Text += "／英語要件 " + r29.englishRequirement;
    if (r29.locationCourse) r29Text += "／勤務地コース " + r29.locationCourse;
    var metricsText = "従業員 " + (c.employees == null ? "未確認" : c.employees.toLocaleString() + "人") +
      "／平均年齢 " + (c.avgAge == null ? "未確認" : c.avgAge + "歳") +
      "／平均勤続 " + (c.avgTenureYears == null ? "未確認" : c.avgTenureYears + "年") +
      "（平均年収と同じ対象）";
    var deadlines = L.normalizeDeadlines(c);
    var recruitInfo = c.recruitInfo || null;
    var deadlineHTML = deadlines.length ? deadlines.map(function (d) {
        var st = L.deadlineStatus(d, todayString());
        var label = st.state === "ended" ? "終了" : st.state === "today" ? "本日締切" : "あと" + st.daysLeft + "日";
        var text = d.type + " " + d.date + "（" + label + (st.stale ? "・要再確認" : "") + "）" +
          (d.target ? "／" + d.target : "") + (d.confirmedAt ? "／確認日 " + d.confirmedAt : "");
        return esc(text) + (d.sourceUrl
          ? ' <a href="' + esc(d.sourceUrl) + '" target="_blank" rel="noopener noreferrer">公式出典</a>' : "");
      }).join("、")
      : esc(recruitInfo && recruitInfo.status
          ? recruitInfo.status + "（確認日 " + (recruitInfo.confirmedAt || "未確認") + "）"
          : "未確認（公式採用ページで確認してください）") +
        (recruitInfo && recruitInfo.recruitPageUrl
          ? ' <a href="' + esc(recruitInfo.recruitPageUrl) + '" target="_blank" rel="noopener noreferrer">公式採用ページ</a>' : "");
    var financialHTML = financialSummaryHTML(c);
    var hqRow = c.hq ? "<dt>本社</dt><dd>" + esc(c.hq) + (c.listed ? "／" + esc(c.listed) : "") + "</dd>" : "";
    return '<dl class="detail-grid">' + hqRow +
      "<dt>勤務地</dt><dd>" + esc(c.locationLabel) + "</dd>" +
      "<dt>転勤・海外</dt><dd>" + esc(c.transferLabel) + "</dd>" +
      "<dt>残業</dt><dd>" + esc(overtime) + "（" + esc(c.overtimeNote) + "）</dd>" +
      "<dt>平均年収</dt><dd>" + esc(salary) + "（" + esc(c.salaryNote) + "）</dd>" +
      "<dt>英語</dt><dd>" + esc(c.englishLabel) + "</dd>" +
      "<dt>裁量・成長</dt><dd>" + esc(c.discretion.note) + "</dd>" +
      "<dt>従業員・年齢・勤続</dt><dd>" + esc(metricsText) + "</dd>" +
      "<dt>29卒要項</dt><dd>" + esc(r29Text) + "</dd>" +
      "<dt>締切（本選考・インターン・イベント等）</dt><dd>" + deadlineHTML + "</dd>" +
      "<dt>業績推移</dt><dd>" + financialHTML + "</dd>" +
      "</dl>";
  }

  // データ鮮度（v0.22.0）: 確認日から90日を超えたら「要再確認」バッジ。
  // 情報が古い可能性の目安で、自動更新はしない。確認日自体も併記する。
  function staleBadgeHTML(c) {
    var info = L.freshnessInfo(c.checkedAt, todayString());
    return info.stale
      ? ' <span class="stale-badge" title="確認日から' + info.days + '日経過しています。情報が古い可能性があります（自動更新はしません）">' +
        "要再確認（確認日から" + info.days + "日）</span>"
      : "";
  }
  function cardHTML(c, extraHTML, options) {
    options = options || {};
    var sourceUrls = (c.sourceUrls && c.sourceUrls.length)
      ? "<br>出典URL: " + c.sourceUrls.map(function (u) {
          return /^https?:\/\//.test(u) ? '<a href="' + esc(u) + '" target="_blank" rel="noopener noreferrer">' + esc(u) + "</a>" : esc(u);
        }).join(" / ")
      : "";
    var official = c.officialUrl && /^https?:\/\//.test(c.officialUrl)
      ? '<br>公式サイト: <a href="' + esc(c.officialUrl) + '" target="_blank" rel="noopener noreferrer">' + esc(c.officialUrl) + "</a>"
      : "";
    var sourceText = c.checkedAt
      ? "公式情報（確認日 " + esc(c.checkedAt) + "）" + staleBadgeHTML(c)
      : esc(meta.source) + "（確認日 " + esc(meta.confirmedAt) + "）" +
        staleBadgeHTML({ checkedAt: meta.confirmedAt });
    return '<article class="card">' +
      '<div class="card-head"><h3>' + esc(c.name) + '</h3><span class="rank-badge">' + esc(c.rank || "未評価") + "</span></div>" +
      '<label class="export-check"><input type="checkbox" class="export-select" value="' + esc(c.id) + '"' +
        (state.selectedIds.has(c.id) ? " checked" : "") + "> 個人用ツールへ送る候補に選ぶ</label>" +
      '<div class="card-actions">' +
        '<button type="button" class="fav-btn' + (isFavorite(c.id) ? " active" : "") + '" data-fav="' + esc(c.id) + '" aria-pressed="' + isFavorite(c.id) + '">' +
          (isFavorite(c.id) ? "★ お気に入り済み" : "☆ お気に入り") + "</button>" +
        '<button type="button" class="fav-btn compare-btn' + (isCompare(c.id) ? " active" : "") + '" data-compare="' + esc(c.id) + '" aria-pressed="' + isCompare(c.id) + '">' +
          (isCompare(c.id) ? "比較中（外す）" : "比較に追加") + "</button>" +
        (options.hideDetailLink ? "" : '<a class="detail-link" href="#view/company/' + encodeURIComponent(c.id) + '">詳細を見る</a>') +
      "</div>" +
      '<div class="meta-line">' + esc(c.industry) + "</div>" +
      '<div class="chips">' + c.jobAxes.map(function (a) { return '<span class="chip">' + esc(a) + "</span>"; }).join("") + "</div>" +
      extraHTML +
      "<p>" + esc(c.note) + "</p>" +
      detailGrid(c) +
      '<div class="unconfirmed">未確認項目: ' + esc(c.unconfirmed.join("、") || "なし") + "</div>" +
      '<div class="source">出典: ' + sourceText + official + sourceUrls + "</div>" +
      "</article>";
  }

  // ---------- 結果一覧の描画上限（v0.33.0） ----------
  // まず100件だけ描画し「もっと見る」で100件ずつ追加する。フィルター・並び替え・
  // プロフィール・モード・資格選択が変わったら100件へリセットする。
  // お気に入り・比較・書き出し選択・企業詳細への移動では結果の集合が変わらないため
  // 署名に含めず、表示件数を維持する（150件目のお気に入り操作で一覧が縮まない）。
  // 書き出し対象（state.visibleIds）は描画上限とは別に、条件に合う全件のまま。
  function currentResultsSignature() {
    return L.resultsViewSignature([
      state.activeProfileId, state.mode, state.prefs,
      state.qualId, state.qualStatus, state.toeicScore, state.qualApplyConditions,
    ]);
  }
  function prepareResultsPage(results) {
    var signature = currentResultsSignature();
    if (L.shouldResetResultsView(state.resultsSignature, signature)) {
      state.resultsVisibleCount = L.RESULTS_PAGE_SIZE;
      state.resultsSignature = signature;
    }
    var page = L.paginateResults(results, state.resultsVisibleCount);
    state.resultsVisibleCount = page.shown > 0 ? page.shown : L.RESULTS_PAGE_SIZE;
    return page;
  }
  function renderResultsMore(page) {
    var box = $("resultsMore");
    if (!box) return;
    box.hidden = page.total <= L.RESULTS_PAGE_SIZE;
    $("resultsMoreStatus").textContent = page.hasMore
      ? "全" + page.total + "社中" + page.shown + "社を表示中です（残り" + page.remaining + "社）。"
      : "全" + page.total + "社を表示中です。";
    var btn = $("resultsMoreBtn");
    btn.hidden = !page.hasMore;
    btn.textContent = "もっと見る（次の" + Math.min(L.RESULTS_PAGE_SIZE, page.remaining) + "社を表示）";
  }
  $("resultsMoreBtn").addEventListener("click", function () {
    state.resultsVisibleCount = L.nextResultsVisibleCount(
      state.resultsVisibleCount, state.visibleIds.length);
    render();
    // 最後まで表示してボタンが消えたら、件数表示へフォーカスを移す
    if ($("resultsMoreBtn").hidden) $("resultsMoreStatus").focus();
  });

  function renderCondition() {
    // マッチ度同点時は情報カバー率順（logic.js 側でテスト済み）
    var results = L.sortConditionResults(L.filterCompanies(companies, state.prefs), state.prefs.sortBy);
    $("resultsTitle").textContent = "条件に合う企業";
    var hiddenByInitial = L.countBelowSalary(companies, L.INITIAL_SALARY_MIN);
    var salaryNoteText = state.prefs.salaryMin === L.INITIAL_SALARY_MIN
      ? "初期表示は平均年収" + L.INITIAL_SALARY_MIN + "万円以上で、" + L.INITIAL_SALARY_MIN + "万円未満の" + hiddenByInitial +
        "社は非表示です（下限を" + L.COLLECTION_SALARY_MIN + "万円まで下げると表示できます）。"
      : "平均年収の下限は" + (state.prefs.salaryMin == null ? "指定なし" : state.prefs.salaryMin + "万円") + "です。";
    var page = prepareResultsPage(results);
    $("resultsSummary").textContent = "収録" + companies.length + "社中、条件に合う" + results.length +
      "社（うち" + page.shown + "社を表示中）。" + salaryNoteText +
      "マッチ度は確認できた条件の中での一致率、情報カバー率は指定条件のうち確認できた割合です。" +
      (page.hasMore ? "残りは一覧下部の「もっと見る」で表示できます。" : "");
    $("qualCaution").hidden = true;
    state.visibleIds = results.map(function (r) { return r.company.id; });
    $("cards").innerHTML = page.items.map(function (r) {
      var ev = r.evaluation;
      var matchHTML = ev.checks.length === 0
        ? '<div class="match-bar-wrap">条件未指定（全社表示中）。左の条件を設定するとマッチ度を計算します。</div>'
        : '<div class="match-bar-wrap">条件マッチ度 <strong>' + (ev.matchRate == null ? "判定材料なし（全て未確認）" : ev.matchRate + "%") +
          "</strong>／情報カバー率 " + ev.coverage + "%" +
          (ev.matchRate == null ? "" : '<div class="match-bar"><div style="width:' + ev.matchRate + '%"></div></div>') + "</div>" +
          '<ul class="checks-list">' + ev.checks.map(function (ch) {
            var m = STATUS_MARK[ch.status];
            return '<li><span class="st ' + m[1] + '">' + m[0] + " " + esc(ch.label) + "</span>" + esc(ch.detail) + "</li>";
          }).join("") + "</ul>";
      return cardHTML(r.company, matchHTML);
    }).join("");
    renderResultsMore(page);
    $("emptyMsg").hidden = results.length > 0;
    if (!results.length) {
      $("emptyMsg").textContent = state.prefs.keyword
        ? "キーワード「" + state.prefs.keyword + "」と現在の条件に合う企業がありません。検索語を短くするか、条件を緩めてみてください。"
        : "条件に合う企業がありません。条件を緩めるか、未確認項目の表示をONにしてみてください。";
    }
  }

  function renderQualification() {
    var qual = qualifications.find(function (q) { return q.id === state.qualId; });
    var results = L.qualificationPickup(companies, state.qualId, { toeicScore: state.toeicScore });
    if (state.qualApplyConditions) {
      var allowed = new Set(L.filterCompanies(companies, state.prefs).map(function (r) { return r.company.id; }));
      results = results.filter(function (r) { return allowed.has(r.company.id); });
    }
    var page = prepareResultsPage(results);
    if (qual.id === "toeic") {
      // TOEICは「活きそう」ではなく入口障壁・要確認の照合として表示する
      $("resultsTitle").textContent = "TOEIC想定スコア " + state.toeicScore + "点と英語基準の照合（" + state.qualStatus[qual.id] + "）";
      $("resultsSummary").textContent = "対象" + results.length + "社中" + page.shown + "社を表示中。「入口障壁が低い」は英語基準なし確認済み、" +
        "「要確認」は公式基準が未確認でスコア次第では不利になりうる企業です。公式の応募要件や合否の見通しではありません。" +
        "同じ資格ボタンをもう一度押すと「未保有／未指定→保有→取得予定」を切り替えられます。";
    } else {
      $("resultsTitle").textContent = qualLabel(qual) + "（" + state.qualStatus[qual.id] + "）が活きそうな企業";
      $("resultsSummary").textContent = results.length + "社をピックアップ（うち" + page.shown + "社を表示中）。" +
        "強さは「検証資料に直接言及／事業特性からの推定」の度合いであり、公式の応募要件や合否の見通しではありません。" +
        "同じ資格ボタンをもう一度押すと「未保有／未指定→保有→取得予定」を切り替えられます。";
    }
    var caution = $("qualCaution");
    caution.hidden = false;
    caution.textContent = "注意: " + qual.caution;
    state.visibleIds = results.map(function (r) { return r.company.id; });
    $("cards").innerHTML = page.items.map(function (r) {
      var extra = '<div><span class="strength">' + esc(r.label || L.STRENGTH_LABEL[r.strength]) + '</span> ' +
        '<span class="evidence-badge' + (r.evidence === "inference" ? " inference" : "") + '">' + esc(L.EVIDENCE_LABEL[r.evidence]) + "</span></div>" +
        '<div class="reason">' + esc(r.reason) + "</div>";
      return cardHTML(r.company, extra);
    }).join("");
    renderResultsMore(page);
    $("emptyMsg").hidden = results.length > 0;
    if (!results.length) {
      $("emptyMsg").textContent = state.qualApplyConditions && state.prefs.keyword
        ? "キーワード「" + state.prefs.keyword + "」と現在の条件に合う企業がありません。検索語を短くするか、条件を緩めてみてください。"
        : "条件に合う企業がありません。条件を緩めるか、未確認項目の表示をONにしてみてください。";
    }
  }

  function render() {
    if (state.mode === "qualification") renderQualification();
    else renderCondition();
    $("filterCount").textContent = "現在の条件で " + state.visibleIds.length + "社が対象になります。" +
      (state.visibleIds.length > L.RESULTS_PAGE_SIZE
        ? "結果一覧ではまず" + L.RESULTS_PAGE_SIZE + "社を表示し、「もっと見る」で追加表示できます。"
        : "");
    renderSavedConditions();
    renderGuide();
    renderFavorites();
    renderCompare();
    renderDetail();
    renderProfileChrome();
    updateExportUI();
  }

  // ---------- 保存した条件（v0.21.0） ----------
  // 現在の条件一式に名前を付けて、プロフィールごとにブラウザ内のみ保存する。
  function savedConditions() {
    var pr = activeProfile();
    return pr && Array.isArray(pr.savedConditions) ? pr.savedConditions : [];
  }
  function currentConditionSnapshot() {
    return L.normalizeConditionSnapshot(companies, {
      prefs: clone(state.prefs), qualStatus: clone(state.qualStatus),
      toeicScore: state.toeicScore, mode: state.mode, qualId: state.qualId,
      qualApplyConditions: state.qualApplyConditions,
    }, qualIds());
  }
  function savedConditionSummary(entry) {
    var p = entry.prefs || {};
    var parts = [];
    if (p.keyword) parts.push("キーワード「" + p.keyword + "」");
    parts.push("年収" + (p.salaryMin == null ? "指定なし" : p.salaryMin + "万円以上"));
    if (p.jobAxes && p.jobAxes.length) parts.push(p.jobAxes.join("／"));
    if (p.industries && p.industries.length) parts.push("業種" + p.industries.length + "種類");
    if (p.hqPrefectures && p.hqPrefectures.length) parts.push("本社 " + p.hqPrefectures.join("・"));
    if (entry.mode === "qualification") parts.push("資格モード");
    return parts.join("／");
  }
  function renderSavedConditions() {
    var list = savedConditions();
    $("savedConditionList").innerHTML = list.length ? list.map(function (entry) {
      return '<div class="saved-condition-item"><div><strong>' + esc(entry.name) + "</strong>" +
        '<div class="meta-line">' + esc(savedConditionSummary(entry)) + "</div></div>" +
        '<div class="saved-condition-actions">' +
        '<button type="button" class="ghost-btn profile-btn" data-apply-saved="' + esc(entry.id) + '">この条件を使う</button>' +
        '<button type="button" class="ghost-btn profile-btn" data-delete-saved="' + esc(entry.id) + '">削除</button>' +
        "</div></div>";
    }).join("") : '<p class="hint">まだ保存した条件はありません。</p>';
  }
  $("saveConditionBtn").addEventListener("click", function () {
    var name = $("savedConditionName").value.trim().slice(0, 40);
    if (!name) { $("savedConditionMsg").textContent = "条件の名前を入力してください。"; return; }
    var entry = Object.assign(
      { id: "s-" + Date.now().toString(36), name: name }, currentConditionSnapshot());
    var res = L.upsertSavedCondition(savedConditions(), entry);
    if (res.limitReached) {
      // 上限到達時は保存せず案内する（黙って落とさない）。名前入力は残す。
      $("savedConditionMsg").textContent = "保存できる条件は" + L.SAVED_CONDITION_LIMIT +
        "件までです。新しい条件を保存するには、不要な保存条件を削除するか、同名で上書きしてください。";
      return;
    }
    activeProfile().savedConditions = res.list;
    var savedOk = save(); render();
    if (savedOk) $("savedConditionName").value = "";
    $("savedConditionMsg").textContent = !savedOk
      ? "条件「" + name + "」をブラウザに保存できませんでした。画面下部の警告を確認してください。"
      : res.replaced
        ? "同名の保存条件「" + name + "」を現在の条件で上書きしました。"
        : "条件「" + name + "」を現在のプロフィールに保存しました（" + res.list.length +
          "／" + L.SAVED_CONDITION_LIMIT + "件）。";
  });
  function applySavedCondition(entry) {
    var snap = L.normalizeConditionSnapshot(companies, entry, qualIds());
    state.prefs = snap.prefs;
    state.qualStatus = Object.assign(defaultQualStatus(activeProfile().kind), snap.qualStatus);
    state.toeicScore = snap.toeicScore;
    state.qualId = snap.qualId;
    state.qualApplyConditions = snap.qualApplyConditions;
    state.industryExpanded = false; state.industryNotice = ""; resetHqRegionState();
    syncUI(); renderQualList();
    setMode(snap.mode); // 保存と再描画を含む
    $("savedConditionMsg").textContent = "保存した条件「" + entry.name + "」を適用しました。";
  }

  // ---------- 業界基礎知識（フェーズ2） ----------
  function renderGuide() {
    var box = $("guideBody");
    if (!box) return;
    var guide = window.INDUSTRY_GUIDE || [];
    if (!guide.length) {
      box.innerHTML = '<p class="empty">業界基礎知識は整備中です。</p>';
      return;
    }
    box.innerHTML = guide.map(function (g) {
      var count = companies.filter(function (c) { return c.jobAxes.indexOf(g.axis) !== -1; }).length;
      return '<section class="panel guide-panel"><h3>' + esc(g.title || g.axis) +
        ' <span class="chip">収録' + count + "社</span></h3>" +
        "<p>" + esc(g.summary) + "</p>" +
        (g.sections || []).map(function (s) {
          return "<h4>" + esc(s.heading) + "</h4><p>" + esc(s.body) + "</p>";
        }).join("") +
        ((g.checkPoints && g.checkPoints.length)
          ? "<h4>入社前に確認すること</h4><ul>" +
            g.checkPoints.map(function (p) { return "<li>" + esc(p) + "</li>"; }).join("") + "</ul>"
          : "") +
        ((g.sources && g.sources.length)
          ? '<p class="source">参考: ' + g.sources.map(function (s) {
              return /^https?:\/\//.test(s.url || "")
                ? '<a href="' + esc(s.url) + '" target="_blank" rel="noopener noreferrer">' + esc(s.label) + "</a>"
                : esc(s.label);
            }).join("／") + (g.checkedAt ? "（確認日 " + esc(g.checkedAt) + "）" : "") + "</p>"
          : "") +
        "</section>";
    }).join("");
  }

  // ---------- お気に入り・詳細・プロフィール画面 ----------
  function renderFavorites() {
    var favs = favoriteIds()
      .map(function (id) { return companies.find(function (c) { return c.id === id; }); })
      .filter(Boolean);
    $("favoritesSummary").textContent = "プロフィール「" + activeProfile().name + "」のお気に入り " + favs.length + "社。" +
      "お気に入りはこのブラウザの中だけに保存され、外部へ送信されません。";
    $("favoriteCards").innerHTML = favs.map(function (c) { return cardHTML(c, ""); }).join("");
    $("favoritesEmpty").hidden = favs.length > 0;
    $("exportFavoritesBtn").disabled = favs.length === 0;
    $("homeFavSummary").textContent = favs.length
      ? "現在のプロフィールのお気に入り " + favs.length + "社"
      : "気になった企業をプロフィールごとに保存";
    var badge = $("navFavCount");
    badge.hidden = favs.length === 0;
    badge.textContent = favs.length;
  }


  // ---------- 横並び比較・確認チェックリスト（v0.20.0） ----------
  // 比較選択とチェック状態はプロフィールごとにブラウザ内のみ保存し、外部送信しない。
  // B→A書き出しには含めない（企業情報のみ）。
  function compareCompanies() {
    return compareIds()
      .map(function (id) { return companies.find(function (c) { return c.id === id; }); })
      .filter(Boolean);
  }
  function comparePool() {
    // 入れ替え・追加の候補: お気に入り＋現在の結果一覧（選択中を除く）
    var seen = {};
    return favoriteIds().concat(state.visibleIds).filter(function (id) {
      if (seen[id] || isCompare(id)) return false;
      seen[id] = true;
      return companies.some(function (c) { return c.id === id; });
    }).map(function (id) { return companies.find(function (c) { return c.id === id; }); });
  }
  function sourceLinksHTML(c) {
    var links = [];
    if (c.officialUrl && /^https?:\/\//.test(c.officialUrl)) {
      links.push('<a href="' + esc(c.officialUrl) + '" target="_blank" rel="noopener noreferrer">公式サイト</a>');
    }
    (c.sourceUrls || []).forEach(function (u, i) {
      if (/^https?:\/\//.test(u)) {
        links.push('<a href="' + esc(u) + '" target="_blank" rel="noopener noreferrer">出典' + (i + 1) + "</a>");
      }
    });
    return links.length ? links.join("／") : "未確認";
  }
  function renderCompare() {
    var list = compareCompanies();
    var badge = $("navCompareCount");
    badge.hidden = list.length === 0;
    badge.textContent = list.length;
    $("homeCompareSummary").textContent = list.length
      ? "現在のプロフィールの比較対象 " + list.length + "社"
      : "気になった2〜3社を横並びで見比べる";
    Array.from(document.querySelectorAll(".compare-status")).forEach(function (el) {
      el.textContent = state.compareNotice || (list.length
        ? "比較対象 " + list.length + "社を選択中（最大" + L.COMPARE_LIMIT + "社）。" +
          (list.length < 2 ? "あと1社選ぶと横並びで見比べられます。" : "比較画面で横並び表示できます。")
        : "カードの「比較に追加」で2〜3社選ぶと、横並びで見比べられます。");
    });
    Array.from(document.querySelectorAll(".compare-clear-btn")).forEach(function (btn) {
      btn.disabled = list.length === 0;
    });
    $("compareSummary").textContent = "プロフィール「" + activeProfile().name + "」の比較対象 " + list.length + "社（最大" +
      L.COMPARE_LIMIT + "社）。比較の選択はこのブラウザの中だけに保存され、外部へ送信されません。";
    $("compareEmpty").hidden = list.length > 0;
    if (!list.length) { $("compareBody").innerHTML = ""; return; }
    var pool = comparePool();
    var poolOptions = pool.map(function (c) {
      return '<option value="' + esc(c.id) + '">' + esc(c.name) + "</option>";
    }).join("");
    var addHTML = list.length < L.COMPARE_LIMIT
      ? '<div class="compare-add"><label>企業を追加（お気に入り・現在の結果一覧から）' +
        '<select id="compareAddSelect">' + (poolOptions || '<option value="">追加できる企業がありません</option>') + "</select></label>" +
        '<button type="button" id="compareAddBtn" class="export-main-btn"' + (pool.length ? "" : " disabled") + ">比較に追加</button></div>"
      : '<p class="hint">比較は最大' + L.COMPARE_LIMIT + "社までです。別の企業と比べる場合は、どれかを外すか入れ替えてください。</p>";
    var rows = [
      ["平均年収（全社員平均）", function (c) {
        return c.salary == null
          ? "未確認<br><span class=\"compare-note\">" + esc(c.salaryNote) + "</span>"
          : "<strong>" + c.salary.toLocaleString() + "万円</strong><br><span class=\"compare-note\">" + esc(c.salaryNote) + "</span>";
      }],
      ["従業員数（平均年収と同じ対象）", function (c) {
        return c.employees == null ? "未確認" : c.employees.toLocaleString() + "人";
      }],
      ["平均年齢", function (c) { return c.avgAge == null ? "未確認" : c.avgAge + "歳"; }],
      ["平均勤続年数", function (c) { return c.avgTenureYears == null ? "未確認" : c.avgTenureYears + "年"; }],
      ["締切（本選考・インターン・イベント等）", function (c) {
        var ds = L.normalizeDeadlines(c);
        if (!ds.length) {
          var ri = c.recruitInfo;
          return esc(ri && ri.status ? ri.status : "未確認") +
            (ri && ri.recruitPageUrl
              ? '<br><a href="' + esc(ri.recruitPageUrl) + '" target="_blank" rel="noopener noreferrer">公式採用ページ</a>' : "");
        }
        return ds.map(function (d) {
          var st = L.deadlineStatus(d, todayString());
          return esc(d.type + " " + d.date + (st.state === "ended" ? "（終了）" : st.state === "today" ? "（本日締切）" : "（あと" + st.daysLeft + "日）") + (st.stale ? "・要再確認" : "")) +
            (d.sourceUrl ? ' <a href="' + esc(d.sourceUrl) + '" target="_blank" rel="noopener noreferrer">公式出典</a>' : "");
        }).join("<br>");
      }],
      ["業績推移", function (c) { return financialSummaryHTML(c); }],
      ["業種", function (c) { return esc(c.industry); }],
      ["職種軸", function (c) { return esc(c.jobAxes.join("／")); }],
      ["本社所在地", function (c) { return c.hq ? esc(c.hq) : "未確認"; }],
      ["上場区分", function (c) { return c.listed ? esc(c.listed) : "未確認"; }],
      ["現在の条件でのマッチ度", function (c) {
        var ev = L.evaluateConditions(c, state.prefs);
        return ev.checks.length === 0 ? "条件未指定"
          : ev.matchRate == null ? "判定材料なし（全て未確認）" : ev.matchRate + "%";
      }],
      ["情報カバー率", function (c) {
        var ev = L.evaluateConditions(c, state.prefs);
        return ev.checks.length === 0 ? "条件未指定" : ev.coverage + "%";
      }],
      ["未確認項目", function (c) { return esc(c.unconfirmed.join("、") || "なし"); }],
      ["次に確認すること（進み具合）", function (c) {
        var items = L.checklistItemsFor(c);
        var done = (checklists()[c.id] || []).length;
        return items.length ? done + "／" + items.length + "項目を確認済み" : "未確認項目なし";
      }],
      ["確認日", function (c) {
        return c.checkedAt ? esc(c.checkedAt) + staleBadgeHTML(c) : "未確認";
      }],
      ["出典", function (c) { return sourceLinksHTML(c); }],
    ];
    $("compareBody").innerHTML =
      (state.compareNotice ? '<p class="caution" aria-live="polite">' + esc(state.compareNotice) + "</p>" : "") +
      addHTML +
      '<p class="hint compare-scroll-hint">表は横にスクロールできます。比較項目の列は固定表示です。</p>' +
      '<div class="compare-scroll"><table class="compare-table"><thead><tr><th scope="col">比較項目</th>' +
      list.map(function (c) {
        return '<th scope="col"><a href="#view/company/' + encodeURIComponent(c.id) + '">' + esc(c.name) + "</a>" +
          '<div class="compare-col-actions">' +
          '<button type="button" class="ghost-btn profile-btn" data-compare-remove="' + esc(c.id) + '">比較から外す</button>' +
          (pool.length
            ? '<label class="compare-replace">入れ替え<select data-compare-replace="' + esc(c.id) + '">' +
              '<option value="">入れ替える企業を選ぶ</option>' + poolOptions + "</select></label>"
            : "") +
          "</div></th>";
      }).join("") + "</tr></thead><tbody>" +
      rows.map(function (row) {
        return '<tr><th scope="row">' + esc(row[0]) + "</th>" +
          list.map(function (c) { return "<td>" + row[1](c) + "</td>"; }).join("") + "</tr>";
      }).join("") +
      "</tbody></table></div>";
  }

  function checklistHTML(c) {
    var items = L.checklistItemsFor(c);
    var done = checklists()[c.id] || [];
    if (!items.length) {
      return '<section class="panel checklist"><h3>次に確認すること</h3>' +
        '<p class="hint">この企業に未確認項目として記録されたものはありません。</p></section>';
    }
    return '<section class="panel checklist"><h3>次に確認すること</h3>' +
      '<p class="hint">この企業の未確認項目から自動で作ったチェックリストです（推測で項目は増やしていません）。' +
      "確認できたらチェックしてください。チェック状態はプロフィール「" + esc(activeProfile().name) +
      "」ごとにこのブラウザの中だけに保存され、外部へ送信されません。進み具合: " + done.length + "／" + items.length + "項目</p>" +
      items.map(function (item) {
        var checked = done.indexOf(item) !== -1;
        return '<label class="check-row checklist-row"><input type="checkbox" data-checklist-item="' + esc(item) +
          '" data-checklist-company="' + esc(c.id) + '"' + (checked ? " checked" : "") + "> " +
          "<span" + (checked ? ' class="checklist-done"' : "") + ">" + esc(item) + "を確認する</span></label>";
      }).join("") + "</section>";
  }

  function renderDetail() {
    var box = $("detailBody");
    if (!state.detailId) { box.innerHTML = ""; return; }
    var c = companies.find(function (x) { return x.id === state.detailId; });
    if (!c) {
      box.innerHTML = '<p class="empty">企業が見つかりませんでした。一覧に戻って選び直してください。</p>';
      return;
    }
    var ev = L.evaluateConditions(c, state.prefs);
    var extra = ev.checks.length === 0
      ? '<div class="match-bar-wrap">条件未指定。条件フィルターで希望条件を設定するとマッチ度を計算します。</div>'
      : '<div class="match-bar-wrap">現在の条件でのマッチ度 <strong>' +
        (ev.matchRate == null ? "判定材料なし（全て未確認）" : ev.matchRate + "%") +
        "</strong>／情報カバー率 " + ev.coverage + "%</div>" +
        '<ul class="checks-list">' + ev.checks.map(function (ch) {
          var m = STATUS_MARK[ch.status];
          return '<li><span class="st ' + m[1] + '">' + m[0] + " " + esc(ch.label) + "</span>" + esc(ch.detail) + "</li>";
        }).join("") + "</ul>";
    box.innerHTML = cardHTML(c, extra, { hideDetailLink: true }) + deepDiveHTML(c) + checklistHTML(c);
  }

  function renderProfileChrome() {
    var pr = activeProfile();
    // はるま専用プリセットのボタンは、はるまプロフィール使用中だけ表示する
    $("presetBox").hidden = pr.kind !== "haruma";
    $("activeProfileName").textContent = pr.name;
    $("activeProfileInitial").textContent = (pr.name || "?").trim().charAt(0) || "?";
    Array.from(document.querySelectorAll(".active-profile-name")).forEach(function (el) {
      el.textContent = pr.name;
    });
    $("homeStats").textContent = "収録 " + companies.length + "社（平均年収450万円以上）／初期表示 " +
      L.filterCompanies(companies, Object.assign(defaultPrefs(), {})).length +
      "社（700万円以上＋平均年収未確認）。下限を450万円まで下げると全" + companies.length +
      "社が対象になります（結果一覧ではまず" + L.RESULTS_PAGE_SIZE + "社ずつ表示します）。";
    $("profileList").innerHTML = state.profiles.map(function (p) {
      var isActive = p.id === state.activeProfileId;
      var kindLabel = p.kind === "public" ? "大衆向け標準" : p.kind === "haruma" ? "はるま専用" : "カスタム";
      return '<div class="profile-card' + (isActive ? " active" : "") + '">' +
        "<div><strong>" + esc(p.name) + '</strong> <span class="chip">' + kindLabel + "</span>" +
        (isActive ? ' <span class="chip chip-active">使用中</span>' : "") +
        '<div class="meta-line">お気に入り ' + p.favorites.length + "社／比較 " + (p.compareIds || []).length +
          "社／保存した条件 " + (p.savedConditions || []).length + "件／平均年収の下限 " +
          (p.prefs && p.prefs.salaryMin != null ? p.prefs.salaryMin + "万円" : "指定なし") + "</div></div>" +
        '<div class="profile-actions">' +
          (isActive ? "" : '<button type="button" class="ghost-btn profile-btn" data-switch-profile="' + esc(p.id) + '">切り替え</button>') +
          (p.kind === "custom"
            ? '<button type="button" class="ghost-btn profile-btn" data-delete-profile="' + esc(p.id) + '">削除</button>'
            : '<button type="button" class="ghost-btn profile-btn" data-reset-profile="' + esc(p.id) + '">条件を初期化</button>') +
        "</div></div>";
    }).join("");
  }

  document.addEventListener("click", function (event) {
    var applySavedBtn = event.target.closest("[data-apply-saved]");
    if (applySavedBtn) {
      var entry = savedConditions().find(function (e) { return e.id === applySavedBtn.dataset.applySaved; });
      if (entry) applySavedCondition(entry);
      return;
    }
    var deleteSavedBtn = event.target.closest("[data-delete-saved]");
    if (deleteSavedBtn) {
      var del = savedConditions().find(function (e) { return e.id === deleteSavedBtn.dataset.deleteSaved; });
      activeProfile().savedConditions = savedConditions().filter(function (e) {
        return e.id !== deleteSavedBtn.dataset.deleteSaved;
      });
      var deletedSavedOk = save(); render();
      $("savedConditionMsg").textContent = !deletedSavedOk
        ? "削除をブラウザに保存できませんでした。画面下部の警告を確認してください。"
        : del ? "保存した条件「" + del.name + "」を削除しました。" : "";
      return;
    }
    var favBtn = event.target.closest("[data-fav]");
    if (favBtn) {
      var pr = activeProfile();
      pr.favorites = L.toggleFavoriteId(pr.favorites, favBtn.dataset.fav);
      save(); render();
      return;
    }
    var compareBtn = event.target.closest("[data-compare]");
    if (compareBtn) {
      var pr2 = activeProfile();
      var res = L.toggleCompareId(pr2.compareIds, compareBtn.dataset.compare);
      pr2.compareIds = res.ids;
      state.compareNotice = res.full
        ? "比較は最大" + L.COMPARE_LIMIT + "社までです。別の企業を追加する場合は、比較中の企業を1社外してください。"
        : "";
      save(); render();
      return;
    }
    var compareRemoveBtn = event.target.closest("[data-compare-remove]");
    if (compareRemoveBtn) {
      var pr3 = activeProfile();
      pr3.compareIds = L.toggleCompareId(pr3.compareIds, compareRemoveBtn.dataset.compareRemove).ids;
      state.compareNotice = "";
      save(); render();
      return;
    }
    if (event.target.closest(".compare-clear-btn")) {
      activeProfile().compareIds = [];
      state.compareNotice = "";
      save(); render();
      return;
    }
    if (event.target.closest("#compareAddBtn")) {
      var sel = $("compareAddSelect");
      if (sel && sel.value) {
        var pr4 = activeProfile();
        var res2 = L.toggleCompareId(pr4.compareIds, sel.value);
        pr4.compareIds = res2.ids;
        state.compareNotice = res2.full
          ? "比較は最大" + L.COMPARE_LIMIT + "社までです。別の企業を追加する場合は、比較中の企業を1社外してください。"
          : "";
        save(); render();
      }
      return;
    }
    var switchBtn = event.target.closest("[data-switch-profile]");
    if (switchBtn) {
      var target = state.profiles.find(function (p) { return p.id === switchBtn.dataset.switchProfile; });
      if (target) { syncStateToProfile(); applyProfile(target); syncUI(); renderQualList(); setMode(state.mode); }
      return;
    }
    var deleteBtn = event.target.closest("[data-delete-profile]");
    if (deleteBtn) {
      var delId = deleteBtn.dataset.deleteProfile;
      state.profiles = state.profiles.filter(function (p) { return p.id !== delId; });
      if (state.activeProfileId === delId) applyProfile(state.profiles[0]);
      syncUI(); renderQualList(); setMode(state.mode);
      return;
    }
    var resetBtn = event.target.closest("[data-reset-profile]");
    if (resetBtn) {
      var seed = seedProfiles().find(function (p) { return p.id === resetBtn.dataset.resetProfile; });
      var cur = state.profiles.find(function (p) { return p.id === seed.id; });
      if (seed && cur) {
        cur.prefs = seed.prefs; cur.qualStatus = seed.qualStatus; cur.toeicScore = seed.toeicScore;
        cur.mode = seed.mode; cur.qualId = seed.qualId;
        cur.qualApplyConditions = seed.qualApplyConditions;
        if (state.activeProfileId === cur.id) { applyProfile(cur); syncUI(); renderQualList(); setMode(state.mode); }
        else { save(); render(); }
      }
    }
  });

  $("createProfileBtn").addEventListener("click", function () {
    var name = $("newProfileName").value.trim();
    if (!name) { $("profileMsg").textContent = "プロフィール名を入力してください。"; return; }
    syncStateToProfile();
    var pr = {
      id: "p-" + Date.now().toString(36), name: name, kind: "custom",
      prefs: clone(state.prefs), qualStatus: clone(state.qualStatus),
      toeicScore: state.toeicScore, favorites: [], compareIds: [], checklists: {}, savedConditions: [],
      mode: state.mode, qualId: state.qualId, qualApplyConditions: state.qualApplyConditions,
    };
    state.profiles.push(pr);
    applyProfile(pr);
    syncUI(); renderQualList();
    var createdOk = setMode(state.mode);
    if (createdOk) $("newProfileName").value = "";
    $("profileMsg").textContent = createdOk
      ? "プロフィール「" + name + "」を作成して切り替えました。"
      : "プロフィール「" + name + "」をブラウザに保存できませんでした。画面下部の警告を確認してください。";
  });

  // ---------- 画面移動（ハッシュルーティング） ----------
  function showView(route) {
    state.view = route.view;
    state.detailId = route.id;
    Array.from(document.querySelectorAll("[data-view]")).forEach(function (el) {
      el.hidden = el.dataset.view !== route.view;
    });
    Array.from(document.querySelectorAll("[data-nav]")).forEach(function (a) {
      a.classList.toggle("active", a.dataset.nav === route.view ||
        (route.view === "company" && a.dataset.nav === "results"));
    });
    render();
    window.scrollTo(0, 0);
  }
  window.addEventListener("hashchange", function () { showView(L.parseViewHash(location.hash)); });
  $("entryCondition").addEventListener("click", function () { setMode("condition"); });
  $("entryQualification").addEventListener("click", function () { setMode("qualification"); });

  // ---------- プロフィールの書き出し／読み込み（v0.21.0） ----------
  // 書き出しファイルには個人情報（条件・お気に入り等）が含まれる。
  // 読み込みは形式検証を通った場合だけ追加し、同名でも上書きせず別名にする。
  function downloadJSON(payload, filename) {
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }
  function todayString() {
    var today = new Date();
    var pad = function (n) { return String(n).padStart(2, "0"); };
    return today.getFullYear() + "-" + pad(today.getMonth() + 1) + "-" + pad(today.getDate());
  }
  $("exportProfileBtn").addEventListener("click", function () {
    syncStateToProfile();
    var pr = activeProfile();
    var exportedAt = todayString();
    downloadJSON(L.buildProfileExport(pr, exportedAt),
      "company-match-finder-profile-" + exportedAt.replace(/-/g, "") + ".json");
    $("profileIoMsg").textContent = "プロフィール「" + pr.name + "」を書き出しました。" +
      "ファイルには希望条件やお気に入りなどの個人情報が含まれるため、取り扱いに注意してください。";
  });
  $("importProfileFile").addEventListener("change", function () {
    var file = this.files && this.files[0];
    this.value = ""; // 同じファイルを続けて選べるようにする
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      var payload;
      try { payload = JSON.parse(String(reader.result || "")); }
      catch (e) {
        $("profileIoMsg").textContent = "読み込めませんでした: JSONファイルとして読めません。既存のプロフィールは変更していません。";
        return;
      }
      var res = L.parseProfileImport(companies, payload, qualIds(),
        state.profiles.map(function (p) { return p.name; }));
      if (!res.ok) {
        $("profileIoMsg").textContent = "読み込めませんでした: " + res.error + "既存のプロフィールは変更していません。";
        return;
      }
      syncStateToProfile();
      var pr = Object.assign({ id: "p-" + Date.now().toString(36) }, res.profile);
      pr.qualStatus = Object.assign(defaultQualStatus("custom"), pr.qualStatus);
      state.profiles.push(pr);
      applyProfile(pr);
      syncUI(); renderQualList();
      var importedOk = setMode(state.mode);
      $("profileIoMsg").textContent = !importedOk
        ? "プロフィール「" + pr.name + "」を読み込みましたが、ブラウザに保存できませんでした。画面下部の警告を確認してください。"
        : res.renamed
          ? "同名のプロフィールがあったため、上書きせず「" + pr.name + "」として追加して切り替えました。"
          : "プロフィール「" + pr.name + "」を読み込んで切り替えました。";
    };
    reader.onerror = function () {
      $("profileIoMsg").textContent = "ファイルを読み込めませんでした。既存のプロフィールは変更していません。";
    };
    reader.readAsText(file);
  });

  // ---------- B→A連携エクスポート ----------
  function updateExportUI() {
    var n = state.selectedIds.size;
    // 書き出しは描画上限（100件）とは無関係に、選択した全件／未選択なら対象全件が対象
    $("exportBtn").textContent = n > 0
      ? "選択した" + n + "社を個人用ツールへ書き出し"
      : "対象の全" + state.visibleIds.length + "社を個人用ツールへ書き出し";
    $("exportBtn").disabled = n === 0 && state.visibleIds.length === 0;
    $("selectVisibleBtn").textContent = "対象の全" + state.visibleIds.length + "社を選択";
    $("selectVisibleBtn").disabled = state.visibleIds.length === 0;
    $("exportStatus").textContent = n > 0
      ? n + "社を選択中。JSONファイルをダウンロードし、個人用ツールで読み込んでください。"
      : "カードで企業を選ぶか、未選択のまま対象すべてを書き出せます（一覧の表示件数に関係なく全件が対象です）。";
  }
  document.addEventListener("change", function (event) {
    if (event.target.hasAttribute && event.target.hasAttribute("data-checklist-item")) {
      var company = companies.find(function (c) { return c.id === event.target.dataset.checklistCompany; });
      if (company) {
        activeProfile().checklists = L.toggleChecklistItem(
          activeProfile().checklists, company, event.target.dataset.checklistItem);
        save(); render();
      }
      return;
    }
    if (event.target.hasAttribute && event.target.hasAttribute("data-compare-replace")) {
      var toId = event.target.value;
      if (toId) {
        activeProfile().compareIds = L.replaceCompareId(
          activeProfile().compareIds, event.target.dataset.compareReplace, toId);
        state.compareNotice = "";
        save(); render();
      }
      return;
    }
    if (!event.target.classList.contains("export-select")) return;
    if (event.target.checked) state.selectedIds.add(event.target.value);
    else state.selectedIds.delete(event.target.value);
    updateExportUI();
  });
  $("selectVisibleBtn").addEventListener("click", function () {
    state.visibleIds.forEach(function (id) { state.selectedIds.add(id); });
    render();
  });
  $("clearSelectionBtn").addEventListener("click", function () {
    state.selectedIds.clear();
    render();
  });
  function exportCompanies(ids, statusEl) {
    var byId = {};
    companies.forEach(function (c) { byId[c.id] = c; });
    var targets = ids.map(function (id) { return byId[id]; }).filter(Boolean);
    if (!targets.length) return;
    var today = new Date();
    var pad = function (n) { return String(n).padStart(2, "0"); };
    var exportedAt = today.getFullYear() + "-" + pad(today.getMonth() + 1) + "-" + pad(today.getDate());
    var payload = L.buildExportPayload(targets, { exportedAt: exportedAt, checkedAt: meta.confirmedAt });
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = "company-match-finder-export-" + exportedAt.replace(/-/g, "") + ".json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    if (statusEl) statusEl.textContent = targets.length + "社を書き出しました。個人用ツール「自分だけの検索エンジン」でこのJSONを読み込んでください。";
  }
  $("exportBtn").addEventListener("click", function () {
    var ids = state.selectedIds.size ? Array.from(state.selectedIds) : state.visibleIds.slice();
    exportCompanies(ids, $("exportStatus"));
  });
  $("exportFavoritesBtn").addEventListener("click", function () {
    exportCompanies(favoriteIds().slice(), null);
  });

  restore();
  syncUI();
  renderQualList();
  setMode(state.mode);
  showView(L.parseViewHash(location.hash));
})();
