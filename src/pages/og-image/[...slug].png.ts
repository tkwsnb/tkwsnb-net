import { getAllPosts } from "@/data/post";
import { getFormattedDate } from "@/utils/date";
import { createPostOgImagePng } from "@/utils/og-image";
import type { APIContext, InferGetStaticPropsType } from "astro";

type Props = InferGetStaticPropsType<typeof getStaticPaths>;

export async function GET(context: APIContext) {
	const { body, pubDate, title } = context.props as Props;
	const postDate = getFormattedDate(pubDate);
	const png = await createPostOgImagePng({
		body,
		title,
		pubDate: postDate,
	});

	return new Response(png, {
		headers: {
			"Cache-Control": "public, max-age=31536000, immutable",
			"Content-Type": "image/png",
		},
	});
}

export async function getStaticPaths() {
	const posts = await getAllPosts();
	return posts
		.filter(({ data }) => !data.ogImage)
		.map((post) => ({
			params: { slug: post.id },
			props: {
				body: post.body,
				pubDate: post.data.updatedDate ?? post.data.publishDate,
				title: post.data.title,
			},
		}));
}
