import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

const required = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME'];
for (const key of required) {
  if (!process.env[key]) throw new Error(`Variable manquante : ${key}`);
}

const photoDir = path.resolve(process.env.PHOTO_SOURCE_DIR || './photos');
const bucket = process.env.R2_BUCKET_NAME;

const s3 = new S3Client({
  region: 'auto',
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
  },
});

function personIdFromName(name) {
  const match = String(name).match(/(?:^|[^A-Z0-9])(ID-\\d+)(?=[^A-Z0-9]|$)/i);
  return match ? match[1].toUpperCase() : null;
}

function isSupportedImage(name) {
  return /\\.(jpe?g|png|webp)$/i.test(name);
}

async function listFilesRecursively(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await listFilesRecursively(fullPath));
    else if (entry.isFile() && isSupportedImage(entry.name)) files.push(fullPath);
  }
  return files;
}

async function optimizedJpeg(input) {
  return sharp(input, { failOn: 'none' })
    .rotate()
    .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 84, mozjpeg: true })
    .toBuffer();
}

async function upload(personId, bytes) {
  await s3.send(new PutObjectCommand({
    Bucket: bucket,
    Key: `family/photos/${personId}/original.jpg`,
    Body: bytes,
    ContentType: 'image/jpeg',
    CacheControl: 'private, max-age=900',
    Metadata: { personid: personId, variant: 'original', migratedfrom: 'local-folder' },
  }));
}

const filePaths = await listFilesRecursively(photoDir);
if (filePaths.length === 0) throw new Error(`Aucune image JPEG, PNG ou WebP trouvée dans : ${photoDir}`);

const groups = new Map();
for (const filePath of filePaths) {
  const name = path.basename(filePath);
  // Les miniatures existantes sont volontairement ignorées.
  if (/-thumb\\.(jpe?g|png|webp)$/i.test(name)) continue;
  const id = personIdFromName(name);
  if (!id) {
    console.warn(`Ignoré (nom sans ID-xxxx) : ${path.relative(photoDir, filePath)}`);
    continue;
  }
  const info = await stat(filePath);
  const previous = groups.get(id);
  if (!previous || info.mtimeMs > previous.mtimeMs) groups.set(id, { path: filePath, mtimeMs: info.mtimeMs });
}

if (groups.size === 0) throw new Error('Aucune photo originale avec un identifiant ID-xxxx reconnu.');

console.log(`${groups.size} personne(s) détectée(s) dans ${photoDir}.`);
let count = 0;
for (const [id, file] of groups) {
  const source = await readFile(file.path);
  const original = await optimizedJpeg(source);
  await upload(id, original);
  count++;
  console.log(`[${count}/${groups.size}] ${id} : original ${original.length} o`);
}
console.log('Migration terminée. Les fichiers sources locaux n’ont pas été modifiés.');
