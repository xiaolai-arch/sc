// A bare Chromium window for the web-mode e2e suite. Playwright drives it the
// way it would drive a tab in the user's browser: the app under test is the
// local web server, which runs in another process without any window.
const { app, BrowserWindow } = require('electron');

const userData = process.env.STUDY_COACH_USER_DATA_DIR;
if (userData) app.setPath('userData', userData);

app.whenReady().then(async () => {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    show: false,
    // A window that never shows must still paint, or screenshots come back empty.
    webPreferences: { paintWhenInitiallyHidden: true }
  });
  await window.loadURL(process.env.ASAKI_E2E_PAGE_URL);
});
