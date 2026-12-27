#!/usr/bin/env python3
"""業績推移（売上系3期・営業利益・営業利益率）の機械抽出（フェーズ2）。

取得済み有報全文キャッシュ（.pool/*full.json、公開リポジトリ外）だけを使い、
EDINET APIの新規取得はしない（1日自主上限200件は日次取得が使用するため）。

抽出元:
  - 売上系: 「主要な経営指標等の推移」（連結優先、無ければ提出会社単体）の
    売上高／売上収益／営業収益等。ラベルは原文のまま保持する。
  - 営業利益: 同じ経営指標表に営業利益行があれば直近3期、無ければ
    対応する損益計算書（連結／単体を売上と一致させる）から直近2期。

厳格な妥当性チェック（1つでも外れたら該当値を採用しない）:
  - 単位（百万円／千円／億円）が原文に明示された場合のみ百万円へ換算する。
  - 決算年月が3期以上あり、直近3期が12か月間隔で、最新期が表紙の
    事業年度末と一致すること。値の個数が期数と一致し、直近3期が正の値。
  - 損益計算書由来の営業利益は、計算書の単位明示・前/当期の期末年月が
    売上直近2期と一致し、かつ損益計算書の売上系2期が経営指標表の売上と
    突合できた場合のみ採用する（単位・連結単体・期の取り違え検出）。
  - 営業利益率は上記突合済みの場合のみ算出し、-100%未満または100%超は
    異常範囲として利益率だけ除外する（営業利益自体は突合済みなら残す）。
  - 金融業（銀行・保険・証券・その他金融、職種軸「金融」）は売上・
    営業利益の概念が異なるため原則除外する（経常収益等へ読み替えない）。

出力:
  - js/financials.js（window.COMPANY_FINANCIALS_META / COMPANY_FINANCIALS）
  - tools/FINANCIALS.md（方法・カバー率・除外内訳・照合サンプル・リスク）
サイト本体（index.html, js/app.js, js/logic.js, js/data.js, js/metrics.js）は
変更しない。収録企業とキャッシュの照合は、id=sec-XXXX の証券コードと、
sourceUrls 内の EDINET docID の2経路のみ（推測照合はしない）。
"""
import collections
import glob
import json
import pathlib
import re
import subprocess
import unicodedata

ROOT = pathlib.Path(__file__).resolve().parent.parent
CHECKED_AT = "2026-12-28"
UNIT_FACTOR = {"百万円": 1.0, "千円": 0.001, "億円": 100.0}  # -> 百万円
SALES_LABELS = ["売上高及び営業収益", "売上高", "売上収益", "営業収益", "営業収入",
                "営業総収入", "事業収益", "完成工事高"]
FINANCIAL_INDUSTRY = re.compile(r"銀行|保険|証券|その他金融|^金融$|金融業")

NUM_TOKEN = re.compile(
    r"(?:(?:△|▲)\s*|-)?(?:[0-9]{1,3}(?:,\s?[0-9]{3})+|[0-9]+)(?:\.[0-9]+)?"
    r"|－|—|―|(?<![0-9])-(?![0-9])")


def parse_nums(text):
    """数値トークン列を float/None のリストにする（△は負、－は欠損）。"""
    text = re.sub(r"(\d)\.\s+(\d)", r"\1.\2", text)  # "16. 0" -> "16.0"
    vals = []
    for tok in NUM_TOKEN.findall(text):
        t = tok.replace(",", "").replace(" ", "").strip()
        if t in ("－", "—", "―", "-", ""):
            vals.append(None)
            continue
        neg = t.startswith(("△", "▲", "-"))
        t = t.lstrip("△▲-")
        try:
            v = float(t)
        except ValueError:
            continue
        vals.append(-v if neg else v)
    return vals


def is_num_line(text):
    """行全体が数値トークン（と注記記号）だけか。"""
    text = re.sub(r"(\d)\.\s+(\d)", r"\1.\2", text)
    rest = NUM_TOKEN.sub("", text)
    rest = re.sub(r"[※\s,、()（）\-%]", "", rest)
    return rest == "" and bool(NUM_TOKEN.search(text))


def round1(v):
    if v is None:
        return None
    r = round(v + 1e-9, 1)
    return 0.0 if r == 0 else r  # -0.0 を出さない


def ym_to_int(ym):
    y, m = ym.split("-")
    return int(y) * 12 + int(m)


# ---------------------------------------------------------------- 企業とキャッシュ
def load_companies():
    out = subprocess.check_output(
        ["node", "-e",
         'global.window={};require("./js/data.js");'
         'console.log(JSON.stringify(window.COMPANIES))'],
        cwd=ROOT, text=True)
    return json.loads(out)


def load_cache():
    cache = {}
    for f in sorted(glob.glob(str(ROOT / ".pool/*full.json"))):
        for code, v in json.load(open(f, encoding="utf-8")).items():
            cache.setdefault(code, v)  # 同一コード重複は最初のファイル優先
    return cache


def match_companies(companies, cache):
    """companyId -> (証券コード, 照合経路)。sec-id と docID のみ。"""
    doc2code = {v.get("docID"): k for k, v in cache.items() if v.get("docID")}
    matched = {}
    for c in companies:
        if c["id"].startswith("sec-") and c["id"][4:] in cache:
            matched[c["id"]] = (c["id"][4:], "sec-id")
            continue
        for u in c.get("sourceUrls") or []:
            m = re.search(r"/(S[0-9A-Z]+)\.pdf", u or "")
            if m and m.group(1) in doc2code:
                matched[c["id"]] = (doc2code[m.group(1)], "docID")
                break
    return matched


