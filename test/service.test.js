'use strict';
const test=require('node:test'); const assert=require('node:assert/strict'); const fs=require('node:fs'); const os=require('node:os'); const path=require('node:path');
const {createServer,validReport,download,validCsv}=require('../server');
const sample={csvExport:true,columns:['Customer','Total'],rows:[['Ada',42],['Grace, Jr.',17],['Dorian, III',25],['Piper "PJ"',13]]};
async function fixture(report=sample, revision='a'.repeat(40)) {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'report-')); const rel=path.join(dir,revision);fs.mkdirSync(rel);fs.writeFileSync(path.join(rel,'report.json'),JSON.stringify(report));fs.symlinkSync(rel,path.join(dir,'current'));
 const old=process.env.FACTORY_TEST_REPORT_DIR;process.env.FACTORY_TEST_REPORT_DIR=dir;
 const srv=createServer(0); await new Promise(r=>srv.listen(0,'127.0.0.1',r)); const port=srv.address().port;
 return {dir,srv,port,done:async()=>{await new Promise(r=>srv.close(r));fs.rmSync(dir,{recursive:true,force:true});if(old===undefined)delete process.env.FACTORY_TEST_REPORT_DIR;else process.env.FACTORY_TEST_REPORT_DIR=old;}};
}
async function get(port,url){const r=await fetch(`http://127.0.0.1:${port}${url}`);return {status:r.status,headers:r.headers,body:await r.text()};}
test('validation and CSV quoting/first-two-field matching',()=>{
 assert.equal(validReport(sample),true);
 const extended={...sample,rows:sample.rows.map(row=>[...row,'ignored'])};
 assert.equal(validReport(extended),false);
 assert.equal(validReport({...sample,rows:[...sample.rows,[' ',1]]}),false);
 const csv=download(sample);assert.ok(csv.includes('"Grace, Jr.",17\r\n'));assert.ok(csv.includes('"Piper ""PJ""",13\r\n'));assert.equal(validCsv(sample,csv),true);assert.equal(validCsv(sample,csv.replace('25','26')),false);
 assert.equal(download(extended),download(sample));
 const extraColumn={...sample,columns:[...sample.columns,'Extra']};
 assert.equal(download(extraColumn),download(sample));
});
test('report, CSV headers and smoke pass/pending',async t=>{const f=await fixture();t.after(f.done);
 assert.deepEqual(JSON.parse((await get(f.port,'/report')).body),sample);
 const c=await get(f.port,'/report.csv');assert.equal(c.status,200);assert.equal(c.headers.get('x-report-revision'),'a'.repeat(40));assert.equal(c.body,download(sample));
 const s=JSON.parse((await get(f.port,`/factory/smoke?sha=${'a'.repeat(40)}&environment=test`)).body);assert.equal(s.state,'pass');assert.match(s.evidence,/all report rows/);
 const p=JSON.parse((await get(f.port,`/factory/smoke?sha=${'b'.repeat(40)}&environment=test`)).body);assert.equal(p.state,'pending');
});
test('disabled CSV and malformed report smoke fail',async t=>{const f=await fixture({...sample,csvExport:false});t.after(f.done);
 const c=await get(f.port,'/report.csv');assert.equal(c.status,404);assert.equal(c.body,'');assert.equal(c.headers.get('x-report-revision'),'a'.repeat(40));
 const s=JSON.parse((await get(f.port,`/factory/smoke?sha=${'a'.repeat(40)}&environment=test`)).body);assert.equal(s.state,'fail');
});
test('CSV export ignores extra columns and row fields while report endpoint preserves JSON',async t=>{
 const extended={...sample,rows:sample.rows.map((row,i)=>[...row,`extra-${i}`])};
 const f=await fixture(extended);t.after(f.done);
 const json=await get(f.port,'/report');assert.equal(json.status,200);assert.deepEqual(JSON.parse(json.body),extended);
 const csv=await get(f.port,'/report.csv');assert.equal(csv.status,200);assert.equal(csv.body,download(sample));
});
test('invalid report JSON is served as-is, while CSV export follows Rust behavior',async t=>{
 const invalidReports=[
  {...sample,columns:['Customer']},
  {...sample,rows:[['Ada',42]]},
  {...sample,rows:[['Ada',42],['Grace, Jr.',17],[' ',1]]},
  {...sample,rows:[['Ada',42],['Wrong seed',17]]},
  {...sample,rows:[['Ada',42],['Grace, Jr.',Number.MAX_SAFE_INTEGER+1]]},
  {...sample,csvExport:'true'},
 ];
 for(const report of invalidReports){
  assert.equal(validReport(report),false);
  const f=await fixture(report);try {
   const json=await get(f.port,'/report');assert.equal(json.status,200);assert.deepEqual(JSON.parse(json.body),report);
   const csv=await get(f.port,'/report.csv');assert.equal(csv.status,report.csvExport===true && Array.isArray(report.columns) && report.columns.length>=2 && typeof report.columns[0]==='string' && typeof report.columns[1]==='string' && report.rows.every(row=>Array.isArray(row)&&row.length>=2&&typeof row[0]==='string'&&Number.isSafeInteger(row[1])) ? 200 : 404);
  } finally {await f.done();}
 }
});
test('unknown route',async t=>{const f=await fixture();t.after(f.done);assert.equal((await get(f.port,'/nope')).status,404);});

