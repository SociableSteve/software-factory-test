'use strict';
const test=require('node:test'); const assert=require('node:assert/strict'); const fs=require('node:fs'); const os=require('node:os'); const path=require('node:path');
const {createServer}=require('../server');
const report={csvExport:true,columns:['Customer','Total'],rows:[['Ada',42],['Grace, Jr.',17]]};
async function fixture(){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'smoke-view-'));const revision='a'.repeat(40);const release=path.join(dir,revision);fs.mkdirSync(release);fs.writeFileSync(path.join(release,'report.json'),JSON.stringify(report));fs.symlinkSync(release,path.join(dir,'current'));const old=process.env.FACTORY_TEST_REPORT_DIR;process.env.FACTORY_TEST_REPORT_DIR=dir;const server=createServer(0);await new Promise(r=>server.listen(0,'127.0.0.1',r));return {dir,server,port:server.address().port,restore(){if(old===undefined)delete process.env.FACTORY_TEST_REPORT_DIR;else process.env.FACTORY_TEST_REPORT_DIR=old;}};}
test('recent smoke page renders states, revision, time and available evidence without requiring one',async t=>{
 const f=await fixture();t.after(async()=>{await new Promise(r=>f.server.close(r));fs.rmSync(f.dir,{recursive:true,force:true});f.restore();});
 const revision='a'.repeat(40), checked='2026-12-22T12:34:56.000Z';
 fs.writeFileSync(path.join(f.dir,'smoke-results.json'),JSON.stringify([
  {sha:revision,state:'fail',timestamp:checked,evidence:'CSV endpoint did not match the report'},
  {sha:'b'.repeat(40),state:'fail'},
  {sha:'c'.repeat(40),state:'pass',timestamp:checked},
  {sha:'d'.repeat(40),state:'pending',timestamp:checked}
 ]));
 const response=await fetch(`http://127.0.0.1:${f.port}/factory/smoke/recent`);
 assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/text\/html/);
 const html=await response.text();
 for(const text of ['Failed','Passed','Pending',revision,'2026-12-22 12:34:56 UTC','CSV endpoint did not match the report','Evidence unavailable']) assert.ok(html.includes(text),`expected HTML to include ${text}`);
 assert.match(html, /<html lang="en">/);
 assert.match(html, /<meta charset="utf-8">/);
 assert.match(html, /<p class="evidence">CSV endpoint did not match the report<\/p>/);
 assert.equal((html.match(/class=\\"reason\\"/g)||[]).length,0);
 assert.equal((html.match(/<p class="evidence">/g)||[]).length,4);
 assert.match(html, /<p class="evidence">Evidence unavailable<\/p>/);
});

test('recent smoke history filters by revision without changing unfiltered results and handles malformed details',async t=>{
 const f=await fixture();t.after(async()=>{await new Promise(r=>f.server.close(r));fs.rmSync(f.dir,{recursive:true,force:true});f.restore();});
 const selected='a'.repeat(40), other='b'.repeat(40);
 const records=[
  {sha:selected,state:'pass',timestamp:'2026-12-22T12:34:56.000Z',evidence:'CSV validated'},
  {sha:other,state:'fail',timestamp:'2026-12-22T12:34:56.000Z',evidence:'Failure evidence'},
  {sha:selected,state:'unexpected',timestamp:'not-a-date',evidence:42},
  {sha:selected,state:null,evidence:{detail:'unknown'}}
 ];
 fs.writeFileSync(path.join(f.dir,'smoke-results.json'),JSON.stringify(records));
 const unfiltered=await fetch(`http://127.0.0.1:${f.port}/factory/smoke/recent`).then(r=>r.text());
 assert.equal((unfiltered.match(/<li>/g)||[]).length,3);
 assert.ok(unfiltered.includes('CSV validated'));
 const filtered=await fetch(`http://127.0.0.1:${f.port}/factory/smoke/recent?sha=${selected}`).then(r=>r.text());
 assert.equal((filtered.match(/<li>/g)||[]).length,2);assert.ok(filtered.includes(selected));assert.ok(!filtered.includes(other));
 assert.match(filtered,/Outcome unavailable/);assert.match(filtered,/Outcome unavailable \(unrecognized value:/);
 assert.match(filtered,/Evidence unavailable/);assert.match(filtered,/Evidence unavailable \(invalid data\)/);assert.match(filtered,/Time unavailable/);
});
