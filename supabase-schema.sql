-- Rikkei LMS AI Desktop (by 27NETTEAMxBI) — Supabase SQL Schema
-- Dán toàn bộ đoạn SQL này vào Supabase Dashboard -> SQL Editor -> Run (chỉ chạy 1 lần).

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null default '',
  full_name text not null default '',
  role text not null default 'user',
  notes text not null default '',
  last_login_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.login_logs (
  id bigint generated always as identity primary key,
  user_id uuid references auth.users(id) on delete set null,
  email text not null default '',
  action text not null check (action in ('REGISTER', 'LOGIN', 'LOGOUT')),
  machine_name text not null default '',
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.login_logs enable row level security;

drop policy if exists "Users read own profile" on public.profiles;
create policy "Users read own profile"
  on public.profiles for select
  using (auth.uid() = id);

drop policy if exists "Users upsert own profile" on public.profiles;
create policy "Users upsert own profile"
  on public.profiles for insert
  with check (auth.uid() = id);

drop policy if exists "Users update own profile" on public.profiles;
create policy "Users update own profile"
  on public.profiles for update
  using (auth.uid() = id);

drop policy if exists "Users insert own login logs" on public.login_logs;
create policy "Users insert own login logs"
  on public.login_logs for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users read own login logs" on public.login_logs;
create policy "Users read own login logs"
  on public.login_logs for select
  using (auth.uid() = user_id);
