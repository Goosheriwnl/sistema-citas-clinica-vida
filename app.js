// =====================================================================
// Clínica Vida — Sistema de citas médicas · versión individual 1.1
// Autor: Gustavo Sánchez Chambi · Calidad de Software (USIL)
// Parte de la aplicación base de la docente y agrega:
// F11 Reprogramar · F13 Buscar por fecha o estado · F14 Especialidades ·
// F15 Médicos · F21 Reporte por periodo · F22 Exportar CSV · F27 Historial ·
// F28 Observación administrativa · F29 Bloquear horario · F30 Reglas de
// anticipación y cancelación.
// =====================================================================

// 1) Reemplaza estos valores por los de tu proyecto Supabase.
const SUPABASE_URL = "https://onqomjxikklulohhmrcw.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_U-gjpZLesEBMx4WuzeeHIQ_oT-MVhjv";

const supabaseReady = SUPABASE_URL.startsWith("https://") && !SUPABASE_ANON_KEY.includes("PEGA_AQUI");
const db = supabaseReady ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

const $ = (id) => document.getElementById(id);
const TIMES = ["08:00", "08:30", "09:00", "09:30", "10:00", "10:30", "11:00", "11:30", "14:00", "14:30", "15:00", "15:30", "16:00", "16:30"];
const STATUS = { confirmed: "Confirmada", completed: "Atendida", cancelled: "Cancelada" };
const DEFAULT_RULES = { min_hours_before_booking: 2, max_days_ahead: 60, min_hours_before_cancel: 24 };

const state = {
  user: null, profile: null, services: [], doctors: [], appointments: [], blocks: [],
  rules: { ...DEFAULT_RULES }, view: "upcoming",
};

// ---------------------------------------------------------------- utilidades
function toast(message, error = false) {
  const el = $("toast");
  el.textContent = message;
  el.classList.remove("hidden", "error");
  if (error) el.classList.add("error");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.add("hidden"), 4500);
}
function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
// Fecha local (corrige el uso de toISOString(), que devuelve la fecha UTC)
function isoDate(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
const todayLocal = () => isoDate(new Date());
const addDays = (iso, n) => { const d = new Date(`${iso}T12:00:00`); d.setDate(d.getDate() + n); return isoDate(d); };
const startOf = (date, time) => new Date(`${date}T${time.slice(0, 5)}:00`);
const hoursUntil = (date, time) => (startOf(date, time) - new Date()) / 36e5;
function formatDate(date) {
  return new Date(`${date}T12:00:00`).toLocaleDateString("es-PE", { day: "2-digit", month: "short", year: "numeric" });
}
const statusLabel = (s) => STATUS[s] || s;

// Mensajes de error comprensibles y en español
function friendlyError(error, context = "") {
  const msg = String(error?.message || error || "");
  const code = String(error?.code || "");
  if (/Invalid login credentials/i.test(msg)) return "Correo o contraseña incorrectos.";
  if (/Email not confirmed/i.test(msg)) return "Debes confirmar tu correo antes de iniciar sesión.";
  if (/already registered/i.test(msg)) return "Ya existe una cuenta con ese correo.";
  if (/Password should be at least/i.test(msg)) return "La contraseña debe tener al menos 8 caracteres.";
  if (code === "23505" || /duplicate key/i.test(msg)) {
    if (context === "service") return "Ya existe una especialidad con ese nombre.";
    if (context === "block") return "Ese horario ya está bloqueado para el médico.";
    return "Ya existe un registro con esos datos.";
  }
  if (code === "42501" || /row-level security|permission denied/i.test(msg)) return "No tienes permisos para realizar esta acción.";
  if (code === "23514" || /check constraint/i.test(msg)) return "Los datos no cumplen las reglas permitidas.";
  if (/Failed to fetch|NetworkError/i.test(msg)) return "No se pudo conectar con el servidor. Revisa tu conexión e inténtalo de nuevo.";
  return msg || "Ocurrió un error inesperado.";
}
async function withLock(button, fn) {
  if (button) button.disabled = true;
  try { await fn(); } finally { if (button) button.disabled = false; }
}
function openModal(id) { $(id).classList.remove("hidden"); }
function closeModal(id) { $(id).classList.add("hidden"); }
document.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => closeModal(b.dataset.close)));

