const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');
const QRCode = require('qrcode');

const { db, transaction, UPLOADS_DIR } = require('./db');
const {
  ticketCode, certificateCode, slugify, hashPassword, verifyPassword,
  parseCookies, baseUrl, extractCode, HttpError,
} = require('./util');
const { generateCertificatePdf, formatDate } = require('./certificates');
const { sendMail } = require('./mailer');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const SESSION_COOKIE = 'ec_session';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DNI_RE = /^[0-9A-Za-z]{8,12}$/;

const app = express();
app.set('trust proxy', true);
app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: false }));

// ---------------------------------------------------------------- subida de plantillas
const TEMPLATE_MIMES = { 'image/png': '.png', 'image/jpeg': '.jpg', 'application/pdf': '.pdf' };
const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOADS_DIR,
    filename: (_req, file, cb) => cb(null, crypto.randomUUID() + TEMPLATE_MIMES[file.mimetype]),
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (TEMPLATE_MIMES[file.mimetype]) cb(null, true);
    else cb(new HttpError(400, 'La plantilla debe ser PNG, JPG o PDF.'));
  },
});

function removeUpload(filename) {
  if (filename) fs.rm(path.join(UPLOADS_DIR, filename), { force: true }, () => {});
}

// ---------------------------------------------------------------- sesión del organizador
function currentOrganizer(req) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (!token) return null;
  return db.prepare(`
    SELECT o.id, o.name, o.email, o.plan FROM sessions s
    JOIN organizers o ON o.id = s.organizer_id WHERE s.token = ?`).get(token) || null;
}

function requireAuth(req, _res, next) {
  const organizer = currentOrganizer(req);
  if (!organizer) return next(new HttpError(401, 'Inicia sesión para continuar.'));
  req.organizer = organizer;
  next();
}

function startSession(req, res, organizerId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token, organizer_id) VALUES (?, ?)').run(token, organizerId);
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: 30 * 24 * 3600 * 1000, path: '/',
  });
}

function ownEvent(req) {
  const event = db.prepare('SELECT * FROM events WHERE id = ? AND organizer_id = ?')
    .get(Number(req.params.id), req.organizer.id);
  if (!event) throw new HttpError(404, 'Evento no encontrado.');
  return event;
}

const clean = (v, max = 200) => String(v ?? '').trim().slice(0, max);

// ---------------------------------------------------------------- autenticación
app.post('/api/auth/register', (req, res) => {
  const name = clean(req.body.name, 120);
  const email = clean(req.body.email, 160).toLowerCase();
  const password = String(req.body.password || '');
  if (!name) throw new HttpError(400, 'Ingresa el nombre del organizador o academia.');
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Ingresa un correo válido.');
  if (password.length < 8) throw new HttpError(400, 'La contraseña debe tener al menos 8 caracteres.');
  if (db.prepare('SELECT 1 FROM organizers WHERE email = ?').get(email)) {
    throw new HttpError(409, 'Ya existe una cuenta con ese correo.');
  }
  const { lastInsertRowid } = db.prepare(
    'INSERT INTO organizers (name, email, password_hash) VALUES (?, ?, ?)',
  ).run(name, email, hashPassword(password));
  startSession(req, res, Number(lastInsertRowid));
  res.status(201).json({ id: Number(lastInsertRowid), name, email, plan: 'gratuito' });
});

app.post('/api/auth/login', (req, res) => {
  const email = clean(req.body.email, 160).toLowerCase();
  const row = db.prepare('SELECT * FROM organizers WHERE email = ?').get(email);
  if (!row || !verifyPassword(String(req.body.password || ''), row.password_hash)) {
    throw new HttpError(401, 'Correo o contraseña incorrectos.');
  }
  startSession(req, res, row.id);
  res.json({ id: row.id, name: row.name, email: row.email, plan: row.plan });
});

app.post('/api/auth/logout', (req, res) => {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.json({ ok: true });
});

app.get('/api/me', requireAuth, (req, res) => res.json(req.organizer));

// ---------------------------------------------------------------- eventos (organizador)
const EVENT_STATS = `
  (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id) AS registered,
  (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id AND r.attended_at IS NOT NULL) AS attended,
  (SELECT COUNT(*) FROM certificates c JOIN registrations r ON r.id = c.registration_id WHERE r.event_id = e.id) AS certificates,
  (SELECT COUNT(*) FROM certificates c JOIN registrations r ON r.id = c.registration_id WHERE r.event_id = e.id AND c.downloads > 0) AS downloaded,
  (SELECT COALESCE(SUM(c.verifications), 0) FROM certificates c JOIN registrations r ON r.id = c.registration_id WHERE r.event_id = e.id) AS verifications`;

