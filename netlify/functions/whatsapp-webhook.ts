// Netlify function entry point. The Next.js App Router route is the canonical
// implementation so the same webhook works with the existing Next deployment.
export { GET, POST } from "../../app/api/whatsapp-webhook/route";
