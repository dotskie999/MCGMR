const departments = ['IT', 'Operations', 'HR and Finance', 'Creatives', 'Executives'];
const sections = [
  ['Employee ID', [
    ['employee_id', 'Employee ID', { wide: true, max: 40, hint: 'Assigned when you save.' }]
  ]],
  ['Basic information', [
    ['last_name', 'Last name'], ['first_name', 'First name'], ['middle_name', 'Middle name'],
    ['sex', 'Sex', { options: ['Female', 'Male', 'Intersex', 'Prefer not to say'] }],
    ['birthdate', 'Birthdate', { type: 'date' }], ['nickname', 'Nickname']
  ]],
  ['Contact information', [
    ['contact_number', 'Contact number', { type: 'tel', max: 30 }], ['street', 'Street', { max: 240 }],
    ['barangay', 'Barangay'], ['city', 'City'], ['personal_email', 'Personal email', { type: 'email', max: 254 }]
  ]],
  ['Job information', [
    ['department', 'Department', { options: departments }],
    ['job_title', 'Job title'], ['employment_status', 'Employment type', { options: ['Part Time', 'Full Time'] }],
    ['date_hired', 'Date hired', { type: 'date' }],
    ['employment_state', 'Employment status', { options: ['Active', 'Resigned', 'LOA'] }],
    ['monthly_pay_rate', 'Monthly pay rate (₱)', { inputMode: 'decimal', max: 13 }],
    ['company_email', 'Company email', { type: 'email', max: 254 }]
  ]],
  ['Government IDs', [
    ['sss', 'SSS', { max: 30 }], ['pag_ibig', 'Pag-IBIG', { max: 30 }],
    ['philhealth', 'PhilHealth', { max: 30 }], ['tin', 'TIN', { max: 30 }]
  ]],
  ['Emergency contact', [
    ['emergency_contact_person', 'Contact person'], ['emergency_contact_number', 'Contact number', { type: 'tel', max: 30 }]
  ]]
];

const $ = id => document.getElementById(id);
const form = $('employee-form');
const photoInput = $('photo');
const state = { list: [], supportsJobDetails: false, employee: null, signedIn: false, objectUrl: null,
  saving: false, requestId: null, edited: false, editorVersion: 0, listVersion: 0 };
const requiredFields = new Set(['employee_id', 'first_name', 'last_name']);

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function buildFields() {
  for (const [title, fields] of sections) {
    const fieldset = element('fieldset');
    const grid = element('div', '', 'fields');
    fieldset.append(element('legend', title), grid);
    for (const [name, labelText, settings = {}] of fields) {
      const field = element('div', '', settings.wide ? 'field wide' : 'field');
      const label = element('label', labelText);
      label.htmlFor = name;
      const input = element(settings.options ? 'select' : 'input');
      input.id = input.name = name;
      input.required = requiredFields.has(name);
      if (settings.options) {
        input.append(new Option('Select an option', ''));
        for (const option of settings.options) input.append(new Option(option, option));
      } else {
        input.type = settings.type || 'text';
        input.maxLength = settings.max || 120;
        if (settings.inputMode) input.inputMode = settings.inputMode;
      }
      field.append(label, input);
      if (name === 'employee_id') {
        const autoLabel = element('label', '', 'auto-id');
        const checkbox = element('input');
        checkbox.type = 'checkbox';
        checkbox.id = 'auto-id';
        checkbox.defaultChecked = true;
        autoLabel.id = 'auto-id-label';
        autoLabel.append(checkbox, document.createTextNode('Assign ID automatically'));
        field.prepend(autoLabel);
      }
      if (settings.hint) {
        const hint = element('p', settings.hint, 'hint');
        hint.id = `${name}-hint`;
        input.setAttribute('aria-describedby', hint.id);
        field.append(hint);
      }
      grid.append(field);
    }
    $('form-sections').append(fieldset);
  }
}

function message(id, text = '', error = false) {
  const node = $(id);
  node.hidden = !text;
  node.textContent = text;
  node.classList.toggle('error', error);
}

async function api(action, data, binary = false) {
  const response = await fetch('/api/hr', action ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...data })
  } : { cache: 'no-store' });
  if (response.ok && binary) return response.blob();
  const result = await response.json().catch(() => ({}));
  if (response.ok && result.ok) return result.data;
  if (response.status === 401 && state.signedIn) signedOut();
  throw new Error(result.message || 'The request could not be completed. Try again.');
}

function mode(name) {
  for (const id of ['signin', 'directory', 'editor']) $(id).hidden = id !== name;
}

function showPhoto(blob = null) {
  if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
  state.objectUrl = blob ? URL.createObjectURL(blob) : null;
  const image = $('photo-preview');
  if (state.objectUrl) image.src = state.objectUrl;
  else image.removeAttribute('src');
  image.hidden = !blob;
  $('photo-placeholder').hidden = Boolean(blob);
}

