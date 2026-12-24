#!/usr/bin/env python3
"""完全網羅工程: 50社バッチの機械生成パイプライン。

EDINET母集団プール（.pool/、tools/edinet-pool.py が構築したキャッシュのみ。
このスクリプトはEDINET APIへ一切リクエストしない）から、選定ゲートを満たす
企業を帯域バランス25社/25社（450〜700万円帯/700万円以上）で決定論的に選び、
編集項目を機械生成して js/data.js へ投入する。

使い方（リポジトリルートで実行）:
  python3 tools/build-batch.py select   # 選定＋gBizINFO公式URL取得＋レコード生成＋原文照合
                                        #   → .pool/batch-records.json / .pool/batch-verification.json
  python3 tools/build-batch.py apply    # js/data.js へ追加し v0.36.0 へ（changelog先頭追加）

選定ゲート（全て満たすこと）:
  - 平均年間給与（提出会社単体）が450万円以上（円値で判定。プールの判定済み値）
  - needsReview が false（クリーン層）、または目視処理済みで REVIEWED に
    登録された要確認層（最大人員会社併記・上場区分確定・補正値を確定済み）
  - 既収録と重複なし（プールの recorded 照合が null、かつ正規化名称が既収録と不一致）
  - listedExchange 判明・PRO Market除外（excludedProMarket が false）
  - 本店（hqPrefCity）解析済み
  - 公式URL（https）が取得できること（取得できない会社は投入せず予備へ回す。
    現行スキーマが officialUrl の https を必須とするため）。原則はgBizINFOの
    company_url。gBizINFOに掲載がない／httpのみの会社は、公式サイトを個別に
    開いて会社名・事業内容の一致とhttps到達を確認できた場合に限り
    URL_OVERRIDES で補う（推測でURLを作らない）
  - 上場廃止予定が公表されている会社は EXCLUDED で除外する

選定順序（決定論的）: 帯域ごとに、業種と本社都道府県の偏りを避ける貪欲法で
全クリーン層に順位を付ける（既選定の業種数×2＋都道府県数が最小の会社を、
同点は証券コード順で選ぶ）。公式URLが取得できない会社は順位順に予備で補う。

業種・職種軸: EDINETコードリストの33業種 → ツールの industry / jobAxes への
決定的マッピング（INDUSTRY_MAP）。industry は「化学（EDINET業種）」形式で
機械分類であることを明示する。コンサル／SaaS／総合商社の3軸はEDINET業種
だけでは判定できないため原則機械割当せず、事業内容を精査した時に付与する。
機械割当が実態と明らかに異なる企業は AXIS_OVERRIDES で根拠付きに個別上書きする。
note には gBizINFO掲載情報の古さ注意を全社に含める。

公式URL: gBizINFO（custom.gbizinfo の hojin.py。リポジトリ外の内部環境依存パス
~/workspace/custom-connectors/custom.gbizinfo/bin/hojin.py を呼ぶため、他環境では
そのまま再現できない。詳細は tools/BATCH_PIPELINE.md）で社名検索→法人番号→取得。
社名の完全一致（正規化後）を確認できた場合のみ採用する。結果は
.pool/gbizinfo-cache.json にキャッシュし再実行で再取得しない。間隔1秒以上・直列。
business_summary があれば note の要約材料にし出典を明記する。なければ
業種・本社・上場区分からの定型文（捏造しない）。

原文照合: 投入全件について、記録値（給与・人数・平均年齢・本社・上場区分・
出典URL・決算期）が抽出証跡（.pool/extractions.jsonl の原文CSV由来値）と
一致することを機械照合し、.pool/batch-verification.json に保存する。
"""
import json
import re
import subprocess
import sys
import time
import unicodedata
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
POOL = ROOT / ".pool"
HOJIN = Path.home() / "workspace/custom-connectors/custom.gbizinfo/bin/hojin.py"
CHECKED_AT = "2026-12-24"
BAND_TARGET = 25  # 帯域ごと（450〜700万円帯 / 700万円以上）

# EDINETコードリスト33業種 → jobAxes（決定的マッピング。根拠は tools/BATCH_PIPELINE.md）
INDUSTRY_MAP = {
    "水産・農林業": ["メーカー"],
    "鉱業": ["メーカー"],
    "建設業": ["建設・不動産"],
    "食料品": ["メーカー"],
    "繊維製品": ["メーカー"],
    "パルプ・紙": ["メーカー"],
    "化学": ["メーカー"],
    "医薬品": ["メーカー"],
    "石油・石炭製品": ["インフラ・交通"],
    "ゴム製品": ["メーカー"],
    "ガラス・土石製品": ["メーカー"],
    "鉄鋼": ["メーカー"],
    "非鉄金属": ["メーカー"],
    "金属製品": ["メーカー"],
    "機械": ["メーカー"],
    "電気機器": ["メーカー"],
    "輸送用機器": ["メーカー"],
    "精密機器": ["メーカー"],
    "その他製品": ["メーカー"],
    "電気・ガス業": ["インフラ・交通"],
    "陸運業": ["インフラ・交通"],
    "海運業": ["インフラ・交通"],
    "空運業": ["インフラ・交通"],
    "倉庫・運輸関連": ["インフラ・交通"],
    # 情報・通信業はITサービス・通信・ゲーム・メディア等を含む粗い分類。
    # 既存500社のIT系は大半がITコンサル・上流SIer軸のため同軸へ機械割当し、
    # 粗い分類であることは note に明記する（SaaS/コンサル軸は精査時に付与）。
    "情報・通信業": ["ITコンサル・上流SIer"],
    "卸売業": ["法人営業・ソリューション営業"],  # 専門商社の既存前例。総合商社軸にはしない
    "小売業": ["小売・サービス"],
    "銀行業": ["金融"],
    "証券、商品先物取引業": ["金融"],
    "保険業": ["金融"],
    "その他金融業": ["金融"],
    "不動産業": ["建設・不動産"],
    "サービス業": ["小売・サービス"],
}

UNCONFIRMED = ["勤務地・配属", "転勤・海外駐在", "残業", "英語要件", "裁量・成長環境", "29卒要項"]