test('smoke check is pending unless both revision and environment match',async t=>{
 const f=await fixture();t.after(f.done);
 for(const query of [`sha=${'a'.repeat(40)}`,`sha=${'a'.repeat(40)}&environment=production`,`sha=${'b'.repeat(40)}&environment=test`]){
  const response=JSON.parse((await get(f.port,`/factory/smoke?${query}`)).body);
  assert.equal(response.state,'pending');
  assert.equal(response.sha,'a'.repeat(40));
  assert.equal(response.environment,'test');
 }
});

test('smoke check is pending when env is present but empty',async t=>{
 const f=await fixture();t.after(f.done);
 const response=JSON.parse((await get(f.port,`/factory/smoke?sha=${'a'.repeat(40)}&env=`)).body);
 assert.equal(response.state,'pending');
 assert.equal(response.sha,'a'.repeat(40));
 assert.equal(response.environment,'test');
});

test('dashboard always links to the JSON report independently of CSV eligibility',async t=>{
 const enabled=await fixture(sample);t.after(enabled.done);
 const page=await get(enabled.port,'/dashboard');
 assert.match(page.body,/<a href="\/report">View report JSON<\/a>/);
 assert.match(page.body,/Download CSV/);
 const disabled=await fixture({...sample,csvExport:false});t.after(disabled.done);
 const disabledPage=await get(disabled.port,'/dashboard');
 assert.match(disabledPage.body,/<a href="\/report">View report JSON<\/a>/);
 assert.doesNotMatch(disabledPage.body,/Download CSV/);
});

test('dashboard renders escaped report, filters by first column, and honors CSV availability',async t=>{
 const unsafe={csvExport:true,title:'<Report>',columns:['Customer','Total'],rows:[['Ada <script>alert(1)</script>',42],['Grace, Jr.',17]]};
 const f=await fixture(unsafe);t.after(f.done);
 const page=await get(f.port,'/dashboard');
 assert.equal(page.status,200);assert.match(page.headers.get('content-type'),/text\/html/);
 assert.match(page.body,/<h1>&lt;Report&gt;<\/h1>/);assert.match(page.body,/Ada &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
 assert.doesNotMatch(page.body,/<script>alert\(1\)<\/script>/);
 assert.match(page.body,/<label for="report-search">/);assert.match(page.body,/Download CSV/);
 assert.match(page.body,/No matching rows\./);assert.match(page.body,/row\.cells\[0\]/);
 const disabled=await fixture({...sample,csvExport:false});t.after(disabled.done);
 const disabledPage=await get(disabled.port,'/dashboard');assert.doesNotMatch(disabledPage.body,/Download CSV/);
 assert.equal((await get(disabled.port,'/report')).status,200);
});

test('dashboard shows accessible no-rows status immediately for a report with columns',async t=>{
 const f=await fixture({...sample,rows:[]});t.after(f.done);
 const page=await get(f.port,'/dashboard');
 assert.equal(page.status,200);
 assert.match(page.body,/<p id="empty-state" role="status">No matching rows\.<\/p>/);
 assert.match(page.body,/<thead><tr><th scope="col"><button[^>]*>Customer<\/button><\/th><th scope="col"><button[^>]*>Total<\/button><\/th><\/tr><\/thead><tbody><\/tbody>/);
});

test('dashboard provides accessible Compact and Spacious density options with Spacious selected',async t=>{
 const f=await fixture();t.after(f.done);
 const page=await get(f.port,'/dashboard');
 assert.match(page.body,/<fieldset[^>]*>\s*<legend>Row density<\/legend>/);
 assert.match(page.body,/<input[^>]*type="radio"[^>]*name="density"[^>]*value="compact"[^>]*>/);
 assert.match(page.body,/<input[^>]*type="radio"[^>]*name="density"[^>]*value="spacious"[^>]*checked/);
 assert.equal((page.body.match(/type="radio"/g)||[]).length,2);
 assert.match(page.body,/data-density/);
 assert.match(page.body,/search\.addEventListener\('input'/);
 const script=page.body.match(/<script>([\s\S]*?)<\/script>/)?.[1];
 assert.ok(script,'dashboard script should be present');
 assert.doesNotThrow(()=>new Function(script),'dashboard script should parse and run');
});

test('dashboard renders keyboard sort controls, accessible direction, and original-order choice',async t=>{
 const f=await fixture();t.after(f.done);
 const page=await get(f.port,'/dashboard');
 assert.match(page.body,/sort-button/);
 assert.match(page.body,/aria-live="polite"/);
 assert.match(page.body,/Original order/);
 assert.match(page.body,/stableSort/);
 assert.match(page.body,/setAttribute/);
 assert.match(page.body,/removeAttribute/);
 assert.match(page.body,/headers\.forEach/);
});

test('dashboard table has a concise native caption and column-scoped headers',async t=>{
 const f=await fixture();t.after(f.done);
 const page=await get(f.port,'/dashboard');
 assert.match(page.body,/<table><caption>Customer report<\/caption><thead><tr><th scope="col">/);
 assert.equal((page.body.match(/<th scope="col">/g)||[]).length,sample.columns.length);
 assert.equal((page.body.match(/<th\b/g)||[]).length,sample.columns.length);
});
