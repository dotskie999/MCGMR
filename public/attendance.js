const $ = id => document.getElementById(id);
const zone = 'Asia/Manila';
const dateFormat = new Intl.DateTimeFormat('en-PH', { dateStyle: 'full', timeZone: zone });
const clockFormat = new Intl.DateTimeFormat('en-PH', { timeStyle: 'medium', hour12: true, timeZone: zone });
const timeFormat = new Intl.DateTimeFormat('en-PH', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: zone });
const pending = new Map();
let loading = 0;
let submitting = false;

function updateClock() {
  const now = new Date();
  const clock = $('live-clock');
  clock.dateTime = now.toISOString();
  clock.textContent = clockFormat.format(now);
  const today = dateFormat.format(now);
  if ($('today').textContent !== today) $('today').textContent = today;
}

function showReceipt(message, error = false) {
  $('receipt').textContent = message;
  $('receipt').classList.toggle('error', error);
  $('receipt').hidden = false;
}

async function refresh() {
  const version = ++loading;
  $('refresh').disabled = true;
  try {
    const response = await fetch('/api/attendance', { cache: 'no-store' });
    const result = await response.json();
    if (version !== loading) return;
    if (!response.ok || !Array.isArray(result.data)) throw new Error(result.message || 'Could not load attendance.');
    const items = result.data.map(({ name, clockIn }) => {
      const li = document.createElement('li');
      const label = document.createElement('strong');
      const time = document.createElement('time');
      label.textContent = name;
      time.dateTime = clockIn;
      time.textContent = timeFormat.format(new Date(clockIn));
      li.append(label, time);
      return li;
    });
    $('roster').replaceChildren(...items);
    $('count').hidden = false;
    $('count').textContent = String(items.length);
    $('roster-status').textContent = items.length ? '' : 'No employees are clocked in.';
    $('roster-status').hidden = !!items.length;
  } catch (error) {
    if (version !== loading) return;
    $('roster').replaceChildren();
    $('count').hidden = true;
    $('roster-status').hidden = false;
    $('roster-status').textContent = error.message || 'Could not load attendance. Refresh to retry.';
  } finally {
    if (version === loading) $('refresh').disabled = false;
  }
}

// Keep an unconfirmed submission across refreshes so a network retry cannot reverse a punch.
function pendingRequest(key) {
  let id = pending.get(key);
  try { id ||= sessionStorage.getItem(key); } catch {}
  id ||= crypto.randomUUID();
  pending.set(key, id);
  try { sessionStorage.setItem(key, id); } catch {}
  return id;
}

function clearPending(key) {
  pending.delete(key);
  try { sessionStorage.removeItem(key); } catch {}
}

$('punch-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (submitting) return;
  const number = $('number').value.trim().replace(/^0+(?=\d)/, '');
  if (!/^\d{1,40}$/.test(number)) return showReceipt('Enter the digits from your employee ID.', true);
  const key = 'mcgmr.attendance.' + number;
  submitting = true;
  $('number').readOnly = true;
  $('punch').disabled = true;
  $('punch').textContent = 'Recording…';
  try {
    const response = await fetch('/api/attendance', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ number, requestId: pendingRequest(key) }) });
    const result = await response.json();
    if (!response.ok || !result.ok) {
      if (response.status < 500) clearPending(key);
      showReceipt(result.message || 'Please retry with the same employee number.', true);
      return;
    }
    const { name, direction, at } = result.data;
    showReceipt(name + ' clocked ' + direction + ' at ' + timeFormat.format(new Date(at)) + '.');
    clearPending(key);
    $('number').value = '';
    void refresh();
  } catch {
    showReceipt('Could not confirm your entry. Submit the same number again to check it.', true);
  } finally {
    submitting = false;
    $('number').readOnly = false;
    $('punch').disabled = false;
    $('punch').textContent = 'Record attendance';
    $('number').focus();
  }
});

$('refresh').addEventListener('click', refresh);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    updateClock();
    void refresh();
  }
});
updateClock();
setInterval(updateClock, 1000);
setInterval(() => { if (!document.hidden && !$('refresh').disabled) void refresh(); }, 60000);
void refresh();