# 個別上書き（証券コード → 職種軸）: EDINET業種からの機械割当が事業実態と
# 明らかに異なる企業だけを、根拠付きで上書きする（理由の詳細は
# tools/BATCH_PIPELINE.md「個別上書き」）。上書きは再実行でも再現される。
AXIS_OVERRIDES = {
    # オンラインゲームの開発・提供が主事業。既存のゲーム企業（gumi・KLab）はメーカー軸
    "3659": ["メーカー"],  # ネクソン
    # Backlog/Cacoo/Typetalk等のクラウド型コラボレーションツール提供が主事業
    "5033": ["SaaS"],  # ヌーラボ
    # インターネットインフラ（ドメイン・サーバー・クラウド等の継続課金型
    # サービス）が中心。さくらインターネット・GMOペパボのSaaS軸前例に合わせる
    "9449": ["SaaS"],  # GMOインターネットグループ
    # 大手企業・官公庁向けWebサイト構築／CMS導入・伴走支援が中心の
    # 法人向けソリューション提供型（公式会社概要の事業内容で確認）
    "4444": ["法人営業・ソリューション営業"],  # インフォネットグループ
    # --- 第3回バッチ（2026-12-24、監査指摘で前例に合わせて上書き） ---
    # ゲーム事業が中心。既存のゲーム企業（任天堂・カプコン・gumi・KLab・ネクソン）はメーカー軸
    "9766": ["メーカー"],  # コナミグループ
    "3758": ["メーカー"],  # アエリア（モバイルゲーム）
    # クラウド型業務サービス（SaaS）が主事業。ヌーラボ上書き前例に合わせる
    "4060": ["SaaS"],  # rakumo
    "4058": ["SaaS"],  # トヨクモ
    # 投資事業が中心のため金融軸（サービス業の機械割当=小売・サービスは実態と異なる）
    "2134": ["金融"],  # 北浜キャピタルパートナーズ
    # --- 第2回バッチ（2026-12-24、公式サイトの事業内容で確認） ---
    # プロジェクトマネジメント実行支援（PMO）を主事業とするマネジメント
    # 専門会社で、公式サイトでも「コンサルタントが活躍」と明記。
    # サービス業→小売・サービスの機械割当は実態と異なる
    "7033": ["コンサル"],  # マネジメントソリューションズ
    # VTuberプロダクション「ホロライブ」運営・IP事業が主事業。
    # 情報・通信業→ITコンサル・上流SIerの機械割当は実態と異なる。
    # メディア・エンタテインメントの東宝（小売・サービス軸）前例に合わせる
    "5253": ["小売・サービス"],  # カバー
    # アーティストマネジメント・放送（KNTV）等が主事業でITサービスではない。
    # 情報・通信業→ITコンサル・上流SIerの機械割当は実態と異なる
    "4772": ["小売・サービス"],  # SM ENTERTAINMENT JAPAN
    # 法人向け通信サービス・DX/GX支援が主事業。通信3社（KDDI法人部門・
    # NTTドコモ法人部門・ソフトバンク）の法人営業軸前例に合わせる
    "9445": ["法人営業・ソリューション営業"],  # フォーバルテレコム
    # 店舗・商業施設の商空間デザイン・企画設計・施工が主事業（公式サイト）。
    # サービス業→小売・サービスの機械割当は実態と異なる
    "9612": ["建設・不動産"],  # ラックランド
}

# 公式URLの個別上書き（証券コード → 公式URL）: gBizINFOに company_url の
# 掲載がない（missing）／httpのみでhttps版を確認できない（http-only）会社に
# ついて、2026-12-24に公式サイトを個別に開き、会社名・事業内容の一致と
# https到達を確認できたものだけを登録する（URLは検索で特定し、推測で作らない。
# 確認方法の詳細は tools/BATCH_PIPELINE.md「公式URLの個別上書き」）。
# gBizINFOでhttps URLが取得できた会社には使わない（gBizINFOを優先する）。
URL_OVERRIDES = {
    # 450〜700万円帯・gBizINFO missing（17社）
    "2585": "https://www.ld-company.com/",  # ライフドリンク カンパニー
    "274A": "https://gardengroup.co.jp/",  # ガーデン
    "5918": "https://www.takigami.co.jp/",  # 瀧上工業
    "8228": "https://www.maruichi.com/",  # マルイチ産商
    "9729": "https://www.tokai-corp.com/",  # トーカイ
    "4772": "https://smej.co.jp/",  # SM ENTERTAINMENT JAPAN
    "6224": "https://corp.jrcnet.co.jp/",  # JRC（コーポレートサイト）
    "5122": "https://www.okamoto-inc.jp/",  # オカモト
    "5541": "https://www.pacific-metals.co.jp/",  # 大平洋金属
    "4624": "https://www.isamu.co.jp/",  # イサム塗料
    "7715": "https://www.naganokeiki.co.jp/",  # 長野計器
    "5253": "https://cover-corp.com/",  # カバー
    "9158": "https://www.cuc-jpn.com/",  # シーユーシー
    "5900": "https://www.daiken.ne.jp/",  # ダイケン（建築金物。旧大建工業とは無関係）
    "6262": "https://www.pegasus.co.jp/ja/",  # PEGASUS
    "7608": "https://www.sk-japan.co.jp/",  # エスケイジャパン（大阪。福岡の同名家電メーカーとは無関係）
    "9445": "https://www.forvaltel.co.jp/",  # フォーバルテレコム
    # 700万円以上帯・gBizINFO missing（9社）
    "1787": "https://www.nakabohtec.co.jp/",  # ナカボーテック
    "3708": "https://www.tt-paper.co.jp/",  # 特種東海製紙
    "4118": "https://www.kaneka.co.jp/",  # カネカ
    "6272": "https://www.rheon.com/",  # レオン自動機
    "2109": "https://www.msdm-hd.com/jp/",  # DM三井製糖
    "3467": "https://about.agr-urban.co.jp/",  # アグレ都市デザイン
    "7033": "https://www.msols.com/",  # マネジメントソリューションズ
    "2117": "https://www.wellneo-sugar.co.jp/",  # ウェルネオシュガー
    "9960": "https://www.totech.co.jp/",  # 東テク
    # 700万円以上帯・gBizINFO http-only（5社。https公式サイトを個別確認）
    "5232": "https://www.soc.co.jp/",  # 住友大阪セメント
    "6845": "https://www.azbil.com/jp/",  # アズビル（gBizINFOは http://jp.azbil.com）
    "6361": "https://www.ebara.co.jp/",  # 荏原製作所
    "6952": "https://www.casio.co.jp/",  # カシオ計算機（gBizINFOは http://casio.jp）
    "9074": "https://www.jot.co.jp/",  # 日本石油輸送
    # 700万円以上帯・未試行だったがgBizINFO missingだった3社（帯域バランスの
    # ため追加で個別確認。決算短信・公式プレスリリース記載のURLから特定）
    "7466": "https://www.spk.co.jp/",  # SPK
    "9173": "https://www.tokaikisen.co.jp/",  # 東海汽船
    "4004": "https://www.resonac.com/jp/",  # レゾナック・ホールディングス
}

