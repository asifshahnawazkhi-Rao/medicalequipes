import { sellerPhone } from "../../../../../lib/seller-phone";
import { createHash, randomUUID, createHmac, timingSafeEqual } from "node:crypto";
import { getSupabaseConfig } from "../../../../auth";
import {
  workerOrigin,
  stagingRequest,
  workerPath,
  bucket,
  checkSources,
  isForwarder, requireMediaIsolation, clean, classify, productKey, fields, attachSources, previewOrigin,
  db,
  env,
  SafeError,
  service,
  sources,
  uuid,
  type Job,
} from "../../../../../lib/wa";

export const runtime = "nodejs";
const json = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
async function admin(req: Request) {
  stagingRequest(req.url);
  const auth = req.headers.get("authorization");
  if (!auth?.startsWith("Bearer ")) return false;
  const { key, url } = getSupabaseConfig();
  const opts = {
    headers: { apikey: key, Authorization: auth },
    cache: "no-store" as const,
  };
  const u = await fetch(url + "/auth/v1/user", opts);
  if (!u.ok) return false;
  const { id } = await u.json();
  if (!uuid.test(id)) return false;
  const p = await fetch(
    url + "/rest/v1/profiles?select=role&id=eq." + id,
    opts,
  );
  return p.ok && (await p.json())[0]?.role?.toLowerCase() === "admin" ? String(id) : false;
}
// Temporary PR 8 diagnostic. Never accept a caller-provided Graph target.
function diagnosticBlock(req: Request) {
  if (!stagingRequest(req.url)) return "Preview only.";
  if (!process.env.WA_STAGING_DB_SECRET?.trim()) return "Staging database configuration missing.";
  for (const name of ["SUPABASE_SERVICE_ROLE_KEY", "META_APP_SECRET", "WHATSAPP_VERIFY_TOKEN"]) {
    if (process.env[name]?.trim()) return "Unexpected preview configuration: " + name;
  }
  // Netlify supplies a gateway alias even without a project OpenAI key.
  // Never call the gateway. Reject any independently configured AI key.
  if (process.env.OPENAI_API_KEY &&
      process.env.OPENAI_API_KEY !== process.env.NETLIFY_AI_GATEWAY_KEY)
    return "Unrecognized AI configuration in preview.";
  if (process.env.REVIEW_ID && process.env.REVIEW_ID !== "8") return "Unexpected review ID.";
  if (process.env.BRANCH && process.env.BRANCH !== "feat/whatsapp-private-drafts")
    return "Unexpected preview branch.";
  return "";
}

// Pin the approved test account without embedding its configured value in the repository.
function isStagingAccount(id: string) {
  return createHash("sha256").update(id).digest("hex") ===
    "02d7e6429495f83e5bcc1465020926726ca08912ad3c245321d86bc260dcd924";
}

