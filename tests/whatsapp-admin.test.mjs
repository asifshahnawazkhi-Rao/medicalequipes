import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { randomUUID } from "node:crypto";
import { fields, workerOrigin } from "../lib/wa.ts";
registerHooks({
  resolve(spec, context, next) {
    return next(
      spec.endsWith("/lib/seller-phone") || spec.endsWith("/lib/wa") || spec.endsWith("/auth") ? spec + ".ts" : spec,
      context,
    );
  },
});
const { POST, GET } = await import("../app/api/admin/whatsapp/work/route.ts");
const { default: worker } =
  await import("../netlify/functions/wa-worker-background.ts");
const prod = "https://www.medicalequipes.com";
const preview = "https://deploy-preview-8--cheerful-gecko-6b7ca8.netlify.app";
const endpoint = prod + "/api/admin/whatsapp/work";
const id = randomUUID(),
  draft = randomUUID(),
  jobId = randomUUID(),
  ticket = randomUUID();
const auth = "Bearer synthetic";
const info = Object.fromEntries(fields.map((f) => [f, ""]));
let matches, searches;
let role, job, dispatch, claims, code, queued, storage;
const submit = (action, overrides = {}) =>
  POST(
    new Request(endpoint, {
      method: "POST",
      headers: { authorization: auth },
      body: JSON.stringify({
        action,
        id: jobId,
        draft,
        version: job.revision,
        ids: [id],
        refs: [id],
        info,
        ...overrides,
      }),
    }),
  );
