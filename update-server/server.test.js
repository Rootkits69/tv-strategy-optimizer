const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {createUpdateServer}=require('./server');
const key='a'.repeat(43), secret='server-only-fake-token';
const hash=createHash('sha256').update(key).digest('hex');
const sha=createHash('sha512').update('installer').digest('base64');
async function fixture(t, options={}) {
 const calls=[];
 const release={id:10,draft:false,prerelease:false,assets:[{id:20,name:'latest.yml'},{id:21,name:'Setup.exe'}]};
 const server=createUpdateServer({repo: 'example/strategy-optimizer', githubToken:secret,keyHashes:[hash],fetchImpl:async(url,init)=>{
  calls.push({url:String(url),init});
  if(String(url).endsWith('/releases/latest'))return Response.json({...release,...options.release});
  if(String(url).endsWith('/assets/20'))return new Response('version: 1.3.0\nfiles:\n  - url: Setup.exe\n    sha512: '+sha+'\n    size: 9\npath: Setup.exe\nsha512: '+sha+'\n');
  if(String(url).endsWith('/assets/21'))return new Response(null,{status:302,headers:{location:'https://release-assets.githubusercontent.com/installer'}});
  if(String(url).startsWith('https://release-assets.'))return new Response('installer',{status:init.headers.Range?206:200,headers:{'content-length':'9','accept-ranges':'bytes'}});
  throw Error(secret);
 }});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections()}));
 return {calls,url:'http://127.0.0.1:'+server.address().port,headers:{Authorization:'Bearer '+key}};
}
test('health works and unauthorized clients cannot contact GitHub',async t=>{
 const f=await fixture(t);assert.equal((await fetch(f.url+'/health')).status,200);assert.equal((await fetch(f.url+'/updates/latest.yml')).status,401);assert.equal(f.calls.length,0);
});
test('manifest routes every installer download through authenticated backend',async t=>{
 const f=await fixture(t);const r=await fetch(f.url+'/updates/latest.yml',{headers:f.headers});assert.equal(r.status,200);const text=await r.text();assert.match(text,/assets\/10\/21\/Setup.exe/);assert.ok(!text.includes(secret));assert.ok(!text.includes('github.com'));
});
test('installer ranges are streamed without forwarding GitHub credentials to storage host',async t=>{
 const f=await fixture(t);await fetch(f.url+'/updates/latest.yml',{headers:f.headers});
 const r=await fetch(f.url+'/updates/assets/10/21/Setup.exe',{headers:{...f.headers,Range:'bytes=0-8'}});assert.equal(r.status,206);assert.equal(await r.text(),'installer');
 const redirected=f.calls.find(c=>c.url.startsWith('https://release-assets.'));assert.equal(redirected.init.headers.Authorization,undefined);assert.equal(redirected.init.headers.Range,'bytes=0-8');
 assert.equal((await fetch(f.url+'/updates/assets/10/21/Setup.exe')).status,401);
 assert.equal((await fetch(f.url+'/updates/assets/10/21/Setup.exe',{headers:{...f.headers,Range:'bytes=0-1,2-3'}})).status,416);
});
test('draft releases are not served and errors contain no server credential',async t=>{
 const f=await fixture(t,{release:{draft:true}});const r=await fetch(f.url+'/updates/latest.yml',{headers:f.headers});assert.equal(r.status,503);assert.ok(!(await r.text()).includes(secret));
});
test('missing deployment secrets fail closed',()=>{
 assert.throws(()=>createUpdateServer({repo: 'example/strategy-optimizer', githubToken:'',keyHashes:[]}),/Configure/);
});

test('Render activation configuration accepts plain, comma-separated and JSON formats',()=>{
 const {parseKeyHashes}=require('./server');
 const a='a'.repeat(64), b='b'.repeat(64);
 for(const value of [a,JSON.stringify([a]),JSON.stringify(a),"'"+JSON.stringify([a])+"'",'[“'+a+'”]']) assert.deepEqual(parseKeyHashes(value),[a]);
 assert.deepEqual(parseKeyHashes(a+', '+b),[a,b]);
 assert.deepEqual(parseKeyHashes(a.toUpperCase()),[a]);
 for(const value of ['', '[]', '[broken]', 'not-a-hash', JSON.stringify([123]), 'secret-value']) assert.throws(()=>parseKeyHashes(value),/CLIENT_KEY_HASHES/);
});
