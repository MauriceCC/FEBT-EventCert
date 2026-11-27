// Utilidades compartidas por todas las páginas.

/** fetch a la API con JSON; lanza Error con el mensaje del servidor. */
async function api(path, { method = 'GET', body, form } = {}) {
  const opts = { method, headers: {}, credentials: 'same-origin' };
  if (form) opts.body = form;
  else if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || data.message || `Error ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const DAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

/** "2026-12-12T18:00" -> "sábado 12 de diciembre de 2026, 18:00" */
function formatEventDate(value, withDay = true) {
  const m = String(value).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return value;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const day = withDay ? `${DAYS[d.getDay()]} ` : '';
  return `${day}${Number(m[3])} de ${MONTHS[Number(m[2]) - 1]} de ${m[1]}, ${m[4]}:${m[5]}`;
}

function formatTime(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' });
}

let toastTimer;
function toast(message) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

function showAlert(el, type, message) {
  el.className = `alert ${type}`;
  el.textContent = message;
  el.classList.remove('hidden');
}

/** Barra superior común. */
function renderTopbar({ organizer } = {}) {
  const header = document.createElement('header');
  header.className = 'topbar';
  header.innerHTML = `
    <div class="topbar-inner">
      <a class="brand" href="/"><span class="brand-mark">EC</span> EventCert</a>
      <nav>
        <a href="/verificar">Verificar certificado</a>
        ${organizer
          ? `<a href="/panel">Mis eventos</a><button class="link" id="logout">Salir</button>`
          : `<a href="/ingresar">Soy organizador</a>`}
      </nav>
    </div>`;
  document.body.prepend(header);
  header.querySelector('#logout')?.addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' });
    location.href = '/';
  });

  if (!document.querySelector('footer.site')) {
    const footer = document.createElement('footer');
    footer.className = 'site';
    footer.textContent = 'EventCert · Prototipo PMV · Arequipa, 2026';
    document.body.appendChild(footer);
  }
}

/** Devuelve el organizador con sesión o redirige a /ingresar. */
async function requireOrganizer() {
  try {
    return await api('/api/me');
  } catch {
    location.href = `/ingresar?volver=${encodeURIComponent(location.pathname)}`;
    return new Promise(() => {});
  }
}

/** Último segmento de la ruta, p. ej. /ticket/TABC -> TABC */
const pathParam = () => decodeURIComponent(location.pathname.split('/').filter(Boolean).pop() || '');
