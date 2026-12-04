import { env } from "cloudflare:workers";
import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { GoogleHandler } from "./google-handler";
import { registerTools } from "./tools";

// 認証時の情報（トークンに暗号化して保存）。getMcpAuthContext()?.props で読める。
export type Props = {
	name: string;
	email: string;
};

function createServer() {
	const server = new McpServer(
		{ name: "yoru-line", version: "0.1.0" },
		{
			instructions:
				"YORU. Sweets & Bar（人吉市の夜カフェ）の公式LINEを操作する。配信は必ず prepare_broadcast で下書きを作り、内容と送信人数をユーザーに見せて明示的な承認を得てから send_broadcast を呼ぶ。画像はチャットの添付を create_image_upload_url で上げてから使う。",
		},
	);
	registerTools(server, env as unknown as Env);
	return server;
}

const mcpHandler = createMcpHandler(createServer);

export default new OAuthProvider<Env>({
	apiHandler: {
		fetch(request: Request, env: Env, ctx: ExecutionContext) {
			return mcpHandler(request, env, ctx);
		},
	},
	apiRoute: "/mcp",
	authorizeEndpoint: "/authorize",
	clientRegistrationEndpoint: "/register",
	defaultHandler: GoogleHandler as any,
	tokenEndpoint: "/token",
	resourceMetadata: { resource: (env as unknown as Env).MCP_RESOURCE },
});
