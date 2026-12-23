-- VilFresh Face Recognition Attendance System
-- PostgreSQL Schema for Supabase

-- Enable UUID generation
create extension if not exists "pgcrypto";

-- 1. Employees table (stores profile + 128-d face recognition vectors)
create table if not exists public.employees (
  id uuid primary key default gen_random_uuid(),
  employee_code text not null unique,
  full_name text not null,
  email text,
  phone text,
  department text not null default 'Operations',
  hub_location text not null default 'Coimbatore Central',
  shift_start time not null default '06:00:00',
  photo_url text,
  face_descriptors jsonb not null default '[]'::jsonb,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

-- 2. Attendance Logs table (stores daily check-in and check-out)
create table if not exists public.attendance_logs (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  attendance_date date not null default current_date,
  check_in_at timestamptz not null default now(),
  check_out_at timestamptz,
  status text not null default 'present' check (status in ('present', 'late', 'half_day')),
  confidence_score real,
  hub_location text,
  entry_method text not null default 'face_kiosk' check (entry_method in ('face_kiosk', 'manual_admin')),
  created_at timestamptz not null default now(),
  unique (employee_id, attendance_date)
);

-- Helpful indexes for fast online logbook queries
create index if not exists idx_attendance_logs_date on public.attendance_logs (attendance_date desc);
create index if not exists idx_attendance_logs_employee on public.attendance_logs (employee_id);
create index if not exists idx_employees_active on public.employees (is_active);

-- Row Level Security (RLS)
alter table public.employees enable row level security;
alter table public.attendance_logs enable row level security;

-- Starter policies for development (we will tighten these with Supabase Auth in Phase 4)
drop policy if exists "Allow read employees" on public.employees;
create policy "Allow read employees" on public.employees for select using (true);

drop policy if exists "Allow insert employees" on public.employees;
create policy "Allow insert employees" on public.employees for insert with check (true);

drop policy if exists "Allow update employees" on public.employees;
create policy "Allow update employees" on public.employees for update using (true);

drop policy if exists "Allow read attendance_logs" on public.attendance_logs;
create policy "Allow read attendance_logs" on public.attendance_logs for select using (true);

drop policy if exists "Allow insert attendance_logs" on public.attendance_logs;
create policy "Allow insert attendance_logs" on public.attendance_logs for insert with check (true);

drop policy if exists "Allow update attendance_logs" on public.attendance_logs;
create policy "Allow update attendance_logs" on public.attendance_logs for update using (true);
