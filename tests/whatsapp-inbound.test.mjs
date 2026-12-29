import test from "node:test";
import assert from "node:assert/strict";
import {createHmac,randomUUID} from "node:crypto";
import {receive} from "../supabase/functions/pr8-whatsapp-inbound/index.ts";
const project="https://zxnyugtvsnznhybunrwe.supabase.co",url=project+"/functions/v1/pr8-whatsapp-inbound";
const cfg={SUPABASE_URL:project,PR8_META_APP_ID:"1709763133834569",PR8_META_APP_SECRET:randomUUID(),
 PR8_VERIFY_TOKEN:randomUUID(),PR8_ALLOWED_SENDERS:"12025550100",SUPABASE_SECRET_KEYS:JSON.stringify({default:"sb_secret_synthetic"})};
const env=k=>cfg[k];
const msg={id:"demo",from:cfg.PR8_ALLOWED_SENDERS,type:"text",timestamp:"1700000000",text:{body:"Vendor: Demo\nPhone: +12025550116"}};
const event=(messages=[msg],id=process.env.TEST_WABA,phone=process.env.TEST_PHONE)=>JSON.stringify({object:"whatsapp_business_account",entry:[{id,changes:[{field:"messages",value:{messaging_product:"whatsapp",metadata:{phone_number_id:phone},messages}}]}]});
// The staging fixture IDs come only from the offline runner. Never read production env.
const fixtureTest=process.env.TEST_WABA && process.env.TEST_PHONE ? test : test.skip;
const post=(body=event(),secret=cfg.PR8_META_APP_SECRET)=>new Request(url,{method:"POST",body,headers:{"x-hub-signature-256":"sha256="+createHmac("sha256",secret).update(body).digest("hex")}});
test("staging challenge requires exact token and subscribe mode",async()=>{
 for(const [token,status] of [[cfg.PR8_VERIFY_TOKEN,200],["bad",403]]){
 const r=await receive(new Request(url+"?hub.mode=subscribe&hub.challenge=123&hub.verify_token="+token),env);
 assert.equal(r.status,status);assert.equal(await r.text(),status===200?"123":"")}
});
for(const k of Object.keys(cfg))test("no fallback on missing "+k,async()=>assert.equal((await receive(post(),n=>n===k?undefined:env(n))).status,503));
test("wrong signature rejected",async()=>assert.equal((await receive(post(event(),"wrong"),env)).status,401));
test("body limit enforced",async()=>assert.equal((await receive(post(" ".repeat(1048577)),env)).status,413));
fixtureTest("foreign account, number, and unauthorized sender never written",async t=>{
 let writes=0;t.mock.method(globalThis,"fetch",async()=>{writes++;return new Response()});
 for(const body of [event(undefined,"other"),event(undefined,undefined,"1421628727709945"),event([{...msg,from:"12025550101"}])])assert.equal((await receive(post(body),env)).status,200);
 assert.equal(writes,0);
});
fixtureTest("signed PDF, JPEG and note are isolated, original order and replay keys retained",async t=>{
 const media={sha256:"a".repeat(64),id:"123"};
 const image={...msg,id:"a",type:"image",image:{...media,mime_type:"image/jpeg"}};
 const pdf={...msg,id:"b",type:"document",document:{...media,id:"124",mime_type:"application/pdf",filename:"sample.pdf"}};
 let calls=0;t.mock.method(globalThis,"fetch",async(u,o)=>{
   calls++;assert.equal(u,project+"/rest/v1/whatsapp_messages?on_conflict=message_id");
   assert.equal(o.redirect,"error");assert.match(o.headers.Prefer,/ignore-duplicates/);
   const rows=JSON.parse(o.body);assert.deepEqual(rows.map(x=>x.message_id),["a","b","demo"]);
   assert.equal(rows[0].image_id,"123");assert.equal(rows[1].document_id,"124");assert.equal(rows[2].text_body,msg.text.body);
   assert.ok(!o.body.includes("unrelated"));return new Response(null,{status:201});
 });
 assert.equal((await receive(post(event([image,pdf,msg,msg,{...msg,id:"unrelated",from:"12025550198"}])),env)).status,200);
 assert.equal(calls,1);
});
fixtureTest("storage errors request retry without disclosing response",async t=>{
 t.mock.method(globalThis,"fetch",async()=>new Response("internal",{status:403}));
 const r=await receive(post(),env);assert.equal(r.status,503);assert.equal(await r.text(),"");
});
