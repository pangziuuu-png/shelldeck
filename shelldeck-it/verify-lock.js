const { app, BrowserWindow, ipcMain } = require('electron');
const fs=require('fs'),os=require('os'),path=require('path');
const APP=path.join(__dirname,'..','shelldeck','dist');
app.disableHardwareAcceleration();
let win;
ipcMain.handle('api:state',()=>({ok:true,value:{hasVault:false,unlocked:false,dir:'TEST'}}));
ipcMain.handle('api:unlock',(_e,pw)=>{console.log('UNLOCK called with:',JSON.stringify(pw));return {ok:true,value:{hasVault:true,unlocked:true,dir:'TEST'}};});
ipcMain.handle('api:data',()=>({ok:true,value:{projects:[],envs:[],connections:[],certs:[],commands:[],history:[],openTabs:[]}}));
ipcMain.handle('api:saveTabs',()=>({ok:true,value:null}));
app.whenReady().then(async()=>{
 win=new BrowserWindow({width:1200,height:800,show:false,webPreferences:{preload:path.join(__dirname,'shot-preload.js'),contextIsolation:true}});
 await win.loadFile(path.join(APP,'renderer','index.html'));
 await new Promise(r=>setTimeout(r,600));
 const r=await win.webContents.executeJavaScript(`(async()=>{
   const pw=document.querySelector('.lock input');
   if(!pw) return 'NO_INPUT';
   pw.focus();
   // Simulate real typing: keydown then value set, char by char, as a browser would.
   for(const c of 'abc123'){
     const ev=new KeyboardEvent('keydown',{key:c,bubbles:true,cancelable:true});
     const notCancelled=pw.dispatchEvent(ev);
     if(!notCancelled) return 'KEY_CANCELLED:'+c;
   }
   pw.value='abc123';const pw2=document.querySelectorAll('.lock input')[1];if(pw2)pw2.value='abc123';document.querySelector('.lock .btn.pri').click();await new Promise(r=>setTimeout(r,400));return document.querySelector('.lock')?'STILL_LOCKED':'UNLOCKED_OK';
 })()`);
 console.log('RESULT:',r);
 app.quit();
});
app.on('window-all-closed',()=>app.quit());
