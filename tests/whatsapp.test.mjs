// Node 24: node --test tests/whatsapp.test.mjs
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { POST } from "../app/api/whatsapp-webhook/route.ts";

const secret = "synthetic-only";
const sender = "12025550183";
Object.assign(process.env, {
  META_APP_SECRET: secret, WHATSAPP_ALLOWED_SENDERS: sender,
  WHATSAPP_BUSINESS_ACCOUNT_ID: "71", WHATSAPP_PHONE_NUMBER_ID: "72",
  NEXT_PUBLIC_SUPABASE_URL: "https://mock.invalid", SUPABASE_SERVICE_ROLE_KEY: "mock-key",
});
let rows, logs;
beforeEach(t => {
  rows = new Map();
  logs = [];
  t.mock.method(console, "info", line => logs.push(JSON.parse(line)));
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.match(url, /on_conflict=message_id/);
    assert.match(init.headers.Prefer, /resolution=ignore-duplicates,return=representation/);
    const inserted = [];
    for (const row of JSON.parse(init.body)) {
      if (rows.has(row.message_id)) continue;
      rows.set(row.message_id, row);
      inserted.push({ id: rows.size });
    }
    return Response.json(inserted, { status: 201 });
  });
});
afterEach(() => {
  assert.doesNotMatch(JSON.stringify(logs), /15550100|private|synthetic-only|mock-key|raw_event/);
});
const message = { id: "synthetic", from: sender, type: "text", text: { body: "private 🩺" } };
async function send({ msg = message, phone = "72", business = "71", bad = false, raw } = {}) {
  const body = raw ?? JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{ id: business, changes: [{ field: "messages", value: {
      messaging_product: "whatsapp", metadata: { phone_number_id: phone }, messages: [msg],
    } }] }],
  }, null, 2);
  const signature = createHmac("sha256", bad ? "wrong" : secret).update(body).digest("hex");
  const response = await POST(new Request("https://mock.invalid/api/whatsapp-webhook", {
    method: "POST", body, headers: { "x-hub-signature-256": "sha256=" + signature },
  }));
  const events = logs.filter(l => l.requestId === response.headers.get("x-request-id"));
  assert.equal(events[0].event, "webhook_received");
  assert.ok(events.every(l => Date.parse(l.timestamp)));
  assert.equal(events[1].event, bad ? "signature_rejected" : "signature_validated");
  return { status: response.status, ...await response.json(), last: events.at(-1).event };
}
for (const [type, fields, column, value] of [
  ["text", {}, "text_body", message.text.body],
  ["image", { image: { id: "img" } }, "image_id", "img"],
  ["document", { document: { mime_type: "application/pdf", id: "pdf" } }, "document_id", "pdf"],
]) test("valid signed " + type, async () => {
  const result = await send({ msg: { id: message.id, from: sender, type, ...fields, ...(type === "text" && message) } });
  assert.equal(result.status, 200);
  assert.equal(result.stored, 1);
  assert.equal(rows.get(message.id)[column], value);
  assert.equal(rows.get(message.id).processing_status, "queued");
  assert.ok(logs.some(l => l.event === "message_stored" && l.count === 1));
});
test("duplicate retry", async () => {
  await send();
  assert.equal((await send()).stored, 0);
  assert.equal(rows.size, 1);
  assert.ok(logs.some(l => l.event === "duplicate_message"));
});
test("unauthorized sender never queued", async () => {
  await send({ msg: { ...message, from: "15550100101" } });
  assert.equal(rows.get(message.id).processing_status, "ignored_unauthorized");
  assert.ok(logs.some(l => l.event === "unauthorized_sender"));
});
for (const key of ["business", "phone"]) test(key + " mismatch", async () => {
  assert.equal((await send({ [key]: "999" })).stored, 0);
  assert.ok(logs.some(l => l.event === "account_id_mismatch" && l[key + "Mismatch"]));
  assert.equal(fetch.mock.callCount(), 0);
});
test("invalid signature", async () => {
  assert.equal((await send({ bad: true })).status, 401);
  assert.equal(fetch.mock.callCount(), 0);
});
test("malformed signed payload", async () => {
  assert.equal((await send({ raw: "{" })).status, 400);
  assert.equal((await send({ msg: null })).last, "malformed_payload");
  assert.equal(fetch.mock.callCount(), 0);
});
test("database failure", async () => {
  fetch.mock.mockImplementation(() => { throw new Error("private"); });
  const result = await send();
  assert.equal(result.status, 500);
  assert.equal(result.last, "supabase_insert_failed");
});
