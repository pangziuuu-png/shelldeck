const fs=require('fs');const pg=require(require('path').join(__dirname,'..','shelldeck','node_modules','pg'));
const mysql=require(require('path').join(__dirname,'..','shelldeck','node_modules','mysql2/promise'));
const ports=JSON.parse(fs.readFileSync('ports.json','utf8'));
(async()=>{
 // PG: two sequential clients
 for(let i=0;i<2;i++){try{const c=new pg.Client({host:'127.0.0.1',port:ports.pg,user:'postgres',database:'postgres'});await c.connect();const r=await c.query('SELECT 1 x');console.log('PG conn',i,'ok',r.rows[0].x);await c.query('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY');console.log('PG',i,'set readonly ok');const r2=await c.query('SELECT level,msg FROM t_alarm');console.log('PG',i,'rows',r2.rows.length);await c.end();}catch(e){console.log('PG conn',i,'ERR',e.message)}}
 // MySQL
 try{const c=await mysql.createConnection({host:'127.0.0.1',port:ports.mysql.port,user:ports.mysql.user,password:'',database:'shop',ssl:undefined});const [r]=await c.query('SELECT VERSION() v');console.log('MySQL ok',r[0].v);await c.end();}catch(e){console.log('MySQL ERR',e.message,e.code)}
})();
