import { getSupabaseConfig } from "../../../../auth";
import {
  base,
  checkSources,
  clean,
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
  return p.ok && (await p.json())[0]?.role?.toLowerCase() === "admin";
}
export async function POST(req: Request) {
  try {
    if (!(await admin(req)))
      return json({ error: "Admin access required." }, 403);
    const b = await req.json().catch(() => null);
    if (!b) return json({ error: "Invalid request." }, 400);
    const action = b.action;
    if (action === "list") {
      const jobs: Job[] = await db(
        "wa_jobs?select=id,kind,sources,state,progress,error,drafts,updated_at&order=updated_at.desc&limit=100",
      );
      const mediaRows = await db(
        "whatsapp_messages?select=id,private_media&order=created_at.desc&limit=100",
      );
      return json({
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
      if (!draft || job.updated_at !== b.version)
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
          "&updated_at=eq." +
          encodeURIComponent(job.updated_at),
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
      const r = await service("/storage/v1/object/sign/wa-private/" + path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expiresIn: 300 }),
      });
      if (!r.ok) throw new SafeError("Unable to sign private preview.");
      const { signedURL } = await r.json();
      if (!signedURL?.startsWith("/object/sign/wa-private/"))
        throw new SafeError("Preview unavailable.");
      return json({ url: base() + "/storage/v1" + signedURL });
    }
    if (!["download", "analyze"].includes(action))
      return json({ error: "Unknown action." }, 400);
    if (action === "analyze") env("OPENAI_API_KEY");
    const origin = new URL(env("WA_WORKER_ORIGIN"));
    if (origin.protocol !== "https:" || origin.username || origin.password)
      throw new SafeError("Set HTTPS worker origin.");
    const ticket = await db("rpc/wa_enqueue", { ids, action }, "POST");
    if (!ticket)
      return json(
        { error: "Group already running or complete. Refresh to view it." },
        409,
      );
    try {
      const r = await fetch(
        origin.origin + "/.netlify/functions/wa-worker-background",
        {
          method: "POST",
          headers: { "x-wa-ticket": ticket },
          redirect: "error",
          signal: AbortSignal.timeout(10000),
        },
      );
      if (r.status !== 202) throw new Error();
    } catch {
      await db("wa_jobs?state=eq.pending&ticket=eq." + ticket, {
        ticket: null,
        state: "failed",
        error: "Worker dispatch failed. Check WA_WORKER_ORIGIN.",
      });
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
