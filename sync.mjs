const encoder = new TextEncoder();
const prefix = encoder.encode('COURSEWORK1');

export class ConflictError extends Error {
  constructor() {
    super('На GitHub появилась новая версия. Твои поля сохранены в открытой форме. Скопируй нужные правки, обнови реестр и открой свежую карточку.');
    this.code = 'conflict';
  }
}

export class SnapshotCrypto {
  static async fromKey(key) {
    if (key.byteLength !== 32) throw new Error('Выбери исходный файл ключа github-sync.key.');
    const aes = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt']);
    const mac = await crypto.subtle.importKey('raw', key, {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
    return new SnapshotCrypto(aes, mac);
  }

  constructor(aes, mac) {
    this.aes = aes;
    this.mac = mac;
  }

  async seal(bytes, label) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv,
      additionalData: encoder.encode(label)}, this.aes, bytes));
    const output = new Uint8Array(prefix.length + iv.length + cipher.length);
    output.set(prefix);
    output.set(iv, prefix.length);
    output.set(cipher, prefix.length + iv.length);
    return output;
  }

  async open(bytes, label) {
    if (bytes.length < prefix.length + 28 || !prefix.every((value, index) => bytes[index] === value))
      throw new Error('Не удалось распознать формат зашифрованного реестра.');
    const start = prefix.length + 12;
    try {
      return new Uint8Array(await crypto.subtle.decrypt({name: 'AES-GCM', iv: bytes.subarray(prefix.length, start),
        additionalData: encoder.encode(label)}, this.aes, bytes.subarray(start)));
    } catch {
      throw new Error('Не удалось расшифровать данные. Проверь, что выбран ключ этого реестра.');
    }
  }

  async tag(bytes) {
    const signature = new Uint8Array(await crypto.subtle.sign('HMAC', this.mac, bytes));
    return Array.from(signature, value => value.toString(16).padStart(2, '0')).join('');
  }

  async inflate(bytes, label) {
    const compressed = await this.open(bytes, label);
    return new Uint8Array(await new Response(new Blob([compressed]).stream()
      .pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  }

  async deflate(bytes, label) {
    const compressed = await new Response(new Blob([bytes]).stream()
      .pipeThrough(new CompressionStream('deflate'))).arrayBuffer();
    return this.seal(compressed, label);
  }
}

function encodeBase64(bytes) {
  let text = '';
  for (let offset = 0; offset < bytes.length; offset += 16384)
    text += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  return btoa(text);
}

class GitHubError extends Error {
  constructor(status) {
    const message = {
      401: 'GitHub отклонил токен. Проверь его срок действия и войди заново.',
      403: 'GitHub ограничил операцию. Проверь доступ токена к репозиторию и разрешение Contents.',
      404: 'GitHub не нашёл репозиторий или файл. Проверь имя репозитория и доступ токена.',
      429: 'GitHub временно ограничил число запросов. Подожди и обнови реестр.',
    }[status] || `GitHub вернул ошибку ${status}. Обнови реестр перед повтором.`;
    super(message);
    this.status = status;
  }
}

export class GitHubRegistry {
  constructor(repository, token, send = (...args) => fetch(...args)) {
    if (!/^[\w-]+\/[\w.-]+$/.test(repository)) throw new Error('Укажи репозиторий в формате владелец/название.');
    this.base = `https://api.github.com/repos/${repository}`;
    this.token = token;
    this.send = send;
  }

  async request(path, {method = 'GET', body, raw = false} = {}) {
    const headers = {Authorization: `Bearer ${this.token}`,
      Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json'};
    if (body) headers['Content-Type'] = 'application/json';
    const response = await this.send(`${this.base}${path}`, {method, headers,
      body: body ? JSON.stringify(body) : undefined, cache: 'no-store', redirect: 'error'});
    if (!response.ok) throw new GitHubError(response.status);
    return raw ? new Uint8Array(await response.arrayBuffer()) : response.json();
  }

  async assertPrivate() {
    if ((await this.request('')).private !== true)
      throw new Error('Для документов и заказов нужен приватный репозиторий.');
  }

  async head() {
    return (await this.request('/git/ref/heads/main')).object.sha;
  }

  async assertCurrent(version) {
    if (await this.head() !== version.head) throw new ConflictError();
  }

  async version(head) {
    const {tree} = await this.request(`/git/commits/${head}`);
    const entries = await this.request(`/git/trees/${tree.sha}?recursive=1`);
    if (entries.truncated) throw new Error('Список файлов GitHub превышает допустимый объём.');
    return {head, tree: tree.sha, files: new Map(entries.tree.filter(entry => entry.type === 'blob')
      .map(entry => [entry.path, entry.sha]))};
  }

  async blob(version, path) {
    const sha = version.files.get(path);
    if (!sha) throw new Error('Файл отсутствует в сохранённой версии реестра.');
    return this.request(`/git/blobs/${sha}`, {raw: true});
  }

  async commit(version, changes) {
    const entries = [];
    for (const [path, data] of changes) {
      const {sha} = await this.request('/git/blobs', {method: 'POST',
        body: {encoding: 'base64', content: encodeBase64(data)}});
      entries.push({path, mode: '100644', type: 'blob', sha});
    }
    const tree = await this.request('/git/trees', {method: 'POST', body: {base_tree: version.tree, tree: entries}});
    const commit = await this.request('/git/commits', {method: 'POST', body: {
      message: 'Update encrypted coursework registry', tree: tree.sha, parents: [version.head],
    }});
    try {
      await this.request('/git/refs/heads/main', {method: 'PATCH', body: {sha: commit.sha, force: false}});
    } catch (error) {
      const latest = await this.head().catch(() => null);
      if (latest !== commit.sha) {
        if (error.status >= 400 && error.status < 500) {
          if ([409, 422].includes(error.status) && latest && latest !== version.head) throw new ConflictError();
          throw error;
        }
        const comparison = latest && latest !== version.head
          ? await this.request(`/compare/${commit.sha}...${latest}`).catch(() => null) : null;
        if (comparison?.status !== 'ahead')
          throw new Error('Не удалось подтвердить запись. Обнови реестр и проверь данные перед повтором.');
      }
    }
    const files = new Map(version.files);
    for (const entry of entries) files.set(entry.path, entry.sha);
    return {head: commit.sha, tree: tree.sha, files};
  }
}