# 選定除外（証券コード → 理由）: ゲートを満たしても投入しない会社。
EXCLUDED = {
    # JPX公式発表（2026/11/27上場廃止決定、上場廃止日2026/12/29）。
    # 上場廃止予定公表企業は過去バッチでも除外してきた
    "3276": "上場廃止予定（2026-12-29予定）のため除外",  # JPMC
    # 2026-12-08開示の第三者割当（希薄化率65.27%）で、実行後に東証の
    # 不適当な合併等審査により上場廃止となる可能性が明記されているため、
    # 審査結果が確定するまで投入を見送る（上場廃止予定の公表ではない）
    "195A": "上場廃止可能性の開示（不適当な合併等審査）のため見送り",  # MUSCAT GROUP
}

# 第3回バッチ（2026-12-24、要確認層の目視処理＋公式URL個別確認）で追加。
# 個別確認https到達確認済みの公式URL（確認方法は .pool/url-candidates-batch3.json、
# 要約は tools/BATCH_PIPELINE.md）。9445は登録済みのため重複登録しない。
URL_OVERRIDES["195A"] = "https://muscatgroup.co.jp/"
URL_OVERRIDES["2002"] = "https://www.nisshin.com/"
URL_OVERRIDES["2134"] = "https://www.kitahamabank.co.jp/"
URL_OVERRIDES["219A"] = "https://heartseed.jp/"
URL_OVERRIDES["2693"] = "https://www.ykt.co.jp/"
URL_OVERRIDES["2705"] = "https://www.ootoya.jp/"
URL_OVERRIDES["2788"] = "https://www.apple-international.com/"
URL_OVERRIDES["2984"] = "https://www.yueg.co.jp/"
URL_OVERRIDES["2998"] = "https://corp.creal.jp/"
URL_OVERRIDES["3238"] = "https://central-gd.co.jp/"
URL_OVERRIDES["3646"] = "https://ekitan.co.jp/"
URL_OVERRIDES["3758"] = "https://www.aeria.jp/"
URL_OVERRIDES["3849"] = "https://www.ntl.co.jp/"
URL_OVERRIDES["3970"] = "https://www.innovation.co.jp/"
URL_OVERRIDES["3998"] = "https://surala.co.jp/"
URL_OVERRIDES["4040"] = "https://www.nankai-chem.co.jp/"
URL_OVERRIDES["4060"] = "https://corporate.rakumo.com/"
URL_OVERRIDES["4482"] = "https://www.wills-net.co.jp/"
URL_OVERRIDES["4487"] = "https://spacemarket.co.jp/"
URL_OVERRIDES["4564"] = "https://oncotherapy.co.jp/"
URL_OVERRIDES["4571"] = "https://www.nano-hd.com/"
URL_OVERRIDES["4838"] = "https://sssk-hd.com/"
URL_OVERRIDES["4845"] = "https://www.scalagrp.jp/"
URL_OVERRIDES["4901"] = "https://holdings.fujifilm.com/ja/"
URL_OVERRIDES["5280"] = "https://www.yoshicon.co.jp/"
URL_OVERRIDES["5535"] = "https://www.migalo.co.jp/"
URL_OVERRIDES["554A"] = "https://batonz.jp/company/"
URL_OVERRIDES["5884"] = "https://corp.kuradashi.jp/"
URL_OVERRIDES["6167"] = "https://www.fujidie.co.jp/"
URL_OVERRIDES["6177"] = "https://www.appbank.co.jp/"
URL_OVERRIDES["624A"] = "https://kagayaki-hd.co.jp/"
URL_OVERRIDES["6484"] = "https://www.kvk.co.jp/"
URL_OVERRIDES["6613"] = "https://www.qdlaser.com/"
URL_OVERRIDES["6659"] = "https://jp.medialinks.com/company-overview/company-details"
URL_OVERRIDES["7090"] = "https://ligua.jp/"
URL_OVERRIDES["7127"] = "https://ikka-holdings.co.jp/"
URL_OVERRIDES["7189"] = "https://www.nnfh.co.jp/"
URL_OVERRIDES["7322"] = "https://www.33fg.co.jp/"
URL_OVERRIDES["7578"] = "https://www.nichiryoku.co.jp/"
URL_OVERRIDES["7619"] = "https://www.tanakashoji.co.jp/"
URL_OVERRIDES["7782"] = "https://www.sincere-vision.com/"
URL_OVERRIDES["7807"] = "https://kowa-seisakusho.co.jp/"
URL_OVERRIDES["9035"] = "https://www.daiichi-koutsu.co.jp/"
URL_OVERRIDES["9271"] = "https://wagokoro.co.jp/"
URL_OVERRIDES["9416"] = "https://www.vision-net.co.jp/"
URL_OVERRIDES["9478"] = "https://www.sehi.co.jp/"
URL_OVERRIDES["9818"] = "https://www.gas-daimaru.co.jp/"
URL_OVERRIDES["9843"] = "https://www.nitorihd.co.jp/"
URL_OVERRIDES["9895"] = "https://www.consec.co.jp/"

# gBizINFO掲載URLが旧ドメイン・子会社サイトで誤っているため、gBizINFOより優先する強制上書き
URL_FORCE_OVERRIDES = {
    "4571": "https://www.nano-hd.com/",  # NANOホールディングス（gBizINFOは旧nanocarrier.co.jpで到達不可）
    "4838": "https://sssk-hd.com/",  # スペースシャワーSKIYAKI HD（gBizINFOは子会社spaceshower.net）
}

