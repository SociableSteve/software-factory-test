'use strict';
const test=require('node:test'); const assert=require('node:assert/strict'); const fs=require('node:fs'); const os=require('node:os'); const path=require('node:path');
const {createServer}=require('../server');
const report={csvExport:true,columns:['Customer','Total'],rows:[['Ada',42],['Grace, Jr.',17]]};
async function fixture(){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'smoke-history-'));const revision='a'.repeat(40);const release=path.join(dir,revision);fs.mkdirSync(release);fs.writeFileSync(path.join(release,'report.json'),JSON.stringify(report));fs.symlinkSync(release,path.join(dir,'current'));const old=process.env.FACTORY_TEST_REPORT_DIR;process.env.FACTORY_TEST_REPORT_DIR=dir;const server=createServer(0);await new Promise(r=>server.listen(0,'127.0.0.1',r));return {dir,server,port:server.address().port,restore(){if(old===undefined)delete process.env.FACTORY_TEST_REPORT_DIR;else process.env.FACTORY_TEST_REPORT_DIR=old;}};}
test('recent smoke outcomes retain check states, revisions, times and reasons in a bounded list',async t=>{const f=await fixture();t.after(async()=>{await new Promise(r=>f.server.close(r));fs.rmSync(f.dir,{recursive:true,force:true});f.restore();});
 const first=await fetch(`http://127.0.0.1:${f.port}/factory/smoke?sha=${'a'.repeat(40)}&environment=test`).then(r=>r.json());assert.equal(first.state,'pass');assert.ok(first.timestamp);
 const failedReport={...report,csvExport:false};fs.writeFileSync(path.join(f.dir,'current','report.json'),JSON.stringify(failedReport));
 const failure=await fetch(`http://127.0.0.1:${f.port}/factory/smoke?sha=${'a'.repeat(40)}&environment=test`).then(r=>r.json());assert.equal(failure.state,'fail');assert.match(failure.evidence,/did not match/);
 const history=JSON.parse(fs.readFileSync(path.join(f.dir,'smoke-results.json'),'utf8'));assert.equal(history.length,2);assert.equal(history[0].sha,'a'.repeat(40));assert.ok(history[0].timestamp);assert.equal(history[0].state,'fail');assert.equal(history[0].evidence,failure.evidence);assert.equal(history[1].state,'pass');
 const response=await fetch(`http://127.0.0.1:${f.port}/factory/smoke/recent?format=json`);assert.equal(response.status,200);const body=await response.json();assert.deepEqual(body.results,history);
});
test('recent smoke outcomes are empty when no retained history exists',async t=>{const f=await fixture();t.after(async()=>{await new Promise(r=>f.server.close(r));fs.rmSync(f.dir,{recursive:true,force:true});f.restore();});const response=await fetch(`http://127.0.0.1:${f.port}/factory/smoke/recent?format=json`);assert.equal(response.status,200);assert.deepEqual(await response.json(),{results:[]});});
test('recent smoke outcomes cap malformed-or-excess history and preserve absent optional details',async t=>{const f=await fixture();t.after(async()=>{await new Promise(r=>f.server.close(r));fs.rmSync(f.dir,{recursive:true,force:true});f.restore();});const entries=Array.from({length:25},(_,i)=>({sha:String(i),state:i===0?'fail':'pass'}));fs.writeFileSync(path.join(f.dir,'smoke-results.json'),JSON.stringify(entries));const body=await fetch(`http://127.0.0.1:${f.port}/factory/smoke/recent?format=json`).then(r=>r.json());assert.equal(body.results.length,20);assert.deepEqual(body.results[0],entries[0]);assert.equal(body.results[0].evidence,undefined);});

test('pending smoke requests for mismatched revision or environment do not create history', async t => {
 const f=await fixture();
 t.after(async()=>{await new Promise(r=>f.server.close(r));fs.rmSync(f.dir,{recursive:true,force:true});f.restore();});
 const prior=[{sha:'older',state:'pass'}];
 fs.writeFileSync(path.join(f.dir,'smoke-results.json'),JSON.stringify(prior));
 for (const query of [`sha=${'b'.repeat(40)}&environment=test`,`sha=${'a'.repeat(40)}&environment=production`]) {
  const response=await fetch(`http://127.0.0.1:${f.port}/factory/smoke?${query}`);
  const result=await response.json();
  assert.equal(result.state,'pending');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.dir,'smoke-results.json'),'utf8')),prior);
 }
});
