-- VilFresh Attendance — QA Hardening Migration (2026-12-31)
-- Apply once in Supabase SQL Editor — idempotent & non-destructive.

-- 1. Sync exception_attendance_logs default & optional initial_owner_email lock on app_settings
alter table public.exception_attendance_logs
  alter column approval_status set default 'approved';

alter table public.app_settings
  add column if not exists initial_owner_email text;

-- 2. Enforce app_settings.initial_owner_email inside bootstrap_owner_profile when configured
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

-- 3. Prevent admin from deactivating an owner's linked employee row or wiping biometrics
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

-- 4. Tighten invites_delete_admin & audit_insert_staff RLS
drop policy if exists "invites_delete_admin" on public.account_invites;
create policy "invites_delete_admin" on public.account_invites for delete to authenticated
  using ((public.get_my_role() = 'owner') or ((public.get_my_role() = 'admin') and (role = 'employee')));

drop policy if exists "audit_insert_staff" on public.audit_logs;
create policy "audit_insert_staff" on public.audit_logs for insert to authenticated
  with check ((public.get_my_role() = any (array['owner','admin'])) and (actor_id = auth.uid()));

-- 5. Fix pair_kiosk_with_pin so failed guesses don't burn unrelated active pairing codes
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

-- 6. Fix race conditions (FOR UPDATE + check_out_at is null) & overnight shift v_scheduled after midnight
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

      update public.attendance_logs
      set check_out_at = v_ts
      where id = v_prev_open.id and check_out_at is null
      returning * into v_row;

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

  update public.attendance_logs
  set check_out_at = v_ts
  where id = v_existing.id and check_out_at is null
  returning * into v_row;

  return jsonb_build_object(
    'action', 'check_out',
    'message', 'Checked out ' || v_emp.full_name || '. Have a great day!',
    'log_id', v_row.id
  );
end;
$$;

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

-- 7. Explicit function execute grants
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
