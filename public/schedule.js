const $ = id => document.getElementById(id);
const manage = location.pathname.replace(/\/$/, '') === '/hr/schedule';
const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' });
const formatDay = new Intl.DateTimeFormat('en-PH', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const weekday = new Intl.DateTimeFormat('en-PH', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
let hours = { open: '08:00', close: '23:00' };
const titles = new Map();
function clock(time) {
  const [h, m] = time.split(':');
  return (Number(h) % 12 || 12) + (m === '00' ? '' : ':' + m) + (Number(h) % 24 < 12 ? ' AM' : ' PM');
}
const addDays = (date, count) => new Date(Date.parse(date + 'T00:00:00Z') + count * 86400000).toISOString().slice(0, 10);
function monday(date) { return addDays(date, -((new Date(date).getUTCDay() + 6) % 7)); }
let week = monday(today.format(new Date()));
let version = 0;
let editing;
let writing = false;
let currentSchedule = false;
let copyDraft;

function feedback(text, error = false) {
  $('feedback').textContent = text;
  $('feedback').hidden = !text;
  $('feedback').classList.toggle('error', error);
}

async function readResponse(response) {
  if (manage && response.status === 401) location.replace('/hr?next=schedule');
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.message || 'The schedule could not be loaded.');
  return result.data;
}

async function hr(action, data = {}) {
  return readResponse(await fetch('/api/hr', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, data }) }));
}

function edit(row, date, person = '', hour) {
  if (writing || !currentSchedule) return;
  editing = row || { shift_id: crypto.randomUUID(), revision: 0 };
  $('shift-form').reset();
  $('form-heading').textContent = row ? 'Edit shift' : 'Assign shift';
  const now = today.format(new Date());
  const day = date || (monday(now) === week ? now : week);
  const start = hour ?? hours.open;
  const end = hour ? String((Number(hour.slice(0, 2)) + 1) % 24).padStart(2, '0') + ':00' : hours.close;
  $('person').value = row?.record_key || person;
  $('start').value = row?.start_local || day + 'T' + start;
  $('end').value = row?.end_local || (end <= start ? addDays(day, 1) : day) + 'T' + end;
  $('duty').value = row?.duty || titles.get(person) || '';
  $('cancel-shift').hidden = !row;
  $('copy-shift').hidden = !row;
  $('save-another').hidden = Boolean(row);
  $('shift-form').hidden = false;
  feedback('');
  $('person').focus();
  $('shift-form').scrollIntoView({ block: 'nearest' });
}

function copyError(message = '') {
  $('copy-error').textContent = message;
  $('copy-error').hidden = !message;
}

function openCopy() {
  copyDraft = undefined;
  copyError();
  $('copy-summary').textContent = editing.employee_name + ' · ' + editing.duty + ' · ' +
    clock(editing.start_local.slice(11)) + ' – ' + clock(editing.end_local.slice(11));
  $('copy-date').value = addDays(editing.start_local.slice(0, 10), 1);
  $('copy-dialog').showModal();
  $('copy-date').focus();
}

function submitCopy(event) {
  event.preventDefault();
  if (writing) return;
  copyError();
  const target = $('copy-date').value;
  const startDate = editing.start_local.slice(0, 10);
  const endDate = editing.end_local.slice(0, 10);
  if (target === startDate) return copyError('Choose a date different from the original start date.');
  const daySpan = (Date.parse(endDate) - Date.parse(startDate)) / 86400000;
  const newEnd = addDays(target, daySpan);
  if (newEnd.length !== 10) return copyError('Choose an earlier date for this duty.');
  if (copyDraft?.date !== target) copyDraft = { date: target, id: crypto.randomUUID() };
  void change('scheduleSave', {
    shift_id: copyDraft.id, revision: 0, record_key: editing.record_key, duty: editing.duty,
    start_local: target + editing.start_local.slice(10), end_local: newEnd + editing.end_local.slice(10)
  }, { copying: true });
}