async function verifyMeta(req: Request) {
  const blocked = diagnosticBlock(req);
  if (blocked) return json({ error: blocked }, 403);
  const phone = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  const token = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  if (!token || !phone || !/^\d{10,20}$/.test(phone) || phone === "1421628727709945" ||
      (process.env.WHATSAPP_BUSINESS_ACCOUNT_ID &&
       !isStagingAccount(process.env.WHATSAPP_BUSINESS_ACCOUNT_ID)))
    return json({ error: "Check staging Meta configuration." }, 409);

  const signal = AbortSignal.timeout(12000);
  const checks: string[] = [];
  async function read(target: string, fields: string, label: string) {
    const res = await fetch("https://graph.facebook.com/v25.0/" + target + "?fields=" + fields, {
      method: "GET", cache: "no-store", redirect: "error", signal,
      headers: { Authorization: "Bearer " + token },
    });
    const data = await res.json();
    const code = data?.error?.code;
    const sub = data?.error?.error_subcode;
    checks.push(label + " HTTP " + res.status +
      (Number.isInteger(code) ? " code " + code + (Number.isInteger(sub) ? "/" + sub : "") : ""));
    return { data, status: res.status };
  }
  const report = (result: string) => json({ checks, result });
  try {
    const me = await read("me", "id", "Identity");
    if (me.status !== 200 || me.data?.id !== "122102642391594818" || me.data.error)
      return report("BLOCKED: Staging identity not confirmed.");
    const fields = "id,display_phone_number,verified_name";
    const test = await read(phone, fields, "Staging");
    if (test.status !== 200 || test.data?.id !== phone || test.data.error ||
        typeof test.data.display_phone_number !== "string" ||
        test.data.display_phone_number.replace(/\D/g, "") !== "15551997839" ||
        test.data.verified_name !== "Test Number")
      return report("BLOCKED: Test phone metadata not confirmed.");
    const prod = await read("1421628727709945", fields, "Production");
    if (prod.status === 200 || prod.data?.id || prod.data?.display_phone_number)
      return report("FAIL: Unexpected production read. Stop testing.");
    if (prod.status === 400 && prod.data?.error?.code === 100 &&
        prod.data.error.error_subcode === 33)
      return report("Production metadata unavailable. Messaging isolation remains unverified.");
    return report("BLOCKED: Inconclusive production response.");
  } catch {
    return report("BLOCKED: Meta request failed or timed out.");
  }
}

// Only emitted to an authenticated preview admin. Never echo input or secret values.
function previewCheck(req: Request) {
  const h=req.headers, ctx=process.env.CONTEXT;
  const host=new URL(previewOrigin).host;
  const match=(value:string|null|undefined,expected:string)=>value==null?"absent":value===expected?"ok":"different";
  const build=process.env.PR8_CHECKS;
  const pin=process.env.PR8_BUILD==="preview8";
  const reason=!pin?"build identity":process.env.VERCEL?"provider conflict":
    ctx!==undefined && ctx!=="deploy-preview"?"context conflict":
    h.has("x-forwarded-host") && h.get("x-forwarded-host")!==host?"forwarded host":
    h.has("x-forwarded-proto") && h.get("x-forwarded-proto")!=="https"?"forwarded protocol":
    h.get("host") && h.get("host")!==host?"host conflict":"";
  const report=[
    "Build context/review/head/prime/deploy/PR="+(build && /^[01]{6}$/.test(build)?build:"unknown"),
    "checkout="+(process.env.PR8_REF==="pr8"?"pr8":process.env.PR8_REF==="source"?"source":"other"),
    "pin="+Number(pin),"providerConflict="+Number(!!process.env.VERCEL),
    "context="+(ctx===undefined?"absent":ctx===""?"empty":ctx==="deploy-preview"?"deploy-preview":ctx==="production"?"production":"other"),
    "prime="+match(process.env.DEPLOY_PRIME_URL,previewOrigin),
    "deploy="+(process.env.DEPLOY_URL?/^https:\/\/[a-f0-9]{24}--cheerful-gecko-6b7ca8\.netlify\.app$/.test(process.env.DEPLOY_URL)?"site":"different":"absent"),
    "url="+match(process.env.URL,"https://www.medicalequipes.com"),
    "worker="+match(process.env.WA_WORKER_ORIGIN,previewOrigin),
    "host="+match(h.get("host"),host),"origin="+match(h.get("origin"),previewOrigin),
    "forwarded="+match(h.get("x-forwarded-host"),host),"proto="+match(h.get("x-forwarded-proto"),"https"),
    "guard="+(reason||"ok")
  ].join(" · ");
  return {reason,report};
}

