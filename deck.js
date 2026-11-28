"use strict";

(() => {
  const gate = document.querySelector('#connect-gate');
  const form = gate.querySelector('form');
  const errorBox = gate.querySelector('#connect-error');
  const progress = document.querySelector('#pages-progress');
  const refreshButton = document.querySelector('#pages-refresh');
  const pending = new Map();
  const logoutMarker = 'coursework-desk-signed-out';
  let sequence = 0;
  let worker;
  let started;
  let connected = false;
  let version;
  let refreshView;
  let refreshTime = 0;
  const ready = new Promise(resolve => { started = resolve; });

  function display(text) {
    progress.textContent = text;
    progress.hidden = !text || !connected;
    if (!connected) gate.querySelector('#connect-progress').textContent = text;
  }

  function call(operation, data) {
    if (!worker) {
      worker = new Worker(new URL('worker.mjs', location.href), {type: 'module'});
      worker.onmessage = ({data: {id, text, error, code, result}}) => {
        const request = pending.get(id);
        if (!request) return;
        if (text) { display(text); return; }
        pending.delete(id);
        if (error) request.reject(Object.assign(new Error(error), {code}));
        else request.resolve(result);
      };
      worker.onerror = () => {
        const error = new Error('Не удалось запустить реестр. Обнови приложение и попробуй ещё раз.');
        for (const request of pending.values()) request.reject(error);
        pending.clear();
        worker.terminate();
        worker = null;
      };
    }
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, {resolve, reject});
      worker.postMessage({id, operation, data});
    });
  }

  function deviceProfile(mode, profile) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('coursework-desk-device', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('connection');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        try {
          const tx = db.transaction('connection', mode === 'get' ? 'readonly' : 'readwrite');
          const store = tx.objectStore('connection');
          const request = mode === 'put' ? store.put(profile, 'current') : store[mode]('current');
          tx.oncomplete = () => { db.close(); resolve(request.result); };
          tx.onabort = () => { db.close(); reject(tx.error); };
        } catch (error) { db.close(); reject(error); }
      };
    });
  }

  async function connect(profile, remember) {
    const button = form.querySelector('button');
    button.disabled = true;
    errorBox.textContent = '';
    try {
      const result = await call('connect', profile);
      try {
        if (remember) await deviceProfile('put', profile);
        else await deviceProfile('delete');
      } catch { document.querySelector('#pages-note').hidden = false; }
      try { sessionStorage.removeItem(logoutMarker); } catch {}
      version = result.version;
      refreshTime = Date.now();
      connected = true;
      gate.hidden = true;
      document.querySelector('.shell').hidden = false;
      refreshButton.hidden = false;
      form.reset();
      started();
    } catch (error) {
      errorBox.textContent = error.message;
      form.elements.repository.value = profile.repository;
      form.elements.token.value = '';
      form.elements.key.value = '';
      form.elements.token.focus();
    } finally {
      display('');
      button.disabled = false;
    }
  }

  form.onsubmit = async event => {
    event.preventDefault();
    const {repository, token, key, remember} = form.elements;
    const selected = key.files[0];
    if (!selected) return;
    const profile = {repository: repository.value.trim(), token: token.value.trim(), key: await selected.arrayBuffer()};
    await connect(profile, remember.checked);
  };

  async function refresh(quiet = false) {
    if (!connected || pending.size || document.querySelector('dialog[open]')) return;
    if (quiet && Date.now() - refreshTime < 30000) return;
    refreshTime = Date.now();
    refreshButton.disabled = true;
    const shell = document.querySelector('.shell');
    shell.inert = true;
    try {
      const next = await call('refresh');
      if (version !== next.version) {
        version = next.version;
        await refreshView?.();
      }
      if (!quiet) toast('Открыта последняя версия реестра.');
    } catch (error) {
      if (!quiet) toast(error.message);
    } finally {
      shell.inert = false;
      refreshButton.disabled = false;
      display('');
    }
  }

  refreshButton.onclick = () => refresh();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(true); });
  document.querySelector('#desk-logout').onsubmit = async event => {
    event.preventDefault();
    if (pending.size) { toast('Дождись завершения текущей операции.'); return; }
    try {
      await deviceProfile('delete');
      worker?.terminate();
      location.reload();
    } catch {
      try { sessionStorage.setItem(logoutMarker, '1'); } catch {}
      worker?.terminate();
      connected = false;
      document.querySelector('.shell').hidden = true;
      gate.hidden = false;
      gate.querySelector('#connect-progress').textContent = '';
      form.querySelector('button').disabled = true;
      errorBox.textContent = 'Браузер не удалил сохранённый вход. Очисти данные этого сайта в настройках браузера.';
    }
  };

  window.pagesDesk = {
    ready,
    onRefresh(callback) { refreshView = callback; },
    async request(path, options) {
      const method = options.method || (options.data ? 'POST' : 'GET');
      if (options.file?.size > 64 * 1024 * 1024) throw new Error('Можно загрузить до 64 МБ на файл.');
      const body = options.data ? JSON.stringify(options.data) : null;
      const file = options.file ? new Uint8Array(await options.file.arrayBuffer()) : null;
      try {
        const result = await call('request', {path, method, body, file});
        if (result.version) version = result.version;
        if (options.blob && result.status < 400) return new Blob([result.bytes], {type: result.contentType});
        const data = JSON.parse(new TextDecoder().decode(result.bytes));
        if (result.status >= 400) throw new Error(data.error || 'Операцию не удалось выполнить.');
        return data;
      } finally { display(''); }
    },
    async download(document) {
      try {
        const {name, bytes} = await call('download', {id: document.id});
        const type = /\.pdf$/i.test(name) ? 'application/pdf' : 'application/octet-stream';
        saveDownload(new Blob([bytes], {type}), name);
      } finally { display(''); }
    },
  };

  try {
    if (!sessionStorage.getItem(logoutMarker))
      deviceProfile('get').then(profile => { if (profile) return connect(profile, true); }).catch(() => {});
  } catch {}
})();
