#!/usr/bin/env python3
"""EDINET母集団プール構築CLI（完全網羅工程・投入用）。

平均年収450万円以上の全国区企業を完全網羅するための母集団プールを、
EDINET公式経路だけで段階的に構築する。1回のコマンドで
「上限内で取得→判定→状態保存→進捗ログ出力」が完結し、再実行で続きから進む。

確定方針（2026-12-24 はるま承認）:
- 持株会社は単体値判定＋最大人員会社併記。単体記載なしは判定保留。
- 編集項目は機械化で広さ優先。50社バッチで投入（投入自体は本CLIの範囲外）。
- 母集団は地方単独上場を含む。TOKYO PRO Marketは含めない（後述の検出フラグで除外候補化）。
  REIT・ETF・インフラファンド・外国会社は除外（コードリストの上場・内国法人で母集団を定義し、
  書類種別120/130のうち通常の有価証券報告書のみ採用する二重の絞り込み）。
- 取得は1日100〜200件分散。間隔2秒以上・1日上限200件（書類一覧＋本体＋コードリスト合計）を
  コードに固定。429/403は即停止して状態を保存する（リトライしない）。
- 取得済みdocIDはキャッシュし再取得しない。中断・再開可能（冪等）。

出典・規約:
- 書類一覧・本体はEDINET API v2（custom.edinet のSecure Vaultサロゲート経由。
  キーは表示・記録しない）。
- EDINETコードリストは公式ダウンロード（disclosure2dl.edinet-fsa.go.jp）。
  EDINETウェブサイトのコンテンツは公共データ利用規約PDL1.0準拠で出典記載により利用可。
  スクレイピング禁止の例外として、APIで取得できないコードリストは公式ダウンロード機能を使う。
- 生データ（プール）は公開リポジトリに入れない。.pool/（.gitignore対象）に保存する。
- 出力はホワイトリスト項目のみ。事務連絡者氏名・電話番号等の個人情報は保存しない。

使い方:
  python3 tools/edinet-pool.py run [--budget 180] [--list-quota 25] [--interval 2]
  python3 tools/edinet-pool.py status        # 取得なし・読み取り専用で進捗表示
  python3 tools/edinet-pool.py rederive      # 取得なしでキャッシュ証跡を再導出して保存
  python3 tools/edinet-pool.py recorded      # 既収録500社との照合レポート（取得なし）

完了条件: 固定した365日ウィンドウの書類一覧を全日スキャン済み、かつ母集団全社の
最新有報（訂正130優先）を抽出済み、または有報が見つからず判定保留として確定した状態。
停止条件: 429/403（即停止・要報告）、1日上限到達、連続エラー5件、ロック取得失敗。
"""
from __future__ import annotations

import argparse
import csv
import fcntl
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
POOL_DIR = ROOT / ".pool"
JST = timezone(timedelta(hours=9))
HOST = "api.edinet-fsa.go.jp"
CODELIST_URL = "https://disclosure2dl.edinet-fsa.go.jp/searchdocument/codelist/Edinetcode.zip"
MAX_BODY = 64 * 1024 * 1024
DAILY_CAP = 200          # 1日上限（全リクエスト合計）。コード固定。
MIN_INTERVAL = 2.0       # リクエスト間隔下限（秒）。コード固定。
SALARY_THRESHOLD_YEN = 4_500_000  # 450万円境界は円値で比較（丸めた万円値で判定しない）
NEAR_BOUNDARY_YEN = 100_000
# 既収録名の表記ゆれ（data.jsの正式名称を確認して作成。キーは既収録id）
RECORDED_ALIASES = {
    "nri": ["野村総合研究所"],      # data.js: NRI（野村総合研究所）
    "mri": ["三菱総合研究所"],      # data.js: MRI（三菱総合研究所）
    "visional": ["ビジョナル"],     # data.js: Visional / コードリスト: ビジョナル株式会社
}

SALARY_EL = "jpcrp_cor:AverageAnnualSalaryInformationAboutReportingCompanyInformationAboutEmployees"
AGE_EL = "jpcrp_cor:AverageAgeYearsInformationAboutReportingCompanyInformationAboutEmployees"
SERVICE_EL = "jpcrp_cor:AverageLengthOfServiceYearsInformationAboutReportingCompanyInformationAboutEmployees"
EMP_EL = "jpcrp_cor:NumberOfEmployees"
TEXT_EL = "jpcrp_cor:InformationAboutEmployeesTextBlock"
EXCHANGE_EL = ("jpcrp_cor:NameOfFinancialInstrumentsExchangeOnWhichSecuritiesAreListed"
               "OrAuthorizedFinancialInstrumentsBusinessAssociationToWhichSecuritiesAreRegistered")
SINGLE = {
    "filerName": "jpdei_cor:FilerNameInJapaneseDEI",
    "edinetCode": "jpdei_cor:EDINETCodeDEI",
    "securityCodeDEI": "jpdei_cor:SecurityCodeDEI",
    "fiscalYearEnd": "jpdei_cor:CurrentFiscalYearEndDateDEI",
    "filingDate": "jpcrp_cor:FilingDateCoverPage",
    "amendmentFlag": "jpdei_cor:AmendmentFlagDEI",
    "consolidatedPrepared": "jpdei_cor:WhetherConsolidatedFinancialStatementsArePreparedDEI",
    "accountingStandards": "jpdei_cor:AccountingStandardsDEI",
    "addressRegisteredHQ": "jpcrp_cor:AddressOfRegisteredHeadquarterCoverPage",
    "nearestContactPlace": "jpcrp_cor:NearestPlaceOfContactCoverPage",
}
PREF_RE = re.compile(r"^(北海道|東京都|京都府|大阪府|.{2,3}県)(.+?[市区町村])")
# 通常の有価証券報告書（内国投資信託受益証券・内国投資証券・外国会社等を除外）
PLAIN_REPORT_RE = re.compile(r"^(訂正)?有価証券報告書(の訂正報告書)?[－\-]")
UNIT_MULTIPLIER = {"円": 1, "千円": 1000, "百万円": 1_000_000, "万円": 10_000}


class StopError(RuntimeError):
    """429/403等、即停止すべき状態。"""


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused, verify the endpoint")


def now_jst() -> datetime:
    return datetime.now(JST)


def atomic_write_json(path: Path, obj) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, path)


def load_json(path: Path, default):
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    return default


