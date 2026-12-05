// 手書きの Env 定義（wrangler types を使わない）。
// vars は wrangler.jsonc、secrets は `wrangler secret put` で入れる。
interface Env {
	OAUTH_KV: KVNamespace;
	HARNESS?: Fetcher; // サービスバインディング（本番の yoru-line ワーカー）

	// vars
	MCP_RESOURCE: string; // 例: https://yoru-line-mcp.yoru-line.workers.dev/mcp
	HARNESS_API_URL: string; // 例: https://yoru-line.yoru-line.workers.dev
	HARNESS_ACCOUNT_ID: string; // LINE Harness の lineAccountId
	ALLOWED_EMAILS: string; // カンマ区切り。ここに無いGoogleアカウントはログイン不可
	HOSTED_DOMAIN?: string; // Googleログイン画面のドメインヒント（制限は ALLOWED_EMAILS で行う）

	// secrets
	GOOGLE_CLIENT_ID: string;
	GOOGLE_CLIENT_SECRET: string;
	COOKIE_ENCRYPTION_KEY: string;
	SIGNING_KEY: string; // アップロードURL・配信確認トークンの署名用
	HARNESS_API_KEY: string;
}
