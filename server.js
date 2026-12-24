'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const COLUMNS = ['Customer', 'Total'];
const SEED_ROWS = [['Ada', 42], ['Grace, Jr.', 17]];
const ENVIRONMENT = 'test';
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
  if(u.pathname==='/report' || u.pathname==='/report.csv') {
   if(u.pathname==='/report') { send(res,200,'application/json',JSON.stringify(report)); return; }
   const csv=download(report); send(res,csv===null?404:200,'text/csv',csv||'',revision);return;
  }
  if(u.pathname==='/dashboard') {
   const csv=download(report);
   const escapeHtml=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
   const columns=Array.isArray(report?.columns)?report.columns:[];
   const rows=Array.isArray(report?.rows)?report.rows:[];
   const title=typeof report?.title==='string'?report.title:'Report';
   const header=columns.map((value,i)=>`<th scope="col"><button type="button" class="sort-button" data-column="${i}">${escapeHtml(value)}</button></th>`).join('');
   const body=rows.map(row=>`<tr>${columns.map((_,i)=>`<td>${escapeHtml(Array.isArray(row)?row[i]??'':'')}</td>`).join('')}</tr>`).join('');
   const link=`<p><a href="/report">View report JSON</a></p>${csv===null?'':`<p><a href="/report.csv" download>Download CSV</a></p>`}`;
   const html=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>table{border-collapse:collapse}th,td{padding:0.75rem 1rem}[data-density="compact"] th,[data-density="compact"] td{padding:0.25rem 0.5rem}</style></head><body><main><h1>${escapeHtml(title)}</h1><fieldset><legend>Row density</legend><label><input type="radio" name="density" value="compact"> Compact</label> <label><input type="radio" name="density" value="spacious" checked> Spacious</label></fieldset><label for="report-search">Search by ${escapeHtml(columns[0]??'first column')}</label> <input id="report-search" type="search" aria-label="Search by ${escapeHtml(columns[0]??'first column')}"><p id="empty-state" role="status"${rows.length===0?'':' hidden'}>No matching rows.</p><label for="sort-order">Sort order</label> <select id="sort-order"><option value="original">Original order</option>${columns.map((value,i)=>`<option value="${i}">${escapeHtml(value)}</option>`).join('')}</select><span id="sort-announcement" class="visually-hidden" aria-live="polite"></span><table><caption>Customer report</caption><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table>${link}</main><script>const columns=${JSON.stringify(columns)};const search=document.getElementById('report-search');const rows=[...document.querySelectorAll('tbody tr')];const originalRows=[...rows];const body=document.querySelector('tbody');const sortOrder=document.getElementById('sort-order');const announcement=document.getElementById('sort-announcement');const headers=[...document.querySelectorAll('thead th')];const empty=document.getElementById('empty-state');let sortedRows=originalRows;let activeColumn=-1;let ascending=true;function stableSort(column,asc){const values=originalRows.map(row=>row.cells[column]?.textContent??'');const numericColumn=values.every(value=>value.trim()!==''&&Number.isFinite(Number(value)));return originalRows.map((row,index)=>({row,index,value:values[index]})).sort((a,b)=>{const compare=numericColumn?Number(a.value)-Number(b.value):a.value.toLocaleLowerCase().localeCompare(b.value.toLocaleLowerCase());return compare===0?a.index-b.index:(asc?compare:-compare);}).map(item=>item.row);}function syncSortControls(){sortOrder.value=activeColumn<0?'original':String(activeColumn);headers.forEach((header,index)=>{if(index===activeColumn)header.setAttribute('aria-sort',ascending?'ascending':'descending');else header.removeAttribute('aria-sort');});}function applySort(){syncSortControls();sortedRows=activeColumn<0?originalRows:stableSort(activeColumn,ascending);for(const row of sortedRows)body.appendChild(row);for(const row of rows){const match=row.cells[0]?.textContent.toLocaleLowerCase().includes(search.value.toLocaleLowerCase())??false;row.hidden=!match;}empty.hidden=rows.some(row=>!row.hidden);}for(const button of document.querySelectorAll('.sort-button'))button.addEventListener('click',()=>{const col=Number(button.dataset.column);if(activeColumn===col)ascending=!ascending;else{activeColumn=col;ascending=true;}sortOrder.value=String(col);announcement.textContent=button.textContent+' sorted '+(ascending?'ascending':'descending');applySort();});sortOrder.addEventListener('change',()=>{const column=sortOrder.value==='original'?-1:Number(sortOrder.value);if(column===activeColumn&&column>=0)ascending=!ascending;else{activeColumn=column;ascending=true;}announcement.textContent=activeColumn<0?'Original report order restored':columns[activeColumn]+' sorted '+(ascending?'ascending':'descending');applySort();});const density=document.querySelectorAll('input[name=\"density\"]');for(const option of density){if(option.checked)document.body.dataset.density=option.value;option.addEventListener('change',()=>{document.body.dataset.density=option.value;});}search.addEventListener('input',applySort);</script></body></html>`;
   send(res,200,'text/html; charset=utf-8',html,revision);return;
  }
  if(u.pathname==='/factory/smoke') {
   const matches=queryValue(u,'sha')===revision, envMatches=queryValue(u,'environment')===ENVIRONMENT;
   const healthy=matches&&envMatches&&await smokeCheck(Number(server.address()?.port||port),revision,report);
   const state=healthy?'pass':matches&&envMatches?'fail':'pending';
   const evidence=healthy?`GET /report.csv returned all report rows with headers and CSV escaping for ${revision} in ${ENVIRONMENT}`:'CSV endpoint did not match the report at the requested revision';
   send(res,200,'application/json',JSON.stringify({sha:revision,environment:ENVIRONMENT,state,evidence}));return;
  }
  send(res,404,'text/plain','');
 });
 return server;
}
if(require.main===module) { const port=Number.parseInt(process.env.FACTORY_TEST_REPORT_PORT||'18761',10); createServer(port).listen(port,'127.0.0.1'); }
module.exports={createServer,loadRelease,validReport,download,validCsv,parseCsv};
