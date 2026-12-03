const mysql=require(require('path').join(__dirname,'..','shelldeck','node_modules','mysql2/promise'));
const ports=require('./ports.json');
(async()=>{
 const c=await mysql.createConnection({host:'127.0.0.1',port:ports.mysql.port,user:ports.mysql.user,password:'',database:'shop'});
 const [r]=await c.query('SELECT VERSION() AS v');
 console.log('default query:',JSON.stringify(r));
 const [r2,f2]=await c.query({sql:'SELECT VERSION() AS v',rowsAsArray:true});
 console.log('rowsAsArray:',JSON.stringify(r2),'fields',f2&&f2.map(x=>x.name));
 await c.end();
})().catch(e=>console.log('ERR',e.message));