async function change(action, data, { addAnother = false, copying = false } = {}) {
  if (writing) return;
  writing = true;
  $('shift-form').querySelector('fieldset').disabled = true;
  $('assign').disabled = true;
  if (copying) $('copy-submit').disabled = $('copy-date').disabled = $('copy-dismiss').disabled = true;
  let saved = false;
  try {
    await hr(action, { ...data, request_id: copying ? data.shift_id : crypto.randomUUID() });
    saved = true;
    if (copying) $('copy-dialog').close();
    $('shift-form').hidden = true;
    if (action === 'scheduleSave') week = monday(data.start_local.slice(0, 10));
    feedback(copying ? 'Duty copied.' : action === 'scheduleSave' ? 'Shift saved.' : 'Shift cancelled.');
    await loadWeek();
  } catch (error) {
    if (copying && !saved) copyError(error.message);
    else feedback(error.message, true);
  }
  finally {
    writing = false;
    $('shift-form').querySelector('fieldset').disabled = false;
    $('assign').disabled = !currentSchedule;
    if (copying) $('copy-submit').disabled = $('copy-date').disabled = $('copy-dismiss').disabled = false;
  }
  if (saved && addAnother) {
    edit();
    $('start').value = data.start_local;
    $('end').value = data.end_local;
    feedback('Shift saved. Choose the next employee for these hours.');
  }
}

const hourTime = h => String(h).padStart(2, '0') + ':00';

function heading(text, scope) {
  const th = document.createElement('th');
  th.scope = scope;
  th.textContent = text;
  return th;
}

function dutyBlock(row) {
  const block = document.createElement(manage ? 'button' : 'span');
  const role = row.duty.trim().toLowerCase();
  block.className = 'duty-block ' + (['admin', 'rider', 'cook'].includes(role) ? 'role-' + role : '');
  block.textContent = row.employee_name;
  const duty = document.createElement('small');
  duty.textContent = row.duty;
  block.append(duty);
  block.title = row.employee_name + ' · ' + row.duty + ' · ' +
    row.start_local.replace('T', ' ') + ' – ' + row.end_local.replace('T', ' ');
  if (manage) block.onclick = () => edit(row);
  return block;
}

function renderGrid(rows) {
  const days = Array.from({ length: 7 }, (_, offset) => addDays(week, offset));
  const slots = days.map(() => Array.from({ length: 24 }, () => []));
  for (const row of rows) {
    days.forEach((day, d) => {
      if (row.start_local >= addDays(day, 1) + 'T00:00' || row.end_local <= day + 'T00:00') return;
      for (let h = 0; h < 24; h++) {
        if (row.start_local < day + 'T' + hourTime(h + 1) && row.end_local > day + 'T' + hourTime(h)) {
          slots[d][h].push(row);
        }
      }
    });
  }
  $('hour-head').replaceChildren(heading('Time', 'col'), ...days.map(day => heading(weekday.format(new Date(day)), 'col')));
  const body = document.createDocumentFragment();
  for (let h = 0; h < 24; h++) {
    const from = hourTime(h), to = hourTime(h + 1);
    const during = hours.open < hours.close ? to > hours.open && from < hours.close :
      to > hours.open || from < hours.close || hours.open === hours.close;
    if (!during && !slots.some(day => day[h].length)) continue;
    const tr = document.createElement('tr');
    tr.append(heading(clock(from), 'row'));
    days.forEach((day, d) => {
      const cell = tr.insertCell();
      for (const row of slots[d][h]) cell.append(dutyBlock(row));
      if (manage) {
        const add = document.createElement('button');
        add.className = 'grid-add';
        add.textContent = '+';
        add.setAttribute('aria-label', 'Assign a duty on ' + day + ' at ' + clock(from));
        add.onclick = () => edit(null, day, '', from);
        cell.append(add);
      }
    });
    body.append(tr);
  }
  $('shifts').replaceChildren(body);
}

