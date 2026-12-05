# yoru-line-mcp

YORU. Sweets & Bar の公式LINEを、claude.ai のチャット（PC・スマホ）から操作するためのリモートMCPサーバー。
Cloudflare Workers で動く。**本番の `yoru-line` ワーカー（LINE Harness）とは別のワーカー**で、Harness の REST API を API キーで呼ぶだけ。本番側のコードやデプロイには一切触れない。

```
claude.ai ──(OAuth: Google)──▶ yoru-line-mcp ──(Bearer APIキー)──▶ yoru-line（Harness）──▶ LINE
   └─ 画像：署名付きURLへPUT ──▶ /upload/:token ──▶ Harness /api/images（R2）
```

## できること（ツール）

| ツール | 内容 | 書き込み |
|---|---|---|
| `line_overview` | 友だち数、LINE公式の統計（前日の友だち・ターゲットリーチ・ブロック）、直近配信の開封・クリック、フォーム送信数、計測リンクのクリック | なし |
| `follower_trend` | 期間の友だち数・ブロック数の推移（最大31日） | なし |
| `perk_report` | 追加クーポン／カムバック券の発行・使用、スタンプ獲得者、無料券累計、誕生月登録（月次レポート.mjs と同じ集計） | なし |
| `list_broadcasts` | 配信一覧と開封・クリック。refresh で LINE から取り直し | 集計の更新のみ |
| `create_image_upload_url` | 画像アップロード用の10分有効URLを発行 | なし |
| `prepare_broadcast` | 全員向け配信の**下書き**を作る（文章／画像／画像＋文章カード）。送信人数と確認トークンを返す | 下書き作成 |
| `test_send_broadcast` | 下書きをテスト受信者にだけ送る（管理画面で test_recipients の設定が必要） | 送信（自分宛て） |
| `send_broadcast` | 下書きを全員に送る。確認トークン（30分有効）が必要。**取り消し不可** | 送信 |
| `discard_broadcast_draft` | 下書きを削除（送信済みは消せない） | 削除 |

### 配信の安全装置
- いきなり送るツールは無い。必ず `prepare_broadcast` で下書き → 内容と人数をユーザーに見せる → 承認後に `send_broadcast`。
- `send_broadcast` は `prepare_broadcast` が発行した確認トークンと配信IDが一致しないと動かない。下書き以外（送信済み・予約）は送らない。
- 予約配信・タグ／セグメント配信・友だちの個別操作はあえて入れていない（必要になったら追加）。

### 画像の流れ
1. チャットに画像を添付して「これで配信して」と頼む
2. Claude が JPEG・長辺1600px・1MB以下に変換 → `create_image_upload_url` のURLへ PUT
3. 返ってきた公開URL（Harness の R2）を `prepare_broadcast` に渡す

アップロード先は JPEG/PNG・1MB以下のみ受け付ける（中身のバイト列で判定）。URLは署名付きで10分で失効。

### ログインできる人
`wrangler.jsonc` の `ALLOWED_EMAILS`（今は w.koi@aonamijapan.com, h.kawanabe@aonamijapan.com）。それ以外のGoogleアカウントはログイン後に403で弾く。追加・削除はここを書き換えて再デプロイ。

---

## デプロイ（GitHub Actions・推奨）

`deploy/yoru-line-mcp` ブランチに push すると `.github/workflows/deploy-yoru-line-mcp.yml` が動き、
KV の id 確認 → デプロイ → シークレット登録 → 疎通確認 まで行う。main への push では動かない。

必要な Actions シークレット（リポジトリの Settings → Secrets and variables → Actions）:
- `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID`（既存。本番デプロイと共用）
- `YORU_MCP_GOOGLE_CLIENT_ID` / `YORU_MCP_GOOGLE_CLIENT_SECRET`（Google Cloud プロジェクト `yoru-line-mcp` の OAuth クライアント）
- `YORU_MCP_HARNESS_API_KEY`（`system/line/.mcp.json` の LINE_HARNESS_API_KEY と同じ値）

署名鍵（SIGNING_KEY）と Cookie 鍵は初回だけワークフローが乱数で作る。
KV（`yoru-line-mcp-OAUTH_KV`）は Cloudflare 管理画面で手動作成済みで、id は `wrangler.jsonc` に記載（デプロイ用トークンに KV 作成権限が無いため）。

---

## 初回セットアップ（Mac のターミナルで手動デプロイする場合）

### 1. Google の OAuth クライアントを作る
Google Cloud Console → 「APIとサービス」→「認証情報」→「認証情報を作成」→「OAuth クライアント ID」
- アプリケーションの種類：**ウェブ アプリケーション**
- 承認済みのリダイレクト URI：`https://yoru-line-mcp.yoru-line.workers.dev/callback`
- OAuth 同意画面：aonamijapan.com が Google Workspace なら「内部」にする（組織外の人はそもそもログインできなくなる）

クライアントIDとシークレットを控える。

### 2. 依存を入れ直す
```bash
cd ~/system/line/mcp-remote
rm -rf node_modules   # Claudeの作業環境(Linux)で入れたものが残っているため
npm install
```

### 3. Cloudflare のアカウントを確認
```bash
npx wrangler whoami
```
`yoru-line` ワーカーがあるアカウントでログインしていること。違えば `npx wrangler login`。

### 4. KV を作って ID を貼る
```bash
npx wrangler kv namespace create OAUTH_KV
```
表示された `id` を `wrangler.jsonc` の `REPLACE_WITH_KV_ID` に貼る。

### 5. シークレットを登録
```bash
bash scripts/setup-secrets.sh
```
Google のクライアントIDとシークレットだけ聞かれる。Harness の API キーは `../.mcp.json` から読み、署名用の鍵は自動生成する。

### 6. デプロイ
```bash
npx wrangler deploy
```
表示されたURLが `https://yoru-line-mcp.yoru-line.workers.dev` でなければ、`wrangler.jsonc` の `MCP_RESOURCE` と手順1のリダイレクトURIをそのURLに合わせて、もう一度デプロイ。

確認：
```bash
curl -s https://yoru-line-mcp.yoru-line.workers.dev/.well-known/oauth-authorization-server | head -c 200
```

### 7. claude.ai 側
1. 設定 → Capabilities（機能）→ 通信を許可するドメインに `yoru-line-mcp.yoru-line.workers.dev` を追加（画像アップロード用）
2. カスタマイズ → コネクタ → 「カスタムコネクタを追加」→ URL に `https://yoru-line-mcp.yoru-line.workers.dev/mcp`
3. 「接続」→ 承認画面 → Google でログイン

h.kawanabe@ の人は、自分の Claude アカウントで 7-1〜7-3 を行う（コネクタと通信許可はアカウントごと）。

---

## 開発

```bash
npx tsc --noEmit                 # 型チェック
npx wrangler dev                 # OAuth込みでローカル起動（.dev.vars が必要）
npx wrangler dev dev/noauth.ts   # OAuth抜きでツールだけ試す。HARNESS_API_URL はモックへ向けること
```
`.dev.vars` はコミットしない（.gitignore 済み）。

## 運用メモ
- Harness の API が変わったら `src/tools.ts` を合わせる。使っているのは `/api/friends`, `/api/friends/count`, `/api/line-accounts/:id/follower-insight`, `/api/broadcasts*`, `/api/forms`, `/api/tracked-links`, `/api/images`。
- ログ：`npx wrangler tail yoru-line-mcp`
- 止めたいとき：claude.ai でコネクタを外す。完全に止めるなら `npx wrangler delete yoru-line-mcp`（本番の yoru-line には影響しない）。
