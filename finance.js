"use strict";

const finance = {works: [], scope: null, view: "works", version: 0};
const byAmount = items => items.reduce((total, item) => total + (item.amount || 0), 0);
const monthText = value => new Intl.DateTimeFormat('ru-RU', {month: 'long', year: 'numeric', timeZone: 'UTC'})
  .format(new Date(`${value}-01T12:00:00Z`)).replace(/\s+г\.$/, '');
const financeKey = value => String(value).toLocaleLowerCase('ru').replaceAll('ё', 'е').trim();
const financeLabel = work => [work.discipline, work.variant ? `вар. ${work.variant}` : '', `№${work.id}`]
  .filter(Boolean).join(' / ');
const financeStatus = work => config.payments[work.payment_state] ||
  (work.payment_state === 'partial' ? 'Частично' : 'Ожидается');

function saveDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function wireFinanceEvents() {
  $('#finance-tabs').onclick = event => {
    const view = event.target.closest('[data-report]')?.dataset.report;
    if (!view) return;
    finance.view = view;
    drawFinance();
  };
  for (const name of ['period', 'discipline', 'sort']) $('#finance-' + name).onchange = drawFinance;
  $('#finance-search').oninput = drawFinance;
  $('#new-receipt').onclick = action(() => receiptForm({orderId: finance.scope}));
  $('#export-receipts').onclick = exportReceipts;
  $('#stats-content').onclick = action(financeAction);
  $('#finance-context').onclick = event => {
    if (!event.target.closest('[data-finance-clear]')) return;
    finance.scope = null;
    drawFinance();
  };
}

async function showOrderFinance(orderId) {
  finance.scope = orderId;
  finance.view = "receipts";
  $('#finance-search').value = '';
  $('#finance-period').value = '';
  $('#finance-discipline').value = '';
  if (currentPage !== 'stats') location.hash = 'stats';
  else await renderStats();
}

async function renderStats() {
  const version = ++finance.version;
  const [works, overview] = await Promise.all([api('finance'), api('stats')]);
  if (version !== finance.version) return;
  finance.works = works;
  finance.overview = overview;
  const months = new Set([config.today.slice(0, 7)]);
  const disciplines = new Set();
  for (const work of works) {
    if (work.discipline) disciplines.add(work.discipline);
    if (work.paid_on) months.add(work.paid_on.slice(0, 7));
    work.receipts.forEach(row => months.add(row.received_on.slice(0, 7)));
  }
  fillFinanceSelect($('#finance-period'), [['', 'Всё время'], ...[...months].sort().reverse()
    .map(month => [month, monthText(month)]), ['undated', 'Без даты']]);
  fillFinanceSelect($('#finance-discipline'), [['', 'Все дисциплины'], ...[...disciplines]
    .sort((a, b) => a.localeCompare(b, 'ru')).map(value => [value, value])]);
  drawFinanceOverview();
  drawFinance();
}

function fillFinanceSelect(select, options) {
  const selected = select.value;
  select.innerHTML = options.map(([key, label]) => `<option value="${html(key)}">${html(label)}</option>`).join('');
  select.value = options.some(([key]) => key === selected) ? selected : '';
}

function selectedFinance() {
  const period = $('#finance-period').value;
  const discipline = $('#finance-discipline').value;
  const sort = $('#finance-sort').value;
  const search = financeKey($('#finance-search').value).split(/\s+/).filter(Boolean);
  const matches = finance.works.filter(work => {
    const text = financeKey([titleOf(work), work.student, work.topic, financeLabel(work)].filter(Boolean).join(' '));
    return (!finance.scope || finance.scope === work.id) && (!discipline || work.discipline === discipline)
      && search.every(term => text.includes(term));
  });
  const dateMatches = date => !period || (period === 'undated' ? !date : date?.startsWith(period));
  const allEntries = matches.flatMap(work => [
    ...work.receipts.map(entry => ({...entry, work})),
    ...(work.undated > 0 ? [{id: null, order_id: work.id, amount: work.undated, received_on: '', note: '', work}] : []),
  ]);
  const receipts = allEntries.filter(entry => dateMatches(entry.received_on));
  const byWork = new Map();
  for (const entry of receipts) {
    if (!byWork.has(entry.order_id)) byWork.set(entry.order_id, []);
    byWork.get(entry.order_id).push(entry);
  }
  const works = matches.flatMap(work => {
    const entries = byWork.get(work.id) || [];
    const dateWithoutAmount = work.payment_state === 'paid' && work.received == null && !work.paid_on;
    if (period && !entries.length && !(work.paid_on && dateMatches(work.paid_on))
      && !(period === 'undated' && dateWithoutAmount)) return [];
    const last = entries.filter(entry => entry.received_on).at(-1)?.received_on || '';
    return [{...work, amount: byAmount(entries), last}];
  });
  function compare(a, b, field) {
    if (sort === 'highest' || sort === 'lowest') {
      const diff = sort === 'highest' ? b.amount - a.amount : a.amount - b.amount;
      if (diff) return diff;
    }
    const first = a[field] || '';
    const second = b[field] || '';
    if (!first || !second) return Number(Boolean(second)) - Number(Boolean(first)) || (b.id || 0) - (a.id || 0);
    return (sort === 'earliest' ? first.localeCompare(second) : second.localeCompare(first)) || b.id - a.id;
  }
  return {period, sort, works: works.sort((a,b) => compare(a,b,'last')),
    receipts: receipts.sort((a,b) => compare(a,b,'received_on')), allEntries, matches};
}

