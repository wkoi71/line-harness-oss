// 期限付きの署名トークン（HMAC-SHA256）。KVを使わないので、発行直後に別リージョンで
// 検証しても整合性の遅れに当たらない。
const enc = new TextEncoder();

function toB64url(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string): Uint8Array {
	const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
	const bin = atob(b64);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

async function hmacKey(secret: string): Promise<CryptoKey> {
	if (!secret || secret.length < 32) throw new Error("SIGNING_KEY が未設定か短すぎます（32文字以上）");
	return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
		"sign",
		"verify",
	]);
}

export type TokenPayload =
	| { p: "upload"; exp: number; n: string }
	| { p: "send"; exp: number; b: string };

export async function signToken(secret: string, payload: TokenPayload): Promise<string> {
	const body = toB64url(enc.encode(JSON.stringify(payload)));
	const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(body)));
	return `${body}.${toB64url(sig)}`;
}

/** 署名と期限を確かめて中身を返す。不正・期限切れなら null。 */
export async function verifyToken(secret: string, token: string, now = Date.now()): Promise<TokenPayload | null> {
	const [body, sig] = token.split(".");
	if (!body || !sig) return null;
	let ok = false;
	try {
		ok = await crypto.subtle.verify("HMAC", await hmacKey(secret), fromB64url(sig), enc.encode(body));
	} catch {
		return null;
	}
	if (!ok) return null;
	try {
		const payload = JSON.parse(new TextDecoder().decode(fromB64url(body))) as TokenPayload;
		if (typeof payload.exp !== "number" || payload.exp < now) return null;
		return payload;
	} catch {
		return null;
	}
}
