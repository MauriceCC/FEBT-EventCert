// Pruebas de los criterios de aceptación del PMV (sección 3.3 del informe).
// Ejecutar con: npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'eventcert-test-'));

const app = require('../server/app');
const { db } = require('../server/db');

let server;
let base;
let cookie = '';

async function call(method, url, body, { auth = true, form } = {}) {
  const headers = {};
  if (auth && cookie) headers.cookie = cookie;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(base + url, { method, headers, body: payload });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, data, type };
}

before(async () => {
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  db.close();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
});

let event;
const tickets = [];

test('1. Publicar evento e inscripción', async () => {
  const reg = await call('POST', '/api/auth/register', { name: 'Academia Prueba', email: 'org@prueba.pe', password: 'clave-segura' });
  assert.equal(reg.status, 201);

  const t0 = Date.now();
  const created = await call('POST', '/api/events', {
    name: 'Taller de prueba', starts_at: '2026-12-12T18:00', place: 'Arequipa', capacity: 60,
  });
  assert.equal(created.status, 201);
  assert.ok(Date.now() - t0 < 5 * 60 * 1000, 'crear el evento toma menos de 5 minutos');
  event = created.data;
  assert.match(event.public_url, /\/e\//);

  const pub = await call('GET', `/api/public/events/${event.slug}`, undefined, { auth: false });
  assert.equal(pub.status, 200);
  assert.equal(pub.data.spots_left, 60);

  // Sin consentimiento (Ley 29733) no se inscribe.
  const noConsent = await call('POST', `/api/public/events/${event.slug}/register`,
    { full_name: 'Sin Consentimiento', dni: '79999999', email: 'x@x.pe', consent: false }, { auth: false });
  assert.equal(noConsent.status, 400);

  for (let i = 0; i < 50; i++) {
    const r = await call('POST', `/api/public/events/${event.slug}/register`, {
      full_name: `Participante Número ${i + 1}`, dni: String(70000000 + i), email: `p${i}@prueba.pe`, consent: true,
    }, { auth: false });
    assert.equal(r.status, 201);
    tickets.push(r.data.ticket_code);
  }

  const dup = await call('POST', `/api/public/events/${event.slug}/register`,
    { full_name: 'Repetido', dni: '70000000', email: 'r@prueba.pe', consent: true }, { auth: false });
  assert.equal(dup.status, 409, 'el mismo DNI no se inscribe dos veces');

  const ticket = await call('GET', `/api/public/tickets/${tickets[0]}`, undefined, { auth: false });
  assert.equal(ticket.status, 200);
  assert.match(ticket.data.qr, /^data:image\/png;base64,/);
});

test('2. QR de asistencia: no permite registrar dos veces al mismo asistente', async () => {
  const first = await call('POST', `/api/events/${event.id}/checkin`, { code: tickets[0] });
  assert.equal(first.status, 200);
  assert.equal(first.data.status, 'ok');

  const again = await call('POST', `/api/events/${event.id}/checkin`, { code: tickets[0] });
  assert.equal(again.status, 409);
  assert.equal(again.data.status, 'duplicado');

  const fake = await call('POST', `/api/events/${event.id}/checkin`, { code: 'TNOEXISTE000' });
  assert.equal(fake.status, 404);

  for (const code of tickets.slice(1)) {
    const r = await call('POST', `/api/events/${event.id}/checkin`, { code });
    assert.equal(r.status, 200);
  }
  const detail = await call('GET', `/api/events/${event.id}`);
  assert.equal(detail.data.attended, 50);
});

test('3. Certificado automático: 50 asistentes en menos de 10 minutos', async () => {
  const t0 = Date.now();
  const issued = await call('POST', `/api/events/${event.id}/certificates`);
  assert.equal(issued.status, 200);
  assert.equal(issued.data.issued, 50);

  // Generar los 50 PDF también entra en el tiempo medido.
  const detail = await call('GET', `/api/events/${event.id}`);
  for (const r of detail.data.registrations) {
    const pdf = await call('GET', `/certificados/${r.certificate_code}.pdf`, undefined, { auth: false });
    assert.equal(pdf.status, 200);
    assert.equal(pdf.type, 'application/pdf');
    assert.equal(pdf.data.subarray(0, 5).toString(), '%PDF-');
  }
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 10 * 60 * 1000, `50 certificados en ${elapsed} ms`);

  const again = await call('POST', `/api/events/${event.id}/certificates`);
  assert.equal(again.data.issued, 0, 'no se duplican certificados');
});

test('3b. Solo se certifica a quienes tienen asistencia confirmada', async () => {
  const r = await call('POST', `/api/public/events/${event.slug}/register`,
    { full_name: 'No Asistió', dni: '71111111', email: 'na@prueba.pe', consent: true }, { auth: false });
  assert.equal(r.status, 201);
  const issued = await call('POST', `/api/events/${event.id}/certificates`);
  assert.equal(issued.data.issued, 0);
});

test('4. Verificación con QR: un código falso muestra "certificado no válido"', async () => {
  const detail = await call('GET', `/api/events/${event.id}`);
  const code = detail.data.registrations.find((r) => r.certificate_code).certificate_code;

  const ok = await call('GET', `/api/public/verify/${code}`, undefined, { auth: false });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.valid, true);
  assert.equal(ok.data.event, 'Taller de prueba');
  assert.ok(ok.data.holder.startsWith('Participante'));
  assert.ok(!ok.data.dni.startsWith('7'), 'el DNI se muestra parcialmente oculto');

  const fake = await call('GET', '/api/public/verify/EC-FALS-OXXX-0000', undefined, { auth: false });
  assert.equal(fake.status, 404);
  assert.equal(fake.data.valid, false);
  assert.equal(fake.data.message, 'Certificado no válido.');
});

test('Seguridad: otro organizador no ve ni modifica el evento', async () => {
  const own = cookie;
  cookie = '';
  await call('POST', '/api/auth/register', { name: 'Otra Academia', email: 'otra@prueba.pe', password: 'otra-clave-1' });
  const r = await call('GET', `/api/events/${event.id}`);
  assert.equal(r.status, 404);
  const c = await call('POST', `/api/events/${event.id}/certificates`);
  assert.equal(c.status, 404);
  cookie = '';
  const anon = await call('GET', `/api/events/${event.id}`);
  assert.equal(anon.status, 401);
  cookie = own;
});

test('Plantilla propia (PNG) se usa como fondo del certificado', async () => {
  // PNG mínimo de 1x1 px.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const form = new FormData();
  form.append('template', new Blob([png], { type: 'image/png' }), 'plantilla.png');
  const up = await call('PUT', `/api/events/${event.id}/template`, undefined, { form });
  assert.equal(up.status, 200);
  const preview = await call('GET', `/api/events/${event.id}/certificate-preview`);
  assert.equal(preview.status, 200);
  assert.equal(preview.type, 'application/pdf');

  const bad = new FormData();
  bad.append('template', new Blob(['hola'], { type: 'text/plain' }), 'x.txt');
  const rejected = await call('PUT', `/api/events/${event.id}/template`, undefined, { form: bad });
  assert.equal(rejected.status, 400);
});