def man_yen(yen):
    if yen is None:
        return None
    return float((Decimal(str(yen)) / Decimal(10000)).quantize(
        Decimal("0.1"), rounding=ROUND_HALF_UP))


DESIGNATED_CITIES = {  # 政令指定都市は都道府県なし表記が多い
    "札幌市": "北海道", "仙台市": "宮城県", "さいたま市": "埼玉県", "千葉市": "千葉県",
    "横浜市": "神奈川県", "川崎市": "神奈川県", "相模原市": "神奈川県", "新潟市": "新潟県",
    "静岡市": "静岡県", "浜松市": "静岡県", "名古屋市": "愛知県", "京都市": "京都府",
    "大阪市": "大阪府", "堺市": "大阪府", "神戸市": "兵庫県", "岡山市": "岡山県",
    "広島市": "広島県", "北九州市": "福岡県", "福岡市": "福岡県", "熊本市": "熊本県",
}


def parse_hq(addr):
    if not addr:
        return None
    s = addr.strip()
    m = PREF_RE.match(s)
    if m:
        return m.group(1) + m.group(2)
    for city, pref in DESIGNATED_CITIES.items():
        if s.startswith(city):
            return pref + city
    return None


def normalize_name(name: str) -> str:
    s = unicodedata.normalize("NFKC", name or "")
    s = re.sub(r"[（(].*?[）)]", "", s)
    s = s.replace("株式会社", "").replace("ホールディングス", "HD")
    s = re.sub(r"[\s・･\-ー]", "", s)
    return s.lower()