function eventPayload(req, event) {
  return {
    ...event,
    has_template: Boolean(event.template_file),
    template_file: undefined,
    public_url: `${baseUrl(req)}/e/${event.slug}`,
  };
}

app.get('/api/events', requireAuth, (req, res) => {
  const rows = db.prepare(`SELECT e.*, ${EVENT_STATS} FROM events e
    WHERE e.organizer_id = ? ORDER BY e.starts_at DESC`).all(req.organizer.id);
  res.json(rows.map((e) => eventPayload(req, e)));
});

function readEventFields(body) {
  const name = clean(body.name, 120);
  const startsAt = clean(body.starts_at, 16);
  const place = clean(body.place, 160);
  const description = clean(body.description, 1500);
  const capacity = Number.parseInt(body.capacity, 10);
  if (!name) throw new HttpError(400, 'Ingresa el nombre del evento.');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(startsAt)) throw new HttpError(400, 'Ingresa la fecha y hora del evento.');
  if (!place) throw new HttpError(400, 'Ingresa el lugar o enlace del evento.');
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 5000) {
    throw new HttpError(400, 'Los cupos deben ser un número entre 1 y 5000.');
  }
  return { name, startsAt, place, description, capacity };
}

app.post('/api/events', requireAuth, upload.single('template'), (req, res) => {
  let fields;
  try {
    fields = readEventFields(req.body);
  } catch (err) {
    removeUpload(req.file?.filename);
    throw err;
  }
  const slug = slugify(fields.name);
  const { lastInsertRowid } = db.prepare(`
    INSERT INTO events (organizer_id, slug, name, description, starts_at, place, capacity, template_file, template_mime)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    req.organizer.id, slug, fields.name, fields.description, fields.startsAt, fields.place,
    fields.capacity, req.file?.filename ?? null, req.file?.mimetype ?? null,
  );
  const event = db.prepare('SELECT * FROM events WHERE id = ?').get(Number(lastInsertRowid));
  res.status(201).json(eventPayload(req, event));
});

app.get('/api/events/:id', requireAuth, (req, res) => {
  ownEvent(req);
  const event = db.prepare(`SELECT e.*, ${EVENT_STATS} FROM events e WHERE e.id = ?`).get(Number(req.params.id));
  const registrations = db.prepare(`
    SELECT r.id, r.full_name, r.dni, r.email, r.ticket_code, r.created_at, r.attended_at,
           c.code AS certificate_code, c.downloads, c.verifications
    FROM registrations r LEFT JOIN certificates c ON c.registration_id = r.id
    WHERE r.event_id = ? ORDER BY r.full_name COLLATE NOCASE`).all(event.id);
  res.json({ ...eventPayload(req, event), registrations });
});

app.put('/api/events/:id', requireAuth, (req, res) => {
  const event = ownEvent(req);
  const fields = readEventFields({ ...event, ...req.body });
  db.prepare(`UPDATE events SET name = ?, description = ?, starts_at = ?, place = ?, capacity = ? WHERE id = ?`)
    .run(fields.name, fields.description, fields.startsAt, fields.place, fields.capacity, event.id);
  res.json(eventPayload(req, db.prepare('SELECT * FROM events WHERE id = ?').get(event.id)));
});

app.put('/api/events/:id/template', requireAuth, upload.single('template'), (req, res) => {
  let event;
  try {
    event = ownEvent(req);
  } catch (err) {
    removeUpload(req.file?.filename);
    throw err;
  }
  if (!req.file) throw new HttpError(400, 'Selecciona un archivo de plantilla.');
  db.prepare('UPDATE events SET template_file = ?, template_mime = ? WHERE id = ?')
    .run(req.file.filename, req.file.mimetype, event.id);
  removeUpload(event.template_file);
  res.json({ ok: true });
});

app.delete('/api/events/:id/template', requireAuth, (req, res) => {
  const event = ownEvent(req);
  db.prepare('UPDATE events SET template_file = NULL, template_mime = NULL WHERE id = ?').run(event.id);
  removeUpload(event.template_file);
  res.json({ ok: true });
});

// Vista previa del certificado con datos de ejemplo.
app.get('/api/events/:id/certificate-preview', requireAuth, async (req, res) => {
  const event = ownEvent(req);
  const pdf = await generateCertificatePdf({
    event,
    organizer: req.organizer,
    registration: { full_name: 'María Quispe Mamani' },
    certificate: { code: 'EC-DEMO-0000-0000' },
    verifyUrl: `${baseUrl(req)}/verificar/EC-DEMO-0000-0000`,
  });
  res.type('application/pdf').set('Content-Disposition', 'inline; filename="vista-previa.pdf"').send(Buffer.from(pdf));
});

// ---------------------------------------------------------------- asistencia con QR
function checkIn(event, registration) {
  if (!registration) return { status: 'no_encontrado', message: 'Código no válido: no corresponde a ninguna inscripción.' };
  if (registration.event_id !== event.id) {
    return { status: 'otro_evento', message: 'Este QR pertenece a otro evento.' };
  }
  const now = new Date().toISOString();
  // UPDATE condicional: aunque dos celulares escaneen a la vez, solo uno registra.
  const { changes } = db.prepare('UPDATE registrations SET attended_at = ? WHERE id = ? AND attended_at IS NULL')
    .run(now, registration.id);
  const attendee = { id: registration.id, full_name: registration.full_name, dni: registration.dni };
  if (changes === 0) {
    const { attended_at } = db.prepare('SELECT attended_at FROM registrations WHERE id = ?').get(registration.id);
    return { status: 'duplicado', message: `${registration.full_name} ya registró su asistencia.`, attended_at, attendee };
  }
  return { status: 'ok', message: `${registration.full_name} — asistencia registrada`, attended_at: now, attendee };
}

function attendanceCount(eventId) {
  return db.prepare('SELECT COUNT(*) AS n FROM registrations WHERE event_id = ? AND attended_at IS NOT NULL').get(eventId).n;
}

app.post('/api/events/:id/checkin', requireAuth, (req, res) => {
  const event = ownEvent(req);
  const code = extractCode(req.body.code);
  const registration = db.prepare('SELECT * FROM registrations WHERE ticket_code = ?').get(code);
  const result = checkIn(event, registration);
  res.status(result.status === 'ok' ? 200 : result.status === 'duplicado' ? 409 : 404)
    .json({ ...result, attended: attendanceCount(event.id) });
});

// Registro manual (asistente sin celular o QR dañado).
app.post('/api/events/:id/registrations/:rid/checkin', requireAuth, (req, res) => {
  const event = ownEvent(req);
  const registration = db.prepare('SELECT * FROM registrations WHERE id = ? AND event_id = ?')
    .get(Number(req.params.rid), event.id);
  const result = checkIn(event, registration);
  res.status(result.status === 'ok' ? 200 : result.status === 'duplicado' ? 409 : 404)
    .json({ ...result, attended: attendanceCount(event.id) });
});

// ---------------------------------------------------------------- emisión de certificados
app.post('/api/events/:id/certificates', requireAuth, (req, res) => {
  const event = ownEvent(req);
  const started = Date.now();
  // Solo quienes tienen asistencia confirmada y aún no tienen certificado.
  const pending = db.prepare(`
    SELECT r.* FROM registrations r LEFT JOIN certificates c ON c.registration_id = r.id
    WHERE r.event_id = ? AND r.attended_at IS NOT NULL AND c.id IS NULL`).all(event.id);

  const issued = transaction(() => {
    const insert = db.prepare('INSERT INTO certificates (registration_id, code) VALUES (?, ?)');
    const out = pending.map((r) => {
      const code = certificateCode();
      insert.run(r.id, code);
      return { ...r, code };
    });
    if (out.length && !event.certs_issued_at) {
      db.prepare('UPDATE events SET certs_issued_at = ? WHERE id = ?').run(new Date().toISOString(), event.id);
    }
    return out;
  });

  const base = baseUrl(req);
  for (const r of issued) {
    sendMail({
      to: r.email,
      subject: `Tu certificado de "${event.name}"`,
      text: `Hola ${r.full_name}:\n\nTu certificado de asistencia a "${event.name}" ya está disponible.\n`
        + `Descárgalo aquí: ${base}/certificados/${r.code}.pdf\n`
        + `Cualquier persona puede verificarlo en: ${base}/verificar/${r.code}\n\n${req.organizer.name} · EventCert`,
    });
  }

  const total = db.prepare(`SELECT COUNT(*) AS n FROM certificates c JOIN registrations r ON r.id = c.registration_id
    WHERE r.event_id = ?`).get(event.id).n;
  res.json({ issued: issued.length, total, elapsed_ms: Date.now() - started });
});

// ---------------------------------------------------------------- páginas públicas (API)
app.get('/api/public/events/:slug', (req, res) => {
  const event = db.prepare(`
    SELECT e.id, e.slug, e.name, e.description, e.starts_at, e.place, e.capacity, o.name AS organizer,
      (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id) AS registered
    FROM events e JOIN organizers o ON o.id = e.organizer_id WHERE e.slug = ?`).get(req.params.slug);
  if (!event) throw new HttpError(404, 'Evento no encontrado.');
  res.json({ ...event, id: undefined, spots_left: Math.max(0, event.capacity - event.registered) });
});

app.post('/api/public/events/:slug/register', async (req, res) => {
  const event = db.prepare(`SELECT e.*, o.name AS organizer FROM events e
    JOIN organizers o ON o.id = e.organizer_id WHERE e.slug = ?`).get(req.params.slug);
  if (!event) throw new HttpError(404, 'Evento no encontrado.');

  const fullName = clean(req.body.full_name, 120).replace(/\s+/g, ' ');
  const dni = clean(req.body.dni, 12).toUpperCase();
  const email = clean(req.body.email, 160).toLowerCase();
  const consent = req.body.consent === true || req.body.consent === 'true' || req.body.consent === 'on';
  if (fullName.length < 3) throw new HttpError(400, 'Ingresa tus nombres y apellidos.');
  if (!DNI_RE.test(dni)) throw new HttpError(400, 'Ingresa un DNI válido (8 dígitos) o carné de extranjería.');
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Ingresa un correo válido.');
  if (!consent) throw new HttpError(400, 'Debes aceptar el tratamiento de tus datos personales (Ley 29733).');

  const code = ticketCode();
  transaction(() => {
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM registrations WHERE event_id = ?').get(event.id);
    if (n >= event.capacity) throw new HttpError(409, 'Lo sentimos, ya no hay cupos disponibles.');
    if (db.prepare('SELECT 1 FROM registrations WHERE event_id = ? AND dni = ?').get(event.id, dni)) {
      throw new HttpError(409, 'Este DNI ya está inscrito en el evento. Revisa tu correo para ver tu QR.');
    }
    db.prepare(`INSERT INTO registrations (event_id, full_name, dni, email, ticket_code, consent_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(event.id, fullName, dni, email, code, new Date().toISOString());
  });

  const ticketUrl = `${baseUrl(req)}/ticket/${code}`;
  const qrPng = await QRCode.toBuffer(code, { type: 'png', margin: 2, width: 320 });
  sendMail({
    to: email,
    subject: `Tu QR de ingreso: ${event.name}`,
    text: `Hola ${fullName}:\n\nTe inscribiste en "${event.name}" (${formatDate(event.starts_at)}, ${event.place}).\n`
      + `Muestra este QR en el ingreso: ${ticketUrl}\n\n${event.organizer} · EventCert`,
    html: `<p>Hola ${escapeHtml(fullName)}:</p><p>Te inscribiste en <b>${escapeHtml(event.name)}</b>
      (${formatDate(event.starts_at)}, ${escapeHtml(event.place)}).</p>
      <p>Muestra este QR en el ingreso:</p><p><img src="cid:qr" width="220" alt="QR ${code}"></p>
      <p>Código: <b>${code}</b> · <a href="${ticketUrl}">Ver mi entrada</a></p>`,
    attachments: [{ filename: 'qr.png', content: qrPng, cid: 'qr' }],
  });

  res.status(201).json({ ticket_code: code, ticket_url: ticketUrl });
});

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

