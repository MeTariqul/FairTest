-- Admin invitations table
create table if not exists public.admin_invitations (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  token text not null unique,
  invited_by uuid not null references auth.users(id) on delete cascade,
  invited_by_name text not null,
  expires_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'expired', 'revoked')),
  accepted_at timestamptz,
  accepted_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists admin_invitations_token_idx on public.admin_invitations (token);
create index if not exists admin_invitations_email_idx on public.admin_invitations (email);
create index if not exists admin_invitations_status_idx on public.admin_invitations (status);
create index if not exists admin_invitations_invited_by_idx on public.admin_invitations (invited_by);

-- RLS policies for admin_invitations
alter table public.admin_invitations enable row level security;

-- Only admins can view invitations
DROP POLICY IF EXISTS "admins_can_view_invitations" ON public.admin_invitations;
create policy "admins_can_view_invitations" on public.admin_invitations
  for select using (
    exists (
      select 1 from public.profiles where id = auth.uid() and role = 'admin'
    )
  );

-- Only admins can create invitations
DROP POLICY IF EXISTS "admins_can_create_invitations" ON public.admin_invitations;
create policy "admins_can_create_invitations" on public.admin_invitations
  for insert with check (
    exists (
      select 1 from public.profiles where id = auth.uid() and role = 'admin'
    )
  );

-- Only admins can update invitations
DROP POLICY IF EXISTS "admins_can_update_invitations" ON public.admin_invitations;
create policy "admins_can_update_invitations" on public.admin_invitations
  for update using (
    exists (
      select 1 from public.profiles where id = auth.uid() and role = 'admin'
    )
  );

-- Public can read invitation by token (for accepting)
DROP POLICY IF EXISTS "public_can_read_invitation_by_token" ON public.admin_invitations;
create policy "public_can_read_invitation_by_token" on public.admin_invitations
  for select using (
    token = current_setting('request.jwt.claims', true)::jsonb->>'invite_token'
  );