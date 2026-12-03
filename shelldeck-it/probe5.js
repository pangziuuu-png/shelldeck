const fs=require('fs'),os=require('os'),path=require('path');
const SD=path.join(__dirname,'..','shelldeck','dist','main');
const {Store}=require(path.join(SD,'store'));const {Api}=require(path.join(SD,'api'));
const ports=JSON.parse(fs.readFileSync('ports.json','utf8'));const userKey=fs.readFileSync('user_key','utf8');
(async()=>{
 const store=new Store(fs.mkdtempSync(path.join(os.tmpdir(),'p5-')));store.unlock('test-master');
 const api=new Api(store,(ch,ev)=>{if(ch==='edit:event')console.log('EV',JSON.stringify(ev))});
 const c=api.importCert('k',userKey);api.saveProject({name:'P'});const env=store.data.envs[0];
 const conn=api.saveConnection({id:'',envId:env.id,name:'b',type:'ssh',host:'127.0.0.1',port:ports.ssh,username:'test',authMethod:'key',keyId:c[c.length-1].id,jumpChain:[],readOnly:false,confirmDanger:false,owner:'personal',createdAt:0});
 const {sid}=await api.openSession(conn.id,80,24);
 const s=api.sessions.get(sid);
 const loc=path.join(os.tmpdir(),'rf.txt');fs.writeFileSync(loc,'NEW');
 setTimeout(()=>{console.log('HUNG');process.exit(1)},8000);try{await s.replaceFile(loc,'/conf/nginx.conf');console.log('replace ok',fs.readFileSync(path.join(__dirname,'sftp-root','conf','nginx.conf'),'utf8'))}catch(e){console.log('replace ERR',e.message)}
 api.closeAll();process.exit(0);
})();