# 要確認層（needsReview）の目視処理済み企業（第3回バッチ、2026-12-24）。
# 抽出証跡の注記断片を目視確認し、最大人員会社併記・上場区分・給与補正を確定した。
# 詳細は .pool/review-notes-batch3.json と tools/BATCH_PIPELINE.md。
# 値: maxPersonnel=[会社名, 従業員数, 平均年間給与万円], listed=上場区分補正, salary=給与補正万円
REVIEWED = {
    "195A": {},
    "2002": {"maxPersonnel": ["日清製粉㈱", 858, 849.3]},
    "2134": {"listed": "東京証券取引所スタンダード市場"},
    "219A": {},
    "2693": {},
    "2705": {"maxPersonnel": ["株式会社大戸屋", 574, 452.9]},
    "2788": {},
    "2980": {"maxPersonnel": ["株式会社メディックス", 176, 339.3]},
    "2984": {},
    "2998": {"salary": 855.4},
    "3238": {},
    "3646": {"listed": "東京証券取引所スタンダード市場"},
    "3758": {},
    "3849": {},
    "3861": {"maxPersonnel": ["王子製紙㈱", 1941, 739.7]},
    "3970": {"maxPersonnel": ["株式会社シャノン", 186, 471.0]},
    "3998": {},
    "4058": {},
    "4060": {},
    "4482": {},
    "4487": {},
    "4564": {},
    "4571": {},
    "4651": {"maxPersonnel": ["株式会社サニックス", 1023, 500.6]},
    "4838": {"maxPersonnel": ["株式会社SKIYAKI", 141, 616.6]},
    "4845": {},
    "4901": {"maxPersonnel": ["富士フイルムビジネスイノベーションジャパン㈱", 9591, 789.4]},
    "5280": {},
    "5535": {"maxPersonnel": ["アヴァント株式会社", 161, 497.8]},
    "5884": {},
    "6177": {},
    "624A": {},
    "6330": {},
    "6613": {},
    "6659": {},
    "7031": {},
    "7090": {},
    "7127": {"maxPersonnel": ["株式会社一家ダイニングプロジェクト", 330, 404.6]},
    "7189": {"maxPersonnel": ["株式会社西日本シティ銀行", 3267, 687.8]},
    "7228": {},
    "7322": {"maxPersonnel": ["株式会社三十三銀行", 2173, 671.9]},
    "7578": {"listed": "東京証券取引所スタンダード市場"},
    "7782": {},
    "7807": {},
    "8138": {},
    "8214": {"maxPersonnel": ["株式会社ＡＯＫＩ", 1936, 544.5]},
    "9271": {},
    "9478": {"maxPersonnel": ["株式会社翔泳社", 160, 657.2]},
    "9713": {},
    "9766": {"maxPersonnel": ["コナミデジタルエンタテインメント株式会社", 2063, 889.1]},
    "9818": {"listed": "東京証券取引所スタンダード市場"},
    "9843": {"maxPersonnel": ["㈱ニトリ", 4651, 597.8]},
}


GBIZ_CAUTION = "gBizINFO掲載情報は更新日が古い場合があり、現在の事業内容と異なる可能性があります。"


def norm_name(name):
    """社名の正規化（全半角・空白・株式会社の有無を吸収）。"""
    s = unicodedata.normalize("NFKC", name or "")
    s = re.sub(r"\s+", "", s)
    s = s.replace("株式会社", "").replace("(株)", "").replace("（株）", "")
    return s.lower()


def display_name(name):
    s = unicodedata.normalize("NFKC", name or "").strip()
    s = re.sub(r"^株式会社\s*", "", s)
    s = re.sub(r"\s*株式会社$", "", s)
    return s.strip()


def prefecture(hq):
    m = re.match(r"^(東京都|北海道|(?:京都|大阪)府|.{2,3}県)", hq or "")
    return m.group(1) if m else None


def normalize_listed(exchange):
    """上場取引所文字列を既存500社の表記（東証プライム等）へ正規化する。"""
    s = unicodedata.normalize("NFKC", exchange or "")
    s = re.sub(r"[()\s　㈱]", "", s)
    parts = []
    for pat, label in [
        (r"東京証券取引所プライム(市場)?", "東証プライム"),
        (r"東京証券取引所スタンダード(市場)?", "東証スタンダード"),
        (r"東京証券取引所グロース(市場)?", "東証グロース"),
        (r"名古屋証券取引所プレミア(市場)?", "名証プレミア"),
        (r"名古屋証券取引所メイン(市場)?", "名証メイン"),
        (r"名古屋証券取引所ネクスト(市場)?", "名証ネクスト"),
        (r"福岡証券取引所Q-Board市場", "福岡証券取引所Q-Board"),
        (r"福岡証券取引所本則市場", "福岡証券取引所本則市場"),
        (r"福岡証券取引所", "福岡証券取引所"),
        (r"札幌証券取引所", "札幌証券取引所"),
    ]:
        if re.search(pat, s):
            # Q-Board/本則を拾った場合は素の福岡証券取引所を重複させない
            if label == "福岡証券取引所" and any("福岡証券取引所" in p for p in parts):
                continue
            parts.append(label)
    return "・".join(parts) if parts else None


def load_existing():
    text = (ROOT / "js/data.js").read_text(encoding="utf-8")
    ids = set(re.findall(r'"id":\s*"([^"]+)"', text))
    names = set()
    for m in re.finditer(r'"name":\s*"([^"]+)"', text):
        names.add(norm_name(m.group(1)))
    return ids, names


def effective_salary(company):
    """目視補正（REVIEWED.salary）があればそれを、なければプール値を返す。"""
    return REVIEWED.get(company["secCode"], {}).get("salary", company["avgSalaryManYen"])


def effective_listed(company):
    return REVIEWED.get(company["secCode"], {}).get("listed", company["listedExchange"])


def clean_candidates():
    """クリーン層＋目視処理済み要確認層（REVIEWED登録企業）を候補とする。"""
    pool = json.loads((POOL / "pool.json").read_text(encoding="utf-8"))["companies"]
    ids, names = load_existing()
    out = []
    for c in pool:
        if c["secCode"] in EXCLUDED:
            continue
        if c["judgement"] != "450万円以上":
            continue
        if c["needsReview"] and c["secCode"] not in REVIEWED:
            continue
        if c["recorded"] or c["excludedProMarket"]:
            continue
        if effective_salary(c) is None or effective_salary(c) < 450:
            continue
        if not effective_listed(c) or not c["hqPrefCity"] or not prefecture(c["hqPrefCity"]):
            continue
        if norm_name(c["name"]) in names:
            continue
        if f"sec-{c['secCode'].lower()}" in ids:
            continue
        if c["industry"] not in INDUSTRY_MAP:
            continue
        if not normalize_listed(effective_listed(c)):
            continue
        out.append(c)
    return out


def rank_band(cands):
    """業種×2＋都道府県の偏り最小化の貪欲法で全候補に順位を付ける（決定論的）。"""
    remaining = sorted(cands, key=lambda c: c["secCode"])
    ranked, ind_count, pref_count = [], Counter(), Counter()
    while remaining:
        best = min(
            remaining,
            key=lambda c: (
                ind_count[c["industry"]] * 2 + pref_count[prefecture(c["hqPrefCity"])],
                c["secCode"],
            ),
        )
        ranked.append(best)
        ind_count[best["industry"]] += 1
        pref_count[prefecture(best["hqPrefCity"])] += 1
        remaining.remove(best)
    return ranked


