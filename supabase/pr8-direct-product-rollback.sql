begin;
set local lock_timeout='3s';
drop trigger wa_direct_product_guard on public.wa_jobs;
drop function public.wa_sync_product_claims();
drop table public.wa_product_claims;
commit;
