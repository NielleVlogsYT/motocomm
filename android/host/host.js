// Starts the same server inside the Android app, on the phone that hosts a ride
// without internet. Runs on nodejs-mobile (Node 18).
const fs = require('fs');
const os = require('os');

process.chdir(__dirname);
process.env.PORT = process.argv[2];

// Only used to print the address, and newer Android versions may refuse it.
const list = os.networkInterfaces;
os.networkInterfaces = () => { try { return list(); } catch { return {}; } };

(async () => {
  // One certificate per phone, so iPhones don't have to accept a new one every ride.
  const age = fs.existsSync('server.crt') ? Date.now() - fs.statSync('server.crt').mtimeMs : Infinity;
  if (age > 300 * 86400e3) await require('./generate-certs');
  require('./server');
})().catch((e) => { console.error(e); process.exit(1); });
