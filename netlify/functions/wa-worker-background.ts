import { work, uuid, workerOrigin, stagingRequest } from "../../lib/wa";

// Opaque, one-use capability issued by the admin endpoint. No inputs from
// this request except the ticket may select data or start a paid operation.
export default async function handler(request: Request) {
  if (request.method !== "POST") return;
  try {
    const origin = workerOrigin(request.url);
    let ticket = request.headers.get("x-wa-ticket") || "";
    if (stagingRequest(request.url)) {
      const dispatch = request.headers.get("x-wa-dispatch") || "";
      if (!uuid.test(dispatch) || request.headers.get("origin") !== origin)
        return;
      const prefix = "__Secure-wa-" + dispatch + "=";
      ticket =
        (request.headers.get("cookie") || "")
          .split(";")
          .map((value) => value.trim())
          .find((value) => value.startsWith(prefix))
          ?.slice(prefix.length) || "";
    }
    if (!uuid.test(ticket)) return;
    await work(ticket);
  } catch {
    console.error("wa_worker_configuration_or_database_error");
  }
}