def is_financial(company):
    return ("金融" in (company.get("jobAxes") or [])
            or bool(FINANCIAL_INDUSTRY.search(company.get("industry") or "")))


# ---------------------------------------------------------------- 経営指標表
def indicator_section(text):
    """(basis, section_text) を返す。連結優先、無ければ単体。無ければ (None, None)。"""
    head = text[:40000]
    # 連結: (1)連結経営指標等 / (1)当連結会計年度…主要な経営指標等
    m = re.search(r"\(1\)[^\n]*連結[^\n]*経営指標", head)
    if m:
        rest = head[m.end():]
        end = re.search(r"\(2\)[^\n]*(?:提出会社|事業年度|当社)|第2\s*【事業の状況】|2\s*【沿革】", rest)
        return "連結", rest[:end.start()] if end else rest
    # 単体: (2)提出会社の経営指標等 / 当社の…主要な経営指標等
    m = re.search(r"(?:\(2\)\s*)?(?:提出会社の経営指標等|当社の[^\n]*主要な経営指標等)", head)
    if m:
        rest = head[m.end():]
        end = re.search(r"第2\s*【事業の状況】|2\s*【沿革】", rest)
        return "単体", rest[:end.start()] if end else rest
    # 連結子会社がなく (1)(2) の区別自体がない提出会社（単体）
    m = re.search(r"主要な経営指標等の推移】?", head)
    if m:
        rest = head[m.end():]
        if "決算年月" in rest[:3000]:
            end = re.search(r"第2\s*【事業の状況】|2\s*【沿革】", rest)
            return "単体", rest[:end.start()] if end else rest
    return None, None


ERA_OFFSET = {"令和": 2018, "平成": 1988}


def find_ym(text):
    """西暦・和暦の年月を YYYY-MM リストで返す（出現順）。"""
    out = []
    for m in re.finditer(r"(?:(令和|平成)\s*(\d{1,2})|(\d{4}))年\s*(\d{1,2})月", text):
        if m.group(1):
            y = ERA_OFFSET[m.group(1)] + int(m.group(2))
        else:
            y = int(m.group(3))
        out.append(f"{y}-{int(m.group(4)):02d}")
    return out


def parse_periods(section):
    lines = section.splitlines()
    for i, line in enumerate(lines):
        if "決算年月" in line:
            periods = find_ym(line)
            src = [line.strip()]
            # 決算年月が複数行に割れている形式（1行1期）を補う
            j = i + 1
            while len(periods) < 5 and j < len(lines):
                nxt = lines[j].strip()
                j += 1
                if not nxt:
                    continue
                ym = find_ym(nxt)
                if ym and re.fullmatch(r"(?:令和|平成)?\s*\d{1,4}年\s*\d{1,2}月", nxt):
                    periods += ym
                    src.append(nxt)
                else:
                    break
            if periods:
                return periods, " / ".join(src)
    return [], None


def find_label_row(section, labels):
    """経営指標表から label 行を探す。

    対応形式:
      売上高 (百万円) 1,000 2,000 … / 売上高 百万円 1,000 … /
      (前行が単位のみ) 営業収益 1,000 … / 売上高 (千円) の次行に数値 /
      売上高(注)2 (百万円) … / 連結売上高 …
    戻り値: dict(label, unit, values, line) or None。単位明示が無い行は返さない。
    """
    lines = [ln.strip() for ln in section.splitlines()]
    label_alt = "|".join(labels)
    pat = re.compile(
        rf"^(?:連結)?({label_alt})\s*(?:\(注\)\s*[0-9]*)?\s*"
        rf"(?:\(\s*(百万円|千円|億円)\s*\)|(百万円|千円|億円))?\s*(.*)$")
    for i, line in enumerate(lines):
        m = pat.match(line)
        if not m:
            continue
        label = m.group(1)
        unit = m.group(2) or m.group(3)
        rest = (m.group(4) or "").strip()
        # ラベル直後に日本語が続く行（説明文・比率行など）は対象外
        if rest and not is_num_line(rest):
            continue
        if unit is None:
            # 前の非空行が単位のみ（例: 百万円 / 営業収益 1,031,103 …）
            prev = next((lines[j] for j in range(i - 1, max(-1, i - 4), -1)
                         if lines[j]), "")
            if prev in UNIT_FACTOR:
                unit = prev
            else:
                continue
        if rest:
            values = parse_nums(rest)
            src_line = line
        else:
            # 数値が次行にある形式
            nxt = next((lines[j] for j in range(i + 1, min(len(lines), i + 4))
                        if lines[j]), "")
            if not is_num_line(nxt):
                continue
            values = parse_nums(nxt)
            src_line = line + " / " + nxt
        if len(values) >= 3:
            return {"label": label, "unit": unit, "values": values, "line": src_line}
    return None


OP_LABELS = ["営業利益又は営業損失", "営業損失又は営業利益", "営業利益", "営業損失"]


def find_indicator_op(section, n_periods):
    """経営指標表内の営業利益行（単位明示・値数=期数の場合のみ）。"""
    lines = [ln.strip() for ln in section.splitlines()]
    pat = re.compile(
        r"^(営業利益又は営業損失|営業損失又は営業利益|営業利益|営業損失)"
        r"(?:\(△(?:損失)?\))?\s*(?:\(\s*(百万円|千円|億円)\s*\)|(百万円|千円|億円))?\s*(.*)$")
    for i, line in enumerate(lines):
        m = pat.match(line)
        if not m:
            continue
        unit = m.group(2) or m.group(3)
        rest = (m.group(4) or "").strip()
        if rest and not is_num_line(rest):
            continue
        if unit is None:
            prev = next((lines[j] for j in range(i - 1, max(-1, i - 4), -1)
                         if lines[j]), "")
            if prev in UNIT_FACTOR:
                unit = prev
            else:
                continue
        if not rest:
            nxt = next((lines[j] for j in range(i + 1, min(len(lines), i + 4))
                        if lines[j]), "")
            if not is_num_line(nxt):
                continue
            rest, line = nxt, line + " / " + nxt
        values = parse_nums(rest)
        if len(values) != n_periods:
            continue
        if m.group(1) == "営業損失":
            values = [(-abs(v) if v is not None else None) for v in values]
        factor = UNIT_FACTOR[unit]
        return {"unit": unit, "line": line,
                "values": [v * factor if v is not None else None for v in values]}
    return None


