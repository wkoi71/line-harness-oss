// LINE Harness（yoru-line ワーカー）の REST API を叩く薄いクライアント。
// 本番ワーカーには手を入れず、既存の API キー認証でアクセスする。

type Envelope<T> = { success: boolean; data?: T; error?: string; message?: string };

export class HarnessError extends Error {}

export class Harness {
	constructor(private env: Env) {}

	get accountId(): string {
		return this.env.HARNESS_ACCOUNT_ID;
	}

	async call<T>(
		method: "GET" | "POST" | "PUT" | "DELETE",
		path: string,
		body?: unknown,
		raw?: { data: ArrayBuffer; contentType: string },
	): Promise<T> {
		const headers: Record<string, string> = { Authorization: `Bearer ${this.env.HARNESS_API_KEY}` };
		let payload: BodyInit | undefined;
		if (raw) {
			headers["Content-Type"] = raw.contentType;
			payload = raw.data;
		} else if (body !== undefined) {
			headers["Content-Type"] = "application/json";
			payload = JSON.stringify(body);
		}
		const url = this.env.HARNESS_API_URL.replace(/\/$/, "") + path;
		// 同じアカウント内のワーカーは workers.dev 経由で呼べない（Cloudflare の制限）ため、
		// 本番ではサービスバインディング HARNESS 経由で呼ぶ。ローカル開発では通常の fetch。
		const doFetch = this.env.HARNESS ? this.env.HARNESS.fetch.bind(this.env.HARNESS) : fetch;
		const res = await doFetch(url, { method, headers, body: payload });
		const json = (await res.json().catch(() => null)) as Envelope<T> | null;
		if (!res.ok || !json?.success) {
			throw new HarnessError(`${method} ${path} → ${res.status}: ${json?.error ?? "応答なし"}`);
		}
		return json.data as T;
	}

	get<T>(path: string) {
		return this.call<T>("GET", path);
	}
}

/** 日本時間の日付 yyyyMMdd。offsetDays で前後にずらす。 */
export function jstYmd(offsetDays = 0, base = new Date()): string {
	const d = new Date(base.getTime() + offsetDays * 86400000);
	const p = new Intl.DateTimeFormat("en-CA", {
		timeZone: "Asia/Tokyo",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).formatToParts(d);
	const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
	return `${g("year")}${g("month")}${g("day")}`;
}

export function pick<T = unknown>(obj: Record<string, unknown>, ...keys: string[]): T | undefined {
	for (const k of keys) if (obj[k] !== undefined && obj[k] !== null) return obj[k] as T;
	return undefined;
}