beforeEach((t) => {
  Object.assign(process.env, {
    CONTEXT: "production",
    NEXT_PUBLIC_SUPABASE_URL: "https://db.invalid",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "mock",
    SUPABASE_SERVICE_ROLE_KEY: "synthetic",
    WHATSAPP_ALLOWED_SENDERS: "123",
    WA_WORKER_ORIGIN: prod,
    OPENAI_API_KEY: "synthetic",
    WA_PREVIEW_SECRET: randomUUID(),
  });
  matches=[]; searches=[];
  role = "admin";
  claims = dispatch = queued = storage = 0;
  code = 202;
  job = {
    id: jobId,
    revision: randomUUID(),
    sources: [id],
    kind: "download",
    state: "ready",
    drafts: [{ id: draft, refs: [id], info }],
  };
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const u = new URL(url),
      path = u.pathname,
      body = () => JSON.parse(opts.body);
    if (path === "/auth/v1/user") return Response.json({ id });
    if (path.endsWith("/profiles")) return Response.json([{ role }]);
    if (path.endsWith("/whatsapp_messages"))
      return Response.json([
        {
          id,
          message_type: "text",
          text_body: "test",
          sender_phone: process.env.WHATSAPP_ALLOWED_SENDERS==="12025550123"?"12025550123":"123",
          is_authorized_sender: true,
          private_media: "1.jpeg",
          media_mime_type: "image/jpeg",
        },
      ]);
    if (path.startsWith("/storage/")) {
      storage++;
      return new Response(new Uint8Array([1, 2]), {
        status: 206,
        headers: {
          "Content-Type": "image/jpeg",
          "Content-Range": "bytes 0-1/2",
        },
      });
    }
    if (path.endsWith("/wa_enqueue")) {
      queued++;
      job.state = "pending";
      return Response.json(ticket);
    }
    if (path.endsWith("/wa_take")) {
      if (job.state !== "pending" || body().capability !== ticket)
        return Response.json([]);
      claims++;
      job.state = body().cancel_job ? "failed" : "downloading";
      return Response.json([job]);
    }
    if (path.endsWith("/managed_sellers")) {
      assert.equal(u.origin,process.env.NEXT_PUBLIC_SUPABASE_URL);
      assert.equal(opts.headers.Authorization,auth);
      assert.equal(body().created_by,id);
      assert.equal(body().phone,"+12025550123");
      if (matches.length) return new Response(null,{status:409});
      matches=[{id,status:"active"}];
      return new Response(null,{status:201});
    }
    if (path.endsWith("/wa_seller_match")) {
      assert.equal(opts.method,"POST");
      searches.push(body().p_phone);
      return Response.json(matches,{status:matches===null?503:200});
    }
    if (path.endsWith("/wa_jobs")) {
      if (opts.method === "PATCH") {
        if (u.searchParams.get("revision") !== "eq." + job.revision)
          return Response.json([]);
        Object.assign(job, body(), { revision: randomUUID() });
      }
      return Response.json([job]);
    }
    if (path.endsWith("-background")) {
      dispatch++;
      assert.equal(u.origin, prod);
      assert.equal(opts.redirect, "error");
      assert.equal(opts.headers["x-wa-ticket"], ticket);
      if (code === 202) await worker(new Request(url, opts));
      return new Response(null, { status: code });
    }
    throw new Error("Unexpected external call");
  });
});
test("origin is pinned to current context and exact preview", () => {
  assert.equal(workerOrigin(prod), prod);
  for (const host of [
    prod + ".invalid",
    "http://www.medicalequipes.com",
    preview,
    prod + "/path",
  ]) {
    process.env.WA_WORKER_ORIGIN = host;
    assert.throws(() => workerOrigin(host));
  }
  Object.assign(process.env, {
    CONTEXT: "deploy-preview",
    WA_WORKER_ORIGIN: preview,
    DEPLOY_PRIME_URL: preview,
  });
  assert.equal(workerOrigin(preview), preview);
  assert.throws(() => workerOrigin(prod));
  process.env.WA_WORKER_ORIGIN = prod;
  assert.throws(() => workerOrigin(prod));
});
test("anonymous and non-admin cannot sign previews or enqueue", async () => {
  assert.equal(
    (await POST(new Request(endpoint, { method: "POST" }))).status,
    403,
  );
  role = "seller";
  for (const a of ["preview", "analyze", "list"])
    assert.equal((await submit(a, { confirmCost: true })).status, 403);
  assert.equal(storage + queued, 0);
});
test("preview requires same session, admin, untampered URL and expires at five minutes", async (t) => {
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const link = (await (await submit("preview")).json()).url;
  const open = (token = auth, suffix = "") =>
    GET(
      new Request(prod + link + suffix, { headers: { authorization: token } }),
    );
  assert.equal((await open()).status, 200);
  assert.equal((await open("")).status, 403);
  assert.equal((await open("Bearer other")).status, 403);
  assert.equal((await open(auth, "x")).status, 403);
  role = "seller";
  assert.equal((await open()).status, 403);
  role = "admin";
  Date.now.mock.mockImplementation(() => now + 300000);
  assert.equal((await open()).status, 403);
  assert.equal(storage, 1);
});
test("missing billing confirmation or bad origin cannot enqueue", async () => {
  assert.equal((await submit("analyze")).status, 400);
  process.env.WA_WORKER_ORIGIN = preview;
  assert.equal((await submit("download")).status, 400);
  assert.equal(queued, 0);
});
test("simulated Netlify 202 invokes real worker and ticket replay does nothing", async () => {
  const res = await submit("download");
  assert.equal(res.status, 202);
  assert.equal(job.state, "ready");
  assert.ok(!(await res.text()).includes(ticket));
  await worker(
    new Request(prod, { method: "POST", headers: { "x-wa-ticket": ticket } }),
  );
  assert.equal(claims, 1);
  assert.equal(dispatch, 1);
});
test("protected preview response cancels only pending work", async () => {
  code = 401;
  assert.equal((await submit("download")).status, 400);
  assert.equal(job.state, "failed");
});
test("concurrent draft edits allow one winner. stale delete fails", async () => {
  const version = job.revision;
  const results = await Promise.all([submit("approve",{info:{...info,contact:"03001234567"}}), submit("reject")]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await submit("delete", { version })).status, 409);
  assert.equal(job.drafts.length, 1);
});

