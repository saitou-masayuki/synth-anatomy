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

- Node.js 22。画面の動作に依存パッケージは不要（ビルドなしのバニラ JavaScript）。Worker の公開には `worker/package.json` のツールを使う。
- テスト: `node --test test/*.test.mjs`（Node.js 組み込みのテストランナー。純粋ロジック層が対象）
- ローカル確認: `python3 -m http.server 8767 --bind 127.0.0.1` を起動して http://localhost:8767/ を開く（`--bind` を付けないと同じネットワークの他の端末からも接続できてしまう）

## デプロイ

- 配信先は Worker `synth-anatomy`。検証済みの版から `npm ci --prefix worker` と `node tools/deploy-worker.mjs` を実行し、公式の `cf` で公開する。公開手順と復旧手順は README.md の「Cloudflare Workers への公開」に従う。
- Pages は元の住所から Worker に転送する。初回切替後の日常の更新は Worker を配信し、正式 URL https://synth-anatomy.pages.dev/ で画面と `/api/ask` を確認する。

## 構成の要点

- 全機能（エンジン・UI・解説・クエスト）が `content-params.js` の統一パラメーター定義を参照する。
- 画面は「使う」（自由に触る）と「鍛える」（クエスト）の2つ。クエストの内容は `content-quests.js`（実験・レシピの手順）と `content-recipes.js`（再現のお手本）。
- クエストや説明の文言には「この音源で本当に起きること」だけを書く。一般論では正しくても、このアプリでは音が変わらない組み合わせがある（`docs/design.md` の同名の節）。内容を足したら `test/quests-content.test.mjs` の点検が通ることを確かめる。
- 画面と本文の言葉は `docs/design.md` の「言葉の決まり」にそろえる（配線は「つなぐ」、回す部品は「ノブ」、ボタンの名前は帯と同じ、画面の左右に頼った言い方をしない）。
- 「Claude に聞く」は、Cloudflare Worker の共通処理（`functions/`）で Claude API へ中継する。API の鍵は Cloudflare の secret に置き、画面側のファイル・リポジトリ・ログに書かない。守り（入力の上限・回数制限・費用の計算）を変えたら `test/ask-relay.test.mjs`、欄の動き（`app.js` の「Claude に聞く」の節）を変えたら `test/ask-ui.test.mjs` が通ることを確かめる。ノブや設定を足したら中継のシステムの指示（`ASK_SYSTEM_PROMPT`）を、帯に出すものを変えたら Claude へ渡す画面の状態（`ask-engine.js` の `askContextText`）を合わせる（`docs/design.md` の「Claude に聞く」）。
- ファイルごとの役割は `README.md` の表、設計の詳細は `docs/design.md` を参照。
