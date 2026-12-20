import fs from "node:fs/promises";
import path from "node:path";
import { siteConfig } from "@/site.config";
import { Resvg } from "@resvg/resvg-js";
import satori, { type SatoriOptions } from "satori";
import sharp from "sharp";
import { extractVideoId, validateVideoId } from "./youtube";

/** OGP画像の標準幅 */
export const OG_IMAGE_WIDTH = 1200;
/** OGP画像の標準高さ */
export const OG_IMAGE_HEIGHT = 630;

/** YouTubeサムネイルの取得優先順（高解像度からフォールバック） */
const YOUTUBE_THUMBNAIL_VARIANTS = ["maxresdefault", "sddefault", "hqdefault"] as const;

/** YouTubeが返す120x90のダミー画像を弾くための最小幅 */
const MIN_VALID_THUMBNAIL_WIDTH = 320;

/** サムネイル取得のタイムアウト（ミリ秒） */
const FETCH_TIMEOUT_MS = 10_000;

/** Markdown中のYouTube URL候補を拾う正規表現 */
const YOUTUBE_URL_CANDIDATE_PATTERN =
	/https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/[^\s)\]">]+|youtu\.be\/[^\s)\]">]+)/g;

/** :::youtube{videoId="..."} ディレクティブからvideoIdを拾う正規表現 */
const YOUTUBE_DIRECTIVE_PATTERN = /:::youtube\{[^}]*videoId="([a-zA-Z0-9_-]{11})"/g;

/** fetch互換の関数型（テスト時のモック注入用） */
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

type FontEntry = SatoriOptions["fonts"][number];

let cachedFontsPromise: Promise<FontEntry[]> | null = null;

/**
 * 記事本文から最初に登場するYouTube動画IDを抽出する
 */
export function extractFirstYouTubeVideoId(markdown: string | undefined): string | null {
	if (!markdown) {
		return null;
	}

	let earliestIndex = Number.POSITIVE_INFINITY;
	let earliestVideoId: string | null = null;

	// URL形式（watch / youtu.be / embed）を探索
	for (const match of markdown.matchAll(YOUTUBE_URL_CANDIDATE_PATTERN)) {
		const videoId = extractVideoId(match[0]);
		const matchIndex = match.index ?? Number.POSITIVE_INFINITY;
		if (videoId && matchIndex < earliestIndex) {
			earliestIndex = matchIndex;
			earliestVideoId = videoId;
		}
	}

	// :::youtube ディレクティブ記法を探索
	for (const match of markdown.matchAll(YOUTUBE_DIRECTIVE_PATTERN)) {
		const videoId = match[1];
		const matchIndex = match.index ?? Number.POSITIVE_INFINITY;
		if (videoId && validateVideoId(videoId) && matchIndex < earliestIndex) {
			earliestIndex = matchIndex;
			earliestVideoId = videoId;
		}
	}

	return earliestVideoId;
}

/**
 * YouTubeのvideoIdからサムネイル候補URL一覧を生成する
 */
export function getYouTubeThumbnailCandidates(videoId: string): string[] {
	if (!validateVideoId(videoId)) {
		return [];
	}

	const trimmed = videoId.trim();
	return YOUTUBE_THUMBNAIL_VARIANTS.map(
		(variant) => `https://i.ytimg.com/vi/${trimmed}/${variant}.jpg`,
	);
}

/**
 * YouTubeのサムネイル画像を解像度順に取得する
 * ダミー画像（120x90）や404/失敗はスキップして次の候補へ進む
 */
export async function fetchYouTubeThumbnailBuffer(
	videoId: string,
	fetchImpl: FetchLike = fetch,
): Promise<Uint8Array<ArrayBuffer> | null> {
	const candidates = getYouTubeThumbnailCandidates(videoId);

	for (const url of candidates) {
		try {
			const response = await fetchImpl(url, {
				signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
			});
			if (!response.ok) {
				continue;
			}

			const contentType = response.headers.get("content-type") ?? "";
			if (!contentType.startsWith("image/")) {
				continue;
			}

			const rawBytes = new Uint8Array(await response.arrayBuffer());
			const metadata = await sharp(rawBytes).metadata();
			if ((metadata.width ?? 0) < MIN_VALID_THUMBNAIL_WIDTH) {
				continue;
			}

			return rawBytes;
		} catch {
			// 個別候補の取得・デコード失敗時は次の解像度候補を試す
		}
	}

	return null;
}

