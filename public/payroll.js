const $ = id => document.getElementById(id);
const isoDate = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone: 'Asia/Manila' });
const dates = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'UTC' });
const punchTime = new Intl.DateTimeFormat('en-PH', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Manila' });
const dayMs = 86400000;
const columnsPerPage = 31;
const peso = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' });
const basisLabels = { hourly: 'Hourly rate', daily: 'Daily rate', fixed: 'Fixed gross for cutoff' };
const drafts = new Map();
let cutoff;
let selected;
let draft;

function status(message = '', error = false) {
  $('status').textContent = message;
  $('status').hidden = !message;
  $('status').classList.toggle('error', error);
}

async function api(action, data) {
  const response = await fetch('/api/hr', action ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, data })
  } : { cache: 'no-store' });
  if (response.status === 401) {
    $('payroll').hidden = true;
    location.replace('/hr?next=payroll');
    throw new Error('Sign in to continue.');
  }
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.message || 'Payroll could not load. Please retry.');
  return result.data;
}

function duration(seconds) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const remainder = seconds % 60;
  return hours + 'h ' + minutes + 'm' + (remainder ? ' ' + remainder + 's' : '');
}

function cents(value) {
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(value)) return null;
  const [whole, fractional = ''] = value.split('.');
  return BigInt(whole || '0') * 100n + BigInt(fractional.padEnd(2, '0'));
}

function formatCents(amount) {
  const absolute = amount < 0n ? -amount : amount;
  const fractional = String(absolute % 100n).padStart(2, '0');
  const whole = amount < 0n && absolute < 100n ? -0 : amount / 100n;
  return peso.formatToParts(whole)
    .map(part => part.type === 'fraction' ? fractional : part.value).join('');
}

function totals(employee, entry) {
  const rate = cents(entry.rate);
  if (rate == null || !Object.hasOwn(basisLabels, entry.basis)) return null;
  const gross = entry.basis === 'hourly' ? (rate * BigInt(employee.seconds) + 1800n) / 3600n :
    entry.basis === 'daily' ? rate * BigInt(employee.days) : rate;
  let deducted = 0n;
  for (const line of entry.lines) {
    const amount = cents(line.amount);
    if (!line.label.trim() || amount == null) return null;
    deducted += amount;
  }
  return { rate, gross, deducted, net: gross - deducted };
}

function updateTotals() {
  const pay = totals(selected, draft);
  $('gross').textContent = pay ? formatCents(pay.gross) : '—';
  $('deducted').textContent = pay ? formatCents(pay.deducted) : '—';
  $('net').textContent = pay ? formatCents(pay.net) : '—';
  $('negative-net').hidden = !pay || pay.net >= 0n;
  $('print-payslip').disabled = !pay;
  return pay;
}

function deductionInput(line, labelText, field) {
  const label = document.createElement('label');
  label.textContent = labelText;
  const input = document.createElement('input');
  input.required = true;
  input.value = line[field];
  if (field === 'amount') {
    input.type = 'number';
    input.min = '0';
    input.step = '0.01';
  } else input.maxLength = 100;
  input.oninput = () => { line[field] = input.value; updateTotals(); };
  label.append(input);
  return label;
}

function deductionRow(line) {
  const row = document.createElement('div');
  row.className = 'payroll-deduction';
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'text-button';
  remove.textContent = 'Remove';
  remove.onclick = () => {
    draft.lines.splice(draft.lines.indexOf(line), 1);
    row.remove();
    updateTotals();
    $('add-deduction').focus();
  };
  row.append(deductionInput(line, 'Description', 'label'), deductionInput(line, 'Amount (PHP)', 'amount'), remove);
  return row;
}

function missingMessage(employee) {
  return employee.open ? employee.open + (employee.open === 1 ?
    ' missing clock-out was excluded from worked time.' : ' missing clock-outs were excluded from worked time.') : '';
}