function renderFinanceTotals(data) {
  const label = data.period === 'undated' ? 'Без даты' : data.period ? monthText(data.period) : 'Всё время';
  const undated = data.allEntries.filter(entry => !entry.received_on);
  const datedCount = data.receipts.filter(entry => entry.received_on).length;
  const missing = data.matches.filter(work => work.payment_state === 'paid' && work.received == null).length;
  const tiles = [
    ['Получено', rub(byAmount(data.receipts)), label],
    ['Платежей с датой', datedCount, 'В выбранном периоде'],
    ['Сумма без даты', rub(byAmount(undated)), missing ? `Оплаты без суммы (${missing})` : 'По выбранным работам'],
  ];
  $('#finance-totals').innerHTML = tiles.map(([title, number, detail], index) =>
    `<div class="metric ${index === 0 ? 'feature' : ''}"><span>${title}</span><strong>${html(number)}</strong>
      <small>${html(detail)}</small></div>`).join('');
}

function drawFinanceOverview() {
  const stats = finance.overview;
  const rows = [['Выполнено', stats.finished], ['Оплачено', stats.paid], ['Без указанной суммы', stats.paid_without_amount],
    ['Личные работы', stats.personal], ['В архиве', stats.archive], ['Не завершены', stats.open],
    ['Срок в ближайшие 7 дней', stats.soon], ['Просрочены', stats.overdue],
    ['Согласовано', rub(stats.agreed)], ['Получено', rub(stats.received)], ['К получению', rub(stats.outstanding)]];
  $('#finance-overview').innerHTML = `<div class="stats-work">${rows.map(([label, value]) =>
    `<div><span>${label}</span><strong>${html(value)}</strong></div>`).join('')}</div>
    <button class="button stats-foot" id="copy-stats">Скопировать итоги</button>`;
  $('#copy-stats').onclick = action(async () => {
    await navigator.clipboard.writeText(rows.map(([label, value]) => `${label} — ${value}`).join('\n'));
    toast('Итоги скопированы.');
  });
}

function drawFinance() {
  const data = selectedFinance();
  const focus = finance.works.find(work => work.id === finance.scope);
  const scoped = $('#finance-context');
  scoped.hidden = !focus;
  if (focus) scoped.innerHTML = `<strong>${html(titleOf(focus))}</strong><span class="muted">${html(financeLabel(focus))}</span>
    <button class="button small" data-finance-clear>Все работы</button>`;
  $$('#finance-tabs button').forEach(node => node.setAttribute('aria-pressed', node.dataset.report === finance.view));
  renderFinanceTotals(data);
  const views = {works: financeWorkTable, receipts: financeReceiptTable, comparison: financeComparison};
  $('#stats-content').innerHTML = views[finance.view](data);
  $('#export-receipts').disabled = !data.receipts.length;
}

const financeTitle = work => `<button class="row-title" data-finance-order="${work.id}">${html(titleOf(work))}</button>
  <span class="row-note">${html(financeLabel(work))}</span>`;