/**
 * 任意の画像バイト列を1200x630のPNGに変換する
 * 4:3サムネ（sddefault / hqdefault）の上下黒帯も中央トリミングで自然に除去される
 */
export async function resizeToOgPng(imageBytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
	const buffer = await sharp(imageBytes)
		.resize(OG_IMAGE_WIDTH, OG_IMAGE_HEIGHT, {
			fit: "cover",
			position: "centre",
		})
		.png()
		.toBuffer();

	return new Uint8Array(buffer);
}

/**
 * フォールバックOGPカード用のローカル日本語フォントを読み込んでキャッシュする
 */
function loadLocalFonts(): Promise<FontEntry[]> {
	if (!cachedFontsPromise) {
		cachedFontsPromise = (async () => {
			const regularPath = path.resolve("src/assets/fonts/MPLUS1p-Regular.ttf");
			const boldPath = path.resolve("src/assets/fonts/MPLUS1p-Bold.ttf");
			const [regularData, boldData] = await Promise.all([
				fs.readFile(regularPath),
				fs.readFile(boldPath),
			]);
			return [
				{
					name: "M PLUS 1p",
					data: regularData,
					weight: 400,
					style: "normal",
				},
				{
					name: "M PLUS 1p",
					data: boldData,
					weight: 700,
					style: "normal",
				},
			];
		})();
	}

	return cachedFontsPromise;
}

/**
 * YouTubeサムネが使えない記事向けのテキストカードOGP画像をローカル生成する
 */
export async function renderFallbackOgPng(
	title: string,
	pubDate: string,
): Promise<Uint8Array<ArrayBuffer>> {
	const fonts = await loadLocalFonts();
	const markup = {
		type: "div",
		props: {
			style: {
				display: "flex",
				flexDirection: "column",
				width: "100%",
				height: "100%",
				backgroundColor: "#1d1f21",
				color: "#c9cacc",
				fontFamily: "M PLUS 1p",
			},
			children: [
				{
					type: "div",
					props: {
						style: {
							display: "flex",
							flexDirection: "column",
							flex: 1,
							width: "100%",
							padding: "64px",
							justifyContent: "center",
						},
						children: [
							{
								type: "div",
								props: {
									style: {
										fontSize: "28px",
										marginBottom: "24px",
										color: "#9ca3af",
									},
									children: pubDate,
								},
							},
							{
								type: "div",
								props: {
									style: {
										fontSize: "64px",
										fontWeight: 700,
										lineHeight: 1.3,
										color: "#ffffff",
									},
									children: title,
								},
							},
						],
					},
				},
				{
					type: "div",
					props: {
						style: {
							display: "flex",
							alignItems: "center",
							justifyContent: "space-between",
							width: "100%",
							padding: "36px 64px",
							borderTop: "4px solid #2bbc89",
							fontSize: "24px",
						},
						children: [
							{
								type: "div",
								props: {
									style: {
										display: "flex",
										alignItems: "center",
										color: "#ffffff",
										fontWeight: 700,
									},
									children: siteConfig.title,
								},
							},
							{
								type: "div",
								props: {
									style: {
										display: "flex",
										alignItems: "center",
										color: "#c9cacc",
									},
									children: `by ${siteConfig.author}`,
								},
							},
						],
					},
				},
			],
		},
	};

	// satoriはReact風のプレーンオブジェクトを受け取るため、型定義と最小限の整合だけ取る
	const svg = await satori(markup as unknown as Parameters<typeof satori>[0], {
		width: OG_IMAGE_WIDTH,
		height: OG_IMAGE_HEIGHT,
		fonts,
	});
	const pngData = new Resvg(svg).render().asPng();
	return new Uint8Array(pngData);
}

/**
 * 記事のOGP画像PNGを生成する
 * YouTubeリンクがあればサムネイル画像を1200x630化して返し、無ければテキストカードを生成する
 */
export async function createPostOgImagePng(params: {
	body?: string | undefined;
	title: string;
	pubDate: string;
	fetchImpl?: FetchLike | undefined;
}): Promise<Uint8Array<ArrayBuffer>> {
	const { body, title, pubDate, fetchImpl } = params;
	const videoId = extractFirstYouTubeVideoId(body);

	if (videoId) {
		const thumbnail = await fetchYouTubeThumbnailBuffer(videoId, fetchImpl);
		if (thumbnail) {
			return await resizeToOgPng(thumbnail);
		}
		console.warn(
			`[og-image] YouTubeサムネイルの取得に失敗したためフォールバック生成します: ${title} (${videoId})`,
		);
	}

	return await renderFallbackOgPng(title, pubDate);
}
