const FIELDS = [
  'employee_id', 'last_name', 'first_name', 'middle_name', 'sex', 'birthdate', 'nickname',
  'contact_number', 'street', 'barangay', 'city', 'department', 'job_title', 'employment_status',
  'monthly_pay_rate', 'sss', 'pag_ibig', 'philhealth', 'tin', 'emergency_contact_person',
  'emergency_contact_number'
];
const LEGACY_HEADERS = ['record_key', ...FIELDS, 'photo_file_id', 'created_at', 'created_by',
  'updated_at', 'updated_by', 'revision', 'last_request_id', 'issued_sequence'];
const EMAIL_FIELDS = ['personal_email', 'company_email'];
const JOB_FIELDS = ['date_hired', 'employment_state'];
const EXTRA_FIELDS = [...EMAIL_FIELDS, ...JOB_FIELDS];
const PROFILE_FIELDS = [...FIELDS, ...EXTRA_FIELDS];
const COMPLETENESS_FIELDS = PROFILE_FIELDS.filter(key => !['middle_name', 'nickname'].includes(key));
const HEADERS = [...LEGACY_HEADERS, ...EXTRA_FIELDS];
const PIN_PATTERN = /^\d{6,12}$/;
const PIN_ATTEMPTS = 6;
const PIN_WINDOW_MS = 10 * 60 * 1000;
const DEPARTMENTS = ['IT', 'Operations', 'HR and Finance', 'Creatives', 'Executives'];
const STATUSES = ['Part Time', 'Full Time'];
const EMPLOYMENT_STATES = ['Active', 'Resigned', 'LOA'];
const SEX_OPTIONS = ['Female', 'Male', 'Intersex', 'Prefer not to say'];
const PHOTO_LIMIT = 1536 * 1024;
const KEY_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function doPost(event) {
  try {
    const request = authenticate_(event);
    if (request.actor === 'Attendance') {
      if (request.action === 'scheduleList') return reply_({ ok: true, data: scheduleView_(request.data, false) });
      return reply_({ ok: true, data: handleAttendance_(request) });
    }
    if (request.action === 'login') {
      verifyPin_(request.data.pin);
      return reply_({ ok: true, data: null });
    }
    const sheet = employeeSheet_();
    let data;
    switch (request.action) {
      case 'payrollSummary': data = payrollSummary_(sheet, request.data); break;
      case 'scheduleList': data = scheduleView_(request.data, true); break;
      case 'scheduleHours': data = saveStoreHours_(request.data); break;
      case 'scheduleSave':
      case 'scheduleCancel': data = writeShift_(sheet, request.action, request.data); break;
      case 'list': data = listEmployees_(sheet, request.data.includeProfileStatus === true); break;
      case 'get': data = publicRecord_(findEmployee_(sheet, request.data.key)); break;
      case 'photo': data = readPhoto_(findEmployee_(sheet, request.data.key)); break;
      case 'save': data = saveEmployee_(sheet, request.data, request.actor); break;
      default: fail_('invalid', 'Unknown request.');
    }
    return reply_({ ok: true, data });
  } catch (error) {
    return reply_(error.hrCode
      ? { ok: false, code: error.hrCode, message: error.message }
      : { ok: false, code: 'backend', message: 'The employee database could not complete this request.' });
  }
}

function authenticate_(event) {
  const secret = PropertiesService.getScriptProperties().getProperty('APPS_SCRIPT_SECRET');
  const raw = event?.postData?.contents;
  if (!secret || secret.length < 43 || !raw || raw.length > 2250000) fail_('forbidden', 'Access denied.');
  const { payload, signature } = JSON.parse(raw);
  if (typeof payload !== 'string' || typeof signature !== 'string') fail_('forbidden', 'Access denied.');
  const bytes = Utilities.computeHmacSha256Signature(payload, secret, Utilities.Charset.UTF_8);
  const expected = bytes.map(byte => (byte & 255).toString(16).padStart(2, '0')).join('');
  if (!/^[a-f0-9]{64}$/.test(signature)) fail_('forbidden', 'Access denied.');
  let mismatch = 0;
  for (let i = 0; i < expected.length; i++) mismatch |= signature.charCodeAt(i) ^ expected.charCodeAt(i);
  if (mismatch) fail_('forbidden', 'Access denied.');
  const request = JSON.parse(payload);
  if (!Number.isFinite(request.time) || Math.abs(Date.now() - request.time) > 120000 ||
      !['HR', 'Attendance'].includes(request.actor) || !request.data || typeof request.data !== 'object') {
    fail_('forbidden', 'Access denied.');
  }
  return request;
}