function edit(employee) {
  selected = employee;
  const key = cutoff.from + '/' + cutoff.to + '/' + employee.key;
  if (!drafts.has(key)) drafts.set(key, { basis: '', rate: '', lines: [] });
  draft = drafts.get(key);
  $('basis').value = draft.basis;
  $('rate').value = draft.rate;
  $('editor-title').textContent = 'Payslip for ' + employee.name;
  $('monthly').textContent = typeof employee.monthly_rate === 'number' ?
    'Monthly rate on file for reference ' + peso.format(employee.monthly_rate) : '';
  $('monthly').hidden = !$('monthly').textContent;
  $('open-note').textContent = missingMessage(employee);
  $('open-note').hidden = !employee.open;
  $('deductions').replaceChildren(...draft.lines.map(deductionRow));
  $('editor').hidden = false;
  $('editor-title').focus();
  updateTotals();
}

function renderEmployees(employees) {
  const rows = employees.map(employee => {
    const row = document.createElement('tr');
    for (const value of [employee.name + ' · ' + employee.id, employee.days, duration(employee.seconds), employee.open]) {
      row.insertCell().textContent = value;
    }
    const button = document.createElement('button');
    button.className = 'secondary';
    button.textContent = 'Prepare payslip';
    button.setAttribute('aria-label', 'Prepare payslip for ' + employee.name + ' · ' + employee.id);
    button.onclick = () => edit(employee);
    row.insertCell().append(button);
    return row;
  });
  if (!rows.length) {
    const row = document.createElement('tr');
    const cell = row.insertCell();
    cell.colSpan = 5;
    cell.textContent = 'No employee records found.';
    rows.push(row);
  }
  $('employees').replaceChildren(...rows);
}

function rangeLabel(range) {
  return dates.format(new Date(range.from)) + ' – ' + dates.format(new Date(range.to));
}

function punchLabel(time, date) {
  const localDate = isoDate.format(time);
  const clock = punchTime.format(time);
  return localDate === date ? clock : dates.format(new Date(localDate)) + ', ' + clock;
}

function dateColumns(range, offset = 0, limit = Infinity) {
  const start = Date.parse(range.from);
  const count = (Date.parse(range.to) - start) / dayMs + 1;
  return Array.from({ length: Math.min(limit, count - offset) }, (_, i) => {
    const index = i + offset;
    const date = new Date(start + index * dayMs);
    return { index, date: date.toISOString().slice(0, 10), label: dates.format(date) };
  });
}

function attendanceLines(day, date) {
  if (!day) return ['—'];
  const lines = day.punches.map(([clockIn, clockOut]) => punchLabel(clockIn, date) + ' – ' +
    (clockOut === null ? 'Missing clock-out' : punchLabel(clockOut, date)));
  lines.push(duration(Math.floor(day.workedMs / 1000)) + ' worked');
  return lines;
}

function staffTotals(employees) {
  const totals = { days: 0, seconds: 0, dailyMs: {} };
  for (const employee of employees) {
    totals.days += employee.days;
    totals.seconds += employee.seconds;
    for (const [index, day] of Object.entries(employee.daily)) {
      totals.dailyMs[index] = (totals.dailyMs[index] || 0) + day.workedMs;
    }
  }
  return totals;
}

