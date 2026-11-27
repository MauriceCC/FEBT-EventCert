// Datos de demostración: npm run seed
const { db, transaction } = require('./db');
const { hashPassword, ticketCode, certificateCode } = require('./util');

const EMAIL = 'demo@eventcert.pe';
const PASSWORD = 'demo1234';

const PEOPLE = [
  ['María Quispe Mamani', '70123456'], ['José Huamán Condori', '70234567'],
  ['Lucía Flores Apaza', '70345678'], ['Carlos Mendoza Ccama', '70456789'],
  ['Ana Torres Choque', '70567890'], ['Diego Vargas Pari', '70678901'],
  ['Rosa Chávez Ticona', '70789012'], ['Luis Ramos Cutipa', '70890123'],
];

transaction(() => {
  db.prepare('DELETE FROM organizers WHERE email = ?').run(EMAIL);
  const org = db.prepare('INSERT INTO organizers (name, email, password_hash) VALUES (?, ?, ?)')
    .run('Academia Demo Arequipa', EMAIL, hashPassword(PASSWORD));
  const orgId = Number(org.lastInsertRowid);
  const now = new Date().toISOString();

  // Evento 1: ya realizado, con asistencia y certificados emitidos.
  const e1 = Number(db.prepare(`INSERT INTO events (organizer_id, slug, name, description, starts_at, place, capacity, certs_issued_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(orgId, 'taller-de-excel-demo', 'Taller de Excel para la gestión académica',
    'Taller práctico de 3 horas: tablas dinámicas, fórmulas y gráficos.', '2026-11-20T18:00',
    'Av. Ejército 101, Yanahuara, Arequipa', 45, now).lastInsertRowid);
  PEOPLE.forEach(([name, dni], i) => {
    const r = db.prepare(`INSERT INTO registrations (event_id, full_name, dni, email, ticket_code, consent_at, attended_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(e1, name, dni, `participante${i + 1}@ejemplo.pe`, ticketCode(), now, i < 6 ? now : null);
    if (i < 6) {
      db.prepare('INSERT INTO certificates (registration_id, code, downloads) VALUES (?, ?, ?)')
        .run(Number(r.lastInsertRowid), certificateCode(), i < 4 ? 1 : 0);
    }
  });

  // Evento 2: próximo, con inscritos y sin asistencia (para probar el escáner).
  const e2 = Number(db.prepare(`INSERT INTO events (organizer_id, slug, name, description, starts_at, place, capacity)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(orgId, 'congreso-innovacion-demo', 'Congreso de Innovación Tecnológica 2026',
    'Charlas sobre emprendimiento de base tecnológica en Arequipa.', '2026-12-12T09:00',
    'Auditorio UNSA – Cercado, Arequipa', 120).lastInsertRowid);
  PEOPLE.slice(0, 5).forEach(([name, dni], i) => {
    db.prepare(`INSERT INTO registrations (event_id, full_name, dni, email, ticket_code, consent_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(e2, name, dni, `participante${i + 1}@ejemplo.pe`, ticketCode(), now);
  });
});

const tickets = db.prepare(`SELECT r.full_name, r.ticket_code FROM registrations r JOIN events e ON e.id = r.event_id
  WHERE e.slug = 'congreso-innovacion-demo'`).all();
const cert = db.prepare(`SELECT c.code FROM certificates c LIMIT 1`).get();

console.log(`Datos de demostración creados.
  Organizador: ${EMAIL} / ${PASSWORD}
  Página pública: /e/congreso-innovacion-demo
  Entradas para probar el escáner:`);
for (const t of tickets) console.log(`    ${t.ticket_code}  ${t.full_name}   (/ticket/${t.ticket_code})`);
console.log(`  Certificado de ejemplo: /verificar/${cert.code}`);