function staging() {
  process.env.PR8_BUILD="preview8";
  Object.assign(process.env, {
    CONTEXT: "deploy-preview",
    WA_WORKER_ORIGIN: preview,
    DEPLOY_PRIME_URL: preview,
    NEXT_PUBLIC_SUPABASE_URL: "https://zxnyugtvsnznhybunrwe.supabase.co",
    WA_STAGING_DB_SECRET: "sb_secret_mock_only",
  });
  for (const k of [
    "WHATSAPP_ACCESS_TOKEN",
    "WHATSAPP_PHONE_NUMBER_ID",
    "OPENAI_API_KEY",
    "SUPABASE_SERVICE_ROLE_KEY",
    "WA_PREVIEW_SECRET",
  ])
    delete process.env[k];
}
const prepare = (action = "download") =>
  POST(
    new Request(preview + "/api/admin/whatsapp/work", {
      method: "POST",
      headers: { authorization: auth },
      body: JSON.stringify({ action, ids: [id], confirmCost: true }),
    }),
  );
test("protected staging dispatch: text reaches 100 without external media or AI keys", async () => {
  staging();
  const response = await prepare();
  assert.equal(response.status, 200);
  const data = await response.json(),
    cookie = response.headers.get("set-cookie");
  assert.ok(!JSON.stringify(data).includes(ticket));
  assert.equal(dispatch, 0);
  assert.match(cookie, /Max-Age=90; Secure; HttpOnly; SameSite=Strict/);
  const invoke = (origin, token) =>
    worker(
      new Request(preview + "/.netlify/functions/wa-worker-background", {
        method: "POST",
        headers: { origin, cookie: token, "x-wa-dispatch": data.dispatch },
      }),
    );
  const pair = cookie.split(";")[0];
  await invoke(prod, pair);
  await invoke(preview, "");
  assert.equal(claims, 0);
  await invoke(preview, pair);
  await invoke(preview, pair);
  assert.equal(claims, 1);
  assert.equal(job.state, "ready");
  assert.equal(job.progress, 100);
  assert.equal(storage, 0);
});
test("preview refuses paid jobs and rejects another database before queueing", async () => {
  staging();
  assert.equal((await prepare("analyze")).status, 403);
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://wrong.invalid";
  assert.equal((await prepare()).status, 400);
  assert.equal(queued, 0);
});
test("missing staging secret never falls back to a shared service role", async () => {
  staging();
  delete process.env.WA_STAGING_DB_SECRET;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "placeholder";
  assert.equal((await prepare()).status, 400);
  assert.equal(queued, 0);
});

function diagnosticSetup(t, responses) {
  staging();
  process.env.WHATSAPP_PHONE_NUMBER_ID = "1111111111111111";
  process.env.WHATSAPP_ACCESS_TOKEN = "mock-only";
  const calls = [];
  const original = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (!url.startsWith("https://graph.facebook.com/")) return original(url, opts);
    calls.push([url, opts.method, opts.redirect]);
    const [status, data] = responses.shift();
    return Response.json(data, { status });
  });
  return calls;
}
const expectedReads = () => [
  [200, { id: "122102642391594818" }],
  [200, { id: "1111111111111111", display_phone_number: "+1 555-199-7839", verified_name: "Test Number" }],
];
test("diagnostic checks fixed v25 GET targets without returning raw data", async (t) => {
  const calls = diagnosticSetup(t, [...expectedReads(),
    [400, { error: { code: 100, error_subcode: 33, message: "private" } }]]);
  const data = await (await prepare("verifyMeta")).json();
  assert.match(data.result, /unverified/);
  assert.match(data.checks[2], /400 code 100\/33/);
  assert.doesNotMatch(JSON.stringify(data), /private|mock-only|122102642391594818/);
  assert.deepEqual(calls, ["me", "1111111111111111", "1421628727709945"].map(
    x => ["https://graph.facebook.com/v25.0/" + x + "?fields=id" +
      (x === "me" ? "" : ",display_phone_number,verified_name"), "GET", "error"]));
});
test("diagnostic rejects production, viewer and wrong configured phone", async t => {
  assert.equal((await submit("verifyMeta")).status, 403);
  const calls = diagnosticSetup(t, []);
  role = "viewer";
  assert.equal((await prepare("verifyMeta")).status, 403);
  role = "admin";
  process.env.WHATSAPP_PHONE_NUMBER_ID = "wrong";
  assert.equal((await prepare("verifyMeta")).status, 409);
  assert.equal(calls.length, 0);
});
test("diagnostic stops at wrong identity", async t => {
  const calls = diagnosticSetup(t, [[200, {id:"wrong"}]]);
  assert.match((await (await prepare("verifyMeta")).json()).result, /BLOCKED/);
  assert.equal(calls.length, 1);
});
test("diagnostic fails on production metadata and hides response", async t => {
  diagnosticSetup(t, [...expectedReads(), [200, {id:"private"}]]);
  const data = await (await prepare("verifyMeta")).json();
  assert.match(data.result, /FAIL/);
  assert.doesNotMatch(JSON.stringify(data), /private/);
});

