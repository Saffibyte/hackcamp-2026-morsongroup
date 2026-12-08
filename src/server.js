'use strict';

const { createApp } = require('./app');

const PORT = Number(process.env.PORT) || 3000;

createApp().listen(PORT, () => {
  console.log(`Morson Praxis Communications Dashboard running at http://localhost:${PORT}`);
  console.log(`  TV view:      http://localhost:${PORT}/`);
  console.log(`  Admin editor: http://localhost:${PORT}/admin`);
  if (!process.env.AUTH_SECRET) {
    console.warn('  AUTH_SECRET is not set: using a random secret, so sessions end when the server restarts.');
  }
});