# ---------------------------------------------------------------- state
class Pool:
    def __init__(self, interval: float):
        self.interval = max(MIN_INTERVAL, interval)
        POOL_DIR.mkdir(exist_ok=True)
        self.state_path = POOL_DIR / "state.json"
        self.state = load_json(self.state_path, None) or self._init_state()
        self.documents = load_json(POOL_DIR / "documents.json", {})
        self.codelist = load_json(POOL_DIR / "codelist.json", None)
        self.extractions = {}
        ev = POOL_DIR / "extractions.jsonl"
        if ev.exists():
            for line in ev.read_text(encoding="utf-8").splitlines():
                if line.strip():
                    rec = json.loads(line)
                    # キャッシュ済み証跡は現行ロジックで再導出する（API取得なし）。
                    # 永続化は rederive コマンド（ロック付き）が行う。
                    self.extractions[rec["docID"]] = rederive_record(rec)
        self.last_req = self.state.get("lastRequestEpoch", 0.0)
        self.run_counts = {"list": 0, "body": 0, "codelist": 0}

    def _init_state(self):
        end = now_jst().date() - timedelta(days=1)
        start = end - timedelta(days=364)
        return {
            "version": 1,
            "windowStart": start.isoformat(),
            "windowEnd": end.isoformat(),
            "dailyCounts": {},
            "scannedDates": {},
            "stopped": None,
            "lastRequestEpoch": 0.0,
            "runs": [],
        }

    def save_state(self):
        self.state["lastRequestEpoch"] = self.last_req
        atomic_write_json(self.state_path, self.state)

    def save_documents(self):
        atomic_write_json(POOL_DIR / "documents.json", self.documents)

    def today_key(self):
        return now_jst().date().isoformat()

    def today_total(self):
        return self.state["dailyCounts"].get(self.today_key(), {}).get("total", 0)

    def remaining_today(self):
        return max(0, DAILY_CAP - self.today_total())

    def _count_request(self, kind: str):
        day = self.state["dailyCounts"].setdefault(
            self.today_key(), {"list": 0, "body": 0, "codelist": 0, "total": 0})
        day[kind] += 1
        day["total"] += 1
        self.run_counts[kind] += 1
        self.save_state()

    def throttle(self):
        wait = self.interval - (time.time() - self.last_req)
        if self.last_req and wait > 0:
            time.sleep(wait)
        self.last_req = time.time()

    def api_get(self, url: str, accept: str, kind: str) -> bytes:
        """EDINET APIへのGET。429/403はStopError。カウンタは送信前に確定させる。"""
        if self.remaining_today() <= 0:
            raise StopError(f"1日上限{DAILY_CAP}件に到達（{self.today_key()}）")
        self.throttle()
        self._count_request(kind)
        req = urllib.request.Request(url, headers={"User-Agent": "Muse", "Accept": accept})
        add_surrogate_to_request(req, "custom.edinet", allowed_hosts=[HOST])
        try:
            with urllib.request.build_opener(NoRedirect()).open(req, timeout=120) as r:
                data = r.read(MAX_BODY + 1)
        except urllib.error.HTTPError as e:
            if e.code in (403, 429):
                raise StopError(f"HTTP {e.code}: レート制限/ブロックの可能性。即停止し報告すること") from e
            raise
        # エラーでもHTTP200でJSONを返す場合があるため本文も検査する
        if data[:1] == b"{":
            try:
                p = json.loads(data.decode("utf-8", "replace"))
                code = str(p.get("StatusCode") or (p.get("metadata") or {}).get("status") or "")
                if code in ("403", "429"):
                    raise StopError(f"API status {code}: 即停止し報告すること")
                if code and code != "200":
                    raise StopError(f"API status {code}: "
                                    f"{p.get('message') or (p.get('metadata') or {}).get('message')}")
            except (ValueError, AttributeError):
                pass
        return data

    # ------------------------------------------------------------ codelist
    def ensure_codelist(self, max_age_days: int = 7) -> bool:
        """コードリストが無い/古い場合のみ公式ダウンロード。取得したらTrue。"""
        if self.codelist:
            fetched = date.fromisoformat(self.codelist["fetchedAt"])
            if (now_jst().date() - fetched).days < max_age_days:
                return False
        if self.remaining_today() <= 0:
            raise StopError(f"1日上限{DAILY_CAP}件に到達（{self.today_key()}）")
        self.throttle()
        self._count_request("codelist")
        req = urllib.request.Request(CODELIST_URL, headers={"User-Agent": "Muse"})
        try:
            with urllib.request.build_opener(NoRedirect()).open(req, timeout=120) as r:
                data = r.read(MAX_BODY + 1)
        except urllib.error.HTTPError as e:
            if e.code in (403, 429):
                raise StopError(f"コードリスト HTTP {e.code}: 即停止し報告すること") from e
            raise
        z = zipfile.ZipFile(io.BytesIO(data))
        text = z.read(z.namelist()[0]).decode("cp932", errors="replace")
        rows = [r for r in csv.reader(io.StringIO(text))
                if len(r) >= 13 and r[0].startswith("E")]
        companies = []
        for r in rows:
            # 母集団: 上場・内国法人・組合・証券コードあり
            # （REIT/ETF/インフラファンドはファンドコード側でここに含まれず、
            #   外国会社は提出者種別で除外される）
            if r[2] != "上場" or r[1] != "内国法人・組合" or not r[11].strip():
                continue
            companies.append({
                "edinetCode": r[0],
                "name": r[6].replace("\u3000", " ").strip(),
                "secCode5": r[11].strip(),
                "secCode": r[11].strip()[:4],
                "industry": r[10],
                "consolidated": r[3],          # 有/無
                "fiscalYearEnd": r[5],         # 例: 3月31日
                "capitalManYen": r[4] or None,
                "address": r[9].replace("\u3000", " ").strip() or None,
            })
        self.codelist = {
            "fetchedAt": now_jst().date().isoformat(),
            "source": CODELIST_URL,
            "population": len(companies),
            "companies": companies,
        }
        atomic_write_json(POOL_DIR / "codelist.json", self.codelist)
        return True

    # ------------------------------------------------------------ list scan
    def priority_dates(self) -> list[str]:
        """365日ウィンドウを有報提出集中日優先で並べる（未スキャンのみ）。"""
        start = date.fromisoformat(self.state["windowStart"])
        end = date.fromisoformat(self.state["windowEnd"])
        scanned = set(self.state["scannedDates"])
        # 決算月→提出期限月（+3か月）。集中度は決算月分布（3月が過半）で重み付け
        deadline_weight = {6: 2180, 3: 547, 12: 208, 5: 206, 9: 171, 11: 101,
                           8: 91, 1: 70, 2: 69, 4: 67, 10: 57, 7: 45}
        scored = []
        d = start
        while d <= end:
            ds = d.isoformat()
            if ds not in scanned:
                # 月末までの日数が小さいほど集中（期限直前提出が多い）
                import calendar
                last = calendar.monthrange(d.year, d.month)[1]
                days_to_eom = last - d.day
                w = deadline_weight.get(d.month, 0)
                if d.weekday() >= 5:
                    score = -1  # 土日は提出ほぼなし。最後に回す
                elif days_to_eom <= 12:
                    score = w * (13 - days_to_eom)
                else:
                    score = w // 10
                scored.append((-score, -d.toordinal(), ds))
            d += timedelta(days=1)
        scored.sort()
        return [ds for _, _, ds in scored]

    def scan_date(self, ds: str) -> dict:
        q = urllib.parse.urlencode({"date": ds, "type": 2})
        data = self.api_get(f"https://{HOST}/api/v2/documents.json?{q}",
                            "application/json", "list")
        p = json.loads(data.decode("utf-8"))
        results = p.get("results") or []
        population = {c["edinetCode"] for c in self.codelist["companies"]}
        kept = 0
        for doc in results:
            if str(doc.get("docTypeCode")) not in ("120", "130"):
                continue
            if doc.get("edinetCode") not in population:
                continue
            desc = doc.get("docDescription") or ""
            if not PLAIN_REPORT_RE.match(desc):
                continue  # 投資信託・投資証券・外国会社等の有報を除外
            if doc.get("csvFlag") != "1":
                continue
            self.documents[doc["docID"]] = {
                "docID": doc["docID"],
                "edinetCode": doc["edinetCode"],
                "secCode": (doc.get("secCode") or "")[:4] or None,
                "filerName": doc.get("filerName"),
                "docTypeCode": str(doc.get("docTypeCode")),
                "docDescription": desc,
                "submitDateTime": doc.get("submitDateTime"),
                "periodStart": doc.get("periodStart"),
                "periodEnd": doc.get("periodEnd"),
            }
            kept += 1
        self.state["scannedDates"][ds] = {
            "total": len(results), "kept": kept,
            "scannedAt": now_jst().isoformat(timespec="seconds"),
        }
        self.save_documents()
        self.save_state()
        return {"date": ds, "total": len(results), "kept": kept}

    # ------------------------------------------------------------ extraction
    def latest_doc_per_company(self) -> dict:
        """会社ごとの最新書類。実効期末日（periodEnd）を第一キー、提出日時を第二キーとする。
        旧事業年度の訂正報告書が新事業年度の有報より後に提出されても上書きしない。
        同一期末日では提出日時が新しい方（訂正）が勝つ。"""
        latest = {}
        for doc in self.documents.values():
            cur = latest.get(doc["edinetCode"])
            if cur is None or doc_sort_key(doc) > doc_sort_key(cur):
                latest[doc["edinetCode"]] = doc
        return latest

    def fetch_extract(self, doc: dict) -> dict:
        doc_id = doc["docID"]
        data = self.api_get(f"https://{HOST}/api/v2/documents/{doc_id}?type=5",
                            "application/zip", "body")
        if len(data) > MAX_BODY or data[:2] != b"PK":
            rec = {"docID": doc_id, "edinetCode": doc["edinetCode"],
                   "error": f"ZIPではない応答（{len(data)} bytes）",
                   "judgement": "保留", "needsReview": True,
                   "flags": {"fetchError": True},
                   "extractedAt": now_jst().isoformat(timespec="seconds")}
        else:
            # 異常ZIP等はdoc単位で捕捉し「保留＋エラー記録」で継続する
            # （cmd_runの連続エラー5件停止に数える）。解凍後サイズ過大の
            # StopErrorだけは安全のため伝播させる。
            rec = extract_or_error(doc_id, data)
            rec.setdefault("edinetCode", doc["edinetCode"])
            rec["zipBytes"] = len(data)
            rec["extractedAt"] = now_jst().isoformat(timespec="seconds")
        rec["listMeta"] = {k: doc.get(k) for k in
                           ("docTypeCode", "docDescription", "submitDateTime",
                            "periodStart", "periodEnd", "secCode")}
        with open(POOL_DIR / "extractions.jsonl", "a", encoding="utf-8") as f:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
            f.flush()
            os.fsync(f.fileno())
        self.extractions[doc_id] = rec
        return rec

    # ------------------------------------------------------------ recorded
    def recorded_companies(self) -> list[dict]:
        """js/data.js（読み取りのみ）から既収録のid・名称・出典docIDを読む。"""
        script = (
            "global.window={};require(process.argv[1]);"
            "console.log(JSON.stringify(window.COMPANIES.map(c=>({id:c.id,name:c.name,"
            "listed:c.listed,sourceUrls:c.sourceUrls||[]}))));"
        )
        out = subprocess.run(["node", "-e", script, str(ROOT / "js" / "data.js")],
                             capture_output=True, text=True, timeout=60)
        if out.returncode != 0:
            raise RuntimeError(f"data.js読み取り失敗: {out.stderr[:300]}")
        companies = json.loads(out.stdout)
        for c in companies:
            c["docIDs"] = sorted(set(re.findall(r"S100[A-Z0-9]+",
                                                " ".join(c["sourceUrls"]))))
        return companies

    def recorded_match_map(self) -> dict:
        """edinetCode -> 既収録情報。docID一致を優先し、次に正規化名称・別名一致。

        誤紐づけ防止:
        - 母集団内で正規化名称が重複する会社（例: バッファロー6676/3352）は
          名称一致を使わない（docID一致のみ）。
        - 既収録側で同じ正規化キーを持つものも名称一致に使わない。
        - docIDで既に紐づいた既収録idへ、別会社が名称一致で重ねて紐づかない。
        """
        from collections import Counter
        recorded = self.recorded_companies()
        by_doc = {}
        key_owners = {}
        for c in recorded:
            for d in c["docIDs"]:
                by_doc[d] = c
            for key in recorded_name_keys(c):
                key_owners.setdefault(key, set()).add(c["id"])
        by_key = {}
        for c in recorded:
            for key in recorded_name_keys(c):
                if len(key_owners[key]) == 1:
                    by_key[key] = c
        companies = (self.codelist or {}).get("companies", [])
        pop_name_counts = Counter(normalize_name(c["name"]) for c in companies)
        latest = self.latest_doc_per_company()
        match = {}
        matched_ids = set()
        for comp in companies:  # 第1パス: docID一致（最優先・一意）
            doc = latest.get(comp["edinetCode"])
            if doc and doc["docID"] in by_doc:
                hit = by_doc[doc["docID"]]
                match[comp["edinetCode"]] = {"recordedId": hit["id"],
                                             "recordedName": hit["name"], "via": "docID"}
                matched_ids.add(hit["id"])
        for comp in companies:  # 第2パス: 名称・別名一致（重複名称は使わない）
            code = comp["edinetCode"]
            if code in match:
                continue
            key = normalize_name(comp["name"])
            if pop_name_counts[key] > 1:
                continue
            hit = by_key.get(key)
            if hit and hit["id"] not in matched_ids:
                via = "name" if key == normalize_name(hit["name"]) else "alias"
                match[code] = {"recordedId": hit["id"], "recordedName": hit["name"],
                               "via": via}
                matched_ids.add(hit["id"])
        return match

    # ------------------------------------------------------------ pool build
    def build_pool(self, write: bool = True) -> dict:
        latest = self.latest_doc_per_company()
        match = self.recorded_match_map()
        scan_complete = len(self.state["scannedDates"]) >= 365
        rows = []
        for comp in self.codelist["companies"]:
            code = comp["edinetCode"]
            doc = latest.get(code)
            ext = self.extractions.get(doc["docID"]) if doc else None
            if ext:
                judgement = ext.get("judgement", "保留")
                needs_review = bool(ext.get("needsReview"))
            elif doc:
                judgement, needs_review = "未取得", False
            else:
                judgement = "保留（有報未発見）" if scan_complete else "未発見（スキャン途中）"
                needs_review = scan_complete
            rows.append({
                "edinetCode": code,
                "secCode": comp["secCode"],
                "name": comp["name"],
                "industry": comp["industry"],
                "fiscalYearEnd": comp["fiscalYearEnd"],
                "consolidated": comp["consolidated"],
                "judgement": judgement,
                "needsReview": needs_review,
                "avgSalaryManYen": ext.get("avgSalaryManYen") if ext else None,
                "maxPersonnelSalaryManYen": (ext.get("maxPersonnelSalaryManYen")
                                             if ext else None),
                "employeesNonConsolidated": ext.get("employeesNonConsolidated") if ext else None,
                "avgAge": ext.get("avgAge") if ext else None,
                "hqPrefCity": ext.get("hqPrefCity") if ext else None,
                "listedExchange": ext.get("listedExchange") if ext else None,
                "excludedProMarket": bool(ext and (ext.get("flags") or {}).get("proMarketMention")),
                "flags": ext.get("flags") if ext else None,
                "latestDoc": ({"docID": doc["docID"], "docTypeCode": doc["docTypeCode"],
                               "submitDateTime": doc.get("submitDateTime"),
                               "periodEnd": effective_period_end(doc) or None}
                              if doc else None),
                "sourceUrl": (f"https://disclosure2dl.edinet-fsa.go.jp/searchdocument/pdf/"
                              f"{doc['docID']}.pdf" if doc else None),
                "recorded": match.get(code),
            })
        pool = {
            "builtAt": now_jst().isoformat(timespec="seconds"),
            "window": [self.state["windowStart"], self.state["windowEnd"]],
            "population": len(rows),
            "companies": rows,
        }
        if write:
            atomic_write_json(POOL_DIR / "pool.json", pool)
        return pool

    def summary(self, pool: dict) -> dict:
        rows = pool["companies"]
        from collections import Counter
        judgements = Counter(r["judgement"] for r in rows)
        flag_counts = Counter()
        for r in rows:
            for k, v in (r.get("flags") or {}).items():
                if v:
                    flag_counts[k] += 1
        scanned = len(self.state["scannedDates"])
        extracted = sum(1 for r in rows if r["latestDoc"]
                        and r["latestDoc"]["docID"] in self.extractions)
        with_doc = sum(1 for r in rows if r["latestDoc"])
        complete = (scanned >= 365
                    and all(r["judgement"] not in ("未取得", "未発見（スキャン途中）")
                            for r in rows))
        return {
            "window": pool["window"],
            "population": len(rows),
            "scannedDates": scanned,
            "unscannedDates": 365 - scanned,
            "companiesWithDoc": with_doc,
            "extractedLatest": extracted,
            "judgements": dict(judgements),
            "needsReview": sum(1 for r in rows if r["needsReview"]),
            "flagCounts": dict(flag_counts.most_common()),
            "recordedMatched": sum(1 for r in rows if r["recorded"]),
            "recordedMatchedUnique": len({r["recorded"]["recordedId"]
                                           for r in rows if r["recorded"]}),
            "maxPersonnelNote": sum(1 for r in rows if (r.get("flags") or {})
                                    .get("hasMaxPersonnelSubsidiaryNote")),
            "maxPersonnelParsed": sum(1 for r in rows if (r.get("flags") or {})
                                      .get("maxPersonnelSalaryParsed")),
            "excludedProMarket": sum(1 for r in rows if r["excludedProMarket"]),
            "listedExchangeUnknown": sum(1 for r in rows
                                         if r["latestDoc"] and r["judgement"] not in
                                         ("未取得",) and not r["listedExchange"]),
            "todayRequests": self.state["dailyCounts"].get(self.today_key(), {}),
            "complete": complete,
        }


