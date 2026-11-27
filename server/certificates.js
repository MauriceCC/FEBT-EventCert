// Generación del certificado en PDF con pdf-lib.
// - Sin plantilla: diseño por defecto de EventCert.
// - Con plantilla (PNG, JPG o PDF subido por el organizador): se usa como fondo
//   y se escriben encima el nombre, el evento, la fecha y el QR de verificación.
const fs = require('node:fs');
const path = require('node:path');
const QRCode = require('qrcode');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { UPLOADS_DIR } = require('./db');

const W = 841.89; // A4 horizontal
const H = 595.28;
const NAVY = rgb(0.11, 0.2, 0.36);
const GOLD = rgb(0.72, 0.58, 0.29);
const INK = rgb(0.15, 0.15, 0.18);
const GREY = rgb(0.45, 0.45, 0.5);

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio',
  'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/** "2026-12-12T18:00" -> "12 de diciembre de 2026" (sin depender de la zona horaria). */
function formatDate(value) {
  const m = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(value);
  return `${Number(m[3])} de ${MONTHS[Number(m[2]) - 1]} de ${m[1]}`;
}

/** Las fuentes estándar solo cubren WinAnsi: reemplaza lo que no se pueda dibujar. */
function safeText(font, text) {
  try {
    font.encodeText(text);
    return text;
  } catch {
    return [...text].map((ch) => {
      try { font.encodeText(ch); return ch; } catch {
        const plain = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
        try { font.encodeText(plain); return plain; } catch { return '?'; }
      }
    }).join('');
  }
}

function fitSize(font, text, maxWidth, size, min = 12) {
  while (size > min && font.widthOfTextAtSize(text, size) > maxWidth) size -= 1;
  return size;
}

function wrap(font, text, size, maxWidth, maxLines = 2) {
  const words = text.split(/\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth || !line) line = candidate;
    else { lines.push(line); line = word; }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = kept[maxLines - 1].replace(/\s*\S*$/, '') + '…';
    return kept;
  }
  return lines;
}

function centered(page, text, y, font, size, color = INK) {
  const t = safeText(font, text);
  const width = font.widthOfTextAtSize(t, size);
  page.drawText(t, { x: (W - width) / 2, y, size, font, color });
}

async function drawTemplateBackground(pdf, page, event) {
  const file = path.join(UPLOADS_DIR, event.template_file);
  const bytes = fs.readFileSync(file);
  if (event.template_mime === 'application/pdf') {
    const [embedded] = await pdf.embedPdf(bytes, [0]);
    page.drawPage(embedded, { x: 0, y: 0, width: W, height: H });
  } else {
    const image = event.template_mime === 'image/png'
      ? await pdf.embedPng(bytes)
      : await pdf.embedJpg(bytes);
    page.drawImage(image, { x: 0, y: 0, width: W, height: H });
  }
}

function drawDefaultDesign(page, fonts) {
  page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: rgb(1, 0.995, 0.98) });
  page.drawRectangle({ x: 22, y: 22, width: W - 44, height: H - 44, borderColor: NAVY, borderWidth: 3 });
  page.drawRectangle({ x: 32, y: 32, width: W - 64, height: H - 64, borderColor: GOLD, borderWidth: 1 });
  centered(page, 'CERTIFICADO', 470, fonts.serifBold, 44, NAVY);
  centered(page, 'se otorga a', 432, fonts.sans, 14, GREY);
}

/**
 * Genera el PDF de un certificado y devuelve sus bytes.
 * @param {object} p
 * @param {object} p.event        fila de events
 * @param {object} p.organizer    fila de organizers
 * @param {object} p.registration fila de registrations
 * @param {object} p.certificate  fila de certificates
 * @param {string} p.verifyUrl    URL pública de verificación (va dentro del QR)
 */