// ---------------------------------------------------------------- acceso (F01, F02, F03)
function showTab(tab) {
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  $("login-form").classList.toggle("hidden", tab !== "login");
  $("register-form").classList.toggle("hidden", tab !== "register");
}
document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));

function showSignedOut() {
  $("auth-view").classList.remove("hidden");
  $("app-view").classList.add("hidden");
  $("session-area").innerHTML = "";
}
function showSignedIn() {
  const admin = state.profile?.role === "admin";
  $("auth-view").classList.add("hidden");
  $("app-view").classList.remove("hidden");
  $("session-area").innerHTML = `<span>${escapeHtml(state.profile?.full_name || state.user.email)}</span><button class="btn secondary" id="logout-btn" type="button">Cerrar sesión</button>`;
  $("logout-btn").addEventListener("click", async () => { const { error } = await db.auth.signOut(); if (error) toast(friendlyError(error), true); });
  $("welcome-title").textContent = `Hola, ${(state.profile?.full_name || "usuario").split(" ")[0]}`;
  $("welcome-subtitle").textContent = admin ? "Administra la agenda, los reportes y los recursos de la clínica." : "Desde aquí puedes reservar, reprogramar y consultar tus citas.";
  $("role-chip").textContent = admin ? "Administrador" : "Paciente";
  $("patient-view").classList.toggle("hidden", admin);
  $("admin-view").classList.toggle("hidden", !admin);
}

$("login-form").addEventListener("submit", (e) => {
  e.preventDefault(); if (!db) return;
  withLock($("login-submit"), async () => {
    const { data, error } = await db.auth.signInWithPassword({ email: $("login-email").value.trim(), password: $("login-password").value });
    if (error) return toast(friendlyError(error), true);
    await handleSession(data.user);
  });
});
$("register-form").addEventListener("submit", async (e) => {
  e.preventDefault(); if (!db) return;
  const { data, error } = await db.auth.signUp({ email: $("register-email").value.trim(), password: $("register-password").value, options: { data: { full_name: $("register-name").value.trim() } } });
  if (error) return toast(friendlyError(error), true);
  if (data.session) await handleSession(data.user);
  else { toast("Cuenta creada. Revisa tu correo para confirmar el registro antes de iniciar sesión."); showTab("login"); }
});

async function handleSession(user) {
  try {
    state.user = user;
    const { data, error } = await db.from("profiles").select("id,full_name,role").eq("id", user.id).single();
    if (error) throw error;
    state.profile = data;
    showSignedIn();
    await refreshViews();
  } catch (e) { toast(friendlyError(e), true); }
}

// ---------------------------------------------------------------- carga de datos
async function loadReferenceData() {
  const [s, d, r] = await Promise.all([
    db.from("services").select("id,name,description,active").order("name"),
    db.from("doctors").select("id,full_name,service_id,active,services(name)").order("full_name"),
    db.from("clinic_settings").select("min_hours_before_booking,max_days_ahead,min_hours_before_cancel").eq("id", 1).maybeSingle(),
  ]);
  if (s.error) throw s.error; if (d.error) throw d.error;
  state.services = s.data; state.doctors = d.data;
  state.rules = r.data || { ...DEFAULT_RULES };
  const activeServices = state.services.filter((x) => x.active);
  $("service-select").innerHTML = '<option value="">Selecciona especialidad</option>' + activeServices.map((x) => `<option value="${x.id}">${escapeHtml(x.name)}</option>`).join("");
  $("doctor-service").innerHTML = activeServices.map((x) => `<option value="${x.id}">${escapeHtml(x.name)}</option>`).join("");
  const r1 = state.rules;
  $("rules-hint").textContent = `Reserva con al menos ${r1.min_hours_before_booking} h de anticipación y hasta ${r1.max_days_ahead} días. Puedes cancelar o reprogramar hasta ${r1.min_hours_before_cancel} h antes de tu cita.`;
  $("appointment-date").min = todayLocal();
  $("appointment-date").max = addDays(todayLocal(), r1.max_days_ahead);
}