# ---------------------------------------------------------------- extraction
def note_fragments(text: str) -> list[str]:
    if not text:
        return []
    flat = re.sub(r"\s+", " ", text)
    frags = []
    for sent in re.split(r"(?<=。)", flat):
        s = sent.strip()
        if any(k in s for k in ("女性", "育児休業", "賃金の差異", "賃金額の差異")):
            continue
        if any(k in s for k in ("平均年間給与", "年間平均給与", "平均年齢", "算出",
                                "最大人員", "最も従業員数が多い", "持株会社",
                                "記載を省略", "省略しております")):
            if 0 < len(s) <= 400:
                frags.append(s)
    return frags[:8]


def recorded_name_keys(company: dict) -> set:
    """既収録会社の照合キー（正規化名称＋別名マップ）。"""
    keys = {normalize_name(company["name"])}
    for alias in RECORDED_ALIASES.get(company["id"], []):
        keys.add(normalize_name(alias))
    return keys


def effective_period_end(doc: dict) -> str:
    """実効期末日。訂正報告書（130）は一覧APIのperiodEndがnullのため、
    書類名末尾の期間表記「…(2025/04/01－2026/03/31)」から期末日を補う。"""
    if doc.get("periodEnd"):
        return doc["periodEnd"]
    m = re.search(r"[－\-](\d{4}/\d{2}/\d{2})\)\s*$", doc.get("docDescription") or "")
    return m.group(1).replace("/", "-") if m else ""