function clearEditor() {
  state.editorVersion++;
  state.employee = null;
  state.edited = false;
  form.reset();
  showPhoto();
}

function signedOut() {
  state.signedIn = false;
  state.listVersion++;
  state.list = [];
  state.supportsJobDetails = false;
  clearEditor();
  $('account').hidden = true;
  $('employees').replaceChildren();
  $('search').value = '';
  $('department-filter').value = '';
  mode('signin');
  $('hr-pin').value = '';
  $('hr-pin').focus();
}

function renderList() {
  const query = $('search').value.trim().toLowerCase();
  const department = $('department-filter').value;
  const records = state.list.filter(record => (!department || record.department === department) &&
    [record.employee_id, record.first_name, record.last_name, record.department, record.job_title,
      `${record.first_name} ${record.last_name}`, `${record.last_name}, ${record.first_name}`]
      .some(value => String(value).toLowerCase().includes(query)))
    .sort((a, b) => a.last_name.localeCompare(b.last_name) || a.first_name.localeCompare(b.first_name));
  const body = $('employees');
  body.replaceChildren();
  $('employment-state-heading').hidden = !state.supportsJobDetails;
  for (const record of records) {
    const row = element('tr');
    const name = element('td');
    name.append(element('strong', `${record.first_name} ${record.last_name}`), element('small', record.employee_id));
    const actions = element('td');
    const controls = element('div', '', 'employee-actions');
    const edit = element('button', 'Edit', 'secondary');
    edit.type = 'button';
    edit.setAttribute('aria-label', `Edit ${record.first_name} ${record.last_name}`);
    edit.addEventListener('click', () => editEmployee(record.record_key, edit));
    controls.append(edit);
    if (record.profile_incomplete === true) {
      const icon = element('span', '!', 'profile-incomplete');
      icon.title = 'Incomplete employee profile';
      icon.setAttribute('role', 'img');
      icon.setAttribute('aria-label', icon.title);
      controls.append(icon);
    }
    actions.append(controls);
    row.append(name, element('td', record.department), element('td', record.job_title), element('td', record.employment_status));
    if (state.supportsJobDetails) row.append(element('td', record.employment_state || '—'));
    row.append(actions);
    body.append(row);
  }
  $('result-count').textContent = `${records.length} ${records.length === 1 ? 'employee' : 'employees'}`;
  $('employee-table').hidden = !records.length;
  $('empty').hidden = Boolean(records.length);
  $('empty').textContent = query || department ? 'No matching employees.' : 'No employees yet. Add an employee to begin.';
}

async function loadList() {
  const version = ++state.listVersion;
  $('retry').hidden = true;
  $('search').disabled = true;
  $('department-filter').disabled = true;
  $('result-count').textContent = '';
  $('empty').textContent = 'Loading employee records…';
  $('empty').hidden = false;
  $('employee-table').hidden = true;
  try {
    const directory = await api('list', { data: { includeProfileStatus: true } });
    if (version !== state.listVersion) return;
    state.supportsJobDetails = directory.supportsJobDetails === true;
    state.list = Array.isArray(directory) ? directory : directory.records;
    updateJobDetailsAccess();
    $('search').disabled = false;
    $('department-filter').disabled = false;
    renderList();
  } catch (error) {
    if (version !== state.listVersion) return;
    $('empty').hidden = true;
    $('retry').hidden = false;
    message('notice', error.message, true);
  }
}

async function editEmployee(key, button) {
  button.disabled = true;
  const version = state.editorVersion;
  try {
    const employee = await api('get', { data: { key } });
    if (state.signedIn && version === state.editorVersion) showEditor(employee);
  } catch (error) { message('notice', error.message, true); }
  finally { button.disabled = false; }
}

function loadPhoto(key, version) {
  api('photo', { data: { key } }, true).then(blob => {
    if (version === state.editorVersion && !photoInput.files[0]) showPhoto(blob);
  }).catch(() => {
    if (version === state.editorVersion && !photoInput.files[0]) $('photo-placeholder').textContent = 'Unavailable';
  });
}

function showEditor(employee = null) {
  clearEditor();
  state.employee = employee;
  state.requestId = crypto.randomUUID();
  $('editor-title').textContent = employee ? 'Edit employee' : 'Add employee';
  $('auto-id-label').hidden = Boolean(employee);
  updateEmployeeId();
  updateJobDetailsAccess();
  $('photo-placeholder').textContent = 'Photo';
  if (employee) {
    for (const [key, value] of Object.entries(employee)) {
      if (form.elements.namedItem(key)) form.elements.namedItem(key).value = value ?? '';
    }
    if (employee.has_photo) loadPhoto(employee.record_key, state.editorVersion);
  }
  message('form-error');
  message('notice');
  mode('editor');
  $('editor-title').focus();
}