async function refreshViews() {
  try {
    await loadReferenceData();
    if (state.profile.role === "admin") await loadAdmin();
    else await loadPatient();
  } catch (e) { toast(friendlyError(e) || "No se pudieron cargar los datos.", true); }
}
$("refresh-patient").addEventListener("click", refreshViews);
$("refresh-admin").addEventListener("click", refreshViews);

// ---------------------------------------------------------------- disponibilidad (F06 corregida)
async function fillTimes(selectEl, doctorId, date, keepLabel = "Selecciona hora") {
  selectEl.innerHTML = `<option value="">${keepLabel}</option>`;
  if (!doctorId || !date) return;
  const { data, error } = await db.rpc("get_unavailable_times", { p_doctor_id: doctorId, p_date: date });
  if (error) { toast(friendlyError(error), true); return; }
  const busy = new Map(data.map((x) => [x.start_time.slice(0, 5), x.slot_type]));
  const minH = state.rules.min_hours_before_booking;
  let free = 0;
  selectEl.innerHTML = `<option value="">${keepLabel}</option>` + TIMES.map((t) => {
    let why = "";
    if (busy.get(t) === "booked") why = "ocupado";
    else if (busy.get(t) === "blocked") why = "bloqueado";
    else if (hoursUntil(date, t) < minH) why = hoursUntil(date, t) <= 0 ? "ya pasó" : `menos de ${minH} h`;
    if (!why) free++;
    return `<option value="${t}" ${why ? "disabled" : ""} data-reason="${why}">${t}${why ? ` (${why})` : ""}</option>`;
  }).join("");
  if (!free) selectEl.options[0].textContent = "No hay horarios disponibles";
}

// ---------------------------------------------------------------- PACIENTE: reservar (F07)
$("service-select").addEventListener("change", () => {
  const sid = $("service-select").value;
  const doctors = state.doctors.filter((d) => d.active && d.service_id === sid);
  $("doctor-select").disabled = !sid;
  $("doctor-select").innerHTML = '<option value="">Selecciona médico</option>' + doctors.map((d) => `<option value="${d.id}">${escapeHtml(d.full_name)}</option>`).join("");
  fillTimes($("time-select"), "", "");
});
const refreshBookingTimes = () => fillTimes($("time-select"), $("doctor-select").value, $("appointment-date").value);
$("doctor-select").addEventListener("change", refreshBookingTimes);
$("appointment-date").addEventListener("change", refreshBookingTimes);

$("booking-form").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!$("time-select").value) return toast("Selecciona un horario disponible.", true);
  withLock($("booking-submit"), async () => {
    const { error } = await db.rpc("book_appointment", {
      p_doctor_id: $("doctor-select").value, p_service_id: $("service-select").value,
      p_date: $("appointment-date").value, p_start_time: `${$("time-select").value}:00`, p_reason: $("reason").value.trim(),
    });
    if (error) { toast(friendlyError(error), true); await refreshBookingTimes(); return; }
    toast("¡Cita reservada correctamente!");
    $("booking-form").reset();
    $("doctor-select").disabled = true;
    $("doctor-select").innerHTML = '<option value="">Primero selecciona especialidad</option>';
    $("time-select").innerHTML = '<option value="">Selecciona hora</option>';
    await refreshViews();
  });
});

// ---------------------------------------------------------------- PACIENTE: mis citas, historial y filtros (F09, F13, F27)
async function loadPatient() {
  const { data, error } = await db.from("appointments")
    .select("id,doctor_id,appointment_date,start_time,status,reason,doctors(full_name,services(name))")
    .order("appointment_date", { ascending: false }).order("start_time", { ascending: false });
  if (error) throw error;
  state.appointments = data;
  renderPatient();
}
const isUpcoming = (a) => a.status === "confirmed" && startOf(a.appointment_date, a.start_time) >= new Date();

