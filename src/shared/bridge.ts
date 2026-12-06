import type { StudyCoachApi, BackupDirectoryStatus, BackupResult, RestoreResult, FocusSnapshotRecord, BrowseDirectoryInput, DirectoryListing } from './ipc';
import type { ButlerStreamEvent } from './butler-stream';
import type { SendMessageResult } from './workspace';
import type { VideoJob, VideoNotesProgress, VideoNotesResult, VideoNotesEstimate } from './video-notes';

export const IPC_CHANNELS = {
  getBootstrap: 'study-coach:bootstrap:get',
  completeWorkspaceOnboarding: 'study-coach:bootstrap:complete-workspace-onboarding',
  getSettings: 'study-coach:settings:get',
  updateSettings: 'study-coach:settings:update',
  setApiKey: 'study-coach:settings:set-api-key',
  listWorkspaces: 'study-coach:workspaces:list',
  createWorkspace: 'study-coach:workspaces:create',
  updateWorkspace: 'study-coach:workspaces:update',
  getWorkspaceSnapshot: 'study-coach:workspaces:snapshot',
  createTask: 'study-coach:workspaces:create-task',
  updateWorkspaceTask: 'study-coach:workspaces:update-task',
  createNote: 'study-coach:workspaces:create-note',
  updateNote: 'study-coach:workspaces:update-note',
  getMemory: 'study-coach:workspaces:memory',
  getReminders: 'study-coach:reminders:list',
  createReminder: 'study-coach:reminders:create',
  updateReminder: 'study-coach:reminders:update',
  submitReview: 'study-coach:review:submit',
  listReviews: 'study-coach:review:list',
  planWorkspace: 'study-coach:planning:plan-workspace',
  listLongPlans: 'study-coach:plans:list',
  getLongPlan: 'study-coach:plans:get',
  createLongPlan: 'study-coach:plans:create',
  setLongPlanItemDone: 'study-coach:plans:set-item-done',
  deleteLongPlan: 'study-coach:plans:delete',
  listPracticeSets: 'study-coach:practice:list-sets',
  getPracticeSet: 'study-coach:practice:get-set',
  createPracticeSet: 'study-coach:practice:create-set',
  submitPracticeAnswer: 'study-coach:practice:submit-answer',
  getPracticeMistakes: 'study-coach:practice:mistakes',
  getPracticeDue: 'study-coach:practice:due',
  listPracticeAttempts: 'study-coach:practice:attempts',
  listMemory: 'study-coach:memory:list',
  synthesizeMemory: 'study-coach:memory:synthesize',
  getMemoryProfile: 'study-coach:memory:profile',
  updateMemory: 'study-coach:memory:update',
  deleteMemory: 'study-coach:memory:delete',
  listKnowledgeTopics: 'study-coach:knowledge:list',
  createKnowledgeTopic: 'study-coach:knowledge:create',
  updateKnowledgeTopic: 'study-coach:knowledge:update',
  deleteKnowledgeTopic: 'study-coach:knowledge:delete',
  getKnowledgeNote: 'study-coach:knowledge:note:get',
  saveKnowledgeNote: 'study-coach:knowledge:note:save',
  getKnowledgeBacklinks: 'study-coach:knowledge:backlinks',
  searchWorkspace: 'study-coach:search:query',
  rebuildSearchIndex: 'study-coach:search:rebuild',
  listConversations: 'study-coach:conversations:list',
  getConversation: 'study-coach:conversations:get',
  createConversation: 'study-coach:conversations:create',
  appendConversationMessage: 'study-coach:conversations:append-message',
  deleteConversation: 'study-coach:conversations:delete',
  renameConversation: 'study-coach:conversations:rename',
  setConversationPinned: 'study-coach:conversations:set-pinned',
  truncateConversationMessages: 'study-coach:conversations:truncate-messages',
  searchConversations: 'study-coach:conversations:search',
  setConversationModel: 'study-coach:conversations:set-model',
  getUsageSummary: 'study-coach:usage:summary',
  clearUsage: 'study-coach:usage:clear',
  send: 'study-coach:butler:send',
  scanLocalClis: 'study-coach:local-cli:scan',
  recalibrateLongPlan: 'study-coach:plans:recalibrate',
  searchAll: 'study-coach:search:all',
  deleteTask: 'study-coach:workspaces:delete-task',
  deleteReminder: 'study-coach:reminders:delete',
  createMemory: 'study-coach:memory:create',
  deleteWorkspace: 'study-coach:workspaces:delete',
  updateLongPlan: 'study-coach:plans:update',
  mergeKnowledgeTopics: 'study-coach:knowledge:merge',
  deleteNote: 'study-coach:workspaces:delete-note',
  updatePracticeSet: 'study-coach:practice:update-set',
  deletePracticeSet: 'study-coach:practice:delete-set',
  reviewPracticeMistake: 'study-coach:practice:review-mistake',
  setPracticeMistakeResolved: 'study-coach:practice:set-mistake-resolved',
  exportMistakeSheet: 'study-coach:practice:export-mistake-sheet',
  // Profile channels are appended so existing channel order stays stable.
  listProfile: 'study-coach:profile:list',
  createProfileEntry: 'study-coach:profile:create',
  updateProfileEntry: 'study-coach:profile:update',
  deleteProfileEntry: 'study-coach:profile:delete',
  // Appended after the profile batch for the same stability reason.
  setConversationPermissions: 'study-coach:conversations:set-permissions',
  // Free recall: appended last so every existing channel keeps its position.
  submitPracticeShortAnswer: 'study-coach:practice:submit-short-answer',
  // Read-only promises; appended last so every existing channel keeps its position.
  listPendingCommitments: 'study-coach:commitments:pending',
  // iter30: act on promises, and read/clear week availability. Appended last
  // for the same stability reason; no second channel constant set.
  listCommitments: 'study-coach:commitments:list',
  resolveCommitmentEntry: 'study-coach:commitments:resolve',
  listWeekAvailability: 'study-coach:week-availability:list',
  clearWeekAvailability: 'study-coach:week-availability:clear',
  // iter33 P2b①: the single focus-snapshot slot (get for the restore prompt,
  // set at state transitions; null clears). Appended last, same reason.
  getFocusSnapshot: 'study-coach:focus-snapshot:get',
  setFocusSnapshot: 'study-coach:focus-snapshot:set',
  // iter34 P0: 错因一行 + 可逆归档. Appended last so every existing channel
  // keeps its position (the bridge round-trip test pins the order).
  setPracticeMistakeCause: 'study-coach:practice:set-mistake-cause',
  archiveResolvedPracticeMistakes: 'study-coach:practice:archive-resolved-mistakes',
  listArchivedPracticeMistakes: 'study-coach:practice:list-archived-mistakes',
  restorePracticeMistake: 'study-coach:practice:restore-mistake',
  // iter34 P2: Anki TSV exports are appended so existing channel order holds.
  exportAnkiSet: 'study-coach:practice:export-anki-set',
  exportAnkiMistakes: 'study-coach:practice:export-anki-mistakes'
} as const;