app.get('/api/public/tickets/:code', async (req, res) => {
  const row = db.prepare(`
    SELECT r.full_name, r.ticket_code, r.attended_at, e.name AS event_name, e.starts_at, e.place,
           o.name AS organizer, c.code AS certificate_code
    FROM registrations r JOIN events e ON e.id = r.event_id JOIN organizers o ON o.id = e.organizer_id
    LEFT JOIN certificates c ON c.registration_id = r.id
    WHERE r.ticket_code = ?`).get(extractCode(req.params.code));
  if (!row) throw new HttpError(404, 'Entrada no encontrada.');
  const qr = await QRCode.toDataURL(row.ticket_code, { margin: 2, width: 320 });
  res.json({ ...row, qr });
});

app.get('/api/public/verify/:code', (req, res) => {
  const code = extractCode(req.params.code);
  const row = db.prepare(`
    SELECT c.id, c.code, c.issued_at, r.full_name, r.dni, e.name AS event_name, e.starts_at, e.place, o.name AS organizer
    FROM certificates c JOIN registrations r ON r.id = c.registration_id
    JOIN events e ON e.id = r.event_id JOIN organizers o ON o.id = e.organizer_id
    WHERE c.code = ?`).get(code);
  if (!row) return res.status(404).json({ valid: false, code, message: 'Certificado no válido.' });
  db.prepare('UPDATE certificates SET verifications = verifications + 1 WHERE id = ?').run(row.id);
  res.json({
    valid: true,
    code: row.code,
    holder: row.full_name,
    // DNI parcialmente oculto: protege el dato personal y aún ayuda a confirmar identidad.
    dni: row.dni.replace(/^(.*)(.{3})$/, (_m, a, b) => '•'.repeat(a.length) + b),
    event: row.event_name,
    date: formatDate(row.starts_at),
    place: row.place,
    organizer: row.organizer,
    issued_at: row.issued_at,
  });
});

