import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { setTimeout as pause } from 'node:timers/promises';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));

if (fs.existsSync('.env.local')) {
  process.loadEnvFile('.env.local');
}

const { values: args } = parseArgs({
  options: {
    apply: { type: 'boolean' },
    limit: { type: 'string' },
    'dry-run': { type: 'boolean' },
  },
});

if (args.apply && args['dry-run']) {
  throw Error('Choose --apply or --dry-run.');
}

const rosterFile = 'data/players.json';
const roster = JSON.parse(fs.readFileSync(rosterFile, 'utf8'));
const limit = Number(args.limit ?? roster.length);

if (!Number.isSafeInteger(limit) || limit < 1) {
  throw Error('Use a positive integer for --limit.');
}

const selected = roster.slice(0, limit);
const base = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const key = process.env.SUPABASE_SECRET_KEY;
const bucket = 'player-photos';
const journalFile = 'data/photo-import.json';

const journal = fs.existsSync(journalFile)
  ? JSON.parse(fs.readFileSync(journalFile, 'utf8'))
  : {};

function atomicWrite(path, content) {
  const temporaryPath = path + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporaryPath, content);
  fs.renameSync(temporaryPath, path);
}

function json(value) {
  return JSON.stringify(value, null, 2) + '\n';
}

function fold(value) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

async function request(url, options = {}) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, {
      ...options,
      signal: AbortSignal.timeout(60000),
      redirect: 'error',
    });

    if (response.ok) return response;

    if (attempt < 3 && [429, 502, 503, 504].includes(response.status)) {
      const retrySeconds = Number(response.headers.get('retry-after')) || 0;
      await pause(Math.max(2 ** attempt * 2000, retrySeconds * 1000));
      continue;
    }

    const detail = (await response.text()).slice(0, 240);
    throw Error(`${response.status} ${new URL(url).hostname} ${detail}`);
  }
}

const agent = {
  'User-Agent':
    'EloRankRosterImporter/1.0 (' +
    (process.env.WIKIMEDIA_CONTACT || 'interactive local import') +
    ')',
};

async function wiki(host, params) {
  await pause(400);
  const url = new URL('https://' + host + '/w/api.php');
  url.search = new URLSearchParams({
    ...params,
    format: 'json',
    formatversion: '2',
  });

  const result = await (await request(url, { headers: agent })).json();
  if (result.error) throw Error(result.error.info);
  return result;
}

function wikidata(params) {
  return wiki('www.wikidata.org', params);
}

async function entities(ids, props) {
  if (!ids.length) return [];

  const result = await wikidata({
    action: 'wbgetentities',
    ids: ids.join('|'),
    props,
    languages: 'en',
  });

  return Object.values(result.entities);
}

function claims(entity, property) {
  return (entity.claims?.[property] || [])
    .filter(claim => claim.rank !== 'deprecated')
    .map(claim => claim.mainsnak.datavalue?.value);
}

function claimIds(entity, property) {
  return claims(entity, property).map(value => value?.id).filter(Boolean);
}

function hasName(entity, name) {
  const names = [entity.labels?.en, ...(entity.aliases?.en || [])];
  return names.some(alias => alias && fold(alias.value) === fold(name));
}

async function identify(player) {
  const hits = await wikidata({
    action: 'wbsearchentities',
    search: player.name,
    language: 'en',
    limit: '15',
  });

  if (
    hits['search-continue'] &&
    hits.search.every(hit => fold(hit.label) === fold(player.name))
  ) {
    return null;
  }

  const records = await entities(
    hits.search.map(hit => hit.id),
    'labels|aliases|claims',
  );

  const candidates = records.filter(entity =>
    claimIds(entity, 'P31').includes('Q5') &&       // Human
    claimIds(entity, 'P21').includes('Q6581097') && // Male
    claimIds(entity, 'P106').includes('Q937857') && // Association footballer
    hasName(entity, player.name),
  );

  const matched = [];

  for (const entity of candidates) {
    const countryIds = new Set([
      ...claimIds(entity, 'P27'),   // Citizenship
      ...claimIds(entity, 'P1532'), // Country for sport
    ]);

    const countries = await entities([...countryIds], 'labels|aliases');

    if (countries.some(country => hasName(country, player.nationality))) {
      matched.push(entity);
    }
  }

  return matched.length === 1 ? matched[0] : null;
}

