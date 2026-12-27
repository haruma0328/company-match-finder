#!/usr/bin/env python3
"""業績サマリー機械取得パイロット100社（フェーズ1）。

EDINET APIの1日自主上限200件は日次取得cronが使うため、本パイロットは
既に取得済みの有報全文キャッシュ（.pool/*full.json、公開リポジトリ外）から
「主要な経営指標等の推移」を機械抽出し、要素ラベルのゆれ（売上高/売上収益/
営業収益/経常収益等）と金融業の扱いを検証する。営業利益は経営指標表に
含まれないため、損益計算書部分からの取得可否も併せて測る。
結果は tools/FINANCIAL_PILOT.md と .pool/financial-pilot.json に出す。
表示への反映はしない（誤表示リスク回避、全社展開はXBRL要素マッピングで）。
"""
import json, glob, re, subprocess, collections, pathlib, unicodedata
ROOT = pathlib.Path(__file__).resolve().parent.parent

# 企業データ（id=sec-XXXX のものだけキャッシュと突き合わせ可能）
out = subprocess.check_output(["node", "-e",
  'global.window={};require("./js/data.js");'
  'console.log(JSON.stringify(window.COMPANIES.map(c=>({id:c.id,name:c.name,axes:c.jobAxes,industry:c.industry}))))'],
  cwd=ROOT, text=True)
companies = {c["id"][4:]: c for c in json.loads(out) if c["id"].startswith("sec-")}

cache = {}
for f in sorted(glob.glob(str(ROOT / ".pool/*full.json"))):
    for code, v in json.load(open(f)).items():
        if code in companies and code not in cache:
            cache[code] = v

# 職種軸で層化して100社を決定的に選ぶ
by_axis = collections.defaultdict(list)
for code in sorted(cache):
    by_axis[companies[code]["axes"][0]].append(code)
selected = []
axes = sorted(by_axis)
i = 0
while len(selected) < 100:
    progressed = False
    for ax in axes:
        lst = by_axis[ax]
        if i < len(lst) and len(selected) < 100:
            selected.append(lst[i]); progressed = True
    i += 1
    if not progressed:
        break

NUM = r"(?:△|▲|-)?\s*(?:[0-9]{1,3}(?:,\s?[0-9]{3})+|[0-9]+)(?:\.[0-9]+)?|－|—"
def parse_nums(line):
    vals = []
    for tok in re.findall(NUM, line):
        t = tok.replace(",", "").replace(" ", "").strip()
        if t in ("－", "—", ""):
            vals.append(None); continue
        neg = t.startswith(("△", "▲"))
        t = t.lstrip("△▲-")
        try:
            v = float(t)
        except ValueError:
            continue
        vals.append(-v if neg else v)
    return vals

SALES_LABELS = ["売上高", "売上収益", "営業収益", "経常収益", "保険料等収入"]
def extract(text):
    text = unicodedata.normalize("NFKC", text)
    head = text[:12000]
    # 連結経営指標を優先、無ければ提出会社
    sec = None; basis = None
    m = re.search(r"\(1\)\s*(?:連結経営指標等|当連結会計年度.*?主要な経営指標等)(.*?)(?:\(2\)\s*(?:提出会社|当事業年度)|EDINET提出書類.*?第2【事業の状況】)", head, re.S)
    if m:
        sec, basis = m.group(1), "連結"
    else:
        m = re.search(r"提出会社の経営指標等(.*?)(?:EDINET提出書類.*?第2【事業の状況】|$)", head, re.S)
        if m:
            sec, basis = m.group(1), "単体"
    if not sec:
        return {"ok": False, "reason": "経営指標セクションなし"}
    periods = re.findall(r"(\d{4})年\s*(\d{1,2})月", sec.split("決算年月")[1].split("\n")[0]) if "決算年月" in sec else []
    if len(periods) < 3:  # 銀行等の年度表記
        periods = [(y, "3") for y in re.findall(r"(\d{4})年度", sec)][:4]
        periods = [(str(int(y) + 1), mo) for y, mo in periods]
    result = {"basis": basis, "periods": [f"{y}-{int(mo):02d}" for y, mo in periods]}
    for label in SALES_LABELS:
        mm = re.search(rf"^(?:連結)?{label}\s*\(?\s*(百万円|千円)\s*\)?\s*(.+)$", sec, re.M)
        if mm:
            vals = parse_nums(mm.group(2))
            if len(vals) >= 3:
                if mm.group(1) == "千円":
                    vals = [v / 1000 if v is not None else None for v in vals]
                result.update(salesLabel=label, sales=vals[-3:], unit="百万円")
                break
    mm = re.search(r"^(?:連結)?経常利益\s*\(?\s*(百万円|千円)\s*\)?\s*(.+)$", sec, re.M)
    if mm:
        vals = parse_nums(mm.group(2))
        if mm.group(1) == "千円":
            vals = [v / 1000 if v is not None else None for v in vals]
        if len(vals) >= 3:
            result["ordinaryProfit"] = vals[-3:]
    # 営業利益: 損益計算書（連結優先）から当期・前期の2期分を探す
    op = None
    for mm in re.finditer(r"^営業利益\s*(?:\(注\)[0-9]*)?\s*([0-9△▲, ]+)$", text, re.M):
        vals = parse_nums(mm.group(1))
        vals = [v for v in vals if v is not None]
        if len(vals) >= 2:
            op = vals[-2:]; break
    result["operatingProfit2y"] = op
    result["ok"] = bool(result.get("sales")) and len(result["periods"]) >= 3
    if not result["ok"]:
        result["reason"] = "売上系ラベルまたは決算年月を取得できず"
    return result

