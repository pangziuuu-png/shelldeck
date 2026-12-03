const c = require('../shelldeck/dist/main/cron');
const xs = ['* * * * *', '0 * * * *', '0 */2 * * *', '0 9 * * 1', '0 3 1 * *', '15 10 * * 6,0', '0 0 1 1 *', '0 0 9-18 * * ?', '0 0/30 9-17 ? * MON-FRI', '0 0 10 ? * 6#3', '0 0 0 L * ?', '30 8 1,15 * *', '0 0 2 * * 1', '0 0 1 * 1', '0 30 2 ? * MON-FRI', '*/10 * * * * ?', '0 0 12 ? * 2,4'];
for (const x of xs) { try { const p = c.parseCron(x); console.log(x.padEnd(26), '|', c.describe(p), '|', p.dialect); } catch (e) { console.log(x, 'ERR', e.message); } }
