#!/bin/bash
# yoru-line-mcp のシークレットを Cloudflare に登録する。Mac のターミナルで実行。
#   cd ~/system/line/mcp-remote && bash scripts/setup-secrets.sh
# - HARNESS_API_KEY は ../.mcp.json から読む（画面には出さない）
# - COOKIE_ENCRYPTION_KEY / SIGNING_KEY は乱数で生成
# - GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET だけ貼り付けを求める
set -euo pipefail
cd "$(dirname "$0")/.."

put() { printf '%s' "$2" | npx wrangler secret put "$1" >/dev/null && echo "  ✓ $1"; }

HARNESS_KEY=$(node -e "console.log(require('../.mcp.json').mcpServers['line-harness'].env.LINE_HARNESS_API_KEY)")
[ -n "$HARNESS_KEY" ] || { echo "../.mcp.json から API キーを読めませんでした"; exit 1; }

read -r -p "Google OAuth クライアントID: " GID
read -r -s -p "Google OAuth クライアントシークレット: " GSECRET; echo

echo "登録中…"
put HARNESS_API_KEY "$HARNESS_KEY"
put GOOGLE_CLIENT_ID "$GID"
put GOOGLE_CLIENT_SECRET "$GSECRET"
put COOKIE_ENCRYPTION_KEY "$(openssl rand -hex 32)"
put SIGNING_KEY "$(openssl rand -hex 32)"
echo "完了。npx wrangler secret list で確認できます。"
