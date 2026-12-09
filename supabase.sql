-- ============================================================================
-- CLÍNICA VIDA — Sistema de citas médicas · Versión individual 1.2
-- (el script de base de datos no cambió entre las versiones 1.1 y 1.2)
-- Autor: Gustavo Sánchez Chambi · Curso Calidad de Software (USIL)
-- Base: supabase.sql de la docente, corregido y ampliado.
-- Ejecuta TODO este archivo en Supabase > SQL Editor > New query > Run.
--
-- Correcciones sobre la base (v1.0):
--   C1  Se reemplazaron los "\n" escritos como texto (líneas 45 y 173 del original),
--       que impedían ejecutar el script (error de sintaxis).
--   C2  Se eliminó la restricción CHECK appointment_future_date: impedía al
--       administrador actualizar el estado de citas pasadas. La regla de fecha
--       futura se valida ahora en las funciones de reserva y reprogramación.
--   C3  La disponibilidad se consulta con la RPC get_unavailable_times, porque RLS
--       ocultaba al paciente las citas de otros pacientes y los horarios ocupados
--       se mostraban como libres.
-- Funcionalidades nuevas: F11, F13, F14, F15, F21, F22, F27, F28, F29, F30.
-- ============================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- TABLAS BASE
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null,
  role text not null default 'patient' check (role in ('patient','admin')),
  created_at timestamptz not null default now()
);

create table if not exists public.services (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  description text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.doctors (
  id uuid primary key default gen_random_uuid(),
  full_name text not null,
  service_id uuid not null references public.services(id),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.appointments (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references public.profiles(id),
  doctor_id uuid not null references public.doctors(id),
  service_id uuid not null references public.services(id),
  appointment_date date not null,
  start_time time not null,
  reason text,
  status text not null default 'confirmed' check (status in ('confirmed','cancelled','completed')),
  created_at timestamptz not null default now(),
  constraint appointment_half_hour check (extract(minute from start_time) in (0,30))
);

-- C2: quitar la restricción de fecha futura si el script base ya se había ejecutado
alter table public.appointments drop constraint if exists appointment_future_date;
-- F28: observación administrativa (no clínica) y fecha de última modificación
alter table public.appointments add column if not exists admin_notes text check (char_length(admin_notes) <= 300);
alter table public.appointments add column if not exists updated_at timestamptz;

-- F08 (base): un solo turno activo por médico, fecha y hora
create unique index if not exists appointment_slot_unique_active
  on public.appointments(doctor_id, appointment_date, start_time)
  where status <> 'cancelled';
create index if not exists appointments_patient_idx on public.appointments(patient_id, appointment_date);
create index if not exists appointments_doctor_date_idx on public.appointments(doctor_id, appointment_date);

-- ---------------------------------------------------------------- TABLAS NUEVAS
-- F29: horarios bloqueados por la clínica
create table if not exists public.blocked_slots (
  id uuid primary key default gen_random_uuid(),
  doctor_id uuid not null references public.doctors(id) on delete cascade,
  block_date date not null,
  start_time time not null,
  reason text check (char_length(reason) <= 120),
  created_at timestamptz not null default now(),
  constraint blocked_half_hour check (extract(minute from start_time) in (0,30)),
  constraint blocked_slot_unique unique (doctor_id, block_date, start_time)
);

-- F30: reglas configurables de anticipación y cancelación (una sola fila)
create table if not exists public.clinic_settings (
  id smallint primary key default 1 check (id = 1),
  min_hours_before_booking int not null default 2 check (min_hours_before_booking between 0 and 168),
  max_days_ahead int not null default 60 check (max_days_ahead between 1 and 365),
  min_hours_before_cancel int not null default 24 check (min_hours_before_cancel between 0 and 168),
  updated_at timestamptz not null default now()
);
insert into public.clinic_settings(id) values (1) on conflict (id) do nothing;

-- ---------------------------------------------------------------- FUNCIONES DE APOYO
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.profiles (id, full_name, role)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', 'Paciente'), 'patient');
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute procedure public.handle_new_user();

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()) and role = 'admin');
$$;

-- Hora local de la clínica (Lima, UTC-5): evita errores de fecha calculada en UTC
create or replace function public.clinic_now()
returns timestamp language sql stable set search_path = ''
as $$ select (now() at time zone 'America/Lima'); $$;

-- F30 + reglas de horario: valida un turno antes de reservarlo o reprogramarlo
create or replace function public.validate_slot(p_doctor_id uuid, p_date date, p_start_time time)
returns void language plpgsql stable security definer set search_path = ''
as $$
declare
  s public.clinic_settings;
  v_now timestamp := public.clinic_now();
  v_start timestamp := p_date + p_start_time;
