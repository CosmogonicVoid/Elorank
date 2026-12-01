import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { setTimeout as pause } from 'node:timers/promises';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
if (fs.existsSync('.env.local')) process.loadEnvFile('.env.local');
const {values: args} = parseArgs({options:{apply:{type:'boolean'},limit:{type:'string'},'dry-run':{type:'boolean'}}});
if (args.apply && args['dry-run']) throw Error('Choose --apply or --dry-run.');
const rosterFile = 'data/players.json';
const roster = JSON.parse(fs.readFileSync(rosterFile));
const limit = Number(args.limit ?? roster.length);
if (!Number.isSafeInteger(limit) || limit < 1) throw Error('Use a positive integer for --limit.');
const selected = roster.filter(p =>
    p.name === "Johan Cruyff" && p.nationality === "Netherlands"
  );
  if (selected.length !== 1) throw Error("Could not identify Cruyff in this roster.");
const base = (process.env.SUPABASE_URL || '').replace(/\/$/,'');
const key = process.env.SUPABASE_SECRET_KEY;
const bucket = 'player-photos';
const journalFile = 'data/photo-import.json';
const journal = fs.existsSync(journalFile) ? JSON.parse(fs.readFileSync(journalFile)) : {};
const atomic = (path,content) => {
  const tmp = path + '.' + process.pid + '.tmp';
  if (path === 'public/credits.txt' && fs.existsSync(path) &&
        fs.readFileSync(path, 'utf8') === content) return;
  fs.writeFileSync(tmp,content);
  // Retry Windows file locks
  const delay = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(tmp, path);
      break;
    } catch (error) {
      if (!["EPERM", "EBUSY", "EACCES"].includes(error.code) || attempt >= 7) throw error;
      const ms = Math.min(250 * 2 ** attempt, 4000);
      console.log("Waiting for Windows to release", path, "(" + ms + " ms)");
      Atomics.wait(delay, 0, 0, ms);
    }
  }
};
const json = value => JSON.stringify(value,null,2)+'\n';
const fold = s => s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim();
async function request(url,options={}) {
  for (let i=0;;i++) {
    const r = await fetch(url,{...options,signal:AbortSignal.timeout(60000),redirect:'error'});
    if (r.ok) return r;
    if (i<3 && [429,502,503,504].includes(r.status)) {
      await pause(Math.max(2**i*2000,(Number(r.headers.get('retry-after'))||0)*1000));
      continue;
    }
    throw Error(r.status+' '+new URL(url).hostname+' '+(await r.text()).slice(0,240));
  }
}
const agent = {'User-Agent':'EloRankRosterImporter/1.0 ('+(process.env.WIKIMEDIA_CONTACT || 'interactive local import')+')'};
async function wiki(host,params) {
  await pause(400);
  const url = new URL('https://'+host+'/w/api.php');
  url.search = new URLSearchParams({...params,format:'json',formatversion:'2'});
  const result = await (await request(url,{headers:agent})).json();
  if (result.error) throw Error(result.error.info);
  return result;
}
const wd = params => wiki('www.wikidata.org',params);
async function entities(ids,props) {
  if (!ids.length) return [];
  return Object.values((await wd({action:'wbgetentities',ids:ids.join('|'),props,languages:'en'})).entities);
}
const claims = (e,p) => (e.claims?.[p]||[]).filter(c=>c.rank!=='deprecated').map(c=>c.mainsnak.datavalue?.value);
const ids = (e,p) => claims(e,p).map(v=>v?.id).filter(Boolean);
async function identify(p) {
  const hits = await wd({action:'wbsearchentities',search:p.name,language:'en',limit:'15'});
  if (hits['search-continue'] && hits.search.every(h=>fold(h.label)===fold(p.name))) return null;
  const candidates = (await entities(hits.search.map(h=>h.id),'labels|aliases|claims')).filter(e=>
    ids(e,'P31').includes('Q5') && ids(e,'P21').includes('Q6581097') &&
    ids(e,'P106').includes('Q937857') &&
    [e.labels?.en,...(e.aliases?.en||[])].some(a=>a && fold(a.value)===fold(p.name)));
  const matched=[];
  for (const e of candidates) {
    const countries=await entities([...new Set([...ids(e,'P27'),...ids(e,'P1532')])],'labels|aliases');
    if (countries.some(c=>[c.labels?.en,...(c.aliases?.en||[])].some(a=>a && fold(a.value)===fold(p.nationality)))) matched.push(e);
  }
  return matched.length===1 ? matched[0] : null;
}
async function photo(p) {
  const entity = { id: "Q531814" };
  const filename = "Johan Cruijff (1974).jpg";
  if (!filename) return null;
  const data=await wiki('commons.wikimedia.org',{action:'query',titles:'File:'+filename,prop:'imageinfo',iiprop:'url|extmetadata',iiurlwidth:'960',redirects:'1',iiextmetadatalanguage:'en'});
  const info=data.query?.pages?.[0]?.imageinfo?.[0], m=info?.extmetadata;
  const license=m?.LicenseUrl?.value || '';
  if (!/^https?:\/\/creativecommons\.org\/(licenses\/(by|by-sa)\/(1\.0|2\.0|2\.5|3\.0|4\.0)|publicdomain\/zero\/1\.0)\/?$/i.test(license)) return null;
  const author=m.Attribution?.value || m.Artist?.value;
  if (!author || /\bunknown\b/i.test(author)) return null;
  const src=info.thumburl || info.url;
  if (!['https://upload.wikimedia.org','https://thumb.wikimedia.org'].includes(new URL(src).origin)) return null;
  return {src,filename,author,license,source:info.descriptionurl,entity:entity.id,notice:m.Credit?.value||'',changes:'Resized and encoded as WebP'};
}
function db(path,method,body,extra={}) {
  const headers={apikey:key,'Content-Type':'application/json',...extra};
  if (key.startsWith('eyJ')) headers.Authorization='Bearer '+key;
  return request(base+path,{method,headers,body});
}
function credits() {
  const file='public/credits.txt', marker='\n=== EloRank player photographs ===\n';
  const original=fs.readFileSync(file,'utf8').split(marker)[0];
  const lines=Object.values(journal).map(e=>[e.name,e.filename,e.author,e.notice,e.source,e.license,e.changes].filter(Boolean).join('\n'));
  atomic(file,original+marker+lines.join('\n\n')+'\n');
}
let sharp;
if (args.apply) {
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(base) || !key) throw Error('Set SUPABASE_URL and SUPABASE_SECRET_KEY in .env.local.');
  sharp=(await import('sharp')).default;
  const bucketInfo=await (await db('/storage/v1/bucket/'+bucket,'GET')).json();
  if (!bucketInfo.public) throw Error('Set player-photos to public first.');
  for(let i=0;i<selected.length;i+=200) {
    const rows=selected.slice(i,i+200).map(({id,name,nationality,position,team,is_legend})=>({id,name,nationality,position,team,is_legend}));
    await db('/rest/v1/players?on_conflict=id','POST',JSON.stringify(rows),{Prefer:'resolution=ignore-duplicates,return=minimal'});
  }
}
console.log((args.apply?'Import':'Preview')+' — '+selected.length+' of '+roster.length+' players');
for (const p of selected) {
  let entry=journal[p.id];
  if (!entry || (args.apply && entry.project!==base)) {
    // Retry temporary Wikimedia search errors
    let found;
    let deferred = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        found = await photo(p);
        break;
      } catch (error) {
        const message = String(error.message || error);
        const temporary = /too busy|try again later|maxlag|rate.?limit|timed?\s*out|fetch failed|^(429|502|503|504)\b/i.test(message);
        if (!temporary) throw error;
        if (attempt === 3) {
          console.warn("Deferred:", p.name, "-", message);
          deferred = true;
          break;
        }
        const seconds = 10 * 2 ** attempt;
        console.log("Waiting", seconds, "seconds before retrying", p.name);
        await new Promise(resolve => setTimeout(resolve, seconds * 1000));
      }
    }
    if (deferred) continue;
    if (!found) { console.log('Review / keep illustration:',p.name); continue; }
    console.log('Matched:',p.name,found.source);
    if (!args.apply) continue;
    const bytes=Buffer.from(await (await request(found.src,{headers:agent})).arrayBuffer());
    const output=await sharp(bytes).rotate().resize({width:960,height:960,fit:'inside',withoutEnlargement:true}).webp({quality:80}).toBuffer();
    const hash=createHash('sha256').update(output).digest('hex').slice(0,16);
    const object=bucket+'/'+p.id+'-'+hash+'.webp';
    await db('/storage/v1/object/'+object,'POST',output,{'Content-Type':'image/webp','x-upsert':'true'});
    entry={...found,name:p.name,project:base,url:base+'/storage/v1/object/public/'+object};
    journal[p.id]=entry;
    atomic(journalFile,json(journal));
  }
  if (!args.apply) { console.log('Previously imported:',p.name); continue; }
  credits();
  await db('/rest/v1/players?id=eq.'+encodeURIComponent(p.id),'PATCH',JSON.stringify({image_url:entry.url}));
  p.image_url=entry.url;
  atomic(rosterFile,json(roster));
  console.log('Synced:',p.name);
}
