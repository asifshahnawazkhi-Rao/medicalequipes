import { NextRequest, NextResponse } from "next/server";
import { getSupabaseConfig } from "../../../../auth";

export const runtime = "nodejs";
const required = ["NEXT_PUBLIC_SUPABASE_URL", "WHATSAPP_VERIFY_TOKEN", "WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_BUSINESS_ACCOUNT_ID", "META_APP_SECRET", "WHATSAPP_ALLOWED_SENDERS", "SUPABASE_SERVICE_ROLE_KEY"];

export async function GET(request: NextRequest) {
  const accessToken = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!accessToken) return NextResponse.json({ error: "Admin session is missing." }, { status: 401 });
  try {
    const { url, key } = getSupabaseConfig();
    const authHeaders = { apikey: key, Authorization: `Bearer ${accessToken}` };
    const userResponse = await fetch(`${url}/auth/v1/user`, { headers: authHeaders, cache: "no-store" });
    const user = await userResponse.json().catch(() => ({}));
    if (!user?.id) return NextResponse.json({ error: "Invalid admin session." }, { status: 401 });
    const profileResponse = await fetch(`${url}/rest/v1/profiles?select=role&id=eq.${encodeURIComponent(user.id)}&limit=1`, { headers: authHeaders, cache: "no-store" });
    if (!profileResponse.ok) throw new Error();
    const profiles = await profileResponse.json().catch(() => []);
    if (!Array.isArray(profiles) || String(profiles[0]?.role || "").toLowerCase() !== "admin") return NextResponse.json({ error: "Admin access required." }, { status: 403 });
    const missing = required.filter((name) => !process.env[name]?.trim());
    async function exactCount(status?: string) {
      const filter = status ? "&processing_status=eq." + status : "";
      const result = await fetch(url + "/rest/v1/whatsapp_messages?select=created_at&order=created_at.desc&limit=1" + filter, {
        headers: { ...authHeaders, Prefer: "count=exact" }, cache: "no-store",
      });
      const match = result.headers.get("content-range")?.match(/\/(\d+)$/);
      if (!result.ok || !match) throw new Error();
      const count = Number(match[1]);
      const rows = await result.json();
      if (!Array.isArray(rows) || (count && !rows[0]?.created_at)) throw new Error();
      return { count, latest: rows[0]?.created_at ?? null };
    }
    const [all, queued, ignored, failed] = await Promise.all([
      exactCount(), exactCount("queued"), exactCount("ignored_unauthorized"), exactCount("failed"),
    ]);
    return NextResponse.json({
      configured: !missing.length, missing, latestReceivedAt: all.latest,
      total: all.count, queued: queued.count, ignored: ignored.count, failed: failed.count,
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ error: "Could not load WhatsApp database statistics." }, { status: 502 });
  }
}