begin
  select * into s from public.clinic_settings where id = 1;
  if extract(minute from p_start_time) not in (0,30) then
    raise exception 'El horario debe iniciar en una hora o media hora.';
  end if;
  if not ((p_start_time between time '08:00' and time '11:30') or (p_start_time between time '14:00' and time '16:30')) then
    raise exception 'El horario está fuera de la atención de la clínica (08:00–11:30 y 14:00–16:30).';
  end if;
  if v_start <= v_now then
    raise exception 'No puedes elegir una fecha u hora que ya pasó.';
  end if;
  if v_start < v_now + make_interval(hours => s.min_hours_before_booking) then
    raise exception 'Debes reservar con al menos % horas de anticipación.', s.min_hours_before_booking;
  end if;
  if p_date > v_now::date + s.max_days_ahead then
    raise exception 'Solo puedes reservar hasta % días por adelantado.', s.max_days_ahead;
  end if;
  if exists (select 1 from public.blocked_slots b where b.doctor_id = p_doctor_id and b.block_date = p_date and b.start_time = p_start_time) then
    raise exception 'Este horario ha sido bloqueado por la clínica.';
  end if;
end;
$$;

-- C3 / F06: horarios no disponibles sin exponer datos de otros pacientes
create or replace function public.get_unavailable_times(p_doctor_id uuid, p_date date)
returns table (start_time time, slot_type text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if auth.uid() is null then raise exception 'Debes iniciar sesión para consultar disponibilidad.'; end if;
  return query
    select a.start_time, 'booked'::text from public.appointments a
     where a.doctor_id = p_doctor_id and a.appointment_date = p_date and a.status <> 'cancelled'
    union
    select b.start_time, 'blocked'::text from public.blocked_slots b
     where b.doctor_id = p_doctor_id and b.block_date = p_date;
end;
$$;

-- F07 + F08 + F29 + F30: reservar una cita de forma atómica
create or replace function public.book_appointment(
  p_doctor_id uuid, p_service_id uuid, p_date date, p_start_time time, p_reason text default null)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare new_id uuid;
begin
  if auth.uid() is null then raise exception 'Debes iniciar sesión para reservar una cita.'; end if;
  if not exists (
    select 1 from public.doctors d join public.services s on s.id = d.service_id
     where d.id = p_doctor_id and d.service_id = p_service_id and d.active and s.active
  ) then
    raise exception 'El médico no corresponde a la especialidad seleccionada o no está activo.';
  end if;
  perform public.validate_slot(p_doctor_id, p_date, p_start_time);
  insert into public.appointments(patient_id, doctor_id, service_id, appointment_date, start_time, reason)
  values (auth.uid(), p_doctor_id, p_service_id, p_date, p_start_time, left(coalesce(p_reason, ''), 500))
  returning id into new_id;
  return new_id;
exception when unique_violation then
  raise exception 'Ese horario acaba de ser reservado. Selecciona otro horario.';
end;
$$;

-- F10 + F30: cancelar una cita propia respetando la anticipación mínima
create or replace function public.cancel_my_appointment(p_appointment_id uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  a public.appointments;
  s public.clinic_settings;
begin
  select * into a from public.appointments
   where id = p_appointment_id and patient_id = auth.uid() and status = 'confirmed';
  if not found then raise exception 'No se encontró una cita cancelable para tu usuario.'; end if;
  select * into s from public.clinic_settings where id = 1;
  if (a.appointment_date + a.start_time) < public.clinic_now() + make_interval(hours => s.min_hours_before_cancel) then
    raise exception 'Solo puedes cancelar con al menos % horas de anticipación.', s.min_hours_before_cancel;
  end if;
  update public.appointments set status = 'cancelled', updated_at = now() where id = a.id;
end;
$$;

-- F11 + F30: reprogramar una cita propia verificando disponibilidad y reglas
create or replace function public.reschedule_my_appointment(p_appointment_id uuid, p_new_date date, p_new_time time)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  a public.appointments;
  s public.clinic_settings;
begin
  if auth.uid() is null then raise exception 'Debes iniciar sesión.'; end if;
  select * into a from public.appointments where id = p_appointment_id and patient_id = auth.uid();
  if not found then raise exception 'Cita no encontrada.'; end if;
  if a.status <> 'confirmed' then raise exception 'Solo puedes reprogramar citas confirmadas.'; end if;
  select * into s from public.clinic_settings where id = 1;
  if (a.appointment_date + a.start_time) < public.clinic_now() + make_interval(hours => s.min_hours_before_cancel) then
    raise exception 'Solo puedes reprogramar con al menos % horas de anticipación a tu cita.', s.min_hours_before_cancel;
  end if;
  if p_new_date = a.appointment_date and p_new_time = a.start_time then
    raise exception 'Elige una fecha u hora distinta a la actual.';
  end if;
  perform public.validate_slot(a.doctor_id, p_new_date, p_new_time);
  update public.appointments set appointment_date = p_new_date, start_time = p_new_time, updated_at = now() where id = a.id;
exception when unique_violation then
  raise exception 'El nuevo horario ya está ocupado. Elige otro.';
end;
$$;

-- F29: no bloquear un horario que ya tiene una cita activa
create or replace function public.check_block_free()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.appointments a where a.doctor_id = new.doctor_id and a.appointment_date = new.block_date
              and a.start_time = new.start_time and a.status <> 'cancelled') then
    raise exception 'Ese horario ya tiene una cita activa. Reprograma o cancela la cita antes de bloquearlo.';
  end if;
  return new;
end;
$$;
drop trigger if exists blocked_slot_free on public.blocked_slots;
create trigger blocked_slot_free before insert on public.blocked_slots
for each row execute procedure public.check_block_free();

-- ---------------------------------------------------------------- SEGURIDAD (RLS)
alter table public.profiles enable row level security;
alter table public.services enable row level security;
alter table public.doctors enable row level security;
alter table public.appointments enable row level security;
alter table public.blocked_slots enable row level security;
alter table public.clinic_settings enable row level security;

drop policy if exists "profiles_select_own_or_admin" on public.profiles;
create policy "profiles_select_own_or_admin" on public.profiles
for select to authenticated using (id = (select auth.uid()) or public.is_admin());

drop policy if exists "services_read_authenticated" on public.services;
create policy "services_read_authenticated" on public.services for select to authenticated using (true);
drop policy if exists "services_admin_insert" on public.services;
create policy "services_admin_insert" on public.services for insert to authenticated with check (public.is_admin());
drop policy if exists "services_admin_update" on public.services;
create policy "services_admin_update" on public.services for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "doctors_read_authenticated" on public.doctors;
create policy "doctors_read_authenticated" on public.doctors for select to authenticated using (true);
drop policy if exists "doctors_admin_insert" on public.doctors;
create policy "doctors_admin_insert" on public.doctors for insert to authenticated with check (public.is_admin());
drop policy if exists "doctors_admin_update" on public.doctors;
create policy "doctors_admin_update" on public.doctors for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "appointments_read_own_or_admin" on public.appointments;
create policy "appointments_read_own_or_admin" on public.appointments
for select to authenticated using (patient_id = (select auth.uid()) or public.is_admin());
drop policy if exists "appointments_admin_update" on public.appointments;
create policy "appointments_admin_update" on public.appointments
for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "blocked_read_authenticated" on public.blocked_slots;
create policy "blocked_read_authenticated" on public.blocked_slots for select to authenticated using (true);
drop policy if exists "blocked_admin_insert" on public.blocked_slots;
create policy "blocked_admin_insert" on public.blocked_slots for insert to authenticated with check (public.is_admin());
drop policy if exists "blocked_admin_delete" on public.blocked_slots;
create policy "blocked_admin_delete" on public.blocked_slots for delete to authenticated using (public.is_admin());

drop policy if exists "settings_read_authenticated" on public.clinic_settings;
create policy "settings_read_authenticated" on public.clinic_settings for select to authenticated using (true);
drop policy if exists "settings_admin_update" on public.clinic_settings;
create policy "settings_admin_update" on public.clinic_settings for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- Permisos: los pacientes no escriben directamente en appointments; usan las RPC.
revoke insert, update, delete on public.appointments from anon, authenticated;
grant select on public.profiles, public.services, public.doctors, public.appointments, public.blocked_slots, public.clinic_settings to authenticated;
grant insert, update on public.services, public.doctors to authenticated;
grant update on public.appointments to authenticated;      -- RLS: solo administrador
grant insert, delete on public.blocked_slots to authenticated; -- RLS: solo administrador
grant update on public.clinic_settings to authenticated;     -- RLS: solo administrador

revoke execute on function public.validate_slot(uuid, date, time) from public, anon, authenticated;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.get_unavailable_times(uuid, date) to authenticated;
grant execute on function public.book_appointment(uuid, uuid, date, time, text) to authenticated;
grant execute on function public.cancel_my_appointment(uuid) to authenticated;
grant execute on function public.reschedule_my_appointment(uuid, date, time) to authenticated;

-- ---------------------------------------------------------------- DATOS DE DEMOSTRACIÓN
insert into public.services(name, description) values
  ('Medicina general', 'Atención médica integral y preventiva.'),
  ('Pediatría', 'Atención de niñas, niños y adolescentes.'),
  ('Cardiología', 'Evaluación y cuidado del corazón.')
on conflict (name) do nothing;

insert into public.doctors(full_name, service_id)
select v.full_name, s.id
from (values
  ('Dra. Ana Pérez', 'Medicina general'),
  ('Dr. Luis Ramírez', 'Medicina general'),
  ('Dra. Carla Torres', 'Pediatría'),
  ('Dr. Miguel Rojas', 'Cardiología')
) as v(full_name, service_name)
join public.services s on s.name = v.service_name
where not exists (select 1 from public.doctors d where d.full_name = v.full_name and d.service_id = s.id);

-- DESPUÉS de registrarte en la web, convierte tu usuario en administrador
-- (sustituye el correo y ejecuta este bloque por separado):
-- update public.profiles set role = 'admin'
-- where id = (select id from auth.users where email = 'tu-correo@ejemplo.com');