async function findPhoto(player) {
  const entity = await identify(player);
  const filename = entity && claims(entity, 'P18').find(
    value => typeof value === 'string' && /\.(jpe?g|png|webp)$/i.test(value),
  );

  if (!filename) return null;

  const result = await wiki('commons.wikimedia.org', {
    action: 'query',
    titles: 'File:' + filename,
    prop: 'imageinfo',
    iiprop: 'url|extmetadata',
    iiurlwidth: '960',
    iiextmetadatalanguage: 'en',
    redirects: '1',
  });

  const info = result.query?.pages?.[0]?.imageinfo?.[0];
  const metadata = info?.extmetadata;
  const license = metadata?.LicenseUrl?.value || '';

  const acceptedLicense =
    /^https?:\/\/creativecommons\.org\/(licenses\/(by|by-sa)\/(1\.0|2\.0|2\.5|3\.0|4\.0)|publicdomain\/zero\/1\.0)\/?$/i;

  if (!acceptedLicense.test(license)) return null;

  const author = metadata.Attribution?.value || metadata.Artist?.value;
  if (!author || /\bunknown\b/i.test(author)) return null;

  const src = info.thumburl || info.url;
  const allowedOrigins = [
    'https://upload.wikimedia.org',
    'https://thumb.wikimedia.org',
  ];

  if (!src || !allowedOrigins.includes(new URL(src).origin)) return null;

  return {
    src,
    filename,
    author,
    license,
    source: info.descriptionurl,
    entity: entity.id,
    notice: metadata.Credit?.value || '',
    changes: 'Resized and encoded as WebP',
  };
}

function supabase(path, method, body, extraHeaders = {}) {
  const headers = {
    apikey: key,
    'Content-Type': 'application/json',
    ...extraHeaders,
  };

  if (key.startsWith('eyJ')) {
    headers.Authorization = 'Bearer ' + key;
  }

  return request(base + path, { method, headers, body });
}

function writeCredits() {
  const file = 'public/credits.txt';
  const marker = '\n=== EloRank player photographs ===\n';
  const original = fs.readFileSync(file, 'utf8').split(marker)[0];

  const lines = Object.values(journal).map(entry =>
    [
      entry.name,
      entry.filename,
      entry.author,
      entry.notice,
      entry.source,
      entry.license,
      entry.changes,
    ].filter(Boolean).join('\n'),
  );

  atomicWrite(file, original + marker + lines.join('\n\n') + '\n');
}

let sharp;

if (args.apply) {
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(base) || !key) {
    throw Error('Set SUPABASE_URL and SUPABASE_SECRET_KEY in .env.local.');
  }

  sharp = (await import('sharp')).default;

  const bucketInfo = await (
    await supabase('/storage/v1/bucket/' + bucket, 'GET')
  ).json();

  if (!bucketInfo.public) {
    throw Error('Set the player-photos bucket to public first.');
  }

  for (let offset = 0; offset < selected.length; offset += 200) {
    const rows = selected.slice(offset, offset + 200).map(player => ({
      id: player.id,
      name: player.name,
      nationality: player.nationality,
      position: player.position,
      team: player.team,
      is_legend: player.is_legend,
    }));

    await supabase('/rest/v1/players?on_conflict=id', 'POST', JSON.stringify(rows), {
      Prefer: 'resolution=ignore-duplicates,return=minimal',
    });
  }
}

console.log(`${args.apply ? 'Import' : 'Preview'} — ${selected.length} of ${roster.length} players`);

for (const player of selected) {
  let entry = journal[player.id];

  if (!entry || (args.apply && entry.project !== base)) {
    const found = await findPhoto(player);

    if (!found) {
      console.log('Review / keep illustration:', player.name);
      continue;
    }

    console.log('Matched:', player.name, found.source);
    if (!args.apply) continue;

    const response = await request(found.src, { headers: agent });
    const bytes = Buffer.from(await response.arrayBuffer());
    const output = await sharp(bytes)
      .rotate()
      .resize({
        width: 960,
        height: 960,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 80 })
      .toBuffer();

    const hash = createHash('sha256').update(output).digest('hex').slice(0, 16);
    const object = `${bucket}/${player.id}-${hash}.webp`;

    await supabase('/storage/v1/object/' + object, 'POST', output, {
      'Content-Type': 'image/webp',
      'x-upsert': 'true',
    });

    entry = {
      ...found,
      name: player.name,
      project: base,
      url: base + '/storage/v1/object/public/' + object,
    };

    journal[player.id] = entry;
    atomicWrite(journalFile, json(journal));
  }

  if (!args.apply) {
    console.log('Previously imported:', player.name);
    continue;
  }

  writeCredits();

  await supabase(
    '/rest/v1/players?id=eq.' + encodeURIComponent(player.id),
    'PATCH',
    JSON.stringify({ image_url: entry.url }),
  );

  player.image_url = entry.url;
  atomicWrite(rosterFile, json(roster));
  console.log('Synced:', player.name);
}