# ---------------------------------------------------------------- 損益計算書
def pl_section(text, basis):
    """対応する損益計算書セクション。連結売上に単体PLは使わない（逆も同様）。"""
    if basis == "連結":
        heads = [r"【連結損益計算書】", r"【連結損益及び包括利益計算書】",
                 r"【連結包括利益計算書】"]
        ends = [r"【連結包括利益計算書】", r"【連結株主資本等変動計算書】",
                r"【連結持分変動計算書】", r"【連結キャッシュ・フロー計算書】"]
    else:
        heads = [r"【損益計算書】"]
        ends = [r"【株主資本等変動計算書】", r"【キャッシュ・フロー計算書】",
                r"【貸借対照表】"]
    best = None
    for h in heads:
        m = re.search(h, text)
        if m and (best is None or m.start() < best[0]):
            best = (m.start(), m.end(), h)
    if not best:
        return None, None
    sec = text[best[1]:best[1] + 30000]
    cut = len(sec)
    for e in ends:
        if e == best[2]:
            continue
        mm = re.search(e, sec)
        if mm:
            cut = min(cut, mm.start())
    return sec[:cut], best[2]


def pl_unit(section):
    head = section[:2500]
    m = re.search(r"\(単位[:：]?\s*(百万円|千円|億円)\)", head)
    if m:
        return m.group(1)
    m = re.search(r"金額\(\s*(百万円|千円|億円)\s*\)", head)
    if m:
        return m.group(1)
    # 列見出しが単位のみの行（例: 百万円 百万円）
    for line in head.splitlines():
        toks = line.strip().split()
        if toks and all(t in UNIT_FACTOR for t in toks):
            return toks[0]
    return None


def pl_period_ends(section):
    head = section[:3000]
    ends = []
    for m in re.finditer(r"至\s*((?:令和|平成)?\s*\d{1,4}年\s*\d{1,2}月)\s*\d{1,2}日", head):
        ym = find_ym(m.group(1))
        if ym:
            ends.append(ym[0])
    return ends


def pl_row_values(section, labels):
    """損益計算書内の label 行から前/当期の2値を取る。

    注記番号の混入（例: 営業利益(△損失) 5 814 △22,336）と、
    百分比の混入（例: 営業利益 657,125 16.0 567,323 13.7、米国基準）は
    形式が一意に決まる場合のみ解釈する。それ以外は None（採用しない）。
    戻り値: (values2, line, label) or (None, line_or_None, label_or_None)
    """
    label_alt = "|".join(labels)
    pat = re.compile(
        rf"^(?:連結)?({label_alt})(?:\(△(?:損失)?\))?\s*"
        rf"(?:※[0-9]+(?:\s*,\s*※?[0-9]+)*)?\s+(.+)$")
    for raw in section.splitlines():
        line = raw.strip()
        m = pat.match(line)
        if not m:
            continue
        rest = m.group(2).strip()
        if not is_num_line(rest):
            continue
        # 注記参照（※1、※6,14,15 等）は金額ではないため除去する
        rest_clean = re.sub(r"※\s*[0-9]+(?:\s*,\s*※?\s*[0-9]+)*", " ", rest)
        # 注記番号列（例: 6,17,28 / 6, 27）が金額に先行する形式も除去する
        # （金額の桁区切りはカンマ+3桁のため、カンマ+1〜2桁の列と区別できる）
        rest_clean = re.sub(r"^\s*[0-9]{1,2}(?:\s*,\s*[0-9]{1,2})+\s+(?=[△▲0-9])",
                            " ", rest_clean)
        vals = parse_nums(rest_clean)
        label = m.group(1)
        if len(vals) == 2 and all(v is not None for v in vals):
            return vals, line, label
        # 注記番号（小さい正の整数、または「5, 20」のような番号列）が先行
        if len(vals) in (3, 4) and all(v is not None for v in vals):
            head_vals, tail = vals[:-2], vals[-2:]
            if all(0 < v <= 99 and v == int(v) for v in head_vals):
                return tail, line, label
        # 金額・百分比の交互（米国基準等）: 値, %, 値, %
        if len(vals) == 4 and all(v is not None for v in vals):
            if abs(vals[1]) <= 100 and abs(vals[3]) <= 100 and \
                    abs(vals[0]) > 100 and abs(vals[2]) > 100:
                return [vals[0], vals[2]], line, label
        return None, line, label
    return None, None, None


