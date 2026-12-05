import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { Harness, jstYmd, pick } from "./harness";
import { signToken, verifyToken } from "./signing";

type Rec = Record<string, unknown>;

const ok = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
const fail = (e: unknown) => ({
	content: [{ type: "text" as const, text: JSON.stringify({ success: false, error: String(e instanceof Error ? e.message : e) }) }],
	isError: true,
});

const UPLOAD_TTL_MS = 10 * 60 * 1000;
const SEND_TTL_MS = 30 * 60 * 1000;
const MAX_TEXT = 5000;

function meta(f: Rec): Rec {
	const m = f.metadata;
	if (!m) return {};
	if (typeof m === "object") return m as Rec;
	try {
		return JSON.parse(String(m)) as Rec;
	} catch {
		return {};
	}
}

async function allFriends(h: Harness): Promise<Rec[]> {
	const out: Rec[] = [];
	for (let offset = 0; offset < 20000; offset += 100) {
		const page = await h.get<{ items?: Rec[]; hasNextPage?: boolean }>(
			`/api/friends?limit=100&offset=${offset}&lineAccountId=${encodeURIComponent(h.accountId)}`,
		);
		out.push(...(page.items ?? []));
		if (!page.hasNextPage) break;
	}
	return out;
}

function followerInsight(h: Harness, ymd: string) {
	return h.get<{ status?: string; followers?: number | null; targetedReaches?: number | null; blocks?: number | null }>(
		`/api/line-accounts/${encodeURIComponent(h.accountId)}/follower-insight?date=${ymd}`,
	);
}

function rate(n: unknown, d: unknown): string | null {
	const a = Number(n);
	const b = Number(d);
	return b > 0 && Number.isFinite(a) ? `${Math.round((a / b) * 1000) / 10}%` : null;
}