function verifyPin_(pin) {
  const properties = PropertiesService.getScriptProperties();
  const expected = properties.getProperty('HR_PIN');
  if (!PIN_PATTERN.test(expected || '')) fail_('backend', 'Set the HR PIN in Apps Script project settings.');
  if (typeof pin !== 'string' || !PIN_PATTERN.test(pin)) fail_('credentials', 'Incorrect HR PIN.');
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) fail_('busy', 'Sign-in is busy. Try again shortly.');
  try {
    const now = Date.now();
    const saved = JSON.parse(properties.getProperty('HR_PIN_ATTEMPTS') || '{}');
    const attempts = saved.until > now ? saved : { failures: 0, until: now + PIN_WINDOW_MS };
    if (attempts.failures >= PIN_ATTEMPTS) {
      fail_('throttled', 'Too many attempts. Try again in about ' + Math.ceil((attempts.until - now) / 60000) + ' minutes.');
    }
    let mismatch = pin.length ^ expected.length;
    for (let i = 0; i < 12; i++) mismatch |= (pin.charCodeAt(i) || 0) ^ (expected.charCodeAt(i) || 0);
    if (mismatch) {
      attempts.failures++;
      properties.setProperty('HR_PIN_ATTEMPTS', JSON.stringify(attempts));
      fail_('credentials', 'Incorrect HR PIN.');
    }
    properties.deleteProperty('HR_PIN_ATTEMPTS');
  } finally {
    lock.releaseLock();
  }
}

function upgradeEmployeeColumns() {
  const id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  const sheet = SpreadsheetApp.openById(id).getSheetByName('Employees');
  if (!sheet) throw new Error('Employees tab is missing.');
  const count = LEGACY_HEADERS.length;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(12000)) throw new Error('Employee records are busy. Try again shortly.');
  try {
    const legacy = sheet.getRange(1, 1, 1, count).getValues()[0];
    if (legacy.some((header, index) => header !== LEGACY_HEADERS[index])) {
      throw new Error('The existing employee columns have been moved or renamed. Check the layout before upgrading.');
    }
    const width = sheet.getMaxColumns();
    const rowCount = sheet.getLastRow() - 1;
    const pending = [];
    EXTRA_FIELDS.forEach((name, index) => {
      const column = count + 1 + index;
      if (column <= width) {
        const cell = sheet.getRange(1, column);
        const current = cell.getValues()[0][0];
        if (current === name && !cell.getFormula()) return;
        if (current !== '' || cell.getFormula() || (rowCount > 0 && !sheet.getRange(2, column, rowCount, 1).isBlank())) {
          throw new Error(`The column for ${name} is already occupied. Review the extra columns before upgrading.`);
        }
      }
      pending.push({ name, column });
    });
    if (pending.length) {
      if (width < HEADERS.length) sheet.insertColumnsAfter(width, HEADERS.length - width);
      const style = sheet.getRange(1, count);
      for (const { name, column } of pending) {
        style.copyFormatToRange(sheet, column, column, 1, 1);
        sheet.getRange(1, column).setValues([[name]]);
        sheet.setColumnWidths(column, 1, 220);
      }
      SpreadsheetApp.flush();
    }
    return 'Email, Date Hired, and Employment Status columns are ready.';
  } finally {
    lock.releaseLock();
  }
}

function employeeSheet_() {
  const id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  const sheet = SpreadsheetApp.openById(id).getSheetByName('Employees');
  if (!sheet || sheet.getMaxColumns() < HEADERS.length ||
      sheet.getRange(1, 1, 1, HEADERS.length).getValues()[0].some((header, i) => header !== HEADERS[i])) {
    fail_('backend', 'Run upgradeEmployeeColumns in Apps Script to verify the Employees tab layout.');
  }
  return sheet;
}