def doc_sort_key(doc: dict):
    return (effective_period_end(doc), doc.get("submitDateTime") or "",
            doc.get("docTypeCode") or "")


# 最大人員会社の標準表形式:
# 「…平均年間給与（円）平均年間給与の対前事業年度増減率（％）
#   141（4）36.55.46,165,9222.3（注）…」
# データ行は 従業員数（臨時）平均年齢 平均勤続年数 平均年間給与 増減率 が
# 区切りなしで連結される。年齢・勤続は小数1桁（36.5 / 5.4）か
# 「37歳8ヶ月」「10年0ヶ月」形式。給与は直後の増減率と連結するが、
# カンマ区切りの給与数値として切り分ける（増減率は給与の後に残る）。
# 年齢・勤続は小数1桁が標準だが2桁表記（41.21歳・17.64年）もある。
# 連結表記では正規表現のバックトラックで切り分ける。
_AGE_RE = r"(?:\d{2}\.\d{1,2}|\d+歳(?:\d+ヶ?月)?)"
_SERVICE_RE = r"(?:\d{1,2}\.\d{1,2}|\d+年(?:\d+ヶ?月)?)"
_MAX_ROW_RE = re.compile(
    r"(\d[\d,]*)\s*(?:\([\d,]+\)|〔[\d,]+〕|\[[\d,]+\])?\s*"
    # 給与はカンマ3桁区切りを厳密に取る（直後に連結する増減率の整数部を食わない）
    + _AGE_RE + r"\s*" + _SERVICE_RE + r"\s*(\d{1,3}(?:,\d{3})+|\d+)")
_MAX_HEADER_RE = re.compile(
    r"平均年間給与\((円|千円|百万円|万円)\)"
    r"(?:平均年間給与の対前事業年度増減率\(%\))?")


def parse_max_personnel_salary(notes) -> tuple:
    """salaryNotesから最大人員会社の平均年間給与を抽出する。

    返り値は (給与円 or None, 従業員数 or None)。標準表形式を主とし、
    「平均年間給与は○○円」の叙述形式をフォールバックとする。
    表に複数社並ぶ場合（最大人員会社等の状況）は従業員数が最大の行を採る。
    誤読防止のため、抽出できても要確認フラグは維持する（目視併記前提）。
    """
    for frag in notes or []:
        if "最大人員" not in frag and "最も従業員数が多い" not in frag:
            continue
        text = unicodedata.normalize("NFKC", frag)
        header = _MAX_HEADER_RE.search(text)
        if header:
            unit = UNIT_MULTIPLIER[header.group(1)]
            segment = text[header.end():].split("(注)")[0]
            rows = []
            for m in _MAX_ROW_RE.finditer(segment):
                employees = int(m.group(1).replace(",", ""))
                yen = float(m.group(2).replace(",", "")) * unit
                if employees > 0 and 500_000 <= yen <= 40_000_000:
                    rows.append((employees, yen))
            if rows:
                employees, yen = max(rows, key=lambda t: t[0])
                return yen, employees
        m = re.search(r"平均年間給与[^0-9]{0,20}([0-9][0-9,]*)\s*(千円|百万円|万円|円)",
                      text)
        if m:
            yen = float(m.group(1).replace(",", "")) * UNIT_MULTIPLIER[m.group(2)]
            if 500_000 <= yen <= 40_000_000:
                return yen, None
    return None, None


def compute_needs_review(flags: dict, judgement: str) -> bool:
    return bool(
        flags.get("duplicateConflict") or flags.get("unitUnknown")
        or flags.get("unitConverted") or flags.get("contextMismatch")
        or flags.get("salaryOutOfRange") or flags.get("ageOutOfRange")
        or flags.get("nearBoundary") or flags.get("proMarketMention")
        or flags.get("listedExchangeUnknown") or flags.get("hqParseFailed")
        or flags.get("hasMaxPersonnelSubsidiaryNote")  # 抽出できても目視併記前提
        or (flags.get("smallNonConsolidated") and judgement == "450万円以上")
        or judgement == "保留")


