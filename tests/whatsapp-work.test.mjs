import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import {
  work,
  checkSources,
  validate,
  download,
  fields,
  media,
} from "../lib/wa.ts";
Object.assign(process.env, {
  WHATSAPP_ACCESS_TOKEN: "mock",
  WHATSAPP_PHONE_NUMBER_ID: "11",
  WHATSAPP_ALLOWED_SENDERS: "12025550183",
  SUPABASE_SERVICE_ROLE_KEY: "fake",
  NEXT_PUBLIC_SUPABASE_URL: "https://db.invalid",
  OPENAI_API_KEY: "mock",
});
const sender = "12025550183";
import {readFileSync} from "node:fs";
const jpeg=readFileSync(new URL("../offline-gateway/sample.jpeg",import.meta.url)),pdf=readFileSync(new URL("../offline-gateway/sample.pdf",import.meta.url));
const product = (name) =>
  Object.fromEntries(fields.map((f) => [f, f === "name" ? name : ""]));
function row(type = "text", text = "Pump") {
  return {
    id: randomUUID(),
    message_type: type,
    text_body: text,
    image_id: type === "image" ? "13" : null,
    document_id: type === "document" ? "14" : null,
    media_mime_type:
      type === "image"
        ? "image/jpeg"
        : type === "document"
          ? "application/pdf"
          : null,
    sender_phone: sender,
    is_authorized_sender: true,
  };
}
let rows, job, ticket, files, ai, outputs, fail, downloads, calls;
beforeEach((t) => {
  rows = [row()];
  ticket = randomUUID();
  job = {
    id: randomUUID(),
    kind: "analyze",
    ticket,
    state: "pending",
    updated_at: "test",
  };
  files = new Map();
  ai = [];
  outputs = [product("Pump")];
  fail = "";
  downloads = 0;
  calls = 0;
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const u = new URL(url),
      path = u.pathname;
    const body = () => JSON.parse(init.body);
    if (path === "/rest/v1/rpc/wa_take") {
      if (body().capability !== job.ticket || job.state !== "pending")
        return Response.json([]);
      Object.assign(job, {
        ticket: null,
        revision: randomUUID(),
        state: "downloading",
        sources: rows.map((x) => x.id),
      });
      return Response.json([job]);
    }
    if (path === "/rest/v1/wa_jobs") {
      if (u.searchParams.get("revision") !== "eq." + job.revision)
        return Response.json([]);
      job.revision = randomUUID();
      Object.assign(job, body(), { sources: rows.map((x) => x.id) });
      return Response.json([job]);
    }
    if (path === "/rest/v1/whatsapp_messages") return Response.json(rows);
    if (path.startsWith("/storage/")) {
      if (init.method === "POST") {
        files.set(path, init.body);
        return Response.json({});
      }
      return files.has(path)
        ? new Response(files.get(path), {
            headers: {
              "content-type": path.endsWith("pdf")
                ? "application/pdf"
                : "image/jpeg",
            },
          })
        : new Response(null, { status: 404 });
    }
    const doc = path.endsWith("14"),
      bytes = doc ? pdf : jpeg,
      mime = doc ? "application/pdf" : "image/jpeg";
    if (u.hostname === "graph.facebook.com") {
      calls++;
      return Response.json({
        url:
          "https://" +
          (fail === "host" ? "bad.invalid" : "lookaside.fbsbx.com") +
          path,
        id: doc ? "14" : "13",
        mime_type: mime,
        file_size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("base64"),
      });
    }
    if (u.hostname === "lookaside.fbsbx.com") {
      downloads++;
      if (fail === "download" || (fail === "expired" && downloads === 1))
        return new Response(null, { status: 404 });
      return new Response(bytes, { headers: { "content-type": mime } });
    }
    if (u.hostname === "api.openai.com") {
      ai.push(body());
      if (fail === "ai")
        return new Response("sensitive upstream response", { status: 429 });
      return Response.json({
        status: "completed",
        output: [
          {
            content: [
              {
                type: "output_text",
                text: JSON.stringify({
                  products: outputs.map((x) => ({ refs: [1], ...x })),
                }),
              },
            ],
          },
        ],
      });
    }
    throw new Error("unexpected network");
  });
});
test("text only, no seller fallback or invented price", async () => {
  await work(ticket);
  assert.equal(job.state, "ready");
  assert.equal(job.drafts[0].info.contact, "");
  assert.equal(job.drafts[0].info.price, "Call for Price");
  assert.ok(!JSON.stringify(ai).includes(sender));
  assert.equal(ai[0].store, false);
  assert.equal(calls, 0);
});
for (const caption of [null, "Pump caption"])
  test("image with caption " + caption, async () => {
    rows = [row("image", caption)];
    await work(ticket);
    assert.equal(files.size, 1);
    const content = ai[0].input[0].content;
    assert.equal(content[1].type, "input_image");
    assert.ok(content[0].text.endsWith(caption || "\n"));
    assert.equal(job.state, "ready");
  });