rows = []
for code in selected:
    c = companies[code]
    r = extract(cache[code]["full"])
    r.update(code=code, name=c["name"], axis=c["axes"][0], industry=c["industry"],
             docID=cache[code].get("docID"))
    if r.get("sales") and r.get("operatingProfit2y"):
        # 直近2期の営業利益率（売上と同基準かは未検証のため参考値）
        margins = [round(op / s * 100, 1) if s else None
                   for op, s in zip(r["operatingProfit2y"], r["sales"][-2:])]
        # 損益計算書の単位（千円/百万円）が経営指標と違うと利益率が桁違いになる。
        # その場合は値を採用せず単位不一致として記録する（誤表示防止）。
        if any(m is not None and abs(m) > 100 for m in margins):
            r["operatingMargin2y"] = None
            r["operatingUnitMismatch"] = True
        else:
            r["operatingMargin2y"] = margins
    rows.append(r)

ok = [r for r in rows if r["ok"]]
labels = collections.Counter(r.get("salesLabel") for r in ok)
basis = collections.Counter(r.get("basis") for r in ok)
op_ok = [r for r in rows if r.get("operatingProfit2y")]
fails = [r for r in rows if not r["ok"]]
fin = [r for r in rows if r["axis"] == "金融"]
summary = {
    "pilot": len(rows), "salesOk": len(ok), "operatingProfit2yOk": len(op_ok),
    "labels": dict(labels), "basis": dict(basis),
    "operatingMarginOk": sum(1 for r in rows if r.get("operatingMargin2y")),
    "operatingUnitMismatch": sum(1 for r in rows if r.get("operatingUnitMismatch")),
    "financialAxis": {"n": len(fin), "salesOk": sum(1 for r in fin if r["ok"]),
                      "labels": dict(collections.Counter(r.get("salesLabel") for r in fin))},
    "fails": [{"code": r["code"], "name": r["name"], "axis": r["axis"], "reason": r.get("reason")} for r in fails],
}
(ROOT / ".pool/financial-pilot.json").write_text(
    json.dumps({"summary": summary, "rows": rows}, ensure_ascii=False, indent=1), encoding="utf-8")
md = f"""# 業績サマリー機械取得パイロット100社（フェーズ1、2026-12-27）

方法: EDINET APIの1日自主上限200件は日次取得が使うため、新規取得はせず、
取得済み有報全文キャッシュ（.pool/*full.json）から職種軸で層化した100社を選び、
「主要な経営指標等の推移」（連結優先）から売上系・経常利益の直近3期と、
損益計算書から営業利益の直近2期を機械抽出した。生データは
.pool/financial-pilot.json（公開リポジトリ外）。表示への反映はしていない。

## 結果
- 売上系3期の取得成功: {len(ok)}/100社
- 営業利益2期（損益計算書）の取得成功: {len(op_ok)}/100社
- 営業利益率まで妥当（単位一致）: {summary['operatingMarginOk']}/100社、単位不一致を検出して除外: {summary['operatingUnitMismatch']}社
- 売上系ラベル内訳: {dict(labels)}
- 連結/単体: {dict(basis)}
- 金融軸: {summary['financialAxis']}
- 失敗: {summary['fails']}

## 分かったこと・全社展開の課題
- 経営指標表には営業利益が無く、売上・経常利益は5期取れるが営業利益は
  損益計算書から当期・前期の2期のみ。直近3期の営業利益・営業利益率を
  揃えるにはXBRL（EDINET type=5）の要素マッピングが本命。
- 売上系ラベルは売上高が大半だが、IFRSの売上収益・営業収益、金融の
  経常収益等が混在する。ラベル名をそのまま表示し、会社間で単純比較しない。
- 金融・保険は売上・営業利益の概念自体が異なり、経常収益・経常利益等で
  別扱いにする方針が妥当。
- 全社展開は、日次取得の枠を圧迫しないよう、週次バッチ投入時に併せて
  XBRL要素（売上・営業利益、連結/単体・会計基準付き）を抽出する形を推奨。
  既収録2,100社分は取得枠200件/日の範囲で段階的に埋める。
"""
(ROOT / "tools/FINANCIAL_PILOT.md").write_text(md, encoding="utf-8")
print(json.dumps(summary, ensure_ascii=False, indent=1))
