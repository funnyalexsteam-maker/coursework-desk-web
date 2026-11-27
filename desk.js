"use strict";

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const token = $('meta[name="desk-session"]').content;
const editor = $('#editor');
const picker = $('#picker');
const paths = {
  orders: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 9h6m-6 4h6m-6 4h4"/>',
  documents: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 10h18"/>',
  stats: '<path d="M4 19h16M7 15v-4m5 4V5m5 10V8"/>',
  profiles: '<path d="M5 7h14M5 12h14M5 17h14"/><circle cx="9" cy="7" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="10" cy="17" r="2"/>',
  claude: '<path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-7l-5 3v-3H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/><path d="M8 10h8m-8 4h5"/>',
  logout: '<path d="M11 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h6m5-12 4 4-4 4m-7-4h11"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5M5.8 8a7 7 0 0 1 11.7-2.1L20 9M4 15l2.5 3.1A7 7 0 0 0 18.2 16"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  parse: '<path d="m4 18 7-7 3 3-7 7zM14 4v4m-2-2h4m4 5v4m-2-2h4M8 4v4M6 6h4"/>',
  search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4 4"/>',
  upload: '<path d="M12 16V4m-5 5 5-5 5 5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>',
  download: '<path d="M12 4v12m-5-5 5 5 5-5M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
};

const html = value => String(value ?? '').replace(/[&<>"']/g, char => (
  {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[char]
));
const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65"
  stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
const rub = value => value == null ? '—' : new Intl.NumberFormat('ru-RU', {
  style: 'currency', currency: 'RUB', maximumFractionDigits: value % 100 ? 2 : 0,
  minimumFractionDigits: value % 100 ? 2 : 0,
}).format(value / 100);
const dateText = value => value ? value.split('-').reverse().join('.') : '';
const moneyInput = value => value == null ? '' : (value / 100).toFixed(value % 100 ? 2 : 0).replace('.', ',');
const titleOf = order => order.student || order.topic || order.discipline || `Карточка №${order.id}`;
const empty = (name, title, text) => `<div class="empty">${icon(name)}<strong>${title}</strong><span>${text}</span></div>`;
const query = values => new URLSearchParams(values).toString();
const basename = path => String(path || '').split(/[\\/]/).at(-1);
const visibleDocumentNote = doc => doc.notes && !/^[a-z]:[\\/]/i.test(doc.notes) ? ' / ' + html(doc.notes) : '';
const example = 'Курсовая по ПБТП, вариант 05, фамилия Иванов, группа ПБ-42, преподаватель Петров А. В., ' +
  'сдать до 2 декабря, стоимость 8 тысяч, аванс 2 000 рублей. Допущение: объём помещения предварительный. ' +
  'Осталось сверить чертёж.';
let config;
let currentPage = 'orders';
let currentView = 'all';
let orderVersion = 0;
let documentVersion = 0;
let librarySection = 'works';
let libraryWork = null;
let workSection = 'all';
let toastTimer;

async function api(path, options = {}) {
  if (window.pagesDesk) return window.pagesDesk.request(path, options);
  const init = {method: options.method || (options.data ? 'POST' : 'GET'), headers: {'X-Desk-Token': token}};
  if (options.data) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.data);
  }
  if (options.file) init.body = options.file;
  const response = await fetch(`/api/${path}`, init);
  if (response.status === 401 && config?.hosted) location.assign('/login');
  if (!response.ok) throw new Error((await response.json()).error || 'Операцию не удалось выполнить.');
  return options.blob ? response.blob() : response.json();
}

function toast(text) {
  const box = $('#toast');
  box.textContent = text;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, 4300);
}

function action(work) {
  return async event => {
    try { await work(event); }
    catch (error) { toast(error.message); }
  };
}

function debounce(callback) {
  let timer;
  return event => {
    clearTimeout(timer);
    timer = setTimeout(() => callback(event), 140);
  };
}

function countText(count) {
  return `Найдено: ${count}`;
}

