const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createUpdateService}=require('../electron/updates');
function fixture(options={}) {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'optimizer-updates-'));
 let calls=0, installed=false, feed;
 const client=new EventEmitter();
 client.checkForUpdates=async()=>{calls++;client.emit('checking-for-update');client.emit('update-not-available');};
 client.quitAndInstall=()=>{installed=true};
 const app={isPackaged:true,getVersion:()=> '1.2.0'};
 const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from('encrypted:'+s),decryptString:b=>b.toString().replace('encrypted:','')};
 const service=createUpdateService({app,safeStorage,dataRoot:dir,canRestart:()=>true,notify:()=>{},updateServerUrl:"https://updates.example.com",makeUpdater:o=>{feed=o;return client},platform:'win32',portable:false,...options});
 return {dir,service,client,get calls(){return calls},get installed(){return installed},get feed(){return feed},close:()=>fs.rmSync(dir,{recursive:true,force:true})};
}
test('private updater requires access and never returns the saved token',async()=>{
 const f=fixture();try{assert.equal((await f.service.check()).status,'access-required');assert.equal(f.calls,0);
 assert.equal(f.service.saveAccess('a'.repeat(43)).configured,true);
 assert.ok(!JSON.stringify(f.service.getState()).includes('a'.repeat(43)));
 await f.service.check();assert.equal(f.feed.provider,'generic');assert.equal(f.feed.url,'https://updates.example.com/updates/');assert.equal(f.client.requestHeaders.Authorization,'Bearer '+'a'.repeat(43));assert.equal(f.client.autoInstallOnAppQuit,false);
 assert.throws(()=>f.service.install(),/No downloaded/);
 f.client.emit('update-downloaded',{version:'1.3.0'});f.service.install();assert.equal(f.installed,true);
 }finally{f.close()}
});
test('active runs block update installation and errors do not expose credentials',async()=>{
 const f=fixture({canRestart:()=>false});try{f.service.saveAccess('b'.repeat(43));await f.service.check();f.client.emit('error',new Error('secret-test header'));assert.ok(!JSON.stringify(f.service.getState()).includes('b'.repeat(43)));f.client.emit('update-downloaded',{version:'1.3.0'});assert.throws(()=>f.service.install(),/Finish or stop/);assert.equal(f.installed,false);}finally{f.close()}
});
test('portable builds do not query private release feed',async()=>{
 const f=fixture({portable:true});try{f.service.saveAccess('c'.repeat(43));assert.equal((await f.service.check()).status,'unavailable');assert.equal(f.calls,0);}finally{f.close()}
});
test('credentials are not saved when Windows encryption is unavailable',()=>{
 const f=fixture({safeStorage:{isEncryptionAvailable:()=>false}});try{assert.throws(()=>f.service.saveAccess('c'.repeat(43)),/encryption/);assert.equal(fs.existsSync(path.join(f.dir,'activation-access.bin')),false);}finally{f.close()}
});

test('activation setup rejects GitHub credentials and insecure server URLs',()=>{
 const f=fixture();try{assert.throws(()=>f.service.saveAccess('github_pat_'+'x'.repeat(50)),/not a GitHub token/);assert.throws(()=>f.service.saveServerUrl('http://example.com'),/HTTPS/);assert.throws(()=>f.service.saveServerUrl('https://user:password@example.com'),/HTTPS/);assert.equal(f.service.saveServerUrl('https://updates.example.com/').serverUrl,'https://updates.example.com');}finally{f.close()}
});