def rederive_record(rec: dict) -> dict:
    """キャッシュ済み抽出証跡を現行ロジックで再導出する（API取得なし・冪等）。

    salaryNotesからの最大人員会社給与、本店住所からの都道府県市区町村、
    円値での450万円境界判定、needsReview（上場取引所不明・本店解析失敗を含む）
    を保存済み項目だけから計算し直す。
    """
    if rec.get("error"):
        rec["judgement"] = "保留"
        rec["needsReview"] = True
        return rec
    flags = rec.setdefault("flags", {})
    if rec.get("addressRegisteredHQ"):
        rec["hqPrefCity"] = parse_hq(rec["addressRegisteredHQ"])
    flags["hqParseFailed"] = rec.get("hqPrefCity") is None
    flags["listedExchangeUnknown"] = not rec.get("listedExchange")
    yen, employees = parse_max_personnel_salary(rec.get("salaryNotes"))
    if yen is not None:
        rec["maxPersonnelSalaryYen"] = yen
        rec["maxPersonnelSalaryManYen"] = man_yen(yen)
        rec["maxPersonnelEmployees"] = employees
        flags["hasMaxPersonnelSubsidiaryNote"] = True
    flags["maxPersonnelSalaryParsed"] = rec.get("maxPersonnelSalaryYen") is not None
    flags["maxPersonnelSalaryNeedsReview"] = bool(
        flags.get("hasMaxPersonnelSubsidiaryNote"))
    salary_yen = rec.get("avgAnnualSalaryYen")
    rec["avgSalaryManYen"] = man_yen(salary_yen)
    flags["nearBoundary"] = (salary_yen is not None
                             and abs(salary_yen - SALARY_THRESHOLD_YEN) <= NEAR_BOUNDARY_YEN)
    flags["salaryOutOfRange"] = (salary_yen is not None
                                 and not (2_000_000 <= salary_yen <= 40_000_000))
    if salary_yen is None or flags.get("contextMismatch"):
        rec["judgement"] = "保留"
    elif salary_yen >= SALARY_THRESHOLD_YEN:
        rec["judgement"] = "450万円以上"
    else:
        rec["judgement"] = "450万円未満"
    rec["needsReview"] = compute_needs_review(flags, rec["judgement"])
    return rec


def extract_or_error(doc_id: str, data: bytes) -> dict:
    """異常ZIP等をdoc単位で捕捉し「保留＋エラー記録」レコードを返す。

    解凍後サイズ過大のStopErrorは安全のため伝播させる（run全体を止める）。
    それ以外の例外は呼び出し側で連続エラーとして数える。
    """
    try:
        return extract_from_zip(doc_id, data)
    except StopError:
        raise
    except Exception as e:  # BadZipFile・CSV破損・欠落キー等
        return {"docID": doc_id,
                "error": f"抽出失敗: {type(e).__name__}: {e}"[:300],
                "judgement": "保留", "needsReview": True,
                "flags": {"fetchError": True, "extractError": True},
                "sourceUrl": ("https://disclosure2dl.edinet-fsa.go.jp/"
                              f"searchdocument/pdf/{doc_id}.pdf")}