/** Streaming uses a separate request/event pair so the request map stays stable. */
export const BUTLER_STREAM_CHANNELS = {
  stream: 'study-coach:butler:stream',
  cancel: 'study-coach:butler:cancel-stream',
  event: 'study-coach:butler:stream-event'
} as const;

/** Main-process conversation runs: snapshots for rehydration and targeted cancel. */
export const BUTLER_RUN_CHANNELS = {
  list: 'study-coach:butler-runs:list',
  cancel: 'study-coach:butler-runs:cancel'
} as const;

/** Outbound conversation events (proactive check-ins). */
export const CONVERSATION_EVENT_CHANNELS = {
  changed: 'study-coach:conversations:changed',
  open: 'study-coach:conversations:open'
} as const;

/** Outbound app events (global shortcut, tray). */
export const APP_EVENT_CHANNELS = {
  quickCapture: 'study-coach:app:quick-capture',
  navigate: 'study-coach:app:navigate'
} as const;

/** Renderer-initiated app actions that live outside the handler table. */
export const APP_IPC_CHANNELS = {
  exportBackup: 'study-coach:app:export-backup',
  restoreBackup: 'study-coach:app:restore-backup',
  restartApp: 'study-coach:app:restart',
  pickVideoFiles: 'study-coach:app:pick-video-files',
  pickOutputDirectory: 'study-coach:app:pick-output-directory',
  openPath: 'study-coach:app:open-path',
  // iter31 P1: the auto-backup directory picker. Appended last so every
  // existing channel keeps its position.
  chooseBackupDirectory: 'study-coach:app:choose-backup-directory',
  // item 66 P2-2: the settings card's in-app directory-validity stat.
  statBackupDirectory: 'study-coach:app:stat-backup-directory'
} as const;