function rows_(sheet, width) {
  const count = sheet.getLastRow() - 1;
  return count > 0 ? sheet.getRange(2, 1, count, width).getValues() : [];
}

function listEmployees_(sheet, includeProfileStatus) {
  const columns = ['record_key', 'employee_id', 'last_name', 'first_name', 'nickname', 'department', 'job_title', 'employment_status'];
  const records = rows_(sheet, includeProfileStatus ? HEADERS.length : 15).filter(row => row[0]).map(row => {
    const employee = Object.fromEntries(columns.map(key => [key, row[HEADERS.indexOf(key)]]));
    if (includeProfileStatus) {
      employee.employment_state = row[HEADERS.indexOf('employment_state')] || '';
      employee.profile_incomplete = COMPLETENESS_FIELDS.some(key => !String(row[HEADERS.indexOf(key)] ?? '').trim());
    }
    return employee;
  });
  return includeProfileStatus ? { supportsJobDetails: true, records } : records;
}

function object_(row) {
  return Object.fromEntries(HEADERS.map((header, index) => [header, row[index]]));
}

function findEmployee_(sheet, key) {
  if (!KEY_PATTERN.test(key || '')) fail_('invalid', 'Invalid employee record.');
  const lastRow = sheet.getLastRow();
  const match = lastRow > 1 && sheet.getRange(2, 1, lastRow - 1, 1).createTextFinder(key)
    .matchEntireCell(true).matchCase(true).findNext();
  if (!match) fail_('missing', 'This employee record could not be found.');
  return object_(sheet.getRange(match.getRow(), 1, 1, HEADERS.length).getValues()[0]);
}

function publicRecord_(record) {
  return { record_key: record.record_key, revision: record.revision, has_photo: Boolean(record.photo_file_id),
    ...Object.fromEntries(PROFILE_FIELDS.map(key => [key, profileValue_(record[key])])) };
}

function profileValue_(value) {
  return value instanceof Date ? Utilities.formatDate(value, 'Asia/Manila', 'yyyy-MM-dd') : (value ?? '');
}

function saveEmployee_(sheet, data, actor) {
  const { key, requestId, revision, photo } = data;
  if (!KEY_PATTERN.test(requestId || '') || (key && !KEY_PATTERN.test(key))) fail_('invalid', 'Invalid save request.');
  const form = validateForm_(data.form);
  const image = photo ? validatePhoto_(photo) : null;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(12000)) fail_('busy', 'Another save is in progress. Please try again.');
  try {
    const rows = rows_(sheet, HEADERS.length).map(object_);
    const recordKey = key || requestId;
    const index = rows.findIndex(row => row.record_key === recordKey);
    const current = rows[index];
    if (current && (current.last_request_id === requestId || !key)) {
      return publicRecord_(current);
    }
    if (key && !current) fail_('missing', 'This employee record could not be found.');
    if (current && current.revision !== revision) {
      fail_('conflict', 'This record changed. Reopen it before making any further edits.');
    }
    if (current) {
      for (const field of JOB_FIELDS) {
        if (!Object.prototype.hasOwnProperty.call(data.form, field)) form[field] = profileValue_(current[field]);
      }
    }
    const taken = new Set(rows.filter(row => row.record_key !== recordKey)
      .map(row => String(row.employee_id).toUpperCase()));
    let sequence = current?.issued_sequence || 0;
    if (form.employee_id && taken.has(form.employee_id)) fail_('conflict', 'That employee ID is already in use.');
    if (!form.employee_id) {
      if (current) fail_('invalid', 'Enter an employee ID.');
      sequence = rows.reduce((max, row) => Math.max(max, Number(row.issued_sequence) || 0), 0);
      do {
        sequence++;
        form.employee_id = 'MCGMR-' + String(sequence).padStart(4, '0');
      } while (taken.has(form.employee_id));
    }
    const now = new Date().toISOString();
    const photoId = image ? storePhoto_(image, recordKey) : (current?.photo_file_id || '');
    const record = { record_key: recordKey, ...form, photo_file_id: photoId, created_at: current?.created_at || now,
      created_by: current?.created_by || actor, updated_at: now, updated_by: actor,
      revision: (current?.revision || 0) + 1, last_request_id: requestId, issued_sequence: sequence };
    const values = HEADERS.map(key => {
      const value = record[key];
      return { userEnteredValue: typeof value === 'number' ? { numberValue: value } : { stringValue: value } };
    });
    const sheetId = sheet.getSheetId();
    const operation = current
      ? { updateCells: { start: { sheetId, rowIndex: index + 1, columnIndex: 0 }, rows: [{ values }], fields: 'userEnteredValue' } }
      : { appendCells: { sheetId, rows: [{ values }], fields: 'userEnteredValue' } };
    Sheets.Spreadsheets.batchUpdate({ requests: [operation] }, sheet.getParent().getId());
    return publicRecord_(record);
  } finally {
    lock.releaseLock();
  }
}

