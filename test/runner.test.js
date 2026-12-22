const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {buildValues,parseMetricNumber,generateFilteredCombos,buildUniqueAdaptiveCombo,buildComboKey} = require('../runner');
const {readResumeResults} = require('../results');
test('numeric ranges reject hangs and invalid bounds',()=>{
 for(const args of [[0,1,0],[0,1,-1],[2,1,1],[0,Infinity,1]]) assert.throws(()=>buildValues(...args));
 assert.deepEqual(buildValues(0,0.3,0.1),[0,0.1,0.2,0.3]);
});
test('missing metrics are errors, zero and Unicode losses remain valid',()=>{
 assert.throws(()=>parseMetricNumber('null'));
 assert.equal(parseMetricNumber('0'),0);
 assert.equal(parseMetricNumber('−1,234.50'),-1234.5);
});
const ordered=[{parameter:'x',label:'X',type:'numeric',values:[1,2]}];
test('exhaustive combinations cover each setting once',()=>{
 assert.deepEqual([...generateFilteredCombos(ordered,{}, {},{})].map(c=>c.x.value),[1,2]);
});
test('adaptive sampler falls back to unseen combination and stops at exhaustion',()=>{
 const combos=[...generateFilteredCombos(ordered,{}, {},{})];
 const state={runCount:0,bestCombo:null,valueStats:{}};
 const seen=new Set([buildComboKey(ordered,combos[0])]);
 assert.equal(buildUniqueAdaptiveCombo(ordered,{}, {},{},state,seen).x.value,2);
 seen.add(buildComboKey(ordered,combos[1]));
 assert.equal(buildUniqueAdaptiveCombo(ordered,{}, {},{},state,seen),null);
});
test('resume handles metadata, quoted labels, zero metrics and validates columns',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'optimizer-test-'));
 try {
 const file=path.join(dir,'results.csv');
 fs.writeFileSync(file,'Run Date,today\nFIXED SETTINGS,,\nParameter,Value,\nA,1,\nRESULTS,,\n"Length, fast",Net Profit ($),Max Drawdown ($),Total Trades,Profitable Trades,Win Rate (%),Profit Factor,Score\n10,0,0,4,0,0,0,0\n');
 const params=[{parameter:'length',label:'Length, fast',type:'numeric'}];
 const result=await readResumeResults(file,params);
 assert.equal(result.hasWinRate,true);assert.equal(result.combos.length,1);assert.equal(result.combos[0].length.value,'10');
 await assert.rejects(readResumeResults(file,[{parameter:'x',label:'Wrong'}]),/columns/);
 fs.appendFileSync(file,'20,1\n');await assert.rejects(readResumeResults(file,params),/incomplete/);
 } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('empty selections are rejected before starting a browser',()=>{
 const {requireOptimizationRows}=require('../run-validation');
 assert.throws(()=>requireOptimizationRows([]),/No parameters selected/);
 assert.throws(()=>requireOptimizationRows(null),/No parameters selected/);
 assert.equal(requireOptimizationRows(ordered),ordered);
});

test('exhaustive iterator stays open between trials and skips resumed values',()=>{
 const {nextUnseenCombo}=require('../runner');
 const iterator=generateFilteredCombos(ordered,{}, {},{});
 const seen=new Set();
 const first=nextUnseenCombo(iterator,ordered,seen);assert.equal(first.x.value,1);
 seen.add(buildComboKey(ordered,first));
 assert.equal(nextUnseenCombo(iterator,ordered,seen).x.value,2);
 assert.equal(nextUnseenCombo(iterator,ordered,seen),null);
 const resumed=generateFilteredCombos(ordered,{}, {},{});
 assert.equal(nextUnseenCombo(resumed,ordered,seen).x.value,2);
});
