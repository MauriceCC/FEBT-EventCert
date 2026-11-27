const crypto = require('node:crypto');

// Alfabeto sin caracteres ambiguos (0/O, 1/I/L) para códigos legibles.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function randomCode(length) {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

/** Código de entrada personal (QR de asistencia). */
const ticketCode = () => 'T' + randomCode(11);

/** Código de certificado, p. ej. EC-7K4M-Q2PX-9RZD. */
const certificateCode = () => `EC-${randomCode(4)}-${randomCode(4)}-${randomCode(4)}`;

function slugify(text) {
  const base = text
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'evento';
  return `${base}-${randomCode(4).toLowerCase()}`;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  const candidate = crypto.scryptSync(password, salt, 64);
  return crypto.timingSafeEqual(candidate, Buffer.from(hash, 'hex'));
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

/** URL pública base: PUBLIC_URL si está definida, si no se deduce de la petición. */
function baseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '');
  return `${req.protocol}://${req.get('host')}`;
}

/**
 * Extrae un código de lo que lee el escáner: puede ser el código solo
 * o una URL que lo contenga (p. ej. .../ticket/TXXXX).
 */
function extractCode(raw) {
  const text = String(raw || '').trim();
  const match = text.match(/(T[A-Z0-9]{11}|EC-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4})/i);
  return match ? match[1].toUpperCase() : text.toUpperCase();
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

module.exports = {
  ticketCode, certificateCode, slugify, hashPassword, verifyPassword,
  parseCookies, baseUrl, extractCode, HttpError,
};