def extract_from_zip(doc_id: str, data: bytes) -> dict:
    z = zipfile.ZipFile(io.BytesIO(data))
    if sum(i.file_size for i in z.infolist()) > 256 * 1024 * 1024:
        raise StopError(f"{doc_id}: 解凍後サイズ過大。停止して確認すること")
    rows = []
    files = []
    for info in z.infolist():
        if not info.filename.lower().endswith(".csv"):
            continue
        files.append({"name": info.filename, "bytes": info.file_size})
        text = z.read(info).decode("utf-16", errors="replace")
        parsed = list(csv.reader(io.StringIO(text), delimiter="\t"))
        rows.extend(r for r in parsed[1:] if len(r) >= 9)

    def find(el, ctx=None):
        return [r for r in rows if r[0] == el and (ctx is None or r[2] == ctx)]

    out = {"docID": doc_id, "csvFiles": files, "csvRows": len(rows),
           "sourceUrl": f"https://disclosure2dl.edinet-fsa.go.jp/searchdocument/pdf/{doc_id}.pdf"}
    conflicts = {}
    for key, el in SINGLE.items():
        vals = sorted({r[8].strip() for r in find(el) if r[8].strip()})
        if len(vals) > 1:
            conflicts[key] = vals
        out[key] = vals[0] if vals else None
    out["hqPrefCity"] = parse_hq(out.get("addressRegisteredHQ"))
    consolidated_prepared = (out.get("consolidatedPrepared") or "").lower() == "true"

    def numeric(el, ctx):
        """同一要素・同一コンテキストの複数値は無言採用せず競合として返す。"""
        vals = sorted({r[8].strip() for r in find(el, ctx) if r[8].strip() not in ("", "－", "-")})
        if not vals:
            return None, vals
        if len(vals) > 1:
            conflicts[f"{el.split(':')[-1]}@{ctx}"] = vals
            return None, vals
        try:
            return float(vals[0].replace(",", "")), vals
        except ValueError:
            conflicts[f"{el.split(':')[-1]}@{ctx}"] = vals
            return None, vals

    # 従業員数: 連結=CurrentYearInstant、単体=..._NonConsolidatedMember。
    # 非連結提出会社ではCurrentYearInstant自体が単体値。
    emp_cons, _ = numeric(EMP_EL, "CurrentYearInstant")
    emp_noncons, _ = numeric(EMP_EL, "CurrentYearInstant_NonConsolidatedMember")
    if not consolidated_prepared and emp_noncons is None:
        emp_noncons = emp_cons
        emp_cons = None
    out["employeesConsolidated"] = emp_cons
    out["employeesNonConsolidated"] = emp_noncons

    # 平均年間給与: 単体コンテキストを正とする。単位を検証し、円以外は換算＋フラグ。
    salary_rows = find(SALARY_EL, "CurrentYearInstant_NonConsolidatedMember")
    salary_context = "CurrentYearInstant_NonConsolidatedMember"
    if not salary_rows and not consolidated_prepared:
        salary_rows = find(SALARY_EL, "CurrentYearInstant")
        salary_context = "CurrentYearInstant（非連結提出会社の単体）"
    salary_yen = None
    unit_seen = None
    unit_converted = False
    unit_unknown = False
    if salary_rows:
        vals = sorted({r[8].strip() for r in salary_rows if r[8].strip() not in ("", "－", "-")})
        units = sorted({(r[7].strip() or r[6].strip()) for r in salary_rows})
        unit_seen = units
        if len(vals) > 1:
            conflicts[f"AverageAnnualSalary@{salary_context}"] = vals
        elif vals:
            unit = salary_rows[0][7].strip()
            if unit in UNIT_MULTIPLIER:
                salary_yen = float(vals[0].replace(",", "")) * UNIT_MULTIPLIER[unit]
                unit_converted = unit != "円"
            else:
                unit_unknown = True
    out["salaryContext"] = salary_context if salary_rows else None
    out["salaryUnit"] = unit_seen
    out["avgAnnualSalaryYen"] = salary_yen
    out["avgSalaryManYen"] = man_yen(salary_yen)
    out["avgAge"], _ = numeric(AGE_EL, "CurrentYearInstant_NonConsolidatedMember")
    if out["avgAge"] is None and not consolidated_prepared:
        out["avgAge"], _ = numeric(AGE_EL, "CurrentYearInstant")
    out["avgServiceYears"], _ = numeric(SERVICE_EL, "CurrentYearInstant_NonConsolidatedMember")
    if out["avgServiceYears"] is None and not consolidated_prepared:
        out["avgServiceYears"], _ = numeric(SERVICE_EL, "CurrentYearInstant")
    out["otherSalaryElements"] = sorted({r[0] for r in rows
                                         if "AverageAnnualSalary" in r[0] and r[0] != SALARY_EL
                                         and "ChangeFromPrevious" not in r[0]})
    # 上場取引所（TOKYO PRO Market除外判定の材料。ホワイトリスト項目のみ）
    exchange_vals = sorted({r[8].strip() for r in find(EXCHANGE_EL) if r[8].strip()})
    # 株式種類ごとの行で「－」「非上場」が併記される場合は実取引所を正とする
    real_exchange = [v for v in exchange_vals if v not in ("－", "-", "非上場")]
    if real_exchange:
        exchange_vals = real_exchange
    if len(exchange_vals) > 1:
        conflicts["listedExchange"] = exchange_vals
    out["listedExchange"] = exchange_vals[0] if exchange_vals else None
    texts = find(TEXT_EL)
    text = texts[0][8] if texts else ""
    # PRO Market言及は表紙・従業員テキスト等のTextBlock内のみ探す
    pro_mention = ("PRO" in (out["listedExchange"] or "")
                   or any(("TOKYO PRO" in r[8] or "プロマーケット" in r[8])
                          for r in rows if r[0].endswith("TextBlock")))
    out["employeesTextBlockChars"] = len(text)
    out["salaryNotes"] = note_fragments(text)
    # 最大人員会社の平均年間給与（標準表形式をテキスト抽出。取れなければ
    # null。抽出できても要確認フラグ付きで目視併記前提を維持する）
    max_personnel_salary, max_personnel_employees = parse_max_personnel_salary(
        out["salaryNotes"])
    out["maxPersonnelSalaryYen"] = max_personnel_salary
    out["maxPersonnelSalaryManYen"] = man_yen(max_personnel_salary)
    out["maxPersonnelEmployees"] = max_personnel_employees

    flags = {
        "salaryMissing": salary_yen is None and not conflicts,
        "duplicateConflict": bool(conflicts),
        "unitConverted": unit_converted,
        "unitUnknown": unit_unknown,
        "nonConsolidatedFiler": not consolidated_prepared,
        "contextMismatch": bool(find(SALARY_EL, "CurrentYearInstant"))
                           and consolidated_prepared and not salary_rows,
        "smallNonConsolidated": (emp_noncons is not None and emp_noncons < 100),
        "hasMaxPersonnelSubsidiaryNote": any(k in text for k in ("最大人員", "最も従業員数が多い")),
        "maxPersonnelSalaryParsed": max_personnel_salary is not None,
        "mentionsHoldingCompany": "持株会社" in text,
        "mentionsOmission": any(k in text for k in ("記載を省略", "省略しております", "省略しています")),
        "salaryOutOfRange": (salary_yen is not None
                             and not (2_000_000 <= salary_yen <= 40_000_000)),
        "ageOutOfRange": (out["avgAge"] is not None and not (20 <= out["avgAge"] <= 65)),
        "hqParseFailed": out.get("hqPrefCity") is None,
        "nearBoundary": (salary_yen is not None
                         and abs(salary_yen - SALARY_THRESHOLD_YEN) <= NEAR_BOUNDARY_YEN),
        "listedExchangeUnknown": not out["listedExchange"],
        "maxPersonnelSalaryNeedsReview": any(
            k in text for k in ("最大人員", "最も従業員数が多い")),
        "proMarketMention": pro_mention,
        "otherSalaryElements": bool(out["otherSalaryElements"]),
    }
    out["conflicts"] = conflicts
    out["flags"] = flags
    if salary_yen is None or flags["contextMismatch"]:
        out["judgement"] = "保留"
    elif salary_yen >= SALARY_THRESHOLD_YEN:  # 境界は円値で比較
        out["judgement"] = "450万円以上"
    else:
        out["judgement"] = "450万円未満"
    out["needsReview"] = compute_needs_review(flags, out["judgement"])
    return out


# ---------------------------------------------------------------- commands
def acquire_lock():
    """排他ロックを取る。取れなければNone（呼び出し側で停止を報告する）。"""
    POOL_DIR.mkdir(exist_ok=True)
    lock_fd = open(POOL_DIR / ".lock", "w")
    try:
        fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        lock_fd.close()
        return None
    return lock_fd


