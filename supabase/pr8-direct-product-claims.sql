-- Direct WhatsApp only. Approved for staging. Apply once in one transaction.
begin;
set local lock_timeout='3s';
lock table public.wa_jobs in share row exclusive mode;
create table public.wa_product_claims (
  product_key text primary key check(product_key ~ '^[0-9a-f]{64}$'),
  job_id uuid not null references public.wa_jobs(id) on delete cascade,
  draft_id uuid not null,
  unique(job_id,draft_id)
);
alter table public.wa_product_claims enable row level security;
revoke all on public.wa_product_claims from public, anon, authenticated, service_role;
-- Missing keys or collisions abort the migration. Never discard a prior approval.
insert into public.wa_product_claims(product_key,job_id,draft_id)
 select d->>'productKey',j.id,(d->>'id')::uuid
 from public.wa_jobs j cross join lateral jsonb_array_elements(j.drafts) d
 where d->>'status'='approved' order by 1;
create function public.wa_sync_product_claims() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
begin
  delete from public.wa_product_claims where job_id=new.id;
  insert into public.wa_product_claims(product_key,job_id,draft_id)
    select d->>'productKey',new.id,(d->>'id')::uuid
    from jsonb_array_elements(new.drafts) d where d->>'status'='approved' order by 1;
  return new;
end $$;
revoke all on function public.wa_sync_product_claims() from public,anon,authenticated,service_role;
create trigger wa_direct_product_guard after insert or update of drafts on public.wa_jobs
 for each row execute function public.wa_sync_product_claims();
commit;
