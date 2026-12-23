# 公開準備チェックリスト（工程4・承認後に実行）

作成: 2026-12-22（作業再開時の下準備）。2026-12-22 23:31 CSTにはるまがおすすめ案（GitHub Pages公開・著作権留保・はるまプロフィール残す・アカウント同期後回し）を承認し、工程4として実行した。現リポジトリはprivateの開発用 `company-match-finder-dev` として残し、公開はクリーン履歴の新規publicリポジトリ `company-match-finder`（https://haruma0328.github.io/company-match-finder/）で行う。

## 承認後に決めること（工程4の判断項目）

1. 公開形態: A GitHub Pages（おすすめ）／B 単一ファイル配布／C 静的ホスティング／D 公開しない
2. ライセンス: 著作権留保（おすすめ）／MIT等／コードとデータで条件を分ける
3. 個人要素の公開範囲: はるまプロフィール（プリセット・資格初期値・個人経歴前提の説明）を公開版に残すか、標準のみにするか
4. アカウント同期の要否（現状はログインなし・ブラウザ保存のみ。公開後の反応を見て判断する想定）
5. データ更新運用: 鮮度バッジ（確認日から90日超）が付いた企業の再確認頻度。2027-03-22以降に付き始める

## 公開前点検の結果（2026-12-22実施）

- ローカル履歴5コミット＋今回分: 作者・コミッターは全てGitHub noreply形式。実メール・認証情報・絶対パス・秘密情報の検出なし。
- 追跡ファイル11件（今回の本ファイル追加で12件）: 秘密・個人情報の検出なし。
- 個人要素が含まれる箇所（削除は未実施、公開範囲の判断材料）:
  - `index.html`: 「はるまプロフィールの条件を適用」ボタンと説明文（はるまプロフィール使用中だけ表示）
  - `js/app.js`: はるまプロフィール定義（資格初期値: TOCFL B2・GPA・営業インターン経験が保有、TOEIC・簿記・基本情報が取得予定）、個人経歴前提の資格説明文（はるまプロフィール使用時だけ表示）
  - `js/logic.js`: はるまの希望条件プリセット定義（本命3軸＋コンサル、転勤・海外控えめ、英語基準なし優先）
  - `js/data.js`: changelog内の「はるまの承認／提案」等の経緯記述、希望勤務地（東京・神奈川）への言及
  - `README.md` / `PUBLIC_VERSION_DESIGN.md` / `BROAD_COVERAGE_PLAN.md` / `AGENTS.md`: 開発経緯・設計判断としてのはるまへの言及（各19・19・9件程度）
  - 大衆向け標準プロフィールの初期表示・資格初期値・文言は中立化済み（v0.17.1）。

## 承認後すぐ実行できる下準備（文案）

### canonical / og:url（公開URL確定後に index.html へ追加）

```html
<link rel="canonical" href="https://haruma0328.github.io/company-match-finder/">
<meta property="og:url" content="https://haruma0328.github.io/company-match-finder/">
<meta property="og:image" content="https://haruma0328.github.io/company-match-finder/ogp.png">
```

※URLはGitHub Pages想定の仮置き。リポジトリ名・公開形態が変われば差し替える。現在は入れていない。

### robots.txt（公開時にルートへ追加）

```text
User-agent: *
Allow: /
Sitemap: https://haruma0328.github.io/company-match-finder/sitemap.xml
```

### sitemap.xml（公開時にルートへ追加）

```xml
<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://haruma0328.github.io/company-match-finder/</loc></url>
</urlset>
```

### OGP画像

- 1200×630px の `ogp.png` を用意する（タイトル・収録460社・初期表示700万円以上の訴求（第22バッチ分は監査条件を修正し、OGP画像を460社表記へ差し替え済み）。個人情報は入れない）。

### README公開版文案（冒頭差し替え案）

> # 広域カバー企業情報ツール
>
> 平均年収450万円以上の企業460社を収録し、条件・資格マッチで知らない企業を発掘できるWebツール。初期表示は700万円以上で、450万円まで下げて全460社を見られる。企業データは有価証券報告書等の公式出典URLと確認日付きで、未確認項目は推測で埋めず未確認と明示する。平均年収は全社員平均であり新卒給与ではない。合否・適性を断定するものではない。
>
> デモ: （公開URL）／ 起動: `index.html` を開くだけ（file://可・ログイン不要・個人情報はブラウザ内のみ保存）

### 著作権表記案（著作権留保の場合、README末尾とフッターへ）

