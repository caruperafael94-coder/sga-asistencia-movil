// CONFIGURACIÓN SUPABASE (Coloca aquí tu clave pública/anon de Supabase)
const SUPABASE_URL = "https://ahgivdlqlytmzvutvvej.supabase.co";
const SUPABASE_KEY = "sb_publishable_mE6a5e87JeRE5BOwDfBkgw_We1hYTj9";
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

let horaIngresoDocente = null;
let registrosActuales = {}; // { cedula: { nombre, estado, hora, metodo } }
let html5QrCode = null;
let ultimoCodigoLeido = "";
let tiempoUltimoEscaneo = 0;

// Monitor de conexión en tiempo real
window.addEventListener("online", actualizarEstadoRed);
window.addEventListener("offline", actualizarEstadoRed);

function actualizarEstadoRed() {
  const badge = document.getElementById("status-red");
  if (navigator.onLine) {
    badge.textContent = "● En línea";
    badge.className = "badge online";
    sincronizarColaOffline();
  } else {
    badge.textContent = "● Sin internet (Modo Aula Offline)";
    badge.className = "badge offline";
  }
  actualizarContadorCola();
}

function cambiarModoLogin(modo) {
  document.getElementById("tab-docente").classList.toggle("active", modo === "docente");
  document.getElementById("tab-rep").classList.toggle("active", modo === "representante");
  document.getElementById("form-docente").classList.toggle("hidden", modo !== "docente");
  document.getElementById("form-rep").classList.toggle("hidden", modo !== "representante");
}

// VER / OCULTAR CONTRASEÑA
function togglePassword(inputId, btn) {
  const inp = document.getElementById(inputId);
  const esOculto = inp.type === "password";
  inp.type = esOculto ? "text" : "password";
  btn.textContent = esOculto ? "🙈" : "👁";
}

// SONIDOS NATIVOS SIN INTERNET (WEB AUDIO API)
const audioCtx = new (window.AudioContext || window.webkitAudioContext)();

function reproducirSonidoQR(tipo) {
  if (audioCtx.state === "suspended") audioCtx.resume();
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.connect(gain);
  gain.connect(audioCtx.destination);

  const ahora = audioCtx.currentTime;
  if (tipo === "ok") {
    // Pitido doble agudo de confirmación
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, ahora);
    osc.frequency.setValueAtTime(1320, ahora + 0.1);
    gain.gain.setValueAtTime(0.3, ahora);
    gain.gain.exponentialRampToValueAtTime(0.01, ahora + 0.25);
    osc.start(ahora);
    osc.stop(ahora + 0.25);
    if (navigator.vibrate) navigator.vibrate(80);
  } else {
    // Zumbido grave de error
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(220, ahora);
    osc.frequency.linearRampToValueAtTime(140, ahora + 0.35);
    gain.gain.setValueAtTime(0.35, ahora);
    gain.gain.exponentialRampToValueAtTime(0.01, ahora + 0.38);
    osc.start(ahora);
    osc.stop(ahora + 0.38);
    if (navigator.vibrate) navigator.vibrate([150, 80, 150]);
  }
}

// LOGIN DOCENTE (Normaliza V21363822 -> V-21363822 y soporta caché offline)
async function loginDocente(e) {
  e.preventDefault();
  let rawUser = document.getElementById("doc-user").value.trim().toUpperCase();
  const pass = document.getElementById("doc-pass").value.trim();

  let cedulaFormateada = rawUser;
  if (/^[VE]\d+$/.test(rawUser)) {
    cedulaFormateada = rawUser[0] + "-" + rawUser.slice(1);
  }

  if (navigator.onLine) {
    const { data, error } = await sb
      .from("usuarios")
      .select("*")
      .or(`cedula.eq.${cedulaFormateada},cedula.eq.${rawUser},nombre_completo.ilike.${rawUser}`)
      .limit(1);

    if (error) {
      return alert("Error de conexión o permisos RLS en Supabase: " + error.message);
    }
    if (!data || data.length === 0) {
      return alert(`Usuario no encontrado (${cedulaFormateada}). Verifica que exista en la tabla usuarios.`);
    }

    const usuarioEncontrado = data[0];
    localStorage.setItem("sga_sesion_docente", JSON.stringify(usuarioEncontrado));
    await descargarCatalogoOffline();
    abrirPanelDocente(usuarioEncontrado);
  } else {
    const cached = JSON.parse(localStorage.getItem("sga_sesion_docente") || "null");
    if (cached && (cached.cedula === cedulaFormateada || cached.cedula === rawUser)) {
      abrirPanelDocente(cached);
    } else {
      alert("Sin conexión: debes iniciar sesión una primera vez con internet para descargar las listas.");
    }
  }
}

