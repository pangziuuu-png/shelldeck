const fs=require('fs');const path=require('path');
const SD=path.join(__dirname,'..','shelldeck','dist','main');
const {Store}=require(path.join(SD,'store'));const {Api}=require(path.join(SD,'api'));
const ports=JSON.parse(fs.readFileSync('ports.json','utf8'));
const userKey=fs.readFileSync('user_key','utf8');
const os=require('os');
(async()=>{
 const store=new Store(fs.mkdtempSync(path.join(os.tmpdir(),'p2-')));store.unlock('master');
 const api=new Api(store,()=>{});
 const certs=api.importCert('k',userKey);const keyId=certs[certs.length-1].id;
 api.saveProject({name:'P'});const env=store.data.envs.find(e=>e.kind==='prod');
 const jump=api.saveConnection({id:'',envId:env.id,name:'jump',type:'ssh',host:'127.0.0.1',port:ports.ssh,username:'test',authMethod:'key',keyId,jumpChain:[],readOnly:false,confirmDanger:false,owner:'personal',createdAt:0});
 const pg=api.saveConnection({id:'',envId:env.id,name:'pg',type:'pg',host:'127.0.0.1',port:ports.pg,username:'postgres',database:'postgres',jumpChain:[jump.id],readOnly:false,confirmDanger:false,owner:'personal',createdAt:0},'pg');
 try{const {sid}=await api.openSession(pg.id);const r=await api.sqlRun(sid,'SELECT msg FROM t_alarm ORDER BY id');console.log('PG tunnel rows',r[0].rows.length);api.closeSession(sid);}catch(e){console.log('PG tunnel ERR',e.message)}
 const my=api.saveConnection({id:'',envId:env.id,name:'my',type:'mysql',host:'127.0.0.1',port:ports.mysql.port,username:ports.mysql.user,database:'shop',jumpChain:[jump.id],readOnly:false,confirmDanger:false,owner:'personal',createdAt:0},'');
 try{const {sid,version}=await api.openSession(my.id);console.log('MySQL tunnel',version);const r=await api.sqlRun(sid,'SELECT 1 x');console.log('rows',r[0].rows.length);api.closeSession(sid);}catch(e){console.log('MySQL tunnel ERR',e.stack.split(String.fromCharCode(10)).slice(0,4).join(' | '))}
 api.closeAll();process.exit(0);
})();
