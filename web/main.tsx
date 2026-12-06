import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '../src/renderer/App';
import { PathPickerHost } from '../src/renderer/shell/PathPicker';
import { createMockApi, resetMockData } from './mock-api';
import { createWebApi } from './real-api';
import '../src/renderer/styles.css';

// Two ways to run this page. Served by the local web server it carries a
// token and works on the real vault; served by a plain file server (the
// browser prototype) it runs on in-memory mock data instead.
if (!window.studyCoach) {
  if (window.__ASAKI_TOKEN__) {
    window.studyCoachSurface = 'web';
    window.studyCoach = createWebApi();
  } else {
    window.studyCoachSurface = 'prototype';
    window.studyCoach = createMockApi(undefined, { streamPace: 1 });
    window.studyCoachPrototype = {
      reset: () => {
        resetMockData();
        window.location.reload();
      }
    };
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* The server cannot open a native dialog, so the page picks paths itself. */}
    {window.studyCoachSurface === 'web' ? <PathPickerHost /> : null}
    <App />
  </StrictMode>
);
