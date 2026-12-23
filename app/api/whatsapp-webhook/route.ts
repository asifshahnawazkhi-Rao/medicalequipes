import { createHmac, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";

type WhatsAppMessage = {
  from?: string;
  id?: string;
  timestamp?: string;
  type?: string;
  text?: { body?: string };
  image?: { id?: string; caption?: string; mime_type?: string };
  document?: { id?: string; filename?: string; caption?: string; mime_type?: string };
};

function env(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not configured.`);
  return value;
}

function allowedSenders() {
  return new Set((process.env.WHATSAPP_ALLOWED_SENDERS || "").split(",").map((item) => item.trim().replace(/\D/g, "")).filter(Boolean));
}

function configured(name: string) {
  return Boolean(process.env[name]?.trim());
}

function signatureIsValid(rawBody: string, signature: string | null) {
  const secret = process.env.META_APP_SECRET;
  if (!secret || !signature?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const supplied = signature.slice("sha256=".length);
  if (expected.length !== supplied.length) return false;
  return timingSafeEqual(Buffer.from(expected, "utf8"), Buffer.from(supplied, "utf8"));
}

async function supabaseInsert(rows: Record<string, unknown>[]) {
  const url = env("NEXT_PUBLIC_SUPABASE_URL").replace(/\/$/, "");
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  const response = await fetch(`${url}/rest/v1/whatsapp_messages`, {
    method: "POST",
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json", Prefer: "resolution=ignore-duplicates,return=minimal" },
    body: JSON.stringify(rows),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`WhatsApp message storage failed (${response.status}).`);
}

function extractMessages(payload: any) {
  const rows: Record<string, unknown>[] = [];
  const expectedPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  const expectedBusinessId = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID?.trim();
  for (const entry of payload?.entry || []) for (const change of entry?.changes || []) {
    const metadata = change?.value?.metadata;
    if (expectedBusinessId && String(entry?.id || "") !== expectedBusinessId) continue;
    if (expectedPhoneId && String(metadata?.phone_number_id || "") !== expectedPhoneId) continue;
    for (const message of (change?.value?.messages || []) as WhatsAppMessage[]) {
      if (!message.id || !message.from) continue;
      const type = message.type || "unknown";
      const media = type === "image" ? message.image : type === "document" ? message.document : undefined;
      const mimeType = (media as any)?.mime_type || null;
      rows.push({
        message_id: message.id,
        sender_phone: message.from.replace(/\D/g, ""),
        message_timestamp: message.timestamp ? new Date(Number(message.timestamp) * 1000).toISOString() : null,
        message_type: type,
        text_body: message.text?.body || (media as any)?.caption || null,
        image_id: type === "image" ? message.image?.id || null : null,
        document_id: type === "document" && mimeType === "application/pdf" ? message.document?.id || null : null,
        media_filename: type === "document" ? message.document?.filename || null : null,
        media_mime_type: mimeType,
        is_authorized_sender: allowedSenders().has(message.from.replace(/\D/g, "")),
        processing_status: allowedSenders().has(message.from.replace(/\D/g, "")) ? "queued" : "ignored_unauthorized",
        raw_event: payload,
      });
    }
  }
  return rows;
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const configuredToken = process.env.WHATSAPP_VERIFY_TOKEN?.trim();
  const mode = params.get("hub.mode")?.trim();
  const verifyToken = params.get("hub.verify_token")?.trim();
  const challenge = params.get("hub.challenge");
  if (!configuredToken || !mode || !verifyToken || !challenge || mode !== "subscribe" || verifyToken !== configuredToken) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  return new NextResponse(challenge, { status: 200 });
}

export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  if (!signatureIsValid(rawBody, request.headers.get("x-hub-signature-256"))) return NextResponse.json({ error: "Invalid signature." }, { status: 401 });
  let payload: unknown;
  try { payload = JSON.parse(rawBody); } catch { return NextResponse.json({ error: "Invalid JSON." }, { status: 400 }); }
  try {
    if (!configured("WHATSAPP_PHONE_NUMBER_ID") || !configured("WHATSAPP_BUSINESS_ACCOUNT_ID")) return NextResponse.json({ error: "WhatsApp account configuration is incomplete." }, { status: 503 });
    if (!payload || typeof payload !== "object" || !Array.isArray((payload as any).entry)) return NextResponse.json({ error: "Malformed WhatsApp payload." }, { status: 400 });
    const rows = extractMessages(payload);
    if (rows.length) await supabaseInsert(rows);
    return NextResponse.json({ received: true, stored: rows.length }, { status: 200 });
  } catch (error) {
    console.error("WhatsApp webhook storage error", error instanceof Error ? error.message : "unknown");
    return NextResponse.json({ error: "Webhook event could not be stored." }, { status: 500 });
  }
}
