import type { StudyCoachApi } from '../shared/ipc';

declare global {
  interface Window {
    studyCoach?: StudyCoachApi;
    studyCoachPrototype?: { reset(): void };
    /**
     * How the page is hosted: `web` is served by the local web server,
     * `prototype` is the browser mock with in-memory data. Unset inside the
     * Electron window.
     */
    studyCoachSurface?: 'web' | 'prototype';
    /** Session token the local web server writes into the page it serves. */
    __ASAKI_TOKEN__?: string;
  }
}

export {};
