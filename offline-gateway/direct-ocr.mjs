// Fixed synthetic fixtures only. Local OCR and extraction contract check. No API calls.
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import assert from "node:assert/strict";
import {analyze,attachSources,fields} from "../lib/wa.ts";
const fixture=(ext,expected)=>{
 const path=fileURLToPath(new URL("./sample."+ext,import.meta.url));
 const bytes=readFileSync(path);
 assert.equal(createHash("sha256").update(bytes).digest("hex"),expected);
 return {path,bytes};
};
const jpg=fixture("jpeg","f0795be8468af5e20bcc43419e514c40624037c038b6ec6abe375b4d381c5dfa");
const pdf=fixture("pdf","2c7ca10108549cca7f3e560568f2844997be5fd8e7600260a690fcbb1063f5e7");
const read=(tool,args)=>execFileSync(tool,args,{encoding:"utf8",timeout:90000});
const ocr=read("tesseract",[jpg.path,"stdout"]);
const pages=read("pdftotext",[pdf.path,"-"]).split("\f").filter(x=>x.trim());
assert.equal(pages.length,2);
// Fixture-specific evaluator only. No synthetic response is inserted into the app.
function extract(text){
 const s=text.replace(/\s+/g," ");
 const name=s.match(/Thermal printer|Infusion pump/i)?.[0];
 const [,brand,model]=s.match(/(DemoLab)\s*\/\s*([A-Z]{2}-\d{2})/)??[];
 const specs=s.match(/Monochrome \/ USB \/ 110\s*mm paper|Single channel \/ LCD \/ Rechargeable/)?.[0];
 assert.ok(name && brand && model && specs);
 const price=s.match(/PKR\s*([\d,]+)/)?.[1]??"";
 const data=Object.fromEntries(fields.map(f=>[f,""]));
 return {...data,name,brand,model,specifications:specs,description:[name,brand,model,specs].join(" — "),price,currency:price?"PKR":"",refs:[1]};
}
const products=pages.map(extract),image=extract(ocr);
assert.equal(image.model,products[0].model);assert.equal(image.price,"12,500");
assert.equal(products[1].model,"IP-02");assert.equal(products[1].price,"");
console.log("Local OCR and two-page PDF text verified",products.map(x=>x.model));
// Leave locked in the reviewed commit. Unlock only after explicit paid test
// approval, in a new local run with an isolated test project key.
const paidApproval=false;
const live=process.argv.includes("--live");
if(live && (!paidApproval || !process.env.OPENAI_API_KEY))throw Error("Paid fixture test locked");
if(!live)process.env.OPENAI_API_KEY="offline-placeholder";
const transport=global.fetch;
let requests=0;
process.env.WHATSAPP_ALLOWED_SENDERS="12025550183";
for(const [kind,bytes,expected] of [["image",jpg.bytes,[image]],["file",pdf.bytes,products]]){
 const data="data:"+(kind==="file"?"application/pdf":"image/jpeg")+";base64,"+bytes.toString("base64");
 const content=kind==="file"?{type:"input_file",filename:"sample.pdf",file_data:data}:{type:"input_image",image_url:data,detail:"high"};
 global.fetch=async(url,init)=>{
  assert.equal(url,"https://api.openai.com/v1/responses");
  assert.equal(init.method,"POST");assert.equal(init.redirect,"error");
  assert.ok(++requests<=2);
  const r=JSON.parse(init.body);assert.equal(r.store,false);assert.equal(r.text.format.strict,true);
  assert.deepEqual(r.input[0].content[0],content);
  if(live)return transport(url,init);
  return Response.json({status:"completed",output:[{content:[{type:"output_text",text:JSON.stringify({products:expected})}]}]});
 };
 const rows=[{id:"media",message_type:kind},{id:"note",message_type:"text",text_body:"Vendor: Fixture Dealer\nPhone: +1 202 555 0116"}]
 .map(r=>({...r,is_authorized_sender:true,sender_phone:"12025550183"}));
 const drafts=attachSources(await analyze([content],["media"]),rows);
 assert.equal(drafts.length,expected.length);
 for(const [i,d] of drafts.entries()){
  assert.equal(d.status,"review");assert.equal(d.info.contact,"+1 202 555 0116");assert.equal(d.info.condition,"");
  assert.equal(d.info.model,expected[i].model);
  assert.equal(d.info.brand,expected[i].brand);
  assert.equal(d.info.price.replace(/[, ]/g,""),(expected[i].price||"Call for Price").replace(/[, ]/g,""));
  assert.deepEqual(d.refs,["media","note"]);
  console.log(live?"Live Responses API":"Mock Responses API",kind,expected[i].name,expected[i].model,expected[i].price||"Call for Price");
 }
}

assert.equal(requests,2);
