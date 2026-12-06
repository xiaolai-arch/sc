import type {
  Conversation,
  ConversationMessage,
  ConversationSummary,
  CreateConversationInput
} from './conversations';
import type { ConversationRunSnapshot } from './butler-run';
import type { AgentPermissions } from './attachments';
import type { KnowledgeApi } from './knowledge';
import type {
  CreateMemoryInput,
  DeleteMemoryInput,
  LearnerProfile,
  MemoryRecord,
  MemorySynthesisResult,
  SynthesizeMemoryInput,
  UpdateMemoryInput
} from './memory';
import type {
  ArchiveResolvedMistakesInput,
  ArchiveResolvedMistakesResult,
  CreatePracticeSetInput,
  DeletePracticeSetInput,
  ExportAnkiMistakesInput,
  ExportAnkiResult,
  ExportAnkiSetInput,
  ExportMistakeSheetInput,
  ExportMistakeSheetResult,
  PracticeAttempt,
  PracticeMistake,
  PracticeSet,
  RestoreArchivedMistakeInput,
  ReviewMistakeInput,
  SetMistakeCauseInput,
  SetMistakeResolvedInput,
  SubmitAnswerInput,
  SubmitAnswerResult,
  SubmitShortAnswerInput,
  UpdatePracticeSetInput
} from './practice';
import type { LongPlanApi } from './plans';
import type { PlanWorkspaceInput, WorkspacePlan } from './planning';
import type { ProfileApi } from './profile';
import type { CommitmentSummary } from './notifications';
import type { SearchResult } from './search';
import type { AppSettings, NotificationSettings, ProviderConfig, ReviewAnswers } from './types';
import type { LocalCliScanResult } from './local-cli';
import type { UsageSummary } from './usage';
import type { VideoNotesApi } from './video-notes';
import type {
  ButlerService,
  WorkspaceOnboardingInput,
  WorkspaceService
} from './workspace';

/** Pages the tray can open directly. */
export type AppNavigationTarget = 'review' | 'settings';

export interface Bootstrap {
  needsOnboarding: boolean;
  today: string;
  /** Whether the selected provider is ready for chat (local CLI needs no API key). */
  hasApiKey: boolean;
  /** Actual stored API key status, independent of the selected provider. */
  storedApiKey?: boolean;
}

/** One persisted review entry, as written by `submitReview`. */
export interface ReviewRecord extends ReviewAnswers {
  /** Local calendar date (`YYYY-MM-DD`) of the review file. */
  date: string;
  submittedAt: string;
  workspaceId?: string;
}

export interface ListReviewsInput {
  /** When omitted, every workspace's reviews plus vault-wide reviews are read. */
  workspaceId?: string;
  /** Newest first; defaults to 30. */
  limit?: number;
}

export interface SearchWorkspaceInput {
  workspaceId: string;
  query: string;
  /** Defaults to the main-process search limit. */
  limit?: number;
}

export interface SearchAllInput {
  query: string;
  /** Defaults to the main-process search limit. */
  limit?: number;
}

/**
 * Renderer-facing practice contract. The main process delegates straight to
 * `PracticeService`, so the result shapes are the shared vault records.
 */
export interface PracticeApi {
  listPracticeSets(workspaceId: string): Promise<PracticeSet[]>;
  getPracticeSet(id: string): Promise<PracticeSet | null>;
  createPracticeSet(input: CreatePracticeSetInput): Promise<PracticeSet>;
  updatePracticeSet?(input: UpdatePracticeSetInput): Promise<PracticeSet>;
  deletePracticeSet?(input: DeletePracticeSetInput): Promise<void>;
  submitPracticeAnswer(input: SubmitAnswerInput): Promise<SubmitAnswerResult>;
  /** Free-recall answer; `selfCorrect` is the learner's own verdict. */
  submitPracticeShortAnswer(input: SubmitShortAnswerInput): Promise<SubmitAnswerResult>;
  reviewPracticeMistake?(input: ReviewMistakeInput): Promise<SubmitAnswerResult>;
  setPracticeMistakeResolved?(input: SetMistakeResolvedInput): Promise<PracticeMistake>;
  getPracticeMistakes(workspaceId: string): Promise<PracticeMistake[]>;
  getPracticeDue(input: { workspaceId: string; date: string }): Promise<PracticeMistake[]>;
  listPracticeAttempts(workspaceId: string): Promise<PracticeAttempt[]>;
  /** Writes a printable review sheet for the workspace's active mistakes. */
  exportMistakeSheet?(input: ExportMistakeSheetInput): Promise<ExportMistakeSheetResult>;
  /** Writes (or, with a blank value, clears) the learner's own one-line 错因. */
  setPracticeMistakeCause?(input: SetMistakeCauseInput): Promise<PracticeMistake>;
  /** 清空已掌握: moves this workspace's resolved mistakes to the archive file. */
  archiveResolvedPracticeMistakes?(
    input: ArchiveResolvedMistakesInput
  ): Promise<ArchiveResolvedMistakesResult>;
  /** Records currently in `practice/mistakes-archive.md`, newest first. */
  listArchivedPracticeMistakes?(workspaceId: string): Promise<PracticeMistake[]>;
  /** Moves one archived record back into `mistakes.md`; status stays resolved. */
  restorePracticeMistake?(input: RestoreArchivedMistakeInput): Promise<PracticeMistake>;
  /** Writes an Anki-importable TSV for one practice set (iter34 P2). */
  exportAnkiSet?(input: ExportAnkiSetInput): Promise<ExportAnkiResult>;
  /** Writes an Anki-importable TSV of every active mistake (iter34 P2). */
  exportAnkiMistakes?(input: ExportAnkiMistakesInput): Promise<ExportAnkiResult>;
}

