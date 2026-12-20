// @ts-nocheck
import { describe, expect, test } from "bun:test";
import sharp from "sharp";
import {
	OG_IMAGE_HEIGHT,
	OG_IMAGE_WIDTH,
	createPostOgImagePng,
	extractFirstYouTubeVideoId,
	fetchYouTubeThumbnailBuffer,
	getYouTubeThumbnailCandidates,
	resizeToOgPng,
} from "./og-image";

/** テスト用の単色JPEG/PNGバッファを生成するヘルパー */
async function createTestImageBuffer(
	width: number,
	height: number,
	format: "jpeg" | "png" = "jpeg",
) {
	const image = sharp({
		create: {
			width,
			height,
			channels: 3,
			background: { r: 43, g: 188, b: 137 },
		},
	});
	return format === "jpeg" ? await image.jpeg().toBuffer() : await image.png().toBuffer();
}

describe("YouTube動画ID抽出", () => {
	test("通常のwatch URLからvideoIdを抽出できること", () => {
		const md = "https://www.youtube.com/watch?v=20xsntIVokk\n\n感想本文";
		expect(extractFirstYouTubeVideoId(md)).toBe("20xsntIVokk");
	});

	test("短縮youtu.be URL（クエリパラメータ付き）からvideoIdを抽出できること", () => {
		const md = "https://youtu.be/J9mRYxvPkI4?si=t6prm1tOjvhe6482";
		expect(extractFirstYouTubeVideoId(md)).toBe("J9mRYxvPkI4");
	});

	test("Markdownリンク形式のYouTube URLからvideoIdを抽出できること", () => {
		const md = '[https://youtu.be/wG2nM6QduOY](https://youtu.be/wG2nM6QduOY "リンクを共有")';
		expect(extractFirstYouTubeVideoId(md)).toBe("wG2nM6QduOY");
	});

	test("複数リンクがある場合は最初のvideoIdを返すこと", () => {
		const md = `
## 1本目
https://www.youtube.com/watch?v=2qBDK2CybaU
## 2本目
https://www.youtube.com/watch?v=lKAbsStDtlM
		`;
		expect(extractFirstYouTubeVideoId(md)).toBe("2qBDK2CybaU");
	});

	test("youtubeディレクティブ記法からvideoIdを抽出できること", () => {
		const md = ':::youtube{videoId="dQw4w9WgXcQ" title="テスト"}';
		expect(extractFirstYouTubeVideoId(md)).toBe("dQw4w9WgXcQ");
	});

	test("YouTubeリンクが含まれない記事はnullを返すこと", () => {
		expect(extractFirstYouTubeVideoId("映画の感想だけ書いた記事。")).toBeNull();
		expect(extractFirstYouTubeVideoId(undefined)).toBeNull();
	});
});

describe("YouTubeサムネイル候補URL生成", () => {
	test("解像度の高い順（maxresdefault → sddefault → hqdefault）でURL候補を返すこと", () => {
		expect(getYouTubeThumbnailCandidates("20xsntIVokk")).toEqual([
			"https://i.ytimg.com/vi/20xsntIVokk/maxresdefault.jpg",
			"https://i.ytimg.com/vi/20xsntIVokk/sddefault.jpg",
			"https://i.ytimg.com/vi/20xsntIVokk/hqdefault.jpg",
		]);
	});

	test("不正なvideoIdに対しては空配列を返すこと", () => {
		expect(getYouTubeThumbnailCandidates("invalid")).toEqual([]);
	});
});

describe("YouTubeサムネイル取得とフォールバック", () => {
	test("maxresdefaultが404のときsddefaultへフォールバックすること", async () => {
		const sdImage = await createTestImageBuffer(640, 480);
		const calledUrls: string[] = [];

		const mockFetch = async (input: string | URL | Request) => {
			const url = input.toString();
			calledUrls.push(url);
			if (url.includes("maxresdefault.jpg")) {
				return new Response("Not Found", { status: 404 });
			}
			return new Response(new Uint8Array(sdImage), {
				status: 200,
				headers: { "Content-Type": "image/jpeg" },
			});
		};

		const result = await fetchYouTubeThumbnailBuffer("20xsntIVokk", mockFetch);
		expect(result).not.toBeNull();
		expect(calledUrls).toEqual([
			"https://i.ytimg.com/vi/20xsntIVokk/maxresdefault.jpg",
			"https://i.ytimg.com/vi/20xsntIVokk/sddefault.jpg",
		]);
	});

	test("120x90のダミー画像が返った場合はスキップして次の候補を使うこと", async () => {
		const tinyPlaceholder = await createTestImageBuffer(120, 90);
		const hqImage = await createTestImageBuffer(480, 360);

		const mockFetch = async (input: string | URL | Request) => {
			const url = input.toString();
			if (url.includes("hqdefault.jpg")) {
				return new Response(new Uint8Array(hqImage), {
					status: 200,
					headers: { "Content-Type": "image/jpeg" },
				});
			}
			return new Response(new Uint8Array(tinyPlaceholder), {
				status: 200,
				headers: { "Content-Type": "image/jpeg" },
			});
		};

		const result = await fetchYouTubeThumbnailBuffer("20xsntIVokk", mockFetch);
		expect(result).not.toBeNull();
		const meta = await sharp(result).metadata();
		expect(meta.width).toBe(480);
	});

	test("全候補が失敗した場合はnullを返すこと", async () => {
		const mockFetch = async () => new Response("error", { status: 500 });
		const result = await fetchYouTubeThumbnailBuffer("20xsntIVokk", mockFetch);
		expect(result).toBeNull();
	});
});

describe("OGP画像PNG生成", () => {
	test("任意の画像を1200x630のPNGに変換できること", async () => {
		const source = await createTestImageBuffer(640, 480);
		const png = await resizeToOgPng(new Uint8Array(source));
		const meta = await sharp(png).metadata();

		expect(meta.format).toBe("png");
		expect(meta.width).toBe(OG_IMAGE_WIDTH);
		expect(meta.height).toBe(OG_IMAGE_HEIGHT);
	});

	test("YouTubeリンクありの記事ではサムネを1200x630のPNGとして生成すること", async () => {
		const ytImage = await createTestImageBuffer(1280, 720);
		const mockFetch = async () =>
			new Response(new Uint8Array(ytImage), {
				status: 200,
				headers: { "Content-Type": "image/jpeg" },
			});

		const png = await createPostOgImagePng({
			body: "https://www.youtube.com/watch?v=20xsntIVokk",
			title: "逆転裁判(2012)",
			pubDate: "2026/12/20",
			fetchImpl: mockFetch,
		});
		const meta = await sharp(png).metadata();

		expect(meta.format).toBe("png");
		expect(meta.width).toBe(OG_IMAGE_WIDTH);
		expect(meta.height).toBe(OG_IMAGE_HEIGHT);
	});

	test("YouTubeリンクなしの記事ではローカルフォントでフォールバックOGP画像を生成すること", async () => {
		const png = await createPostOgImagePng({
			body: "リンク無しの感想記事。",
			title: "ファイト・クラブ(1999)",
			pubDate: "2025/08/10",
		});
		const meta = await sharp(png).metadata();

		expect(meta.format).toBe("png");
		expect(meta.width).toBe(OG_IMAGE_WIDTH);
		expect(meta.height).toBe(OG_IMAGE_HEIGHT);
	});
});