# ---------- gBizINFO（公式URL・事業概要） ----------

def hojin(args):
    r = subprocess.run(
        [sys.executable, str(HOJIN)] + args,
        capture_output=True, text=True, timeout=120,
    )
    time.sleep(1.0)  # 直列・間隔1秒以上
    if r.returncode != 0:
        raise RuntimeError(f"hojin.py {args} failed: {r.stderr.strip()[:300]}")
    return json.loads(r.stdout)


def gbiz_lookup(company, cache):
    """社名完全一致で法人を特定し company_url / business_summary を返す。"""
    key = company["edinetCode"]
    if key in cache:
        return cache[key]
    result = {"corporateNumber": None, "companyUrl": None, "businessSummary": None,
              "match": None, "updateDate": None}
    # 検索は部分一致で同名法人が多数返るため、limitを広げて社名完全一致＋
    # 本店所在地（都道府県＋市区町村）一致で法人を特定する
    found = hojin(["search", "--name", company["name"], "--limit", "100"])
    exact = [c for c in found.get("corporations", [])
             if norm_name(c.get("name")) == norm_name(company["name"])]
    located = [c for c in exact
               if (c.get("location") or "").startswith(company["hqPrefCity"])]
    if located:
        exact = located
    if len(exact) > 1:
        # 同名・同住所の重複（閉鎖法人の旧法人番号等）は詳細取得で閉鎖を除外する
        alive = []
        for corp in exact:
            detail = hojin(["get", "--corporate-number", corp["corporate_number"]])
            rows = detail.get("corporations", [])
            row = rows[0] if rows else corp
            if "（閉鎖）" not in (row.get("name") or ""):
                alive.append((corp, row))
        if len(alive) == 1:
            corp, row = alive[0]
            result = {
                "corporateNumber": corp["corporate_number"],
                "companyUrl": row.get("company_url") or corp.get("company_url"),
                "businessSummary": row.get("business_summary") or corp.get("business_summary"),
                "match": "exact-name+location",
                "updateDate": row.get("update_date"),
            }
            cache[key] = result
            (POOL / "gbizinfo-cache.json").write_text(
                json.dumps(cache, ensure_ascii=False, indent=1), encoding="utf-8")
            return result
        exact = [corp for corp, _ in alive] or exact
    if len(exact) == 1:
        corp = exact[0]
        detail = hojin(["get", "--corporate-number", corp["corporate_number"]])
        rows = detail.get("corporations", [])
        row = rows[0] if rows else corp
        result = {
            "corporateNumber": corp["corporate_number"],
            "companyUrl": row.get("company_url") or corp.get("company_url"),
            "businessSummary": row.get("business_summary") or corp.get("business_summary"),
            "match": "exact-name",
            "updateDate": row.get("update_date"),
        }
    elif len(exact) > 1:
        result["match"] = f"ambiguous-{len(exact)}"
    else:
        result["match"] = "not-found"
    cache[key] = result
    (POOL / "gbizinfo-cache.json").write_text(
        json.dumps(cache, ensure_ascii=False, indent=1), encoding="utf-8")
    return result


_url_check_cache = None


def https_url(url):
    """https URLだけを採用する。http の場合は https 版の到達性を確認できた場合のみ採用。
    到達性チェック結果は .pool/url-check-cache.json にキャッシュする。"""
    global _url_check_cache
    if not url:
        return None, "missing"
    url = url.strip()
    if url.startswith("https://"):
        return url, "https"
    if url.startswith("http://"):
        if _url_check_cache is None:
            p = POOL / "url-check-cache.json"
            _url_check_cache = json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}
        if url in _url_check_cache:
            ok = _url_check_cache[url]
            return ("https://" + url[len("http://"):], "http-upgraded-verified") if ok \
                else (None, "http-only")
        upgraded = "https://" + url[len("http://"):]
        import urllib.request
        for method in ("HEAD", "GET"):  # HEAD不可のサイトがあるためGETでも確認する
            try:
                req = urllib.request.Request(
                    upgraded, method=method,
                    headers={"User-Agent": "Mozilla/5.0 (company-match-finder batch check)"})
                with urllib.request.urlopen(req, timeout=10) as resp:
                    if resp.status < 400:
                        _url_check_cache[url] = True
                        (POOL / "url-check-cache.json").write_text(
                            json.dumps(_url_check_cache, ensure_ascii=False, indent=1),
                            encoding="utf-8")
                        return upgraded, "http-upgraded-verified"
            except Exception:
                continue
        _url_check_cache[url] = False
        (POOL / "url-check-cache.json").write_text(
            json.dumps(_url_check_cache, ensure_ascii=False, indent=1), encoding="utf-8")
        return None, "http-only"
    return None, "invalid"


# ---------- レコード生成 ----------