# ---------------------------------------------------------------- 1社の抽出
def extract(code, entry):
    """戻り値 dict。ok=False の場合は reason を持つ。"""
    text = unicodedata.normalize("NFKC", entry.get("full") or "")
    result = {"code": code, "docID": entry.get("docID"), "ok": False}
    cover = re.search(r"【事業年度】[^\n]*至\s*((?:令和|平成)?\s*\d{1,4}年\s*\d{1,2}月)", text[:3000])
    cover_end = find_ym(cover.group(1))[0] if cover and find_ym(cover.group(1)) else None
    result["coverEnd"] = cover_end
    if "有価証券報告書の訂正報告書" in text[:2000] and "主要な経営指標" not in text[:40000]:
        result["reason"] = "訂正報告書キャッシュのみ（経営指標表なし）"
        return result
    basis, section = indicator_section(text)
    if not section:
        result["reason"] = "経営指標セクションなし"
        return result
    result["basis"] = basis
    periods, period_line = parse_periods(section)
    result["periodLine"] = period_line
    if len(periods) < 3:
        result["reason"] = "決算年月を3期分取得できず"
        return result
    last3 = periods[-3:]
    if cover_end and last3[-1] != cover_end:
        result["reason"] = f"最新期({last3[-1]})が表紙の事業年度末({cover_end})と不一致"
        return result
    gaps = [ym_to_int(last3[i + 1]) - ym_to_int(last3[i]) for i in range(2)]
    if gaps != [12, 12]:
        result["reason"] = f"直近3期の間隔が12か月でない（{last3}）"
        return result
    # 決算期変更の移行期（例: 12月決算->3月決算で15か月）だと最古期の
    # 期間長が12か月でなく推移が歪むため除外する（IFRS移行日列による
    # 11か月間隔は移行期ではないため対象外）
    if len(periods) >= 4 and ym_to_int(periods[-3]) - ym_to_int(periods[-4]) > 12:
        result["reason"] = "決算期変更等で直近3期最古の期間長が12か月超の疑い"
        return result
    row = find_label_row(section, SALES_LABELS)
    if not row:
        result["reason"] = "売上系ラベル・単位明示行を取得できず"
        return result
    if len(row["values"]) != len(periods):
        result["reason"] = (f"売上系の値数({len(row['values'])})と期数"
                            f"({len(periods)})が不一致")
        return result
    factor = UNIT_FACTOR[row["unit"]]
    sales_all = [v * factor if v is not None else None for v in row["values"]]
    sales3 = sales_all[-3:]
    if any(v is None or v <= 0 for v in sales3):
        result["reason"] = "直近3期の売上系に欠損または非正の値"
        return result
    if min(sales3) < 10:  # 10百万円未満は単位取り違えの疑いが強い
        result["reason"] = "売上系が10百万円未満（単位取り違えの疑い）"
        return result
    result.update(ok=True, salesLabel=row["label"], salesUnit=row["unit"],
                  salesLine=row["line"], periods=last3, sales=sales3,
                  op=[None, None, None], opSource=None, opNote=None,
                  evidence={"periodLine": period_line, "salesLine": row["line"]})

    # --- 営業利益: 経営指標表内行（3期）を優先
    ind_op = find_indicator_op(section, len(periods))
    pl, pl_head = pl_section(text, basis)
    pl_info = None
    if pl:
        unit = pl_unit(pl)
        ends = pl_period_ends(pl)
        # 売上突合は経営指標表と同じラベルを優先し、建設業等の内訳形式では
        # 売上高合計・完成工事高の順に探す（内訳の部分値を合計と誤認しない）
        sales_pl, sales_pl_line = None, None
        for cand in [result["salesLabel"], result["salesLabel"] + "合計",
                         "売上高合計", "完成工事高"] + SALES_LABELS:
            vals, line, _ = pl_row_values(pl, [cand])
            if vals:
                sales_pl, sales_pl_line = vals, line
                break
            if line and sales_pl_line is None:
                sales_pl_line = line
        op_pl, op_pl_line, op_label = pl_row_values(pl, OP_LABELS)
        if op_label == "営業損失" and op_pl:
            op_pl = [-abs(v) for v in op_pl]
        pl_info = {"head": pl_head, "unit": unit, "ends": ends,
                   "sales": sales_pl, "salesLine": sales_pl_line,
                   "op": op_pl, "opLine": op_pl_line, "opLabel": op_label}
        result["evidence"].update(
            plHead=pl_head, plUnit=unit, plEnds=ends,
            plSalesLine=sales_pl_line, plOpLine=op_pl_line)

    def pl_cross_ok():
        """PLの単位・期・売上突合がすべて通るか。(可否, 理由)"""
        if not pl_info:
            return False, f"{basis}損益計算書セクションなし"
        if not pl_info["unit"]:
            return False, "損益計算書の単位明示なし"
        if pl_info["ends"][-2:] != last3[-2:]:
            return False, f"損益計算書の期末年月{pl_info['ends']}が売上直近2期と不一致"
        if not pl_info["sales"]:
            return False, "損益計算書の売上系行を一意に取得できず"
        f = UNIT_FACTOR[pl_info["unit"]]
        for pl_v, ind_v in zip(pl_info["sales"], sales3[-2:]):
            tol = max(2.0, abs(ind_v) * 0.005)
            if abs(pl_v * f - ind_v) > tol:
                return False, "損益計算書の売上系が経営指標表と突合不一致"
        return True, None

    cross_ok, cross_reason = pl_cross_ok()
    result["plCrossOk"] = cross_ok
    result["plCrossReason"] = cross_reason

    if ind_op:
        op3 = ind_op["values"][-3:]
        # PL突合が可能な場合は直近2期がPL営業利益とも一致することを要求
        if cross_ok and pl_info["op"]:
            f = UNIT_FACTOR[pl_info["unit"]]
            mismatch = any(abs(a - b * f) > max(2.0, abs(a) * 0.005)
                           for a, b in zip(op3[-2:], pl_info["op"]))
            if mismatch:
                result["opNote"] = "経営指標表の営業利益が損益計算書と不一致のため営業利益を除外"
                return result
        result["op"] = op3
        result["opSource"] = "経営指標表"
        result["evidence"]["opLine"] = ind_op["line"]
        return result

    if not cross_ok:
        result["opNote"] = cross_reason + "のため営業利益を除外"
        return result
    if not pl_info["op"]:
        result["opNote"] = ("損益計算書に営業利益ラベル行なし"
                            "（営業活動に係る利益等の別名称は読み替えない）")
        return result
    f = UNIT_FACTOR[pl_info["unit"]]
    result["op"] = [None] + [v * f for v in pl_info["op"]]
    result["opSource"] = "損益計算書"
    result["evidence"]["opLine"] = pl_info["opLine"]
    return result