test("diagnostic stops before production when the test number differs", async t => {
  const responses = expectedReads();
  responses[1][1].display_phone_number = "wrong";
  const calls = diagnosticSetup(t, responses);
  assert.match((await (await prepare("verifyMeta")).json()).result, /BLOCKED/);
  assert.equal(calls.length, 2);
});
test("unexpected AI configuration disables preview checks before Graph", async t => {
  const calls = diagnosticSetup(t, []);
  process.env.OPENAI_API_KEY = "fake-only";
  const res = await prepare("verifyMeta");
  assert.equal(res.status, 403);
  assert.equal(calls.length, 0);
  assert.doesNotMatch(await res.text(), /fake-only/);
});
test("Netlify gateway alias performs only the three Meta reads", async t => {
  const calls = diagnosticSetup(t, [...expectedReads(), [400, {error:{code:100,error_subcode:33}}]]);
  process.env.OPENAI_API_KEY = process.env.NETLIFY_AI_GATEWAY_KEY = "synthetic-gateway";
  try {
    const data = await (await prepare("verifyMeta")).json();
    assert.match(data.result, /unverified/);
    assert.equal(calls.length, 3);
    assert.doesNotMatch(JSON.stringify(data), /synthetic-gateway/);
    process.env.META_APP_SECRET = "mock";
    assert.equal((await prepare("verifyMeta")).status, 403);
    assert.equal(calls.length, 3);
  } finally {
    delete process.env.META_APP_SECRET;
    delete process.env.NETLIFY_AI_GATEWAY_KEY;
    delete process.env.OPENAI_API_KEY;
  }
});

const decision = (contact,act="approve")=>submit(act,{info:{...info,name:"Pump",contact}});
for(const contact of ["","abc","123","0300123456","030012345678","0300xyz1234567","+000123456789","03001234567 / 03001234568","1234567890123456","++923001234567","+1 555", "0300(1234567"])
  test("seller reject "+JSON.stringify(contact),async()=>{
    assert.equal((await decision(contact)).status,400);
    assert.equal(searches.length,0);assert.notEqual(job.drafts[0].status,"approved");
  });
for(const [raw,expected] of [["0300-1234567","+923001234567"],["0092 300 1234567","+923001234567"],["+92 (300) 1234567","+923001234567"],["923001234567","+923001234567"],["021-12345678","+922112345678"],["+1 202 555 0123","+12025550123"],["0044 20 7946 0000","+442079460000"],["+971 50 1234567","+971501234567"]])
  test("seller match "+raw,async()=>{
    matches=[{id,status:"active"}];
    assert.equal((await decision(raw)).status,200);
    assert.deepEqual(searches,[expected]);assert.equal(job.drafts[0].matchedSellerId,id);
    assert.equal(job.drafts[0].info.contact,expected);
    assert.equal(job.drafts[0].status,"approved");assert.equal(dispatch,0);
    assert.equal((await decision("","save")).status,200);
    assert.equal(job.drafts[0].status,"review");assert.ok(!("matchedSellerId" in job.drafts[0]));
  });
