-- VilFresh Attendance — Audit Hardening, Overnight Shifts & SQL Aggregation Migration
-- Apply once in Supabase SQL Editor (Project: ieouzbwbdchdnyptmnkw) — idempotent & non-destructive.

-- 1. Schema additions & performance indexes
alter table public.kiosk_devices
  add column if not exists exit_failed_attempts integer not null default 0,
  add column if not exists exit_locked_until timestamptz;

create table if not exists public.kiosk_pairing_failures (
  id uuid primary key default gen_random_uuid(),
  attempted_at timestamptz not null default now()
);

alter table public.kiosk_pairing_failures enable row level security;

create index if not exists idx_kiosk_pairing_failures_at
  on public.kiosk_pairing_failures (attempted_at desc);

create index if not exists idx_attendance_logs_emp_date
  on public.attendance_logs (employee_id, attendance_date desc);

create index if not exists idx_exception_logs_emp_date
  on public.exception_attendance_logs (employee_id, attendance_date desc);

create index if not exists idx_push_subs_profile_active
  on public.push_subscriptions (profile_id)
  where is_active = true;

create index if not exists idx_profiles_active_role
  on public.profiles (role)
  where is_active = true and approval_status = 'approved';

-- 2. Prevent push_subscriptions role spoofing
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

-- 3. Harden get_push_targets_for_dispatch (verify live profile role & active status)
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

-- 4. Restrict deactivate_expired_push_subscriptions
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

-- 5. Server-enforced submit_remote_attendance RPC (with overnight shift support)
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
  limit 1;

  if not found then
    raise exception 'Active employee profile not found.';
  end if;

  -- Overnight shift check-out against previous day's open session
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
      where id = v_prev_open.id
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

    insert into public.exception_attendance_logs (
      employee_id, attendance_date, check_in_at, status, late_minutes,
      confidence_score, latitude, longitude, location_accuracy_m,
      location_label, reason, approval_status
    )
    values (
      v_emp.id, v_date, v_ts, v_status, v_late_mins,
      round(p_confidence::numeric, 3)::real,
      p_latitude, p_longitude, p_accuracy, p_location_label, v_reason, 'pending'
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
  where id = v_existing.id
  returning * into v_row;

  return jsonb_build_object(
    'action', 'check_out',
    'message', 'Remote Check-Out recorded for ' || v_emp.full_name || '.',
    'log_id', v_row.id
  );
end;
$$;

revoke all on function public.submit_remote_attendance(real, double precision, double precision, real, text, text) from public, anon;
grant execute on function public.submit_remote_attendance(real, double precision, double precision, real, text, text) to authenticated;

drop policy if exists "exceptions_insert_rbac" on public.exception_attendance_logs;
create policy "exceptions_insert_rbac" on public.exception_attendance_logs for insert to authenticated
  with check (
    (latitude is not null)
    and (longitude is not null)
    and (
      (public.get_my_role() = any (array['owner','admin']))
      or ((employee_id = public.get_my_employee_id()) and (approval_status = 'pending'))
    )
  );

drop policy if exists "exceptions_update_rbac" on public.exception_attendance_logs;
create policy "exceptions_update_rbac" on public.exception_attendance_logs for update to authenticated
  using (public.get_my_role() = any (array['owner','admin']))
  with check (public.get_my_role() = any (array['owner','admin']));

-- 6. Fix kiosk pairing PIN brute-force lockout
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
    update public.kiosk_pairing_codes
    set failed_attempts = failed_attempts + 1
    where used_at is null and expires_at > now();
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

-- 7. Fix verify_kiosk_exit_pin (require is_active + lockout after 5 failures)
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

-- 8. Harden kiosk_record_attendance (bounded p_recorded_at + overnight shift support)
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
  limit 1;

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

      update public.attendance_logs set check_out_at = v_ts where id = v_prev_open.id returning * into v_row;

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

-- 9. Add account_invites UPDATE RLS policy (fixes upsert errors)
drop policy if exists "invites_update_admin" on public.account_invites;
create policy "invites_update_admin" on public.account_invites for update to authenticated
  using ((public.get_my_role() = 'owner') or ((public.get_my_role() = 'admin') and (role = 'employee')))
  with check ((public.get_my_role() = 'owner') or ((public.get_my_role() = 'admin') and (role = 'employee')));

-- 10. Atomic staff_deactivate_employee RPC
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

  update public.employees
  set is_active = false, face_descriptors = '[]'::jsonb
  where id = p_employee_id;

  select * into v_profile
  from public.profiles
  where employee_id = p_employee_id or (v_emp.auth_user_id is not null and id = v_emp.auth_user_id)
  limit 1;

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

revoke all on function public.staff_deactivate_employee(uuid) from public, anon;
grant execute on function public.staff_deactivate_employee(uuid) to authenticated;

-- 11. Tighten notification_logs RLS & add mark_my_notification_read RPC
drop policy if exists "notifications_insert_rbac" on public.notification_logs;
create policy "notifications_insert_rbac" on public.notification_logs for insert to authenticated
  with check (public.get_my_role() = any (array['owner','admin']));

drop policy if exists "notifications_update_rbac" on public.notification_logs;
create policy "notifications_update_rbac" on public.notification_logs for update to authenticated
  using (public.get_my_role() = any (array['owner','admin']))
  with check (public.get_my_role() = any (array['owner','admin']));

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

revoke all on function public.mark_my_notification_read(uuid) from public, anon;
grant execute on function public.mark_my_notification_read(uuid) to authenticated;

-- 12. SQL-aggregated Track Record RPC (fixes 1,000-row cap + excludes rejected/pending exceptions + omits heavy face_descriptors)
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

revoke all on function public.get_employee_late_records(uuid) from public, anon;
grant execute on function public.get_employee_late_records(uuid) to authenticated;
