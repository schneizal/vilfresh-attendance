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
  hub_location text not null default 'Corporate Office',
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
  requested_avatar_path text,
  requested_face_descriptors jsonb not null default '[]'::jsonb,
  employee_id uuid references public.employees(id),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.account_invites (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  full_name text not null,
  role text not null default 'employee' check (role in ('owner', 'admin', 'employee')),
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
  approval_status text not null default 'approved' check (approval_status in ('pending', 'approved', 'rejected')),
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
  initial_owner_email text,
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
  exit_failed_attempts integer not null default 0,
  exit_locked_until timestamptz,
  is_active boolean not null default true,
  paired_by uuid references auth.users(id),
  paired_at timestamptz not null default now(),
  last_seen_at timestamptz
);

create table if not exists public.kiosk_pairing_failures (
  id uuid primary key default gen_random_uuid(),
  attempted_at timestamptz not null default now()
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
create index if not exists idx_kiosk_pairing_failures_at on public.kiosk_pairing_failures (attempted_at desc);
create index if not exists idx_attendance_logs_emp_date on public.attendance_logs (employee_id, attendance_date desc);
create index if not exists idx_exception_logs_emp_date on public.exception_attendance_logs (employee_id, attendance_date desc);
create index if not exists idx_push_subs_profile_active on public.push_subscriptions (profile_id) where is_active = true;
create index if not exists idx_profiles_active_role on public.profiles (role) where is_active = true and approval_status = 'approved';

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

create or replace function public.enforce_push_subscription_role()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile public.profiles;
  v_emp_id uuid;
begin
  if new.profile_id is null then
    raise exception 'Push subscription requires a valid profile_id.';
  end if;

  select * into v_profile
  from public.profiles
  where id = new.profile_id
    and is_active = true
    and approval_status = 'approved'
  limit 1;

  if not found then
    raise exception 'Push subscriptions are only allowed for active approved accounts.';
  end if;

  v_emp_id := v_profile.employee_id;
  if v_emp_id is null then
    select id into v_emp_id
    from public.employees
    where lower(email) = lower(v_profile.email)
      and is_active = true
    limit 1;
  end if;

  new.user_role := v_profile.role;
  new.employee_id := v_emp_id;
  return new;
end;
$$;

revoke all on function public.enforce_push_subscription_role() from public, anon, authenticated;

drop trigger if exists trg_enforce_push_subscription_role on public.push_subscriptions;
create trigger trg_enforce_push_subscription_role
before insert or update on public.push_subscriptions
for each row
execute function public.enforce_push_subscription_role();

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
  v_locked_email text;
  v_profile public.profiles;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  if exists (select 1 from public.profiles where role = 'owner' and is_active = true) then
    raise exception 'Owner account already exists';
  end if;

  select email into v_email from auth.users where id = v_uid;

  select nullif(trim(coalesce(initial_owner_email, '')), '')
    into v_locked_email
  from public.app_settings
  where id = 1;

  if v_locked_email is not null and lower(coalesce(v_email, '')) <> lower(v_locked_email) then
    raise exception 'Owner setup is locked to the authorized Owner email.';
  end if;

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

drop function if exists public.submit_account_for_approval(text, text, text, text);

create or replace function public.submit_account_for_approval(
  p_full_name text,
  p_phone text default null,
  p_department text default null,
  p_hub text default null,
  p_avatar_path text default null,
  p_face_descriptors jsonb default null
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
  v_clean_avatar text := nullif(trim(coalesce(p_avatar_path, '')), '');
  v_clean_descriptors jsonb := null;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  if v_clean_avatar is not null and v_clean_avatar not like ('requests/' || v_uid::text || '/%') then
    raise exception 'Invalid avatar storage path.';
  end if;

  if p_face_descriptors is not null then
    if jsonb_typeof(p_face_descriptors) <> 'array' or jsonb_array_length(p_face_descriptors) > 6 then
      raise exception 'Invalid face descriptor payload.';
    end if;
    if jsonb_array_length(p_face_descriptors) > 0 then
      v_clean_descriptors := p_face_descriptors;
    end if;
  end if;

  select * into v_existing from public.profiles where id = v_uid;
  if found and v_existing.approval_status = 'approved' then
    return v_existing;
  end if;

  select lower(email) into v_email from auth.users where id = v_uid;

  insert into public.profiles (
    id, email, full_name, role, is_active, approval_status,
    requested_phone, requested_department, requested_hub,
    requested_avatar_path, requested_face_descriptors
  )
  values (
    v_uid,
    v_email,
    coalesce(nullif(trim(p_full_name), ''), split_part(v_email, '@', 1)),
    'employee',
    false,
    'pending',
    nullif(trim(coalesce(p_phone, '')), ''),
    nullif(trim(coalesce(p_department, '')), ''),
    nullif(trim(coalesce(p_hub, '')), ''),
    v_clean_avatar,
    coalesce(v_clean_descriptors, '[]'::jsonb)
  )
  on conflict (id) do update
    set full_name = coalesce(nullif(trim(excluded.full_name), ''), public.profiles.full_name),
        approval_status = 'pending',
        is_active = false,
        requested_phone = coalesce(excluded.requested_phone, public.profiles.requested_phone),
        requested_department = coalesce(excluded.requested_department, public.profiles.requested_department),
        requested_hub = coalesce(excluded.requested_hub, public.profiles.requested_hub),
        requested_avatar_path = coalesce(excluded.requested_avatar_path, public.profiles.requested_avatar_path),
        requested_face_descriptors = case
          when v_clean_descriptors is not null then v_clean_descriptors
          else public.profiles.requested_face_descriptors
        end
  returning * into v_profile;

  return v_profile;
end;
$$;

drop function if exists public.staff_review_account_request(uuid, text, text);
drop function if exists public.staff_review_account_request(uuid, text, text, text, time, time, text[], boolean);

create or replace function public.staff_review_account_request(
  p_target_profile_id uuid,
  p_decision text,
  p_role text default 'employee',
  p_employee_code text default null,
  p_shift_start time default '06:00:00',
  p_shift_end time default '14:00:00',
  p_working_days text[] default array['Mon','Tue','Wed','Thu','Fri','Sat'],
  p_late_alert_exempt boolean default false,
  p_hub_location text default null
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
  v_has_face boolean := false;
  v_code text;
begin
  if v_actor_role not in ('owner', 'admin') then
    raise exception 'Only the Owner or an Administrator can review account requests.';
  end if;

  if p_decision not in ('approve', 'reject') then
    raise exception 'Decision must be approve or reject.';
  end if;

  if p_decision = 'approve' and p_role not in ('owner', 'admin', 'employee') then
    raise exception 'Role must be owner, admin, or employee.';
  end if;

  if p_decision = 'approve' and p_role in ('owner', 'admin') and v_actor_role <> 'owner' then
    raise exception 'Only an Owner can approve an account as Owner or Administrator.';
  end if;

  select email into v_actor_email from public.profiles where id = v_actor;
  select * into v_target from public.profiles where id = p_target_profile_id;
  if not found then
    raise exception 'Account request not found.';
  end if;
  if v_target.role = 'owner' then
    raise exception 'Cannot modify an Owner account from requests.';
  end if;

  if p_decision = 'approve' then
    select id into v_emp_id
    from public.employees
    where lower(email) = lower(v_target.email) and is_active = true
    limit 1;

    v_has_face := jsonb_typeof(coalesce(v_target.requested_face_descriptors, '[]'::jsonb)) = 'array'
      and jsonb_array_length(coalesce(v_target.requested_face_descriptors, '[]'::jsonb)) > 0;

    if v_emp_id is not null then
      update public.employees
      set auth_user_id = p_target_profile_id,
          photo_url = coalesce(nullif(trim(coalesce(v_target.requested_avatar_path, '')), ''), photo_url),
          face_descriptors = case
            when v_has_face then v_target.requested_face_descriptors
            else face_descriptors
          end
      where id = v_emp_id;
    elsif p_role = 'employee'
      or v_has_face
      or nullif(trim(coalesce(v_target.requested_avatar_path, '')), '') is not null
    then
      v_code := upper(nullif(trim(coalesce(p_employee_code, '')), ''));
      if v_code is null then
        loop
          v_code := 'VF-' || lpad((floor(random() * 9000) + 1000)::int::text, 4, '0');
          exit when not exists (select 1 from public.employees where employee_code = v_code);
        end loop;
      end if;

      insert into public.employees (
        employee_code, full_name, email, phone, department, hub_location,
        shift_start, shift_end, working_days, late_alert_exempt,
        photo_url, face_descriptors, auth_user_id, is_active
      )
      values (
        v_code,
        v_target.full_name,
        v_target.email,
        v_target.requested_phone,
        coalesce(nullif(trim(coalesce(v_target.requested_department, '')), ''), 'Operations'),
        coalesce(
          nullif(trim(coalesce(p_hub_location, '')), ''),
          nullif(trim(coalesce(v_target.requested_hub, '')), ''),
          'Corporate Office'
        ),
        coalesce(p_shift_start, '06:00:00'::time),
        coalesce(p_shift_end, '14:00:00'::time),
        coalesce(nullif(p_working_days, '{}'::text[]), array['Mon','Tue','Wed','Thu','Fri','Sat']),
        coalesce(p_late_alert_exempt, false),
        nullif(trim(coalesce(v_target.requested_avatar_path, '')), ''),
        coalesce(v_target.requested_face_descriptors, '[]'::jsonb),
        p_target_profile_id,
        true
      )
      returning id into v_emp_id;
    end if;

    update public.profiles
    set approval_status = 'approved',
        is_active = true,
        role = p_role,
        employee_id = coalesce(employee_id, v_emp_id),
        requested_face_descriptors = '[]'::jsonb,
        requested_avatar_path = null
    where id = p_target_profile_id
    returning * into v_target;

    insert into public.audit_logs (actor_id, actor_email, action, target_label, details)
    values (
      v_actor, v_actor_email, 'approve_account_request', v_target.email,
      jsonb_build_object(
        'full_name', v_target.full_name,
        'role', p_role,
        'employee_id', v_emp_id,
        'face_enrolled', v_has_face
      )
    );
  else
    update public.profiles
    set approval_status = 'rejected',
        is_active = false,
        requested_face_descriptors = '[]'::jsonb,
        requested_avatar_path = null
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
  v_action text;
begin
  if public.get_my_role() <> 'owner' then
    raise exception 'Only an Owner can change user roles.';
  end if;
  if p_new_role not in ('owner', 'admin', 'employee') then
    raise exception 'Role must be owner, admin, or employee.';
  end if;

  select email into v_actor_email from public.profiles where id = v_actor;
  select * into v_target from public.profiles where id = p_target_profile_id;
  if not found then
    raise exception 'Account not found.';
  end if;
  if v_target.id = v_actor then
    raise exception 'You cannot change your own role.';
  end if;

  if v_target.role = 'owner' and p_new_role <> 'owner' then
    if (
      select count(*) from public.profiles
      where role = 'owner' and is_active = true and id <> p_target_profile_id
    ) < 1 then
      raise exception 'Cannot demote the last active Owner account.';
    end if;
  end if;

  v_action := case
    when p_new_role = 'owner' then 'promote_owner'
    when v_target.role = 'owner' then 'demote_owner'
    when p_new_role = 'admin' then 'promote_admin'
    else 'demote_admin'
  end;

  update public.profiles
  set role = p_new_role
  where id = p_target_profile_id
  returning * into v_target;

  insert into public.audit_logs (actor_id, actor_email, action, target_label, details)
  values (
    v_actor, v_actor_email, v_action, v_target.email,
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
    raise exception 'Only an Owner can remove accounts.';
  end if;

  select email into v_actor_email from public.profiles where id = v_actor;
  select * into v_target from public.profiles where id = p_target_profile_id;
  if not found then
    raise exception 'Account not found.';
  end if;
  if v_target.id = v_actor then
    raise exception 'You cannot remove your own active Owner account. Sign in as another Owner to remove this account.';
  end if;
  if v_target.role = 'owner' then
    if (
      select count(*) from public.profiles
      where role = 'owner' and is_active = true and id <> p_target_profile_id
    ) < 1 then
      raise exception 'Cannot deactivate the last active Owner account.';
    end if;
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
    raise exception 'Only an Owner can reactivate accounts.';
  end if;

  select * into v_target from public.profiles where id = p_target_profile_id;
  if not found then
    raise exception 'Account not found.';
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
  v_recent_failures integer;
  v_code public.kiosk_pairing_codes;
  v_token text;
  v_device public.kiosk_devices;
begin
  select count(*) into v_recent_failures
  from public.kiosk_pairing_failures
  where attempted_at > now() - interval '10 minutes';

  if v_recent_failures >= 10 then
    raise exception 'Too many failed PIN attempts. Wait 10 minutes or ask an Admin for a new PIN.';
  end if;

  select * into v_code
  from public.kiosk_pairing_codes
  where code = v_clean
    and used_at is null
    and expires_at > now()
    and failed_attempts < 5
  limit 1;

  if not found then
    insert into public.kiosk_pairing_failures (attempted_at) values (now());
    raise exception 'Invalid, expired, or already-used Kiosk PIN.';
  end if;

  delete from public.kiosk_pairing_failures
  where attempted_at < now() - interval '1 hour';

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
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_device public.kiosk_devices;
begin
  select * into v_device
  from public.kiosk_devices
  where device_token = trim(p_token) and is_active = true
  limit 1;

  if not found then
    return false;
  end if;

  if v_device.exit_locked_until is not null and v_device.exit_locked_until > now() then
    raise exception 'Too many incorrect Exit PIN attempts. Try again in a few minutes.';
  end if;

  if v_device.exit_pin = trim(p_exit_pin) then
    update public.kiosk_devices
    set exit_failed_attempts = 0, exit_locked_until = null
    where id = v_device.id;
    return true;
  end if;

  update public.kiosk_devices
  set exit_failed_attempts = exit_failed_attempts + 1,
      exit_locked_until = case
        when exit_failed_attempts + 1 >= 5 then now() + interval '5 minutes'
        else null
      end
  where id = v_device.id;

  return false;
end;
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

  update public.kiosk_devices kd set last_seen_at = now() where kd.id = v_device_id;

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
  v_date date;
  v_prev_open public.attendance_logs;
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

  if p_recorded_at is not null then
    if p_recorded_at < now() - interval '72 hours' or p_recorded_at > now() + interval '5 minutes' then
      raise exception 'Recorded timestamp is outside the allowed sync window.';
    end if;
  end if;

  v_date := (v_ts at time zone 'Asia/Kolkata')::date;

  update public.kiosk_devices set last_seen_at = now() where id = v_device.id;

  select * into v_emp
  from public.employees
  where id = p_employee_id and is_active = true
  limit 1
  for update;

  if not found then
    raise exception 'Active employee not found.';
  end if;

  -- Overnight shift check-out against previous day's open attendance log
  if v_emp.shift_start > v_emp.shift_end then
    select * into v_prev_open
    from public.attendance_logs
    where employee_id = v_emp.id
      and attendance_date = v_date - 1
      and check_out_at is null
      and v_ts >= check_in_at
      and (v_ts - check_in_at) <= interval '18 hours'
    limit 1;

    if found then
      v_elapsed_sec := extract(epoch from (v_ts - v_prev_open.check_in_at));
      if v_elapsed_sec < 300 then
        return jsonb_build_object(
          'action', 'cooldown',
          'message', v_emp.full_name || ' already checked in. Check-out unlocks in ~' || ceil((300 - v_elapsed_sec) / 60) || ' min.',
          'log_id', v_prev_open.id
        );
      end if;

      update public.attendance_logs set check_out_at = v_ts where id = v_prev_open.id and check_out_at is null returning * into v_row;

      return jsonb_build_object(
        'action', 'check_out',
        'message', 'Checked out ' || v_emp.full_name || '. Have a great day!',
        'log_id', v_row.id
      );
    end if;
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
      if v_emp.shift_start > v_emp.shift_end and (v_ts at time zone 'Asia/Kolkata')::time < v_emp.shift_end then
        v_scheduled := (((v_date - 1)::text || ' ' || v_emp.shift_start::text)::timestamp at time zone 'Asia/Kolkata');
      else
        v_scheduled := ((v_date::text || ' ' || v_emp.shift_start::text)::timestamp at time zone 'Asia/Kolkata');
      end if;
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

  update public.attendance_logs set check_out_at = v_ts where id = v_existing.id and check_out_at is null returning * into v_row;

  return jsonb_build_object(
    'action', 'check_out',
    'message', 'Checked out ' || v_emp.full_name || '. Have a great day!',
    'log_id', v_row.id
  );
end;
$$;

-- ============================================================================
-- 5b. Remote Attendance, Employee Deactivation, Notification & Track Record RPCs
-- ============================================================================

create or replace function public.submit_remote_attendance(
  p_confidence real,
  p_latitude double precision,
  p_longitude double precision,
  p_accuracy real default null,
  p_location_label text default null,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles;
  v_emp_id uuid;
  v_emp public.employees;
  v_ts timestamptz := now();
  v_date date := (v_ts at time zone 'Asia/Kolkata')::date;
  v_prev_open public.exception_attendance_logs;
  v_existing public.exception_attendance_logs;
  v_scheduled timestamptz;
  v_diff_mins integer;
  v_grace_mins integer;
  v_status text;
  v_late_mins integer := 0;
  v_elapsed_sec numeric;
  v_row public.exception_attendance_logs;
  v_reason text := coalesce(nullif(trim(coalesce(p_reason, '')), ''), 'Remote / Field Check-In');
  v_msg text;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  select * into v_profile
  from public.profiles
  where id = v_uid and is_active = true and approval_status = 'approved'
  limit 1;

  if not found then
    raise exception 'Active approved account required.';
  end if;

  if p_latitude is null or p_longitude is null then
    raise exception 'Live GPS coordinates are required.';
  end if;

  if p_accuracy is not null and p_accuracy > 500 then
    raise exception 'GPS accuracy is too low (±% m). Move outdoors and retry.', round(p_accuracy);
  end if;

  v_emp_id := public.get_my_employee_id();
  if v_emp_id is null then
    raise exception 'No active employee profile is linked to your account.';
  end if;

  select * into v_emp
  from public.employees
  where id = v_emp_id and is_active = true
  limit 1
  for update;

  if not found then
    raise exception 'Active employee profile not found.';
  end if;

  if v_emp.shift_start > v_emp.shift_end then
    select * into v_prev_open
    from public.exception_attendance_logs
    where employee_id = v_emp.id
      and attendance_date = v_date - 1
      and check_out_at is null
      and (v_ts - check_in_at) <= interval '18 hours'
    limit 1;

    if found then
      v_elapsed_sec := extract(epoch from (v_ts - v_prev_open.check_in_at));
      if v_elapsed_sec < 300 then
        return jsonb_build_object(
          'action', 'cooldown',
          'message', 'Already checked in remotely. Check-out unlocks in ~' || ceil((300 - v_elapsed_sec) / 60) || ' min.',
          'log_id', v_prev_open.id
        );
      end if;

      update public.exception_attendance_logs
      set check_out_at = v_ts
      where id = v_prev_open.id and check_out_at is null
      returning * into v_row;

      return jsonb_build_object(
        'action', 'check_out',
        'message', 'Remote Check-Out recorded for ' || v_emp.full_name || '.',
        'log_id', v_row.id
      );
    end if;
  end if;

  select coalesce((select late_grace_minutes from public.app_settings where id = 1), 15)
    into v_grace_mins;

  select * into v_existing
  from public.exception_attendance_logs
  where employee_id = v_emp.id and attendance_date = v_date
  limit 1;

  if not found then
    if coalesce(v_emp.late_alert_exempt, false) or v_grace_mins < 0 then
      v_status := 'present';
      v_late_mins := 0;
    else
      if v_emp.shift_start > v_emp.shift_end and (v_ts at time zone 'Asia/Kolkata')::time < v_emp.shift_end then
        v_scheduled := (((v_date - 1)::text || ' ' || v_emp.shift_start::text)::timestamp at time zone 'Asia/Kolkata');
      else
        v_scheduled := ((v_date::text || ' ' || v_emp.shift_start::text)::timestamp at time zone 'Asia/Kolkata');
      end if;
      v_diff_mins := floor(extract(epoch from (v_ts - v_scheduled)) / 60);
      if v_diff_mins > v_grace_mins then
        v_status := 'late';
        v_late_mins := v_diff_mins;
      else
        v_status := 'present';
        v_late_mins := 0;
      end if;
    end if;

    insert into public.exception_attendance_logs (
      employee_id, attendance_date, check_in_at, status, late_minutes,
      confidence_score, latitude, longitude, location_accuracy_m,
      location_label, reason, approval_status
    )
    values (
      v_emp.id, v_date, v_ts, v_status, v_late_mins,
      round(p_confidence::numeric, 3)::real,
      p_latitude, p_longitude, p_accuracy, p_location_label, v_reason, 'approved'
    )
    returning * into v_row;

    if v_status = 'late' then
      v_msg := v_emp.full_name || ' (' || v_emp.employee_code || ') checked in ' || v_late_mins || ' min late at ' ||
               to_char(v_ts at time zone 'Asia/Kolkata', 'HH12:MI AM') ||
               ' (scheduled ' || to_char(v_emp.shift_start, 'HH24:MI') || ') via Remote Check-In' ||
               coalesce(' at ' || nullif(trim(coalesce(p_location_label, '')), ''), '') ||
               ' (' || v_reason || ').';
      insert into public.notification_logs (employee_id, channel, recipient, event_type, message, status, is_read)
      values (v_emp.id, 'push', coalesce(v_emp.email, v_emp.phone, v_emp.employee_code), 'late_alert', v_msg, 'sent', false);
    end if;

    return jsonb_build_object(
      'action', 'check_in',
      'status', v_status,
      'late_minutes', v_late_mins,
      'message', case
        when v_status = 'late' then 'Remote Check-In recorded (' || v_late_mins || ' min late — alert sent)'
        else 'Remote Exception Check-In recorded for ' || v_emp.full_name || '.'
      end,
      'log_id', v_row.id
    );
  end if;

  if v_existing.check_out_at is not null then
    return jsonb_build_object(
      'action', 'already_completed',
      'message', v_emp.full_name || ' already completed Remote Check-In & Check-Out today.',
      'log_id', v_existing.id
    );
  end if;

  v_elapsed_sec := extract(epoch from (v_ts - v_existing.check_in_at));
  if v_elapsed_sec < 300 then
    return jsonb_build_object(
      'action', 'cooldown',
      'message', 'Already checked in remotely. Check-out unlocks in ~' || ceil((300 - v_elapsed_sec) / 60) || ' min.',
      'log_id', v_existing.id
    );
  end if;

  update public.exception_attendance_logs
  set check_out_at = v_ts
  where id = v_existing.id and check_out_at is null
  returning * into v_row;

  return jsonb_build_object(
    'action', 'check_out',
    'message', 'Remote Check-Out recorded for ' || v_emp.full_name || '.',
    'log_id', v_row.id
  );
end;
$$;

create or replace function public.staff_deactivate_employee(p_employee_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_actor_role text := public.get_my_role();
  v_actor_email text;
  v_emp public.employees;
  v_profile public.profiles;
begin
  if v_actor_role not in ('owner', 'admin') then
    raise exception 'Only the Owner or an Administrator can remove employees.';
  end if;

  select * into v_emp from public.employees where id = p_employee_id limit 1;
  if not found then
    raise exception 'Employee not found.';
  end if;

  select * into v_profile
  from public.profiles
  where employee_id = p_employee_id or (v_emp.auth_user_id is not null and id = v_emp.auth_user_id)
  limit 1;

  if found and v_profile.role = 'owner' and v_actor_role <> 'owner' then
    raise exception 'Only an Owner can deactivate an Owner employee record.';
  end if;

  update public.employees
  set is_active = false, face_descriptors = '[]'::jsonb
  where id = p_employee_id;

  if found and v_profile.role <> 'owner' then
    if v_profile.role = 'employee' or v_actor_role = 'owner' then
      update public.profiles set is_active = false where id = v_profile.id;
      update public.push_subscriptions set is_active = false where profile_id = v_profile.id;
    end if;
  end if;

  select email into v_actor_email from public.profiles where id = v_actor;

  insert into public.audit_logs (actor_id, actor_email, action, target_label, details)
  values (
    v_actor, v_actor_email, 'deactivate_employee',
    v_emp.full_name || ' (' || v_emp.employee_code || ')',
    jsonb_build_object('employee_id', p_employee_id, 'biometrics_wiped', true, 'logs_preserved', true)
  );
end;
$$;

create or replace function public.mark_my_notification_read(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text := public.get_my_role();
  v_emp_id uuid := public.get_my_employee_id();
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  if v_role in ('owner', 'admin') then
    update public.notification_logs set is_read = true where id = p_id;
  elsif v_emp_id is not null then
    update public.notification_logs set is_read = true where id = p_id and employee_id = v_emp_id;
  end if;
end;
$$;

drop function if exists public.get_employee_late_records(uuid);

create or replace function public.get_employee_late_records(p_only_employee_id uuid default null)
returns table (
  id uuid,
  employee_code text,
  full_name text,
  email text,
  phone text,
  department text,
  hub_location text,
  shift_start time,
  shift_end time,
  working_days text[],
  late_alert_exempt boolean,
  photo_url text,
  is_active boolean,
  created_at timestamptz,
  has_face_scan boolean,
  face_sample_count integer,
  total_check_ins integer,
  on_time_count integer,
  late_count integer,
  total_late_minutes integer,
  punctuality_pct integer
)
language plpgsql
stable security definer
set search_path = public
as $$
declare
  v_role text := public.get_my_role();
  v_my_emp uuid := public.get_my_employee_id();
  v_target uuid := p_only_employee_id;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  if v_role not in ('owner', 'admin') then
    if v_my_emp is null then
      return;
    end if;
    v_target := v_my_emp;
  end if;

  return query
  with combined as (
    select al.employee_id, al.status, coalesce(al.late_minutes, 0) as late_minutes
    from public.attendance_logs al
    where v_target is null or al.employee_id = v_target
    union all
    select el.employee_id, el.status, coalesce(el.late_minutes, 0) as late_minutes
    from public.exception_attendance_logs el
    where el.approval_status = 'approved'
      and (v_target is null or el.employee_id = v_target)
  ),
  agg as (
    select
      c.employee_id,
      count(*)::integer as total_check_ins,
      count(*) filter (where c.status = 'late')::integer as late_count,
      coalesce(sum(c.late_minutes) filter (where c.status = 'late'), 0)::integer as total_late_minutes
    from combined c
    group by c.employee_id
  )
  select
    e.id,
    e.employee_code,
    e.full_name,
    e.email,
    e.phone,
    e.department,
    e.hub_location,
    e.shift_start,
    e.shift_end,
    e.working_days,
    e.late_alert_exempt,
    e.photo_url,
    e.is_active,
    e.created_at,
    (jsonb_array_length(coalesce(e.face_descriptors, '[]'::jsonb)) > 0) as has_face_scan,
    jsonb_array_length(coalesce(e.face_descriptors, '[]'::jsonb))::integer as face_sample_count,
    coalesce(a.total_check_ins, 0) as total_check_ins,
    greatest(0, coalesce(a.total_check_ins, 0) - coalesce(a.late_count, 0))::integer as on_time_count,
    coalesce(a.late_count, 0) as late_count,
    coalesce(a.total_late_minutes, 0) as total_late_minutes,
    case
      when coalesce(a.total_check_ins, 0) = 0 then 100
      else round(((coalesce(a.total_check_ins, 0) - coalesce(a.late_count, 0))::numeric / a.total_check_ins::numeric) * 100)::integer
    end as punctuality_pct
  from public.employees e
  left join agg a on a.employee_id = e.id
  where e.is_active = true
    and (v_target is null or e.id = v_target)
  order by e.full_name asc;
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
  v_profile public.profiles;
  v_kiosk_valid boolean := false;
begin
  if p_event_type not in ('late_alert', 'remote_exception', 'account_request', 'test') then
    raise exception 'Invalid push event type.';
  end if;

  if v_uid is not null then
    select * into v_profile from public.profiles where id = v_uid limit 1;
    if not found then
      raise exception 'Unauthorized push request.';
    end if;
    if v_profile.approval_status = 'pending' and p_event_type <> 'account_request' then
      raise exception 'Unauthorized push request.';
    end if;
    if v_profile.approval_status <> 'pending' and (not v_profile.is_active or v_profile.approval_status <> 'approved') then
      raise exception 'Unauthorized push request.';
    end if;
  else
    if p_event_type = 'late_alert' and nullif(trim(coalesce(p_kiosk_token, '')), '') is not null then
      select exists (
        select 1 from public.kiosk_devices
        where device_token = trim(p_kiosk_token) and is_active = true
      ) into v_kiosk_valid;
    end if;
    if not v_kiosk_valid then
      raise exception 'Unauthorized push request.';
    end if;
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
  join public.profiles p on p.id = ps.profile_id
  where ps.is_active = true
    and p.is_active = true
    and p.approval_status = 'approved'
    and (
      p.role in ('owner', 'admin')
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
  v_role text := public.get_my_role();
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

  if p_ids is null or array_length(p_ids, 1) is null then
    return;
  end if;

  if v_role in ('owner', 'admin') or v_kiosk_valid then
    update public.push_subscriptions set is_active = false where id = any(p_ids);
  else
    update public.push_subscriptions
    set is_active = false
    where id = any(p_ids)
      and profile_id = v_uid;
  end if;
end;
$$;

-- ============================================================================
-- 7. Function Execute Grants
-- ============================================================================

revoke all on function public.has_owner_account() from public;
grant execute on function public.has_owner_account() to anon, authenticated;

revoke all on function public.get_my_role() from public, anon;
grant execute on function public.get_my_role() to authenticated;

revoke all on function public.get_my_employee_id() from public, anon;
grant execute on function public.get_my_employee_id() to authenticated;

revoke all on function public.pair_kiosk_with_pin(text) from public;
grant execute on function public.pair_kiosk_with_pin(text) to anon, authenticated;

revoke all on function public.verify_kiosk_token(text) from public;
grant execute on function public.verify_kiosk_token(text) to anon, authenticated;

revoke all on function public.verify_kiosk_exit_pin(text, text) from public;
grant execute on function public.verify_kiosk_exit_pin(text, text) to anon, authenticated;

revoke all on function public.bootstrap_owner_profile(text) from public, anon;
grant execute on function public.bootstrap_owner_profile(text) to authenticated;

revoke all on function public.claim_invited_profile() from public, anon;
grant execute on function public.claim_invited_profile() to authenticated;

revoke all on function public.submit_account_for_approval(text, text, text, text, text, jsonb) from public, anon;
grant execute on function public.submit_account_for_approval(text, text, text, text, text, jsonb) to authenticated;

revoke all on function public.staff_review_account_request(uuid, text, text, text, time, time, text[], boolean, text) from public, anon;
grant execute on function public.staff_review_account_request(uuid, text, text, text, time, time, text[], boolean, text) to authenticated;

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

revoke all on function public.submit_remote_attendance(real, double precision, double precision, real, text, text) from public, anon;
grant execute on function public.submit_remote_attendance(real, double precision, double precision, real, text, text) to authenticated;

revoke all on function public.staff_deactivate_employee(uuid) from public, anon;
grant execute on function public.staff_deactivate_employee(uuid) to authenticated;

revoke all on function public.mark_my_notification_read(uuid) from public, anon;
grant execute on function public.mark_my_notification_read(uuid) to authenticated;

revoke all on function public.get_employee_late_records(uuid) from public, anon;
grant execute on function public.get_employee_late_records(uuid) to authenticated;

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
alter table public.kiosk_pairing_failures enable row level security;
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
create policy "invites_update_admin" on public.account_invites for update to authenticated
  using ((public.get_my_role() = 'owner') or ((public.get_my_role() = 'admin') and (role = 'employee')))
  with check ((public.get_my_role() = 'owner') or ((public.get_my_role() = 'admin') and (role = 'employee')));
create policy "invites_delete_admin" on public.account_invites for delete to authenticated
  using ((public.get_my_role() = 'owner') or ((public.get_my_role() = 'admin') and (role = 'employee')));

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
  with check (
    (latitude is not null)
    and (longitude is not null)
    and (
      (public.get_my_role() = any (array['owner','admin']))
      or ((employee_id = public.get_my_employee_id()) and (approval_status = 'approved'))
    )
  );
create policy "exceptions_update_rbac" on public.exception_attendance_logs for update to authenticated
  using (public.get_my_role() = any (array['owner','admin']))
  with check (public.get_my_role() = any (array['owner','admin']));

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
  with check (public.get_my_role() = any (array['owner','admin']));
create policy "notifications_update_rbac" on public.notification_logs for update to authenticated
  using (public.get_my_role() = any (array['owner','admin']))
  with check (public.get_my_role() = any (array['owner','admin']));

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
  with check ((public.get_my_role() = any (array['owner','admin'])) and (actor_id = auth.uid()));
create policy "audit_select_owner" on public.audit_logs for select to authenticated
  using (public.get_my_role() = 'owner');

-- ============================================================================
-- 9. Private Storage Bucket: employee-avatars
-- ============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('employee-avatars', 'employee-avatars', false, 524288, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do update
  set public = false,
      file_size_limit = 524288,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "avatars_select_rbac" on storage.objects;
create policy "avatars_select_rbac" on storage.objects for select to authenticated
  using (
    bucket_id = 'employee-avatars'
    and (
      public.get_my_role() in ('owner', 'admin')
      or ((storage.foldername(name))[1] = 'requests' and (storage.foldername(name))[2] = (select auth.uid())::text)
      or ((storage.foldername(name))[1] = 'employees' and (storage.foldername(name))[2] = public.get_my_employee_id()::text)
    )
  );

drop policy if exists "avatars_insert_rbac" on storage.objects;
create policy "avatars_insert_rbac" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'employee-avatars'
    and (
      public.get_my_role() in ('owner', 'admin')
      or ((storage.foldername(name))[1] = 'requests' and (storage.foldername(name))[2] = (select auth.uid())::text)
    )
  );

drop policy if exists "avatars_update_rbac" on storage.objects;
create policy "avatars_update_rbac" on storage.objects for update to authenticated
  using (
    bucket_id = 'employee-avatars'
    and (
      public.get_my_role() in ('owner', 'admin')
      or ((storage.foldername(name))[1] = 'requests' and (storage.foldername(name))[2] = (select auth.uid())::text)
    )
  )
  with check (
    bucket_id = 'employee-avatars'
    and (
      public.get_my_role() in ('owner', 'admin')
      or ((storage.foldername(name))[1] = 'requests' and (storage.foldername(name))[2] = (select auth.uid())::text)
    )
  );

drop policy if exists "avatars_delete_rbac" on storage.objects;
create policy "avatars_delete_rbac" on storage.objects for delete to authenticated
  using (
    bucket_id = 'employee-avatars'
    and (
      public.get_my_role() in ('owner', 'admin')
      or ((storage.foldername(name))[1] = 'requests' and (storage.foldername(name))[2] = (select auth.uid())::text)
    )
  );