function validateForm_(form) {
  if (!form || typeof form !== 'object') fail_('invalid', 'Employee details are required.');
  const result = {};
  for (const key of PROFILE_FIELDS) {
    const label = ({ sss: 'SSS', pag_ibig: 'Pag-IBIG', philhealth: 'PhilHealth', tin: 'TIN' })[key] || key.replace(/_/g, ' ');
    const value = typeof form[key] === 'string' ? form[key].trim() : '';
    if (!value && ['last_name', 'first_name'].includes(key)) fail_('invalid', `Enter ${label}.`);
    const maxLength = EMAIL_FIELDS.includes(key) ? 254 : (key === 'street' ? 240 : 120);
    if (value.length > maxLength || /[\x00-\x1f]/.test(value)) fail_('invalid', `Check ${label}.`);
    result[key] = value;
  }
  result.employee_id = result.employee_id.toUpperCase();
  if (result.employee_id && !/^[A-Z0-9][A-Z0-9_-]{0,39}$/.test(result.employee_id)) {
    fail_('invalid', 'Employee ID can use up to 40 letters, numbers, hyphens, and underscores.');
  }
  const today = Utilities.formatDate(new Date(), 'Asia/Manila', 'yyyy-MM-dd');
  if (result.birthdate && (!validDate_(result.birthdate) || result.birthdate > today)) {
    fail_('invalid', 'Enter a valid birthdate.');
  }
  if (result.date_hired && !validDate_(result.date_hired)) fail_('invalid', 'Enter a valid date hired.');
  if ((result.department && !DEPARTMENTS.includes(result.department)) ||
      (result.employment_status && !STATUSES.includes(result.employment_status)) ||
      (result.employment_state && !EMPLOYMENT_STATES.includes(result.employment_state)) ||
      (result.sex && !SEX_OPTIONS.includes(result.sex))) fail_('invalid', 'Choose valid options for sex, department, employment type, and employment status.');
  for (const key of ['contact_number', 'emergency_contact_number', 'sss', 'pag_ibig', 'philhealth', 'tin']) {
    if (result[key] && (!/^[+\d][\d() .-]{4,29}$/.test(result[key]) || result[key].replace(/\D/g, '').length < 5)) {
      fail_('invalid', `Check ${key.replace(/_/g, ' ')}. Use digits and standard separators.`);
    }
  }
  for (const key of EMAIL_FIELDS) {
    if (result[key] && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result[key])) {
      fail_('invalid', `Enter a valid ${key.replace(/_/g, ' ')}.`);
    }
  }
  if (result.monthly_pay_rate) {
    if (!/^\d{1,10}(\.\d{1,2})?$/.test(result.monthly_pay_rate) || Number(result.monthly_pay_rate) <= 0) {
      fail_('invalid', 'Enter a positive monthly pay rate with up to two decimal places.');
    }
    result.monthly_pay_rate = Number(result.monthly_pay_rate);
  }
  return result;
}