// ---------------------------------------------------------------- descarga del certificado
app.get('/certificados/:file', async (req, res) => {
  const code = extractCode(req.params.file.replace(/\.pdf$/i, ''));
  const row = db.prepare(`
    SELECT c.id AS cert_id, c.code, r.full_name, e.*, o.name AS org_name, o.plan AS org_plan
    FROM certificates c JOIN registrations r ON r.id = c.registration_id
    JOIN events e ON e.id = r.event_id JOIN organizers o ON o.id = e.organizer_id
    WHERE c.code = ?`).get(code);
  if (!row) return res.status(404).sendFile(path.join(PUBLIC_DIR, '404.html'));
  const pdf = await generateCertificatePdf({
    event: row,
    organizer: { name: row.org_name, plan: row.org_plan },
    registration: { full_name: row.full_name },
    certificate: { code: row.code },
    verifyUrl: `${baseUrl(req)}/verificar/${row.code}`,
  });
  // No contamos como descarga la vista previa que abre el organizador desde su panel.
  if (req.query.origen !== 'panel') {
    db.prepare('UPDATE certificates SET downloads = downloads + 1 WHERE id = ?').run(row.cert_id);
  }
  const filename = `certificado-${row.code}.pdf`;
  res.type('application/pdf').set('Content-Disposition', `inline; filename="${filename}"`).send(Buffer.from(pdf));
});

