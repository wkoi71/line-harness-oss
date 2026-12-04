// ローカル検証専用：OAuthを通さずにツールを直接叩く。本番ではデプロイしない。
// 使い方: npx wrangler dev dev/noauth.ts （.dev.vars の HARNESS_API_URL をモックへ向ける）
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { registerTools } from "../src/tools";
import { uploadApp } from "../src/upload";
export default {
  fetch(req: Request, env: Env, ctx: ExecutionContext) {
    const u = new URL(req.url);
    if (u.pathname.startsWith("/upload/")) return uploadApp.fetch(req, env, ctx);
    const h = createMcpHandler(() => { const s = new McpServer({ name: "t", version: "0" }); registerTools(s, env); return s; });
    return h(req, env, ctx);
  },
};