/** Renderer-facing memory contract (vault-backed memory + learner profile). */
export interface MemoryApi {
  listMemory(workspaceId?: string): Promise<MemoryRecord[]>;
  synthesizeMemory(input: SynthesizeMemoryInput): Promise<MemorySynthesisResult>;
  getMemoryProfile(workspaceId?: string): Promise<LearnerProfile>;
  /** Adds a memory the user wrote by hand. */
  createMemory?(input: CreateMemoryInput): Promise<MemoryRecord>;
  updateMemory(input: UpdateMemoryInput): Promise<MemoryRecord>;
  deleteMemory(input: DeleteMemoryInput): Promise<void>;
}

/** Renderer-facing vault search. `rebuild` is exposed; `dispose` stays main-only. */
export interface SearchApi {
  searchWorkspace(input: SearchWorkspaceInput): Promise<SearchResult[]>;
  searchAll(input: SearchAllInput): Promise<SearchResult[]>;
  rebuildSearchIndex(): Promise<void>;
}

/** Planner over IPC: turns a workspace goal into validated tasks. */
export interface PlannerApi {
  planWorkspace(input: PlanWorkspaceInput): Promise<WorkspacePlan>;
}

/** Conversation persistence exposed to the renderer. */
export interface ConversationApi {
  listConversations(): Promise<ConversationSummary[]>;
  getConversation(id: string): Promise<Conversation | null>;
  createConversation(input?: CreateConversationInput): Promise<Conversation>;
  appendConversationMessage(
    id: string,
    message: ConversationMessage
  ): Promise<Conversation>;
  deleteConversation(id: string): Promise<void>;
  renameConversation(id: string, title: string): Promise<Conversation>;
  setConversationPinned(id: string, pinned: boolean): Promise<Conversation>;
  /** Keeps the first `keepCount` messages; used by regenerate and edit. */
  truncateConversationMessages(id: string, keepCount: number): Promise<Conversation>;
  searchConversations(query: string): Promise<ConversationSummary[]>;
  /** Per-conversation model override; null clears it (follow the global provider). */
  setConversationModel(id: string, model: string | null): Promise<Conversation>;
  /** What the local agent may do in this conversation. */
  setConversationPermissions(
    id: string,
    permissions: AgentPermissions
  ): Promise<Conversation>;
  /** Abort the in-flight turn identified by the renderer's assistant message id. */
  cancelStream(messageId: string): Promise<void>;
  /** Running and interrupted turns (the main process owns their lifecycle). */
  listConversationRuns?(): Promise<ConversationRunSnapshot[]>;
  /** Cancels one run by id without touching other conversations. */
  cancelRun?(runId: string): Promise<void>;
  /** Proactive check-ins ask the renderer to open a conversation. */
  onConversationOpened(listener: (conversationId: string) => void): () => void;
  /**
   * The main process created (or appended to) a conversation — a proactive
   * check-in landed. The conversation sidebar refreshes on this event instead
   * of waiting for its own CRUD (item 66 P2-6).
   */
  onConversationChanged(listener: (conversationId: string) => void): () => void;
  /** Global shortcut / tray asks the renderer to open the quick capture dialog. */
  onQuickCapture?(listener: () => void): () => void;
  /** Tray menu asks the renderer to open a specific page. */
  onNavigate?(listener: (target: AppNavigationTarget) => void): () => void;
  /** Opens a native directory picker and writes a local backup. */
  exportBackup?(): Promise<BackupResult | null>;
  /** Opens a picker, snapshots current data, then restores a backup. */
  restoreBackup?(): Promise<RestoreResult | null>;
  /** Relaunches the app so a restore takes effect. */
  restartApp?(): Promise<void>;
  /** Opens the native directory picker for the auto-backup destination. */
  chooseBackupDirectory?(): Promise<string | null>;
  /**
   * `stat`s one candidate auto-backup destination for the settings card's
   * in-app validity line (item 66 P2-2): shown when the card renders and
   * again after the user re-picks the directory. Never a notification.
   */
  statBackupDirectory?(path: string): Promise<BackupDirectoryStatus>;
  /**
   * Lists one local directory for the in-page path picker. Only the local web
   * server answers; the desktop renderer reaches the same operations through
   * native dialogs instead.
   */
  browseDirectory?(input: BrowseDirectoryInput): Promise<DirectoryListing>;
}

