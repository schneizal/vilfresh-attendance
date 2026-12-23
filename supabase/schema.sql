-- VilFresh Face Recognition Attendance System
-- Complete Production PostgreSQL Schema for Supabase
-- Includes: Employees, Attendance Logs, Remote Exceptions, Leaves & Holidays,
-- App Settings (Late Grace), RBAC Profiles, Account Invites, Kiosk Pairing & Devices,
-- Audit Logs, Notification Logs, Push Subscriptions, Triggers, RPCs, and RLS Policies.

create extension if not exists "pgcrypto";

-- ============================================================================
-- 1. Core Tables
-- ============================================================================

create table if not exists public.employees (
  id uuid primary key default gen_random_uuid(),
  employee_code text not null unique,
  full_name text not null,
  email text,
  phone text,
  department text not null default 'Operations',
  hub_location text not null default 'Coimbatore Central',
  shift_start time not null default '06:00:00',
  shift_end time not null default '14:00:00',
  working_days text[] not null default array['Mon','Tue','Wed','Thu','Fri','Sat'],
  late_alert_exempt boolean not null default false,
  photo_url text,
  face_descriptors jsonb not null default '[]'::jsonb,
  auth_user_id uuid references auth.users(id),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text not null,
  role text not null default 'employee' check (role in ('owner', 'admin', 'employee')),
  approval_status text not null default 'approved' check (approval_status in ('pending', 'approved', 'rejected')),
  requested_phone text,
  requested_department text,
  requested_hub text,
  employee_id uuid references public.employees(id),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create unique index if not exists idx_one_active_owner
  on public.profiles (role)
  where role = 'owner' and is_active = true;

create table if not exists public.account_invites (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  full_name text not null,
  role text not null default 'employee' check (role in ('admin', 'employee')),
  employee_id uuid references public.employees(id),
  invited_by uuid references auth.users(id),
  accepted_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.attendance_logs (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  attendance_date date not null default current_date,
  check_in_at timestamptz not null default now(),
  check_out_at timestamptz,
  status text not null default 'present' check (status in ('present', 'late', 'half_day')),
  late_minutes integer not null default 0,
  confidence_score real,
  hub_location text,
  latitude double precision,
  longitude double precision,
  location_accuracy_m real,
  location_label text,
  entry_method text not null default 'face_kiosk' check (entry_method in ('face_kiosk', 'manual_admin')),
  notes text,
  created_at timestamptz not null default now(),
  unique (employee_id, attendance_date)
);

create table if not exists public.exception_attendance_logs (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  attendance_date date not null default current_date,
  check_in_at timestamptz not null default now(),
  check_out_at timestamptz,
  status text not null default 'present' check (status in ('present', 'late', 'half_day')),
  late_minutes integer not null default 0,
  confidence_score real,
  latitude double precision not null,
  longitude double precision not null,
  location_accuracy_m real,
  location_label text,
  reason text,
  approval_status text not null default 'pending' check (approval_status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  unique (employee_id, attendance_date)
);

create table if not exists public.attendance_leaves (
  id uuid primary key default gen_random_uuid(),
  leave_date date not null,
  scope text not null check (scope in ('employee', 'company')),
  employee_id uuid references public.employees(id) on delete cascade,
  leave_type text not null check (leave_type in ('paid_leave', 'sick_leave', 'unpaid_leave', 'holiday')),
  note text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  constraint leave_scope_employee_chk check (
    (scope = 'company' and employee_id is null and leave_type = 'holiday')
    or (scope = 'employee' and employee_id is not null)
  )
);

create table if not exists public.app_settings (
  id smallint primary key default 1 check (id = 1),
  late_grace_minutes integer not null default 15 check (late_grace_minutes in (-1, 0, 5, 10, 15, 30)),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id)
);

insert into public.app_settings (id, late_grace_minutes)
values (1, 15)
on conflict (id) do nothing;

create table if not exists public.notification_logs (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid references public.employees(id) on delete cascade,
  channel text not null default 'push' check (channel in ('in_app', 'push', 'email', 'sms', 'whatsapp')),
  recipient text not null,
  event_type text not null check (event_type in ('check_in', 'check_out', 'late_alert', 'daily_summary')),
  message text not null,
  status text not null default 'sent' check (status in ('queued', 'sent', 'failed')),
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_role text not null,
  profile_id uuid references auth.users(id) on delete cascade,
  employee_id uuid references public.employees(id) on delete set null,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.kiosk_pairing_codes (
  id uuid primary key default gen_random_uuid(),
  code text not null,
  hub_name text not null,
  exit_pin text not null default '1234',
  created_by uuid references auth.users(id),
  expires_at timestamptz not null,
  used_at timestamptz,
  failed_attempts integer not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.kiosk_devices (
  id uuid primary key default gen_random_uuid(),
  hub_name text not null,
  device_token text not null unique,
  exit_pin text not null default '1234',
  is_active boolean not null default true,
  paired_by uuid references auth.users(id),
  paired_at timestamptz not null default now(),
  last_seen_at timestamptz
);

create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references auth.users(id),
  actor_email text,
  action text not null,
  target_label text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- ============================================================================
-- 2. Indexes
-- ============================================================================

create index if not exists idx_employees_active on public.employees (is_active);
create index if not exists idx_attendance_logs_date on public.attendance_logs (attendance_date desc);
create index if not exists idx_attendance_logs_employee on public.attendance_logs (employee_id);
create index if not exists idx_exception_logs_date on public.exception_attendance_logs (attendance_date desc);
create index if not exists idx_exception_logs_employee on public.exception_attendance_logs (employee_id);
create unique index if not exists idx_attendance_leaves_emp_date on public.attendance_leaves (employee_id, leave_date) where scope = 'employee';
create unique index if not exists idx_attendance_leaves_company_date on public.attendance_leaves (leave_date) where scope = 'company';
create index if not exists idx_attendance_leaves_date on public.attendance_leaves (leave_date desc);

-- ============================================================================
-- 3. Helper Functions & Auto-Link Trigger
-- ============================================================================

create or replace function public.has_owner_account()
returns boolean
language sql
stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles where role = 'owner' and is_active = true
  );
$$;

create or replace function public.get_my_role()
returns text
language sql
stable security definer
set search_path = ''
as $$
  select role from public.profiles where id = auth.uid() and is_active = true limit 1;
$$;

create or replace function public.get_my_employee_id()
returns uuid
language sql
stable security definer
set search_path = ''
as $$
  select coalesce(
    (select employee_id from public.profiles where id = auth.uid() and is_active = true limit 1),
    (select id from public.employees where auth_user_id = auth.uid() and is_active = true limit 1),
    (select id from public.employees where lower(email) = lower((select email from auth.users where id = auth.uid())) and is_active = true limit 1)
  );
$$;

create or replace function public.sync_employee_profile_link()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile_id uuid;
begin
  if new.is_active = true and nullif(trim(coalesce(new.email, '')), '') is not null then
    select id into v_profile_id
    from public.profiles
    where lower(email) = lower(trim(new.email))
      and is_active = true
    limit 1;

    if v_profile_id is not null then
      update public.profiles
      set employee_id = new.id
      where id = v_profile_id
        and (employee_id is null or employee_id = new.id);

      if new.auth_user_id is distinct from v_profile_id then
        update public.employees
        set auth_user_id = v_profile_id
        where id = new.id;
      end if;

      update public.push_subscriptions
      set employee_id = new.id
      where profile_id = v_profile_id
        and employee_id is null;
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.sync_employee_profile_link() from public, anon, authenticated;

drop trigger if exists trg_sync_employee_profile_link on public.employees;
create trigger trg_sync_employee_profile_link
after insert or update of email, is_active on public.employees
for each row
execute function public.sync_employee_profile_link();

-- ============================================================================
-- 4. RBAC & Account RPCs
-- ============================================================================

create or replace function public.bootstrap_owner_profile(p_full_name text)
returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_profile public.profiles;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  if exists (select 1 from public.profiles where role = 'owner' and is_active = true) then
    raise exception 'Owner account already exists';
  end if;

  select email into v_email from auth.users where id = v_uid;

  insert into public.profiles (id, email, full_name, role, is_active)
  values (v_uid, lower(v_email), coalesce(nullif(trim(p_full_name), ''), split_part(v_email, '@', 1)), 'owner', true)
  on conflict (id) do update
    set role = 'owner',
        full_name = excluded.full_name,
        is_active = true
  returning * into v_profile;

  insert into public.audit_logs (actor_id, actor_email, action, target_label, details)
  values (v_uid, lower(v_email), 'owner_setup', lower(v_email), jsonb_build_object('role', 'owner'));

  return v_profile;
end;
$$;

create or replace function public.claim_invited_profile()
returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_meta jsonb;
  v_existing public.profiles;
  v_invite public.account_invites;
  v_emp_id uuid;
  v_profile public.profiles;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  select * into v_existing from public.profiles where id = v_uid;
  if found then
    return v_existing;
  end if;

  select lower(email), coalesce(raw_user_meta_data, '{}'::jsonb)
    into v_email, v_meta
  from auth.users where id = v_uid;

  select * into v_invite
  from public.account_invites
  where lower(email) = v_email
  limit 1;

  if found then
    insert into public.profiles (id, email, full_name, role, employee_id, is_active, approval_status)
    values (v_uid, v_email, v_invite.full_name, v_invite.role, v_invite.employee_id, true, 'approved')
    returning * into v_profile;

    update public.account_invites set accepted_at = now() where id = v_invite.id;
    if v_invite.employee_id is not null then
      update public.employees set auth_user_id = v_uid where id = v_invite.employee_id;
    end if;

    return v_profile;
  end if;

  select id into v_emp_id
  from public.employees
  where lower(email) = v_email and is_active = true
  limit 1;

  if v_emp_id is not null then
    insert into public.profiles (id, email, full_name, role, employee_id, is_active, approval_status)
    select v_uid, v_email, full_name, 'employee', id, true, 'approved'
    from public.employees where id = v_emp_id
    returning * into v_profile;

    update public.employees set auth_user_id = v_uid where id = v_emp_id;
    return v_profile;
  end if;

  insert into public.profiles (
    id, email, full_name, role, is_active, approval_status,
    requested_phone, requested_department, requested_hub
  )
  values (
    v_uid,
    v_email,
    coalesce(nullif(trim(v_meta->>'full_name'), ''), split_part(v_email, '@', 1)),
    'employee',
    false,
    'pending',
    nullif(trim(v_meta->>'phone'), ''),
    nullif(trim(v_meta->>'department'), ''),
    nullif(trim(v_meta->>'hub'), '')
  )
  returning * into v_profile;

  return v_profile;
end;
$$;

create or replace function public.submit_account_for_approval(
  p_full_name text,
  p_phone text default null,
  p_department text default null,
  p_hub text default null
)
returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_existing public.profiles;
  v_profile public.profiles;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  select * into v_existing from public.profiles where id = v_uid;
  if found and v_existing.approval_status = 'approved' then
    return v_existing;
  end if;

  select lower(email) into v_email from auth.users where id = v_uid;

  insert into public.profiles (
    id, email, full_name, role, is_active, approval_status,
    requested_phone, requested_department, requested_hub
  )
  values (
    v_uid,
    v_email,
    coalesce(nullif(trim(p_full_name), ''), split_part(v_email, '@', 1)),
    'employee',
    false,
    'pending',
    nullif(trim(p_phone), ''),
    nullif(trim(p_department), ''),
    nullif(trim(p_hub), '')
  )
  on conflict (id) do update
    set full_name = excluded.full_name,
        approval_status = 'pending',
        is_active = false,
        requested_phone = excluded.requested_phone,
        requested_department = excluded.requested_department,
        requested_hub = excluded.requested_hub
  returning * into v_profile;

  return v_profile;
end;
$$;

create or replace function public.staff_review_account_request(
  p_target_profile_id uuid,
  p_decision text,
  p_role text default 'employee'
)
returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_actor_role text := public.get_my_role();
  v_actor_email text;
  v_target public.profiles;
  v_emp_id uuid;
begin
  if v_actor_role not in ('owner', 'admin') then
    raise exception 'Only the Owner or an Administrator can review account requests.';
  end if;

  if p_decision not in ('approve', 'reject') then
    raise exception 'Decision must be approve or reject.';
  end if;

  if p_decision = 'approve' and p_role not in ('admin', 'employee') then
    raise exception 'Role must be admin or employee.';
  end if;

  if p_decision = 'approve' and p_role = 'admin' and v_actor_role <> 'owner' then
    raise exception 'Only the Owner can approve an account as Administrator.';
  end if;

  select email into v_actor_email from public.profiles where id = v_actor;
  select * into v_target from public.profiles where id = p_target_profile_id;
  if not found then
    raise exception 'Account request not found.';
  end if;
  if v_target.role = 'owner' then
    raise exception 'Cannot modify the Owner account.';
  end if;

  if p_decision = 'approve' then
    select id into v_emp_id
    from public.employees
    where lower(email) = lower(v_target.email) and is_active = true
    limit 1;

    update public.profiles
    set approval_status = 'approved',
        is_active = true,
        role = p_role,
        employee_id = coalesce(employee_id, v_emp_id)
    where id = p_target_profile_id
    returning * into v_target;

    if v_emp_id is not null then
      update public.employees set auth_user_id = p_target_profile_id where id = v_emp_id;
    end if;

    insert into public.audit_logs (actor_id, actor_email, action, target_label, details)
    values (
      v_actor, v_actor_email, 'approve_account_request', v_target.email,
      jsonb_build_object('full_name', v_target.full_name, 'role', p_role)
    );
  else
    update public.profiles
    set approval_status = 'rejected',
        is_active = false
    where id = p_target_profile_id
    returning * into v_target;

    insert into public.audit_logs (actor_id, actor_email, action, target_label, details)
    values (
      v_actor, v_actor_email, 'reject_account_request', v_target.email,
      jsonb_build_object('full_name', v_target.full_name)
    );
  end if;

  return v_target;
end;
$$;

create or replace function public.owner_set_user_role(
  p_target_profile_id uuid,
  p_new_role text
)
returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_actor_email text;
  v_target public.profiles;
begin
  if public.get_my_role() <> 'owner' then
    raise exception 'Only the Owner can change user roles.';
  end if;
  if p_new_role not in ('admin', 'employee') then
    raise exception 'Role must be admin or employee.';
  end if;

  select email into v_actor_email from public.profiles where id = v_actor;
  select * into v_target from public.profiles where id = p_target_profile_id;
  if not found then
    raise exception 'Account not found.';
  end if;
  if v_target.role = 'owner' then
    raise exception 'Cannot change the Owner role.';
  end if;

  update public.profiles
  set role = p_new_role
  where id = p_target_profile_id
  returning * into v_target;

  insert into public.audit_logs (actor_id, actor_email, action, target_label, details)
  values (
    v_actor, v_actor_email,
    case when p_new_role = 'admin' then 'promote_admin' else 'demote_admin' end,
    v_target.email,
    jsonb_build_object('new_role', p_new_role, 'full_name', v_target.full_name)
  );

  return v_target;
end;
$$;

create or replace function public.owner_deactivate_account(p_target_profile_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_actor_email text;
  v_target public.profiles;
begin
  if public.get_my_role() <> 'owner' then
    raise exception 'Only the Owner can remove accounts.';
  end if;

  select email into v_actor_email from public.profiles where id = v_actor;
  select * into v_target from public.profiles where id = p_target_profile_id;
  if not found then
    raise exception 'Account not found.';
  end if;
  if v_target.role = 'owner' then
    raise exception 'Cannot deactivate the Owner account.';
  end if;

  update public.profiles set is_active = false where id = p_target_profile_id;

  if v_target.employee_id is not null then
    update public.employees
    set is_active = false, face_descriptors = '[]'::jsonb
    where id = v_target.employee_id;
  end if;

  insert into public.audit_logs (actor_id, actor_email, action, target_label, details)
  values (
    v_actor, v_actor_email, 'deactivate_account', v_target.email,
    jsonb_build_object('full_name', v_target.full_name, 'biometrics_wiped', true, 'logs_preserved', true)
  );
end;
$$;

create or replace function public.owner_reactivate_account(p_target_profile_id uuid)
returns public.profiles
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_actor_email text;
  v_target public.profiles;
begin
  if public.get_my_role() <> 'owner' then
    raise exception 'Only the Owner can reactivate accounts.';
  end if;

  select * into v_target from public.profiles where id = p_target_profile_id;
  if not found then
    raise exception 'Account not found.';
  end if;
  if v_target.role = 'owner' then
    raise exception 'Cannot modify the Owner account.';
  end if;

  update public.profiles
  set is_active = true, approval_status = 'approved'
  where id = p_target_profile_id
  returning * into v_target;

  if v_target.employee_id is not null then
    update public.employees set is_active = true where id = v_target.employee_id;
  end if;

  select email into v_actor_email from public.profiles where id = v_actor;

  insert into public.audit_logs (actor_id, actor_email, action, target_label, details)
  values (
    v_actor, v_actor_email, 'reactivate_account', v_target.email,
    jsonb_build_object('full_name', v_target.full_name, 'role', v_target.role)
  );

  return v_target;
end;
$$;

create or replace function public.owner_update_late_grace(p_minutes integer)
returns public.app_settings
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_actor_email text;
  v_row public.app_settings;
begin
  if public.get_my_role() <> 'owner' then
    raise exception 'Only the Owner can change the late grace period.';
  end if;

  if p_minutes not in (-1, 0, 5, 10, 15, 30) then
    raise exception 'Grace period must be Off (-1), 0, 5, 10, 15, or 30 minutes.';
  end if;

  update public.app_settings
  set late_grace_minutes = p_minutes,
      updated_at = now(),
      updated_by = v_actor
  where id = 1
  returning * into v_row;

  select email into v_actor_email from public.profiles where id = v_actor;

  insert into public.audit_logs (actor_id, actor_email, action, target_label, details)
  values (
    v_actor, v_actor_email, 'update_late_grace',
    case when p_minutes < 0 then 'Off' else p_minutes || ' min' end,
    jsonb_build_object('late_grace_minutes', p_minutes)
  );

  return v_row;
end;
$$;

-- ============================================================================
-- 5. Kiosk Device RPCs (Token-Validated)
-- ============================================================================

create or replace function public.pair_kiosk_with_pin(p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_clean text := trim(p_pin);
  v_code public.kiosk_pairing_codes;
  v_token text;
  v_device public.kiosk_devices;
begin
  select * into v_code
  from public.kiosk_pairing_codes
  where code = v_clean
    and used_at is null
    and expires_at > now()
    and failed_attempts < 5
  limit 1;

  if not found then
    update public.kiosk_pairing_codes
    set failed_attempts = failed_attempts + 1
    where code = v_clean and used_at is null;
    raise exception 'Invalid, expired, or already-used Kiosk PIN.';
  end if;

  v_token := encode(extensions.gen_random_bytes(24), 'hex');

  update public.kiosk_pairing_codes set used_at = now() where id = v_code.id;

  insert into public.kiosk_devices (hub_name, device_token, exit_pin, is_active, paired_by)
  values (v_code.hub_name, v_token, v_code.exit_pin, true, v_code.created_by)
  returning * into v_device;

  insert into public.audit_logs (actor_id, actor_email, action, target_label, details)
  values (v_code.created_by, 'kiosk_device', 'pair_kiosk', v_device.hub_name, jsonb_build_object('device_id', v_device.id));

  return jsonb_build_object(
    'device_id', v_device.id,
    'hub_name', v_device.hub_name,
    'device_token', v_device.device_token
  );
end;
$$;

create or replace function public.verify_kiosk_token(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_device public.kiosk_devices;
begin
  select * into v_device
  from public.kiosk_devices
  where device_token = p_token and is_active = true
  limit 1;

  if not found then
    return jsonb_build_object('valid', false);
  end if;

  update public.kiosk_devices set last_seen_at = now() where id = v_device.id;

  return jsonb_build_object(
    'valid', true,
    'device_id', v_device.id,
    'hub_name', v_device.hub_name
  );
end;
$$;

create or replace function public.verify_kiosk_exit_pin(p_token text, p_exit_pin text)
returns boolean
language sql
stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.kiosk_devices
    where device_token = p_token and exit_pin = trim(p_exit_pin)
  );
$$;

create or replace function public.kiosk_heartbeat(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.kiosk_devices
  set last_seen_at = now()
  where device_token = trim(p_token) and is_active = true;

  return jsonb_build_object('active', found);
end;
$$;

create or replace function public.kiosk_get_active_employees(p_token text)
returns table (
  id uuid,
  employee_code text,
  full_name text,
  department text,
  hub_location text,
  shift_start time,
  shift_end time,
  working_days text[],
  late_alert_exempt boolean,
  face_descriptors jsonb,
  is_active boolean,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_device_id uuid;
begin
  select kd.id into v_device_id
  from public.kiosk_devices kd
  where kd.device_token = trim(p_token) and kd.is_active = true
  limit 1;

  if v_device_id is null then
    raise exception 'Invalid or revoked Kiosk device token.';
  end if;

  update public.kiosk_devices set last_seen_at = now() where id = v_device_id;

  return query
  select
    e.id, e.employee_code, e.full_name, e.department, e.hub_location,
    e.shift_start, e.shift_end, e.working_days, e.late_alert_exempt,
    e.face_descriptors, e.is_active, e.created_at
  from public.employees e
  where e.is_active = true
  order by e.created_at desc;
end;
$$;

create or replace function public.kiosk_record_attendance(
  p_token text,
  p_employee_id uuid,
  p_confidence real,
  p_latitude double precision default null,
  p_longitude double precision default null,
  p_accuracy real default null,
  p_location_label text default null,
  p_recorded_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_device public.kiosk_devices;
  v_emp public.employees;
  v_ts timestamptz := coalesce(p_recorded_at, now());
  v_date date := (v_ts at time zone 'Asia/Kolkata')::date;
  v_existing public.attendance_logs;
  v_scheduled timestamptz;
  v_diff_mins integer;
  v_grace_mins integer;
  v_status text;
  v_late_mins integer := 0;
  v_elapsed_sec numeric;
  v_row public.attendance_logs;
  v_msg text;
begin
  select * into v_device
  from public.kiosk_devices
  where device_token = trim(p_token) and is_active = true
  limit 1;

  if not found then
    raise exception 'Invalid or revoked Kiosk device token.';
  end if;

  update public.kiosk_devices set last_seen_at = now() where id = v_device.id;

  select * into v_emp
  from public.employees
  where id = p_employee_id and is_active = true
  limit 1;

  if not found then
    raise exception 'Active employee not found.';
  end if;

  select coalesce((select late_grace_minutes from public.app_settings where id = 1), 15)
    into v_grace_mins;

  select * into v_existing
  from public.attendance_logs
  where employee_id = v_emp.id and attendance_date = v_date
  limit 1;

  if not found then
    if coalesce(v_emp.late_alert_exempt, false) or v_grace_mins < 0 then
      v_status := 'present';
      v_late_mins := 0;
    else
      v_scheduled := ((v_date::text || ' ' || v_emp.shift_start::text)::timestamp at time zone 'Asia/Kolkata');
      v_diff_mins := floor(extract(epoch from (v_ts - v_scheduled)) / 60);
      if v_diff_mins > v_grace_mins then
        v_status := 'late';
        v_late_mins := v_diff_mins;
      else
        v_status := 'present';
        v_late_mins := 0;
      end if;
    end if;

    insert into public.attendance_logs (
      employee_id, attendance_date, check_in_at, status, late_minutes,
      confidence_score, hub_location, latitude, longitude,
      location_accuracy_m, location_label, entry_method
    )
    values (
      v_emp.id, v_date, v_ts, v_status, v_late_mins,
      round(p_confidence::numeric, 3)::real,
      coalesce(nullif(v_device.hub_name, ''), v_emp.hub_location),
      p_latitude, p_longitude, p_accuracy, p_location_label, 'face_kiosk'
    )
    returning * into v_row;

    if v_status = 'late' then
      v_msg := v_emp.full_name || ' (' || v_emp.employee_code || ') checked in ' || v_late_mins || ' min late at ' ||
               to_char(v_ts at time zone 'Asia/Kolkata', 'HH12:MI AM') ||
               ' (scheduled ' || to_char(v_emp.shift_start, 'HH24:MI') || ').';
      insert into public.notification_logs (employee_id, channel, recipient, event_type, message, status, is_read)
      values (v_emp.id, 'push', coalesce(v_emp.email, v_emp.phone, v_emp.employee_code), 'late_alert', v_msg, 'sent', false);
    end if;

    return jsonb_build_object(
      'action', 'check_in',
      'status', v_status,
      'late_minutes', v_late_mins,
      'message', case
        when v_status = 'late' then 'Checked in ' || v_emp.full_name || ' (' || v_late_mins || ' min late — alert sent)'
        when coalesce(v_emp.late_alert_exempt, false) or v_grace_mins < 0 then 'Checked in ' || v_emp.full_name
        else 'Checked in ' || v_emp.full_name || ' (On Time)' end,
      'log_id', v_row.id
    );
  end if;

  if v_existing.check_out_at is not null then
    return jsonb_build_object(
      'action', 'already_completed',
      'message', v_emp.full_name || ' already completed Check-In & Check-Out today.',
      'log_id', v_existing.id
    );
  end if;

  v_elapsed_sec := extract(epoch from (v_ts - v_existing.check_in_at));
  if v_elapsed_sec < 300 then
    return jsonb_build_object(
      'action', 'cooldown',
      'message', v_emp.full_name || ' already checked in. Check-out unlocks in ~' || ceil((300 - v_elapsed_sec) / 60) || ' min.',
      'log_id', v_existing.id
    );
  end if;

  update public.attendance_logs set check_out_at = v_ts where id = v_existing.id returning * into v_row;

  return jsonb_build_object(
    'action', 'check_out',
    'message', 'Checked out ' || v_emp.full_name || '. Have a great day!',
    'log_id', v_row.id
  );
end;
$$;

-- ============================================================================
-- 6. Secure Web Push Dispatch RPCs
-- ============================================================================

create or replace function public.get_push_targets_for_dispatch(
  p_event_type text,
  p_employee_id uuid default null,
  p_target_endpoint text default null,
  p_kiosk_token text default null
)
returns table (id uuid, endpoint text, p256dh text, auth text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_kiosk_valid boolean := false;
begin
  if v_uid is null and nullif(trim(coalesce(p_kiosk_token, '')), '') is not null then
    select exists (
      select 1 from public.kiosk_devices
      where device_token = trim(p_kiosk_token) and is_active = true
    ) into v_kiosk_valid;
  end if;

  if v_uid is null and not v_kiosk_valid then
    raise exception 'Unauthorized push request.';
  end if;

  if p_event_type = 'test' then
    if v_uid is null then
      raise exception 'Authentication required for test push.';
    end if;
    return query
    select ps.id, ps.endpoint, ps.p256dh, ps.auth
    from public.push_subscriptions ps
    where ps.is_active = true
      and ps.profile_id = v_uid
      and (p_target_endpoint is null or ps.endpoint = p_target_endpoint);
    return;
  end if;

  return query
  select ps.id, ps.endpoint, ps.p256dh, ps.auth
  from public.push_subscriptions ps
  where ps.is_active = true
    and (
      ps.user_role in ('owner', 'admin')
      or (p_event_type = 'late_alert' and p_employee_id is not null and ps.employee_id = p_employee_id)
    );
end;
$$;

create or replace function public.deactivate_expired_push_subscriptions(
  p_ids uuid[],
  p_kiosk_token text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_kiosk_valid boolean := false;
begin
  if v_uid is null and nullif(trim(coalesce(p_kiosk_token, '')), '') is not null then
    select exists (
      select 1 from public.kiosk_devices
      where device_token = trim(p_kiosk_token) and is_active = true
    ) into v_kiosk_valid;
  end if;

  if v_uid is null and not v_kiosk_valid then
    raise exception 'Unauthorized push request.';
  end if;

  if p_ids is not null and array_length(p_ids, 1) > 0 then
    update public.push_subscriptions set is_active = false where id = any(p_ids);
  end if;
end;
$$;

-- ============================================================================
-- 7. Function Execute Grants
-- ============================================================================

revoke all on function public.bootstrap_owner_profile(text) from public, anon;
grant execute on function public.bootstrap_owner_profile(text) to authenticated;

revoke all on function public.claim_invited_profile() from public, anon;
grant execute on function public.claim_invited_profile() to authenticated;

revoke all on function public.submit_account_for_approval(text, text, text, text) from public, anon;
grant execute on function public.submit_account_for_approval(text, text, text, text) to authenticated;

revoke all on function public.staff_review_account_request(uuid, text, text) from public, anon;
grant execute on function public.staff_review_account_request(uuid, text, text) to authenticated;

revoke all on function public.owner_set_user_role(uuid, text) from public, anon;
grant execute on function public.owner_set_user_role(uuid, text) to authenticated;

revoke all on function public.owner_deactivate_account(uuid) from public, anon;
grant execute on function public.owner_deactivate_account(uuid) to authenticated;

revoke all on function public.owner_reactivate_account(uuid) from public, anon;
grant execute on function public.owner_reactivate_account(uuid) to authenticated;

revoke all on function public.owner_update_late_grace(integer) from public, anon;
grant execute on function public.owner_update_late_grace(integer) to authenticated;

revoke all on function public.kiosk_heartbeat(text) from public;
grant execute on function public.kiosk_heartbeat(text) to anon, authenticated;

revoke all on function public.kiosk_get_active_employees(text) from public;
grant execute on function public.kiosk_get_active_employees(text) to anon, authenticated;

revoke all on function public.kiosk_record_attendance(text, uuid, real, double precision, double precision, real, text, timestamptz) from public;
grant execute on function public.kiosk_record_attendance(text, uuid, real, double precision, double precision, real, text, timestamptz) to anon, authenticated;

revoke all on function public.get_push_targets_for_dispatch(text, uuid, text, text) from public;
grant execute on function public.get_push_targets_for_dispatch(text, uuid, text, text) to anon, authenticated;

revoke all on function public.deactivate_expired_push_subscriptions(uuid[], text) from public;
grant execute on function public.deactivate_expired_push_subscriptions(uuid[], text) to anon, authenticated;

-- ============================================================================
-- 8. Row-Level Security (RLS)
-- ============================================================================

alter table public.employees enable row level security;
alter table public.profiles enable row level security;
alter table public.account_invites enable row level security;
alter table public.attendance_logs enable row level security;
alter table public.exception_attendance_logs enable row level security;
alter table public.attendance_leaves enable row level security;
alter table public.app_settings enable row level security;
alter table public.notification_logs enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.kiosk_pairing_codes enable row level security;
alter table public.kiosk_devices enable row level security;
alter table public.audit_logs enable row level security;

-- profiles
create policy "profiles_select" on public.profiles for select to authenticated
  using ((id = (select auth.uid())) or (public.get_my_role() = any (array['owner','admin'])));
create policy "profiles_update_owner" on public.profiles for update to authenticated
  using (public.get_my_role() = 'owner') with check (public.get_my_role() = 'owner');

-- account_invites
create policy "invites_select_admin" on public.account_invites for select to authenticated
  using (public.get_my_role() = any (array['owner','admin']));
create policy "invites_insert_admin" on public.account_invites for insert to authenticated
  with check ((public.get_my_role() = 'owner') or ((public.get_my_role() = 'admin') and (role = 'employee')));
create policy "invites_delete_admin" on public.account_invites for delete to authenticated
  using (public.get_my_role() = any (array['owner','admin']));

-- employees
create policy "employees_select_rbac" on public.employees for select to authenticated
  using ((public.get_my_role() = any (array['owner','admin'])) or (id = public.get_my_employee_id()));
create policy "employees_insert_admin" on public.employees for insert to authenticated
  with check (public.get_my_role() = any (array['owner','admin']));
create policy "employees_update_admin" on public.employees for update to authenticated
  using (public.get_my_role() = any (array['owner','admin'])) with check (public.get_my_role() = any (array['owner','admin']));

-- attendance_logs
create policy "attendance_select_rbac" on public.attendance_logs for select to authenticated
  using ((public.get_my_role() = any (array['owner','admin'])) or (employee_id = public.get_my_employee_id()));
create policy "attendance_insert_admin" on public.attendance_logs for insert to authenticated
  with check (public.get_my_role() = any (array['owner','admin']));
create policy "attendance_update_admin" on public.attendance_logs for update to authenticated
  using (public.get_my_role() = any (array['owner','admin'])) with check (public.get_my_role() = any (array['owner','admin']));

-- exception_attendance_logs (strict live GPS required)
create policy "exceptions_select_rbac" on public.exception_attendance_logs for select to authenticated
  using ((public.get_my_role() = any (array['owner','admin'])) or (employee_id = public.get_my_employee_id()));
create policy "exceptions_insert_rbac" on public.exception_attendance_logs for insert to authenticated
  with check ((latitude is not null) and (longitude is not null) and ((public.get_my_role() = any (array['owner','admin'])) or (employee_id = public.get_my_employee_id())));
create policy "exceptions_update_rbac" on public.exception_attendance_logs for update to authenticated
  using ((public.get_my_role() = any (array['owner','admin'])) or (employee_id = public.get_my_employee_id()))
  with check ((public.get_my_role() = any (array['owner','admin'])) or ((employee_id = public.get_my_employee_id()) and (approval_status = 'pending')));

-- attendance_leaves
create policy "leaves_select_rbac" on public.attendance_leaves for select to authenticated
  using ((public.get_my_role() = any (array['owner','admin'])) or (scope = 'company') or (employee_id = public.get_my_employee_id()));
create policy "leaves_insert_admin" on public.attendance_leaves for insert to authenticated
  with check (public.get_my_role() = any (array['owner','admin']));
create policy "leaves_update_admin" on public.attendance_leaves for update to authenticated
  using (public.get_my_role() = any (array['owner','admin'])) with check (public.get_my_role() = any (array['owner','admin']));
create policy "leaves_delete_admin" on public.attendance_leaves for delete to authenticated
  using (public.get_my_role() = any (array['owner','admin']));

-- app_settings
create policy "app_settings_select_auth" on public.app_settings for select to authenticated using (true);
create policy "app_settings_update_owner" on public.app_settings for update to authenticated
  using (public.get_my_role() = 'owner') with check (public.get_my_role() = 'owner');

-- notification_logs
create policy "notifications_select_rbac" on public.notification_logs for select to authenticated
  using ((public.get_my_role() = any (array['owner','admin'])) or (employee_id = public.get_my_employee_id()));
create policy "notifications_insert_rbac" on public.notification_logs for insert to authenticated
  with check ((public.get_my_role() = any (array['owner','admin'])) or (employee_id = public.get_my_employee_id()));
create policy "notifications_update_rbac" on public.notification_logs for update to authenticated
  using ((public.get_my_role() = any (array['owner','admin'])) or (employee_id = public.get_my_employee_id()))
  with check ((public.get_my_role() = any (array['owner','admin'])) or (employee_id = public.get_my_employee_id()));

-- push_subscriptions (own profile only)
create policy "push_subs_select_own" on public.push_subscriptions for select to authenticated
  using (profile_id = (select auth.uid()));
create policy "push_subs_insert_own" on public.push_subscriptions for insert to authenticated
  with check ((profile_id = (select auth.uid())) and (endpoint <> '') and (p256dh <> '') and (auth <> ''));
create policy "push_subs_update_own" on public.push_subscriptions for update to authenticated
  using (profile_id = (select auth.uid()))
  with check ((profile_id = (select auth.uid())) and (endpoint <> '') and (p256dh <> '') and (auth <> ''));
create policy "push_subs_delete_own" on public.push_subscriptions for delete to authenticated
  using (profile_id = (select auth.uid()));

-- kiosk_pairing_codes & kiosk_devices
create policy "pairing_codes_admin" on public.kiosk_pairing_codes for all to authenticated
  using (public.get_my_role() = any (array['owner','admin'])) with check (public.get_my_role() = any (array['owner','admin']));
create policy "kiosk_devices_admin" on public.kiosk_devices for all to authenticated
  using (public.get_my_role() = any (array['owner','admin'])) with check (public.get_my_role() = any (array['owner','admin']));

-- audit_logs
create policy "audit_insert_staff" on public.audit_logs for insert to authenticated
  with check (public.get_my_role() = any (array['owner','admin']));
create policy "audit_select_owner" on public.audit_logs for select to authenticated
  using (public.get_my_role() = 'owner');
