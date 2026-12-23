# WhatsApp intake to private drafts

Review before merging. No webhook or marketplace writes are added. Approval updates only a private draft. Downloads and analysis start from explicit admin actions. No automatic billing on receipt, previews or refresh.

## Install in an isolated staging project first

1. Use a separate Supabase project with the existing profiles and WhatsApp intake schema. Verify that users cannot grant themselves the admin role. In SQL Editor paste the **contents** of supabase/whatsapp-phase2.sql and run as the database owner. Reserve the new wa-private bucket exclusively for this feature. Do not reuse any previously populated bucket. The migration creates the private bucket with a 10 MiB limit, denies direct browser access, installs the job table, a service-only queue function and status trigger, and adds a nullable private_media pointer. Keep existing RLS enabled.
2. Configure Netlify server runtime variables OPENAI_API_KEY (secret, dedicated project with spending alerts) and WA_WORKER_ORIGIN (exact HTTPS canonical origin of this deployment without a path, production https://www.medicalequipes.com if that host serves the function without redirect). Preserve WHATSAPP_ACCESS_TOKEN with media read permission, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_BUSINESS_ACCOUNT_ID, WHATSAPP_ALLOWED_SENDERS (comma separated international digits), WHATSAPP_VERIFY_TOKEN, META_APP_SECRET, SUPABASE_SERVICE_ROLE_KEY, NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY. Set server secrets in function scope where available. Never use production keys or worker origin in previews. No Meta configuration changes.
3. Deploy after review. Verify Netlify discovers wa-worker-background and its HTTPS POST endpoint returns 202 without redirection. Only a one-use random job ticket can claim work. A 202 only confirms dispatch. Confirm actual completion via the dashboard and SQL. Keep tickets, signed URLs and credentials out of logs. If background functions are unavailable do not switch to inline webhook processing.
4. In /admin/whatsapp refresh, check authorization and select the JPEG and PDF individually for Download. Verify the thumbnails, full image and PDF. Use Open original if the browser blocks inline PDFs. Links expire after five minutes. Original filenames where supplied, captions, source IDs and timestamps remain in whatsapp_messages. Object keys use media IDs and validated extensions.
5. Check for patient data and other sensitive content before any AI request. Only submit authorized, appropriate product material. Choose Analyze with AI and confirm. Select related messages together, up to eight. For unrelated products use separate groups. Verify seller evidence, numbers, uncertain fields, source attachments, units and price against the original. Use Save, Reject or Approve. Delete removes only that draft. Source files and messages remain. Set an appropriate private data retention policy.
6. Confirm the exact counts and recent states in SQL Editor without dumping source content or secrets.

~~~sql
select public, file_size_limit, allowed_mime_types from storage.buckets where id='wa-private';
select count(*) as media_objects from storage.objects where bucket_id='wa-private';
select message_type,processing_status,count(*),count(private_media) as downloaded
from public.whatsapp_messages group by 1,2;
select kind,state,progress,jsonb_array_length(drafts) as drafts,updated_at
from public.wa_jobs order by updated_at desc limit 15;
select count(*)-count(distinct message_id) as duplicates from public.whatsapp_messages;
select has_table_privilege('anon','public.whatsapp_messages','SELECT') as anon_messages,
has_table_privilege('authenticated','public.wa_jobs','SELECT') as client_jobs;
~~~

Expect a private bucket, zero duplicate messages and both privileges false. Confirm a non-admin cannot access the work API or read private objects. Test one-use replay in staging only. Do not forward real customer messages or publish listings.

## Scope and recovery

- Run node --test tests/whatsapp*.mjs with Node 24, npm run build and npx tsc --noEmit. Tests stub provider traffic. They do not verify real OCR or live credentials.
- Only authorized-at-intake and currently allowlisted messages may be processed. Job groups retain original references. A successful group cannot be run twice with the same action, even after deleting the drafts. New groups can reuse cached media. Overlapping pending jobs are blocked. Retry failed analysis manually and check provider usage first because a timeout after acceptance can still incur charges. A stalled job can be retried after 17 minutes. Progress is stage-based. The dashboard shows the latest 100 rows and 100 jobs.
- JPEG and PNG up to 5 MiB each, PDF up to 10 MiB, group up to 20 MiB. Files undergo MIME, marker, size and WhatsApp SHA-256 checks. This is not antivirus or full document parsing. Only lookaside.fbsbx.com over HTTPS is accepted. Expired download URLs are refreshed automatically. Expired media IDs require a resend. Embedded brochure photos remain in the original PDF. AI responses may omit products or misread labels. Large or encrypted documents may need smaller unrestricted copies. No tools or external link fetching by the model. Responses use store=false, which does not guarantee zero provider retention.
- GPT-5 mini estimate at $0.25/M input and $2/M output including reasoning. 10,000 input and 2,000 output tokens cost $0.0065. 50,000 input and 5,000 output cost $0.0225. Image and PDF token usage varies. Confirm provider pricing and usage before bulk testing. Storage and hosting excluded.
- To pause new jobs remove WA_WORKER_ORIGIN and redeploy. Keep private storage and RLS. Do not drop source data. A code rollback can retain the additive tables and bucket.
