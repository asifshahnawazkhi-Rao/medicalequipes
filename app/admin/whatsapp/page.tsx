"use client";

import { sellerPhone } from "../../../lib/seller-phone";
import type { Draft, Job } from "../../../lib/wa";
import { useEffect, useState } from "react";
import { getStoredSession, getSupabaseConfig } from "../../auth";
import { getProfile } from "../../supabaseData";

type WhatsAppMessage = {
  private_media?: string;
  id: string;
  message_id: string;
  sender_phone: string;
  message_timestamp?: string;
  message_type: string;
  text_body?: string;
  image_id?: string;
  document_id?: string;
  media_filename?: string;
  media_mime_type?: string;
  is_authorized_sender: boolean;
  processing_status: string;
  created_at: string;
};
type IntegrationStatus = {
  configured: boolean;
  missing: string[];
  latestReceivedAt: string | null;
  total: number;
  queued: number;
  ignored: number;
  failed: number;
};

async function loadMessages() {
  const session = getStoredSession();
  if (!session) throw new Error("Admin session is missing.");
  const { url, key } = getSupabaseConfig();
  const response = await fetch(
    `${url}/rest/v1/whatsapp_messages?select=id,message_id,sender_phone,message_timestamp,message_type,text_body,image_id,document_id,media_filename,media_mime_type,is_authorized_sender,processing_status,created_at&order=message_timestamp.desc.nullslast,created_at.desc,id.desc&limit=100`,
    {
      headers: { apikey: key, Authorization: `Bearer ${session.access_token}` },
      cache: "no-store",
    },
  );
  const data = await response.json();
  if (!response.ok || !Array.isArray(data)) throw new Error();
  return data as WhatsAppMessage[];
}

