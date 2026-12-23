"use client";

import { useEffect, useState } from "react";
import { getStoredSession, getSupabaseConfig } from "../../auth";
import { getProfile } from "../../supabaseData";

type WhatsAppMessage = { id: string; message_id: string; sender_phone: string; message_timestamp?: string; message_type: string; text_body?: string; image_id?: string; document_id?: string; media_filename?: string; media_mime_type?: string; is_authorized_sender: boolean; processing_status: string; created_at: string };
type IntegrationStatus = { configured: boolean; missing: string[]; latestReceivedAt: string | null; total: number; queued: number; ignored: number };

async function loadMessages() {
  const session = getStoredSession();
  if (!session) throw new Error("Admin session is missing.");
  const { url, key } = getSupabaseConfig();
  const response = await fetch(`${url}/rest/v1/whatsapp_messages?select=id,message_id,sender_phone,message_timestamp,message_type,text_body,image_id,document_id,media_filename,media_mime_type,is_authorized_sender,processing_status,created_at&order=created_at.desc&limit=100`, { headers: { apikey: key, Authorization: `Bearer ${session.access_token}` }, cache: "no-store" });
  const data = await response.json().catch(() => []);
  if (!response.ok) throw new Error(data?.message || "Could not load WhatsApp messages. Run supabase/whatsapp-messages.sql first.");
  return data as WhatsAppMessage[];
}

export default function WhatsAppIntegrationPage() {
  const [messages, setMessages] = useState<WhatsAppMessage[]>([]);
  const [status, setStatus] = useState<IntegrationStatus | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { const session = getStoredSession(); if (!session) { window.location.replace("/"); return; } getProfile(session).then((profile) => { if (!profile || profile.role.toLowerCase() !== "admin") { window.location.replace("/dashboard"); return; } return Promise.all([loadMessages(), fetch(`/api/admin/whatsapp/status`, { headers: { Authorization: `Bearer ${session.access_token}` } }).then((response) => response.json())]); }).then((result) => { if (result) { setMessages(result[0]); setStatus(result[1]); } }).catch((err) => setError(err instanceof Error ? err.message : "Could not load WhatsApp integration.")); }, []);
  const queued = messages.filter((item) => item.processing_status === "queued").length;
  const connectionLabel = !status ? "Checking..." : status.configured ? "Configured" : "Incomplete";
  return <main className="adminDashboardPage"><div className="container adminDashboardContainer">
    <section className="adminHero"><div><span className="eyebrow">ADMIN CONTROL CENTER</span><h1>WhatsApp Integration</h1><p>Incoming WhatsApp Cloud API messages. Product publishing is disabled in Phase 1.</p></div><div className="adminHeroActions"><a className="adminBackupButton" href="/admin">← Admin Dashboard</a><div className="adminHeroBadge">Webhook intake only</div></div></section>
    <section className="adminStats"><div><span>Webhook configuration</span><strong>{connectionLabel}</strong></div><div><span>Latest received</span><strong>{status?.latestReceivedAt ? new Date(status.latestReceivedAt).toLocaleString("en-PK") : "None"}</strong></div><div><span>Received messages</span><strong>{status?.total ?? messages.length}</strong></div><div><span>Processing</span><strong>{status?.queued ?? queued} queued</strong></div></section>
    {status && !status.configured && <div className="formError adminMessage">Netlify environment variables are incomplete: {status.missing.join(", ")}</div>}
    {error && <div className="formError adminMessage">{error}</div>}
    <section className="adminPanel"><div className="adminPanelHead"><div><h2>Received WhatsApp Messages</h2><p>Only authorized sender numbers are eligible for subsequent processing.</p></div><button type="button" onClick={() => loadMessages().then(setMessages).catch((err) => setError(err instanceof Error ? err.message : "Could not refresh messages."))}>Refresh</button></div>
      <div className="adminTableWrap"><table className="adminTable"><thead><tr><th>Received</th><th>Sender</th><th>Type</th><th>Content / Media ID</th><th>Authorized</th><th>Status</th></tr></thead><tbody>{messages.map((item) => <tr key={item.id}><td>{new Date(item.created_at).toLocaleString("en-PK")}</td><td>{item.sender_phone}</td><td>{item.message_type}{item.media_mime_type ? <small>{item.media_mime_type}</small> : null}</td><td>{item.text_body || item.image_id || item.document_id || item.media_filename || "—"}</td><td>{item.is_authorized_sender ? "Yes" : "No"}</td><td>{item.processing_status}</td></tr>)}</tbody></table>{!messages.length && !error && <div className="adminEmpty">No WhatsApp messages received yet.</div>}</div>
    </section>
  </div></main>;
}
