import { NextRequest, NextResponse } from "next/server";
import { getSupabaseConfig } from "../../../../auth";

export const runtime = "nodejs";
const required = ["WHATSAPP_VERIFY_TOKEN", "WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_BUSINESS_ACCOUNT_ID", "META_APP_SECRET", "WHATSAPP_ALLOWED_SENDERS", "SUPABASE_SERVICE_ROLE_KEY"];

export async function GET(request: NextRequest) {
  const accessToken = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!accessToken) return NextResponse.json({ error: "Admin session is missing." }, { status: 401 });
  const { url, key } = getSupabaseConfig();
  const authHeaders = { apikey: key, Authorization: `Bearer ${accessToken}` };
  const userResponse = await fetch(`${url}/auth/v1/user`, { headers: authHeaders, cache: "no-store" });
  const user = await userResponse.json().catch(() => ({}));
  if (!user?.id) return NextResponse.json({ error: "Invalid admin session." }, { status: 401 });
  const profileResponse = await fetch(`${url}/rest/v1/profiles?select=role&id=eq.${encodeURIComponent(user.id)}&limit=1`, { headers: authHeaders, cache: "no-store" });
  const profiles = await profileResponse.json().catch(() => []);
  if (!Array.isArray(profiles) || String(profiles[0]?.role || "").toLowerCase() !== "admin") return NextResponse.json({ error: "Admin access required." }, { status: 403 });
  const missing = required.filter((name) => !process.env[name]?.trim());
  let total = 0; let queued = 0; let ignored = 0; let latestReceivedAt: string | null = null;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (serviceKey) {
    const dataResponse = await fetch(`${url}/rest/v1/whatsapp_messages?select=created_at,processing_status&order=created_at.desc&limit=1000`, { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` }, cache: "no-store" });
    const rows = await dataResponse.json().catch(() => []);
    if (Array.isArray(rows)) { total = rows.length; latestReceivedAt = rows[0]?.created_at || null; queued = rows.filter((row: any) => row.processing_status === "queued").length; ignored = rows.filter((row: any) => row.processing_status === "ignored_unauthorized").length; }
  }
  return NextResponse.json({ configured: missing.length === 0, missing, latestReceivedAt, total, queued, ignored });
}