async function loadWeek() {
  const ticket = ++version;
  $('week-label').textContent = formatDay.format(new Date(week)) + ' – ' + formatDay.format(new Date(addDays(week, 6)));
  $('shift-table').hidden = true;
  $('status').hidden = false;
  $('status').textContent = 'Loading schedule…';
  try {
    const data = manage ? await hr('scheduleList', { from: week, hourly: true }) :
      await readResponse(await fetch('/api/attendance?view=schedule&hourly=1&from=' + week, { cache: 'no-store' }));
    if (ticket !== version) return;
    currentSchedule = data.operationsOnly === true;
    if (manage) $('assign').disabled = !currentSchedule || writing;
    if (!currentSchedule) {
      $('status').textContent = manage ? 'Deploy the latest Code.gs to activate the Operations schedule.' :
        'The updated schedule is awaiting activation by HR.';
      return;
    }
    hours = data.hours || hours;
    $('hours-summary').textContent = (hours.open === hours.close ? 'Open 24 hours' : 'Store hours ' + clock(hours.open) + ' – ' + clock(hours.close)) + ' · Manila time';
    renderGrid(data.rows);
    $('status').hidden = true;
    $('shift-table').hidden = false;
  } catch (error) { if (ticket === version) $('status').textContent = error.message; }
}

async function init() {
  if (manage) {
    const session = await readResponse(await fetch('/api/hr', { cache: 'no-store' }));
    if (!session.authenticated) return location.replace('/hr?next=schedule');
    $('module-name').textContent = 'Human Resources';
    $('portal').hidden = true;
    $('logout').hidden = $('hr-tabs').hidden = $('hours-toggle').hidden = false;
    $('logout').onclick = async () => {
      try { await hr('logout'); location.replace('/hr'); } catch (error) { feedback(error.message, true); }
    };
    const employees = (await hr('list')).filter(e => e.department === 'Operations');
    const names = employees.map(e => String(e.nickname || '').trim() || e.first_name);
    const repeated = new Set(names.filter((name, index) => names.indexOf(name) !== index));
    $('person').append(new Option('Select employee', ''));
    for (const [index, e] of employees.entries()) {
      const name = names[index];
      $('person').append(new Option(repeated.has(name) ? name + ' · ' + e.employee_id : name, e.record_key));
      titles.set(e.record_key, e.job_title);
    }
    $('person').onchange = () => { if (!editing.revision) $('duty').value = titles.get($('person').value) || ''; };
    $('copy-shift').onclick = openCopy;
    $('copy-dismiss').onclick = () => $('copy-dialog').close();
    $('copy-dialog').addEventListener('cancel', event => { if (writing) event.preventDefault(); });
    $('copy-form').onsubmit = submitCopy;
    $('cancel-shift').onclick = () => {
      if (editing.revision && confirm('Cancel this shift for ' + editing.employee_name + '?')) void change('scheduleCancel', editing);
    };
    $('hours-toggle').onclick = () => {
      $('opens').value = hours.open;
      $('closes').value = hours.close;
      $('hours-form').hidden = false;
      $('opens').focus();
    };
    $('hours-dismiss').onclick = () => { $('hours-form').hidden = true; };
    $('hours-form').onsubmit = async event => {
      event.preventDefault();
      const fields = $('hours-form').querySelector('fieldset');
      fields.disabled = true;
      try {
        await hr('scheduleHours', { open: $('opens').value, close: $('closes').value });
        $('hours-form').hidden = true;
        feedback('Store hours saved.');
        await loadWeek();
      } catch (error) { feedback(error.message, true); }
      finally { fields.disabled = false; }
    };
    $('assign').hidden = false;
    $('assign').onclick = () => edit();
    $('dismiss').onclick = () => { $('shift-form').hidden = true; };
    $('shift-form').onsubmit = event => {
      event.preventDefault();
      void change('scheduleSave', { shift_id: editing.shift_id, revision: editing.revision, record_key: $('person').value,
        start_local: $('start').value, end_local: $('end').value, duty: $('duty').value },
      { addAnother: event.submitter?.id === 'save-another' });
    };
  }
  $('reload').onclick = loadWeek;
  $('this-week').onclick = () => { week = monday(today.format(new Date())); void loadWeek(); };
  $('prev').onclick = () => { week = addDays(week, -7); void loadWeek(); };
  $('next').onclick = () => { week = addDays(week, 7); void loadWeek(); };
  await loadWeek();
}
init().catch(error => { $('status').textContent = error.message + ' Reload the page to retry.'; });