async function downloadAttendance(employees, range, totals) {
  // Excel supports 16,384 columns. Reserve four for staff, ID and cutoff totals.
  if ((Date.parse(range.to) - Date.parse(range.from)) / dayMs + 1 > 16380) {
    return status('This cutoff exceeds the Excel column limit. Choose a shorter date range.', true);
  }
  const button = $('download-attendance');
  button.disabled = true;
  try {
    await import('/vendor/write-excel-file-4.1.18.min.js');
    const columns = dateColumns(range);
    const band = { fontWeight: 'bold', backgroundColor: '#E4EFE9' };
    const header = value => ({ value, fontWeight: 'bold', backgroundColor: '#225445', textColor: '#FFFFFF', height: 22 });
    const hours = seconds => ({ value: seconds / 86400, format: '[h]:mm:ss', ...band });
    const data = [
      [{ value: 'MaCaGarMaRod · HR attendance', fontSize: 15, fontWeight: 'bold', columnSpan: 3, height: 26 }],
      [{ value: rangeLabel(range) + ' · Manila time', columnSpan: 3, height: 20 }],
      ['Staff', 'Employee ID', ...columns.map(col => col.label), 'Total days', 'Total hours'].map(header)
    ];
    for (const employee of employees) {
      const row = [{ value: employee.name, type: String }, { value: employee.id, type: String }];
      let maxLines = 1;
      for (const { index, date } of columns) {
        const lines = attendanceLines(employee.daily[index], date);
        maxLines = Math.max(maxLines, lines.length);
        row.push({ value: lines.join('\n'), wrap: true, alignVertical: 'top' });
      }
      row[0].height = Math.min(409, 16 * maxLines + 6);
      row.push({ value: employee.days, ...band }, hours(employee.seconds));
      data.push(row);
    }
    data.push([{ value: 'All staff', ...band }, null,
      ...columns.map(({ index }) => hours(Math.floor((totals.dailyMs[index] || 0) / 1000))),
      { value: totals.days, ...band }, hours(totals.seconds)]);
    const widths = [25, 19, ...columns.map(() => 40), 15, 17];
    const workbook = window.writeXlsxFile(data, { sheet: 'Attendance', columns: widths.map(width => ({ width })),
      stickyRowsCount: 3, stickyColumnsCount: 2, orientation: 'landscape' });
    await workbook.toFile('MCGMR-Attendance_' + range.from + '_to_' + range.to + '.xlsx');
  } catch {
    status('The Excel download could not finish. Please try again.', true);
  } finally { button.disabled = false; }
}

function dailyGrid(employees, range, offset = 0) {
  const available = employees.length > 0 && employees.every(employee => employee.daily);
  $('daily-scroll').hidden = !available;
  $('download-attendance').hidden = !available;
  $('daily-navigation').hidden = true;
  if (!available) {
    $('daily-note').textContent = employees.length
      ? 'Deploy the updated Code.gs to show daily clock-ins and clock-outs.'
      : 'No employee records found.';
    return;
  }
  $('daily-note').textContent = 'Times follow Manila time. Totals cover the full cutoff. A dash means no attendance record.';
  const totals = staffTotals(employees);
  $('download-attendance').onclick = () => downloadAttendance(employees, range, totals);
  const start = Date.parse(range.from);
  const count = (Date.parse(range.to) - start) / dayMs + 1;
  const columns = dateColumns(range, offset, columnsPerPage);
  const header = document.createElement('tr');
  function heading(row, value, scope) {
    const cell = document.createElement('th');
    cell.scope = scope;
    cell.textContent = value;
    row.append(cell);
    return cell;
  }
  heading(header, 'Staff', 'col');
  for (const { label } of columns) heading(header, label, 'col');
  heading(header, 'Total days', 'col');
  heading(header, 'Total hours', 'col');
  function appendTotals(row, days, seconds) {
    for (const value of [days, duration(seconds)]) {
      const cell = row.insertCell();
      cell.className = 'cutoff-total';
      cell.textContent = value;
    }
  }
  $('daily-head').replaceChildren(header);
  const rows = employees.map(employee => {
    const row = document.createElement('tr');
    const name = heading(row, employee.name, 'row');
    const id = document.createElement('small');
    id.textContent = employee.id;
    name.append(id);
    for (const { index, date } of columns) {
      const cell = row.insertCell();
      const day = employee.daily[index];
      const lines = attendanceLines(day, date);
      lines.forEach((value, i) => {
        const line = document.createElement(day && i === lines.length - 1 ? 'strong' : 'div');
        line.textContent = value;
        cell.append(line);
      });
    }
    appendTotals(row, employee.days, employee.seconds);
    return row;
  });
  $('daily-body').replaceChildren(...rows);
  const footer = document.createElement('tr');
  heading(footer, 'All staff', 'row');
  for (const { index } of columns) {
    footer.insertCell().textContent = duration(Math.floor((totals.dailyMs[index] || 0) / 1000));
  }
  appendTotals(footer, totals.days, totals.seconds);
  $('daily-foot').replaceChildren(footer);
  $('daily-scroll').scrollLeft = 0;
  if (count > columnsPerPage) {
    $('daily-navigation').hidden = false;
    $('daily-range').textContent = rangeLabel({ from: columns[0].date, to: columns.at(-1).date });
    $('earlier-dates').disabled = offset === 0;
    $('later-dates').disabled = offset + columns.length >= count;
    $('earlier-dates').onclick = () => dailyGrid(employees, range, offset - columnsPerPage);
    $('later-dates').onclick = () => dailyGrid(employees, range, offset + columnsPerPage);
  }
}