> © 2026 Haruma Hiraoka. All rights reserved.

※ライセンス確定までは入れない。MIT等の場合は LICENSE ファイルを別途用意する。

## 公開実行の順序（承認後）

1. v0.22.0分までのprivate保存と内容一致検証（今回実施分）
2. 公開形態・ライセンス・個人要素の公開範囲を確定
3. 必要なら公開用リポジトリをクリーン履歴で新規作成（TRADER ACADEMY・ポートフォリオの形）か、現リポジトリをpublic化するか判断
4. canonical・og:url・OGP画像・robots.txt・sitemap.xml・README公開版・著作権表記を反映
5. public化＋GitHub Pages有効化、公開URLで主要導線・JSエラー・375px横はみ出しを確認
6. 検索登録には数日〜数週間かかる旨を報告に明記。GitHubピン留めとSearch Consoleは手作業として案内

## 公開後の更新（v0.23.0）

- 2026-12-22に公開済みのv0.22.0へ、工程5の第15バッチ20社を追加して計320社とした（初期表示174社）。OGP画像も320社表記へ差し替え、監査PASS（条件なし）後に公開前走査を行って開発用privateへ保存し、公開版へ反映した。

## 公開後の更新（v0.30.0）

- 2026-12-23に工程5の第16バッチ20社を追加して計340社とした（初期表示184社）。監査の条件だったジョイフルの上場区分表記を公式出典で裏付けられる「福岡証券取引所」へ修正し、公開前走査（実メール・認証情報・絶対パスの混入確認）を行い、OGP画像を340社表記へ差し替えたうえで、開発用private（`company-match-finder-dev`）へ保存し、公開版（`company-match-finder`）へnoreply作者コミットで反映した（snapshot方式は公開用に使わない）。

- 2026-12-23に工程5の第17バッチ20社を追加して計360社とした（初期表示194社）。監査条件を修正し公開版へ反映済み。公開前走査（実メール・認証情報・絶対パスの混入確認）を行い、OGP画像を360社表記へ差し替えたうえで、開発用private（`company-match-finder-dev`）へ保存し、公開版（`company-match-finder`）へnoreply作者コミットで反映した（snapshot方式は公開用に使わない）。
- 2026-12-23に工程5の第18バッチ20社を追加して計380社とした（初期表示204社）。監査PASS（条件なし）後、公開前走査（実メール・認証情報・絶対パスの混入確認）を行い、OGP画像を380社表記へ差し替えたうえで、開発用private（`company-match-finder-dev`）へ保存し、公開版（`company-match-finder`）へnoreply作者コミットで反映した（snapshot方式は公開用に使わない）。
- 2026-12-23に工程5の第19バッチ20社を追加して計400社とした（初期表示214社）。監査条件を修正し、OGP画像を400社表記へ差し替え、公開前走査を通して開発用privateへ保存し、公開版へ反映済み。公開前走査（実メール・認証情報・絶対パスの混入確認）を行い、OGP画像を400社表記へ差し替えたうえで、開発用private（`company-match-finder-dev`）へ保存し、公開版（`company-match-finder`）へnoreply作者コミットで反映した（snapshot方式は公開用に使わない）。
- 2026-12-23に工程5の第21バッチ20社を追加して計440社とした（初期表示234社）。監査条件を修正し、OGP画像を440社表記へ差し替え、公開前走査（実メール・認証情報・絶対パスの混入確認）を通して開発用private（`company-match-finder-dev`）へ保存し、公開版（`company-match-finder`）へnoreply作者コミットで反映済み（snapshot方式は公開用に使わない）。
- 2026-12-23に工程5の第20バッチ20社を追加して計420社とした（初期表示224社）。監査条件を修正し、OGP画像を420社表記へ差し替え、公開前走査（実メール・認証情報・絶対パスの混入確認）を通して開発用private（`company-match-finder-dev`）へ保存し、公開版（`company-match-finder`）へnoreply作者コミットで反映済み（snapshot方式は公開用に使わない）。

- 2026-12-23に工程5の第22バッチ20社を追加して計460社とした（初期表示244社）。監査条件を修正し、OGP画像を460社表記へ差し替え、公開前走査を通して開発用privateへ保存し、公開版へ反映済みである。監査PASS後にOGP画像を460社表記へ差し替え、公開前走査（実メール・認証情報・絶対パスの混入確認）を通して開発用private（`company-match-finder-dev`）へ保存し、公開版（`company-match-finder`）へnoreply作者コミットで反映する（snapshot方式は公開用に使わない）。