export async function POST(req: Request) {
  try {
    const actor = await admin(req);
    if (!actor)
      return json({ error: "Admin access required." }, 403);
    const b = await req.json().catch(() => null);
    if (!b) return json({ error: "Invalid request." }, 400);
    const action = b.action;
    if (action === "manualDraft" || action === "registerSeller") {
      if (diagnosticBlock(req)) return json({error:"Preview configuration rejected."},403);
      if (req.headers.get("origin") !== previewOrigin) return json({error:"Preview origin rejected."},403);
      const blocked=previewCheck(req).reason;
      if (blocked) return json({error:"Staging admin preview only. Check "+blocked+"."},403);
      if (!uuid.test(b.id) || !uuid.test(b.version))
        return json({error:"Invalid job or revision."},400);
      const [job]: Job[] = await db("wa_jobs?id=eq."+b.id+"&state=eq.ready");
      if (!job || job.revision !== b.version) return json({error:"Refresh this review."},409);
      const rows = await sources(job.sources);
      checkSources(rows,job.sources);
      if (action === "manualDraft") {
        if (job.drafts.length >= 20) throw new SafeError("Review limit reached.");
        const info = clean(Object.fromEntries(fields.map(k=>[k,""])));
        job.drafts.push(...attachSources([{id:randomUUID(),status:"review",info,refs:rows.map(r=>r.id)}],rows));
      } else {
        const d = job.drafts.find(x=>x.id===b.draft);
        const registration = d?.registration;
        if (!d || d.status!=="approved" || !registration || d.matchedSellerId ||
            registration.phone!==sellerPhone(d.info.contact) || b.confirm!==true)
          throw new SafeError("Approve a seller draft and confirm registration.");
        if(isForwarder(registration.phone,rows)) throw new SafeError("Enter the actual vendor phone.");
        const company = registration.company || registration.person;
        if (!company) throw new SafeError("Add a seller or company name and approve again.");
        // Always insert with the signed-in admin session, subject to staging RLS.
        const {url,key}=getSupabaseConfig();
        const response=await fetch(url+"/rest/v1/managed_sellers",{
          method:"POST",cache:"no-store",redirect:"error",signal:AbortSignal.timeout(10000),
          headers:{apikey:key,Authorization:req.headers.get("authorization")!,
            "Content-Type":"application/json",Prefer:"return=minimal"},
          body:JSON.stringify({company_name:company,contact_person:registration.person||null,
            phone:registration.phone,city:registration.city,created_by:actor,source_url:"WhatsApp staging"})
        });
        if (!response.ok && response.status!==409)
          throw new SafeError("Registration unavailable. Verify the seller before retrying.");
        const matches=await db("rpc/wa_seller_match",{p_phone:registration.phone},"POST");
        if (!Array.isArray(matches) || matches.length!==1 || !uuid.test(matches[0]?.id) ||
            !["active","claimed"].includes(matches[0].status))
          throw new SafeError("Seller match requires review.");
        d.matchedSellerId=matches[0].id;
        delete d.registration;
      }
      const updated=await db("wa_jobs?id=eq."+job.id+"&state=eq.ready&revision=eq."+job.revision,{drafts:job.drafts});
      return updated.length ? json({ok:true}) : json({error:"Review changed. Refresh and recheck the seller match."},409);
    }
    if (action === "verifyMeta") return await verifyMeta(req);
    if (action === "list") {
      const jobs: Job[] = await db(
        "wa_jobs?select=id,revision,kind,sources,state,progress,error,drafts,updated_at&order=updated_at.desc&limit=100",
      );
      const mediaRows = await db(
        "whatsapp_messages?select=id,private_media&order=created_at.desc&limit=100",
      );
      return json({
        ...(stagingRequest(req.url) ? { metaBlock: diagnosticBlock(req), previewChecks: previewCheck(req).report } : {}),
        jobs,
        media: Object.fromEntries(
          mediaRows.map((r: { id: string; private_media: string | null }) => [
            r.id,
            r.private_media,
          ]),
        ),
      });
    }
    if (
      ["save", "approve", "reject", "delete"].includes(action) &&
      uuid.test(b.id) &&
      uuid.test(b.draft)
    ) {
      const [job]: Job[] = await db(
        "wa_jobs?id=eq." + b.id + "&state=eq.ready",
      );
      const draft = job?.drafts.find((d) => d.id === b.draft);
      if (!draft || job.revision !== b.version)
        return json({ error: "Draft changed. Refresh first." }, 409);
      if (action === "delete")
        job.drafts = job.drafts.filter((d) => d.id !== draft.id);
      else {
        if (
          !Array.isArray(b.refs) ||
          !b.refs.length ||
          b.refs.length > 8 ||
          !b.refs.every((id: string) => job.sources.includes(id))
        )
          throw new SafeError("Keep at least one original source.");
        draft.refs = job.sources.filter((id) => b.refs.includes(id));
        draft.info = clean(b.info);
        delete draft.matchedSellerId;
        delete draft.registration;
        delete draft.productKey;
        const evidence=draft.sourceDates?.filter(x=>draft.refs.includes(x.id)) ?? [];
        classify(draft.info,evidence.map(x=>x.text).join("\n"));
        if (action === "approve") {
          const phone = sellerPhone(draft.info.contact);
          if (!phone) throw new SafeError("Enter one valid seller phone with country code or a local Pakistan number.");
          const originals=await sources(job.sources);
          checkSources(originals,job.sources);
          if(isForwarder(phone,originals)) throw new SafeError("Enter the actual vendor phone, not the forwarding number.");
          const matches = await db("rpc/wa_seller_match", { p_phone: phone }, "POST");
          if (!Array.isArray(matches) || matches.length > 1 ||
              (matches.length && (!uuid.test(matches[0]?.id) ||
                !["active","claimed"].includes(matches[0]?.status))))
            throw new SafeError("Seller match requires manual review. Check duplicate or inactive records.");
          draft.info.contact = phone;
          // A match is a review hint only. Never grant ownership or create a seller here.
          draft.matchedSellerId = matches[0]?.id ?? null;
          if (!draft.matchedSellerId) draft.registration = {
            phone,company:draft.info.company,person:draft.info.seller,
            city:draft.info.city,country:draft.info.country
          };
          draft.productKey=productKey(draft.info);
          if (job.drafts.some(other=>other.id!==draft.id && other.status==="approved" &&
              (other.productKey || productKey(other.info))===draft.productKey))
            throw new SafeError("Duplicate product in this review. Check the existing draft.");
        }
        draft.status =
          action === "approve"
            ? "approved"
            : action === "reject"
              ? "rejected"
              : "review";
      }
      const changed = await db(
        "wa_jobs?id=eq." +
          job.id +
          "&state=eq.ready&revision=eq." +
          job.revision,
        { drafts: job.drafts, updated_at: new Date().toISOString() },
      );
      return changed.length
        ? json({ ok: true })
        : json({ error: "Concurrent edit. Refresh first." }, 409);
    }
    const ids = b.ids;
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 8 ||
      !ids.every((x) => typeof x === "string" && uuid.test(x))
    )
      return json({ error: "Select 1–8 messages." }, 400);
    const rows = await sources(ids);
    checkSources(rows, ids);
    if (action === "preview") {
      const path = rows[0].private_media;
      if (!path || !/^\d+\.(pdf|jpeg|png)$/.test(path))
        throw new SafeError("Download media first.");
      const expires = Date.now() + 300000;
      return json({
        url:
          "/api/admin/whatsapp/work?" +
          new URLSearchParams({
            id: rows[0].id,
            expires: String(expires),
            sig: signature(req, rows[0].id, expires),
          }),
        expires,
      });
    }
    if (!["download", "analyze"].includes(action))
      return json({ error: "Unknown action." }, 400);
    const staging = stagingRequest(req.url);
    if (staging && action !== "download")
      return json({ error: "Staging is download-only." }, 403);
    if (staging && rows.some(r=>r.message_type!=="text" && !r.private_media)) requireMediaIsolation();
    if (action === "analyze") {
      if (b.confirmCost !== true)
        return json({ error: "Confirm paid analysis first." }, 400);
      env("OPENAI_API_KEY");
    }
    const origin = workerOrigin(req.url);
    const ticket = await db("rpc/wa_enqueue", { ids, action }, "POST");
    if (typeof ticket !== "string" || !uuid.test(ticket))
      return json(
        { error: "Group already running or complete. Refresh to view it." },
        409,
      );
    if (staging) {
      // Let the already authenticated browser make the protected same-origin
      // request. Never forward its Netlify login cookie from the server.
      const dispatch = randomUUID();
      const response = json({ dispatch });
      response.headers.append(
        "Set-Cookie",
        "__Secure-wa-" +
          dispatch +
          "=" +
          ticket +
          "; Path=" +
          workerPath +
          "; Max-Age=90; Secure; HttpOnly; SameSite=Strict",
      );
      return response;
    }
    try {
      const r = await fetch(origin + workerPath, {
        method: "POST",
        headers: { "x-wa-ticket": ticket },
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
      if (r.status !== 202) throw new Error();
    } catch {
      await db("rpc/wa_take", { capability: ticket, cancel_job: true }, "POST");
      throw new SafeError(
        "Worker dispatch uncertain. Refresh before retrying.",
      );
    }
    return json({ ok: true }, 202);
  } catch (e) {
    return json(
      {
        error:
          e instanceof SafeError
            ? e.message
            : "Unable to process request. Check admin session and database setup.",
      },
      400,
    );
  }
}

// Keep storage capabilities off the client. Even a copied link needs the same
// active admin session. Bound each response for Netlify's binary payload limit.
function signature(req: Request, id: string, expires: number) {
  const key = env("WA_PREVIEW_SECRET");
  if (key.length < 32)
    throw new SafeError("Configure a strong preview signing key.");
  return createHmac("sha256", key)
    .update(JSON.stringify([id, expires, req.headers.get("authorization")]))
    .digest("hex");
}
export async function GET(req: Request) {
  try {
    const params = new URL(req.url).searchParams;
    const id = params.get("id") || "",
      expires = Number(params.get("expires")),
      sig = params.get("sig") || "";
    const offset = Number(req.headers.get("x-wa-offset") || 0);
    if (
      !uuid.test(id) ||
      !Number.isSafeInteger(expires) ||
      expires <= Date.now() ||
      expires > Date.now() + 300000 ||
      !/^[a-f0-9]{64}$/.test(sig) ||
      !timingSafeEqual(
        Buffer.from(sig),
        Buffer.from(signature(req, id, expires)),
      ) ||
      !(await admin(req))
    )
      return json({ error: "Preview expired or forbidden." }, 403);
    const rows = await sources([id]);
    checkSources(rows, [id]);
    const path = rows[0].private_media;
    if (!path || !/^\d+\.(pdf|jpeg|png)$/.test(path))
      return json({ error: "Unavailable." }, 404);
    const chunk = 2 * 1024 * 1024;
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset >= 5 * chunk ||
      offset % chunk !== 0
    )
      return json({ error: "Invalid range." }, 416);
    const result = await service(bucket + path, {
      headers: { Range: "bytes=" + offset + "-" + (offset + chunk - 1) },
    });
    const range = result.headers
      .get("content-range")
      ?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
    const total = Number(range?.[3] || result.headers.get("content-length"));
    const mime = result.headers.get("content-type")?.split(";")[0] || "";
    if (
      !(
        (result.status === 206 &&
          range &&
          Number(range[1]) === offset &&
          Number(range[2]) === Math.min(total, offset + chunk) - 1) ||
        (result.status === 200 && offset === 0 && total <= chunk)
      ) ||
      total <= offset ||
      total > 5 * chunk ||
      !["image/jpeg", "image/png", "application/pdf"].includes(mime) ||
      mime !== rows[0].media_mime_type
    )
      return json({ error: "Storage could not serve this file." }, 502);
    return new Response(result.body, {
      headers: {
        "Content-Type": mime,
        "X-WA-Total": String(total),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "attachment",
      },
    });
  } catch {
    return json({ error: "Private preview unavailable." }, 403);
  }
}