test("PDF yields separate review drafts", async () => {
  rows = [row("document", null)];
  outputs.push(product("Bed"));
  await work(ticket);
  assert.equal(ai[0].input[0].content[1].type, "input_file");
  assert.deepEqual(
    job.drafts.map((d) => d.info.name),
    ["Pump", "Bed"],
  );
  assert.notEqual(job.drafts[0].id, job.drafts[1].id);
});
test("mixed group and one-use dispatch", async () => {
  rows = [row(), row("image"), row("document")];
  await work(ticket);
  await work(ticket);
  assert.equal(ai.length, 1);
  assert.equal(job.drafts.length, 1);
  assert.equal(job.sources.length, 3);
  assert.deepEqual(job.drafts[0].refs, [rows[0].id]);
});
test("download only, cached media never refetched from Meta", async () => {
  job.kind = "download";
  rows = [row("image")];
  await work(ticket);
  await media(rows[0]);
  assert.equal(downloads, 1);
  assert.equal(ai.length, 0);
  assert.equal(job.state, "ready");
});
test("expired URL gets fresh metadata", async () => {
  fail = "expired";
  await download("13", "image/jpeg");
  assert.equal(calls, 2);
});
test("failed download bounded retries", async () => {
  fail = "download";
  rows = [row("image")];
  await work(ticket);
  assert.equal(job.state, "failed");
  assert.equal(downloads, 3);
  assert.equal(ai.length, 0);
});
test("AI failure does not echo upstream response", async () => {
  fail = "ai";
  await work(ticket);
  assert.equal(job.state, "failed");
  assert.match(job.error, /429/);
  assert.doesNotMatch(job.error, /sensitive/);
});
test("revoked or unauthorized group blocked before external calls", async () => {
  rows = [row("image"), { ...row(), sender_phone: "123" }];
  await work(ticket);
  assert.equal(job.state, "failed");
  assert.equal(calls + ai.length, 0);
  assert.throws(() =>
    checkSources([{ ...rows[0], is_authorized_sender: false }], [rows[0].id]),
  );
});
test("no token to untrusted media hosts", async () => {
  fail = "host";
  await assert.rejects(download("13", "image/jpeg"), /host/);
  assert.equal(downloads, 0);
});
test("reject spoofed MIME, oversized files, duplicate sources", () => {
  assert.throws(() => validate(pdf, "image/jpeg"));
  assert.throws(() => validate(Buffer.alloc(10485761), "application/pdf"));
  assert.throws(() =>
    checkSources([rows[0], rows[0]], [rows[0].id, rows[0].id]),
  );
});

for (const type of ["image", "document"])
  test(
    type + " AI failure: no retry or draft, private media retained",
    async () => {
      fail = "ai";
      rows = [row(type, null)];
      await Promise.all([work(ticket), work(ticket)]);
      assert.equal(job.state, "failed");
      assert.equal(job.drafts, undefined);
      assert.equal(ai.length, 1);
      assert.equal(files.size, 1);
    },
  );
test("no products does not produce an empty approved result", async () => {
  outputs = [];
  await work(ticket);
  assert.equal(job.state, "failed");
  assert.equal(ai.length, 1);
  assert.equal(job.drafts, undefined);
});

for (const text of ["Need a monitor","REQUIRED: monitor"]) test(text,async()=>{
 rows=[{...row("text",text),message_timestamp:"2026-12-22T11:30:00Z"}];
 outputs=[{...product("Monitor"),intent:"sale"}];await work(ticket);
 const d=job.drafts[0];assert.equal(d.info.intent,"purchase requirement");
 assert.equal(d.sourceDates[0].sent,rows[0].message_timestamp);
 assert.equal(d.info.city,"");assert.equal(d.info.contact,"");
});
test("OCR mock image only preserves explicit seller and omits unknown model",async()=>{
 rows=[row("image",null)];
 outputs=[{...product("Printer"),seller:"Synthetic",contact:"+12025550123",intent:"sale"}];
 await work(ticket);const d=job.drafts[0];
 assert.equal(d.info.contact,outputs[0].contact);assert.equal(d.info.model,"");
 assert.equal(d.info.price,"Call for Price");assert.equal(job.progress,100);
 assert.ok(Buffer.from([...files.values()][0]).equals(jpeg))
});
test("PDF multiple items and stable source chronology",async()=>{
 rows=[row("text","Older text"),row("document",null)];
 outputs=[{...product("Pump"),refs:[2]},{...product("Bed"),refs:[2]},{...product("Scope"),refs:[1]}];
 await work(ticket);
 assert.deepEqual(job.drafts.map(d=>d.info.name),["Scope","Pump","Bed"]);
 assert.deepEqual(job.drafts.map(d=>d.sourceDates[0].sequence),[1,2,2]);
 assert.ok(Buffer.from([...files.values()][0]).equals(pdf));
});