function validDate_(value) {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validatePhoto_(photo) {
  if (typeof photo.base64 !== 'string' || photo.base64.length > 4 * Math.ceil(PHOTO_LIMIT / 3) ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(photo.base64)) fail_('invalid', 'Upload a JPEG or PNG up to 1.5 MB.');
  const bytes = Utilities.base64Decode(photo.base64);
  const start = bytes.slice(0, 8).map(byte => byte & 255).join(',');
  const isPng = photo.type === 'image/png' && start === '137,80,78,71,13,10,26,10';
  const isJpeg = photo.type === 'image/jpeg' && start.startsWith('255,216,255,');
  if (bytes.length < 20 || bytes.length > PHOTO_LIMIT || (!isPng && !isJpeg)) {
    fail_('invalid', 'Upload a valid JPEG or PNG up to 1.5 MB.');
  }
  return { bytes, type: photo.type, extension: isPng ? 'png' : 'jpg' };
}

function photoFolder_() {
  const folder = DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('PHOTO_FOLDER_ID'));
  if (folder.getSharingAccess() !== DriveApp.Access.PRIVATE || folder.getEditors().length || folder.getViewers().length) {
    fail_('backend', 'The employee photo folder must be restricted to the deployment owner.');
  }
  return folder;
}

function storePhoto_(image, key) {
  const filename = `${key}-${Utilities.getUuid()}.${image.extension}`;
  return photoFolder_().createFile(Utilities.newBlob(image.bytes, image.type, filename)).getId();
}

function readPhoto_(record) {
  if (!record.photo_file_id) fail_('missing', 'This record has no photo.');
  const folder = photoFolder_();
  const file = DriveApp.getFileById(record.photo_file_id);
  const parents = file.getParents();
  let inFolder = false;
  while (parents.hasNext()) if (parents.next().getId() === folder.getId()) inFolder = true;
  if (!inFolder || file.getSharingAccess() !== DriveApp.Access.PRIVATE || file.getEditors().length || file.getViewers().length ||
      file.isTrashed() || file.getSize() > PHOTO_LIMIT || !['image/jpeg', 'image/png'].includes(file.getMimeType())) {
    fail_('missing', 'The employee photo is unavailable.');
  }
  return { type: file.getMimeType(), base64: Utilities.base64Encode(file.getBlob().getBytes()) };
}

function verifySetup() {
  const properties = PropertiesService.getScriptProperties();
  if ((properties.getProperty('APPS_SCRIPT_SECRET') || '').length < 43) throw new Error('Set the Apps Script secret first.');
  if (!PIN_PATTERN.test(properties.getProperty('HR_PIN') || '')) throw new Error('Set a 6–12 digit HR_PIN in Script Properties.');
  const sheet = employeeSheet_();
  photoFolder_();
  Sheets.Spreadsheets.get(sheet.getParent().getId(), { fields: 'spreadsheetId' });
  return 'Employee database and private photo folder are reachable.';
}

function fail_(code, message) {
  const error = new Error(message);
  error.hrCode = code;
  throw error;
}

function reply_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

const ATTENDANCE_TAB = 'Attendance Logs';
const ATTENDANCE_HEADERS = ['employee_id', 'employee_name', 'clock_in', 'clock_out',
  'elapsed_seconds', 'record_key', 'clock_in_request', 'clock_out_request'];

function attendanceLog_(book) {
  const log = book.getSheetByName(ATTENDANCE_TAB);
  if (!log || log.getRange(1, 1, 1, ATTENDANCE_HEADERS.length).getValues()[0]
      .some((name, index) => name !== ATTENDANCE_HEADERS[index])) {
    fail_('backend', 'Ask HR to check the Attendance Logs tab and its headers.');
  }
  return log;
}