async function navigate() {
  const hash = location.hash.slice(1);
  currentPage = ['orders', 'documents', 'stats', 'profiles'].includes(hash) ? hash : 'orders';
  $$('.page').forEach(page => { page.hidden = page.id !== `page-${currentPage}`; });
  $$('[data-page]').forEach(link => {
    if (link.dataset.page === currentPage) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  await ({orders: renderOrders, documents: renderDocuments, stats: renderStats, profiles: renderProfiles}[currentPage])();
}

async function renderOrders() {
  const version = ++orderVersion;
  const search = $('#order-search').value.trim();
  const {orders, stats} = await api(`orders?${query({query: search, view: currentView})}`);
  if (version !== orderVersion) return;
  $$('#order-tabs button').forEach(button => button.setAttribute('aria-pressed', button.dataset.view === currentView));
  $('#work-summary').innerHTML = [
    ['open', 'Не завершены', stats.open], ['soon', 'Срок в ближайшие 7 дней', stats.soon],
    ['overdue', 'Просрочены', stats.overdue],
  ].map(([view, label, number]) => `<button data-view="${view}" aria-pressed="${view === currentView}"
    class="${view === 'overdue' && number ? 'has-overdue' : ''}">${label}<strong>${number}</strong></button>`).join('');
  $('#order-count').textContent = countText(orders.length);
  if (!orders.length) {
    $('#order-list').innerHTML = search || currentView !== 'all'
      ? empty('search', 'Работы не найдены', 'Проверь запрос или выбери «Все».')
      : empty('orders', 'Реестр пока пуст', 'Добавь первую работу из текста или заполни карточку.');
    return;
  }
  $('#order-list').innerHTML = `<table class="mobile-table" role="table"><thead><tr><th>Работа</th><th>Вариант</th><th>Срок</th><th>Статус</th><th>Осталось</th><th>Оплата</th></tr></thead>
    <tbody>${orders.map(order => {
      const info = [order.discipline && order.discipline !== titleOf(order) ? order.discipline : '',
        order.group, `№${order.id}`].filter(Boolean).join(' / ');
      const payment = config.payments[order.payment_state] || (order.payment_state === 'partial' ? 'Частично' : '');
      const amount = order.received == null ? '' : rub(order.received);
      return `<tr><td class="mobile-wide"><button class="row-title" data-id="${order.id}">${html(titleOf(order))}</button>
        <span class="row-note">${html(info)}</span></td>
        <td class="number" data-label="Вариант">${html(order.variant || '—')}</td>
        <td class="nowrap" data-label="Срок"><span class="${order.deadline ? `chip ${order.deadline}` : ''}">${dateText(order.due) || '—'}</span></td>
        <td data-label="Статус"><span class="chip ${order.status}">${config.statuses[order.status]}</span></td>
        <td class="row-note-cell ${order.remaining ? '' : 'mobile-hide'}" data-label="Осталось">${html(order.remaining.slice(0, 92) || '—')}${order.remaining.length > 92 ? '…' : ''}</td>
        <td class="number" data-label="Оплата">${amount || (payment ? '' : '—')}${payment ? `<span class="row-note">${payment}${order.payment_state === 'paid' && !amount ? ' · сумма не указана' : ''}</span>` : ''}</td></tr>`;
    }).join('')}</tbody></table>`;
  $('#order-list').onclick = action(async event => {
    const id = Number(event.target.closest('[data-id]')?.dataset.id);
    if (id) await orderForm(orders.find(order => order.id === id));
  });
}

async function renderDocuments() {
  const version = ++documentVersion;
  const [all, works] = await Promise.all([api('documents'), api('library-works')]);
  if (version !== documentVersion) return;
  const list = $('#document-list');
  const selected = $('#library-selected');
  const groupView = librarySection === 'works' && !libraryWork;
  const section = libraryWork ? workSection : librarySection;
  const sectionNames = {works: 'Работы с материалами', all: 'Файлы', methods: 'Методички',
    reports: 'Пояснительные записки', drawings: 'Чертежи'};
  $('#library-heading').textContent = sectionNames[section];
  $('#history-toggle').hidden = groupView;
  $('#document-kind').hidden = groupView || section !== 'all';
  $('#document-discipline').hidden = Boolean(libraryWork);
  $('#document-variant').hidden = Boolean(libraryWork);
  $('#document-search').placeholder = groupView
    ? 'Фамилия, дисциплина или вариант…' : 'Название или текст документа…';
  $$('#library-tabs button').forEach(node =>
    node.setAttribute('aria-pressed', node.dataset.section === librarySection));
  selected.hidden = !libraryWork;
  if (libraryWork) {
    selected.innerHTML = `<button class="button small" id="back-to-works">Все работы</button>
      <strong>${html([libraryWork.discipline, libraryWork.variant, libraryWork.student].filter(Boolean).join(' / ') || titleOf(libraryWork))}</strong>
      <div class="tabs library-slices" aria-label="Файлы работы">${['all', 'reports', 'drawings', 'methods'].map(slice =>
      `<button data-slice="${slice}" aria-pressed="${slice === workSection}">${sectionNames[slice]}</button>`).join('')}</div>`;
    $('#back-to-works').onclick = action(async () => {
      libraryWork = null;
      clearDocumentFilters();
      await renderDocuments();
    });
    selected.querySelector('.library-slices').onclick = action(async event => {
      const slice = event.target.closest('[data-slice]')?.dataset.slice;
      if (slice) {
        workSection = slice;
        await renderDocuments();
      }
    });
  }
  const select = $('#document-discipline');
  const chosen = select.value;
  const disciplines = [...new Set([...all, ...works].map(doc => doc.discipline).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'ru'));
  select.innerHTML = '<option value="">Все дисциплины</option>' + disciplines.map(value =>
    `<option value="${html(value)}">${html(value)}</option>`).join('');
  select.value = disciplines.includes(chosen) ? chosen : '';
  const filters = {query: $('#document-search').value, kind: section === 'all' ? $('#document-kind').value : '',
    discipline: libraryWork ? '' : select.value,
    variant: libraryWork ? '' : $('#document-variant').value.trim()};
  if (groupView) {
    const matches = filters.query || filters.discipline || filters.variant
      ? await api(`library-works?${query(filters)}`) : works;
    if (version !== documentVersion) return;
    $('#document-count').textContent = countText(matches.length);
    list.innerHTML = matches.length ? `<div class="work-grid">${matches.map(work => `
      <button class="work-card" data-work="${work.id}">
        <strong>${html(work.discipline || titleOf(work))}${work.variant ? ' / ' + html(work.variant) : ''}</strong>
        <span>${html(work.student || work.topic || `Карточка №${work.id}`)}</span>
        <span class="row-note">${work.document_count} файл(ов) · ${config.statuses[work.status]}</span>
      </button>`).join('')}</div>` : empty('documents', 'Работы не найдены', 'Создай карточку или открой другой раздел библиотеки.');
    list.onclick = action(async event => {
      const id = Number(event.target.closest('[data-work]')?.dataset.work);
      if (id) await showWorkDocuments(matches.find(work => work.id === id));
    });
    return;
  }
  const matches = await api(`documents?${query({...filters, section,
    history: $('#document-history').checked ? '1' : '', order_id: libraryWork?.id || ''})}`);
  if (version !== documentVersion) return;
  $('#document-count').textContent = countText(matches.length);
  if (!matches.length) {
    list.innerHTML = all.length || libraryWork
      ? empty('search', 'Документы не найдены', libraryWork ? 'Выбери другой тип файла или загрузи материалы работы.' : 'Измени запрос или убери фильтры.')
      : empty('documents', 'Библиотека пока пуста', 'Загрузи методичку, готовый вариант или задание.');
    return;
  }
  list.innerHTML = `<table class="mobile-table" role="table"><thead><tr><th>Документ</th><th>Тип</th><th>Дисциплина</th><th>Вариант</th><th><span class="sr-only">Действия</span></th></tr></thead>
    <tbody>${matches.map(doc => `<tr><td class="mobile-wide"><button class="row-title" data-edit="${doc.id}">${html(doc.title)}</button>
    <span class="row-note">${html(doc.filename)}${visibleDocumentNote(doc)}</span></td>
    <td data-label="Тип"><span class="chip ${doc.kind}">${config.kinds[doc.kind]}</span>${doc.previous ? '<span class="row-note">Прежняя версия</span>' : ''}</td>
    <td data-label="Дисциплина">${html(doc.discipline || '—')}</td><td class="number" data-label="Вариант">${html(doc.variant || '—')}</td>
    <td class="mobile-action"><div class="row-buttons">${config.hosted && !window.pagesDesk
      ? `<a class="button small" href="/files/${doc.id}" target="_blank" rel="noopener">Открыть</a>`
      : `<button class="button small" data-open="${doc.id}">Открыть</button>`}</div></td></tr>`).join('')}</tbody></table>`;
  list.onclick = action(async event => {
    const open = Number(event.target.closest('[data-open]')?.dataset.open);
    const edit = Number(event.target.closest('[data-edit]')?.dataset.edit);
    if (open) {
      if (window.pagesDesk) await window.pagesDesk.download(matches.find(doc => doc.id === open));
      else await api('open', {data: {document_id: open}});
    }
    if (edit) await docForm(matches.find(document => document.id === edit));
  });
}

function clearDocumentFilters() {
  for (const id of ['document-search', 'document-kind', 'document-discipline', 'document-variant'])
    $('#' + id).value = '';
  $('#document-history').checked = false;
}

async function showWorkDocuments(work) {
  librarySection = 'works';
  libraryWork = work;
  workSection = 'all';
  clearDocumentFilters();
  if (currentPage !== 'documents') location.hash = 'documents';
  else await renderDocuments();
}

async function upload(files) {
  if (!files.length || $('#add-files').disabled) return;
  const button = $('#add-files');
  const folderButton = $('#add-folder');
  const status = $('#upload-status');
  button.disabled = true;
  folderButton.disabled = true;
  let completed = 0;
  const errors = [];
  try {
    for (const file of files) {
      status.textContent = `Загрузка ${completed + errors.length + 1} из ${files.length} · ${file.name}`;
      try {
        await api(`upload?${query({name: file.name, relative: file.webkitRelativePath || '',
          order_id: libraryWork?.id || ''})}`, {method: 'POST', file});
        completed++;
      } catch (error) {
        errors.push(`${file.name} — ${error.message}`);
      }
    }
    status.textContent = [`Загружено файлов: ${completed}.`, ...errors].join(' ');
    clearDocumentFilters();
    if (!libraryWork) librarySection = 'all';
    else workSection = 'all';
    await renderDocuments();
  } finally {
    button.disabled = false;
    folderButton.disabled = false;
    $('#file-input').value = '';
    $('#folder-input').value = '';
  }
}

async function renderProfiles() {
  const profiles = await api('profiles');
  const docs = await api('documents');
  const name = path => docs.find(doc => doc.path === path)?.title || basename(path);
  $('#profile-list').innerHTML = profiles.length
    ? `<table class="mobile-table" role="table"><thead><tr><th>Дисциплина</th><th>Методичка</th><th>Эталонный вариант</th><th>Тариф</th></tr></thead><tbody>
      ${profiles.map(profile => `<tr><td class="mobile-wide"><button class="row-title" data-profile="${profile.id}">${html(profile.name)}</button>
      <span class="row-note">${html(profile.aliases || '')}</span></td><td class="mobile-wide" data-label="Методичка">${html(name(profile.methodology) || '—')}</td>
      <td class="number" data-label="Эталон">${html(profile.reference_variant || '—')}</td><td class="number" data-label="Тариф">${rub(profile.default_price)}</td></tr>`).join('')}</tbody></table>`
    : empty('profiles', 'Профилей пока нет', 'Добавь дисциплину и выбери её методичку и эталон.');
  $('#profile-list').onclick = action(async event => {
    const id = Number(event.target.closest('[data-profile]')?.dataset.profile);
    if (id) await profileForm(profiles.find(profile => profile.id === id));
  });
}

function dialogHead(title, id = 'editor-title') {
  return `<header class="dialog-head"><h2 id="${id}">${html(title)}</h2>
    <button type="button" class="icon-button" data-close aria-label="Закрыть">${icon('close')}</button></header>`;
}

function field(key, value, options = {}) {
  const {label, type = 'text', wide, rows, select, placeholder, library, open} = options;
  let input;
  if (select) input = `<select name="${key}">${Object.entries(select).map(([name, title]) =>
    `<option value="${html(name)}"${name === value ? ' selected' : ''}>${html(title)}</option>`).join('')}</select>`;
  else if (rows) input = `<textarea name="${key}" rows="${rows}" maxlength="30000">${html(value)}</textarea>`;
  else input = `<input name="${key}" type="${type}" value="${html(value)}" maxlength="2000"${placeholder
    ? ` placeholder="${html(placeholder)}"` : ''}>`;
  const buttons = (library ? `<button type="button" class="button small" data-library="${key}">Из библиотеки</button>` : '') +
    (typeof open === 'number' ? `<button type="button" class="button small" data-page-file="${open}">Открыть</button>`
      : typeof open === 'string' ? `<a class="button small" href="${html(open)}" target="_blank" rel="noopener">Открыть</a>`
      : open ? `<button type="button" class="button small" data-open-field="${key}">Открыть</button>` : '');
  return `<label class="field ${wide ? 'wide' : ''}"><span>${html(label || config.labels[key])}</span>
    ${buttons ? `<span class="field-row">${input}${buttons}</span>` : input}</label>`;
}

const fieldGroup = (title, fields) => `<section class="form-section"><h3>${title}</h3><div class="form-grid">${fields.join('')}</div></section>`;
const formValues = form => Object.fromEntries(new FormData(form));

function openEditor(title, fields, submit, secondary = '') {
  editor.innerHTML = `${dialogHead(title)}<form>
    <div class="dialog-inner">${fields}<p class="error" role="alert" hidden></p></div>
    <div class="dialog-actions">${secondary}<button class="button" type="button" data-close>Закрыть</button>
    <button class="button primary" type="submit">Сохранить</button></div></form>`;
  const form = editor.querySelector('form');
  editor.querySelectorAll('[data-close]').forEach(button => { button.onclick = () => editor.close(); });
  form.onsubmit = async event => {
    event.preventDefault();
    const errorBox = editor.querySelector('.error');
    const save = form.querySelector('[type=submit]');
    save.disabled = true;
    errorBox.hidden = true;
    try {
      await submit(formValues(form));
      editor.close();
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
      errorBox.scrollIntoView({block: 'nearest'});
    } finally {
      save.disabled = false;
    }
  };
  editor.showModal();
  return form;
}

async function chooseDocument(key, form) {
  const kind = ({methodology: 'method', reference: 'sample', task: 'task'})[key] || '';
  picker.innerHTML = `${dialogHead('Выбрать документ', 'picker-title')}
    <div class="dialog-inner"><label class="search"><span>${icon('search')}</span>
    <input id="picker-query" placeholder="Название, вариант или текст документа…" aria-label="Поиск документа"></label>
    <div class="picker-list"></div></div>`;
  picker.querySelector('[data-close]').onclick = () => picker.close();
  const input = picker.querySelector('input');
  const list = picker.querySelector('.picker-list');
  let version = 0;
  const render = async () => {
    const request = ++version;
    const docs = await api(`documents?${query({query: input.value, kind: showAll ? '' : kind})}`);
    if (request !== version) return;
    list.innerHTML = docs.length ? docs.map(doc => `<button type="button" data-doc="${doc.id}">
      <strong>${html(doc.title)}</strong><span class="row-note">${html([config.kinds[doc.kind], doc.discipline, doc.variant].filter(Boolean).join(' / '))}</span></button>`).join('')
      : '<p class="muted">Документы не найдены. Загрузи нужный файл в библиотеку.</p>';
    if (kind && !showAll) list.insertAdjacentHTML('beforeend',
      '<button type="button" data-all>Показать документы всех типов</button>');
    list.onclick = action(async event => {
      if (event.target.closest('[data-all]')) { showAll = true; await render(); return; }
      const id = Number(event.target.closest('[data-doc]')?.dataset.doc);
      if (!id) return;
      const doc = docs.find(item => item.id === id);
      const control = form.elements[key];
      control.value = key === 'materials' && control.value.trim()
        ? [...new Set([...control.value.trim().split('\n'), doc.path])].join('\n') : doc.path;
      if (key === 'reference' && doc.variant && form.elements.reference_variant)
        form.elements.reference_variant.value = doc.variant;
      const info = form.querySelector(`[data-file-name="${key}"]`);
      if (info) info.textContent = doc.title;
      picker.close();
    });
  };
  let showAll = false;
  input.oninput = debounce(action(render));
  picker.showModal();
  await render();
  input.focus();
}

function wireLibrary(form, docs) {
  form.querySelectorAll('[data-library]').forEach(button => {
    const key = button.dataset.library;
    button.onclick = action(() => chooseDocument(key, form));
    const input = form.elements[key];
    const info = document.createElement('small');
    info.className = 'muted';
    info.dataset.fileName = key;
    const current = docs.find(doc => doc.path === input.value);
    info.textContent = current?.title || '';
    input.closest('.field').append(info);
    input.oninput = () => { info.textContent = docs.find(doc => doc.path === input.value)?.title || ''; };
  });
}

async function orderForm(order = {}, warnings = [], fromIntake = false) {
  const [docs, profiles] = await Promise.all([api('documents'), api('profiles')]);
  const normal = (key, options) => field(key, order[key], options);
  const alert = warnings.length ? `<div class="warnings"><strong>Проверь распознавание</strong>
    <ul>${warnings.map(warning => `<li>${html(warning)}</li>`).join('')}</ul></div>` : '';
  const source = key => {
    const doc = config.hosted && docs.find(item => item.path === order[key]);
    return normal(key, {wide: true, library: true, open: doc
      ? (window.pagesDesk ? doc.id : `/files/${doc.id}`) : !config.hosted && Boolean(order.id && order[key])});
  };
  const body = alert + fieldGroup('Данные работы', [
    normal('discipline'), normal('variant'), normal('student'), normal('group'), normal('teacher'),
    field('status', order.status || 'new', {select: config.statuses}),
    normal('topic', {wide: true}), field('due', dateText(order.due), {placeholder: 'ДД.ММ.ГГГГ'}),
    normal('remaining', {rows: 2, wide: true}),
  ]) + fieldGroup('Материалы и условия', [
    source('methodology'), normal('reference_variant'), source('reference'), source('task'),
    normal('materials', {wide: true, rows: 2, library: true}), normal('assumptions', {wide: true, rows: 2}),
    normal('requirements', {wide: true, rows: 2}),
  ]) + fieldGroup('Оплата', [
    field('agreed', moneyInput(order.agreed)), field('received', moneyInput(order.received)),
    field('payment', order.payment || '', {select: {'': 'По введённым суммам', ...config.payments}}),
    field('paid_date', order.paid_date || '', {type: 'date'}),
  ]) + (order.raw ? fieldGroup('Исходное описание', [normal('raw', {wide: true, rows: 4})]) : '');
  const secondary = order.id ? '<button class="button" id="show-materials" type="button">Все материалы работы</button>' +
    '<button class="button" id="show-finance" type="button">Поступления</button>' +
    '<button class="button" id="copy-context" type="button">Скопировать для Claude</button>' : '';
  const form = openEditor(order.id ? `Карточка №${order.id}` : 'Новая карточка работы', body, async values => {
    const saved = await api('orders', {data: {id: order.id, expected_received: order.received, ...values}});
    if (fromIntake) $('#intake-text').value = '';
    currentView = 'all';
    $('#order-search').value = '';
    if (currentPage === 'stats') await renderStats();
    else await renderOrders();
    toast(`Карточка №${saved.id} сохранена.`);
  }, secondary);
  const discipline = form.elements.discipline;
  discipline.setAttribute('list', 'coursework-disciplines');
  const payment = form.elements.payment;
  const updatePaymentFields = () => {
    form.elements.agreed.disabled = payment.value === 'personal';
    form.elements.received.disabled = payment.value === 'personal';
    form.elements.paid_date.disabled = payment.value === 'personal';
  };
  form.elements.paid_date.max = config.today;
  payment.onchange = updatePaymentFields;
  updatePaymentFields();
  if (!order.id) discipline.addEventListener('change', () => {
    const profile = profiles.find(item => item.name.toLocaleLowerCase('ru') === discipline.value.trim().toLocaleLowerCase('ru'));
    if (profile && !form.elements.agreed.value && !form.elements.agreed.disabled)
      form.elements.agreed.value = moneyInput(profile.default_price);
  });
  form.insertAdjacentHTML('beforeend', `<datalist id="coursework-disciplines">${profiles.map(profile =>
    `<option value="${html(profile.name)}"></option>`).join('')}</datalist>`);
  wireLibrary(form, docs);
  form.querySelectorAll('[data-open-field]').forEach(button => {
    button.onclick = action(async () => api('open', {data: {order_id: order.id, field: button.dataset.openField}}));
  });
  form.querySelectorAll('[data-page-file]').forEach(button => {
    button.onclick = action(() => window.pagesDesk.download(docs.find(doc => doc.id === Number(button.dataset.pageFile))));
  });
  if (order.id) $('#show-materials').onclick = action(async () => {
    editor.close();
    await showWorkDocuments(order);
  });
  if (order.id) $('#show-finance').onclick = action(async () => {
    editor.close();
    await showOrderFinance(order.id);
  });
  if (order.id) $('#copy-context').onclick = action(async () => {
    const source = await api('context', {data: {id: order.id}});
    const fields = ['discipline', 'variant', 'student', 'group', 'teacher', 'topic', 'due', 'status', 'remaining',
      'reference_variant', 'methodology', 'reference', 'task', 'materials', 'assumptions', 'requirements', 'raw'];
    const context = fields.filter(key => source[key]).map(key =>
      `${config.labels[key]}: ${key === 'status' ? source.status_label : source[key]}`);
    const files = (source.linked_documents || []).map(doc => `${doc.title}: ${doc.path}`);
    if (files.length) context.push('Материалы работы', ...files);
    await navigator.clipboard.writeText([`Карточка №${source.id}`, ...context].join('\n'));
    toast('Сохранённые данные карточки скопированы.');
  });
}

async function profileForm(profile = {}) {
  const docs = await api('documents');
  const fields = [
    field('name', profile.name, {label: 'Название дисциплины'}),
    field('aliases', profile.aliases, {label: 'Как ещё называется (через запятую)'}),
    field('default_price', moneyInput(profile.default_price), {label: 'Тариф по умолчанию, ₽'}),
    field('methodology', profile.methodology, {wide: true, library: true}),
    field('reference_variant', profile.reference_variant),
    field('reference', profile.reference, {wide: true, library: true}),
    field('materials', profile.materials, {wide: true, rows: 3, library: true}),
  ];
  const form = openEditor(profile.id ? `Профиль «${profile.name}»` : 'Новый профиль',
    `<div class="form-grid">${fields.join('')}</div>`, async values => {
      await api('profiles', {data: {id: profile.id, ...values}});
      await renderProfiles();
      toast('Профиль сохранён.');
    });
  wireLibrary(form, docs);
}

async function docForm(doc) {
  const works = await api('library-works');
  const options = {'': 'Выбери работу, если нужно'};
  for (const work of works) options[`${work.id}`] =
    [work.discipline, work.variant, work.student, `№${work.id}`].filter(Boolean).join(' / ');
  const fields = [
    field('title', doc.title, {label: 'Название', wide: true}),
    field('kind', doc.kind, {label: 'Тип документа', select: config.kinds}),
    field('discipline', doc.discipline), field('variant', doc.variant),
    field('notes', doc.notes, {label: 'Заметки / ключевые слова', rows: 3, wide: true}),
    field('library_order', '', {label: 'Добавить файл к работе', select: options, wide: true}),
  ];
  openEditor('Сведения о документе', `<p class="muted">${html(doc.filename)}</p>
    <div class="form-grid">${fields.join('')}</div>`, async values => {
    await api('documents', {data: {id: doc.id, ...values}});
    await renderDocuments();
    toast('Документ обновлён.');
  });
}

function claudeHelp() {
  editor.innerHTML = `${dialogHead('Доступ для Claude')}
    <div class="dialog-inner guide">
      <p>Открой Claude Code с подключённым реестром. Затем можно написать:</p>
      <code>Обратись к реестру курсовых. Найди ПБТП, вариант 05, и возьми из карточки задание, методичку, эталон и допущения.</code>
      <p>Claude может найти карточку, найти документ в библиотеке и проверить сроки. Доступ к базе работает и при закрытом приложении.</p>
      <p class="muted">Папка с базой и документами</p><code>${html(config.folder)}</code>
    </div><div class="dialog-actions"><button class="button" id="open-storage">Открыть папку данных</button>
    <button class="button primary" id="open-claude">Открыть Claude Code</button></div>`;
  editor.querySelector('[data-close]').onclick = () => editor.close();
  $('#open-storage').onclick = action(async () => api('open', {data: {folder: true}}));
  $('#open-claude').onclick = action(async () => {
    await api('claude', {data: {launch: true}});
    editor.close();
  });
  editor.showModal();
}

function wireEvents() {
  if (config.hosted) {
    $('#claude-help').hidden = true;
    $('#desk-logout').hidden = false;
    $('.local').hidden = true;
  }
  $('[data-icon]').closest('body').querySelectorAll('[data-icon]').forEach(node => {
    node.innerHTML = icon(node.dataset.icon);
  });
  $('#document-kind').insertAdjacentHTML('beforeend', Object.entries(config.kinds).map(([key, label]) =>
    `<option value="${key}">${label}</option>`).join(''));
  window.addEventListener('hashchange', action(navigate));
  $('#order-search').oninput = debounce(action(renderOrders));
  $('#document-search').oninput = debounce(action(renderDocuments));
  $('#document-kind').onchange = action(renderDocuments);
  $('#document-discipline').onchange = action(renderDocuments);
  $('#document-variant').oninput = debounce(action(renderDocuments));
  $('#document-history').onchange = action(renderDocuments);
  $('#library-tabs').onclick = action(async event => {
    const section = event.target.closest('[data-section]')?.dataset.section;
    if (!section) return;
    librarySection = section;
    libraryWork = null;
    clearDocumentFilters();
    await renderDocuments();
  });
  const selectView = action(async event => {
    const view = event.target.closest('[data-view]')?.dataset.view;
    if (view) { currentView = view; await renderOrders(); }
  });
  $('#order-tabs').onclick = selectView;
  $('#work-summary').onclick = selectView;
  $('#new-order').onclick = action(() => orderForm());
  $('#new-profile').onclick = action(() => profileForm());
  $('#claude-help').onclick = claudeHelp;
  $('#use-example').onclick = () => { $('#intake-text').value = example; $('#intake-text').focus(); };
  $('#intake-form').onsubmit = action(async event => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button[type="submit"]');
    const text = $('#intake-text').value.trim();
    if (!text) return;
    button.disabled = true;
    try {
      const {draft, warnings} = await api('parse', {data: {text}});
      await orderForm(draft, warnings, true);
    } finally { button.disabled = false; }
  });
  $('#add-files').onclick = () => $('#file-input').click();
  $('#file-input').onchange = action(() => upload([...$('#file-input').files]));
  $('#add-folder').onclick = () => $('#folder-input').click();
  $('#folder-input').onchange = action(() => upload([...$('#folder-input').files]));
  const zone = $('#drop-zone');
  for (const event of ['dragover', 'dragenter']) {
    zone.addEventListener(event, e => { e.preventDefault(); zone.classList.add('dragging'); });
  }
  zone.addEventListener('dragleave', e => { if (!zone.contains(e.relatedTarget)) zone.classList.remove('dragging'); });
  zone.addEventListener('drop', action(e => {
    e.preventDefault();
    zone.classList.remove('dragging');
    return upload([...e.dataTransfer.files]);
  }));
  window.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
  window.addEventListener('drop', e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
  $('#export-csv').onclick = action(async () => {
    const blob = await api('export', {blob: true});
    saveDownload(blob, `Курсовые-${config.today}.csv`);
  });
  wireFinanceEvents();
}

action(async () => {
  if (window.pagesDesk) await window.pagesDesk.ready;
  config = await api('config');
  wireEvents();
  if (window.pagesDesk) window.pagesDesk.onRefresh(action(navigate));
  await navigate();
})();
