'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const COLUMNS = ['Customer', 'Total'];
const SEED_ROWS = [['Ada', 42], ['Grace, Jr.', 17]];
const ENVIRONMENT = 'test';
const MAX_SMOKE_RESULTS = 20;
function loadSmokeResults() {
 const file=path.join(directory(),'smoke-results.json');
 try {
  const results=JSON.parse(fs.readFileSync(file,'utf8'));
  return Array.isArray(results)?results.filter(x=>x&&typeof x==='object'&&!Array.isArray(x)&&typeof x.sha==='string'&&typeof x.state==='string').slice(0,MAX_SMOKE_RESULTS):[];
 } catch (_) { return []; }
}
function directory() { return process.env.FACTORY_TEST_REPORT_DIR || '.'; }
function loadRelease() {
  const dir = directory(), pointer = path.join(dir, 'current');
  const release = fs.existsSync(pointer) ? fs.realpathSync(pointer) : dir;
  const revision = path.basename(release);
  return { revision, report: JSON.parse(fs.readFileSync(path.join(release, 'report.json'), 'utf8')) };
}
function validReport(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report) || typeof report.csvExport !== 'boolean' || JSON.stringify(report.columns) !== JSON.stringify(COLUMNS) || !Array.isArray(report.rows) || report.rows.length < 2) return false;
  return report.rows.every((r, i) => Array.isArray(r) && r.length === 2 && typeof r[0] === 'string' && r[0].trim() !== '' && Number.isSafeInteger(r[1]) && (i >= SEED_ROWS.length || (r[0] === SEED_ROWS[i][0] && r[1] === SEED_ROWS[i][1])));
}
function quote(v) { return /[,"\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v; }
function download(r) {
  if (!r || r.csvExport !== true || !Array.isArray(r.columns) || !Array.isArray(r.rows)) return null;
  if (r.columns.length < 2 || typeof r.columns[0] !== 'string' || typeof r.columns[1] !== 'string') return null;
  let out = `${quote(r.columns[0])},${quote(r.columns[1])}\r\n`;
  for (const row of r.rows) { if (!Array.isArray(row) || row.length < 2 || typeof row[0] !== 'string' || !Number.isSafeInteger(row[1])) return null; out += `${quote(row[0])},${row[1]}\r\n`; }
  return out;
}
function parseCsv(s) {
  const rows=[]; let row=[], field='', quoted=false, after=false;
  for(let i=0;i<s.length;i++) { const c=s[i];
    if(quoted) { if(c==='"') { if(s[i+1]==='"'){field+='"';i++;} else {quoted=false;after=true;} } else field+=c; continue; }
    if(after) { if(c===','){row.push(field);field='';after=false;} else if(c==='\r'&&s[i+1]==='\n'){row.push(field);rows.push(row);row=[];field='';after=false;i++;} else return null; continue; }
    if(c==='"'&&field==='') quoted=true;
    else if(c==='"') return null;
    else if(c===','){row.push(field);field='';}
    else if(c==='\n'||(c==='\r'&&s[i+1]==='\n')){row.push(field);rows.push(row);row=[];field='';if(c==='\r')i++;}
    else if(c==='\r') return null; else field+=c;
  }
  if(quoted)return null;
  if(after||field!==''||row.length){row.push(field);rows.push(row);}
  return rows;
}
function validCsv(r, csv) {
  if(!r || r.csvExport!==true || !Array.isArray(r.columns)||r.columns.length<2||!Array.isArray(r.rows)||r.rows.some(x=>!Array.isArray(x)||x.length<2)) return false;
  const parsed=parseCsv(csv); if(!parsed)return false;
  const expected=[[String(r.columns[0]),String(r.columns[1])],...r.rows.map(x=>[x[0],String(x[1])])];
  return JSON.stringify(parsed)===JSON.stringify(expected);
}
function send(res,status,type,body,revision) {
  const headers={'Content-Type':type,'Content-Length':Buffer.byteLength(body),'Connection':'close'};
  if(revision!==undefined)headers['X-Report-Revision']=revision;
  res.writeHead(status,headers);res.end(body);
}
function escapeHtml(value) { return String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;'); }
function displayTime(value) { if(typeof value!=='string') return 'Time unavailable'; const date=new Date(value); return Number.isNaN(date.getTime())?'Time unavailable':`${date.toISOString().slice(0,19).replace('T',' ')} UTC`; }
function recentHtml(revisionFilter) {
 const allResults=loadSmokeResults();
 const results=revisionFilter===undefined?allResults:allResults.filter(result=>result.sha===revisionFilter);
 const stateLabel={pass:'Passed',fail:'Failed',pending:'Pending'};
 const list=results.length?results.map(result=>{
  const validState=typeof result.state==='string'&&Object.hasOwn(stateLabel,result.state);
  const state=validState?stateLabel[result.state]:typeof result.state==='string'?`Outcome unavailable (unrecognized value: ${escapeHtml(result.state)})`:'Outcome unavailable';
  const evidence=typeof result.evidence==='string'&&result.evidence.trim()?escapeHtml(result.evidence):result.evidence===undefined||result.evidence===null?'Evidence unavailable':'Evidence unavailable (invalid data)';
  return `<li><h2>${state}</h2><p>Revision: <code>${escapeHtml(result.sha)}</code></p><p>Checked: <time>${escapeHtml(displayTime(result.timestamp))}</time></p><p class="evidence">${evidence}</p></li>`;
 }).join(''):'<li>No recent smoke checks</li>';
 const selected=revisionFilter===undefined?'':`<input type="hidden" name="sha" value="${escapeHtml(revisionFilter)}">`;
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Recent smoke checks</title><style>body{font:1rem system-ui,sans-serif;max-width:48rem;margin:2rem auto;padding:0 1rem;color:#17202a}li{border:1px solid #bbb;border-radius:.4rem;margin:1rem 0;padding:1rem}h2{margin-top:0}.evidence{overflow-wrap:anywhere}</style></head><body><main><h1>Recent smoke checks</h1><form method="get"><label for="revision">Filter by revision</label> <input id="revision" name="sha" value="${revisionFilter===undefined?'':escapeHtml(revisionFilter)}"><button type="submit">Filter</button>${selected?' <a href="/factory/smoke/recent">Clear filter</a>':''}</form><ol>${list}</ol></main></body></html>`;
}
function queryValue(url,key) { return url.search.slice(1).split('&').map(p=>p.split('=')).find(p=>p[0]===key)?.[1]?.replaceAll('+',' '); }
function smokeCheck(port, revision, report) {
 return new Promise(resolve=>{
  const sock=net.createConnection({host:'127.0.0.1',port}); let data='';
  const timer=setTimeout(()=>{sock.destroy();resolve(false);},3000);
  sock.on('connect',()=>sock.write('GET /report.csv HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n'));
  sock.on('data',d=>data+=d.toString()); sock.on('error',()=>{clearTimeout(timer);resolve(false);});
  sock.on('end',()=>{clearTimeout(timer);const parts=data.split('\r\n\r\n');resolve(parts.length>=2&&parts[0].includes(`X-Report-Revision: ${revision}`)&&validCsv(report,parts.slice(1).join('\r\n\r\n')));});
 });
}
function createServer(port=Number.parseInt(process.env.FACTORY_TEST_REPORT_PORT||'18761',10)) {
 const server=http.createServer(async(req,res)=>{
  const u=new URL(req.url,'http://127.0.0.1'); let loaded;
  try { loaded=loadRelease(); } catch (_) { send(res,500,'text/plain',''); return; }
  const {revision,report}=loaded;
  if(u.pathname==='/factory/smoke/recent') {
   if(u.searchParams.get('format')==='json' || req.headers.accept?.includes('application/json')) send(res,200,'application/json',JSON.stringify({results:loadSmokeResults()}));
   else send(res,200,'text/html; charset=utf-8',recentHtml(u.searchParams.has('sha')?u.searchParams.get('sha'):undefined));
   return;
  }
  if(u.pathname==='/report' || u.pathname==='/report.csv') {
   if(u.pathname==='/report') { send(res,200,'application/json',JSON.stringify(report)); return; }
   const csv=download(report); send(res,csv===null?404:200,'text/csv',csv||'',revision);return;
  }
  if(u.pathname==='/factory/smoke') {
   const matches=queryValue(u,'sha')===revision, envMatches=queryValue(u,'environment')===ENVIRONMENT;
   const healthy=matches&&envMatches&&await smokeCheck(Number(server.address()?.port||port),revision,report);
   const state=healthy?'pass':matches&&envMatches?'fail':'pending';
   const evidence=healthy?`GET /report.csv returned all report rows with headers and CSV escaping for ${revision} in ${ENVIRONMENT}`:'CSV endpoint did not match the report at the requested revision';
   const result={sha:revision,environment:ENVIRONMENT,state,evidence,timestamp:new Date().toISOString()};
   if (matches && envMatches) {
    try {
    const file=path.join(directory(),'smoke-results.json');let results=[];
    try { results=JSON.parse(fs.readFileSync(file,'utf8'));if(!Array.isArray(results))results=[]; } catch (_) {}
    results.unshift(result);fs.writeFileSync(file,JSON.stringify(results.slice(0,MAX_SMOKE_RESULTS)));
    } catch (_) {}
   }
   send(res,200,'application/json',JSON.stringify(result));return;
  }
  send(res,404,'text/plain','');
 });
 return server;
}
if(require.main===module) { const port=Number.parseInt(process.env.FACTORY_TEST_REPORT_PORT||'18761',10); createServer(port).listen(port,'127.0.0.1'); }
module.exports={createServer,loadRelease,validReport,download,validCsv,parseCsv};