for(const [name,rows] of [["duplicate",[{id,status:"active"},{id:randomUUID(),status:"claimed"}]],["inactive",[{id,status:"inactive"}]],["outage",null],["bad response",{}]])
  test("seller review "+name,async()=>{
    matches=rows;
    assert.equal((await decision("03001234567")).status,400);
    assert.notEqual(job.drafts[0].status,"approved");
  });
test("seller no match records review decision only",async()=>{
 assert.equal((await decision("03001234567")).status,200);
 assert.equal(job.drafts[0].matchedSellerId,null);assert.equal(dispatch,0);
});
test("seller incomplete drafts editable and rejectable",async()=>{
 for(const action of ["save","reject"])assert.equal((await decision("",action)).status,200);
 assert.deepEqual(searches,[]);assert.equal(job.drafts[0].status,"rejected");
});

import {reviewQueue} from "../offline-gateway/intake.mjs";
const full=(overrides={})=>submit("approve",{info:{...info,name:"Monitor",seller:"Example",contact:"03001234567",intent:"sale",...overrides}});
test("one registration draft across products, no repeated listing",async t=>{
 const q=reviewQueue();t.after(()=>q.close());
 assert.equal((await full({country:"Pakistan"})).status,200);
 assert.equal(q.stage(job.drafts[0]),"listing");
 assert.equal((await full({contact:"+923001234567",name:" MONITOR "})).status,200);
 assert.equal(q.stage(job.drafts[0]),"duplicate");
 await full({name:"Bed"});assert.equal(q.stage(job.drafts[0]),"listing");
 assert.equal(q.snapshot().sellers.length,1);assert.equal(q.snapshot().products.length,2);
 assert.equal(q.snapshot().sellers[0].country,"Pakistan");assert.equal(q.snapshot().sellers[0].city,"");
});
test("claimed seller reused without registration, requirement kept separate",async t=>{
 const q=reviewQueue();t.after(()=>q.close());matches=[{id,status:"claimed"}];
 job.drafts[0].sourceDates=[{id,text:"Need a monitor",sequence:1,sent:null}];
 await full();assert.equal(q.stage(job.drafts[0]),"requirement");
 assert.equal(q.snapshot().sellers.length,0);assert.equal(q.snapshot().products[0].matchedSellerId,id);
});
test("duplicate within one job refused",async()=>{
 await full();job.drafts.push({...job.drafts[0],id:randomUUID()});
 assert.equal((await full()).status,400);
});
test("incomplete, rejected or unapproved item cannot enter listing queue",async t=>{
 const q=reviewQueue();t.after(()=>q.close());await full();
 const d=job.drafts[0];
 for(const contact of ["","abc"])assert.equal(q.stage({...d,info:{...d.info,contact}}),"incomplete");
 for(const status of ["review","rejected"])assert.equal(q.stage({...d,status}),"incomplete");
 assert.equal(q.snapshot().products.length,0);
});

const stageAction=(action,extra={},origin=preview)=>POST(new Request(preview+"/api/admin/whatsapp/work",{
 method:"POST",headers:{origin,authorization:auth,"content-type":"application/json"},
 body:JSON.stringify({id:job.id,version:job.revision,action,...extra})
}));
test("manual review uses existing authorized staging source", async()=>{
 staging();const previous=job.revision;
 assert.equal((await stageAction("manualDraft")).status,200);
 assert.equal(job.drafts[1].status,"review");
 assert.equal(job.drafts[1].info.contact,"");
 assert.equal((await stageAction("manualDraft",{version:previous})).status,409);
 assert.equal(dispatch,0);
});
test("manual review denies cross-origin or nonadmin",async()=>{
 staging();assert.equal((await stageAction("manualDraft",{},prod)).status,403);
 role="seller";assert.equal((await stageAction("manualDraft")).status,403);
});
test("production rejects staging controls",async()=>{
 for(const act of ["manualDraft","registerSeller"])assert.equal((await submit(act)).status,403);
});
test("registration requires confirmed approved draft and user RLS",async()=>{
 staging();const contact="+12025550123";
 assert.equal((await stageAction("registerSeller",{draft,confirm:true})).status,400);
 assert.equal((await stageAction("approve",{draft,refs:[id],info:{...info,contact,company:"Synthetic",name:"Pump",intent:"sale"}})).status,200);
 assert.equal((await stageAction("registerSeller",{draft})).status,400);
 assert.equal(matches.length,0);
 assert.equal((await stageAction("registerSeller",{draft,confirm:true})).status,200);
 assert.equal(job.drafts[0].matchedSellerId,id);
 assert.equal((await stageAction("registerSeller",{draft,confirm:true})).status,400);
 assert.equal(matches.length,1);
});