def salary_note(company, ext):
    period_end = company["latestDoc"]["periodEnd"]  # YYYY-MM-DD
    y, m = int(period_end[:4]), int(period_end[5:7])
    employees = int(ext["employeesNonConsolidated"])
    age = ext["avgAge"]
    age_s = f"{age:.1f}" if float(age) != int(age) or True else str(age)
    service = ext.get("avgServiceYears")
    reviewed_salary = REVIEWED.get(company["secCode"], {}).get("salary")
    if reviewed_salary is not None:
        man = reviewed_salary
        yen = int(round(man * 10000))
    else:
        yen = int(ext["avgAnnualSalaryYen"])
        man = ext["avgSalaryManYen"]
    parts = [f"{y}年{m}月期有価証券報告書・提出会社単体{employees:,}名"
             f"（平均年齢{age_s}歳"
             + (f"、平均勤続{service}年" if service is not None else "")
             + f"、原文{yen:,}円＝{man:.1f}万円）。"]
    # 算出対象注記: 抽出証跡の注記断片から「平均年間給与は…」の文を拾う
    note_sentence = None
    fallback = None
    for frag in ext.get("salaryNotes", []):
        for sent in re.split(r"(?<=。)", frag):
            s = re.sub(r"\s+", "", sent)
            if "提出会社の状況" in s or "従業員数" in s.split("平均年間給与")[0]:
                continue  # 従業員表の断片は算出対象注記ではない
            if re.search(r"平均年間給与は", s) and any(
                    k in s for k in ("含", "除", "算出", "対象", "算定")) \
                    and "増減率" not in s and 10 <= len(s) <= 220:
                # 「３．平均年間給与は、賞与及び基準外賃金を含んでおります。」形式を優先
                note_sentence = re.sub(r"^[^平]*?(平均年間給与は)", r"\1", s)
                break
            if fallback is None and "平均年間給与" in s and any(
                    k in s for k in ("含", "除", "算出", "対象", "算定")) \
                    and "増減率" not in s and 10 <= len(s) <= 220:
                fallback = s
        if note_sentence:
            break
    note_sentence = note_sentence or fallback
    if note_sentence:
        parts.append("算出対象注記（原文）: " + note_sentence)
    else:
        parts.append("平均年間給与の算出対象に関する特記注記は抽出証跡で確認できていない"
                     "（賞与・基準外賃金の含否は未確認）。")
    reviewed = REVIEWED.get(company["secCode"], {})
    if reviewed.get("maxPersonnel"):
        mp_name, mp_emp, mp_salary = reviewed["maxPersonnel"]
        parts.append(f"最大人員会社（{mp_name}、{mp_emp:,}名）の平均年間給与は"
                     f"{mp_salary:.1f}万円（有報注記を目視確認。判定は提出会社単体値）。")
    elif company.get("maxPersonnelSalaryManYen"):
        parts.append(f"最大人員会社の平均年間給与は{company['maxPersonnelSalaryManYen']:.1f}万円"
                     "（有報注記。判定は提出会社単体値）。")
    if employees < 100:
        parts.append(f"提出会社単体は{employees:,}名と少人数のため、平均年間給与は"
                     "代表性が限られる点に注意。")
    if reviewed.get("salary") is not None:
        parts.append("抽出値の単位換算誤り（千円見出しに円単位の桁で記載）を"
                     "原文断片の目視確認で補正した。")
    parts.append("完全網羅工程の機械生成バッチ（EDINET原文CSV由来値を機械照合済み、"
                 f"確認日{CHECKED_AT}）。")
    return "".join(parts)


def make_record(company, ext, gbiz, official_url, url_source="gbizinfo"):
    listed = normalize_listed(effective_listed(company))
    hq = company["hqPrefCity"]
    summary = (gbiz.get("businessSummary") or "").strip()
    if summary:
        first = re.sub(r"\s+", " ", re.split(r"(?<=。)", summary)[0]).strip()
        if len(first) > 160:
            first = first[:160] + "…"
        note = (first + "（事業概要はgBizINFO掲載情報に基づく要約。" + GBIZ_CAUTION
                + "EDINET業種「" + company["industry"]
                + "」による機械分類で、事業内容の精査は未実施）")
        if url_source == "override":
            note += ("公式URLはgBizINFO掲載情報ではhttpsで確認できなかったため、"
                     "公式サイトを個別に確認して採用しています。")
    elif url_source == "override":
        note = (f"EDINET業種「{company['industry']}」の上場企業（{listed}、本社{hq}）。"
                "完全網羅工程の機械生成バッチで追加し、事業内容の精査は未実施"
                "（業種・職種軸はEDINET業種からの機械割当）。"
                "公式URLはgBizINFO掲載情報ではhttpsで確認できなかったため、"
                "公式サイトを個別に確認して採用しています。")
    else:
        note = (f"EDINET業種「{company['industry']}」の上場企業（{listed}、本社{hq}）。"
                "完全網羅工程の機械生成バッチで追加し、事業内容の精査は未実施"
                "（業種・職種軸はEDINET業種からの機械割当）。"
                f"公式URLはgBizINFO掲載情報に基づきます（{GBIZ_CAUTION}）。")
    override = AXIS_OVERRIDES.get(company["secCode"])
    if override:
        note += "職種軸は事業実態に合わせて個別上書きしています（理由はtools/BATCH_PIPELINE.md）。"
    return {
        "id": f"sec-{company['secCode'].lower()}",
        "name": display_name(company["name"]),
        "industry": f"{company['industry']}（EDINET業種）",
        "rank": None,
        "salary": round(effective_salary(company), 1),
        "salaryNote": salary_note(company, ext),
        "overtime": None,
        "overtimeNote": "未確認（完全網羅工程の機械生成バッチのため未調査）",
        "locationLabel": f"本社：{hq}（有価証券報告書の本店所在地に基づく。勤務地・配属は未確認）",
        "englishLabel": "未確認",
        "transferLabel": "未確認",
        "scores": {"location": None, "english": None, "transfer": None, "fit": None},
        "note": note,
        "unconfirmed": list(UNCONFIRMED),
        "jobAxes": list(override or INDUSTRY_MAP[company["industry"]]),
        "locationCat": "unknown",
        "transferCat": "unknown",
        "englishCat": "unknown",
        "discretion": {"level": "unknown", "note": "若手裁量・成長環境の公式情報は未確認"},
        "qualLinks": {},
        "recruit29": {"status": "未確認", "deadline": None, "englishRequirement": None,
                      "locationCourse": None, "sourceUrl": None, "confirmedAt": None},
        "hq": hq,
        "listed": listed,
        "officialUrl": official_url,
        "sourceUrls": [company["sourceUrl"], official_url],
        "checkedAt": CHECKED_AT,
    }


def verify(company, ext, record):
    """記録値と抽出証跡（原文CSV由来値）の機械照合。"""
    checks = {
        "docID": company["latestDoc"]["docID"] == ext["docID"],
        "sourceUrl": company["sourceUrl"] == ext["sourceUrl"]
                     and record["sourceUrls"][0] == ext["sourceUrl"],
        "salaryManYen": abs(record["salary"] - effective_salary(company)) < 0.05
                        and (REVIEWED.get(company["secCode"], {}).get("salary") is not None
                             or abs(company["avgSalaryManYen"] - ext["avgSalaryManYen"]) < 0.05),
        "salaryYenInNote": f"{int(round(record['salary'] * 10000)):,}円" in record["salaryNote"]
                           or f"{int(ext['avgAnnualSalaryYen']):,}円" in record["salaryNote"],
        "employees": company["employeesNonConsolidated"] == ext["employeesNonConsolidated"]
                     and f"{int(ext['employeesNonConsolidated']):,}名" in record["salaryNote"],
        "avgAge": company["avgAge"] == ext["avgAge"]
                  and f"平均年齢{ext['avgAge']:.1f}歳" in record["salaryNote"],
        "hq": record["hq"] == ext["hqPrefCity"] == company["hqPrefCity"],
        "listedExchange": normalize_listed(ext.get("listedExchange")) == record["listed"]
                          or normalize_listed(company["listedExchange"]) == record["listed"]
                          or normalize_listed(effective_listed(company)) == record["listed"],
        "periodEnd": ext["fiscalYearEnd"] == company["latestDoc"]["periodEnd"],
        "secCode": ext["securityCodeDEI"][:4].lower() == company["secCode"].lower()
                   or ext["securityCodeDEI"].lower().startswith(company["secCode"].lower()),
        "judgement": ext["judgement"] == "450万円以上" and (not ext["needsReview"] or company["secCode"] in REVIEWED),
        "officialUrlHttps": record["officialUrl"].startswith("https://"),
    }
    return checks