function renderPatient() {
  const fDate = $("filter-date").value, fStatus = $("filter-status").value;
  const inView = state.appointments.filter((a) => (state.view === "upcoming" ? isUpcoming(a) : !isUpcoming(a)));
  const rows = inView.filter((a) => (!fDate || a.appointment_date === fDate) && (!fStatus || a.status === fStatus));
  if (state.view === "upcoming") rows.sort((a, b) => startOf(a.appointment_date, a.start_time) - startOf(b.appointment_date, b.start_time));
  $("filter-summary").textContent = (fDate || fStatus) ? `Mostrando ${rows.length} de ${inView.length} citas según los filtros.` : "";
  const limit = state.rules.min_hours_before_cancel;
  $("my-appointments").innerHTML = rows.length ? rows.map((a) => {
    const upcoming = isUpcoming(a);
    const canChange = upcoming && hoursUntil(a.appointment_date, a.start_time) >= limit;
    let actions = "";
    if (upcoming && canChange) actions = `<button class="btn secondary sm" type="button" data-reschedule="${a.id}">Reprogramar</button><button class="btn danger sm" type="button" data-cancel="${a.id}">Cancelar</button>`;
    else if (upcoming) actions = `<small class="rule-note" data-rule-note="${a.id}">Ya no se puede cancelar ni reprogramar: faltan menos de ${limit} h.</small>`;
    return `<article class="appointment-card" data-appointment="${a.id}">
      <div><strong>${formatDate(a.appointment_date)} · ${a.start_time.slice(0, 5)}</strong><small>${escapeHtml(a.doctors?.full_name || "Médico")}</small></div>
      <div><strong>${escapeHtml(a.doctors?.services?.name || "")}</strong><small>${escapeHtml(a.reason || "Sin motivo indicado")}</small></div>
      <div><span class="status ${a.status}">${statusLabel(a.status)}</span></div>
      <div class="card-actions">${actions}</div></article>`;
  }).join("") : `<div class="empty">${(fDate || fStatus) ? "No hay citas que coincidan con los filtros." : state.view === "upcoming" ? "No tienes citas próximas." : "Todavía no tienes citas en tu historial."}</div>`;
}
$("appt-tabs").addEventListener("click", (e) => {
  const b = e.target.closest("[data-view]"); if (!b) return;
  state.view = b.dataset.view;
  document.querySelectorAll(".pill-tab").forEach((x) => x.classList.toggle("active", x === b));
  renderPatient();
});
$("filter-date").addEventListener("change", renderPatient);
$("filter-status").addEventListener("change", renderPatient);
$("filter-clear").addEventListener("click", () => { $("filter-date").value = ""; $("filter-status").value = ""; renderPatient(); });