test("manual drafts require pinned preview build even without runtime context",async()=>{
 staging();delete process.env.CONTEXT;
 try {
  delete process.env.PR8_BUILD;
  assert.equal((await stageAction("manualDraft")).status,403);
  process.env.PR8_BUILD="disabled";
  assert.equal((await stageAction("registerSeller")).status,403);
  process.env.PR8_BUILD="preview8";
  assert.equal((await stageAction("manualDraft")).status,200);
 } finally {delete process.env.PR8_BUILD;}
});
test("preview guard rejects conflicts and never echoes proxy values",async()=>{
 staging();
 const attempt=(action,headers={},authValue=auth)=>POST(new Request(preview+"/api/admin/whatsapp/work",{
 method:"POST",headers:{origin:preview,authorization:authValue,...headers},
 body:JSON.stringify({id:job.id,version:job.revision,action})}));
 assert.equal((await attempt("manualDraft",{},"")).status,403);
 for(const key of ["host","x-forwarded-host","x-forwarded-proto"]){
   const h={[key]:"untrusted.invalid"};
   assert.equal((await attempt("manualDraft",h)).status,403);
   assert.doesNotMatch(await (await attempt("list",h)).text(),/untrusted\.invalid|sb_secret_mock_only/);
 }
 process.env.VERCEL="1";
 try{assert.equal((await attempt("manualDraft")).status,403)}finally{delete process.env.VERCEL}
 process.env.CONTEXT="";
 assert.equal((await attempt("manualDraft")).status,403);
 process.env.CONTEXT="deploy-preview";
 process.env.NEXT_PUBLIC_SUPABASE_URL="https://wrong.invalid";
 assert.ok((await attempt("manualDraft")).status>=400);
 assert.equal(dispatch,0);
});
test("Netlify PR checkout ref differs from Git HEAD, pin only the exact PR8 source and site",async()=>{
 const build={NETLIFY:"true",PULL_REQUEST:"true",HEAD:"feat/whatsapp-private-drafts",
 BRANCH:"refs/pull/8/head",CONTEXT:"deploy-preview",REVIEW_ID:"8",DEPLOY_PRIME_URL:preview,
 DEPLOY_URL:"https://0123456789abcdef01234567--cheerful-gecko-6b7ca8.netlify.app"};
 const old={...process.env};
 let seq=0;
 async function pin(change){
   Object.assign(process.env,build,change);
   return (await import("../next.config.ts?case="+seq++)).default.env.PR8_BUILD;
 }
 try {
   assert.notEqual(build.BRANCH,build.HEAD);
   assert.equal(await pin({}),"preview8");
   for(const key of Object.keys(build).filter(k=>k!=="BRANCH")){
     assert.equal(await pin({[key]:"wrong",BRANCH:build.HEAD}),"disabled");
     assert.equal(await pin({[key]:""}),"disabled");
   }
 } finally {for(const k of Object.keys(build))if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k]}
});
test("direct review refuses forwarding number even after manual input",async()=>{
 process.env.WHATSAPP_ALLOWED_SENDERS="12025550123";
 const r=await decision("+12025550123");
 assert.equal(r.status,400);assert.match((await r.json()).error,/forwarding/);
 assert.equal(searches.length,0);
});