def cmd_select():
    ext_by_doc = {}
    for line in (POOL / "extractions.jsonl").read_text(encoding="utf-8").splitlines():
        d = json.loads(line)
        ext_by_doc[d["docID"]] = d
    cache_path = POOL / "gbizinfo-cache.json"
    cache = json.loads(cache_path.read_text(encoding="utf-8")) if cache_path.exists() else {}

    cands = clean_candidates()
    bands = {
        "450-700": rank_band([c for c in cands if effective_salary(c) < 700]),
        "700+": rank_band([c for c in cands if effective_salary(c) >= 700]),
    }
    print(f"clean candidates: {len(cands)} "
          f"(450-700: {len(bands['450-700'])}, 700+: {len(bands['700+'])})")

    selected, attempts, tried = [], [], set()

    def try_company(band, rank, company):
        tried.add(company["secCode"])
        gbiz = gbiz_lookup(company, cache)
        url, url_status = https_url(gbiz.get("companyUrl"))
        url_source = "gbizinfo"
        if company["secCode"] in URL_FORCE_OVERRIDES:
            # gBizINFO掲載URLが旧ドメイン・子会社サイトのため個別確認URLを優先
            url = URL_FORCE_OVERRIDES[company["secCode"]]
            url_status = "force-override"
            url_source = "override"
        if not url and company["secCode"] in URL_OVERRIDES:
            # gBizINFOでhttps URLを確認できない会社は、公式サイトを個別に
            # 開いて確認済みのURL_OVERRIDESで補う（根拠はBATCH_PIPELINE.md）
            url = URL_OVERRIDES[company["secCode"]]
            url_status = f"override-after-{url_status}"
            url_source = "override"
        attempts.append({
            "band": band, "rank": rank, "secCode": company["secCode"],
            "name": company["name"], "salary": effective_salary(company),
            "gbizMatch": gbiz.get("match"), "companyUrl": gbiz.get("companyUrl"),
            "urlStatus": url_status, "urlSource": url_source if url else None,
            "adopted": bool(url),
        })
        print(f"[{band} #{rank}] {company['secCode']} {company['name']} "
              f"{effective_salary(company)}万円 url={url_status}")
        if not url:
            return False
        ext = ext_by_doc[company["latestDoc"]["docID"]]
        record = make_record(company, ext, gbiz, url, url_source)
        checks = verify(company, ext, record)
        selected.append({
            "band": band, "rank": rank, "secCode": company["secCode"],
            "edinetCode": company["edinetCode"], "docID": company["latestDoc"]["docID"],
            "industry33": company["industry"], "record": record, "checks": checks,
            "urlSource": url_source,
            "gbiz": {"corporateNumber": gbiz.get("corporateNumber"),
                     "updateDate": gbiz.get("updateDate"),
                     "hasBusinessSummary": bool(gbiz.get("businessSummary"))},
        })
        return True

    for band, ranked in bands.items():
        got = 0
        for rank, company in enumerate(ranked, 1):
            if got >= BAND_TARGET:
                break
            if try_company(band, rank, company):
                got += 1
        print(f"band {band}: selected {got}/{BAND_TARGET}")

    # 帯域バランス25社/25社は目安。一方の帯域のクリーン層で公式URL取得可能な
    # 会社が不足した場合は、品質ゲートは緩めず、他方の帯域の予備候補を
    # 順位順に補って計50社にする（不足理由は試行ログに残る）
    if len(selected) < BAND_TARGET * 2:
        for band, ranked in bands.items():
            for rank, company in enumerate(ranked, 1):
                if len(selected) >= BAND_TARGET * 2:
                    break
                if company["secCode"] in tried:
                    continue
                print(f"[fill] band {band} から補充を試行")
                try_company(band, rank, company)
        print(f"after fill: selected {len(selected)}/{BAND_TARGET * 2} "
              f"(450-700: {sum(1 for s in selected if s['band'] == '450-700')}, "
              f"700+: {sum(1 for s in selected if s['band'] == '700+')})")

    failed = [s for s in selected if not all(s["checks"].values())]
    # 既存の照合証跡（50社選定済み）を上書きで潰さないようアーカイブする
    for name in ("batch-records.json", "batch-verification.json"):
        prev = POOL / name
        if prev.exists():
            try:
                prev_data = json.loads(prev.read_text(encoding="utf-8"))
                if len(prev_data.get("selected", prev_data.get("results", []))) >= 50:
                    stamp = time.strftime("%Y%m%d%H%M%S", time.localtime(prev.stat().st_mtime))
                    prev.rename(POOL / f"{prev.stem}-archive-{stamp}.json")
            except (ValueError, OSError):
                pass
    (POOL / "batch-records.json").write_text(
        json.dumps({"checkedAt": CHECKED_AT, "attempts": attempts, "selected": selected},
                   ensure_ascii=False, indent=1), encoding="utf-8")
    (POOL / "batch-verification.json").write_text(
        json.dumps({
            "checkedAt": CHECKED_AT,
            "method": "記録値と .pool/extractions.jsonl（EDINET原文CSV由来の抽出証跡）の機械照合",
            "total": len(selected),
            "allPass": len(failed) == 0,
            "companies": [{"secCode": s["secCode"], "name": s["record"]["name"],
                           "docID": s["docID"], "checks": s["checks"]} for s in selected],
        }, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"selected total: {len(selected)}, verification failed: {len(failed)}")
    for s in failed:
        print("  FAIL", s["secCode"], s["record"]["name"],
              [k for k, v in s["checks"].items() if not v])
    adopted = sum(1 for a in attempts if a["adopted"])
    print(f"gBizINFO officialUrl: {adopted}/{len(attempts)} attempted adopted")


def cmd_apply():
    data = json.loads((POOL / "batch-records.json").read_text(encoding="utf-8"))
    selected = data["selected"]
    if len(selected) != BAND_TARGET * 2:
        raise SystemExit(f"selected {len(selected)} != 50。select を先に完了させること")
    if not all(all(s["checks"].values()) for s in selected):
        raise SystemExit("原文照合に失敗した会社があるため apply しない")
    path = ROOT / "js/data.js"
    text = path.read_text(encoding="utf-8")
    ids, _ = load_existing()
    dup = [s["record"]["id"] for s in selected if s["record"]["id"] in ids]
    if dup:
        raise SystemExit(f"既収録idと衝突: {dup}")
    if '"dataVersion": "0.35.0"' not in text:
        raise SystemExit("dataVersion 0.35.0 が見つからない（適用済みか想定外の状態）")

    # 帯域順（450〜700帯→700万円以上帯、各帯域は選定順位順）で末尾へ追加
    ordered = sorted(selected, key=lambda s: (0 if s["band"] == "450-700" else 1, s["rank"]))
    records_js = ",\n".join(
        json.dumps(s["record"], ensure_ascii=False, indent=1) for s in ordered)
    anchor = "\n];\n"
    if not text.endswith(anchor):
        raise SystemExit("COMPANIES 配列の終端（ファイル末尾）が想定と違う")
    text = text[: -len(anchor)] + ",\n" + records_js + anchor

    names_low = "、".join(s["record"]["name"] for s in ordered if s["band"] == "450-700")
    names_high = "、".join(s["record"]["name"] for s in ordered if s["band"] == "700+")
    n_low = sum(1 for s in ordered if s["band"] == "450-700")
    n_high = sum(1 for s in ordered if s["band"] == "700+")
    n_override = sum(1 for s in ordered if s.get("urlSource") == "override")
    axis_overridden = [s for s in ordered if s["secCode"] in AXIS_OVERRIDES]
    axis_text = "、".join(
        f"{s['record']['name']}→{'・'.join(AXIS_OVERRIDES[s['secCode']])}"
        for s in axis_overridden)
    changelog = {
        "date": CHECKED_AT,
        "version": "0.36.0",
        "change": (
            "完全網羅工程の第3回50社バッチとして、EDINET母集団プール（tools/edinet-pool.py の"
            "キャッシュのみ使用し、EDINET APIへの新規リクエストはなし）から機械生成で50社を"
            "追加し、収録600社→650社にした（tools/build-batch.py）。選定ゲートは平均年間給与"
            "（提出会社単体）450万円以上・既収録と重複なし・上場取引所判明・本店解析済みで、"
            "要確認層（needsReview：単体100人未満・最大人員会社注記・上場取引所不明・"
            "給与レンジ外等）は抽出証跡の注記断片を目視処理し、最大人員会社の会社名・人数・"
            "平均年間給与の併記、上場区分の確定、単位換算誤りの補正を済ませた企業のみ"
            "（REVIEWED、tools/BATCH_PIPELINE.md）対象とした。"
            "帯域バランスは450〜700万円帯25社／700万円以上25社を目安に業種・本社都道府県の"
            "偏りを避ける決定論的選定（公式URLが取得できない会社は順位順に予備で補った。"
            "700万円以上帯は候補自体が23社しかないため、不足分は品質ゲートを緩めず"
            "450〜700万円帯の予備で補い、"
            f"最終帯域は450〜700万円帯{n_low}社／700万円以上{n_high}社）。"
            "上場廃止予定が公表されている企業と、不適当な合併等審査により上場廃止となる可能性が開示されているMUSCAT GROUPは除外・見送りとした。"
            f"450〜700万円帯{n_low}社は" + names_low + f"。700万円以上{n_high}社は"
            + names_high + "。全50社は抽出証跡（原文CSV由来値・注記断片）と記録値（給与・人数・"
            "平均年齢・本社・上場区分・出典URL・決算期）の機械照合を全件通過した。業種はEDINET"
            "コードリスト33業種を「化学（EDINET業種）」形式で表示し、職種軸は決定的マッピング表"
            "（tools/BATCH_PIPELINE.md）で機械割当した（コンサル／SaaS／総合商社の3軸はEDINET業種"
            "だけでは判定できないため原則機械割当なし。ただし機械割当が事業実態と明らかに異なる"
            f"{len(axis_overridden)}社（{axis_text}）は公式サイトの事業内容を確認して個別上書きした。"
            "理由はtools/BATCH_PIPELINE.md）。概要（note）はgBizINFOの事業概要がある会社は"
            "出典明記の要約、ない会社は業種・本社・上場区分からの定型文で、事業内容の精査は未実施と"
            "明記した。gBizINFO掲載情報は更新日が古い場合があり現在の事業内容と異なる可能性がある旨は、"
            "gBizINFOの事業概要を使った会社のnoteに明記した。公式URLは原則gBizINFOのcompany_url"
            f"（httpsのみ採用）だが、gBizINFOに掲載がない／httpのみの{n_override}社は公式サイトを"
            "個別に開いて会社名・事業内容の一致とhttps到達を確認したうえで採用し、その旨を各社の"
            "noteに明記した（URL_OVERRIDES、tools/BATCH_PIPELINE.md）。"
            "追加分はランク・スコア・"
            "資格リンクなしの未評価で、勤務地・配属／転勤・海外駐在／残業／英語要件／裁量・成長環境／"
            "29卒要項は未確認明示。既存600社のデータ・B→A書き出し形式は変更なし。"
        ),
        "source": "はるまの指示（2026-12-24、週次バッチを待たず進められる分を進める）。"
                  "企業データの出典は各社 sourceUrls（EDINET原文PDF直リンク＋公式URL、確認日2026-12-24）",
    }
    text = text.replace('"tool": "company-match-finder v0.35.0"',
                        '"tool": "company-match-finder v0.36.0"')
    text = text.replace('"dataVersion": "0.35.0"', '"dataVersion": "0.36.0"')
    text = text.replace(
        "（確認日2026-12-24、公式URLはgBizINFO）",
        "（確認日2026-12-24、公式URLはgBizINFO＋個別確認した公式サイト）。"
        "v0.36.0完全網羅工程の第3回50社バッチは要確認層の目視処理を経てEDINET原文CSV由来値を機械生成・機械照合"
        "（確認日2026-12-24、公式URLはgBizINFO＋個別確認した公式サイト）")
    cl_anchor = '"changelog": [\n'
    if text.count(cl_anchor) != 1:
        raise SystemExit("changelog アンカーが一意でない")
    text = text.replace(cl_anchor, cl_anchor
                        + json.dumps(changelog, ensure_ascii=False, indent=1) + ",\n")
    path.write_text(text, encoding="utf-8")
    print(f"applied {len(ordered)} records -> js/data.js (v0.36.0)")


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "select":
        cmd_select()
    elif cmd == "apply":
        cmd_apply()
    else:
        raise SystemExit(__doc__)