/** Partial settings update; nested notifications/budget accept partials. */
export interface SettingsPatch {
  displayName?: string;
  vaultPath?: string;
  provider?: ProviderConfig;
  notifications?: Partial<NotificationSettings>;
  budget?: Partial<AppSettings['budget']>;
  launchAtLogin?: boolean;
  /** Opt-in stricter mastery; `false` clears it from the stored document. */
  strictMastery?: boolean;
  /** Local-only accountability name; '' clears it from the stored document. */
  accountabilityName?: string;
  /**
   * Backup block, merged field-by-field: the page toggles `ageLineEnabled`,
   * the export flow writes the `lastBackup*` facts, and each side preserves
   * the other's keys.
   */
  backup?: Partial<AppSettings['backup']>;
}

/**
 * The user acting on a promise from the reminders page. All three map onto the
 * existing `resolve` semantics: 改期 keeps it open with a new due date, 放下 and
 * 完成 close it.
 */
export type CommitmentAction = 'reschedule' | 'drop' | 'done';

export interface ListCommitmentsInput {
  /** When true, closed (done/dropped) entries are appended to the same list. */
  includeResolved?: boolean;
}

export interface ResolveCommitmentEntryInput {
  id: string;
  action: CommitmentAction;
  /** Required for `reschedule`; local date YYYY-MM-DD. */
  due?: string;
}

/**
 * Read-mostly promises feed the reminders page and the notification center.
 * Creating a promise stays in chat (`record_commitment`); the renderer can only
 * reschedule / drop / complete one.
 */
export interface PromiseApi {
  /** Open promises due on or before `byDate` (local `YYYY-MM-DD`), oldest first. */
  listPendingCommitments(input: { byDate: string }): Promise<CommitmentSummary[]>;
  /** Open promises by due date; `includeResolved` appends done/dropped entries. */
  listCommitments(input?: ListCommitmentsInput): Promise<CommitmentSummary[]>;
  /** 改期 / 放下 / 完成 a promise through the existing resolve semantics. */
  resolveCommitmentEntry(input: ResolveCommitmentEntryInput): Promise<CommitmentSummary>;
}

/** The days of one week the user said are especially full. */
export interface WeekAvailabilitySummary {
  /** The Monday starting the week, YYYY-MM-DD. */
  weekStart: string;
  /** Dates inside that week the user named, ascending. */
  busyDates: string[];
  /** Optional context in the user's own words. */
  note?: string;
}

/** Read-mostly week availability; the Sunday review writes it through chat. */
export interface WeekAvailabilityApi {
  /** Records from this week on, newest week first. */
  listWeekAvailability(): Promise<WeekAvailabilitySummary[]>;
  /** Removes one week's record; a missing week is a no-op. */
  clearWeekAvailability(input: { weekStart: string }): Promise<void>;
}

/** Local-only usage accounting; nothing leaves this machine. */
export interface UsageApi {
  getUsageSummary(days?: number): Promise<UsageSummary>;
  clearUsage(): Promise<void>;
}

export interface BackupCopied {
  vault: boolean;
  conversations: boolean;
  state: boolean;
  usage: boolean;
}

/**
 * What the main process's `stat` found at a candidate auto-backup destination
 * (item 66 P2-2). Valid means `exists && isDirectory`; anything else — missing,
 * a file, unreadable — reads as invalid so the settings card can say so.
 */