export default function WhatsAppIntegrationPage() {
  const [messages, setMessages] = useState<WhatsAppMessage[]>([]);
  const [status, setStatus] = useState<IntegrationStatus | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [selected, select] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [previewChecks,setPreviewChecks]=useState("");
  const [metaBlock, setMetaBlock] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [report, setReport] = useState("");
  async function verifyMeta() {
    setChecking(true);
    setReport("");
    try {
      const data = await api({ action: "verifyMeta" });
      setReport([...data.checks, data.result].join(" · "));
    } catch {
      setReport("Verification blocked. Check staging configuration and admin access.");
    } finally {
      setChecking(false);
    }
  }
  async function run(body: object) {
    setNotice("");
    setBusy(true);
    try {
      const queued = await api(body);
      if (queued.dispatch) {
        const response = await fetch(
          "/.netlify/functions/wa-worker-background",
          {
            method: "POST",
            mode: "same-origin",
            credentials: "same-origin",
            redirect: "error",
            headers: { "X-WA-Dispatch": queued.dispatch },
            signal: AbortSignal.timeout(15000),
          },
        );
        if (response.status !== 202)
          throw new Error(
            "Worker HTTP " +
              response.status +
              ". Refresh and check preview login before retrying.",
          );
        setNotice(
          "Netlify HTTP 202 received. Check the job below for completion.",
        );
      }
      select([]);
      await refresh();
    } catch (e) {
      await refresh();
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function refresh() {
    setLoading(true);
    setError("");
    try {
      if (
        window.location.hostname.endsWith(".netlify.app") &&
        getSupabaseConfig().url.replace(/\/$/, "") !==
          "https://zxnyugtvsnznhybunrwe.supabase.co"
      )
        throw new Error("Staging database required.");
      const session = getStoredSession();
      if (!session) return window.location.replace("/");
      const profile = await getProfile(session);
      if (profile?.role?.toLowerCase() !== "admin")
        return window.location.replace("/dashboard");
      const [records, response, work] = await Promise.all([
        loadMessages(),
        fetch("/api/admin/whatsapp/status", {
          headers: { Authorization: "Bearer " + session.access_token },
          cache: "no-store",
        }),
        api({ action: "list", ids: [] }).catch(() => null),
      ]);
      setPreviewChecks(work?.previewChecks??"");
      setMetaBlock(typeof work?.metaBlock === "string" ? work.metaBlock : null);
      setJobs(work?.jobs ?? []);
      if (!work)
        setError(
          "Draft service unavailable. Check Phase 2 migration and access. Showing original inbox.",
        );
      if (!response.ok) throw new Error();
      const stats = await response.json();
      if (!Number.isInteger(stats?.total)) throw new Error();
      setStatus(stats);
      setMessages(
        records.map((m) => ({ ...m, private_media: work?.media?.[m.id] })),
      );
    } catch {
      setJobs([]);
      setMessages([]);
      setStatus(null);
      setError(
        "Could not load WhatsApp database records or statistics. Check admin access, database and Phase 2 migration, then refresh.",
      );
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void refresh();
  }, []);
  useEffect(() => {
    if (busy || loading || !jobs.some(active)) return;
    const timer = setTimeout(refresh, 5000);
    return () => clearTimeout(timer);
  }, [jobs, busy, loading]);
  const connectionLabel =
    error && !status
      ? "Unavailable"
      : !status
        ? "Checking..."
        : status.configured
          ? "Configured"
          : "Incomplete";
  return (
    <main className="adminDashboardPage">
      <div className="container adminDashboardContainer">
        <section className="adminHero">
          <div>
            <span className="eyebrow">ADMIN CONTROL CENTER</span>
            <h1>WhatsApp Integration</h1>
            <p>
              Incoming WhatsApp Cloud API messages. Select related messages for
              a private product review.
            </p>
          </div>
          <div className="adminHeroActions">
            <a className="adminBackupButton" href="/admin">
              ← Admin Dashboard
            </a>
            <div className="adminHeroBadge">No automatic publishing</div>
          </div>
        </section>
        <section className="adminStats">
          <div>
            <span>Webhook configuration</span>
            <strong>{connectionLabel}</strong>
          </div>
          <div>
            <span>Latest received</span>
            <strong>
              {status?.latestReceivedAt
                ? new Date(status.latestReceivedAt).toLocaleString("en-PK")
                : status
                  ? "None"
                  : "—"}
            </strong>
          </div>
          <div>
            <span>Received messages</span>
            <strong>{status?.total ?? "—"}</strong>
          </div>
          <div>
            <span>Processing</span>
            <strong>{status?.queued ?? "—"} queued</strong>
          </div>
          <div>
            <span>Unauthorized</span>
            <strong>{status?.ignored ?? "—"}</strong>
          </div>
          <div>
            <span>Failed</span>
            <strong>{status?.failed ?? "—"}</strong>
          </div>
        </section>
        {status && !status.configured && (
          <div className="formError adminMessage">
            Netlify environment variables are incomplete:{" "}
            {status.missing.join(", ")}
          </div>
        )}
        {metaBlock !== null && (
          <section className="adminPanel" aria-label="PR 8 staging diagnostics">
            <button type="button" disabled={!!metaBlock || checking || busy || loading} onClick={verifyMeta}>
              {checking ? "Checking Meta…" : "Verify Meta Access"}
            </button>
            <p>Staging only · Graph v25.0 · Read-only metadata checks. No messages sent.</p>
            {previewChecks && <details><summary>Preview identity</summary>{previewChecks}</details>}
            <p role="status">{metaBlock || report}</p>
          </section>
        )}
        {notice && <p role="status">{notice}</p>}
        {error && <div className="formError adminMessage">{error}</div>}
        <section className="adminPanel">
          <div className="adminPanelHead">
            <div>
              <h2>Received WhatsApp Messages</h2>
              <p>
                Only authorized sender numbers are eligible for subsequent
                processing.
              </p>
            </div>
            <button type="button" disabled={loading} onClick={refresh}>
              {loading ? "Refreshing…" : "Refresh"}
            </button>
          </div>
          <div style={bar}>
            <strong>{selected.length} / 8 selected</strong>
            <button
              disabled={busy || !selected.length}
              onClick={() => run({ action: "download", ids: selected })}
            >
              Download media only
            </button>
            <button
              style={{
                background: "#06675c",
                color: "white",
                padding: 10,
                borderRadius: 8,
              }}
              disabled={busy || !selected.length || metaBlock !== null}
              onClick={() => analyze(selected, run)}
            >
              Analyze with AI
            </button>
            <button onClick={() => select([])}>Clear</button>
          </div>
          <p>
            Latest 100 messages · newest received first. Select related sources
            together. Only analysis sends selected content to OpenAI.
          </p>
          <details>
            <summary>Attach vendor details to forwarded products</summary>
            <p>Select one vendor’s files and one separate two-line message from the same authorized sender.</p>
            <pre>{"Vendor: Example Dealer\nPhone: +1 202 555 0116"}</pre>
            <p>Verify the vendor before approval. The forwarding number cannot be used as the vendor number.</p>
          </details>
          {messages.map((m) => (
            <article
              key={m.id}
              style={{
                ...bar,
                borderTop: "1px solid #dce6ea",
                padding: "16px 0",
              }}
            >
              <input
                type="checkbox"
                aria-label={"Select " + m.message_id}
                checked={selected.includes(m.id)}
                disabled={
                  busy ||
                  !m.is_authorized_sender ||
                  (!selected.includes(m.id) && selected.length >= 8)
                }
                onChange={(e) =>
                  select(
                    e.target.checked
                      ? [...selected, m.id]
                      : selected.filter((id) => id !== m.id),
                  )
                }
              />
              {m.private_media && m.is_authorized_sender && <Preview m={m} />}
              <div style={{ flex: "1 1 260px", overflowWrap: "anywhere" }}>
                <strong>
                  {m.message_type} · {m.sender_phone}
                </strong>{" "}
                · {m.is_authorized_sender ? "Authorized" : "Unauthorized"} ·{" "}
                {m.processing_status}
                <p style={{ whiteSpace: "pre-wrap" }}>{m.text_body}</p>
                <small>
                  {m.media_filename} {m.media_mime_type}{" "}
                  {m.image_id || m.document_id
                    ? m.private_media
                      ? " · Downloaded"
                      : " · Not downloaded"
                    : ""}
                </small>
                <div>
                  <small>
                    Sent {date(m.message_timestamp)} · Received{" "}
                    {date(m.created_at)} · Ref {m.id.slice(0, 8)}
                  </small>
                </div>
              </div>
              {m.is_authorized_sender &&
                !m.private_media &&
                (m.image_id || m.document_id) && (
                  <button
                    disabled={busy}
                    onClick={() => run({ action: "download", ids: [m.id] })}
                  >
                    Download
                  </button>
                )}
            </article>
          ))}
        </section>
        <section className="adminPanel">
          <h2>Processing &amp; product review</h2>
          <p>
            Latest 100 jobs. Percentages show processing stages. Approval only
            records your decision.
          </p>
          {jobs.map((j) => (
            <article
              key={j.id}
              style={{ borderTop: "1px solid #cadadb", padding: "14px 0" }}
            >
              <div style={bar}>
                <strong>
                  {j.kind === "download" ? "Media download" : "AI analysis"} ·{" "}
                  {j.state === "ready" && j.kind === "analyze"
                    ? "Draft ready"
                    : j.state}
                </strong>
                <progress max="100" value={j.progress} />
                {j.progress}% · {date(j.updated_at)}
                {metaBlock === "" && j.state==="ready" && (
                  <button disabled={busy} onClick={()=>run({action:"manualDraft",id:j.id,version:j.revision})}>
                    Add manual draft
                  </button>
                )}
                {(j.state === "failed" || stale(j)) && (
                  <button
                    disabled={busy}
                    onClick={() =>
                      j.kind === "download"
                        ? run({ action: "download", ids: j.sources })
                        : analyze(j.sources, run)
                    }
                  >
                    Retry {j.kind === "download" ? "download" : "with AI"}
                  </button>
                )}
              </div>
              {(j.error || stale(j)) && (
                <p role="alert" style={{ color: "#a41620" }}>
                  {j.error || "Worker timed out. Retry available."}
                </p>
              )}
              <div style={bar}>
                Sources{" "}
                {j.sources.map((id) => {
                  const m = messages.find((x) => x.id === id);
                  return (
                    <details key={id}>
                      <summary>
                        {id.slice(0, 8)} · {m?.message_type || "Source"}
                      </summary>
                      <small>{m?.message_id || id}</small>
                      <p style={{ whiteSpace: "pre-wrap" }}>{m?.text_body}</p>
                      {m?.private_media && <Preview m={m} />}
                    </details>
                  );
                })}
              </div>
              {j.drafts.map((d) => (
                <Editor
                  staging={metaBlock === ""}
                  key={d.id + JSON.stringify(d)}
                  job={j}
                  draft={d}
                  run={run}
                  busy={busy}
                />
              ))}
            </article>
          ))}
        </section>
      </div>
    </main>
  );
}

const bar = {
  display: "flex",
  alignItems: "center",
  gap: 12,
  flexWrap: "wrap" as const,
  padding: 8,
};
const date = (t?: string) =>
  t
    ? new Date(t).toLocaleString("en-PK", { timeZone: "Asia/Karachi" }) + " PKT"
    : "—";
const stale = (j: Job) =>
  ["pending", "analyzing", "downloading"].includes(j.state) &&
  Date.now() - Date.parse(j.updated_at) > 17 * 60000;
const active = (j: Job) => !stale(j) && !["ready", "failed"].includes(j.state);
function analyze(ids: string[], run: (body: object) => void) {
  if (
    confirm(
      "Send these " +
        ids.length +
        " sources to OpenAI for paid analysis? Only select authorized product information. Exclude patient data.",
    )
  )
    run({ action: "analyze", ids, confirmCost: true });
}
async function api(body: object) {
  const token = getStoredSession()?.access_token;
  if (!token) throw new Error("Sign in as admin.");
  const result = await fetch("/api/admin/whatsapp/work", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const data = await result.json();
  if (!result.ok) throw new Error(data.error || "Request failed.");
  return data;
}
function Preview({ m }: { m: WhatsAppMessage }) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const pdf = !!m.document_id;
  const [expiry, setExpiry] = useState(0);
  useEffect(() => {
    if (!url) return;
    const timer = setTimeout(
      () => {
        setUrl("");
        setOpen(false);
      },
      Math.max(0, expiry - Date.now()),
    );
    return () => {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
    };
  }, [url, expiry]);
  async function load() {
    try {
      const { url: link, expires } = await api({
        action: "preview",
        ids: [m.id],
      });
      const parts: Blob[] = [];
      let offset = 0,
        total = 1,
        mime = "";
      while (offset < total) {
        const r = await fetch(link, {
          headers: {
            Authorization: "Bearer " + getStoredSession()?.access_token,
            "X-WA-Offset": String(offset),
          },
          cache: "no-store",
          redirect: "error",
        });
        if (!r.ok) throw new Error();
        total = Number(r.headers.get("X-WA-Total"));
        const part = await r.blob();
        if (
          !part.size ||
          !Number.isSafeInteger(total) ||
          total > 10485760 ||
          offset + part.size > total
        )
          throw new Error();
        mime = part.type;
        parts.push(part);
        offset += part.size;
      }
      if (Date.now() >= expires) return;
      setUrl(URL.createObjectURL(new Blob(parts, { type: mime })));
      setExpiry(expires);
      setError("");
    } catch {
      setError("Preview unavailable");
    }
  }
  useEffect(() => {
    if (!pdf) void load();
  }, [m.id, pdf]);
  return (
    <div>
      <button
        onClick={async () => {
          if (!open) await load();
          setOpen(!open);
        }}
      >
        {open ? (
          "Close"
        ) : pdf ? (
          "Preview PDF"
        ) : url ? (
          <img
            src={url}
            alt="Open full image"
            referrerPolicy="no-referrer"
            style={{
              width: 84,
              height: 72,
              objectFit: "cover",
              borderRadius: 8,
            }}
          />
        ) : (
          "Preview image"
        )}
      </button>
      {error && <p>{error}</p>}
      {open && url && (
        <div>
          {pdf ? (
            <iframe
              title="Private brochure"
              referrerPolicy="no-referrer"
              src={url}
              style={{ width: "min(65vw,720px)", height: 450 }}
            />
          ) : (
            <img
              alt="Product"
              src={url}
              referrerPolicy="no-referrer"
              style={{ maxWidth: "min(65vw,720px)" }}
            />
          )}
          <div style={bar}>
            <a href={url} target="_blank" rel="noreferrer">
              Open original
            </a>
            <a
              href={url}
              download={(m.media_filename || m.private_media || "file").replace(
                /[^\w.-]/g,
                "_",
              )}
            >
              Download file
            </a>
            <button onClick={load}>Renew 5-minute link</button>
          </div>
        </div>
      )}
    </div>
  );
}
function Editor({
  staging,
  draft,
  job,
  run,
  busy,
}: {
  staging: boolean;
  draft: Draft;
  job: Job;
  run: (body: object) => void;
  busy: boolean;
}) {
  const [info, set] = useState(draft.info);
  const [refs, setRefs] = useState(draft.refs);
  return (
    <details
      style={{
        padding: 14,
        marginTop: 12,
        background: "#f2f8f7",
        borderRadius: 10,
      }}
    >
      <summary style={{ cursor: "pointer" }}>
        <strong>{info.name || "Unnamed product"}</strong> · {info.price}{" "}
        {info.currency} · {draft.status}
        {!sellerPhone(info.contact) && " · Valid seller phone required for approval"}
        {draft.status === "approved" && draft.info.contact === info.contact &&
          (draft.matchedSellerId ? " · Existing seller phone match" :
            draft.matchedSellerId === null ? " · No registered seller match" : " · Seller match unchecked")}
        {!info.seller.trim() &&
          !info.company.trim() &&
          " · Missing seller identity"}
        {info.uncertain && " · Verify uncertain fields"}
      </summary>
      <p>
        Check all fields against the original sources. Confirm seller identity
        independently of the forwarding number.
      </p>
      <fieldset style={bar}>
        <legend>Product sources &amp; attachments</legend>
        {draft.sourceDates?.filter(s=>refs.includes(s.id)).map(s=>
          <p key={s.id}>Source {s.sequence} · {s.sent ? date(s.sent) : "Date unavailable"}</p>)}
        {draft.registration && <p>Seller registration draft only · {draft.registration.phone} · {draft.registration.company || draft.registration.person || "Identity needed"}</p>}
        {job.sources.map((id) => (
          <label key={id}>
            <input
              type="checkbox"
              checked={refs.includes(id)}
              onChange={(e) =>
                setRefs(
                  e.target.checked
                    ? [...refs, id]
                    : refs.filter((x) => x !== id),
                )
              }
            />
            {id.slice(0, 8)}
          </label>
        ))}
      </fieldset>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,230px),1fr))",
          gap: 12,
        }}
      >
        {Object.entries(info).map(([k, v]) => (
          <label key={k} style={{ textTransform: "capitalize" }}>
            {k === "city" ? "City (optional)" : k}
            {k==="country" && <button type="button" onClick={()=>set({...info,country:"Pakistan"})}>Use Pakistan</button>}
            <textarea
              aria-label={k}
              style={{
                display: "block",
                padding: 8,
                width: "100%",
                resize: "vertical",
              }}
              rows={
                ["description", "specifications", "uncertain"].includes(k)
                  ? 5
                  : 2
              }
              value={v}
              onChange={(e) => set({ ...info, [k]: e.target.value })}
            />
          </label>
        ))}
      </div>
      <div style={bar}>
        {staging && draft.status==="approved" && draft.registration &&
          <button disabled={busy || JSON.stringify(info)!==JSON.stringify(draft.info) ||
            JSON.stringify(refs)!==JSON.stringify(draft.refs)}
            onClick={()=>{
              if(confirm("Register "+(draft.info.company||draft.info.seller)+" ("+draft.info.contact+") in staging only?"))
                run({action:"registerSeller",id:job.id,version:job.revision,draft:draft.id,confirm:true});
            }}>Register staging seller</button>}
        {["save", "approve", "reject", "delete"].map((action) => (
          <button
            key={action}
            disabled={busy || (action === "approve" && !sellerPhone(info.contact))}
            style={{ textTransform: "capitalize" }}
            onClick={() => {
              if (
                action === "delete" &&
                !confirm(
                  "Delete this draft? Original WhatsApp sources will remain.",
                )
              )
                return;
              run({
                action,
                info,
                refs,
                id: job.id,
                draft: draft.id,
                version: job.revision,
              });
            }}
          >
            {action}
          </button>
        ))}
      </div>
    </details>
  );
}
