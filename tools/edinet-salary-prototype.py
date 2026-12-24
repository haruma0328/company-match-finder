#!/usr/bin/env python3
"""EDINET有報から平均年間給与等を機械抽出する試作（調査用・投入用ではない）。

- 認証は custom.edinet の Secure Vault サロゲート経由（キーは表示・記録しない）。
- 取得は直列のみ。間隔2秒以上。429/403 を検知したら即停止する（リトライしない）。
- 日次上限の迂回防止: edinet-pool.py と同じ .pool/state.json の日次カウンタ
  （1日200件合計）を共有し、送信前に数える。プール未初期化・上限到達・
  プール実行中（ロック取得失敗）の場合は取得せず終了する。
  通常の取得は tools/edinet-pool.py run を使うこと。
- 出力はホワイトリスト項目のみ（事務連絡者氏名・電話番号等の個人情報は出さない）。
- 本体データ(js/data.js)への書き込みは一切しない。結果は標準出力JSONのみ。

使い方:
  python3 tools/edinet-salary-prototype.py extract --doc-id S100Y951 --expected-man-yen 855.8
  python3 tools/edinet-salary-prototype.py sample-recorded [--interval 2]
  python3 tools/edinet-salary-prototype.py list --date 2026-06-26 [--doc-type 120] [--limit 20]
"""
from __future__ import annotations
import argparse, csv, fcntl, io, json, os, re, sys, time, urllib.parse, urllib.request, zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from decimal import Decimal, ROUND_HALF_UP
sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response  # noqa: E402

HOST = "api.edinet-fsa.go.jp"
MAX_BODY = 64 * 1024 * 1024
LAST_REQ = [0.0]
POOL_DIR = Path(__file__).resolve().parent.parent / ".pool"
DAILY_CAP = 200          # edinet-pool.pyと共通の1日上限（全リクエスト合計）
MIN_INTERVAL = 2.0
JST = timezone(timedelta(hours=9))

class StopError(RuntimeError):
    pass

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused, verify the endpoint")

def count_request(url: str) -> None:
    """送信前に .pool/state.json の日次カウンタへ数える（上限迂回防止）。

    edinet-pool.py 実行中はロックが取れず停止する（カウンタの競合・上書き防止）。
    """
    state_path = POOL_DIR / "state.json"
    if not state_path.exists():
        raise StopError("プール未初期化のため取得しない。tools/edinet-pool.py run を使うこと")
    lock_fd = open(POOL_DIR / ".lock", "w")
    try:
        try:
            fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise StopError("edinet-pool.py 実行中（ロック取得失敗）のため取得しない")
        state = json.loads(state_path.read_text(encoding="utf-8"))
        today = datetime.now(JST).date().isoformat()
        day = state.setdefault("dailyCounts", {}).setdefault(
            today, {"list": 0, "body": 0, "codelist": 0, "total": 0})
        if day.get("total", 0) >= DAILY_CAP:
            raise StopError(f"1日上限{DAILY_CAP}件に到達（{today}）。取得しない")
        kind = "list" if "documents.json" in url else "body"
        day[kind] = day.get(kind, 0) + 1
        day["total"] = day.get("total", 0) + 1
        tmp = state_path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(state, ensure_ascii=False, indent=1), encoding="utf-8")
        os.replace(tmp, state_path)
    finally:
        lock_fd.close()

def throttle(interval: float) -> None:
    interval = max(MIN_INTERVAL, interval)
    wait = interval - (time.monotonic() - LAST_REQ[0])
    if LAST_REQ[0] and wait > 0:
        time.sleep(wait)
    LAST_REQ[0] = time.monotonic()

def open_req(url: str, accept: str, interval: float):
    count_request(url)
    throttle(interval)
    req = urllib.request.Request(url, headers={"User-Agent": "Muse", "Accept": accept})
    add_surrogate_to_request(req, "custom.edinet", allowed_hosts=[HOST])
    try:
        return urllib.request.build_opener(NoRedirect()).open(req, timeout=120)
    except urllib.error.HTTPError as e:
        if e.code in (403, 429):
            raise StopError(f"HTTP {e.code}: レート制限/ブロックの可能性。即停止し報告すること") from e
        raise

def check_status_json(data: bytes) -> None:
    """書類取得APIはエラーでもHTTP200でJSONを返す場合があるため本文も検査する。"""
    if data[:1] == b"{":
        try:
            p = json.loads(data.decode("utf-8", "replace"))
        except Exception:
            return
        code = str(p.get("StatusCode") or (p.get("metadata") or {}).get("status") or "")
        if code in ("403", "429"):
            raise StopError(f"API status {code}: {p.get('message') or (p.get('metadata') or {}).get('message')}")
        if code and code != "200":
            raise StopError(f"API status {code}: {p.get('message') or (p.get('metadata') or {}).get('message')}")

