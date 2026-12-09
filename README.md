# Clínica Vida — Sistema de citas médicas (versión individual 1.2)

Autor: Gustavo Sánchez Chambi · Calidad de Software · USIL
Base: aplicación entregada por la docente (index.html, styles.css, app.js y supabase.sql), corregida y ampliada.

## Funcionalidades seleccionadas (24 puntos)

| Código | Funcionalidad | Nivel | Puntos |
|---|---|---|---|
| F11 | Reprogramar una cita | A | 3 |
| F21 | Generar reporte de citas por periodo | A | 3 |
| F29 | Bloquear horario no disponible | A | 3 |
| F30 | Validar reglas de anticipación y cancelación | A | 3 |
| F13 | Buscar citas por fecha o estado | M | 2 |
| F14 | Administrar especialidades | M | 2 |
| F15 | Administrar médicos | M | 2 |
| F22 | Exportar reporte a CSV | M | 2 |
| F27 | Consultar historial de citas | M | 2 |
| F28 | Registrar observación administrativa | M | 2 |

## Historial de versiones

| Versión | Fecha | Cambio |
|---|---|---|
| 1.0 | — | Aplicación base entregada por la docente (sin modificaciones). |
| 1.1 | 09/12/2026 | Correcciones C1–C5 y las 10 funcionalidades seleccionadas. |
| 1.2 | 09/12/2026 | F29 permite bloquear un intervalo (hora inicial y final) en una sola operación atómica. Solo cambian `index.html` y `app.js`. |

## Correcciones a la base

- C1: `supabase.sql` no se podía ejecutar (había `\n` escritos como texto en las líneas 45 y 173).
- C2: la restricción `appointment_future_date` impedía cambiar el estado de citas pasadas.
- C3: el paciente veía como libres los horarios reservados por otros pacientes (RLS); ahora se usa la RPC `get_unavailable_times`.
- C4: «hoy» se calculaba en UTC con `toISOString()`; ahora se usa la fecha local.
- C5: los errores de Supabase se mostraban en inglés; ahora se traducen con `friendlyError()`.

## Instalación

1. Supabase → **New project** → nombre `sistema-citas-clinica-vida`.
2. **SQL Editor → New query**: pega todo `supabase.sql` y pulsa **Run**. Deben aparecer 6 tablas: profiles, services, doctors, appointments, blocked_slots y clinic_settings.
3. **Authentication → Sign In / Providers → Email**: desactiva *Confirm email* (solo en desarrollo).
4. **Project Settings → API Keys**: copia el *Project URL* y la *Publishable key* y pégalos en las líneas 12 y 13 de `app.js`.
5. Abre `index.html` con **Live Server** y crea tres cuentas ficticias desde «Crear cuenta»: dos pacientes y un administrador.
6. Convierte la cuenta del administrador en el **SQL Editor**:
   ```sql
   update public.profiles set role = 'admin'
   where id = (select id from auth.users where email = 'correo-del-admin@ejemplo.com');
   ```
7. Publica: crea el repositorio `sistema-citas-clinica-vida` en GitHub, sube `index.html`, `styles.css`, `app.js`, `supabase.sql` y este README; luego ve a **Settings → Pages → Deploy from a branch → main / (root)**.
8. En Supabase, **Authentication → URL Configuration**: coloca la URL de GitHub Pages en *Site URL*.

Nunca pongas la clave `service_role` ni una clave `sb_secret_` en el código.

## Reglas de negocio (F30, configurables por el administrador)

- Reservar o reprogramar con al menos **2 h** de anticipación y hasta **60 días** por adelantado.
- Cancelar o reprogramar hasta **24 h** antes de la cita.
- Horario de atención: 08:00–11:30 y 14:00–16:30, en bloques de 30 minutos.

## Bloqueo de horarios (F29)

El administrador elige médico, fecha, hora **Desde** y, opcionalmente, **Hasta**. Se bloquean todas las franjas de 30 minutos del intervalo en un solo `insert`: si una de ellas ya tiene una cita activa o ya estaba bloqueada, no se bloquea ninguna y se muestra el motivo.