function handleAttendance_(request) {
  const bookId = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  const book = SpreadsheetApp.openById(bookId);
  const log = attendanceLog_(book);
  if (request.action === 'attendanceList') {
    const range = Sheets.Spreadsheets.Values.get(bookId, "'Attendance Logs'!B2:D",
      { valueRenderOption: 'UNFORMATTED_VALUE' });
    return (range.values || []).filter(([name, start, end]) => name && start && !end)
      .map(([name, start]) => ({ name, clockIn: attendanceInstant_(start) }))
      .sort((a, b) => a.clockIn.localeCompare(b.clockIn));
  }
  if (request.action !== 'attendancePunch') fail_('invalid', 'Unknown attendance request.');
  const { number, requestId } = request.data;
  if (typeof number !== 'string' || !/^\d{1,40}$/.test(number) || !KEY_PATTERN.test(requestId || '')) {
    fail_('invalid', 'Enter the numeric part of your employee ID.');
  }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(12000)) fail_('busy', 'Attendance is busy. Please retry.');
  try {
    const employees = employeeSheet_();
    const digits = attendanceNumber_(number);
    const matches = rows_(employees, 4).map((row, index) => ({ row, sheetRow: index + 2 }))
      .filter(({ row }) => row[0] && attendanceNumber_(row[1]) === digits);
    if (!matches.length) fail_('missing', 'Employee number not found. Check your ID or ask HR.');
    if (matches.length > 1) fail_('conflict', 'More than one ID uses that number. Ask HR to update the IDs.');
    const { row: [key, id, last, first], sheetRow } = matches[0];
    const data = Sheets.Spreadsheets.Values.get(bookId, "'Attendance Logs'!A2:H",
      { valueRenderOption: 'UNFORMATTED_VALUE' }).values || [];
    const prior = data.find(row => row[6] === requestId || row[7] === requestId);
    if (prior) {
      if (prior[5] !== key) fail_('conflict', 'Enter your number again to start a new request.');
      const isIn = prior[6] === requestId;
      return { name: prior[1], direction: isIn ? 'in' : 'out', at: attendanceInstant_(prior[isIn ? 2 : 3]) };
    }

    const openIndex = data.findIndex(row => row[5] === key && row[2] && !row[3]);
    const now = Math.floor(Date.now() / 1000) * 1000;
    // A Sheets date is a count of local days since 1899-12-30. Display clock times in Manila (UTC+8).
    const stamp = (now + 8 * 3600000) / 86400000 + 25569;
    const sheetId = log.getSheetId();
    const name = openIndex < 0 ? first + ' ' + last : data[openIndex][1];
    const textCell = value => ({ userEnteredValue: { stringValue: String(value) } });
    const timeCell = { userEnteredValue: { numberValue: stamp },
      userEnteredFormat: { numberFormat: { type: 'DATE_TIME', pattern: 'yyyy-mm-dd hh:mm:ss' } } };
    let requests;
    if (openIndex < 0) {
      const state = employees.getRange(sheetRow, HEADERS.indexOf('employment_state') + 1).getValue();
      if (state && state !== 'Active') fail_('invalid', 'Clock-in is unavailable for this employee. Please contact HR.');
      const values = [textCell(id), textCell(name), timeCell, {}, {}, textCell(key), textCell(requestId)];
      requests = [{ appendCells: { sheetId, rows: [{ values }], fields: 'userEnteredValue,userEnteredFormat.numberFormat' } }];
    } else {
      const seconds = (now - Date.parse(attendanceInstant_(data[openIndex][2]))) / 1000;
      if (seconds < 0) fail_('conflict', 'The saved clock-in is in the future. Ask HR to check this shift.');
      const start = { sheetId, rowIndex: openIndex + 1, columnIndex: 3 };
      requests = [{ updateCells: { start, rows: [{ values: [timeCell, { userEnteredValue: { numberValue: seconds } }] }],
        fields: 'userEnteredValue,userEnteredFormat.numberFormat' } },
        { updateCells: { start: { ...start, columnIndex: 7 }, rows: [{ values: [textCell(requestId)] }], fields: 'userEnteredValue' } }];
    }
    Sheets.Spreadsheets.batchUpdate({ requests }, bookId);
    return { name, direction: openIndex < 0 ? 'in' : 'out', at: new Date(now).toISOString() };
  } finally { lock.releaseLock(); }
}

function attendanceNumber_(id) {
  const suffix = String(id).match(/\d+$/);
  return suffix ? suffix[0].replace(/^0+(?=\d)/, '') : '';
}

const SHIFT_HEADERS = ['shift_id', 'record_key', 'employee_name', 'start_local', 'end_local', 'duty', 'revision', 'cancelled', 'request_id'];

function shiftRows_(sheet) {
  if (!sheet) return [];
  if (sheet.getRange(1, 1, 1, SHIFT_HEADERS.length).getValues()[0].some((v, i) => v !== SHIFT_HEADERS[i])) {
    fail_('backend', 'Check the headers on the Shifts tab.');
  }
  return rows_(sheet, SHIFT_HEADERS.length).map(row => Object.fromEntries(SHIFT_HEADERS.map((key, i) => [key, row[i]])));
}

