// Checks how MySQL stored the Chinese area value and what charset the table uses.
const fs = require('fs'), path = require('path');
const mysql = require(path.join(__dirname, '..', 'shelldeck', 'node_modules', 'mysql2', 'promise'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
(async () => {
  const c = await mysql.createConnection({ host: '127.0.0.1', port: ports.mysql.port, user: ports.mysql.user, database: 'shop' });
  const [v] = await c.query('SELECT VERSION() v, @@character_set_server s, @@character_set_database d');
  console.log(v[0]);
  const [t] = await c.query("SELECT TABLE_COLLATION FROM information_schema.TABLES WHERE TABLE_SCHEMA='shop' AND TABLE_NAME='t_device'");
  console.log(t[0]);
  const [r] = await c.query('SELECT area, HEX(area) h FROM t_device LIMIT 2');
  console.log(r);
  await c.end();
})().catch((e) => { console.error(e.message); process.exit(1); });