// ---------------------------------------------------------------- páginas HTML
const page = (file) => (_req, res) => res.sendFile(path.join(PUBLIC_DIR, file));
app.get('/', page('index.html'));
app.get('/ingresar', page('ingresar.html'));
app.get('/panel', page('panel.html'));
app.get('/panel/eventos/:id', page('evento.html'));
app.get('/e/:slug', page('inscripcion.html'));
app.get('/ticket/:code', page('ticket.html'));
app.get('/verificar', page('verificar.html'));
app.get('/verificar/:code', page('verificar.html'));
app.get('/vendor/html5-qrcode.min.js', (_req, res) => {
  res.sendFile(require.resolve('html5-qrcode/html5-qrcode.min.js'));
});
app.use(express.static(PUBLIC_DIR, { index: false }));

// ---------------------------------------------------------------- errores
app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Ruta no encontrada.')));
app.use((_req, res) => res.status(404).sendFile(path.join(PUBLIC_DIR, '404.html')));

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  let status = err.status || 500;
  let message = err.message;
  if (err instanceof multer.MulterError) {
    status = 400;
    message = err.code === 'LIMIT_FILE_SIZE' ? 'La plantilla no debe superar 5 MB.' : 'Archivo no válido.';
  } else if (status === 500) {
    console.error(err);
    message = 'Ocurrió un error inesperado. Intenta nuevamente.';
  }
  res.status(status).json({ error: message });
});

module.exports = app;