function storeHours_() {
  const saved = PropertiesService.getScriptProperties().getProperty('SCHEDULE_STORE_HOURS');
  return saved ? JSON.parse(saved) : { open: '08:00', close: '23:00' };
}

function saveStoreHours_({ open, close }) {
  const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (!time.test(open) || !time.test(close)) fail_('invalid', 'Enter valid opening and closing times.');
  PropertiesService.getScriptProperties().setProperty('SCHEDULE_STORE_HOURS', JSON.stringify({ open, close }));
  return { open, close };
}

function scheduleView_(data, hr) {
  const grid = data.hourly === true;
  const rows = listShifts_(data.from, hr, grid);
  return grid ? { rows, hours: storeHours_(), operationsOnly: true } : rows;
}

function scheduleName_(employee) {
  return String(employee.nickname || '').trim() || String(employee.first_name || '').trim();
}

function listShifts_(from, hr, grid) {
  if (!validDate_(from)) fail_('invalid', 'Choose a valid week.');
  const until = new Date(Date.parse(from + 'T00:00:00Z') + 7 * 86400000).toISOString().slice(0, 10);
  const book = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID'));
  const employees = listEmployees_(employeeSheet_(), false);
  const names = new Map(employees.filter(employee => employee.department === 'Operations')
    .map(employee => [employee.record_key, scheduleName_(employee)]));
  const people = new Map();
  return shiftRows_(book.getSheetByName('Shifts')).filter(row => row.shift_id && !row.cancelled && names.has(row.record_key) &&
    row.start_local < until + 'T00:00' && row.end_local > from + 'T00:00')
    .sort((a, b) => a.start_local.localeCompare(b.start_local) || names.get(a.record_key).localeCompare(names.get(b.record_key)))
    .map(row => {
      const { start_local, end_local, duty, shift_id, record_key, revision } = row;
      const display = { employee_name: names.get(record_key), start_local, end_local, duty };
      if (grid && !hr) {
        if (!people.has(record_key)) people.set(record_key, people.size + 1);
        display.staff_row = people.get(record_key);
      }
      return hr ? { ...display, shift_id, record_key, revision } : display;
    });
}

function writeShift_(employees, action, input) {
  if (!KEY_PATTERN.test(input.shift_id || '') || !KEY_PATTERN.test(input.request_id || '')) fail_('invalid', 'Invalid shift request.');
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(12000)) fail_('busy', 'The schedule is busy. Try again.');
  try {
    const book = employees.getParent();
    let sheet = book.getSheetByName('Shifts');
    const rows = shiftRows_(sheet);
    const i = rows.findIndex(row => row.shift_id === input.shift_id);
    const current = rows[i];
    if (current && current.request_id === input.request_id) return true;
    if (input.revision !== (current ? current.revision : 0) || current?.cancelled) {
      fail_('conflict', 'This shift has changed. Refresh the schedule before editing it.');
    }
    let row;
    if (action === 'scheduleCancel') {
      if (!current) fail_('missing', 'Shift no longer exists.');
      row = { ...current, cancelled: true };
    } else {
      const { record_key, start_local, end_local } = input;
      const duty = typeof input.duty === 'string' ? input.duty.trim() : '';
      for (const stamp of [start_local, end_local]) {
        if (typeof stamp !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(stamp) ||
          !validDate_(stamp.slice(0, 10))) fail_('invalid', 'Enter a valid start and end in Manila time.');
      }
      if (end_local <= start_local || !duty || duty.length > 200) fail_('invalid', 'Enter a duty and an end time after the start.');
      const employee = findEmployee_(employees, record_key);
      if (employee.department !== 'Operations') fail_('invalid', 'Only Operations employees can be assigned to the schedule.');
      row = { shift_id: input.shift_id, record_key, employee_name: scheduleName_(employee),
        start_local, end_local, duty, cancelled: false };
    }
    row.revision = input.revision + 1;
    row.request_id = input.request_id;
    if (!sheet) {
      sheet = book.insertSheet('Shifts');
      sheet.getRange(1, 1, 1, SHIFT_HEADERS.length).setValues([SHIFT_HEADERS]);
      sheet.setFrozenRows(1);
      SpreadsheetApp.flush();
    }
    const values = SHIFT_HEADERS.map(key => row[key]);
    const dest = current ? "'Shifts'!A" + (i + 2) : "'Shifts'!A" + (sheet.getLastRow() + 1);
    Sheets.Spreadsheets.Values.update({ values: [values] }, book.getId(), dest, { valueInputOption: 'RAW' });
    return true;
  } finally { lock.releaseLock(); }
}

