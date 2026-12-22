const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createDiagnostics,redact}=require('../electron/diagnostics');
test('diagnostics redact credentials, URLs and user home before disk writes and reports',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'optimizer-diagnostics-'));try{
 const diag=createDiagnostics({directory:dir,version:'test'});
 const secret='x'.repeat(43);diag.write('error','test','password: hunter2\nAuthorization: Bearer '+secret+'\nhttps://example.com/private?key=abc\n'+os.homedir());
 diag.write('error','test',JSON.stringify({password:'another-secret'}));
 const report=fs.readFileSync(diag.exportReport(),'utf8');
 for(const value of ['hunter2',secret,'https://example.com','another-secret']) assert.ok(!report.includes(value),value);
 assert.match(report,/REDACTED/);assert.equal(diag.status().issueCount,2);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
test('logs rotate and unexpected sessions are distinguished from clean shutdowns',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'optimizer-diagnostics-'));try{
 const first=createDiagnostics({directory:dir,version:'test',maxBytes:100,rotations:2});
 for(let i=0;i<12;i++)first.write('info','test','Event '+i+' '+'.'.repeat(100));
 assert.ok(fs.existsSync(path.join(dir,'events.jsonl.2')));assert.ok(!fs.existsSync(path.join(dir,'events.jsonl.3')));
 const exported=JSON.parse(fs.readFileSync(first.exportReport(),'utf8'));assert.match(exported.entries.at(-1).message,/Event 11/);
 const recovered=createDiagnostics({directory:dir,version:'test'});assert.equal(recovered.status().recovered,true);recovered.markClean();
 const clean=createDiagnostics({directory:dir,version:'test'});assert.equal(clean.status().recovered,false);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test('user-requested stops are informational while unexpected task exits are errors',()=>{
 const {taskEventLevel}=require('../electron/diagnostics');
 assert.equal(taskEventLevel({running:false,code:1,status:'stopped'}),'info');
 assert.equal(taskEventLevel({running:false,code:1,stopped:true}),'info');
 assert.equal(taskEventLevel({running:false,code:1,status:'failed'}),'error');
 assert.equal(taskEventLevel({running:false,code:0,status:'completed'}),'info');
});
