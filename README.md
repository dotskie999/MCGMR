# MaCaGarMaRod HR

HR staff can create, search, and edit employee records after signing in with the shared HR PIN. Employee details are stored in Google Sheets, and optional photos go into private Google Drive storage.

## 1. Set up Google Apps Script

1. Open your `MCGMR_HR_System` spreadsheet with its owner account. Keep the Sheet restricted and enter employee records through the web app. The `Employees` tab and its row 1 headers are part of the database schema.
2. Create a folder named `MCGMR_HR_Photos` in your My Drive with **General access → Restricted** and only the deployment owner as a member. Copy the folder ID from its URL after `/folders/`.
3. In the Sheet, open **Extensions → Apps Script**. Replace the editor's `Code.gs` with `apps-script/Code.gs` from this project. In **Project Settings**, show the `appsscript.json` manifest file, then replace it with `apps-script/appsscript.json`. If the script uses a standard Google Cloud project, also enable the Sheets API for that project.
4. Run this command twice to create two independent secrets. Put the values in the respective settings below.

   ```sh
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
   ```

5. In Apps Script **Project Settings → Script properties**, add `SPREADSHEET_ID` with the ID between `/d/` and `/edit` in your spreadsheet URL, `PHOTO_FOLDER_ID` with your folder ID, `APPS_SCRIPT_SECRET` with the first generated value, and `HR_PIN` with a private, randomly chosen 6–12 digit PIN. Choose at least eight digits for production. Keep it in Script Properties and share it only with authorized HR staff.
6. From the owner account, run `upgradeEmployeeColumns`. It adds missing email and job columns after the existing columns and preserves employee rows. Run it again when upgrading an existing deployment to enable Date Hired and Employment Status. Then run `verifySetup` to check the Sheet and authorize Sheets and Drive.
7. Choose **Deploy → New deployment → Web app**. For an existing deployment, use **Manage deployments** and select a new version. Select **Execute as Me** and **Who has access → Anyone** so the app server can reach the Apps Script endpoint. Apps Script verifies an HMAC signature before handling each request. Copy the deployment URL ending in `/exec`. If your Workspace admin disables the **Anyone** option, this setup requires an approved owner account or a different backend authentication design.

[Google Apps Script web app guide](https://developers.google.com/apps-script/guides/web) and [advanced services guide](https://developers.google.com/apps-script/guides/services/advanced).

## Run locally with live Google Sheets

After deploying Apps Script, create or edit `.env.local` in the app folder, next to `package.json`. Set `APPS_SCRIPT_URL` to the deployed `/exec` URL and `APPS_SCRIPT_SECRET` to the exact value from Apps Script Script Properties. Keep `HR_PIN` in Apps Script. The local app uses its localhost origin automatically and generates a temporary session secret if `SESSION_SECRET` is blank.

In PowerShell, run the following from the app folder.

```powershell
npm.cmd run local
```

Open [http://localhost:3002](http://localhost:3002) and enter your Apps Script HR PIN. The live banner identifies the app that writes to the connected Google Sheet. Run `npm.cmd run local -- 3003` to choose another port. Stop the local server with Ctrl+C. Vercel is optional for local testing.

## Deploy on Vercel

1. Import the project’s GitHub repository into Vercel. Use the project directory containing `vercel.json` as the root. The framework preset is **Other**. Node.js 24 is specified in `package.json`.
2. In Vercel's Production environment settings, add the following variables and redeploy. Keep the two secrets in the account settings.

   | Variable | Value |
   |---|---|
   | `APP_ORIGIN` | Exact HTTPS production origin, such as `https://your-project.vercel.app` |
   | `SESSION_SECRET` | The second generated secret |
   | `APPS_SCRIPT_URL` | The Apps Script deployment URL ending in `/exec` |
   | `APPS_SCRIPT_SECRET` | The first generated secret, matching the Apps Script property |

3. Sign in with the HR PIN. Test on a copy of the Sheet and a separate private photo folder using fictional records. Verify that a minimal record saves with the next ID and that **Edit** can add both emails and a photo later. Six unsuccessful PIN attempts trigger a temporary shared lockout. To revoke existing HR sessions, rotate `SESSION_SECRET` and redeploy after changing `HR_PIN`.

[Vercel project configuration](https://vercel.com/docs/project-configuration/vercel-json) and [environment variables](https://vercel.com/docs/environment-variables).

## Employee records

### Duty schedules

The weekly schedule shows dates across the top and hourly Manila times down the left. Each date and hour lists the employees and duties scheduled during that hour. HR can use **+** in any cell to assign another duty or click an assignment to edit or cancel it. **Save and add another** keeps the same start and end times for the next employee. Duty defaults to the employee's job title. Admin is green, Rider is red, and Cook is pink.

The schedule shows Operations employees by nickname, or by first name when their nickname is blank. Click an existing assignment and choose **Copy to another date** to keep the same employee, duty and hours on a new date. An overnight copy ends on the following date.

Use **Store hours** in the HR schedule to set daily opening and closing times. Both views use these hours, initially 8 AM to 11 PM. Matching opening and closing times show all 24 hours. Shifts outside store hours also appear. Overnight shifts are split at midnight for display.

Staff can open **Staff schedule** from Attendance or visit `/schedule`. The staff view shows employee names, duties and shift times. Changes require a signed-in HR session. The deployed Apps Script creates the `Shifts` tab in the connected spreadsheet when HR saves the first assignment.

- Every record has a permanent internal key so later modules can reference it even if HR edits the visible employee ID. **Assign ID automatically** uses the next available `MCGMR-` number. Turn it off to enter a manual ID.
- Only employee ID, first name, and last name are required. Use **Edit** in the employee list to add personal email under Contact information, company email under Job information, or any other details later. Phone and government ID values are stored as text to preserve leading zeros. Birthdates use `YYYY-MM-DD`.
- Job information includes the Executives department, a Date Hired calendar, and Employment Status (Active, Resigned, or LOA). Employment Type remains Part Time or Full Time. Date Hired is saved as `YYYY-MM-DD`.
- Filter the employee list by department. An exclamation mark beside **Edit** flags missing profile details. Middle name, nickname, and photo are excluded from the completeness check.
- Photos accept JPEG or PNG up to 1.5 MB. The app reads them through the HR session. Replacing a photo updates the employee's reference. Earlier photos and uploads interrupted before a Sheet write can remain in the private folder for the owner to review.
- The Sheet records when each row was created and last updated. Shared PIN access records new changes under `HR`. Only the application should write employee rows so duplicate and concurrent-edit checks apply to every change.
### Payroll

Open **Payroll** in the HR portal, choose the start and end dates, then calculate attendance. Both dates are inclusive in Manila time. A worked day is a calendar date with completed attendance. Overnight attendance counts on each calendar date where work occurred, and only the portion inside the cutoff contributes to the totals. Missing clock-outs are reported for review.

Select **Prepare payslip** and enter the approved hourly rate, daily rate, or fixed gross pay for the cutoff. Add each deduction with a description and amount, then select **Print payslip**. The payslip shows attendance totals, gross pay, itemized deductions and net pay. Amounts and deductions stay in the current browser page until refresh or closing. Save a copy using the browser's print dialog if you need a record.
