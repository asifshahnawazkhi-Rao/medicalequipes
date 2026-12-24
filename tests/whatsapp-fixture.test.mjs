import { test } from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import ts from 'typescript'
import {previewOrigin,stagingDB} from '../lib/wa.ts'
registerHooks({
resolve(s,c,n){return n(s.endsWith('/lib/wa')?s+'.ts':s,c)},
load(u,c,n){if(!u.endsWith('/fixture/route.ts'))return n(u,c)
const src=readFileSync(new URL(u),'utf8').replace(/hash\(phone\)!=='[a-f0-9]{64}'/, "phone!=='12345678'").replace("from './assets.json'","from './assets.json' with {type:'json'}")
return {format:'module',shortCircuit:true,source:ts.transpile(src,{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022})}}
})
const {POST}=await import('../app/api/admin/whatsapp/fixture/route.ts')
const testPhone='12345678'
Object.assign(process.env,{WA_FIXTURE_BUILD:'pr8',CONTEXT:'deploy-preview',WA_WORKER_ORIGIN:previewOrigin,NEXT_PUBLIC_SUPABASE_URL:stagingDB,NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:'mock',WA_STAGING_DB_SECRET:'mock',WA_PREVIEW_SECRET:'b'.repeat(64),WHATSAPP_PHONE_NUMBER_ID:testPhone,WHATSAPP_ALLOWED_SENDERS:'123',WHATSAPP_ACCESS_TOKEN:'mock'})
const call=(auth=true)=>POST(new Request(previewOrigin+'/api/admin/whatsapp/fixture?action=jpg',{method:'POST',headers:{origin:previewOrigin,'x-wa-test':'pr8',...(auth?{authorization:'Bearer mock'}:{})}}))
let uploads=0,writes=0,role='admin',code=200
global.fetch=async(url,opts)=>{
 const j=Response.json
 if(opts.method==='POST' && url.endsWith('/media')){uploads++;return j({id:'555'})}
 if(opts.method){writes++;return j([{}])}
 if(url.includes('/auth/'))return j({id:'c19c67a3-d981-4798-af01-f349aa9fff0e'})
 if(url.includes('/profiles'))return j([{role}])
 if(url.includes('/bucket/'))return j({public:false})
 if(url.includes('/whatsapp_messages'))return j([{sender_phone:'123',is_authorized_sender:true}])
 if(url.includes('/me?'))return j({id:'122098835991597934'})
 if(url.includes(testPhone))return j({id:testPhone})
 return code?j({error:{code}},{status:403}):j({id:'production'})
}
test('fixture blocks wrong context, anonymous, viewer, production access and ambiguous errors before writes',async()=>{
 process.env.CONTEXT='production'
 assert.ok(!(await call()).ok)
 process.env.CONTEXT='deploy-preview'
 assert.equal((await call(false)).status,403)
 role='viewer';assert.equal((await call()).status,403)
 role='admin';code=0;assert.equal((await call()).status,403)
 code=100;assert.equal((await call()).status,403)
 assert.equal(writes+uploads,0)
})
test('mock fixtures upload only after explicit denial',async()=>{
 code=200;assert.equal((await call()).status,200);assert.equal(uploads,1);assert.equal(writes,2)
})