async function generateCertificatePdf({ event, organizer, registration, certificate, verifyUrl }) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Certificado - ${registration.full_name}`);
  pdf.setAuthor(organizer.name);
  pdf.setProducer('EventCert');
  pdf.setSubject(`Código ${certificate.code}`);

  const page = pdf.addPage([W, H]);
  const fonts = {
    serif: await pdf.embedFont(StandardFonts.TimesRoman),
    serifBold: await pdf.embedFont(StandardFonts.TimesRomanBold),
    serifItalic: await pdf.embedFont(StandardFonts.TimesRomanBoldItalic),
    sans: await pdf.embedFont(StandardFonts.Helvetica),
    sansBold: await pdf.embedFont(StandardFonts.HelveticaBold),
  };

  const hasTemplate = Boolean(event.template_file);
  if (hasTemplate) await drawTemplateBackground(pdf, page, event);
  else drawDefaultDesign(page, fonts);

  // Nombre del titular
  const nameY = hasTemplate ? H * 0.5 : 372;
  const name = safeText(fonts.serifItalic, registration.full_name);
  const nameSize = fitSize(fonts.serifItalic, name, W - 220, 36, 18);
  centered(page, name, nameY, fonts.serifItalic, nameSize, INK);
  page.drawLine({
    start: { x: 180, y: nameY - 14 }, end: { x: W - 180, y: nameY - 14 },
    thickness: 0.8, color: hasTemplate ? INK : GOLD,
  });

  // Evento, fecha y lugar
  centered(page, 'por su asistencia al evento', nameY - 48, fonts.sans, 13, GREY);
  const eventName = safeText(fonts.serifBold, event.name);
  const lines = wrap(fonts.serifBold, eventName, 20, W - 260);
  lines.forEach((line, i) => centered(page, line, nameY - 76 - i * 24, fonts.serifBold, 20, NAVY));
  const afterEvent = nameY - 76 - (lines.length - 1) * 24;
  centered(page, `realizado el ${formatDate(event.starts_at)} · ${event.place}`,
    afterEvent - 30, fonts.sans, 12, GREY);

  // Firma del organizador
  page.drawLine({ start: { x: 90, y: 112 }, end: { x: 330, y: 112 }, thickness: 0.8, color: INK });
  const org = safeText(fonts.sansBold, organizer.name);
  page.drawText(org, { x: 90, y: 96, size: fitSize(fonts.sansBold, org, 240, 12, 8), font: fonts.sansBold, color: INK });
  page.drawText('Organizador', { x: 90, y: 82, size: 10, font: fonts.sans, color: GREY });

  // QR de verificación
  const qrPng = await QRCode.toBuffer(verifyUrl, { type: 'png', margin: 1, width: 360, errorCorrectionLevel: 'M' });
  const qr = await pdf.embedPng(qrPng);
  const qrSize = 92;
  const qrX = W - 70 - qrSize;
  const qrY = 74;
  page.drawImage(qr, { x: qrX, y: qrY, width: qrSize, height: qrSize });
  const codeSize = 8;
  const codeW = fonts.sansBold.widthOfTextAtSize(certificate.code, codeSize);
  page.drawText(certificate.code, { x: qrX + (qrSize - codeW) / 2, y: qrY - 12, size: codeSize, font: fonts.sansBold, color: INK });
  const hint = 'Escanee para verificar';
  const hintW = fonts.sans.widthOfTextAtSize(hint, 7);
  page.drawText(hint, { x: qrX + (qrSize - hintW) / 2, y: qrY - 22, size: 7, font: fonts.sans, color: GREY });

  // Plan gratuito: marca EventCert (3.4 del informe)
  if (organizer.plan === 'gratuito') {
    centered(page, `Emitido con EventCert · verifique su autenticidad en ${verifyUrl.replace(/\/verificar\/.*/, '/verificar')}`,
      40, fonts.sans, 8, GREY);
  }

  return pdf.save();
}

module.exports = { generateCertificatePdf, formatDate };
