# AGENTS.md — AI エージェント向けの作業ルール（synth-anatomy）

Claude Code・Codex など、このリポジトリで作業する AI エージェントは、最初にこのファイルを読むこと。

## 作業の約束

- 通常の変更は、レビューと動作確認を済ませて `main` に直接 push する。本人から頼まれたときはプルリクエストを作る。
- 変更する前に、関係する既存コードと `docs/design.md` を読む。
- 完了を報告する前に `node --test test/*.test.mjs` を実行し、全件成功を確認する。失敗したままで「完了」と言わない。
- テストが対象にするのは純粋ロジック層だけ。画面・音声・Service Worker を変更したときは、対応する動作確認をブラウザで行い、実行できなかった確認とその理由を報告する。
- 応答・コミットメッセージ・プルリクエストの説明は日本語で書く。略語は初出で正式名称や説明を添える（ファイル名・コマンド・コード内の識別子は変えない）。
- 秘密情報（API トークン、Cloudflare のアカウント情報など）をリポジトリに入れない。`.wrangler/` は `.gitignore` で除外済み。

## 環境

- Node.js 22。`package.json` はなく、依存関係の導入は不要（ビルドなしのバニラ JavaScript）。
- テスト: `node --test test/*.test.mjs`（Node.js 組み込みのテストランナー。純粋ロジック層が対象）
- ローカル確認: `python3 -m http.server 8767 --bind 127.0.0.1` を起動して http://localhost:8767/ を開く（`--bind` を付けないと同じネットワークの他の端末からも接続できてしまう）

## デプロイ

- Cloudflare の操作は公式の `cf` コマンドを優先する。コマンド名は `cf cli search "操作の説明"` で調べる。公開後は `cf pages get` で本番のブランチ、コミット、公開結果を確認する。引数と初回認証は README の「Cloudflare の公開状況を確認する」を参照。
- アプリの変更は、検証済みの `main` を push したあと、担当エージェントが続けて Cloudflare Pages の本番 `synth-anatomy` に直接公開する。毎回の公開確認は不要。
- 配信用フォルダーには `sw.js` の `PRECACHE` にある静的ファイルと `sw.js` をそろえる。`functions/` のあるリポジトリ直下で `wrangler pages deploy <配信用フォルダー> --project-name synth-anatomy --branch main` を実行する。公開後は https://synth-anatomy.pages.dev/ で変更した機能と `/api/ask` の状態を確認する。

## 構成の要点

- 全機能（エンジン・UI・解説・クエスト）が `content-params.js` の統一パラメーター定義を参照する。
- 画面は「使う」（自由に触る）と「鍛える」（クエスト）の2つ。クエストの内容は `content-quests.js`（実験・レシピの手順）と `content-recipes.js`（再現のお手本）。
- クエストや説明の文言には「この音源で本当に起きること」だけを書く。一般論では正しくても、このアプリでは音が変わらない組み合わせがある（`docs/design.md` の同名の節）。内容を足したら `test/quests-content.test.mjs` の点検が通ることを確かめる。
- 画面と本文の言葉は `docs/design.md` の「言葉の決まり」にそろえる（配線は「つなぐ」、回す部品は「ノブ」、ボタンの名前は帯と同じ、画面の左右に頼った言い方をしない）。
- 「Claude に聞く」は、Cloudflare Pages の関数（`functions/`）で Claude API へ中継する。API の鍵は Cloudflare の secret に置き、画面側のファイル・リポジトリ・ログに書かない。守り（入力の上限・回数制限・費用の計算）を変えたら `test/ask-relay.test.mjs`、欄の動き（`app.js` の「Claude に聞く」の節）を変えたら `test/ask-ui.test.mjs` が通ることを確かめる。ノブや設定を足したら中継のシステムの指示（`ASK_SYSTEM_PROMPT`）を、帯に出すものを変えたら Claude へ渡す画面の状態（`ask-engine.js` の `askContextText`）を合わせる（`docs/design.md` の「Claude に聞く」）。
- ファイルごとの役割は `README.md` の表、設計の詳細は `docs/design.md` を参照。
