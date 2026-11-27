const app = require('./app');
const { mailEnabled } = require('./mailer');

const PORT = Number(process.env.PORT || 3000);

app.listen(PORT, () => {
  console.log(`EventCert escuchando en http://localhost:${PORT}`);
  if (!mailEnabled) console.log('SMTP no configurado: los correos se mostrarán en esta consola.');
});