export interface BackupDirectoryStatus {
  exists: boolean;
  isDirectory: boolean;
}

/** True when the auto backup may write into this directory. */
export function isBackupDirectoryValid(status: BackupDirectoryStatus): boolean {
  return status.exists && status.isDirectory;
}

/** One entry of a local directory listing, for the in-page path picker. */
export interface PathEntry {
  name: string;
  /** Absolute path of the entry. */
  path: string;
  kind: 'directory' | 'file';
}

/** Asks the local web server for one directory of the in-page path picker. */
export interface BrowseDirectoryInput {
  /** Directory to list; null asks for the filesystem roots (drives). */
  path: string | null;
  /** Lower-case extensions without the dot; when set, only matching files are listed. */
  extensions?: string[];
}

/** Answer of `browseDirectory`. Names only — the listing never reads a file. */
export interface DirectoryListing {
  /** The listed absolute path; null while the picker shows the roots. */
  path: string | null;
  /** Parent directory, or null at a filesystem root. */
  parent: string | null;
  /** Roots when `path` is null, otherwise the entries: directories first, names sorted. */
  entries: PathEntry[];
  /** Well-known folders offered as shortcuts (home, documents, …); may be empty. */
  shortcuts: PathEntry[];
  /** True when `entries` was cut at the server's size limit. */
  truncated: boolean;
}

/** Result of a local backup; the backup never contains secrets. */
export interface BackupResult {
  path: string;
  copied: BackupCopied;
}

/**
 * Result of restoring a backup. Secrets are never touched. Settings come
 * across only onto a machine that has no `state.json` of its own (and only
 * when the backup carries a usable one); an existing local `state.json` is
 * never modified.
 */
export interface RestoreResult {
  path: string;
  /** Snapshot of the data that was replaced. */
  safetyPath: string;
  restored: {
    vault: boolean;
    conversations: boolean;
    usage: boolean;
    /** True when the backup's `state.json` was adopted (fresh machine only). */
    state: boolean;
  };
}

/**
 * The durable fields of a focus session (iter33 P2b). Structurally identical
 * to the renderer's `FocusSession` (focus-timer.ts), which stays the source
 * of the behaviour; this mirror only carries the shape across the IPC bridge
 * and into `state.json` without shared importing renderer code.
 */
export interface FocusSessionState {
  /** Bumped for every start/reset so one round can only record once. */
  sessionId: number;
  taskId: string;
  taskTitle: string;
  remainingMs: number;
  running: boolean;
  recorded: boolean;
  /** Wall-clock timestamp of the last settlement; paused time is excluded. */
  lastTickAt: number;
}

/** What the renderer writes at each focus state transition. */
export interface FocusSnapshotInput {
  workspaceId: string;
  session: FocusSessionState;
}

/**
 * The single focus-snapshot slot in `state.json`: one window, one session.
 * `savedAtLocalDate` is stamped by the main process at write time and drives
 * the same-day restore rule (a snapshot from an earlier day is discarded).
 */
export interface FocusSnapshotRecord extends FocusSnapshotInput {
  savedAtLocalDate: string;
}

export interface StudyCoachApi
  extends WorkspaceService,
    ButlerService,
    PracticeApi,
    MemoryApi,
    ProfileApi,
    KnowledgeApi,
    SearchApi,
    PlannerApi,
    LongPlanApi,
    PromiseApi,
    WeekAvailabilityApi,
    ConversationApi,
    UsageApi,
    VideoNotesApi {
  getBootstrap(): Promise<Bootstrap>;
  completeWorkspaceOnboarding(input: WorkspaceOnboardingInput): Promise<void>;
  getSettings(): Promise<AppSettings>;
  updateSettings(patch: SettingsPatch): Promise<AppSettings>;
  setApiKey(key: string): Promise<void>;
  /** Reads persisted review entries (newest first). */
  listReviews(input?: ListReviewsInput): Promise<ReviewRecord[]>;
  /** Discovers installed local CLI agents, their login state and capabilities. */
  scanLocalClis(): Promise<LocalCliScanResult>;
  /** Reads the single focus-snapshot slot; null when no session is on file. */
  getFocusSnapshot(): Promise<FocusSnapshotRecord | null>;
  /**
   * Writes the focus snapshot at a state transition; null clears the slot
   * (settlement end, dismiss, or a discarded stale snapshot). The main
   * process stamps `savedAtLocalDate` itself.
   */
  setFocusSnapshot(input: FocusSnapshotInput | null): Promise<void>;
}