/** Video-note generation streams progress on its own event channel. */
export const VIDEO_NOTES_CHANNELS = {
  generate: 'study-coach:video-notes:generate',
  progress: 'study-coach:video-notes:progress',
  enqueue: 'study-coach:video-notes:enqueue',
  estimate: 'study-coach:video-notes:estimate',
  listJobs: 'study-coach:video-notes:list-jobs',
  cancelJob: 'study-coach:video-notes:cancel-job',
  resumeJob: 'study-coach:video-notes:resume-job',
  retryLesson: 'study-coach:video-notes:retry-lesson',
  removeJob: 'study-coach:video-notes:remove-job',
  pickVideoFolder: 'study-coach:video-notes:pick-video-folder',
  jobsChanged: 'study-coach:video-notes:jobs-changed'
} as const;

/**
 * Served only by the local web server: the in-page path picker's directory
 * listing. The Electron preload registers no handler for them (native dialogs
 * answer there), so they stay out of the shared tables above, whose order the
 * bridge round-trip test pins.
 */
export const WEB_IPC_CHANNELS = {
  browse: 'study-coach:web:browse'
} as const;

export type Invoke = (channel: string, ...args: unknown[]) => Promise<unknown>;
export type Subscribe = (channel: string, listener: (payload: unknown) => void) => () => void;
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Builds the exact object exposed on `window.studyCoach`. Preload only supplies
 * `ipcRenderer.invoke`, which keeps this mapping unit-testable without Electron.
 */
