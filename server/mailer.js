// Envío de correos. Si no hay SMTP configurado, el correo se muestra en la consola
// (suficiente para el prototipo; el participante también ve su QR en pantalla).
const nodemailer = require('nodemailer');

const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM } = process.env;

const transport = SMTP_HOST
  ? nodemailer.createTransport({
      host: SMTP_HOST,
      port: Number(SMTP_PORT || 587),
      secure: Number(SMTP_PORT) === 465,
      auth: SMTP_USER ? { user: SMTP_USER, pass: SMTP_PASS } : undefined,
    })
  : null;

async function sendMail({ to, subject, text, html, attachments }) {
  if (!transport) {
    if (process.env.NODE_ENV !== 'test') {
      console.log(`\n[correo simulado] Para: ${to}\nAsunto: ${subject}\n${text}\n`);
    }
    return;
  }
  try {
    await transport.sendMail({ from: MAIL_FROM || SMTP_USER, to, subject, text, html, attachments });
  } catch (err) {
    // Un fallo de correo no debe impedir la inscripción ni la emisión.
    console.error(`No se pudo enviar el correo a ${to}:`, err.message);
  }
}

module.exports = { sendMail, mailEnabled: Boolean(transport) };
