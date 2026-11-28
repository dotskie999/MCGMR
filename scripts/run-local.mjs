import { randomBytes } from 'node:crypto';
import { createHrHandler, isAppsScriptUrl } from '../api/hr.js';
import { createAttendanceHandler } from '../api/attendance.js';
import { serveLocal } from './local-server.mjs';

const port = Number(process.argv[2] || 3002);
const { APPS_SCRIPT_URL: scriptUrl, APPS_SCRIPT_SECRET: scriptSecret, SESSION_SECRET: configuredSession } = process.env;
const sessionSecret = configuredSession || randomBytes(32).toString('base64url');

const issues = [];
if (!Number.isInteger(port) || port < 1024 || port > 65535) issues.push('Choose a port between 1024 and 65535.');
if (!isAppsScriptUrl(scriptUrl)) issues.push('Set APPS_SCRIPT_URL to the Apps Script web app URL ending in /exec.');
if (!scriptSecret || scriptSecret.length < 43) issues.push('Set APPS_SCRIPT_SECRET in .env.local to the matching value in Apps Script.');
if (sessionSecret.length < 43 || sessionSecret === scriptSecret) issues.push('Use a separate SESSION_SECRET of at least 43 characters, or leave it blank for local testing.');

if (issues.length) {
  console.error(['Live local mode could not start.', ...issues].join('\n'));
  process.exitCode = 1;
} else {
  const origin = `http://localhost:${port}`;
  serveLocal({
    port,
    handler: createHrHandler({ local: { origin, scriptUrl, scriptSecret, sessionSecret, cookie: 'mcgmr_hr_live_pin' } }),
    attendance: createAttendanceHandler({ local: { origin, scriptUrl, scriptSecret } }),
    banner: '<strong>Live Google Sheets database.</strong> Changes here are saved to the connected employee sheet.',
    description: 'with live Google Sheets'
  });
}
