-- Run after whatsapp-messages.sql as the project owner.
begin;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('wa-private','wa-private',false,10485760,array['image/jpeg','image/png','application/pdf'])
on conflict(id) do nothing;
do $$ begin
 if not exists(select from storage.buckets where id='wa-private' and public=false)
 then raise exception 'Private bucket required'; end if;
end $$;
-- Existing permissive marketplace storage policies must not grant direct access.
drop policy if exists wa_private_guard on storage.objects;
create policy wa_private_guard on storage.objects as restrictive for all to anon,authenticated
 using(bucket_id <> 'wa-private') with check(bucket_id <> 'wa-private');

alter table public.whatsapp_messages add column if not exists private_media text;
create table if not exists public.wa_jobs(
 id uuid primary key default gen_random_uuid(),
 ticket uuid unique default gen_random_uuid(), -- one-use, never returned to clients
 sources uuid[] not null check(cardinality(sources) between 1 and 8),
 kind text not null check(kind in ('download','analyze')),
 state text not null default 'pending' check(state in ('pending','downloading','analyzing','ready','failed')),
 progress int not null default 0 check(progress between 0 and 100),
 error text,
 drafts jsonb not null default '[]' check(jsonb_typeof(drafts)='array'),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique(kind,sources)
);
alter table public.wa_jobs add column if not exists revision uuid not null default gen_random_uuid();
-- Rotate on every transition even when two writes share the same millisecond.
create or replace function public.wa_revision() returns trigger language plpgsql
security invoker set search_path=pg_catalog as $$
begin
 new.revision=gen_random_uuid();
 new.updated_at=clock_timestamp();
 return new;
end $$;
drop trigger if exists wa_revision on public.wa_jobs;
create trigger wa_revision before update on public.wa_jobs for each row execute function public.wa_revision();
alter table public.wa_jobs enable row level security;
revoke all on public.wa_jobs from public, anon, authenticated;
grant select,insert,update on public.wa_jobs to service_role;
grant select,update on public.whatsapp_messages to service_role;
revoke insert,update,delete on public.whatsapp_messages from anon,authenticated;
create index if not exists wa_jobs_created on public.wa_jobs(created_at desc);

-- Serialize overlapping groups. A stale retry gets a new ticket and revision.
create or replace function public.wa_enqueue(ids uuid[], action text)
returns uuid language plpgsql security invoker set search_path=public,pg_temp as $$
declare token uuid;
begin
 perform pg_advisory_xact_lock(913526811);
 if ids is null or cardinality(ids) not between 1 and 8 or
 (select count(*) from whatsapp_messages where id=any(ids) and is_authorized_sender) <> cardinality(ids)
 then raise exception 'Invalid sources'; end if;
 select array_agg(i order by i) into ids from unnest(ids) as t(i);
 update wa_jobs set state='failed',error='Worker timeout',ticket=null,updated_at=now()
 where sources && ids and state in ('pending','downloading','analyzing') and updated_at < now()-interval '17 minutes';
 if exists(select from wa_jobs where sources && ids and state in ('pending','downloading','analyzing'))
 then return null; end if;
 insert into wa_jobs(kind,sources) values(action,ids)
 on conflict(kind,sources) do update set state='pending',ticket=gen_random_uuid(),progress=0,error=null,updated_at=clock_timestamp()
 where wa_jobs.state='failed'
 returning ticket into token;
 if token is not null then
 update whatsapp_messages set processing_status='processing',processing_error=null where id=any(ids);
 end if;
 return token;
end $$;
revoke all on function public.wa_enqueue(uuid[],text) from public,anon,authenticated;
grant execute on function public.wa_enqueue(uuid[],text) to service_role;

create or replace function public.wa_finish() returns trigger language plpgsql
security invoker set search_path=public,pg_temp as $$
begin
 if new.state in ('failed','ready') and new.state<>old.state then
 update whatsapp_messages set
 processing_status=case when new.state='failed' then 'failed'
 when new.kind='analyze' or processed_at is not null then 'processed' else 'queued' end,
 processing_error=new.error,
 processed_at=case when new.kind='analyze' and new.state='ready' then now() else processed_at end
 where id=any(new.sources);
 end if;
 return new;
end $$;
drop trigger if exists wa_finish on public.wa_jobs;
create trigger wa_finish after update on public.wa_jobs for each row execute function public.wa_finish();
-- Consume the capability atomically via a POST body, never in a URL.
create or replace function public.wa_take(capability uuid, cancel_job boolean)
returns setof public.wa_jobs language sql security invoker set search_path=public,pg_temp as $$
 update public.wa_jobs set ticket=null,
 state=case when cancel_job then 'failed' else 'downloading' end,
 progress=case when cancel_job then 0 else 5 end,
 error=case when cancel_job then 'Worker dispatch failed. Verify origin and Netlify access.' end
 where ticket=capability and state='pending' and updated_at>clock_timestamp()-interval '17 minutes'
 returning *;
$$;
revoke all on function public.wa_take(uuid,boolean) from public,anon,authenticated;
grant execute on function public.wa_take(uuid,boolean) to service_role;
commit;