# ---- 抽出対象（ホワイトリスト） ----
SALARY_EL = "jpcrp_cor:AverageAnnualSalaryInformationAboutReportingCompanyInformationAboutEmployees"
AGE_EL = "jpcrp_cor:AverageAgeYearsInformationAboutReportingCompanyInformationAboutEmployees"
SERVICE_EL = "jpcrp_cor:AverageLengthOfServiceYearsInformationAboutReportingCompanyInformationAboutEmployees"
EMP_EL = "jpcrp_cor:NumberOfEmployees"
TEXT_EL = "jpcrp_cor:InformationAboutEmployeesTextBlock"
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

def parse_hq(addr: str | None) -> str | None:
    if not addr:
        return None
    m = PREF_RE.match(addr.strip())
    return (m.group(1) + m.group(2)) if m else None

def man_yen(yen: float | None) -> float | None:
    if yen is None:
        return None
    return float((Decimal(str(yen)) / Decimal(10000)).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP))

def note_fragments(text: str) -> list[str]:
    """従業員の状況テキストブロックから算出対象に関わる注記断片だけを抜く。"""
    if not text:
        return []
    flat = re.sub(r"\s+", " ", text)
    frags = []
    for sent in re.split(r"(?<=。)", flat):
        s = sent.strip()
        if any(k in s for k in ("女性", "育児休業", "賃金の差異", "賃金額の差異")):
            continue  # 多様性指標の算出注記は給与の算出対象ではない
        if any(k in s for k in ("平均年間給与", "年間平均給与", "平均年齢", "算出", "最大人員",
                                "最も従業員数が多い", "持株会社", "記載を省略", "省略しております")):
            if 0 < len(s) <= 400:
                frags.append(s)
    return frags[:8]

def extract_from_zip(doc_id: str, data: bytes) -> dict:
    z = zipfile.ZipFile(io.BytesIO(data))
    rows: list[list[str]] = []
    files = []
    for info in z.infolist():
        if not info.filename.lower().endswith(".csv"):
            continue
        files.append({"name": info.filename, "bytes": info.file_size})
        text = z.read(info).decode("utf-16", errors="replace")
        parsed = list(csv.reader(io.StringIO(text), delimiter="\t"))
        rows.extend(r for r in parsed[1:] if len(r) >= 9)
    def find(el: str, ctx: str | None = None) -> list[str]:
        return [r[8].strip() for r in rows if r[0] == el and (ctx is None or r[2] == ctx)]
    out: dict = {"docID": doc_id, "csvFiles": files, "csvRows": len(rows),
                 "sourceUrl": f"https://disclosure2dl.edinet-fsa.go.jp/searchdocument/pdf/{doc_id}.pdf"}
    for key, el in SINGLE.items():
        vals = find(el)
        out[key] = vals[0] if vals else None
    out["hqPrefCity"] = parse_hq(out.get("addressRegisteredHQ"))
    def num(el: str, ctx: str) -> float | None:
        vals = sorted(set(find(el, ctx)))
        out.setdefault("_dupCheck", {})[f"{el.split(':')[-1]}@{ctx}"] = vals
        if not vals or vals[0] in ("", "－", "-"):
            return None
        try:
            return float(vals[0].replace(",", ""))
        except ValueError:
            return None
    out["employeesConsolidated"] = num(EMP_EL, "CurrentYearInstant")
    out["employeesNonConsolidated"] = num(EMP_EL, "CurrentYearInstant_NonConsolidatedMember")
    out["avgAge"] = num(AGE_EL, "CurrentYearInstant_NonConsolidatedMember")
    out["avgServiceYears"] = num(SERVICE_EL, "CurrentYearInstant_NonConsolidatedMember")
    out["avgAnnualSalaryYen"] = num(SALARY_EL, "CurrentYearInstant_NonConsolidatedMember")
    out["avgSalaryManYen"] = man_yen(out["avgAnnualSalaryYen"])
    # 会社独自拡張の平均給与要素が別にあるか（標準要素で取れない場合の手がかり）
    out["otherSalaryElements"] = sorted({r[0] for r in rows
        if "AverageAnnualSalary" in r[0] and r[0] != SALARY_EL
        and "ChangeFromPrevious" not in r[0]})
    texts = find(TEXT_EL)
    text = texts[0] if texts else ""
    out["employeesTextBlockChars"] = len(text)
    out["salaryNotes"] = note_fragments(text)
    out["flags"] = {
        "salaryMissing": out["avgAnnualSalaryYen"] is None,
        "hasMaxPersonnelSubsidiaryNote": any(k in text for k in ("最大人員", "最も従業員数が多い")),
        "mentionsHoldingCompany": "持株会社" in text,
        "mentionsOmission": any(k in text for k in ("記載を省略", "省略しております", "省略しています")),
        "smallNonConsolidated": (out["employeesNonConsolidated"] is not None
                                 and out["employeesNonConsolidated"] < 100),
        "salaryOutOfRange": (out["avgSalaryManYen"] is not None
                             and not (200 <= out["avgSalaryManYen"] <= 4000)),
        "ageOutOfRange": (out["avgAge"] is not None and not (20 <= out["avgAge"] <= 65)),
        "hqParseFailed": out.get("hqPrefCity") is None,  # 例:「大阪市…」と都道府県なし表記
    }
    return out