// DESCARGAR ESTUDIANTES DETECTANDO AUTOMÁTICAMENTE LOS NOMBRES DE COLUMNAS
async function descargarCatalogoOffline() {
  const { data: estudiantes, error } = await sb.from("estudiantes").select("*");
  if (error) {
    alert("Error leyendo estudiantes: " + error.message);
    return;
  }
  if (estudiantes && estudiantes.length > 0) {
    const normalizados = estudiantes
      .filter(e => !e.estatus || String(e.estatus).toLowerCase() === "activo")
      .map(e => ({
        cedula: String(e.cedula || e.cedula_estudiante || "").trim(),
        nombre: e.apellidos_nombres || e.nombre_completo || `${e.apellidos || ""} ${e.nombres || ""}`.trim(),
        anio: String(e.anio_nivel || e.anio || e.grado || e.curso || "Sin Año").trim(),
        seccion: String(e.seccion || e.ambiente || "U").trim()
      }))
      .filter(e => e.cedula !== "");

    localStorage.setItem("sga_estudiantes_cache", JSON.stringify(normalizados));
  }
}

function abrirPanelDocente(docente) {
  document.getElementById("view-login").classList.add("hidden");
  document.getElementById("view-docente").classList.remove("hidden");
  document.getElementById("doc-nombre").textContent = docente.nombre_completo || docente.cedula;

  const estudiantes = JSON.parse(localStorage.getItem("sga_estudiantes_cache") || "[]");
  const seccionesUnicas = [...new Set(estudiantes.map(e => `${e.anio}|${e.seccion}`))].sort();
  const sel = document.getElementById("sel-seccion");

  if (seccionesUnicas.length === 0) {
    sel.innerHTML = `<option value="">Sin estudiantes activos en Supabase</option>`;
    return;
  }

  sel.innerHTML = seccionesUnicas.map(s => {
    const [anio, sec] = s.split("|");
    return `<option value="${s}">${anio} - Sección/Ambiente ${sec}</option>`;
  }).join("");
  cargarEstudiantesSeccion();
}

function cargarEstudiantesSeccion() {
  const val = document.getElementById("sel-seccion").value;
  if (!val) return;
  const [anio, sec] = val.split("|");
  const estudiantes = JSON.parse(localStorage.getItem("sga_estudiantes_cache") || "[]");
  const filtrados = estudiantes.filter(e => e.anio === anio && e.seccion === sec);

  registrosActuales = {};
  filtrados.forEach(est => {
    registrosActuales[est.cedula] = { nombre: est.nombre, estado: "I", hora: null, metodo: "MANUAL" };
  });
  renderizarListaAlumnos();
}

// BOTÓN: "YA ESTOY EN CLASE" (Sella inicio y calcula +10 min de tolerancia estudiantil)
function iniciarClasePresencial() {
  if (audioCtx.state === "suspended") audioCtx.resume();
  horaIngresoDocente = new Date();
  const limite = new Date(horaIngresoDocente.getTime() + 10 * 60000);

  document.getElementById("box-inicio-clase").classList.add("hidden");
  document.getElementById("box-clase-activa").classList.remove("hidden");
  document.getElementById("panel-escaner").classList.remove("hidden");

  document.getElementById("lbl-hora-docente").textContent = horaIngresoDocente.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  document.getElementById("lbl-hora-limite").textContent = limite.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  iniciarCamaraQR();
}

function iniciarCamaraQR() {
  html5QrCode = new Html5Qrcode("reader");
  html5QrCode.start(
    { facingMode: "environment" },
    { fps: 10, qrbox: { width: 220, height: 220 } },
    (decodedText) => procesarLecturaQR(decodedText),
    () => {}
  ).catch(err => console.warn("Cámara no disponible:", err));
}

function procesarLecturaQR(texto) {
  const ahoraMs = Date.now();
  if (texto === ultimoCodigoLeido && (ahoraMs - tiempoUltimoEscaneo) < 2500) return;
  ultimoCodigoLeido = texto;
  tiempoUltimoEscaneo = ahoraMs;

  const cedula = texto.includes("|") ? texto.split("|")[1].trim() : texto.trim();

  if (!registrosActuales[cedula]) {
    reproducirSonidoQR("error");
    const box = document.getElementById("ultimo-escaneo");
    box.style.background = "#fee2e2";
    box.style.color = "#991b1b";
    box.textContent = `❌ ERROR: Carnet (${cedula}) no pertenece a esta sección.`;
    return;
  }

  const ahora = new Date();
  const diffMin = Math.floor((ahora - horaIngresoDocente) / 60000);
  const estado = diffMin <= 10 ? "P" : "R";

  registrosActuales[cedula].estado = estado;
  registrosActuales[cedula].hora = ahora.toISOString();
  registrosActuales[cedula].metodo = "QR";

  reproducirSonidoQR("ok");
  const box = document.getElementById("ultimo-escaneo");
  box.style.background = "#dcfce7";
  box.style.color = "#166534";
  box.textContent = `✔ ${registrosActuales[cedula].nombre} → ${estado === "P" ? "PRESENTE" : "RETARDO (" + diffMin + " min)"}`;
  renderizarListaAlumnos();
}