// ---------------------------------------------------------------- PACIENTE: cancelar (F10 + F30) y reprogramar (F11)
$("my-appointments").addEventListener("click", async (e) => {
  const c = e.target.closest("[data-cancel]");
  if (c) {
    if (!confirm("¿Deseas cancelar esta cita?")) return;
    const { error } = await db.rpc("cancel_my_appointment", { p_appointment_id: c.dataset.cancel });
    if (error) return toast(friendlyError(error), true);
    toast("La cita fue cancelada.");
    return refreshViews();
  }
  const r = e.target.closest("[data-reschedule]");
  if (r) {
    const a = state.appointments.find((x) => x.id === r.dataset.reschedule); if (!a) return;
    $("reschedule-id").value = a.id; $("reschedule-doctor").value = a.doctor_id;
    $("reschedule-info").textContent = `${a.doctors?.full_name || "Médico"} — cita actual: ${formatDate(a.appointment_date)} a las ${a.start_time.slice(0, 5)}`;
    $("reschedule-date").min = todayLocal();
    $("reschedule-date").max = addDays(todayLocal(), state.rules.max_days_ahead);
    $("reschedule-date").value = a.appointment_date;
    $("reschedule-hint").textContent = `Los horarios ocupados, bloqueados o con menos de ${state.rules.min_hours_before_booking} h de anticipación no se pueden elegir.`;
    await fillTimes($("reschedule-time"), a.doctor_id, a.appointment_date);
    openModal("reschedule-modal");
  }
});
$("reschedule-date").addEventListener("change", () => fillTimes($("reschedule-time"), $("reschedule-doctor").value, $("reschedule-date").value));
$("reschedule-form").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!$("reschedule-time").value) return toast("Selecciona una nueva hora disponible.", true);
  withLock($("reschedule-submit"), async () => {
    const { error } = await db.rpc("reschedule_my_appointment", { p_appointment_id: $("reschedule-id").value, p_new_date: $("reschedule-date").value, p_new_time: `${$("reschedule-time").value}:00` });
    if (error) return toast(friendlyError(error), true);
    closeModal("reschedule-modal");
    toast("Cita reprogramada correctamente.");
    await refreshViews();
  });
});

// ---------------------------------------------------------------- ADMINISTRADOR: reporte (F21), CSV (F22), estado y observación (F28)
async function loadAdmin() {
  const [a, b] = await Promise.all([
    db.from("appointments").select("id,appointment_date,start_time,status,reason,admin_notes,profiles(full_name),doctors(full_name,services(name))")
      .order("appointment_date", { ascending: false }).order("start_time", { ascending: false }),
    db.from("blocked_slots").select("id,doctor_id,block_date,start_time,reason,doctors(full_name)").gte("block_date", todayLocal())
      .order("block_date").order("start_time"),
  ]);
  if (a.error) throw a.error; if (b.error) throw b.error;
  state.appointments = a.data; state.blocks = b.data;
  renderReport(); renderBlocks(); renderCatalog(); renderRules();
}
function reportFilter() {
  const from = $("report-from").value, to = $("report-to").value, st = $("report-status").value;
  if (from && to && from > to) return { invalid: true, rows: [] };
  return { invalid: false, rows: state.appointments.filter((a) => (!from || a.appointment_date >= from) && (!to || a.appointment_date <= to) && (!st || a.status === st)) };
}
function renderReport() {
  const { invalid, rows } = reportFilter();
  $("report-message").textContent = invalid ? "El rango de fechas no es válido: «Desde» es posterior a «Hasta»." : "";
  $("report-message").classList.toggle("error-text", invalid);
  const count = (s) => rows.filter((a) => a.status === s).length;
  $("admin-stats").innerHTML = [["Citas en el reporte", rows.length], ["Confirmadas", count("confirmed")], ["Atendidas", count("completed")], ["Canceladas", count("cancelled")]]
    .map(([l, n]) => `<div class="stat"><span>${l}</span><strong>${n}</strong></div>`).join("");
  $("admin-appointments").innerHTML = rows.length ? rows.map((a) => `<tr data-appointment="${a.id}">
    <td>${formatDate(a.appointment_date)}<br><b>${a.start_time.slice(0, 5)}</b></td>
    <td>${escapeHtml(a.profiles?.full_name || "")}</td><td>${escapeHtml(a.doctors?.full_name || "")}</td>
    <td>${escapeHtml(a.doctors?.services?.name || "")}</td>
    <td>${escapeHtml(a.reason || "—")}${a.admin_notes ? `<br><span class="note-badge">Observación: ${escapeHtml(a.admin_notes)}</span>` : ""}</td>
    <td><span class="status ${a.status}">${statusLabel(a.status)}</span></td>
    <td><div class="action-row"><select data-status="${a.id}" aria-label="Cambiar estado">${Object.entries(STATUS).map(([v, l]) => `<option value="${v}" ${a.status === v ? "selected" : ""}>${l}</option>`).join("")}</select>
      <button class="btn secondary sm" type="button" data-note="${a.id}">Observación</button></div></td></tr>`).join("")
    : `<tr><td colspan="7">${invalid ? "Corrige el rango de fechas para generar el reporte." : "No hay citas que coincidan con el filtro."}</td></tr>`;
}
["report-from", "report-to", "report-status"].forEach((id) => $(id).addEventListener("change", renderReport));
$("report-clear").addEventListener("click", () => { $("report-from").value = ""; $("report-to").value = ""; $("report-status").value = ""; renderReport(); });