function printList(id, pairs) {
  $(id).replaceChildren(...pairs.flatMap(([label, value]) => {
    const term = document.createElement('dt');
    const description = document.createElement('dd');
    term.textContent = label;
    description.textContent = value;
    return [term, description];
  }));
}

$('cutoff').onsubmit = async event => {
  event.preventDefault();
  const range = { from: $('from').value, to: $('to').value };
  if (range.from > range.to) return status('Choose an end date on or after the cutoff start.', true);
  $('editor').hidden = $('results').hidden = true;
  $('calculate').disabled = true;
  status('Calculating attendance…');
  try {
    const employees = await api('payrollSummary', range);
    cutoff = range;
    renderEmployees(employees);
    dailyGrid(employees, range);
    $('range').textContent = rangeLabel(cutoff) + ' · Manila time';
    $('results').hidden = false;
    status();
  } catch (error) { status(error.message, true); }
  finally { $('calculate').disabled = false; }
};

$('basis').onchange = () => { draft.basis = $('basis').value; updateTotals(); };
$('rate').oninput = () => { draft.rate = $('rate').value; updateTotals(); };
$('add-deduction').onclick = () => {
  const line = { label: '', amount: '' };
  draft.lines.push(line);
  const row = deductionRow(line);
  $('deductions').append(row);
  row.querySelector('input').focus();
  updateTotals();
};

$('pay-form').onsubmit = event => {
  event.preventDefault();
  const pay = updateTotals();
  if (!pay) return;
  printList('print-details', [['Employee', selected.name], ['Employee ID', selected.id],
    ['Pay cutoff', rangeLabel(cutoff)], ['Days worked', selected.days], ['Time worked', duration(selected.seconds)],
    [basisLabels[draft.basis], formatCents(pay.rate)]]);
  printList('print-deductions', draft.lines.length ? draft.lines.map(line => [line.label, formatCents(cents(line.amount))]) :
    [['None', formatCents(0n)]]);
  printList('print-totals', [['Gross pay', formatCents(pay.gross)], ['Total deductions', formatCents(pay.deducted)], ['Net pay', formatCents(pay.net)]]);
  $('print-note').textContent = missingMessage(selected);
  document.body.classList.add('printing-payroll');
  window.print();
};
window.addEventListener('afterprint', () => document.body.classList.remove('printing-payroll'));

$('logout').onclick = async () => {
  try { await api('logout'); location.replace('/hr'); }
  catch (error) { status(error.message, true); }
};

api().then(({ authenticated }) => {
  if (!authenticated) return location.replace('/hr?next=payroll');
  const today = isoDate.format(new Date());
  $('from').value = today.slice(0, 8) + (Number(today.slice(8)) < 16 ? '01' : '16');
  $('to').value = today;
  $('payroll').hidden = $('logout').hidden = false;
  status();
}).catch(error => status(error.message, true));
