// Leitura dos arquivos enviados: XML solto ou dentro de compactados (.zip, .rar, .7z, .tar, .gz, .tgz, .bz2, .xz...),
// inclusive compactado dentro de compactado. O .zip é lido em fluxo (yauzl); os demais passam pelo 7-Zip numa thread.
// Cada XML é entregue a onXml(buffer); o que não é XML nem compactado conta em onOther; erros vão para onError.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Worker } from 'node:worker_threads';
import yauzl from 'yauzl';

export const MAX_XML_BYTES = 5 * 1024 * 1024;
const MAX_ENTRIES = 500000;
const MAX_EXTRACT_BYTES = 4 * 1024 ** 3;
const MAX_DEPTH = 3;
const SEVEN_ZIP_EXT = ['rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'tbz', 'tbz2', 'xz', 'txz', 'zst', 'lz', 'lzma', 'cab', 'arj', 'iso'];
export const ARCHIVE_EXT = ['zip', ...SEVEN_ZIP_EXT];
const ARCHIVE_RE = new RegExp(`\\.(${ARCHIVE_EXT.join('|')})$`, 'i');
export const isArchive = (name) => ARCHIVE_RE.test(name);
export const isXml = (name) => /\.xml$/i.test(name);
const WORK_DIR = path.join(os.tmpdir(), 'catalogo-nfce');

const tmpPath = (suffix = '') => path.join(WORK_DIR, `x-${crypto.randomBytes(8).toString('hex')}${suffix}`);
// Caminho temporário que termina no nome original: .gz, .xz e .bz2 tiram o nome do que está dentro do nome do arquivo
const namedTmp = (name) => tmpPath(`-${path.basename(name).replace(/[^\w.-]+/g, '_').slice(-120)}`);
const MAX_NESTED_BYTES = 1024 ** 3;

// Compactado dentro do .zip vai para um arquivo temporário e é aberto depois, fora do fluxo do .zip
function readZip(file, ctx, nested) {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, validateEntrySizes: true }, (err, zip) => {
      if (err) return reject(new Error('não é um .zip válido'));
      let count = 0;
      zip.on('error', reject);
      zip.on('end', resolve);
      zip.on('entry', (entry) => {
        if (++count > MAX_ENTRIES) { zip.close(); return reject(new Error(`mais de ${MAX_ENTRIES} arquivos dentro`)); }
        const name = entry.fileName;
        if (name.endsWith('/')) return zip.readEntry();
        const xml = isXml(name);
        const archive = !xml && isArchive(name);
        if (!(xml && entry.uncompressedSize <= MAX_XML_BYTES) && !archive) { ctx.onOther(); return zip.readEntry(); }
        if (archive && entry.uncompressedSize > MAX_NESTED_BYTES) { ctx.onError(`${name}: compactado interno maior que 1 GB`); return zip.readEntry(); }
        zip.openReadStream(entry, async (e, stream) => {
          if (e) { ctx.onOther(); return zip.readEntry(); }
          try {
            if (archive) {
              const target = namedTmp(name);
              await pipeline(stream, fs.createWriteStream(target));
              nested.push({ path: target, name, temp: true });
            } else {
              const parts = [];
              for await (const d of stream) parts.push(d);
              await ctx.onXml(Buffer.concat(parts));
            }
            zip.readEntry();
          } catch (x) {
            if (x?.code && !archive) { ctx.onOther(); return zip.readEntry(); } // item corrompido: segue para o próximo
            zip.close();
            reject(x);
          }
        });
      });
      zip.readEntry();
    });
  });
}

function sevenZip(file, out) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./archive-worker.js', import.meta.url), {
      workerData: { file: path.resolve(file), out, maxBytes: MAX_EXTRACT_BYTES, maxEntries: MAX_ENTRIES, patterns: ['*.xml', ...SEVEN_ZIP_EXT.map((x) => `*.${x}`), '*.zip'] },
    });
    let answered = false;
    w.once('message', (m) => { answered = true; w.terminate(); m.ok ? resolve(m.entries) : reject(new Error(m.error)); });
    w.once('error', (e) => { answered = true; reject(new Error(`não foi possível abrir (${e.message})`)); });
    w.once('exit', () => { if (!answered) reject(new Error('não foi possível abrir')); });
  });
}

// Percorre a pasta extraída sem seguir links
async function walk(dir, fn) {
  for (const d of await fs.promises.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isSymbolicLink()) continue;
    if (d.isDirectory()) await walk(p, fn);
    else if (d.isFile()) await fn(p, d.name);
  }
}

// ctx: { onXml(buffer), onOther(), onError(message) }
export async function readUpload(file, name, ctx) {
  fs.mkdirSync(WORK_DIR, { recursive: true });
  const queue = [{ path: file, name, depth: 0, temp: false, label: name }];
  while (queue.length) {
    const item = queue.shift();
    const nested = [];
    let outDir = null;
    try {
      if (isXml(item.name)) {
        const { size } = await fs.promises.stat(item.path);
        if (size > MAX_XML_BYTES) ctx.onOther();
        else await ctx.onXml(await fs.promises.readFile(item.path));
      } else if (!isArchive(item.name)) {
        ctx.onOther();
      } else if (item.depth > MAX_DEPTH) {
        ctx.onError(`${item.label}: compactado dentro de compactado em mais de ${MAX_DEPTH} níveis`);
      } else if (/\.zip$/i.test(item.name)) {
        await readZip(item.path, ctx, nested);
      } else {
        // O 7-Zip precisa do nome original (o envio fica salvo com nome aleatório)
        if (!item.temp) {
          const named = namedTmp(item.name);
          await fs.promises.copyFile(item.path, named);
          item.path = named;
          item.temp = true;
        }
        outDir = tmpPath();
        fs.mkdirSync(outDir);
        const entries = await sevenZip(item.path, outDir);
        let found = 0;
        await walk(outDir, async (p, n) => {
          found++;
          if (isArchive(n)) {
            const target = namedTmp(n);
            await fs.promises.rename(p, target);
            nested.push({ path: target, name: n, temp: true });
          } else if (isXml(n)) {
            const { size } = await fs.promises.stat(p);
            if (size > MAX_XML_BYTES) ctx.onOther();
            else await ctx.onXml(await fs.promises.readFile(p));
          } else ctx.onOther();
        });
        // O que não é XML nem compactado não é extraído: conta como os demais arquivos
        for (let i = found; i < entries; i++) ctx.onOther();
      }
    } catch (e) {
      ctx.onError(`${item.label}: ${e.message}`);
    } finally {
      if (outDir) fs.rm(outDir, { recursive: true, force: true }, () => {});
      if (item.temp) fs.rm(item.path, { force: true }, () => {});
    }
    for (const n of nested) queue.push({ ...n, depth: item.depth + 1, label: `${item.label} › ${n.name}` });
  }
}