function financeWorkTable(data) {
  if (!data.works.length) return `<div class="table-box">${empty('stats', 'Работы не найдены',
    'Проверь период и фильтры.')}</div>`;
  return `<div class="table-box"><table class="finance-table mobile-table" role="table"><thead><tr><th>Работа</th>
    <th>Получено за период</th><th>Получено всего</th><th>Последнее в периоде</th><th>Полная оплата</th>
    <th><span class="sr-only">Действия</span></th></tr></thead><tbody>${data.works.map(work => `<tr>
    <td class="mobile-wide">${financeTitle(work)}</td><td class="number" data-label="За период">${work.amount ? rub(work.amount) : '—'}</td>
    <td class="number" data-label="Всего">${rub(work.received)}</td>
    <td class="nowrap" data-label="Последнее в периоде">${dateText(work.last) || '—'}</td>
    <td class="nowrap" data-label="Полная оплата"><span class="finance-paid-date">${dateText(work.paid_on) || '—'}</span><span class="row-note">${financeStatus(work)}</span></td>
    <td class="mobile-wide mobile-action">${work.payment_state === 'personal' ? '' : `<button class="button small" data-finance-history="${work.id}">Поступления</button>`}</td>
    </tr>`).join('')}</tbody></table></div>`;
}

function financeReceiptTable(data) {
  if (!data.receipts.length) return `<div class="table-box">${empty('stats', 'Поступлений за период нет',
    'Выбери другой месяц или добавь поступление.')}</div>`;
  return `<div class="table-box"><table class="finance-table mobile-table" role="table"><thead><tr><th>Дата поступления</th><th>Работа</th>
    <th>Сумма</th><th>Заметка</th><th><span class="sr-only">Действия</span></th></tr></thead>
    <tbody>${data.receipts.map(row => `<tr><td class="nowrap" data-label="Дата поступления">${dateText(row.received_on) || '<span class="chip review">Без даты</span>'}</td>
    <td class="mobile-wide mobile-first">${financeTitle(row.work)}</td><td class="number" data-label="Сумма">${rub(row.amount)}</td><td data-label="Заметка" class="${row.note ? '' : 'mobile-hide'}">${html(row.note || '—')}</td>
    <td class="mobile-wide mobile-action"><div class="row-buttons">${row.id ? `<button class="button small" data-finance-edit="${row.id}">Изменить</button>` :
    `<button class="button small" data-finance-date="${row.order_id}">Указать дату</button>`}</div></td>
    </tr>`).join('')}</tbody></table></div>`;
}

function financeComparison(data) {
  const months = new Map();
  const subjects = new Map();
  for (const row of data.allEntries) {
    if (row.received_on) {
      const month = row.received_on.slice(0, 7);
      months.set(month, (months.get(month) || 0) + row.amount);
    }
  }
  for (const row of data.receipts) {
    const subject = row.work.discipline || 'Без дисциплины';
    subjects.set(subject, (subjects.get(subject) || 0) + row.amount);
  }
  const listing = (items, label, type, missing) => {
    if (!items.length) return `<p class="muted">${missing}</p>`;
    const max = Math.max(...items.map(([, amount]) => amount));
    return `<ul class="finance-ranking">${items.map(([key, amount]) =>
      `<li><button class="row-title" data-finance-${type}="${html(key)}">${html(label(key))}</button>
        <strong>${rub(amount)}</strong><meter min="0" max="${max}" value="${amount}" aria-label="${html(label(key))}"></meter></li>`).join('')}</ul>`;
  };
  const monthsSorted = [...months].sort((a, b) => {
    if (data.sort === 'highest' || data.sort === 'lowest')
      return (data.sort === 'highest' ? b[1] - a[1] : a[1] - b[1]) || b[0].localeCompare(a[0]);
    return data.sort === 'earliest' ? a[0].localeCompare(b[0]) : b[0].localeCompare(a[0]);
  });
  return `<div class="finance-comparison"><section><h2>По месяцам</h2><p class="muted">Только поступления с датой</p>
    ${listing(monthsSorted, monthText, 'month',
      'Пока нет датированных поступлений.')}</section><section><h2>По дисциплинам</h2><p class="muted">За выбранный период</p>
    ${listing([...subjects].sort((a,b) => data.sort === 'lowest' ? a[1] - b[1] : b[1] - a[1]), value => value, 'subject',
      'В выбранном периоде нет сумм.')}</section></div>`;
}

