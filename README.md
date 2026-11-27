# EventCert — Prototipo del PMV

Plataforma web (adaptada al celular) para que organizadores de talleres, cursos y congresos
**publiquen sus eventos, registren la asistencia con QR y entreguen certificados digitales
verificables**. Prototipo del Producto Mínimo Viable descrito en el informe
*FEBT I – Segundo informe, Grupo 1* (sección 3).

## Las 4 funciones del PMV

| # | Función | Dónde está | Criterio de aceptación (informe 3.3) |
|---|---------|-----------|------------------------|
| 1 | Publicar evento e inscripción | Panel → *Nuevo evento*; página pública `/e/<evento>` | Crear un evento en menos de 5 minutos |
| 2 | QR de asistencia | Inscripción → QR personal (pantalla + correo); Panel → *Asistencia* (escáner con la cámara del celular o código manual) | No registra dos veces al mismo asistente |
| 3 | Certificado automático | Panel → *Certificados*: plantilla propia (PNG/JPG/PDF) o diseño por defecto; PDF por cada asistente confirmado | Certificar 50 asistentes en menos de 10 minutos |
| 4 | Verificación con QR | QR del certificado → `/verificar/<código>` | Un código falso muestra "Certificado no válido" |

También incluye lo indicado en el alcance (3.4): solo se certifica a quienes tienen asistencia
confirmada, el plan gratuito lleva la marca EventCert, y el consentimiento de datos personales
(Ley 29733) es obligatorio al inscribirse. El panel muestra las métricas que el piloto quiere
medir: inscritos, asistentes, certificados emitidos, % que descargó su certificado y verificaciones.

**Fuera del PMV** (como dice el informe): pagos en línea, buscador y recomendaciones de eventos,
cuentas de participantes, reportes avanzados, app nativa.

## Requisitos

- **Node.js 22.13 o superior** (usa la base de datos SQLite integrada en Node, `node:sqlite`;
  no hay que instalar ninguna base de datos).

## Cómo ejecutarlo

```bash
npm install
npm run seed     # opcional: crea datos de demostración
npm start        # http://localhost:3000
```

Cuenta de demostración (tras `npm run seed`): `demo@eventcert.pe` / `demo1234`.
El comando `seed` imprime códigos de entrada y un código de certificado para probar.

Al iniciar, Node muestra el aviso `ExperimentalWarning: SQLite is an experimental feature`; es normal.

### Probar el flujo completo

1. Ingresa como organizador en `/ingresar` y crea un evento (**paso 1**).
2. Abre el enlace público del evento e inscríbete (**paso 2**): verás tu QR de ingreso.
3. En el panel del evento, pestaña *Asistencia*, pulsa *Escanear con la cámara* y apunta al QR
   (o escribe el código) (**paso 3**).
4. En la pestaña *Certificados*, pulsa *Emitir certificados* (**paso 4**).
5. Abre el PDF y escanea su QR con otro celular, o entra a `/verificar` (**paso 5**).

### Usarlo desde el celular

La cámara del navegador solo funciona en **https** o en `localhost`. Para escanear desde un
celular, expón el servidor con un túnel https, por ejemplo:

```bash
npx cloudflared tunnel --url http://localhost:3000
# o
npx localtunnel --port 3000
```

y define `PUBLIC_URL` con la URL https para que los QR de los certificados apunten a ella.

## Configuración (variables de entorno)

| Variable | Para qué | Por defecto |
|----------|----------|-------------|
| `PORT` | Puerto del servidor | `3000` |
| `PUBLIC_URL` | URL pública usada en los QR y correos (ej. `https://eventcert.ejemplo.pe`) | Se deduce de la petición |
| `DATA_DIR` | Carpeta de la base de datos y plantillas subidas | `./data` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | Envío real de correos (QR de ingreso y enlace al certificado) | Sin SMTP los correos se muestran en la consola |

## Pruebas

```bash
npm test
```

Prueba automáticamente los cuatro criterios de aceptación: inscripción (incluye DNI duplicado y
consentimiento), asistencia sin duplicados, emisión y descarga de 50 certificados, verificación de
códigos válidos y falsos, plantilla propia y aislamiento entre organizadores.

## Estructura

```
server/
  app.js            API y rutas (Express)
  db.js             Esquema SQLite
  certificates.js   Generación del PDF con QR (pdf-lib + qrcode)
  mailer.js         Correos (nodemailer, opcional)
  util.js           Códigos, contraseñas, utilidades
  seed.js           Datos de demostración
  index.js          Arranque del servidor
public/
  index.html        Portada
  ingresar.html     Inicio de sesión / registro del organizador
  panel.html        Mis eventos + crear evento            (paso 1)
  inscripcion.html  Página pública del evento             (paso 2)
  ticket.html       QR personal de ingreso / certificado
  evento.html       Asistencia, inscritos, certificados   (pasos 3 y 4)
  verificar.html    Verificación pública                  (paso 5)
test/pmv.test.js    Criterios de aceptación del PMV
```

## Grupo 1 — FEBT I

Piero Adriano Cardenas Villagomez (coordinador), Wilson Ramos Pacco, Miramira Bellido Rimsky Augusto,
Erick Jesus Perez Chipa, Jenny Huanca Anquise, Mauricio Andres Cornejo Alvarez.