function attendanceInstant_(serial) {
  if (typeof serial !== 'number' || !Number.isFinite(serial)) fail_('backend', 'Ask HR to check the saved attendance time.');
  return new Date(Math.round((serial - 25569) * 86400000) - 8 * 3600000).toISOString();
}

function payrollSummary_(employees, { from, to }) {
  if (typeof from !== 'string' || typeof to !== 'string' || !validDate_(from) || !validDate_(to) || from > to) {
    fail_('invalid', 'Enter a valid cutoff start and end date.');
  }
  const dayMs = 86400000;
  // Use Manila midnight for both edges. The selected end date is inclusive.
  const start = Date.parse(from + 'T00:00:00+08:00');
  const end = Date.parse(to + 'T00:00:00+08:00') + dayMs;
  const book = employees.getParent();
  attendanceLog_(book);
  const logs = Sheets.Spreadsheets.Values.get(book.getId(), "'Attendance Logs'!C2:F",
    { valueRenderOption: 'UNFORMATTED_VALUE' }).values || [];
  const entries = new Map();
  for (const [clockIn, clockOut, , key] of logs) {
    if (!key || clockIn === '' || clockIn == null) continue;
    const inMs = Date.parse(attendanceInstant_(clockIn));
    if (inMs >= end) continue;
    const outMs = clockOut == null || clockOut === '' ? null : Date.parse(attendanceInstant_(clockOut));
    if (outMs !== null && (outMs < inMs || (outMs <= start && inMs < start))) continue;
    if (!entries.has(key)) entries.set(key, []);
    entries.get(key).push([inMs, outMs]);
  }

  return rows_(employees, 16).filter(row => row[0]).map(row => {
    const [key, id, lastName, firstName] = row;
    const attendance = payrollDays_(entries.get(key) || [], start, end);
    return { key, id, name: firstName + ' ' + lastName, ...attendance,
      monthly_rate: row[HEADERS.indexOf('monthly_pay_rate')] };
  }).sort((a, b) => b.days - a.days || a.name.localeCompare(b.name));
}

function payrollDays_(punches, start, end) {
  const dayMs = 86400000;
  const daily = {};
  let open = 0;
  let previousEnd = start;
  punches.sort((a, b) => a[0] - b[0]);
  for (const [clockIn, clockOut] of punches) {
    if (clockOut === null) {
      open++;
      if (clockIn < start) continue;
    }
    const from = Math.max(start, clockIn);
    const to = Math.min(end, clockOut ?? clockIn);
    // A clock-out at midnight belongs to the completed day. Keep same-second punches visible.
    const firstDay = Math.floor((from - start) / dayMs);
    const lastDay = Math.max(firstDay, Math.ceil((to - start) / dayMs) - 1);
    for (let index = firstDay; index <= lastDay; index++) {
      const dayStart = start + index * dayMs;
      const day = daily[index] || (daily[index] = { punches: [], workedMs: 0 });
      day.punches.push([clockIn, clockOut]);
      // Preserve every punch for display, counting overlapping time only once.
      day.workedMs += Math.max(0, Math.min(to, dayStart + dayMs) - Math.max(from, dayStart, previousEnd));
    }
    if (clockOut !== null) previousEnd = Math.max(previousEnd, to);
  }
  const worked = Object.values(daily).filter(day => day.workedMs > 0);
  const seconds = Math.floor(worked.reduce((sum, day) => sum + day.workedMs, 0) / 1000);
  return { daily, days: worked.length, seconds, open };
}