def margins_of(rec):
    out = []
    for sales, op in zip(rec["sales"], rec["op"]):
        if op is None or not sales:
            out.append(None)
            continue
        m = op / sales * 100
        out.append(round1(m) if -100 <= m <= 100 else None)
    return out


# ---------------------------------------------------------------- メイン
def main():
    companies = load_companies()
    cache = load_cache()
    matched = match_companies(companies, cache)
    by_id = {c["id"]: c for c in companies}

    # コード単位で1回だけ抽出し、照合できた企業エントリへ割り当てる
    extracted = {}
    for code in sorted({code for code, _ in matched.values()}):
        extracted[code] = extract(code, cache[code])

    financials = {}
    exclusions = collections.Counter()
    exclusion_examples = collections.defaultdict(list)
    op_exclusions = collections.Counter()
    included_recs = {}  # companyId -> rec

    for c in companies:
        cid = c["id"]
        if cid not in matched:
            exclusions["キャッシュなし（証券コード・docIDで照合できず）"] += 1
            continue
        code, _via = matched[cid]
        if is_financial(c):
            exclusions["金融業のため除外（売上・営業利益の概念が異なる）"] += 1
            exclusion_examples["金融業"].append((cid, c["name"], code))
            continue
        rec = extracted[code]
        if not rec["ok"]:
            exclusions[rec["reason"]] += 1
            exclusion_examples[rec["reason"]].append((cid, c["name"], code))
            continue
        margins = margins_of(rec)
        periods = []
        for ym, sales, op, margin in zip(rec["periods"], rec["sales"],
                                         rec["op"], margins):
            y, mo = ym.split("-")
            periods.append({
                "label": f"{y}年{int(mo)}月期",
                "sales": round1(sales),
                "operatingProfit": round1(op),
                "operatingMargin": margin,
            })
        if rec["opSource"] is None:
            op_exclusions[rec["opNote"]] += 1
        elif any(op is not None and mg is None
                 for op, mg in zip(rec["op"], margins)):
            op_exclusions["営業利益率は異常範囲（-100%未満/100%超）のため利益率のみ除外"] += 1
        financials[cid] = {
            "salesLabel": rec["salesLabel"],
            "basis": rec["basis"],
            "securitiesCode": code,
            "periods": periods,
            "sourceNote": (
                f"有価証券報告書（EDINET {rec['docID']}）主要な経営指標等の推移"
                f"（{rec['basis']}、{rec['salesLabel']}、原文単位{rec['salesUnit']}）"
                + (f"および{rec['basis']}損益計算書の営業利益" if rec["opSource"] == "損益計算書"
                   else "の営業利益" if rec["opSource"] == "経営指標表" else "")
                + "から機械抽出。値は百万円に正規化（原文の百万円未満切捨て等を含む）"),
            "checkedAt": CHECKED_AT,
        }
        included_recs[cid] = rec

    total = len(companies)
    cov = {
        "sales3y": len(financials),
        "operatingProfitAny": sum(
            1 for v in financials.values()
            if any(p["operatingProfit"] is not None for p in v["periods"])),
        "operatingProfit3y": sum(
            1 for v in financials.values()
            if all(p["operatingProfit"] is not None for p in v["periods"])),
        "operatingMarginAny": sum(
            1 for v in financials.values()
            if any(p["operatingMargin"] is not None for p in v["periods"])),
        "cacheMatched": len(matched),
        "cacheUniqueCodes": len(cache),
    }
    meta = {
        "source": ("取得済み有価証券報告書全文キャッシュ（EDINET）から機械抽出。"
                   "売上系は主要な経営指標等の推移（連結優先）、営業利益は経営指標表"
                   "または対応する損益計算書（単位・期・売上突合済みの場合のみ）。"
                   "金融業は除外。未収録は未確認であり、推測で埋めていない"),
        "generatedBy": "tools/build-financials.py",
        "unit": "百万円（operatingMarginは%）",
        "total": total,
        "coverage": cov,
        "checkedAt": CHECKED_AT,
    }
    out_js = (
        "// 業績推移（売上系直近3期・営業利益・営業利益率）の構造化データ（フェーズ2、2026-12-28）\n"
        "// tools/build-financials.py が取得済み有報全文キャッシュから生成する。手で編集しない。\n"
        "// 値は百万円。operatingProfit/operatingMargin の null は未確認・除外（推測で埋めない）。\n"
        "// salesLabel と basis（連結/単体）は会社ごとに異なるため、会社間で単純比較しないこと。\n"
        "window.COMPANY_FINANCIALS_META = " + json.dumps(meta, ensure_ascii=False, indent=1) + ";\n"
        "window.COMPANY_FINANCIALS = " + json.dumps(financials, ensure_ascii=False) + ";\n")
    (ROOT / "js/financials.js").write_text(out_js, encoding="utf-8")

    # ---- 集計・サンプル照合用データ
    label_counts = collections.Counter(v["salesLabel"] for v in financials.values())
    basis_counts = collections.Counter(v["basis"] for v in financials.values())
    unit_counts = collections.Counter(r["salesUnit"] for r in included_recs.values())
    op_src_counts = collections.Counter(
        r["opSource"] or "なし" for r in included_recs.values())
    latest_counts = collections.Counter(
        r["periods"][-1] for r in included_recs.values())
    margin_vals = [p["operatingMargin"] for v in financials.values()
                   for p in v["periods"] if p["operatingMargin"] is not None]
    extreme = [(cid, by_id[cid]["name"], financials[cid]["periods"])
               for cid, r in included_recs.items()
               if any(op is not None and abs(op / s * 100) > 100
                      for op, s in zip(r["op"], r["sales"]))]
    dup_codes = [code for code, n in collections.Counter(
        code for code, _ in matched.values()).items() if n > 1]

    sample = pick_sample(financials, included_recs, by_id, exclusion_examples)
    md = build_md(total, cov, exclusions, op_exclusions, label_counts,
                  basis_counts, unit_counts, op_src_counts, latest_counts,
                  margin_vals, extreme, dup_codes, sample, financials, by_id,
                  matched, included_recs)
    (ROOT / "tools/FINANCIALS.md").write_text(md, encoding="utf-8")

    print(json.dumps({
        "total": total, "coverage": cov,
        "labels": dict(label_counts), "basis": dict(basis_counts),
        "salesUnits": dict(unit_counts), "opSources": dict(op_src_counts),
        "exclusions": dict(exclusions), "opExclusions": dict(op_exclusions),
        "latestPeriods": dict(sorted(latest_counts.items())),
        "marginRange": [min(margin_vals), max(margin_vals)] if margin_vals else None,
        "extremeMarginCompanies": [e[0] for e in extreme],
        "duplicateCodes": dup_codes,
        "sampleIds": [s[0] for s in sample],
    }, ensure_ascii=False, indent=1))


