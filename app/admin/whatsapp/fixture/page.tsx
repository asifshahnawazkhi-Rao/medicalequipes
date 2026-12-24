'use client'
import {useState} from 'react'
import {getStoredSession} from '../../../auth'
export default function Page(){
 const [out,show]=useState(''),[busy,setBusy]=useState(false),[ok,setOk]=useState(false)
 async function run(action:string){
  setBusy(true)
  try{
   const token=getStoredSession()?.access_token
   if(!token){show('Sign in first');return}
   const r=await fetch('/api/admin/whatsapp/fixture?action='+action,{method:'POST',mode:'same-origin',redirect:'error',headers:{Authorization:'Bearer '+token,'X-WA-Test':'pr8'}})
   show(r.status+' '+JSON.stringify(await r.json(),null,2))
   if(action==='check'||!r.ok)setOk(r.ok)
  }catch{show('Request failed');setOk(false)}finally{setBusy(false)}
 }
 return <main style={{padding:36}}><h1>PR 8 · STAGING TEST ONLY</h1>
 {['check','audit','jpg','pdf'].map((a,i)=><button style={{padding:14,margin:6}} key={a} disabled={busy||(i>1&&!ok)} onClick={()=>run(a)}>{['Check access','Audit storage','Upload JPEG','Upload PDF'][i]}</button>)}<pre>{out}</pre></main>
}
