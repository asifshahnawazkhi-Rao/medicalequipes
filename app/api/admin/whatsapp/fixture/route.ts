import { createHash } from 'node:crypto'
import { stagingRequest, previewOrigin, service, bucket, db, env, validate } from '../../../../../lib/wa'
import assets from './assets.json'

const hash = (b: string|Buffer) => createHash('sha256').update(b).digest('hex')
const reply = (result: unknown,status=200) => Response.json(result,{status,headers:{'Cache-Control':'private, no-store'}})
const options = () => ({redirect:'error' as const,cache:'no-store' as const,signal:AbortSignal.timeout(10000)})
export async function POST(req:Request){
 let step='environment'
 try {
  if(!stagingRequest(req.url) || new URL(req.url).origin!==previewOrigin ||
    req.headers.get('origin')!==previewOrigin || req.headers.get('x-wa-test')!=='pr8')return reply({blocked:'request origin'},403)
  if(
    process.env.WA_FIXTURE_BUILD!=='pr8' || (process.env.CONTEXT && process.env.CONTEXT!=='deploy-preview')) return reply({blocked:'preview context',build:process.env.WA_FIXTURE_BUILD},403)
  if(process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.META_APP_SECRET || process.env.WHATSAPP_BUSINESS_ACCOUNT_ID) return reply({blocked:'unexpected production settings'},403)
  if(
    !/^[a-f0-9]{64}$/i.test(env('WA_PREVIEW_SECRET'))) return reply({blocked:"signing configuration"},403)
  const phone=env('WHATSAPP_PHONE_NUMBER_ID')
  if(hash(phone)!=='731b5d726e9c51aa445eef57b059f2c49de059b0dd374db928a7d3a3fcdfd82b')return reply({blocked:'phone'},403)
  step='admin'
  const Authorization=req.headers.get('authorization')
  if(!Authorization?.startsWith('Bearer '))return reply({blocked:step},403)
  const user=await service('/auth/v1/user',{...options(),headers:{Authorization,apikey:env('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY')}})
  const uid='c19c67a3-d981-4798-af01-f349aa9fff0e'
  if(!user.ok || (await user.json()).id!==uid || (await db('profiles?select=role&id=eq.'+uid))[0]?.role!=='admin')return reply({blocked:step},403)
  step='storage'
  const info=await service('/storage/v1/bucket/wa-private')
  if(!info.ok || (await info.json()).public!==false)return reply({blocked:step},403)
  const seed=(await db('whatsapp_messages?select=sender_phone,is_authorized_sender&message_id=eq.staging.synthetic.001'))[0]
  if(!seed?.is_authorized_sender || seed.sender_phone!==env('WHATSAPP_ALLOWED_SENDERS'))return reply({blocked:'sender'},403)
  const action=new URL(req.url).searchParams.get('action')
  if(action==='audit'){
    const files=[]
    for(const f of assets){
      const row=(await db('whatsapp_messages?select=id,image_id,document_id,private_media&message_id=eq.staging.pr8.'+f.ext))[0]
      if(!row?.private_media){files.push({type:f.ext,stored:false});continue}
      const id=row.image_id||row.document_id
      if(!/^\d+$/.test(id)||row.private_media!==id+'.'+f.mime.split('/')[1])return reply({blocked:'path'},409)
      const r=await service(bucket+row.private_media)
      const bytes=Buffer.from(await r.arrayBuffer())
      files.push({type:f.ext,stored:r.ok,bytes:bytes.length,mime:r.headers.get('content-type'),match:hash(bytes)===f.sha,etag:r.headers.get('etag')})
    }
    return reply({private:true,files,jobs:await db('wa_jobs?select=id,state,progress,kind&limit=10')})
  }
  if(!['check','jpg','pdf'].includes(action||''))return reply({},400)
  step='token'
  const headers={Authorization:'Bearer '+env('WHATSAPP_ACCESS_TOKEN')}
  const graph='https://graph.facebook.com/v25.0/'
  const probe=async (id:string)=>{
    const r=await fetch(graph+id+'?fields=id',{...options(),headers})
    const body=await r.json()
    return {status:r.status,code:Number(body.error?.code)||0,sub:Number(body.error?.error_subcode)||0,id:body.id}
  }
  step='Meta read checks'
  const [me,test,prod,waba]=await Promise.all(['me',phone,'1421628727709945','1694116812271882'].map(probe))
  const denied=(p:typeof prod)=>[400,403].includes(p.status)&&[10,200].includes(p.code)&&!p.id
  const checks={identity:me.id==='122098835991597934'&&me.status===200,test:test.status===200&&test.id===phone,productionPhoneDenied:denied(prod),productionAccountDenied:denied(waba),responses:[me,test,prod,waba].map(p=>[p.status,p.code,p.sub])}
  if(!checks.identity||!checks.test||!checks.productionPhoneDenied||!checks.productionAccountDenied)return reply({blocked:step,checks},403)
  if(action==='check')return reply({checks})
  const f=assets.find(a=>a.ext===action)!
  const bytes=Buffer.from(f.data,'base64')
  validate(bytes,f.mime)
  if(hash(bytes)!==f.sha)return reply({},409)
  step='reserve'
  const message_id='staging.pr8.'+f.ext
  const filename='STAGING-TEST-ONLY.'+f.ext
  const record=await service('/rest/v1/whatsapp_messages',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message_id,sender_phone:seed.sender_phone,message_timestamp:new Date().toISOString(),message_type:action==='jpg'?'image':'document',media_filename:filename,media_mime_type:f.mime,text_body:'STAGING TEST ONLY - Demo pump',processing_status:'failed',is_authorized_sender:false,raw_event:{synthetic:true,sha256:f.sha}})})
  if(!record.ok)return reply({blocked:step},409)
  step='Meta upload'
  const form=new FormData()
  form.set('messaging_product','whatsapp')
  form.set('type',f.mime)
  form.set('file',new Blob([new Uint8Array(bytes)],{type:f.mime}),filename)
  const upload=await fetch(graph+phone+'/media',{...options(),method:'POST',headers,body:form})
  const {id}=await upload.json()
  if(!upload.ok||typeof id!=='string'||!/^\d+$/.test(id))return reply({blocked:step,status:upload.status},502)
  step='store reference'
  const rows=await db('whatsapp_messages?message_id=eq.'+message_id+'&processing_status=eq.failed',{[action==='jpg'?'image_id':'document_id']:id,processing_status:'queued',is_authorized_sender:true})
  if(rows.length!==1)throw Error()
  return reply({stored:message_id,status:upload.status})
 } catch {return reply({blocked:step},503)}
}
