import {loadPyodide} from './runtime/pyodide.mjs';
import {GitHubRegistry, SnapshotCrypto} from './sync.mjs';

const decoder = new TextDecoder();
const encoder = new TextEncoder();
const databaseChunkSize = 4 * 1024 * 1024;
const documentChunkSize = 8 * 1024 * 1024;
const writableRoutes = new Set(['orders', 'receipts', 'receipts/clear-date', 'profiles', 'documents', 'upload']);
let runtime;
let session;
let queue = Promise.resolve();

async function loadRuntime() {
  const python = await loadPyodide({indexURL: new URL('./runtime/', import.meta.url).href});
  const source = await fetch(new URL('./python.zip', import.meta.url));
  if (!source.ok) throw new Error('Не удалось загрузить рабочие файлы приложения. Обнови страницу.');
  python.unpackArchive(await source.arrayBuffer(), 'zip', {extractDir: '/app'});
  python.FS.mkdir('/data');
  python.runPython(`
import json
import sys
sys.path.insert(0, '/app')
from pages_api import PagesAPI

def browser_request(path, method, body, binary=None):
    return api.request(path, method, body, binary.to_py() if binary is not None else None)
`);
  return {python, call: python.globals.get('browser_request')};
}

async function readFile(gateway, cipher, version, entries, name, progress) {
  const tags = entries[name];
  if (!Array.isArray(tags)) throw new Error('Файл отсутствует в зашифрованном каталоге.');
  const parts = [];
  for (let index = 0; index < tags.length; index++) {
    const tag = tags[index];
    if (!/^[0-9a-f]{64}$/.test(tag)) throw new Error('Повреждён список частей файла.');
    const content = await gateway.blob(version, `objects/${tag}.enc`);
    parts.push(await cipher.inflate(content, tag));
    progress?.(index + 1, tags.length);
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

function activate(python, database, bytes) {
  python.FS.writeFile(database, bytes);
  python.globals.set('database_path', database);
  python.runPython('api = PagesAPI(database_path)');
}

async function loadSnapshot(gateway, cipher, head, progress) {
  const version = await gateway.version(head);
  const entries = JSON.parse(decoder.decode(await cipher.open(await gateway.blob(version, 'snapshot.enc'), 'index')));
  const databases = Object.keys(entries).filter(name => /^[\w.-]+\.sqlite3$/.test(name));
  if (databases.length !== 1) throw new Error('В репозитории должна храниться одна база реестра.');
  const name = databases[0];
  const data = await readFile(gateway, cipher, version, entries, name,
    (part, total) => progress(`Загружается база · ${part} из ${total}`));
  const database = `/data/${name}`;
  const folder = `${database.slice(0, -8)}-files/`;
  progress('Запускается реестр');
  const {python} = await runtime;
  activate(python, database, data);
  session = {gateway, cipher, version, entries, name, database, folder};
  return {version: version.head};
}

async function connect({repository, token, key}, progress) {
  progress('Проверяется доступ к репозиторию');
  const gateway = new GitHubRegistry(repository, token);
  await gateway.assertPrivate();
  const cipher = await SnapshotCrypto.fromKey(key);
  runtime ??= loadRuntime().catch(error => { runtime = undefined; throw error; });
  return loadSnapshot(gateway, cipher, await gateway.head(), progress);
}

async function refresh(_data, progress) {
  const {gateway, cipher, version} = session;
  const head = await gateway.head();
  return head === version.head ? {version: head} : loadSnapshot(gateway, cipher, head, progress);
}

async function addFile(name, bytes, chunkSize, changes) {
  const tags = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const block = bytes.subarray(offset, offset + chunkSize);
    const tag = await session.cipher.tag(block);
    const path = `objects/${tag}.enc`;
    tags.push(tag);
    if (!session.version.files.has(path) && !changes.has(path))
      changes.set(path, await session.cipher.deflate(block, tag));
  }
  return [name, tags];
}

function requestPython(call, path, method, body, file) {
  const args = [path, method, body ?? 'null'];
  if (file) args.push(file);
  const result = call(...args);
  try {
    const [status, contentType, bytes] = result.toJs();
    return {status, contentType, bytes};
  } finally { result.destroy(); }
}

async function request({path, method, body, file}, progress) {
  const {python, call} = await runtime;
  const route = path.split('?')[0];
  if (method !== 'POST' || !writableRoutes.has(route)) return requestPython(call, path, method, body, file);
  if (file?.byteLength > 64 * 1024 * 1024) throw new Error('Через веб-приложение можно загрузить до 64 МБ на файл.');
  await session.gateway.assertCurrent(session.version);
  const original = python.FS.readFile(session.database);
  let addedFile;
  try {
    const result = requestPython(call, path, method, body, file);
    if (result.status >= 400) {
      activate(python, session.database, original);
      return result;
    }
    progress('Изменения сохраняются на GitHub');
    const changes = new Map();
    const entries = {...session.entries};
    if (route === 'upload') {
      addedFile = JSON.parse(decoder.decode(result.bytes)).path;
      const [name, tags] = await addFile(addedFile.slice('/data/'.length), python.FS.readFile(addedFile), documentChunkSize, changes);
      entries[name] = tags;
    }
    const [name, tags] = await addFile(session.name, python.FS.readFile(session.database), databaseChunkSize, changes);
    entries[name] = tags;
    changes.set('snapshot.enc', await session.cipher.seal(encoder.encode(JSON.stringify(entries)), 'index'));
    session.version = await session.gateway.commit(session.version, changes);
    session.entries = entries;
    return {...result, version: session.version.head};
  } catch (error) {
    activate(python, session.database, original);
    throw error;
  } finally {
    if (addedFile) python.FS.unlink(addedFile);
  }
}

async function download({id}, progress) {
  const {python} = await runtime;
  python.globals.set('document_id', id);
  const document = JSON.parse(python.runPython('json.dumps(api.server.store.get_document(document_id))'));
  if (!document) throw new Error('Документ не найден.');
  if (!document.path.startsWith(session.folder)) throw new Error('Документ находится вне библиотеки.');
  const bytes = await readFile(session.gateway, session.cipher, session.version, session.entries,
    document.path.slice('/data/'.length), (part, total) => progress(`Скачивается документ · ${part} из ${total}`));
  if (document.size !== bytes.length) throw new Error('Скачанный документ имеет неверный размер.');
  return {name: document.filename, bytes};
}

const operations = {connect, refresh, request, download};
self.onmessage = ({data: {id, operation, data}}) => {
  queue = queue.then(async () => {
    try {
      const result = await operations[operation](data, text => self.postMessage({id, text}));
      self.postMessage({id, result}, result.bytes ? [result.bytes.buffer] : []);
    } catch (error) {
      const message = error.name === 'PythonError' ? 'Приложение не смогло обработать данные. Обнови реестр.' : error.message;
      self.postMessage({id, error: message, code: error.code});
    }
  });
};