$("export-csv").addEventListener("click", () => {
  const { invalid, rows } = reportFilter();
  if (invalid) return toast("Corrige el rango de fechas antes de exportar.", true);
  if (!rows.length) return toast("No hay citas en el reporte para exportar.", true);
  const head = ["Fecha", "Hora", "Paciente", "Médico", "Especialidad", "Estado", "Motivo", "Observación"];
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [head.join(","), ...rows.map((a) => [a.appointment_date, a.start_time.slice(0, 5), a.profiles?.full_name, a.doctors?.full_name, a.doctors?.services?.name, statusLabel(a.status), a.reason, a.admin_notes].map(q).join(","))];
  const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `reporte-citas_${$("report-from").value || "inicio"}_${$("report-to").value || "fin"}.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
  toast(`Reporte exportado: ${rows.length} citas.`);
});

$("admin-appointments").addEventListener("change", async (e) => {
  const s = e.target.closest("[data-status]"); if (!s) return;
  const { error } = await db.from("appointments").update({ status: s.value, updated_at: new Date().toISOString() }).eq("id", s.dataset.status);
  if (error) toast(friendlyError(error), true); else toast("Estado actualizado.");
  await refreshViews();
});
$("admin-appointments").addEventListener("click", (e) => {
  const b = e.target.closest("[data-note]"); if (!b) return;
  const a = state.appointments.find((x) => x.id === b.dataset.note); if (!a) return;
  $("note-id").value = a.id;
  $("note-info").textContent = `${formatDate(a.appointment_date)} ${a.start_time.slice(0, 5)} · ${a.profiles?.full_name || ""} · ${a.doctors?.full_name || ""}`;
  $("note-text").value = a.admin_notes || "";
  openModal("note-modal");
});
$("note-form").addEventListener("submit", (e) => {
  e.preventDefault();
  withLock($("note-submit"), async () => {
    const text = $("note-text").value.trim();
    const { error } = await db.from("appointments").update({ admin_notes: text || null, updated_at: new Date().toISOString() }).eq("id", $("note-id").value);
    if (error) return toast(friendlyError(error), true);
    closeModal("note-modal");
    toast(text ? "Observación guardada." : "Observación eliminada.");
    await refreshViews();
  });
});

// ---------------------------------------------------------------- ADMINISTRADOR: bloqueo de horarios (F29)
function renderBlocks() {
  $("block-doctor").innerHTML = '<option value="">Selecciona médico</option>' + state.doctors.filter((d) => d.active).map((d) => `<option value="${d.id}">${escapeHtml(d.full_name)}</option>`).join("");
  $("block-time").innerHTML = '<option value="">Selecciona hora</option>' + TIMES.map((t) => `<option value="${t}">${t}</option>`).join("");
  $("block-time-end").innerHTML = '<option value="">Solo la hora inicial</option>' + TIMES.map((t) => `<option value="${t}">${t}</option>`).join("");
  $("block-date").min = todayLocal();
  $("block-list").innerHTML = state.blocks.length ? state.blocks.map((b) => `<div data-block="${b.id}"><span><b>${formatDate(b.block_date)} · ${b.start_time.slice(0, 5)}</b> — ${escapeHtml(b.doctors?.full_name || "")}<small>${escapeHtml(b.reason || "Horario bloqueado")}</small></span>
    <button class="btn danger sm" type="button" data-unblock="${b.id}">Desbloquear</button></div>`).join("") : "<small>No hay horarios bloqueados próximamente.</small>";
}
$("block-form").addEventListener("submit", (e) => {
  e.preventDefault();
  withLock(e.target.querySelector("button[type=submit]"), async () => {
    // F29: bloquea un intervalo (una o varias franjas de 30 min). Se envía en un solo insert: si una franja falla, no se bloquea ninguna.
    const from = TIMES.indexOf($("block-time").value);
    const to = $("block-time-end").value ? TIMES.indexOf($("block-time-end").value) : from;
    if (to < from) return toast("La hora final del intervalo debe ser igual o posterior a la inicial.", true);
    const reason = $("block-reason").value.trim() || null;
    const rows = TIMES.slice(from, to + 1).map((t) => ({ doctor_id: $("block-doctor").value, block_date: $("block-date").value, start_time: `${t}:00`, reason }));
    const { error } = await db.from("blocked_slots").insert(rows);
    if (error) return toast((rows.length > 1 ? "No se bloqueó el intervalo. " : "") + friendlyError(error, "block"), true);
    e.target.reset();
    toast(rows.length === 1 ? "Horario bloqueado." : `Se bloquearon ${rows.length} horarios (${TIMES[from]}–${TIMES[to]}).`);
    await refreshViews();
  });
});
$("block-list").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-unblock]"); if (!b) return;
  const { error } = await db.from("blocked_slots").delete().eq("id", b.dataset.unblock);
  if (error) return toast(friendlyError(error), true);
  toast("Horario desbloqueado.");
  await refreshViews();
});

// ---------------------------------------------------------------- ADMINISTRADOR: reglas (F30)
function renderRules() {
  $("rule-min-booking").value = state.rules.min_hours_before_booking;
  $("rule-max-days").value = state.rules.max_days_ahead;
  $("rule-min-cancel").value = state.rules.min_hours_before_cancel;
}
$("rules-form").addEventListener("submit", (e) => {
  e.preventDefault();
  withLock(e.target.querySelector("button[type=submit]"), async () => {
    const values = { min_hours_before_booking: Number($("rule-min-booking").value), max_days_ahead: Number($("rule-max-days").value), min_hours_before_cancel: Number($("rule-min-cancel").value), updated_at: new Date().toISOString() };
    const { error } = await db.from("clinic_settings").update(values).eq("id", 1);
    if (error) return toast(friendlyError(error), true);
    toast("Reglas actualizadas.");
    await refreshViews();
  });
});

// ---------------------------------------------------------------- ADMINISTRADOR: especialidades (F14) y médicos (F15)
function renderCatalog() {
  $("service-list").innerHTML = state.services.map((s) => `<div data-service="${s.id}" class="${s.active ? "" : "inactive-item"}"><span><b>${escapeHtml(s.name)}</b><small>${s.active ? "Activa" : "Inactiva"}${s.description ? " · " + escapeHtml(s.description) : ""}</small></span>
    <span class="action-row"><button class="btn secondary sm" type="button" data-edit-service="${s.id}">Editar</button><button class="btn secondary sm" type="button" data-toggle-service="${s.id}">${s.active ? "Desactivar" : "Activar"}</button></span></div>`).join("") || "<small>No hay especialidades.</small>";
  $("doctor-list").innerHTML = state.doctors.map((d) => `<div data-doctor="${d.id}" class="${d.active ? "" : "inactive-item"}"><span><b>${escapeHtml(d.full_name)}</b><small>${escapeHtml(d.services?.name || "")} · ${d.active ? "Activo" : "Inactivo"}</small></span>
    <span class="action-row"><button class="btn secondary sm" type="button" data-edit-doctor="${d.id}">Editar</button><button class="btn secondary sm" type="button" data-toggle-doctor="${d.id}">${d.active ? "Desactivar" : "Activar"}</button></span></div>`).join("") || "<small>No hay médicos.</small>";
}
$("service-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = $("service-name").value.trim();
  if (!name) return toast("Ingresa el nombre de la especialidad.", true);
  withLock(e.target.querySelector("button[type=submit]"), async () => {
    const { error } = await db.from("services").insert({ name, description: $("service-description").value.trim() || null });
    if (error) return toast(friendlyError(error, "service"), true);
    e.target.reset(); toast("Especialidad registrada."); await refreshViews();
  });
});
$("doctor-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = $("doctor-name").value.trim();
  if (!name) return toast("Ingresa el nombre del médico.", true);
  withLock(e.target.querySelector("button[type=submit]"), async () => {
    const { error } = await db.from("doctors").insert({ full_name: name, service_id: $("doctor-service").value });
    if (error) return toast(friendlyError(error), true);
    e.target.reset(); toast("Médico registrado."); await refreshViews();
  });
});
async function toggle(table, id, label) {
  const list = table === "services" ? state.services : state.doctors;
  const item = list.find((x) => x.id === id); if (!item) return;
  const { error } = await db.from(table).update({ active: !item.active }).eq("id", id);
  if (error) return toast(friendlyError(error), true);
  toast(`${label} ${item.active ? (label === "Médico" ? "desactivado" : "desactivada") : (label === "Médico" ? "activado" : "activada")}.`);
  await refreshViews();
}
$("service-list").addEventListener("click", (e) => {
  const t = e.target.closest("[data-toggle-service]"); if (t) return toggle("services", t.dataset.toggleService, "Especialidad");
  const ed = e.target.closest("[data-edit-service]"); if (ed) openEdit("service", ed.dataset.editService);
});
$("doctor-list").addEventListener("click", (e) => {
  const t = e.target.closest("[data-toggle-doctor]"); if (t) return toggle("doctors", t.dataset.toggleDoctor, "Médico");
  const ed = e.target.closest("[data-edit-doctor]"); if (ed) openEdit("doctor", ed.dataset.editDoctor);
});
function openEdit(kind, id) {
  const isService = kind === "service";
  const item = (isService ? state.services : state.doctors).find((x) => x.id === id); if (!item) return;
  $("edit-kind").value = kind; $("edit-id").value = id;
  $("edit-title").textContent = isService ? "Editar especialidad" : "Editar médico";
  $("edit-name").value = isService ? item.name : item.full_name;
  $("edit-name").maxLength = isService ? 80 : 100;
  $("edit-extra-label").classList.toggle("hidden", !isService);
  $("edit-service-label").classList.toggle("hidden", isService);
  $("edit-description").value = isService ? item.description || "" : "";
  if (!isService) {
    $("edit-service").innerHTML = state.services.filter((s) => s.active || s.id === item.service_id).map((s) => `<option value="${s.id}" ${s.id === item.service_id ? "selected" : ""}>${escapeHtml(s.name)}</option>`).join("");
  }
  openModal("edit-modal");
}
$("edit-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const kind = $("edit-kind").value, id = $("edit-id").value, name = $("edit-name").value.trim();
  if (!name) return toast("El nombre es obligatorio.", true);
  withLock($("edit-submit"), async () => {
    const res = kind === "service"
      ? await db.from("services").update({ name, description: $("edit-description").value.trim() || null }).eq("id", id)
      : await db.from("doctors").update({ full_name: name, service_id: $("edit-service").value }).eq("id", id);
    if (res.error) return toast(friendlyError(res.error, kind), true);
    closeModal("edit-modal");
    toast(kind === "service" ? "Especialidad actualizada." : "Médico actualizado.");
    await refreshViews();
  });
});

// ---------------------------------------------------------------- inicio
async function init() {
  if (!supabaseReady) { $("setup-warning").classList.remove("hidden"); return; }
  try {
    const { data: { session } } = await db.auth.getSession();
    if (session) await handleSession(session.user); else showSignedOut();
    db.auth.onAuthStateChange((_event, session) => { if (!session) { state.user = null; state.profile = null; showSignedOut(); } });
  } catch (e) { toast(friendlyError(e), true); }
}
init();
