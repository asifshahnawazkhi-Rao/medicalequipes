import { NextRequest, NextResponse } from "next/server";
import { getSupabaseConfig } from "../../../auth";
import { publishSocialPost } from "../social-publisher";

export const maxDuration = 60;

export async function POST(request: NextRequest) {
  try {
    const accessToken = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
    if (!accessToken) return NextResponse.json({ error: "Admin session is missing." }, { status: 401 });

    const body = await request.json() as {
      title?: string; caption?: string; instagramCaption?: string; imageUrl?: string; imageUrls?: string[]; websiteUrl?: string;
      mediaType?: "image" | "video" | "pdf";
      publishFacebook?: boolean; publishInstagram?: boolean;
    };
    if (!body.title?.trim() || !body.caption?.trim() || !body.imageUrl?.trim()) {
      return NextResponse.json({ error: "Title, caption and image are required." }, { status: 400 });
    }
    const facebookCaption = [body.title.trim(), body.caption.trim()].join("\n\n") + (body.websiteUrl?.trim() ? `\n\nLearn more: ${body.websiteUrl.trim()}` : "");
    const instagramBody = body.instagramCaption?.trim() || body.caption.trim();
    const instagramCaption = [body.title.trim(), instagramBody].join("\n\n") + (body.websiteUrl?.trim() ? `\n\nLearn more: ${body.websiteUrl.trim()}` : "");
    if (facebookCaption.length > 10000) return NextResponse.json({ error: `Facebook caption exceeds the 10,000-character limit (${facebookCaption.length}).` }, { status: 400 });
    if (body.publishInstagram && instagramCaption.length > 2200) return NextResponse.json({ error: `Instagram caption exceeds the 2,200-character limit after automatic additions (${instagramCaption.length}). Edit the Instagram caption before publishing.` }, { status: 400 });
    if (!body.publishFacebook && !body.publishInstagram) {
      return NextResponse.json({ error: "Select Facebook, Instagram, or both." }, { status: 400 });
    }

    const { url, key } = getSupabaseConfig();
    const headers = { apikey: key, Authorization: `Bearer ${accessToken}` };
    const profileResponse = await fetch(`${url}/rest/v1/profiles?select=id,role&id=eq.${encodeURIComponent((await (await fetch(`${url}/auth/v1/user`, { headers, cache: "no-store" })).json()).id || "")}&limit=1`, { headers, cache: "no-store" });
    const profiles = await profileResponse.json().catch(() => []);
    if (!profileResponse.ok || !Array.isArray(profiles) || String(profiles[0]?.role ?? "").toLowerCase() !== "admin") {
      return NextResponse.json({ error: "Only an administrator can publish social posts." }, { status: 403 });
    }

    const { facebook, instagram } = await publishSocialPost({
      title: body.title,
      caption: body.caption,
      instagramCaption: body.instagramCaption,
      imageUrl: body.imageUrl,
      imageUrls: Array.isArray(body.imageUrls) ? body.imageUrls : undefined,
      mediaType: body.mediaType || "image",
      websiteUrl: body.websiteUrl,
      publishFacebook: Boolean(body.publishFacebook),
      publishInstagram: Boolean(body.publishInstagram),
      deferInstagramVideo: body.mediaType === "video" && Boolean(body.publishInstagram),
    });

    return NextResponse.json({ ok: facebook.status === "published" || instagram.status === "published", facebook, instagram });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Social post could not be published." }, { status: 502 });
  }
}