function renderizarListaAlumnos() {
  const cont = document.getElementById("lista-alumnos");
  cont.innerHTML = Object.entries(registrosActuales).map(([ced, info]) => `
    <div class="student-item">
      <span>${info.nombre}</span>
      <button class="pill ${info.estado}" onclick="alternarEstadoManual('${ced}')">${info.estado}</button>
    </div>
  `).join("");
}

function alternarEstadoManual(cedula) {
  const orden = ["P", "R", "I", "J"];
  const actual = registrosActuales[cedula].estado;
  registrosActuales[cedula].estado = orden[(orden.indexOf(actual) + 1) % orden.length];
  registrosActuales[cedula].metodo = "MANUAL";
  renderizarListaAlumnos();
}

// GUARDAR EN COLA OFFLINE Y SINCRONIZAR CON SUPABASE
async function finalizarYGuardarPase() {
  const docente = JSON.parse(localStorage.getItem("sga_sesion_docente"));
  const [anio_nivel, seccion] = document.getElementById("sel-seccion").value.split("|");
  const asignatura = document.getElementById("inp-asignatura").value.trim() || "Sin especificar";

  const paquete = {
    fecha: new Date().toISOString().split("T")[0],
    usuario_id: docente.cedula || docente.usuario,
    asignatura_id: asignatura,
    anio_nivel,
    seccion,
    hora_ingreso_docente: horaIngresoDocente.toISOString(),
    registros: registrosActuales
  };

  const cola = JSON.parse(localStorage.getItem("sga_cola_asistencia") || "[]");
  cola.push(paquete);
  localStorage.setItem("sga_cola_asistencia", JSON.stringify(cola));

  if (html5QrCode) await html5QrCode.stop().catch(() => {});
  alert("Pase de lista guardado en el dispositivo.");
  actualizarContadorCola();
  if (navigator.onLine) await sincronizarColaOffline();
}

function actualizarContadorCola() {
  const cola = JSON.parse(localStorage.getItem("sga_cola_asistencia") || "[]");
  const btn = document.getElementById("btn-sync");
  document.getElementById("cola-count").textContent = cola.length;
  btn.classList.toggle("hidden", cola.length === 0);
}

async function sincronizarColaOffline() {
  const cola = JSON.parse(localStorage.getItem("sga_cola_asistencia") || "[]");
  if (cola.length === 0 || !navigator.onLine) return;

  const pendientes = [];
  for (const item of cola) {
    const { data: sesion, error } = await sb.from("sesiones_clase").insert({
      anio_escolar: "2026-2027",
      fecha: item.fecha,
      usuario_id: item.usuario_id,
      asignatura_id: item.asignatura_id,
      anio_nivel: item.anio_nivel,
      seccion: item.seccion,
      bloque_numero: 1,
      hora_inicio_programada: item.hora_ingreso_docente.split("T")[1].slice(0, 8),
      hora_ingreso_docente: item.hora_ingreso_docente,
      sincronizado_offline: true
    }).select().single();

    if (error || !sesion) {
      pendientes.push(item);
      continue;
    }

    const filas = Object.entries(item.registros).map(([ced, r]) => ({
      sesion_id: sesion.id,
      estudiante_cedula: ced,
      anio_escolar: "2026-2027",
      fecha: item.fecha,
      estado: r.estado,
      hora_escaneo: r.hora,
      metodo_registro: r.metodo
    }));

    await sb.from("asistencias_estudiantes").insert(filas);
  }

  localStorage.setItem("sga_cola_asistencia", JSON.stringify(pendientes));
  actualizarContadorCola();
  if (pendientes.length === 0) alert("✔ Todos los registros offline fueron sincronizados con Supabase.");
}

// LOGIN REPRESENTANTE
async function loginRepresentante(e) {
  e.preventDefault();
  const cedRep = document.getElementById("rep-cedula").value.trim();

  const { data: alertas } = await sb.from("notificaciones_app")
    .select("*")
    .eq("destinatario_id", cedRep)
    .order("created_at", { ascending: false })
    .limit(20);

  document.getElementById("view-login").classList.add("hidden");
  document.getElementById("view-representante").classList.remove("hidden");
  document.getElementById("rep-nombre").textContent = `Representante (${cedRep})`;

  const cont = document.getElementById("lista-notificaciones");
  cont.innerHTML = (alertas && alertas.length)
    ? alertas.map(a => `<div class="alert-box"><strong>${a.titulo}</strong><p>${a.mensaje}</p><small>${a.fecha_evento}</small></div>`).join("")
    : "<p>No hay alertas de inasistencia o retardo registradas para este estudiante.</p>";
}

function cerrarSesion() {
  location.reload();
}

actualizarEstadoRed();