def cmd_run(args) -> int:
    pool = Pool(args.interval)
    lock_fd = acquire_lock()
    if lock_fd is None:
        print(json.dumps({"stopped": True, "reason": "別プロセス実行中（ロック取得失敗）"},
                         ensure_ascii=False))
        return 3
    budget = min(args.budget, DAILY_CAP, pool.remaining_today())
    started = now_jst()
    list_results = []
    body_done = 0
    body_errors = 0
    consecutive_errors = 0
    try:
        if budget <= 0:
            raise StopError(f"本日の取得上限到達（{pool.today_key()} 合計{pool.today_total()}件）")
        pool.ensure_codelist()
        # 書類一覧スキャン（集中日優先）。残り予算は本体へ。
        list_quota = min(args.list_quota, budget - sum(pool.run_counts.values()))
        for ds in pool.priority_dates()[:max(0, list_quota)]:
            list_results.append(pool.scan_date(ds))
        # 本体取得: 未収録優先、決定論的ハッシュ順（代表性のある順序で進む）
        latest = pool.latest_doc_per_company()
        match = pool.recorded_match_map()
        candidates = []
        for comp in pool.codelist["companies"]:
            doc = latest.get(comp["edinetCode"])
            if doc and doc["docID"] not in pool.extractions:
                recorded = comp["edinetCode"] in match
                order = hashlib.sha256(comp["edinetCode"].encode()).hexdigest()
                candidates.append((recorded, order, doc))
        candidates.sort(key=lambda t: (t[0], t[1]))
        for _, _, doc in candidates:
            if sum(pool.run_counts.values()) >= budget:
                break
            rec = pool.fetch_extract(doc)
            body_done += 1
            if rec.get("error"):
                body_errors += 1
                consecutive_errors += 1
                if consecutive_errors >= 5:
                    raise StopError("本体取得エラーが5件連続。停止して確認すること")
            else:
                consecutive_errors = 0
        pool.state["stopped"] = None
    except StopError as e:
        pool.state["stopped"] = {"reason": str(e),
                                 "at": now_jst().isoformat(timespec="seconds")}
        pool.save_state()
        built = pool.build_pool() if pool.codelist else None
        print(json.dumps({"stopped": True, "reason": str(e),
                          "runRequests": pool.run_counts,
                          "summary": pool.summary(built) if built else None},
                         ensure_ascii=False, indent=2))
        return 2
    built = pool.build_pool()
    summary = pool.summary(built)
    elapsed = round((now_jst() - started).total_seconds(), 1)
    run_log = {"at": started.isoformat(timespec="seconds"), "budget": budget,
               "requests": pool.run_counts, "listScanned": len(list_results),
               "bodyFetched": body_done, "bodyErrors": body_errors,
               "elapsedSeconds": elapsed, "summary": summary}
    pool.state["runs"] = (pool.state.get("runs") or [])[-29:] + [
        {k: run_log[k] for k in ("at", "budget", "requests", "elapsedSeconds")}]
    pool.save_state()
    with open(POOL_DIR / "progress.log", "a", encoding="utf-8") as f:
        f.write(json.dumps(run_log, ensure_ascii=False) + "\n")
    print(json.dumps({"stopped": False, **run_log,
                      "listDates": [r["date"] for r in list_results]},
                     ensure_ascii=False, indent=2))
    return 0


def cmd_status(args) -> int:
    pool = Pool(args.interval)
    if not pool.codelist:
        print(json.dumps({"initialized": False,
                          "window": [pool.state["windowStart"], pool.state["windowEnd"]]},
                         ensure_ascii=False, indent=2))
        return 0
    built = pool.build_pool(write=False)  # statusは読み取り専用（pool.jsonを書き換えない）
    print(json.dumps({"summary": pool.summary(built),
                      "stopped": pool.state.get("stopped"),
                      "codelistFetchedAt": pool.codelist["fetchedAt"]},
                     ensure_ascii=False, indent=2))
    return 0


def cmd_rederive(args) -> int:
    """キャッシュ済み証跡を現行ロジックで再導出して保存する（API取得なし）。

    extractions.jsonlとpool.jsonをロック下で書き換える。日次カウンタは増えない。
    """
    pool = Pool(args.interval)
    lock_fd = acquire_lock()
    if lock_fd is None:
        print(json.dumps({"stopped": True, "reason": "別プロセス実行中（ロック取得失敗）"},
                         ensure_ascii=False))
        return 3
    if not pool.codelist:
        print(json.dumps({"initialized": False}, ensure_ascii=False, indent=2))
        return 0
    ev = POOL_DIR / "extractions.jsonl"
    tmp = ev.with_suffix(".jsonl.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        for rec in pool.extractions.values():
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, ev)
    built = pool.build_pool()
    print(json.dumps({"rederived": len(pool.extractions), "apiRequests": 0,
                      "summary": pool.summary(built)},
                     ensure_ascii=False, indent=2))
    return 0


def cmd_recorded(args) -> int:
    pool = Pool(args.interval)
    recorded = pool.recorded_companies()
    with_doc = [c for c in recorded if c["docIDs"]]
    result = {"recordedTotal": len(recorded), "withDocID": len(with_doc),
              "uniqueDocIDs": len({d for c in recorded for d in c["docIDs"]}),
              "withoutDocID": [{"id": c["id"], "name": c["name"], "listed": c["listed"]}
                               for c in recorded if not c["docIDs"]]}
    if pool.codelist:
        match = pool.recorded_match_map()
        matched_ids = {m["recordedId"] for m in match.values()}
        result["matchedToPopulation"] = len(match)
        result["unmatchedRecorded"] = [
            {"id": c["id"], "name": c["name"], "listed": c["listed"]}
            for c in recorded if c["id"] not in matched_ids]
        # 名称・別名一致で証券コードを付けられる見通し
        # （母集団内で重複する正規化名称は誤紐づけ防止のため使わない）
        from collections import Counter
        pop_name_counts = Counter(normalize_name(c["name"])
                                  for c in pool.codelist["companies"])
        pop_keys = {normalize_name(c["name"]) for c in pool.codelist["companies"]
                    if pop_name_counts[normalize_name(c["name"])] == 1}
        result["secCodeByName"] = sum(
            1 for c in recorded if recorded_name_keys(c) & pop_keys)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p_run = sub.add_parser("run", help="上限内で取得→判定→状態保存→進捗ログ")
    p_run.add_argument("--budget", type=int, default=180,
                       help="今回のリクエスト上限（既定180、1日上限200で頭打ち）")
    p_run.add_argument("--list-quota", type=int, default=25,
                       help="うち書類一覧スキャンに使う件数（既定25）")
    for p in (p_run, sub.add_parser("status"), sub.add_parser("recorded"),
              sub.add_parser("rederive")):
        p.add_argument("--interval", type=float, default=2.0,
                       help="リクエスト間隔秒（下限2秒に固定）")
    args = ap.parse_args()
    return {"run": cmd_run, "status": cmd_status, "recorded": cmd_recorded,
            "rederive": cmd_rederive}[args.cmd](args)


if __name__ == "__main__":
    raise SystemExit(main())
