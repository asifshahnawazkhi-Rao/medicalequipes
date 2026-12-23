create table if not exists public.whatsapp_messages (
  id uuid primary key default gen_random_uuid(),
  message_id text not null unique,
  sender_phone text not null,
  message_timestamp timestamptz,
  message_type text not null,
  text_body text,
  image_id text,
  document_id text,
  media_filename text,
  media_mime_type text,
  is_authorized_sender boolean not null default false,
  processing_status text not null default 'queued' check (processing_status in ('queued','processing','processed','ignored_unauthorized','failed')),
  processing_error text,
  raw_event jsonb not null,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);

create index if not exists whatsapp_messages_created_idx on public.whatsapp_messages (created_at desc);
create index if not exists whatsapp_messages_status_idx on public.whatsapp_messages (processing_status, created_at desc);

alter table public.whatsapp_messages enable row level security;
drop policy if exists "Admins can view WhatsApp messages" on public.whatsapp_messages;
create policy "Admins can view WhatsApp messages" on public.whatsapp_messages
for select to authenticated using (exists (select 1 from public.profiles where profiles.id = auth.uid() and lower(profiles.role::text) = 'admin'));

revoke all on public.whatsapp_messages from anon;
