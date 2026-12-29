# WhatsApp intake to private drafts

Review before merging. No webhook or marketplace writes are added. Approval updates only a private draft. Downloads and analysis start from explicit admin actions. No automatic billing on receipt, previews or refresh.

## Install in an isolated staging project first

1. Use a separate Supabase project with the existing profiles and WhatsApp intake schema. Verify that users cannot grant themselves the admin role. In SQL Editor paste the **contents** of supabase/whatsapp-phase2.sql and run as the database owner. Reserve the new wa-private bucket exclusively for this feature. Do not reuse any previously populated bucket. The migration creates the private bucket with a 10 MiB limit, denies direct browser access, installs the job table, a service-only queue function and status trigger, and adds a nullable private_media pointer. Keep existing RLS enabled.
2. Configure Netlify server runtime variables OPENAI_API_KEY (secret, dedicated project with spending alerts), WA_PREVIEW_SECRET (independent cryptographically random 32-byte secret encoded as hex for signing admin links) and WA_WORKER_ORIGIN (see environment isolation below). Preserve WHATSAPP_ACCESS_TOKEN with media read permission, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_BUSINESS_ACCOUNT_ID, WHATSAPP_ALLOWED_SENDERS (comma separated international digits), WHATSAPP_VERIFY_TOKEN, META_APP_SECRET, SUPABASE_SERVICE_ROLE_KEY, NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY. Set server secrets in function scope where available. Never use production keys or worker origin in previews. No Meta configuration changes.
3. Deploy after review. Verify Netlify discovers wa-worker-background and its HTTPS POST endpoint returns 202 without redirection. Only a one-use random job ticket can claim work via wa_take. Tickets expire after 17 minutes. A dispatch error cancels pending work only. A 202 only confirms dispatch. Confirm actual completion via the dashboard and SQL. Keep tickets, signed URLs and credentials out of logs. If background functions are unavailable do not switch to inline webhook processing.
4. In /admin/whatsapp refresh, check authorization and select the JPEG and PDF individually for Download. Verify the thumbnails, full image and PDF. Use Open original if the browser blocks inline PDFs. Preview URLs require the same admin bearer session and expire after five minutes. Access and sender eligibility are rechecked per 2 MiB range. Previously downloaded bytes cannot be revoked. Original filenames where supplied, captions, source IDs and timestamps remain in whatsapp_messages. Object keys use media IDs and validated extensions.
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


## Environment isolation and release gates

- Production only after approval. Set WA_WORKER_ORIGIN to https://www.medicalequipes.com. For PR 8 only, set the preview value to https://deploy-preview-8--cheerful-gecko-6b7ca8.netlify.app with a different signing key and isolated staging credentials. Other previews are intentionally denied by the Phase 2 worker. Do not configure a shared fallback. Set neither origin nor server credentials for other contexts. Redeploy after changes.
- The exact origin must match the inbound admin request and worker request. Netlify CONTEXT and preview DEPLOY_PRIME_URL are also checked when available. Requests made via aliases, localhost or immutable deploy URLs fail closed. Always open the canonical dashboard. Keep production Supabase service credentials out of previews. Preview protection may return a login challenge to server-to-server dispatch. Keep protection enabled. If blocked, use an approved staging deployment with independent test data and authenticated Netlify access before declaring readiness.
- Check Netlify deploy log for bundling wa-worker-background and deploy summary for deployed functions. Use the isolated test below. The production server path still requires HTTP 202 from Netlify. Do not log headers or request bodies. Check admin preview before expiry, then replay that URL after five minutes expecting 403. Test anonymous, signed-in non-admin, and other sessions separately. No production migration or paid AI needed for this smoke check.
- Every job write rotates a database revision. A stale decision returns 409. Paid retries require explicit confirmation and can incur an additional charge if an earlier request completed upstream. No automatic AI retries.
- Run `node --test tests/whatsapp*.mjs` on Node 24. For isolated two-connection tests run `node tests/wa-postgres.cjs` as a non-root user with initdb, postgres and pg_ctl on PATH and the pg package installed in a temporary directory referenced by NODE_PATH. The test creates a disposable local PostgreSQL cluster with stub storage and auth tables. It never uses a Supabase URL. These tests do not certify hosted Storage, actual Netlify dispatch, or OpenAI output quality.


## PR 8 protected preview smoke test

Never deploy with shared production credentials. Preserve production and isolate every secret from previews and non-production contexts first. Use a branch-specific value for feat/whatsapp-private-drafts only. A Netlify branch override can also reach branch deploys and permalinks. Restrict branch writers and use disposable staging credentials. The application only accepts the exact PR 8 preview origin for staging work.

- NEXT_PUBLIC_SUPABASE_URL = https://zxnyugtvsnznhybunrwe.supabase.co
- NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = staging publishable key
- WA_STAGING_DB_SECRET = staging Supabase secret key, Functions only where available
- WA_WORKER_ORIGIN = https://deploy-preview-8--cheerful-gecko-6b7ca8.netlify.app
- WHATSAPP_ALLOWED_SENDERS = <authorized synthetic sender from the staging bootstrap>
- Keep SUPABASE_SERVICE_ROLE_KEY, production secrets, WhatsApp tokens and OPENAI_API_KEY out of this test. The Phase 1 webhook status is expected to be incomplete.

Sign into the protected preview, then the staging admin account. Select only staging.synthetic.001 (synthetic pump) and click Download media only. The admin route returns 200 with a dispatch identifier and a 90-second HttpOnly worker-path cookie. The browser makes a same-origin POST so Netlify can check its existing login. Confirm the worker response is 202 and the logs contain wa_worker_claimed and wa_worker_finished with the same job ID. Check the database:

~~~sql
select id,kind,state,progress from public.wa_jobs
where sources=array[(select id from public.whatsapp_messages where message_id='staging.synthetic.001')]
order by created_at desc;
~~~

Expect download / ready / 100. No file for text. A login error or interrupted dispatch may leave a pending job. Refresh first. Retry is possible after 17 minutes. Do not share cookies, headers or raw network exports.

Only after that passes add a separate WA_PREVIEW_SECRET (32 random bytes encoded as hex), WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_ACCESS_TOKEN for a test-only Meta account. Use fresh test media IDs and synthetic messages without customer data. Check private object counts before, after and on repeating each download. Verify signed access as admin, viewer and anonymous. No paid analysis on staging.
