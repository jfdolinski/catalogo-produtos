// Abre um arquivo compactado (RAR, 7z, tar, gz, bz2, xz e os demais que o 7-Zip lê) numa thread separada:
// a extração é síncrona e travaria a API. Lista antes para recusar o que passa dos limites e só extrai XML e
// outros compactados (que voltam para a fila de quem chamou). Uma instância do 7-Zip por arquivo.
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import SevenZip from '7z-wasm';

const { file, out, maxBytes, maxEntries, patterns } = workerData;

async function run(args) {
  const lines = [];
  let code = 0;
  const z = await SevenZip({
    print: (s) => lines.push(s),
    printErr: (s) => lines.push(s),
    quit: (c, status) => { code = c; throw status; }, // sem encerrar a thread: o resultado volta pelo código
  });
  z.FS.mkdir('/in');
  z.FS.mount(z.NODEFS, { root: path.dirname(file) }, '/in');
  z.FS.mkdir('/out');
  z.FS.mount(z.NODEFS, { root: out }, '/out');
  try { z.callMain(args.map((a) => a.replace('{file}', `/in/${path.basename(file)}`))); } catch (e) { code = e?.status ?? 1; }
  return { code, text: lines.join('\n') };
}

function failure(text) {
  if (/wrong password|encrypted/i.test(text)) return 'protegido por senha';
  if (/can ?not open the file as archive|is not archive/i.test(text)) return 'não é um arquivo compactado válido';
  if (/unexpected end|missing volume|there are some data after the end/i.test(text)) return 'incompleto ou dividido em partes (envie todas as partes num só arquivo)';
  if (/data error|crc failed|headers error/i.test(text)) return 'corrompido';
  return 'não foi possível abrir';
}

try {
  // -p: senha vazia, para não esperar resposta; -slt: lista técnica com o tamanho de cada item
  const list = await run(['l', '-slt', '-p', '-bd', '{file}']);
  if (list.code || /^ERROR/m.test(list.text)) throw new Error(failure(list.text));
  let bytes = 0;
  let entries = 0;
  // Um bloco por item; pasta não conta. Em .gz/.xz o tamanho pode faltar
  for (const block of list.text.split(/\n\s*\n/)) {
    if (!/^Path = /m.test(block) || /^Folder = \+$/m.test(block) || /^Type = /m.test(block)) continue;
    entries++;
    bytes += Number(block.match(/^Size = (\d+)$/m)?.[1] ?? 0);
  }
  if (entries > maxEntries) throw new Error(`mais de ${maxEntries} arquivos dentro`);
  if (bytes > maxBytes) throw new Error(`mais de ${Math.round(maxBytes / 1024 ** 3)} GB descompactado`);
  const x = await run(['x', '{file}', '-o/out', '-y', '-p', '-bd', '-ssc-', ...patterns.map((p) => `-ir!${p}`)]);
  if (x.code || /^ERROR/m.test(x.text)) throw new Error(failure(x.text));
  parentPort.postMessage({ ok: true, entries });
} catch (e) {
  parentPort.postMessage({ ok: false, error: e.message });
}
