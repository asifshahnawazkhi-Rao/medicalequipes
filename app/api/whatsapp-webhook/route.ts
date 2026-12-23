import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";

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

function signatureIsValid(rawBody: Buffer, signature: string | null) {
  const secret = process.env.META_APP_SECRET;
  if (!secret?.trim() || !signature?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const supplied = signature.slice("sha256=".length);
  if (!/^[a-f0-9]{64}$/.test(supplied)) return false;
  return timingSafeEqual(Buffer.from(expected, "utf8"), Buffer.from(supplied, "utf8"));
}

async function supabaseInsert(rows: Record<string, unknown>[]) {
  const url = env("NEXT_PUBLIC_SUPABASE_URL").replace(/\/$/, "");
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  const response = await fetch(`${url}/rest/v1/whatsapp_messages?on_conflict=message_id&select=id`, {
    method: "POST",
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json", Prefer: "resolution=ignore-duplicates,return=representation" },
    body: JSON.stringify(rows),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`WhatsApp message storage failed (${response.status}).`);
  const inserted = await response.json();
  if (!Array.isArray(inserted) || inserted.length > rows.length) throw new Error();
  return inserted.length;
}

function extractMessages(payload: any, log: Logger) {
  const rows: Record<string, unknown>[] = [];
  const expectedPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  const expectedBusinessId = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID?.trim();
  if (payload?.object !== "whatsapp_business_account" || !Array.isArray(payload.entry)) throw new Error();
  for (const entry of payload.entry) {
    if (!Array.isArray(entry?.changes)) throw new Error();
    for (const change of entry.changes) {
      if (typeof change?.field !== "string") throw new Error();
      if (change.field !== "messages") continue;
      if (!change.value || typeof change.value !== "object" || Array.isArray(change.value)) throw new Error();
      const messages = change.value.messages ?? [];
      if (!Array.isArray(messages)) throw new Error();
      const metadata = change?.value?.metadata;
      const businessMismatch = String(entry.id ?? "") !== expectedBusinessId;
      const phoneMismatch = String(metadata?.phone_number_id ?? "") !== expectedPhoneId;
      if (businessMismatch || phoneMismatch) {
        log("account_id_mismatch", messages.length, { businessMismatch, phoneMismatch });
        continue;
      }
      for (const message of messages as WhatsAppMessage[]) {
        if (typeof message?.id !== "string" || !message.id.trim() ||
            typeof message.from !== "string" || !/^\d+$/.test(message.from) ||
            typeof message.type !== "string" || !message.type) throw new Error();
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
  }
  return rows;
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const configuredToken = process.env.WHATSAPP_VERIFY_TOKEN?.trim();
  const mode = params.get("hub.mode")?.trim();
  const verifyToken = params.get("hub.verify_token")?.trim();
  const challenge = params.get("hub.challenge");
  if (!configuredToken || !mode || !verifyToken || !challenge?.trim() || mode !== "subscribe" || verifyToken !== configuredToken) {
    return new Response("Forbidden", { status: 403 });
  }
  return new Response(challenge, { status: 200 });
}


type Logger = (event: string, count?: number, flags?: {
  businessMismatch: boolean; phoneMismatch: boolean
}) => void;

export async function POST(request: Request) {
  const requestId = randomUUID();
  const log: Logger = (event, count, flags) => {
    console.info(JSON.stringify({ timestamp: new Date().toISOString(), requestId, event, count, ...flags }));
  };
  const reply = (status: number, body: object) =>
    Response.json(body, { status, headers: { "X-Request-ID": requestId } });

  log("webhook_received");
  let rows: Record<string, unknown>[];
  try {
    const bytes = Buffer.from(await request.arrayBuffer());
    if (!signatureIsValid(bytes, request.headers.get("x-hub-signature-256"))) {
      log("signature_rejected");
      return reply(401, { error: "Invalid signature." });
    }
    log("signature_validated");
    if (!configured("WHATSAPP_PHONE_NUMBER_ID") || !configured("WHATSAPP_BUSINESS_ACCOUNT_ID")) {
      log("configuration_missing");
      return reply(503, { error: "WhatsApp account configuration is incomplete." });
    }
    rows = extractMessages(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)), log);
  } catch {
    log("malformed_payload");
    return reply(400, { error: "Malformed WhatsApp payload." });
  }

  const ignored = rows.filter(row => !row.is_authorized_sender).length;
  if (ignored) log("unauthorized_sender", ignored);
  try {
    const stored = rows.length ? await supabaseInsert(rows) : 0;
    if (stored) log("message_stored", stored);
    if (stored < rows.length) log("duplicate_message", rows.length - stored);
    log("webhook_completed", rows.length);
    return reply(200, { received: true, stored });
  } catch {
    log("supabase_insert_failed", rows.length);
    return reply(500, { error: "Webhook event could not be stored." });
  }
}
