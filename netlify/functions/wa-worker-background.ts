import { work, uuid } from "../../lib/wa";

// Opaque, one-use capability issued by the admin endpoint. No inputs from
// this request except the ticket may select data or start a paid operation.
export default async function handler(request: Request) {
  if (request.method !== "POST") return;
  const ticket = request.headers.get("x-wa-ticket") || "";
  if (!uuid.test(ticket)) return;
  try {
    await work(ticket);
  } catch {
    console.error("wa_worker_database_unavailable");
  }
}