async function financeAction(event) {
  const element = event.target.closest('button');
  if (!element) return;
  const attributes = element.dataset;
  if (attributes.financeOrder) {
    await orderForm(await api(`order?${query({id: attributes.financeOrder})}`));
  } else if (attributes.financeHistory) {
    await showOrderFinance(Number(attributes.financeHistory));
  } else if (attributes.financeDate) {
    await receiptForm({orderId: Number(attributes.financeDate), assign: true});
  } else if (attributes.financeEdit) {
    const receipt = finance.works.flatMap(work => work.receipts).find(row => row.id === Number(attributes.financeEdit));
    if (receipt) await receiptForm({orderId: receipt.order_id, receipt});
  } else if (attributes.financeMonth) {
    $('#finance-period').value = attributes.financeMonth;
    finance.view = 'receipts';
    drawFinance();
  } else if (attributes.financeSubject && attributes.financeSubject !== 'Без дисциплины') {
    $('#finance-discipline').value = attributes.financeSubject;
    finance.view = 'works';
    drawFinance();
  }
}

async function receiptForm({orderId, receipt, assign = false}) {
  const eligible = finance.works.filter(work => work.payment_state !== 'personal');
  if (!eligible.length) { toast('Сначала добавь карточку работы.'); return; }
  const work = eligible.find(item => item.id === orderId);
  if ((assign || receipt) && !work) return;
  const options = Object.fromEntries([['', 'Выбери работу'], ...eligible.map(item => [
    String(item.id), `${titleOf(item)} / ${financeLabel(item)}`,
  ])]);
  const message = receipt ? 'Изменение суммы обновит итог карточки.' : assign
    ? `Можно распределить ${rub(work.undated)}. Сумма в карточке сохранится.`
    : 'Новое поступление увеличит сумму в карточке.';
  const fields = [
    field('order_id', String(work?.id || ''), {select: options, wide: true, label: 'Работа'}),
    field('received_on', receipt?.received_on || (assign ? '' : config.today), {type: 'date', label: 'Дата поступления'}),
    field('amount', moneyInput(receipt?.amount ?? (assign ? work.undated : null)), {label: 'Сумма, ₽'}),
    field('note', receipt?.note, {label: 'Заметка', wide: true, placeholder: 'Например, аванс или остаток'}),
  ];
  const requestKey = crypto.randomUUID();
  const form = openEditor(receipt ? 'Изменить поступление' : assign ? 'Указать дату старой оплаты' : 'Новое поступление',
    `<p class="finance-help muted">${message}</p><div class="form-grid">${fields.join('')}</div>`,
    async values => {
      const chosen = work && (assign || receipt) ? work.id : Number(values.order_id);
      if (!chosen) throw new Error('Выбери работу.');
      await api('receipts', {data: {...values, order_id: chosen, assign, id: receipt?.id, request_key: requestKey}});
      if (finance.view === 'receipts' && $('#finance-period').value === 'undated') {
        $('#finance-period').value = '';
      }
      await renderStats();
      toast(assign ? 'Дата сохранена.' : 'Поступление сохранено.');
    }, receipt ? '<button class="button" type="button" id="clear-receipt-date">Снять дату</button>' : '');
  form.elements.received_on.max = config.today;
  form.elements.received_on.required = true;
  form.elements.amount.required = true;
  form.elements.amount.inputMode = 'decimal';
  form.elements.note.maxLength = 500;
  if (receipt || assign) form.elements.order_id.disabled = true;
  if (receipt) $('#clear-receipt-date').onclick = action(async () => {
    if (!window.confirm('Вернуть эту сумму в поступления без даты? Итог карточки сохранится.')) return;
    await api('receipts/clear-date', {data: {id: receipt.id}});
    editor.close();
    await renderStats();
    toast('Дата снята, сумма сохранена.');
  });
}

function exportReceipts() {
  const data = selectedFinance();
  const rows = [['Дата поступления', 'Карточка', 'Дисциплина', 'Вариант', 'Работа', 'Сумма, ₽', 'Дата полной оплаты', 'Заметка'],
    ...data.receipts.map(row => [dateText(row.received_on), row.order_id, row.work.discipline, row.work.variant,
      titleOf(row.work), moneyInput(row.amount), dateText(row.work.paid_on), row.note])];
  const escape = value => {
    let text = String(value ?? '');
    if (/^[\s]*[=+\-@]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  saveDownload(new Blob(['\ufeff', rows.map(row => row.map(escape).join(';')).join('\r\n')],
    {type: 'text/csv;charset=utf-8'}), `Поступления-${data.period || 'всё-время'}.csv`);
}