def pick_sample(financials, included_recs, by_id, exclusion_examples):
    """層化して照合サンプルを選ぶ（決定的）。(companyId, 選定理由) のリスト。"""
    picked, seen = [], set()

    def add(cid, why):
        if cid and cid not in seen:
            seen.add(cid)
            picked.append((cid, why))

    def first(pred):
        for cid in sorted(included_recs):
            if pred(cid, included_recs[cid]):
                return cid
        return None

    add(first(lambda cid, r: r["code"] == "2354"), "フェーズ1で単位不一致だった千円表記（損益計算書の単位明示で解決）")
    add(first(lambda cid, r: r["salesUnit"] == "千円" and r["opSource"] == "損益計算書"), "千円表記・損益計算書由来の営業利益")
    add(first(lambda cid, r: r["salesUnit"] == "億円"), "億円表記")
    add(first(lambda cid, r: r["salesLabel"] == "売上収益"), "IFRS・売上収益ラベル")
    add(first(lambda cid, r: r["salesLabel"] == "営業収益"), "営業収益ラベル")
    add(first(lambda cid, r: r["basis"] == "単体"), "提出会社単体（連結なし）")
    add(first(lambda cid, r: r["opSource"] == "経営指標表"), "経営指標表に営業利益行があり3期取得")
    add(first(lambda cid, r: r["op"][-1] is not None and r["op"][-1] < 0), "直近営業赤字")
    add(first(lambda cid, r: r["opSource"] is None), "営業利益を除外（売上のみ採用）")
    add(first(lambda cid, r: r["basis"] == "連結" and r["salesLabel"] == "売上高"
              and r["salesUnit"] == "百万円"), "標準形（連結・売上高・百万円）")
    # 残りは証券コード順に間引いて補う
    rest = sorted(included_recs)
    step = max(1, len(rest) // 6)
    for cid in rest[::step]:
        if len(picked) >= 14:
            break
        add(cid, "コード順の補充サンプル")
    return picked[:14]


def esc(text):
    return (text or "").replace("|", "｜").replace("\n", " ")


def build_md(total, cov, exclusions, op_exclusions, label_counts, basis_counts,
             unit_counts, op_src_counts, latest_counts, margin_vals, extreme,
             dup_codes, sample, financials, by_id, matched, included_recs):
    def pct(n):
        return f"{n / total * 100:.1f}%"

    lines = []
    lines.append("# 業績推移の機械抽出（フェーズ2、2026-12-28）")
    lines.append("")
    lines.append("生成: `tools/build-financials.py`（本ファイルと `js/financials.js` を同時生成）。"
                 "サイト本体（index.html, js/app.js, js/logic.js, js/data.js, js/metrics.js）は未変更。"
                 "EDINET APIの新規取得はしていない（1日自主上限200件は日次取得が使用）。"
                 "取得済み有報全文キャッシュ（`.pool/*full.json` 7ファイル）だけを使った。")
    lines.append("")
    lines.append("## 結論（表示可否）")
    lines.append("")
    lines.append(f"- 収録{total:,}社中、売上系直近3期を検証付きで抽出できたのは "
                 f"**{cov['sales3y']}社（{pct(cov['sales3y'])}）**。営業利益（1期以上）"
                 f"{cov['operatingProfitAny']}社、営業利益率（1期以上）{cov['operatingMarginAny']}社。"
                 "カバー率が低い主因は抽出失敗ではなく、キャッシュ自体が"
                 f"{cov['cacheMatched']}社分（照合可能分）しかないこと。")
    lines.append("- **表示は条件付きで可**。ただし全社に揃った指標として見せず、"
                 "未収録は「未確認」と明示し、売上ラベル（売上高／売上収益／営業収益）と"
                 "連結／単体、決算期、単位（百万円）を併記すること。営業利益は原則"
                 "直近2期のみ（3期前は null）であることも表示側で前提にすること。"
                 "金融業は意図的に未収録。")
    lines.append("- 逆に、ラベル・連結単体・決算期を伏せた会社間ランキングや、"
                 "利益率の単純比較への流用は不可（概念と会計基準が会社ごとに異なる）。")
    lines.append("")
    lines.append("## 方法")
    lines.append("")
    lines.append("1. 照合: 収録企業とキャッシュを、id=`sec-XXXX` の証券コード、"
                 "または sourceUrls 内の EDINET docID でのみ照合（推測照合なし）。"
                 f"照合できたのは {cov['cacheMatched']}社（キャッシュ内ユニーク"
                 f"{cov['cacheUniqueCodes']}コード中、収録企業に対応するもの）。"
                 f"同一コードに複数エントリ（slug版と sec-版の重複収録）が対応する"
                 f"ケースが {len(dup_codes)}コードあり、両エントリに同じ値を割り当てた。")
    lines.append("2. 売上系: 「主要な経営指標等の推移」（連結優先、無ければ提出会社単体）から"
                 "売上高／売上収益／営業収益／営業収入／営業総収入／事業収益／完成工事高／売上高及び営業収益を、"
                 "原文ラベル保持で直近3期抽出。単位（百万円／千円／億円）が"
                 "明示された行だけを百万円へ換算する。")
    lines.append("3. 営業利益: 経営指標表に営業利益行があれば3期、無ければ対応する"
                 "損益計算書（連結売上には連結PL、単体売上には単体PL）から直近2期。"
                 "「営業活動に係る利益」「事業利益」等の別名称は営業利益へ読み替えない。")
    lines.append("4. 妥当性チェック（外れたら該当値を採用しない）:")
    lines.append("   - 決算年月3期以上、直近3期が12か月間隔、最新期＝表紙の事業年度末、"
                 "値数＝期数、直近3期の売上は正の値かつ10百万円以上。")
    lines.append("   - 損益計算書由来の営業利益は、計算書の単位明示、前/当期の期末年月が"
                 "売上直近2期と一致、かつ損益計算書の売上系2期が経営指標表の売上と"
                 "突合（許容差 max(2百万円, 0.5%)）できた場合のみ採用。"
                 "フェーズ1で単位不一致として除外した25社型の問題は、"
                 "この単位明示＋突合で検出・解決する。")
    lines.append("   - 営業利益率は突合済みの場合のみ算出。-100%未満／100%超は異常範囲として"
                 "利益率だけ除外する（赤字自体はあり得るため、突合済みの営業利益は残す）。")
    lines.append("   - 金融業（職種軸「金融」、または業種が銀行・保険・証券・その他金融）は"
                 "経常収益等へ読み替えず原則除外。")
    lines.append("5. 出力形式は metrics.js に倣い、`window.COMPANY_FINANCIALS_META` と "
                 "`window.COMPANY_FINANCIALS = {companyId: {salesLabel, basis, "
                 "securitiesCode, periods: [{label, sales, operatingProfit, "
                 "operatingMargin}], sourceNote, checkedAt}}`。値は百万円、"
                 "operatingMargin は %、null は未確認・除外。")
    lines.append("")
    lines.append("## カバー率と内訳")
    lines.append("")
    fin_n = exclusions.get("金融業のため除外（売上・営業利益の概念が異なる）", 0)
    nonfin_matched = cov['cacheMatched'] - fin_n
    lines.append(f"- 売上系3期: {cov['sales3y']}/{total:,}社（{pct(cov['sales3y'])}）"
                 f"／キャッシュ照合可能・非金融 {nonfin_matched}社中では "
                 f"{cov['sales3y'] / nonfin_matched * 100:.1f}%")
    lines.append(f"- 営業利益1期以上: {cov['operatingProfitAny']}社"
                 f"（うち3期揃い {cov['operatingProfit3y']}社）／"
                 f"営業利益率1期以上: {cov['operatingMarginAny']}社")
    lines.append(f"- 売上ラベル内訳: {dict(label_counts)}")
    lines.append(f"- 連結／単体: {dict(basis_counts)}")
    lines.append(f"- 原文の売上単位内訳: {dict(unit_counts)}")
    lines.append(f"- 営業利益の取得元内訳: {dict(op_src_counts)}")
    lines.append(f"- 最新決算期の分布: {dict(sorted(latest_counts.items()))}"
                 "（キャッシュ取得時点の有報のため、会社ごとに最新期が異なる）")
    if margin_vals:
        lines.append(f"- 営業利益率の範囲: {min(margin_vals)}% 〜 {max(margin_vals)}%"
                     f"（{len(margin_vals)}期分、異常範囲は除外済み）")
    lines.append("")
    lines.append("### 除外理由の内訳（収録全社が分母、1社1理由）")
    lines.append("")
    lines.append("| 理由 | 社数 |")
    lines.append("|---|---:|")
    lines.append(f"| 採用（売上系3期） | {cov['sales3y']} |")
    for reason, n in exclusions.most_common():
        lines.append(f"| {esc(reason)} | {n} |")
    lines.append(f"| 合計 | {total} |")
    lines.append("")
    lines.append("### 採用社の中で営業利益・利益率を除外した理由")
    lines.append("")
    if op_exclusions:
        lines.append("| 理由 | 社数 |")
        lines.append("|---|---:|")
        for reason, n in op_exclusions.most_common():
            lines.append(f"| {esc(reason)} | {n} |")
    else:
        lines.append("なし。")
    if extreme:
        lines.append("")
        lines.append("利益率が異常範囲（-100%未満／100%超）で利益率のみ除外した会社: "
                     + "、".join(f"{name}（{cid}）" for cid, name, _ in extreme)
                     + "。営業利益自体は単位・期・売上突合を通っているため残した。"
                     "大きな営業赤字や、その他の収益を含むIFRS営業利益では"
                     "理論上あり得るが、表示側で利益率を出さないことで誤解を避ける。")
    lines.append("")
    lines.append("## サンプル照合（キャッシュ原文との目視照合）")
    lines.append("")
    lines.append("層化サンプルについて、抽出値と原文行を並べる。照合観点は、"
                 "決算年月・売上ラベル・単位・数値列の対応、損益計算書の単位・"
                 "期末年月・売上突合・営業利益行である。")
    lines.append("")
    for cid, why in sample:
        c = by_id[cid]
        v = financials[cid]
        lines.append(f"### {c['name']}（{cid} / {v['securitiesCode']}）— {why}")
        lines.append("")
        lines.append(f"- 抽出値: {v['salesLabel']}（{v['basis']}） "
                     + "、".join(
                         f"{p['label']} 売上{p['sales']:,}百万円"
                         f"／営業利益{p['operatingProfit'] if p['operatingProfit'] is not None else 'null'}"
                         f"／利益率{p['operatingMargin'] if p['operatingMargin'] is not None else 'null'}"
                         for p in v["periods"]))
        lines.append(f"- 出典注記: {v['sourceNote']}")
        ev = included_recs[cid]["evidence"]
        for key, label in [("periodLine", "原文・決算年月"), ("salesLine", "原文・売上系"),
                           ("plHead", "原文・損益計算書見出し"), ("plSalesLine", "原文・損益計算書売上系"),
                           ("opLine", "原文・営業利益")]:
            if ev.get(key):
                lines.append(f"- {label}: `{esc(str(ev[key]))}`")
        if ev.get("plUnit") or ev.get("plEnds"):
            lines.append(f"- 原文・損益計算書の単位/期末年月: {ev.get('plUnit')} / {ev.get('plEnds')}")
        lines.append("")
    lines.append("目視照合の判定は最終報告に記載する。再生成時は本サンプルが"
                 "自動で更新されるため、監査時は差分と数社の原文再確認を行うこと。")
    lines.append("")
    lines.append("## 誤表示リスクと対策")
    lines.append("")
    lines.append("- **単位取り違え（最大リスク）**: 千円表記を百万円と読むと1000倍になる。"
                 "対策は単位明示行のみ採用＋損益計算書売上との突合。"
                 "売上3期目（最古）は損益計算書に無いため突合できず、"
                 "経営指標表内部の整合（期数・値数・間隔・表紙一致）に依存する。")
    lines.append("- **連結／単体の混同**: 売上と営業利益で基準を一致させ、basis を保持した。"
                 "単体は持株会社等で事業実態と異なる場合があるため表示併記が必須。")
    lines.append("- **ラベル概念の違い**: 売上高（日本基準）・売上収益（IFRS）・"
                 "営業収益（鉄道・電力等）は同列比較できない。ラベル保持で明示する。"
                 "金融業は除外済みだが、リース・クレジット等が「その他金融業」以外に"
                 "分類された会社は残り得る。")
    lines.append("- **組替・非継続事業・決算期変更・M&A**: 経営指標表は組替後の値の場合があり、"
                 "期をまたぐ単純な増減率が実態とずれることがある。12か月間隔チェックで"
                 "決算期変更の一部は除外したが、組替注記までは機械判定していない。")
    lines.append("- **切捨て・丸め**: 原文が百万円未満切捨て／四捨五入のため、"
                 "利益率は小数第1位までの参考値。千円表記は百万円へ換算し小数第1位に丸めた。")
    lines.append("- **鮮度**: キャッシュは取得時点の有報であり、最新決算期は会社ごとに異なる"
                 "（上記分布）。表示時は決算期ラベルを必ず出すこと。"
                 "訂正報告書が後から出た会社は反映されていない可能性がある。")
    lines.append("- **重複収録**: 同一コードの slug版／sec-版エントリには同じ値を入れた。"
                 "重複自体の解消は本作業の範囲外（data.js 未変更）。")
    lines.append("")
    lines.append("## 全社展開に必要なこと")
    lines.append("")
    lines.append("- 本命は XBRL（EDINET type=5）の要素マッピング: 売上系要素"
                 "（jppfs_cor:NetSales、ifrs-full:Revenue 等）と営業利益要素を、"
                 "連結／単体・会計基準・単位（decimals）・期間コンテキスト付きで抽出すれば、"
                 "営業利益も3期以上揃い、テキスト表解析のゆれ（注記番号混入、"
                 "百分比混入、単位の行外れ）を回避できる。要素マッピング表と、"
                 "金融業要素（経常収益等）の別扱い定義が前提。")
    lines.append("- 週次バッチ投入時に併せて抽出する形を推奨: 新規企業の有報取得時に"
                 "本スクリプト相当の抽出（またはXBRL抽出）を回し、"
                 "js/financials.js を再生成する。既収録分の残りは、"
                 "日次取得の自主上限200件/日を圧迫しない範囲で段階的に埋める"
                 "（キャッシュ未照合が最大の欠落要因）。")
    lines.append("- 表示側の前提: 未収録＝未確認表示、ラベル・連結単体・決算期・単位の併記、"
                 "営業利益は直近2期が標準であることの明示、会社間ランキングへの流用禁止。")
    lines.append("- 監査観点: 再生成のたびに除外内訳の急変（単位・突合不一致の増加）を"
                 "確認し、サンプル照合を数社行うこと。")
    lines.append("")
    return "\n".join(lines)


if __name__ == "__main__":
    main()