def fetch_extract(doc_id: str, interval: float) -> dict:
    if not re.fullmatch(r"[A-Za-z0-9]{6,16}", doc_id):
        raise SystemExit(f"--doc-id looks invalid: {doc_id}")
    t0 = time.monotonic()
    with open_req(f"https://{HOST}/api/v2/documents/{doc_id}?type=5",
                  "application/zip", interval) as r:
        data = r.read(MAX_BODY + 1)
    check_status_json(data)
    if len(data) > MAX_BODY or data[:2] != b"PK":
        raise StopError(f"{doc_id}: ZIPではない応答（{len(data)} bytes）。停止して確認すること")
    out = extract_from_zip(doc_id, data)
    out["zipBytes"] = len(data)
    out["fetchSeconds"] = round(time.monotonic() - t0, 2)
    return out

# 既収録サンプル（data.js記録値との照合用。docIDは各社sourceUrlsのEDINET原文）
RECORDED_SAMPLE = [
    ("zozo", "ZOZO", "S100Y951", 855.8),
    ("daiho", "大豊建設", "S100YI2K", 820.0),
    ("mitsubishi-electric", "三菱電機", "S100YD3V", 913.5),
    ("panasonic-holdings", "パナソニックホールディングス", "S100YETA", 988.1),
    ("toyota-motor", "トヨタ自動車", "S100Y8NY", 1006.0),
    ("keyence", "キーエンス", "S100YAHE", 2178.0),
    ("oriental-land", "オリエンタルランド", "S100YCJX", 605.1),
    ("crowdworks", "クラウドワークス", "S100ZPA4", 653.5),
    ("cyberagent", "サイバーエージェント", "S100ZP41", 916.4),
    ("mri", "MRI（三菱総合研究所）", "S100ZNAP", 1217.0),
    ("nri", "NRI（野村総合研究所）", "S100YBM8", 1332.6),
    ("orix", "オリックス", "S100YG5L", 1039.7),
]

def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p1 = sub.add_parser("extract"); p1.add_argument("--doc-id", required=True)
    p1.add_argument("--expected-man-yen", type=float)
    p2 = sub.add_parser("sample-recorded")
    p3 = sub.add_parser("list"); p3.add_argument("--date", required=True)
    p3.add_argument("--doc-type", default="120"); p3.add_argument("--limit", type=int, default=20)
    for p in (p1, p2, p3):
        p.add_argument("--interval", type=float, default=2.0, help="リクエスト間隔秒（既定2）")
    a = ap.parse_args()
    try:
        if a.cmd == "extract":
            out = fetch_extract(a.doc_id, a.interval)
            if a.expected_man_yen is not None:
                out["expectedManYen"] = a.expected_man_yen
                out["match"] = out["avgSalaryManYen"] == a.expected_man_yen
            print(json.dumps(out, ensure_ascii=False, indent=2))
        elif a.cmd == "sample-recorded":
            results = []
            for cid, name, doc_id, expected in RECORDED_SAMPLE:
                out = fetch_extract(doc_id, a.interval)
                got = out["avgSalaryManYen"]
                # 記録値は小数1桁（428社）と整数万円（69社）が混在するため、
                # 整数記録は整数丸め一致も「一致」とし、差分を併記する
                match = got is not None and (got == expected or
                        (float(expected).is_integer() and round(got) == expected))
                out.update({"recordedId": cid, "recordedName": name,
                            "expectedManYen": expected, "diffManYen":
                            (round(got - expected, 1) if got is not None else None),
                            "match": match})
                results.append(out)
                print(f"{name}: 抽出{out['avgSalaryManYen']} / 記録{expected} "
                      f"{'一致' if out['match'] else '不一致'}", file=sys.stderr)
            print(json.dumps({"sample": results,
                              "matched": sum(r["match"] for r in results),
                              "total": len(results)}, ensure_ascii=False, indent=2))
        elif a.cmd == "list":
            q = urllib.parse.urlencode({"date": a.date, "type": 2})
            with open_req(f"https://{HOST}/api/v2/documents.json?{q}",
                          "application/json", a.interval) as r:
                p = read_json_response(r)
            md, res = p.get("metadata") or {}, p.get("results") or []
            if str(md.get("status")) in ("403", "429"):
                raise StopError(f"API status {md.get('status')}: {md.get('message')}")
            filtered = [d for d in res if str(d.get("docTypeCode")) == a.doc_type]
            fields = ("docID", "filerName", "docDescription", "submitDateTime",
                      "secCode", "edinetCode", "csvFlag", "pdfFlag", "periodEnd")
            print(json.dumps({"date": a.date, "status": md.get("status"),
                              "totalCount": (md.get("resultset") or {}).get("count", len(res)),
                              "docType": a.doc_type, "docTypeCount": len(filtered),
                              "documents": [{f: d.get(f) for f in fields}
                                            for d in (filtered if a.limit == 0 else filtered[:a.limit])]},
                             ensure_ascii=False, indent=2))
    except StopError as e:
        print(json.dumps({"stopped": True, "reason": str(e)}, ensure_ascii=False))
        return 2
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
