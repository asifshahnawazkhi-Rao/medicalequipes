// Staging-only ingress. Meta authenticates POST with a signature over the exact bytes.
// Never use a Graph token or forward the request headers to the database.
const project = "https://zxnyugtvsnznhybunrwe.supabase.co";
const encode = new TextEncoder();
// Pin the IDs by digest, so Netlify never needs their literal values in source.
async function matchesId(id:unknown, expected:string) {
  if(typeof id!=="string" || !/^[0-9]{10,20}$/.test(id))return false;
  const bytes=new Uint8Array(await crypto.subtle.digest("SHA-256",encode.encode(id)));
  return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("")===expected;
}
const keyFor = (secret: string) => crypto.subtle.importKey("raw", encode.encode(secret),
  {name:"HMAC",hash:"SHA-256"},false,["verify"]);
const reply = (status:number, body="") => new Response(body,{status,headers:{
  "Content-Type":"text/plain", "Cache-Control":"no-store","X-Content-Type-Options":"nosniff"
}});
type Env = (name:string)=>string|undefined;
const cap = 1024*1024;

export async function receive(req: Request, get:Env) {
  const secret=get("PR8_META_APP_SECRET"), token=get("PR8_VERIFY_TOKEN");
  const senders=(get("PR8_ALLOWED_SENDERS")??"").split(",").map(n=>n.trim());
  if(get("SUPABASE_URL")!==project || get("PR8_META_APP_ID")!=="1709763133834569" ||
    !secret || secret.trim().length<32 || !token || token.trim().length<32 || token===secret ||
    !senders.every(n=>/^[1-9]\d{7,14}$/.test(n))) return reply(503);
  if(req.method==="GET"){
    const params=new URL(req.url).searchParams, challenge=params.get("hub.challenge")??"";
    return params.get("hub.mode")==="subscribe" && params.get("hub.verify_token")===token &&
      /^\d{1,128}$/.test(challenge) ? reply(200,challenge) : reply(403);
  }
  if(req.method!=="POST")return reply(405);
  const hex=req.headers.get("x-hub-signature-256")?.match(/^sha256=([a-f0-9]{64})$/)?.[1];
  if(!hex || !req.body)return reply(401);
  if(Number(req.headers.get("content-length"))>cap)return reply(413);
  const records=new Map<string,unknown>();
  try {
    const reader=req.body.getReader(), raw=new Uint8Array(cap);
    let length=0;
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      if(length+value.length>cap){await reader.cancel();return reply(413)}
      raw.set(value,length);length+=value.length;
    }
    const bytes=raw.subarray(0,length);
    const signature=Uint8Array.from(hex.match(/../g)!,h=>parseInt(h,16));
    if(!await crypto.subtle.verify("HMAC",await keyFor(secret),signature,bytes))return reply(401);
    const event=JSON.parse(new TextDecoder("utf8",{fatal:true}).decode(bytes));
    if(event?.object!=="whatsapp_business_account" || !Array.isArray(event.entry))return reply(400);
    for(const entry of event.entry){
      if(!await matchesId(entry.id,"02d7e6429495f83e5bcc1465020926726ca08912ad3c245321d86bc260dcd924"))continue;
      for(const {field,value} of entry.changes){
        if(field!=="messages" || !await matchesId(value?.metadata?.phone_number_id,"5a3219944ced0e6398f615d70867ef8a3c2dbba5983bda7af6f6d8b182624583") ||
           value.messaging_product!=="whatsapp")continue;
        for(const m of value.messages??[]){
          if(!senders.includes(m.from) || !["image","document","text"].includes(m.type))continue;
          if(typeof m.id!=="string" || !m.id.trim() || !/^\d{10}$/.test(m.timestamp))return reply(400);
          const media=m.type==="text"?null:m[m.type];
          if(m.type!=="text"){
            if(media?.mime_type!==(m.type==="image"?"image/jpeg":"application/pdf"))continue;
            if(typeof media.id!=="string" || !/^\d+$/.test(media.id) ||
              !/^(?:[a-f0-9]{64}|[A-Za-z0-9+/]{43}=)$/.test(media.sha256))return reply(400);
          }
          const text=media?media.caption??null:m.text?.body;
          if((!media && !text) || (text!==null && typeof text!=="string"))return reply(400);
          // Preserve original message and metadata without unrelated users in the same batch.
          const raw_event={object:event.object,entry:[{id:entry.id,changes:[{field,value:{
            messaging_product:"whatsapp",metadata:value.metadata,messages:[m]}}]}]};
          records.set(m.id,{message_id:m.id,sender_phone:m.from,
            message_timestamp:new Date(Number(m.timestamp)*1000).toISOString(),
            message_type:m.type,text_body:text,image_id:m.type==="image"?media.id:null,
            document_id:m.type==="document"?media.id:null,media_filename:m.type==="document"?media.filename??null:null,
            media_mime_type:media?.mime_type??null,is_authorized_sender:true,processing_status:"queued",raw_event});
        }
      }
    }
  }catch{return reply(400)}
  if(!records.size)return reply(200);
  try{
    const key=JSON.parse(get("SUPABASE_SECRET_KEYS")??"{}").default;
    if(typeof key!=="string" || !key.startsWith("sb_secret_"))return reply(503);
    const res=await fetch(project+"/rest/v1/whatsapp_messages?on_conflict=message_id",{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(7000),
      headers:{apikey:key,"Content-Type":"application/json",Prefer:"resolution=ignore-duplicates,return=minimal"},
      body:JSON.stringify([...records.values()])
    });
    return reply(res.ok?200:503);
  }catch{return reply(503)}
}
const edge=(globalThis as typeof globalThis & {Deno?:{env:{get:Env};serve:(fn:(r:Request)=>Promise<Response>)=>void}}).Deno;
if(edge)edge.serve(req=>receive(req,key=>edge.env.get(key)));
