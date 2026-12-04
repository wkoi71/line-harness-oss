import { Hono } from "hono";
import { Harness } from "./harness";
import { verifyToken } from "./signing";

// PUT /upload/:token — 署名付きURLで受けた画像を Harness の /api/images に転送し、公開URLを返す。
// 認証は URL の署名（10分有効）で行う。API キーはこのワーカーの外に出ない。
const MAX_BYTES = 1_000_000;

function sniff(bytes: Uint8Array): "image/jpeg" | "image/png" | null {
	if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
	if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
	return null;
}

export const uploadApp = new Hono<{ Bindings: Env }>();

const handle = async (c: any) => {
	const env = c.env as Env;
	const p = await verifyToken(env.SIGNING_KEY, c.req.param("token"));
	if (!p || p.p !== "upload") return c.json({ success: false, error: "アップロードURLが無効か期限切れです" }, 403);

	const len = Number(c.req.header("Content-Length") ?? 0);
	if (len > MAX_BYTES) return c.json({ success: false, error: `1MB以下にしてください（${len} bytes）` }, 413);
	const data = await c.req.arrayBuffer();
	if (data.byteLength === 0) return c.json({ success: false, error: "空のファイルです" }, 400);
	if (data.byteLength > MAX_BYTES) {
		return c.json({ success: false, error: `1MB以下にしてください（${data.byteLength} bytes）` }, 413);
	}
	const type = sniff(new Uint8Array(data.slice(0, 8)));
	if (!type) return c.json({ success: false, error: "JPEG か PNG のみ受け付けます" }, 415);

	try {
		const r = await new Harness(env).call<{ url: string; key: string; size: number }>(
			"POST",
			"/api/images",
			undefined,
			{ data, contentType: type },
		);
		return c.json({ success: true, url: r.url, size: r.size, mimeType: type }, 201);
	} catch (e) {
		return c.json({ success: false, error: String(e instanceof Error ? e.message : e) }, 502);
	}
};

uploadApp.put("/upload/:token", handle);
uploadApp.post("/upload/:token", handle);
