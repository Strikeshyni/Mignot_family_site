import { google } from 'googleapis';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const required = [
  'GOOGLE_SERVICE_ACCOUNT_FILE', 'DRIVE_PHOTO_FOLDER_ID',
  'R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME',
];
for (const key of required) if (!process.env[key]) throw new Error(`Variable manquante : ${key}`);

const serviceAccount = JSON.parse(await readFile(path.resolve(process.env.GOOGLE_SERVICE_ACCOUNT_FILE), 'utf8'));
const auth = new google.auth.GoogleAuth({
  keyFile: path.resolve(process.env.GOOGLE_SERVICE_ACCOUNT_FILE),
  scopes: ['https://www.googleapis.com/auth/drive.readonly'],
});
const drive = google.drive({ version: 'v3', auth });
const s3 = new S3Client({
  region: 'auto',
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY },
});
const folderId = process.env.DRIVE_PHOTO_FOLDER_ID;
const bucket = process.env.R2_BUCKET_NAME;

function personIdFromName(name) {
  const match = String(name).match(/(?:^|[^A-Z0-9])(ID-\\d+)(?=[^A-Z0-9]|$)/i);
  return match ? match[1].toUpperCase() : null;
}
function isThumbnail(name) { return /-thumb\\.(jpe?g|png|webp)$/i.test(name); }

async function downloadDriveFile(fileId) {
  const response = await drive.files.get({ fileId, alt: 'media' }, { responseType: 'arraybuffer' });
  return Buffer.from(response.data);
}
async function optimizedJpeg(input, width, quality) {
  return sharp(input, { failOn: 'none' }).rotate()
    .resize({ width, height: width, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality, mozjpeg: true }).toBuffer();
}
async function upload(personId, variant, bytes) {
  await s3.send(new PutObjectCommand({
    Bucket: bucket,
    Key: `family/photos/${personId}/${variant}.jpg`,
    Body: bytes,
    ContentType: 'image/jpeg',
    CacheControl: 'private, max-age=900',
    Metadata: { personid: personId, variant, migratedfrom: 'google-drive' },
  }));
}

let pageToken;
const groups = new Map();
do {
  const response = await drive.files.list({
    q: `'${folderId}' in parents and trashed = false`,
    fields: 'nextPageToken,files(id,name,mimeType,modifiedTime)',
    pageSize: 1000,
    pageToken,
  });
  for (const file of response.data.files || []) {
    if (!file.id || !file.name || !/^image\\/(jpeg|png|webp)$/i.test(file.mimeType || '')) continue;
    const id = personIdFromName(file.name);
    if (!id) { console.warn(`Ignoré (nom sans ID-xxxx) : ${file.name}`); continue; }
    const group = groups.get(id) || {};
    const kind = isThumbnail(file.name) ? 'thumbnail' : 'original';
    if (!group[kind] || new Date(file.modifiedTime || 0) > new Date(group[kind].modifiedTime || 0)) group[kind] = file;
    groups.set(id, group);
  }
  pageToken = response.data.nextPageToken;
} while (pageToken);

console.log(`${groups.size} personne(s) détectée(s).`);
let count = 0;
for (const [id, files] of groups) {
  const source = await downloadDriveFile((files.original || files.thumbnail).id);
  const thumbSource = files.thumbnail ? await downloadDriveFile(files.thumbnail.id) : source;
  const [original, thumbnail] = await Promise.all([
    optimizedJpeg(source, 1600, 84),
    optimizedJpeg(thumbSource, 360, 76),
  ]);
  await Promise.all([upload(id, 'original', original), upload(id, 'thumb', thumbnail)]);
  count++;
  console.log(`[${count}/${groups.size}] ${id} : original ${original.length} o, miniature ${thumbnail.length} o`);
}
console.log('Migration terminée. Aucun fichier Drive n’a été supprimé.');
