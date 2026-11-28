import { appsScript, BACKEND_STATUS, config, failure, success } from './hr.js';

export function createAttendanceHandler({ script = appsScript, local } = {}) {
  return { async fetch(request) {
    let settings;
    try { settings = local || config(); }
    catch { return failure('Attendance is awaiting server configuration.', 503); }

    let action = 'attendanceList';
    let data = {};
    const params = new URL(request.url).searchParams;
    if (request.method === 'GET' && params.get('view') === 'schedule') {
      action = 'scheduleList';
      data = { from: params.get('from'), hourly: params.get('hourly') === '1' };
    }
    if (request.method === 'POST') {
      if (request.headers.get('origin') !== settings.origin ||
          !/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) {
        return failure('Request origin or content type was rejected.', 403);
      }
      if (Number(request.headers.get('content-length')) > 512) return failure('Invalid entry.', 413);
      try {
        const raw = await request.text();
        if (raw.length > 512) return failure('Invalid entry.', 413);
        const { number, requestId } = JSON.parse(raw);
        if (typeof number !== 'string' || !/^\d{1,40}$/.test(number) ||
            typeof requestId !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(requestId)) {
          return failure('Enter the numeric part of your employee ID.', 400);
        }
        data = { number, requestId };
        action = 'attendancePunch';
      } catch { return failure('Invalid attendance entry.', 400); }
    } else if (request.method !== 'GET') return failure('Method unavailable.', 405);

    try {
      const result = await script(action, data, settings, 'Attendance');
      if (result.ok) return success(result.data);
      if (action === 'scheduleList' && result.code === 'invalid' && result.message === 'Unknown attendance request.') {
        return failure('HR needs to activate the scheduling update in Apps Script.', 503);
      }
      if (result.code === 'forbidden') {
        return failure('Attendance could not connect. Ask HR to check the Apps Script deployment.', 502);
      }
      return failure(result.message, BACKEND_STATUS[result.code] || 502);
    } catch { return failure('Attendance is unavailable. Please retry.', 502); }
  } };
}

export default createAttendanceHandler();