function updateJobDetailsAccess() {
  const ready = state.supportsJobDetails;
  $('date_hired').disabled = !ready;
  $('employment_state').disabled = !ready;
  $('department').querySelector('option[value="Executives"]').disabled = !ready;
  $('job-details-unavailable').hidden = ready;
}

function updateEmployeeId() {
  const automatic = !state.employee && $('auto-id').checked;
  $('employee_id').disabled = automatic;
  $('employee_id').required = !automatic;
  $('employee_id').placeholder = automatic ? 'Assigned on save' : '';
  $('employee_id-hint').textContent = automatic ? 'The next available MCGMR number is assigned when you save.' : 'Employee IDs must be unique.';
}

function validPhoto(file) {
  return ['image/jpeg', 'image/png'].includes(file.type) && file.size > 0 && file.size <= 1536 * 1024;
}

function encodePhoto(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ type: file.type, base64: String(reader.result).split(',')[1] });
    reader.onerror = () => reject(new Error('The selected photo could not be read.'));
    reader.readAsDataURL(file);
  });
}

function lockEditor(locked) {
  state.saving = locked;
  for (const fieldset of form.querySelectorAll('fieldset')) fieldset.disabled = locked;
  for (const id of ['save', 'cancel', 'back', 'sign-out']) $(id).disabled = locked;
  if (!locked) updateEmployeeId();
  $('save').textContent = locked ? 'Saving…' : 'Save employee';
}

function finishEditor() {
  clearEditor();
  mode('directory');
  $('add').focus();
}

async function submit(event) {
  event.preventDefault();
  if (!state.signedIn || state.saving) return;
  message('form-error');
  const fields = Object.fromEntries(new FormData(form));
  const file = photoInput.files[0];
  delete fields.photo;
  const current = state.employee;
  lockEditor(true);
  try {
    if (file && !validPhoto(file)) throw new Error('Choose a JPEG or PNG up to 1.5 MB.');
    const photo = file ? await encodePhoto(file) : null;
    const saved = await api('save', { data: { form: fields, key: current?.record_key,
      revision: current?.revision, requestId: state.requestId, photo } });
    finishEditor();
    $('search').value = '';
    message('notice', `Saved employee ${saved.employee_id}.`);
    await loadList();
  } catch (error) {
    if (state.signedIn) {
      message('form-error', error.message, true);
      $('form-error').focus();
    } else message('notice', error.message, true);
  } finally { lockEditor(false); }
}

function showDirectory() {
  const next = new URLSearchParams(location.search).get('next');
  if (next === 'schedule' || next === 'payroll') {
    location.replace('/hr/' + next);
    return;
  }
  state.signedIn = true;
  $('account').hidden = false;
  mode('directory');
  loadList();
}

buildFields();
for (const department of departments) $('department-filter').append(new Option(department, department));
$('auto-id').addEventListener('change', updateEmployeeId);
$('pin-form').addEventListener('submit', async event => {
  event.preventDefault();
  const input = $('hr-pin');
  const pin = input.value;
  input.value = '';
  $('sign-in').disabled = true;
  message('notice');
  try {
    await api('login', { pin });
    showDirectory();
    $('add').focus();
  } catch (error) {
    message('notice', error.message, true);
    input.focus();
  } finally { $('sign-in').disabled = false; }
});
form.addEventListener('submit', submit);
form.addEventListener('input', () => { state.edited = true; });
photoInput.addEventListener('change', () => {
  state.edited = true;
  const file = photoInput.files[0];
  if (file && !validPhoto(file)) {
    message('form-error', 'Choose a JPEG or PNG up to 1.5 MB.', true);
    photoInput.value = '';
  } else message('form-error');
  showPhoto(photoInput.files[0]);
  if (!photoInput.files[0] && state.employee?.has_photo) loadPhoto(state.employee.record_key, state.editorVersion);
});
$('search').addEventListener('input', renderList);
$('department-filter').addEventListener('change', renderList);
$('retry').addEventListener('click', () => { message('notice'); loadList(); });
$('add').addEventListener('click', () => showEditor());
for (const id of ['back', 'cancel']) $(id).addEventListener('click', () => {
  if (!state.edited || window.confirm('Discard unsaved employee details?')) finishEditor();
});
$('sign-out').addEventListener('click', async () => {
  if (state.edited && !window.confirm('Discard unsaved employee details and sign out?')) return;
  $('sign-out').disabled = true;
  try {
    await api('logout');
    message('notice');
    signedOut();
  } catch (error) { message('notice', error.message, true); }
  finally { $('sign-out').disabled = false; }
});
api().then(config => {
  if (config.authenticated) showDirectory();
}).catch(error => message('notice', error.message, true)).finally(() => { $('sign-in').disabled = false; });