export function createStudyCoachBridge(
  invoke: Invoke,
  subscribe?: Subscribe
): StudyCoachApi {
  const call = <T>(channel: string, ...args: unknown[]): Promise<T> =>
    invoke(channel, ...args) as Promise<T>;

  return {
    getBootstrap: () => call(IPC_CHANNELS.getBootstrap),
    completeWorkspaceOnboarding: (input) =>
      call(IPC_CHANNELS.completeWorkspaceOnboarding, input),
    getSettings: () => call(IPC_CHANNELS.getSettings),
    updateSettings: (patch) => call(IPC_CHANNELS.updateSettings, patch),
    setApiKey: (key) => call(IPC_CHANNELS.setApiKey, key),
    scanLocalClis: () => call(IPC_CHANNELS.scanLocalClis),
    listWorkspaces: () => call(IPC_CHANNELS.listWorkspaces),
    createWorkspace: (input) => call(IPC_CHANNELS.createWorkspace, input),
    updateWorkspace: (input) => call(IPC_CHANNELS.updateWorkspace, input),
    getWorkspaceSnapshot: (workspaceId) => call(IPC_CHANNELS.getWorkspaceSnapshot, workspaceId),
    createTask: (input) => call(IPC_CHANNELS.createTask, input),
    updateWorkspaceTask: (input) => call(IPC_CHANNELS.updateWorkspaceTask, input),
    createNote: (input) => call(IPC_CHANNELS.createNote, input),
    updateNote: (input) => call(IPC_CHANNELS.updateNote, input),
    getMemory: (workspaceId) => call(IPC_CHANNELS.getMemory, workspaceId),
    getReminders: () => call(IPC_CHANNELS.getReminders),
    createReminder: (input) => call(IPC_CHANNELS.createReminder, input),
    updateReminder: (input) => call(IPC_CHANNELS.updateReminder, input),
    submitReview: (input) => call(IPC_CHANNELS.submitReview, input),
    listReviews: (input) => call(IPC_CHANNELS.listReviews, input),
    planWorkspace: (input) => call(IPC_CHANNELS.planWorkspace, input),
    listLongPlans: (workspaceId) => call(IPC_CHANNELS.listLongPlans, workspaceId),
    getLongPlan: (planId) => call(IPC_CHANNELS.getLongPlan, planId),
    createLongPlan: (input) => call(IPC_CHANNELS.createLongPlan, input),
    recalibrateLongPlan: (input) => call(IPC_CHANNELS.recalibrateLongPlan, input),
    setLongPlanItemDone: (input) => call(IPC_CHANNELS.setLongPlanItemDone, input),
    deleteLongPlan: (planId) => call(IPC_CHANNELS.deleteLongPlan, planId),
    listPracticeSets: (workspaceId) => call(IPC_CHANNELS.listPracticeSets, workspaceId),
    getPracticeSet: (id) => call(IPC_CHANNELS.getPracticeSet, id),
    createPracticeSet: (input) => call(IPC_CHANNELS.createPracticeSet, input),
    submitPracticeAnswer: (input) => call(IPC_CHANNELS.submitPracticeAnswer, input),
    getPracticeMistakes: (workspaceId) => call(IPC_CHANNELS.getPracticeMistakes, workspaceId),
    getPracticeDue: (input) => call(IPC_CHANNELS.getPracticeDue, input),
    listPracticeAttempts: (workspaceId) => call(IPC_CHANNELS.listPracticeAttempts, workspaceId),
    listMemory: (workspaceId) => call(IPC_CHANNELS.listMemory, workspaceId),
    synthesizeMemory: (input) => call(IPC_CHANNELS.synthesizeMemory, input),
    getMemoryProfile: (workspaceId) => call(IPC_CHANNELS.getMemoryProfile, workspaceId),
    updateMemory: (input) => call(IPC_CHANNELS.updateMemory, input),
    deleteMemory: (input) => call(IPC_CHANNELS.deleteMemory, input),
    listProfile: () => call(IPC_CHANNELS.listProfile),
    createProfileEntry: (input) => call(IPC_CHANNELS.createProfileEntry, input),
    updateProfileEntry: (input) => call(IPC_CHANNELS.updateProfileEntry, input),
    deleteProfileEntry: (input) => call(IPC_CHANNELS.deleteProfileEntry, input),
    listKnowledgeTopics: (workspaceId) =>
      call(IPC_CHANNELS.listKnowledgeTopics, workspaceId),
    createKnowledgeTopic: (input) => call(IPC_CHANNELS.createKnowledgeTopic, input),
    updateKnowledgeTopic: (input) => call(IPC_CHANNELS.updateKnowledgeTopic, input),
    deleteKnowledgeTopic: (id) => call(IPC_CHANNELS.deleteKnowledgeTopic, id),
    getKnowledgeNote: (topicId) => call(IPC_CHANNELS.getKnowledgeNote, topicId),
    saveKnowledgeNote: (input) => call(IPC_CHANNELS.saveKnowledgeNote, input),
    getKnowledgeBacklinks: (topicId) => call(IPC_CHANNELS.getKnowledgeBacklinks, topicId),
    searchWorkspace: (input) => call(IPC_CHANNELS.searchWorkspace, input),
    rebuildSearchIndex: () => call(IPC_CHANNELS.rebuildSearchIndex),
    listConversations: () => call(IPC_CHANNELS.listConversations),
    getConversation: (id) => call(IPC_CHANNELS.getConversation, id),
    createConversation: (input) => call(IPC_CHANNELS.createConversation, input),
    appendConversationMessage: (id, message) =>
      call(IPC_CHANNELS.appendConversationMessage, { conversationId: id, message }),
    deleteConversation: (id) => call(IPC_CHANNELS.deleteConversation, id),
    renameConversation: (id, title) =>
      call(IPC_CHANNELS.renameConversation, { conversationId: id, title }),
    setConversationPinned: (id, pinned) =>
      call(IPC_CHANNELS.setConversationPinned, { conversationId: id, pinned }),
    truncateConversationMessages: (id, keepCount) =>
      call(IPC_CHANNELS.truncateConversationMessages, { conversationId: id, keepCount }),
    searchConversations: (query) => call(IPC_CHANNELS.searchConversations, query),
    setConversationModel: (id, model) =>
      call(IPC_CHANNELS.setConversationModel, { conversationId: id, model }),
    setConversationPermissions: (id, permissions) =>
      call(IPC_CHANNELS.setConversationPermissions, { conversationId: id, permissions }),
    getUsageSummary: (days) => call(IPC_CHANNELS.getUsageSummary, days),
    clearUsage: () => call(IPC_CHANNELS.clearUsage),
    getFocusSnapshot: () => call<FocusSnapshotRecord | null>(IPC_CHANNELS.getFocusSnapshot),
    setFocusSnapshot: (input) => call<void>(IPC_CHANNELS.setFocusSnapshot, input),
    cancelStream: (messageId) => call(BUTLER_STREAM_CHANNELS.cancel, messageId),
    listConversationRuns: () => call(BUTLER_RUN_CHANNELS.list),
    cancelRun: (runId) => call(BUTLER_RUN_CHANNELS.cancel, runId),
    onConversationOpened(listener) {
      if (!subscribe) return () => undefined;
      return subscribe(CONVERSATION_EVENT_CHANNELS.open, (payload) => {
        if (isRecord(payload) && typeof payload['conversationId'] === 'string') {
          listener(payload['conversationId']);
        }
      });
    },
    onConversationChanged(listener) {
      if (!subscribe) return () => undefined;
      return subscribe(CONVERSATION_EVENT_CHANNELS.changed, (payload) => {
        if (isRecord(payload) && typeof payload['conversationId'] === 'string') {
          listener(payload['conversationId']);
        }
      });
    },
    onQuickCapture(listener) {
      if (!subscribe) return () => undefined;
      return subscribe(APP_EVENT_CHANNELS.quickCapture, () => listener());
    },
    onNavigate(listener) {
      if (!subscribe) return () => undefined;
      return subscribe(APP_EVENT_CHANNELS.navigate, (payload) => {
        if (!isRecord(payload)) return;
        const target = payload['target'];
        if (target === 'review' || target === 'settings') listener(target);
      });
    },
    exportBackup: () => call<BackupResult | null>(APP_IPC_CHANNELS.exportBackup),
    restoreBackup: () => call<RestoreResult | null>(APP_IPC_CHANNELS.restoreBackup),
    restartApp: () => call<void>(APP_IPC_CHANNELS.restartApp),
    chooseBackupDirectory: () =>
      call<string | null>(APP_IPC_CHANNELS.chooseBackupDirectory),
    statBackupDirectory: (path) =>
      call<BackupDirectoryStatus>(APP_IPC_CHANNELS.statBackupDirectory, path),
    browseDirectory: (input) =>
      call<DirectoryListing>(WEB_IPC_CHANNELS.browse, input),
    pickVideoFiles: () => call<string[] | null>(APP_IPC_CHANNELS.pickVideoFiles),
    pickVideoFolder: () => call<string | null>(VIDEO_NOTES_CHANNELS.pickVideoFolder),
    pickOutputDirectory: () =>
      call<string | null>(APP_IPC_CHANNELS.pickOutputDirectory),
    openPath: (path) => call<string>(APP_IPC_CHANNELS.openPath, path),
    async generateVideoNotes(input, onProgress) {
      const requestId = createRequestId();
      const unsubscribe = subscribe?.(VIDEO_NOTES_CHANNELS.progress, (payload) => {
        if (!isRecord(payload) || payload['requestId'] !== requestId) return;
        const progress = payload['progress'];
        if (isRecord(progress) && typeof progress['message'] === 'string') {
          onProgress(progress as unknown as VideoNotesProgress);
        }
      });
      try {
        return await call<VideoNotesResult>(VIDEO_NOTES_CHANNELS.generate, {
          requestId,
          input
        });
      } finally {
        unsubscribe?.();
      }
    },
    enqueueVideoNotes: (input) => call<VideoJob>(VIDEO_NOTES_CHANNELS.enqueue, input),
    estimateVideoNotes: (input) =>
      call<VideoNotesEstimate>(VIDEO_NOTES_CHANNELS.estimate, input),
    listVideoJobs: () => call<VideoJob[]>(VIDEO_NOTES_CHANNELS.listJobs),
    cancelVideoJob: (id) => call<VideoJob>(VIDEO_NOTES_CHANNELS.cancelJob, id),
    resumeVideoJob: (id) => call<VideoJob>(VIDEO_NOTES_CHANNELS.resumeJob, id),
    retryVideoLesson: (input) =>
      call<VideoJob>(VIDEO_NOTES_CHANNELS.retryLesson, input),
    removeVideoJob: (id) => call<void>(VIDEO_NOTES_CHANNELS.removeJob, id),
    onVideoJobsChanged(listener) {
      if (!subscribe) return () => undefined;
      return subscribe(VIDEO_NOTES_CHANNELS.jobsChanged, (payload) => {
        if (Array.isArray(payload)) listener(payload as VideoJob[]);
      });
    },
    send: (input) => call(IPC_CHANNELS.send, input),
    searchAll: (input) => call(IPC_CHANNELS.searchAll, input),
    deleteTask: (input) => call(IPC_CHANNELS.deleteTask, input),
    deleteReminder: (input) => call(IPC_CHANNELS.deleteReminder, input),
    createMemory: (input) => call(IPC_CHANNELS.createMemory, input),
    deleteWorkspace: (workspaceId) =>
      call(IPC_CHANNELS.deleteWorkspace, { workspaceId }),
    updateLongPlan: (input) => call(IPC_CHANNELS.updateLongPlan, input),
    mergeKnowledgeTopics: (input) => call(IPC_CHANNELS.mergeKnowledgeTopics, input),
    deleteNote: (input) => call(IPC_CHANNELS.deleteNote, input),
    updatePracticeSet: (input) => call(IPC_CHANNELS.updatePracticeSet, input),
    deletePracticeSet: (input) => call(IPC_CHANNELS.deletePracticeSet, input),
    reviewPracticeMistake: (input) => call(IPC_CHANNELS.reviewPracticeMistake, input),
    setPracticeMistakeResolved: (input) => call(IPC_CHANNELS.setPracticeMistakeResolved, input),
    exportMistakeSheet: (input) => call(IPC_CHANNELS.exportMistakeSheet, input),
    setPracticeMistakeCause: (input) => call(IPC_CHANNELS.setPracticeMistakeCause, input),
    archiveResolvedPracticeMistakes: (input) =>
      call(IPC_CHANNELS.archiveResolvedPracticeMistakes, input),
    listArchivedPracticeMistakes: (workspaceId) =>
      call(IPC_CHANNELS.listArchivedPracticeMistakes, workspaceId),
    restorePracticeMistake: (input) => call(IPC_CHANNELS.restorePracticeMistake, input),
    exportAnkiSet: (input) => call(IPC_CHANNELS.exportAnkiSet, input),
    exportAnkiMistakes: (input) => call(IPC_CHANNELS.exportAnkiMistakes, input),
    submitPracticeShortAnswer: (input) =>
      call(IPC_CHANNELS.submitPracticeShortAnswer, input),
    listPendingCommitments: (input) => call(IPC_CHANNELS.listPendingCommitments, input),
    listCommitments: (input) => call(IPC_CHANNELS.listCommitments, input),
    resolveCommitmentEntry: (input) =>
      call(IPC_CHANNELS.resolveCommitmentEntry, input),
    listWeekAvailability: () => call(IPC_CHANNELS.listWeekAvailability),
    clearWeekAvailability: (input) => call(IPC_CHANNELS.clearWeekAvailability, input),
    async stream(input, onEvent) {
      const requestId = createRequestId();
      const unsubscribe = subscribe?.(BUTLER_STREAM_CHANNELS.event, (payload) => {
        if (!isRecord(payload) || payload['requestId'] !== requestId) return;
        const event = payload['event'];
        if (isRecord(event)) onEvent(event as ButlerStreamEvent);
      });
      try {
        return await call<SendMessageResult>(BUTLER_STREAM_CHANNELS.stream, {
          requestId,
          input
        });
      } finally {
        unsubscribe?.();
      }
    }
  };
}

function createRequestId(): string {
  const maybeCrypto = globalThis.crypto as { randomUUID?: () => string } | undefined;
  return (
    maybeCrypto?.randomUUID?.() ??
    `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  );
}