export function registerTools(server: McpServer, env: Env): void {
	const h = new Harness(env);

	// ───────────── 分析（読み取りのみ） ─────────────

	server.registerTool(
		"line_overview",
		{
			title: "YORU. 公式LINEの現況",
			description:
				"YORU. Sweets & Bar の公式LINEの現況をまとめて返す。友だち数（Harness上）、LINE公式の統計（前日時点の友だち数・ターゲットリーチ・ブロック数）、直近の配信とその開封・クリック、フォーム送信数、計測リンクのクリック数。分析の最初に呼ぶ。",
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async () => {
			try {
				const acc = encodeURIComponent(h.accountId);
				const [count, insight, broadcasts, forms, links] = await Promise.all([
					h.get<{ count: number }>(`/api/friends/count?lineAccountId=${acc}`).catch((e) => ({ error: String(e) })),
					followerInsight(h, jstYmd(-1)).catch((e) => ({ error: String(e) })),
					h.get<Rec[]>(`/api/broadcasts?lineAccountId=${acc}`).catch(() => [] as Rec[]),
					h.get<Rec[]>("/api/forms").catch(() => [] as Rec[]),
					h.get<Rec[]>("/api/tracked-links").catch(() => [] as Rec[]),
				]);
				const sent = broadcasts
					.filter((b) => b.status === "sent")
					.sort((a, b) => String(b.sentAt ?? "").localeCompare(String(a.sentAt ?? "")))
					.slice(0, 5);
				const recent = await Promise.all(
					sent.map(async (b) => {
						const ins = await h.get<Rec | null>(`/api/broadcasts/${b.id}/insight`).catch(() => null);
						return {
							id: b.id,
							title: b.title,
							sentAt: b.sentAt,
							sentTo: b.successCount ?? b.totalCount,
							opened: ins?.uniqueImpression ?? null,
							clicked: ins?.uniqueClick ?? null,
							openRate: ins?.openRate ?? rate(ins?.uniqueImpression, ins?.delivered),
							clickRate: ins?.clickRate ?? rate(ins?.uniqueClick, ins?.delivered),
						};
					}),
				);
				return ok({
					asOf: jstYmd(0),
					friendsInHarness: count,
					lineOfficialStats: { date: jstYmd(-1), ...insight },
					recentBroadcasts: recent,
					drafts: broadcasts.filter((b) => b.status === "draft").map((b) => ({ id: b.id, title: b.title, createdAt: b.createdAt })),
					forms: forms.map((f) => ({ name: f.name, submissions: pick(f, "submit_count", "submitCount") ?? 0 })),
					trackedLinks: (() => {
						const named = links.filter((l) => !String(l.name ?? "").startsWith("auto:"));
						const auto = links.filter((l) => String(l.name ?? "").startsWith("auto:"));
						const autoClicks = auto.reduce((n, l) => n + (Number(pick(l, "click_count", "clickCount")) || 0), 0);
						return [
							...named.map((l) => ({ name: l.name, clicks: pick(l, "click_count", "clickCount") ?? 0 })),
							...(auto.length ? [{ name: `自動生成リンク（${auto.length}本の合計）`, clicks: autoClicks }] : []),
						];
					})(),
					notes: [
						"lineOfficialStats は LINE 側の集計で、前日分が翌日に確定する。友だちが少ないとターゲットリーチ等が出ないことがある。",
						"開封・クリックは配信の翌日以降に集計される。",
					],
				});
			} catch (e) {
				return fail(e);
			}
		},
	);

	server.registerTool(
		"follower_trend",
		{
			title: "友だち数の推移",
			description:
				"LINE公式の統計から、指定期間の日ごとの友だち数・ターゲットリーチ・ブロック数を返す（最大31日）。日付は日本時間の YYYY-MM-DD。当日分はまだ無い。",
			inputSchema: z.object({
				from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("開始日 YYYY-MM-DD"),
				to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("終了日 YYYY-MM-DD（昨日まで）"),
			}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ from, to }) => {
			try {
				const start = new Date(`${from}T00:00:00+09:00`);
				const end = new Date(`${to}T00:00:00+09:00`);
				const days = Math.round((end.getTime() - start.getTime()) / 86400000) + 1;
				if (!(days >= 1 && days <= 31)) throw new Error("期間は1〜31日で指定してください");
				const rows = [];
				for (let i = 0; i < days; i++) {
					const ymd = jstYmd(i, start);
					const r = await followerInsight(h, ymd).catch((e) => ({ error: String(e) }));
					rows.push({ ...r, date: `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6)}` });
				}
				return ok({ rows });
			} catch (e) {
				return fail(e);
			}
		},
	);

	server.registerTool(
		"perk_report",
		{
			title: "特典・来店の集計",
			description:
				"友だちのメタデータから、追加クーポン・カムバック券の発行／使用、スタンプ獲得者（＝実来店）、無料券の累計発行、誕生月の登録数、ブロック数を集計する（月次レポート.mjs と同じ集計）。友だち一覧を全件読むので少し時間がかかる。個人名は返さない。",
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async () => {
			try {
				const friends = await allFriends(h);
				const total = friends.length;
				const has = (k: string) => friends.filter((f) => meta(f)[k]).length;
				const welcomeIssued = has("welcome_issued_date");
				const welcomeUsed = has("welcome_used_at");
				const comebackIssued = has("comeback_issued_date");
				const comebackUsed = has("comeback_used_at");
				const stamped = friends.filter(
					(f) => Number(meta(f).stamp_count) > 0 || Number(meta(f).stamp_rewards_total) > 0,
				).length;
				const blocked = friends.filter((f) => f.isFollowing === false || f.is_following === 0).length;
				return ok({
					friends: total,
					blocked,
					blockRate: rate(blocked, total),
					welcomeCoupon: { issued: welcomeIssued, used: welcomeUsed, useRate: rate(welcomeUsed, welcomeIssued) },
					comebackCoupon: { issued: comebackIssued, used: comebackUsed, useRate: rate(comebackUsed, comebackIssued) },
					stampHolders: { count: stamped, shareOfFriends: rate(stamped, total) },
					freeDrinkRewardsIssuedTotal: friends.reduce((n, f) => n + (Number(meta(f).stamp_rewards_total) || 0), 0),
					birthMonthRegistered: has("birth_month"),
				});
			} catch (e) {
				return fail(e);
			}
		},
	);

	server.registerTool(
		"list_broadcasts",
		{
			title: "配信の一覧と成果",
			description:
				"配信（送信済み・下書き・予約）の一覧を新しい順に返す。送信済みには開封数・クリック数を付ける。refresh=true で LINE から最新の数値を取り直す（送信済みのみ）。",
			inputSchema: z.object({
				limit: z.number().int().min(1).max(30).default(10),
				refresh: z.boolean().default(false),
			}),
			annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ limit, refresh }) => {
			try {
				const list = await h.get<Rec[]>(`/api/broadcasts?lineAccountId=${encodeURIComponent(h.accountId)}`);
				const items = list
					.sort((a, b) =>
						String(b.sentAt ?? b.createdAt ?? "").localeCompare(String(a.sentAt ?? a.createdAt ?? "")),
					)
					.slice(0, limit);
				const rows = await Promise.all(
					items.map(async (b) => {
						let ins: Rec | null = null;
						if (b.status === "sent") {
							if (refresh) await h.call("POST", `/api/broadcasts/${b.id}/fetch-insight`).catch(() => null);
							ins = await h.get<Rec | null>(`/api/broadcasts/${b.id}/insight`).catch(() => null);
						}
						return {
							id: b.id,
							title: b.title,
							status: b.status,
							messageType: b.messageType,
							content: String(b.messageContent ?? "").slice(0, 200),
							createdAt: b.createdAt,
							scheduledAt: b.scheduledAt,
							sentAt: b.sentAt,
							sentTo: b.successCount ?? b.totalCount,
							delivered: ins?.delivered ?? null,
							opened: ins?.uniqueImpression ?? null,
							clicked: ins?.uniqueClick ?? null,
							openRate: ins?.openRate ?? rate(ins?.uniqueImpression, ins?.delivered),
							clickRate: ins?.clickRate ?? rate(ins?.uniqueClick, ins?.delivered),
						};
					}),
				);
				return ok({ broadcasts: rows });
			} catch (e) {
				return fail(e);
			}
		},
	);

	// ───────────── 画像アップロード ─────────────

	server.registerTool(
		"create_image_upload_url",
		{
			title: "画像アップロード用URLを発行",
			description:
				"チャットに添付された画像を配信に使うための、10分間有効なアップロードURLを発行する。手順：(1) 画像を JPEG に変換し、長辺1600px以下・1MB以下にする（LINEのプレビュー画像の上限に合わせるため）。(2) シェルから `curl -sS -X PUT --data-binary @photo.jpg -H 'Content-Type: image/jpeg' '<uploadUrl>'` で送る。(3) 返ってくる JSON の url を prepare_broadcast の imageUrl に渡す。PNG も可（Content-Type: image/png）。",
			annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
		},
		async () => {
			try {
				const exp = Date.now() + UPLOAD_TTL_MS;
				const token = await signToken(env.SIGNING_KEY, { p: "upload", exp, n: crypto.randomUUID() });
				const origin = new URL(env.MCP_RESOURCE).origin;
				return ok({
					uploadUrl: `${origin}/upload/${token}`,
					expiresAt: new Date(exp).toISOString(),
					method: "PUT",
					accepts: ["image/jpeg", "image/png"],
					maxBytes: 1_000_000,
				});
			} catch (e) {
				return fail(e);
			}
		},
	);

	// ───────────── 配信（下書き → 確認 → 送信） ─────────────

	server.registerTool(
		"prepare_broadcast",
		{
			title: "配信の下書きを作る",
			description:
				"友だち全員向けの配信を『下書き』として作る（まだ送らない）。kind: text=文章のみ / image=画像のみ / image_with_text=画像の下に文章が付くカード1通。戻り値の送信人数と内容をユーザーにそのまま見せ、ユーザーが明示的に『送って』と言うまで send_broadcast を呼ばないこと。1通は友だち数ぶんの通数を消費する。",
			inputSchema: z.object({
				kind: z.enum(["text", "image", "image_with_text"]),
				text: z.string().max(MAX_TEXT).optional().describe("本文（text と image_with_text で必須）"),
				imageUrl: z
					.string()
					.url()
					.optional()
					.describe("画像URL（image と image_with_text で必須）。create_image_upload_url で上げた画像の url"),
				aspectRatio: z
					.string()
					.regex(/^\d+:\d+$/)
					.default("1:1")
					.describe("image_with_text の画像の縦横比（幅:高さ）。元画像に合わせる。例 1:1, 4:3, 3:4"),
				title: z.string().max(100).optional().describe("管理画面用の件名（お客様には見えない）"),
			}),
			annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
		},
		async ({ kind, text, imageUrl, aspectRatio, title }) => {
			try {
				if (kind !== "image" && !text?.trim()) throw new Error("text が必要です");
				if (kind !== "text") {
					if (!imageUrl) throw new Error("imageUrl が必要です");
					if (!imageUrl.startsWith("https://")) throw new Error("imageUrl は https である必要があります");
				}
				let messageType: "text" | "image" | "flex";
				let messageContent: string;
				let altText: string | undefined;
				if (kind === "text") {
					messageType = "text";
					messageContent = text!;
				} else if (kind === "image") {
					messageType = "image";
					messageContent = JSON.stringify({ originalContentUrl: imageUrl, previewImageUrl: imageUrl });
				} else {
					messageType = "flex";
					altText = text!.replace(/\s+/g, " ").slice(0, 100);
					messageContent = JSON.stringify({
						type: "bubble",
						hero: { type: "image", url: imageUrl, size: "full", aspectMode: "cover", aspectRatio },
						body: {
							type: "box",
							layout: "vertical",
							contents: [{ type: "text", text: text!, wrap: true, size: "md" }],
						},
					});
				}
				const created = await h.call<Rec>("POST", "/api/broadcasts", {
					title: title ?? `Claude配信 ${jstYmd(0)}`,
					messageType,
					messageContent,
					targetType: "all",
					lineAccountId: h.accountId,
					altText,
					trackLinks: true,
				});
				const id = String(created.id);
				const preview = await h.get<{ count: number }>(`/api/broadcasts/${id}/preview-count`).catch(() => null);
				const exp = Date.now() + SEND_TTL_MS;
				const confirmToken = await signToken(env.SIGNING_KEY, { p: "send", exp, b: id });
				return ok({
					broadcastId: id,
					status: "draft",
					recipients: preview?.count ?? null,
					preview: { kind, text: text ?? null, imageUrl: imageUrl ?? null },
					confirmToken,
					confirmTokenExpiresAt: new Date(exp).toISOString(),
					next: "内容と送信人数をユーザーに見せて承認を待つ。自分だけに試し送りするなら test_send_broadcast。やめるなら discard_broadcast_draft。",
				});
			} catch (e) {
				return fail(e);
			}
		},
	);

	server.registerTool(
		"find_friend",
		{
			title: "友だちを名前で探す",
			description:
				"LINEの表示名の一部で友だちを探し、ID と表示名だけを返す（テスト受信者の登録に使う）。表示名は本名と違うことがある。",
			inputSchema: z.object({ name: z.string().min(1).describe("LINEの表示名の一部") }),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ name }) => {
			try {
				const page = await h.get<{ items?: Rec[] }>(
					`/api/friends?limit=20&includeTags=false&lineAccountId=${encodeURIComponent(h.accountId)}&search=${encodeURIComponent(name)}`,
				);
				return ok({
					friends: (page.items ?? []).map((f) => ({
						id: f.id,
						displayName: pick(f, "displayName", "display_name"),
						isFollowing: pick(f, "isFollowing", "is_following"),
					})),
				});
			} catch (e) {
				return fail(e);
			}
		},
	);

	server.registerTool(
		"get_test_recipients",
		{
			title: "テスト受信者を見る",
			description: "test_send_broadcast で試し送りが届く相手（テスト受信者）の一覧を返す。",
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async () => {
			try {
				const r = await h.get<Rec[]>(
					`/api/account-settings/test-recipients?accountId=${encodeURIComponent(h.accountId)}`,
				);
				return ok({ testRecipients: r.map((f) => ({ id: f.id, displayName: f.displayName })) });
			} catch (e) {
				return fail(e);
			}
		},
	);

	server.registerTool(
		"set_test_recipients",
		{
			title: "テスト受信者を設定",
			description:
				"試し送りが届く相手を、指定した友だちIDの一覧で置き換える（find_friend で調べたID）。ユーザーが誰を登録するか明示したときだけ使う。",
			inputSchema: z.object({ friendIds: z.array(z.string()).min(1).max(5) }),
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ friendIds }) => {
			try {
				await h.call("PUT", "/api/account-settings/test-recipients", { accountId: h.accountId, friendIds });
				const r = await h.get<Rec[]>(
					`/api/account-settings/test-recipients?accountId=${encodeURIComponent(h.accountId)}`,
				);
				return ok({ success: true, testRecipients: r.map((f) => ({ id: f.id, displayName: f.displayName })) });
			} catch (e) {
				return fail(e);
			}
		},
	);

	server.registerTool(
		"test_send_broadcast",
		{
			title: "下書きを試し送り",
			description:
				"下書きの配信を、管理画面で設定したテスト受信者（account_settings の test_recipients）にだけ送る。本番の友だちには届かない。",
			inputSchema: z.object({ broadcastId: z.string() }),
			annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
		},
		async ({ broadcastId }) => {
			try {
				const r = await h.call<Rec>("POST", `/api/broadcasts/${encodeURIComponent(broadcastId)}/test-send`);
				return ok({ success: true, result: r });
			} catch (e) {
				return fail(e);
			}
		},
	);

	server.registerTool(
		"send_broadcast",
		{
			title: "配信を送信（取り消し不可）",
			description:
				"prepare_broadcast で作った下書きを友だち全員に送る。取り消しできない。ユーザーが内容と人数を見たうえで、この会話の中で明示的に送信を指示した場合だけ呼ぶ。確認トークンは30分で失効する。",
			inputSchema: z.object({
				broadcastId: z.string(),
				confirmToken: z.string().describe("prepare_broadcast が返した confirmToken"),
			}),
			annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
		},
		async ({ broadcastId, confirmToken }) => {
			try {
				const p = await verifyToken(env.SIGNING_KEY, confirmToken);
				if (!p || p.p !== "send" || p.b !== broadcastId) {
					throw new Error("確認トークンが無効か期限切れです。prepare_broadcast からやり直してください");
				}
				const b = await h.get<Rec>(`/api/broadcasts/${encodeURIComponent(broadcastId)}`);
				if (b.status !== "draft") throw new Error(`この配信は status=${String(b.status)} のため送れません`);
				const r = await h.call<Rec>("POST", `/api/broadcasts/${encodeURIComponent(broadcastId)}/send`);
				return ok({
					success: true,
					broadcastId,
					status: r.status,
					totalCount: r.totalCount,
					successCount: r.successCount,
				});
			} catch (e) {
				return fail(e);
			}
		},
	);

	server.registerTool(
		"discard_broadcast_draft",
		{
			title: "下書きを削除",
			description: "送らないことにした下書きの配信を削除する。送信済み・予約済みは消せない。",
			inputSchema: z.object({ broadcastId: z.string() }),
			annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
		},
		async ({ broadcastId }) => {
			try {
				const b = await h.get<Rec>(`/api/broadcasts/${encodeURIComponent(broadcastId)}`);
				if (b.status !== "draft") throw new Error(`status=${String(b.status)} のため削除しません`);
				await h.call("DELETE", `/api/broadcasts/${encodeURIComponent(broadcastId)}`);
				return ok({ success: true, deleted: broadcastId });
			} catch (e) {
				return fail(e);
			}
		},
	);
}
