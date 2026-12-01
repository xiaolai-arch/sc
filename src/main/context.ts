import { join } from 'node:path';
import { formatLocalDate, isLocalDate } from '../shared/date';
import { isReviewFreshStart, tomorrowBridge } from '../shared/review-stats';
import type {
  ListCommitmentsInput,
  ListReviewsInput,
  ResolveCommitmentEntryInput,
  ReviewRecord,
  StudyCoachApi
} from '../shared/ipc';
import type { CommitmentSummary } from '../shared/notifications';
import type { KnowledgeService } from '../shared/knowledge';
import type { MemoryService } from '../shared/memory';
import { createProfileService } from './memory/profile-service';
import type { ProfileService } from '../shared/profile';
import type { LongPlanService } from '../shared/plans';
import type { WorkspacePlanner } from '../shared/planning';
import type { PracticeService } from '../shared/practice';
import type { SearchService } from '../shared/search';
import type { AppSettings, ProviderConfig } from '../shared/types';
import type { VideoNotesProgress } from '../shared/video-notes';
import { weeklyOverview, type WeeklyOverview } from '../shared/weekly-stats';
import { estimateUsageCost, summarizeUsage } from '../shared/usage';
import type { ButlerService, SendMessageInput, WorkspaceService } from '../shared/workspace';
import { scanLocalClis } from './agent/local-cli-discovery';
import { createModelClient, NoApiKeyError, type ModelClient } from './agent/model-client';
import { createAutoBackupRunner } from './backup-auto';
import { clearBackupError } from './backup-state';
import { createButlerService } from './butler/create-butler-service';
import {
  createCommitmentService,
  summarizeCommitment,
  type CommitmentService
} from './commitments/service';
import { ProactiveCheckInService } from './check-ins/proactive-check-in-service';
import type {
  PendingPhaseAsk,
  ResumeFacts,
  ReviewRecoveryLike,
  TomorrowBridgeLike
} from './check-ins/prompt';
import { pendingPhaseAsk } from './check-ins/prompt';
import {
  projectResolvedCommitment,
  weeklyAccuracyBySubject,
  weeklyHonest,
  type WeeklyHonest,
  type WeeklyHonestMistake
} from './check-ins/weekly-honest';
import { ConversationStore } from './conversations/conversation-store';
import { createKnowledgeService } from './knowledge/create-knowledge-service';
import { createMemoryService } from './memory/create-memory-service';
import { createLongPlanService } from './plans/long-plan-service';
import { createPracticeService } from './practice';
import { busyDayMinutes, createWorkspacePlanner } from './planning';
import { createSearchService } from './search';
import { createDefaultSettings } from './settings/defaults';
import { InMemorySecretStore, SafeStorageSecretStore, type SecretStore } from './settings/secret-store';
import { SettingsService } from './settings/settings-service';
import { FocusSnapshotStore } from './focus-snapshot';
import { JsonStateStore, type AppState } from './state-store';
import { createVideoNotesService, type VideoNotesService } from './video-notes';
import {
  createVideoJobsService,
  type VideoJobsService
} from './video-notes/jobs';
import { createRecordingModelClient } from './usage/recording-model-client';
import { UsageStore } from './usage/usage-store';
import { createAvailabilityService, type AvailabilityService } from './availability/service';
import { createWorkspaceService } from './workspace/create-workspace-service';
import { listDirectories, listMarkdownFiles, readFileOrNull } from './workspace/fs-utils';
import { assertSafeSegment, reviewsDir, workspacesDir } from './workspace/paths';
import { parseReviewFile } from './workspace/records/reviews';

/** Maps a queued lesson's checkpoint step back to the progress stage. */
function stageForStep(step: string | undefined): VideoNotesProgress['stage'] {
  switch (step) {
    case 'keyframes':
      return 'keyframes';
    case 'screen-read':
      return 'screen';
    case 'outline':
      return 'outline';
    case 'notes':
      return 'notes';
    case 'enrich':
      return 'enrich';
    case 'factcheck-a':
    case 'factcheck-b':
      return 'factcheck';
    case 'compose':
      return 'compose';
    case 'render':
      return 'render';
    case 'layout':
      return 'layout';
    case 'export':
      return 'pdf';
    case 'report':
      return 'report';
    case 'done':
      return 'done';
    default:
      return 'probe';
  }
}

/** Dependencies handed to an injected butler factory (tests/observability). */
export interface ButlerFactoryDependencies {
  workspaceService: WorkspaceService;
  provider: ProviderConfig;
  apiKey: string | null;
  conversationStore?: ConversationStore;
  memoryService?: MemoryService;
  knowledgeService?: KnowledgeService;
  profileService?: ProfileService;
  getSearchService?: () => SearchService | null;
  planner?: WorkspacePlanner;
  longPlans?: LongPlanService;
  practice?: PracticeService;
  commitments?: CommitmentService;
  /** Days of a week the user said are packed; powers set_week_availability. */
  weekAvailability?: AvailabilityService;
  modelClient?: ModelClient | null;
  modelClientFor?: (model: string) => ModelClient | null;
}

/** Dependencies handed to an injected memory factory. */
export interface MemoryFactoryDependencies {
  modelClient: ModelClient | null;
}

export interface CreateAppContextOptions {
  /** Electron `app.getPath('userData')` in production. */
  userDataPath: string;
  /** Default vault location before the user overrides it in settings. */
  defaultVaultPath?: string;
  /** Test seams; production uses the real factories below. */
  workspaceService?: WorkspaceService;
  butlerService?: ButlerService;
  practiceService?: PracticeService;
  commitmentService?: CommitmentService;
  memoryService?: MemoryService;
  knowledgeService?: KnowledgeService;
  profileService?: ProfileService;
  searchService?: SearchService;
  workspacePlanner?: WorkspacePlanner;
  longPlanService?: LongPlanService;
  workspaceServiceFactory?: (vaultRoot: string) => WorkspaceService;
  longPlanServiceFactory?: (
    vaultRoot: string,
    workspaceService: WorkspaceService,
    modelClient: ModelClient | null
  ) => LongPlanService;
  butlerServiceFactory?: (
    vaultRoot: string,
    dependencies: ButlerFactoryDependencies
  ) => ButlerService;
  practiceServiceFactory?: (vaultRoot: string) => PracticeService;
  memoryServiceFactory?: (
    vaultRoot: string,
    dependencies: MemoryFactoryDependencies
  ) => MemoryService;
  searchServiceFactory?: (vaultRoot: string, workspaceService: WorkspaceService) => SearchService;
  plannerFactory?: (vaultRoot: string, workspaceService: WorkspaceService) => WorkspacePlanner;
  /** Offline model seam used by integration tests. Never used for network here. */
  modelClient?: ModelClient | null;
  secretStore?: SecretStore;
  /** Test seam for the whole video-notes pipeline. */
  videoNotesService?: VideoNotesService;
  /**
   * Called after settings are persisted. The Electron entry point uses it to
   * apply OS-level settings (launch at login) immediately instead of waiting
   * for the next launch.
   */
  onSettingsUpdated?: (settings: AppSettings) => void | Promise<void>;
  /**
   * Fires when the main process created (or appended to) a check-in
   * conversation; the entry point forwards it to open windows as
   * `CONVERSATION_EVENT_CHANNELS.changed` so the sidebar refreshes.
   */
  onConversationChanged?: (conversationId: string) => void;
  now?: () => Date;
}

export interface AppContext {
  api: StudyCoachApi;
  state: JsonStateStore;
  settings: SettingsService;
  /** The single focus-session slot over state.json (iter33 P2b①). */
  readonly focusSnapshots: FocusSnapshotStore;
  secrets: SecretStore;
  videoNotes: VideoNotesService;
  videoJobs: VideoJobsService;
  conversationStore: ConversationStore;
  usage: UsageStore;
  readonly workspace: WorkspaceService;
  readonly butler: ButlerService;
  readonly practice: PracticeService;
  readonly memory: MemoryService;
  readonly profile: ProfileService;
  readonly knowledge: KnowledgeService;
  readonly planner: WorkspacePlanner;
  readonly longPlans: LongPlanService;
  readonly checkIns: ProactiveCheckInService;
  /** Vault-level promises ("我明天做 X"); read-only for the shell. */
  readonly commitments: CommitmentService;
  /** Created lazily so headless/test contexts never start a vault watcher. */
  readonly search: SearchService;
  /** Rebuilds workspace/butler from the persisted settings and secret store. */
  refreshServices(): Promise<void>;
  /** Stops the search watcher and releases background resources (app quit). */
  dispose(): Promise<void>;
}

interface ActiveServices {
  vaultPath: string;
  providerSignature: string;
  /** The active model client (already wrapped for usage recording). */
  modelClient: ModelClient | null;
  /** Separate client so video-note usage is tagged and split out of the budget. */
  videoModelClient: ModelClient | null;
  videoModelName: string;
  workspace: WorkspaceService;
  butler: ButlerService;
  practice: PracticeService;
  memory: MemoryService;
  profile: ProfileService;
  knowledge: KnowledgeService;
  planner: WorkspacePlanner;
  longPlans: LongPlanService;
  checkIns: ProactiveCheckInService;
  /** Vault-level promises; read-only for the notification center. */
  commitments: CommitmentService;
  /** Days of a week the user said are packed (vault record, read-mostly). */
  weekAvailability: AvailabilityService;
  /** Lazily constructed; only a search call starts the chokidar watcher. */
  readonly search: SearchService;
  dispose(): Promise<void>;
}

export function createDefaultAppState(vaultPath: string): AppState {
  return {
    onboarded: false,
    settings: createDefaultSettings(vaultPath)
  };
}

/**
 * Mirrors the butler's credential handling: a missing key (or an unusable
 * provider) simply means "offline", and planner/memory fall back to their
 * deterministic templates. Never logs the provider config or the key.
 */
function resolveModelClient(
  provider: ProviderConfig,
  apiKey: string | null
): ModelClient | null {
  try {
    return createModelClient(provider, apiKey);
  } catch (error) {
    if (error instanceof NoApiKeyError) return null;
    return null;
  }
}

function reviewDateFromFile(fileName: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2})\.md$/.exec(fileName);
  return match === null ? null : (match[1] as string);
}

/** The Monday starting `date`'s local week, as `YYYY-MM-DD`. */
function mondayOfLocalDate(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  const value = new Date(year, (month ?? 1) - 1, day ?? 1);
  // getDay(): 0 = Sunday; shift so Monday is the first day of the week.
  value.setDate(value.getDate() - ((value.getDay() + 6) % 7));
  return formatLocalDate(value);
}

/**
 * Composes the persisted state, settings, secrets and the contract-level
 * services into the object the IPC layer exposes.
 *
 * Workspace/butler/practice/memory/planner instances are rebuilt whenever the
 * vault path or provider changes (and after an API-key write). This keeps the
 * vault as the single source of truth without requiring an app restart. Secrets
 * stay in memory and are never logged or written back into settings.
 */
export async function createAppContext(options: CreateAppContextOptions): Promise<AppContext> {
  const defaultVaultPath = options.defaultVaultPath ?? join(options.userDataPath, 'vault');
  const state = new JsonStateStore({
    filePath: join(options.userDataPath, 'state.json'),
    createDefault: () => createDefaultAppState(defaultVaultPath)
  });
  const stored = await state.read();
  const settings = new SettingsService(state);
  // The single focus-session slot (iter33 P2b①) rides on the same state.json
  // write queue as every other shell key.
  const focusSnapshots = new FocusSnapshotStore(state);
  const conversationStore = new ConversationStore(join(options.userDataPath, 'conversations'));
  const secrets =
    options.secretStore ??
    new SafeStorageSecretStore(join(options.userDataPath, 'secrets', 'api-key.bin'));
  const now = options.now ?? (() => new Date());
  const today = () => formatLocalDate(now());
  const usageStore = new UsageStore(join(options.userDataPath, 'usage.json'), { now });

  // The weekly auto backup: one runner shared across service rebuilds. Every
  // gate reads live settings, so toggling the switch takes effect on the next
  // Sunday review without touching the butler/workspace rebuild cycle.
  const autoBackup = createAutoBackupRunner({
    settings,
    userDataPath: options.userDataPath,
    now
  });

  /** Tokens recorded for today across providers; drives the daily budget. */
  async function dailyTokensUsed(): Promise<number> {
    const date = today();
    const entries = await usageStore.list();
    return entries
      .filter((entry) => entry.date === date && entry.feature !== 'video-notes')
      .reduce((sum, entry) => sum + entry.inputTokens + entry.outputTokens, 0);
  }

  let active: ActiveServices | null = null;
  let pendingRebuild: Promise<ActiveServices> | null = null;

  function createWorkspace(root: string): WorkspaceService {
    if (options.workspaceService) return options.workspaceService;
    if (options.workspaceServiceFactory) return options.workspaceServiceFactory(root);
    return createWorkspaceService(root, { seed: false });
  }

  function createButler(root: string, dependencies: ButlerFactoryDependencies): ButlerService {
    if (options.butlerService) return options.butlerService;
    if (options.butlerServiceFactory) {
      return options.butlerServiceFactory(root, dependencies);
    }
    return createButlerService(root, {
      workspaceService: dependencies.workspaceService,
      provider: dependencies.provider,
      apiKey: dependencies.apiKey,
      conversationStore,
      ...(dependencies.memoryService ? { memoryService: dependencies.memoryService } : {}),
      ...(dependencies.knowledgeService
        ? { knowledgeService: dependencies.knowledgeService }
        : {}),
      ...(dependencies.profileService
        ? { profileService: dependencies.profileService }
        : {}),
      ...(dependencies.getSearchService
        ? { getSearchService: dependencies.getSearchService }
        : {}),
      ...(dependencies.planner ? { planner: dependencies.planner } : {}),
      ...(dependencies.longPlans ? { longPlanService: dependencies.longPlans } : {}),
      ...(dependencies.practice ? { practiceService: dependencies.practice } : {}),
      ...(dependencies.commitments
        ? { commitmentService: dependencies.commitments }
        : {}),
      ...(dependencies.weekAvailability
        ? { weekAvailabilityService: dependencies.weekAvailability }
        : {}),
      now,
      ...(dependencies.modelClient !== undefined ? { modelClient: dependencies.modelClient } : {}),
      ...(dependencies.modelClientFor ? { modelClientFor: dependencies.modelClientFor } : {})
    });
  }

  function createPractice(root: string): PracticeService {
    if (options.practiceService) return options.practiceService;
    if (options.practiceServiceFactory) return options.practiceServiceFactory(root);
    // Read the opt-in flag at answer time: a settings write must not require a
    // service rebuild, and the practice service is only rebuilt on vault or
    // provider changes.
    return createPracticeService(root, {
      now,
      strictMastery: async () => (await settings.get()).strictMastery === true
    });
  }

  function createProfile(root: string): ProfileService {
    if (options.profileService) return options.profileService;
    return createProfileService({ root, now });
  }

  function createMemory(root: string, modelClient: ModelClient | null): MemoryService {
    if (options.memoryService) return options.memoryService;
    if (options.memoryServiceFactory) {
      return options.memoryServiceFactory(root, { modelClient });
    }
    return createMemoryService({ root, modelClient, now });
  }

  function createKnowledge(root: string): KnowledgeService {
    if (options.knowledgeService) return options.knowledgeService;
    return createKnowledgeService({ root, now });
  }

  function createCommitments(root: string): CommitmentService {
    if (options.commitmentService) return options.commitmentService;
    return createCommitmentService({ root, now });
  }

  function createWeekAvailability(root: string): AvailabilityService {
    return createAvailabilityService({ root, now });
  }

  function createPlanner(
    root: string,
    workspaceService: WorkspaceService,
    modelClient: ModelClient | null
  ): WorkspacePlanner {
    if (options.workspacePlanner) return options.workspacePlanner;
    if (options.plannerFactory) return options.plannerFactory(root, workspaceService);
    return createWorkspacePlanner({ modelClient, workspaceService, now });
  }

  function createLongPlans(
    root: string,
    workspaceService: WorkspaceService,
    modelClient: ModelClient | null,
    knowledgeService: KnowledgeService,
    weekAvailability: AvailabilityService
  ): LongPlanService {
    if (options.longPlanService) return options.longPlanService;
    if (options.longPlanServiceFactory) {
      return options.longPlanServiceFactory(root, workspaceService, modelClient);
    }
    return createLongPlanService({
      root,
      workspaceService,
      modelClient,
      knowledgeService,
      availabilityService: weekAvailability,
      now
    });
  }

  /** The default search factory is only called when a search IPC arrives. */
  function createSearch(root: string, workspaceService: WorkspaceService): SearchService {
    if (options.searchService) return options.searchService;
    if (options.searchServiceFactory) {
      return options.searchServiceFactory(root, workspaceService);
    }
    return createSearchService({ vaultRoot: root, workspaceService });
  }

  async function buildServices(nextSettings: AppSettings): Promise<ActiveServices> {
    const apiKey = await secrets.getApiKey();
    const workspace = createWorkspace(nextSettings.vaultPath);
    const providerLabel =
      nextSettings.provider.kind === 'local-cli'
        ? nextSettings.provider.agent
        : nextSettings.provider.kind;

    function buildClient(provider: ProviderConfig, model: string): ModelClient | null {
      const resolved =
        options.modelClient !== undefined
          ? options.modelClient
          : resolveModelClient(provider, apiKey);
      return resolved
        ? createRecordingModelClient(
            resolved,
            (entry) => usageStore.record(entry),
            { provider: providerLabel, model }
          )
        : null;
    }

    const modelClient = buildClient(
      nextSettings.provider,
      nextSettings.provider.model ?? ''
    );
    const videoModel = nextSettings.provider.model ?? '';
    const videoResolved =
      options.modelClient !== undefined
        ? options.modelClient
        : resolveModelClient(nextSettings.provider, apiKey);
    const videoModelClient = videoResolved
      ? createRecordingModelClient(
          videoResolved,
          (entry) => usageStore.record(entry),
          { provider: providerLabel, model: videoModel, feature: 'video-notes' }
        )
      : null;
    const modelClientCache = new Map<string, ModelClient | null>();
    function modelClientFor(model: string): ModelClient | null {
      const trimmed = model.trim();
      if (!trimmed) return modelClient;
      if (modelClientCache.has(trimmed)) return modelClientCache.get(trimmed) ?? null;
      const overridden = { ...nextSettings.provider, model: trimmed } as ProviderConfig;
      const client = buildClient(overridden, trimmed);
      modelClientCache.set(trimmed, client);
      return client;
    }

    const memory = createMemory(nextSettings.vaultPath, modelClient);
    const profile = createProfile(nextSettings.vaultPath);
    const knowledge = createKnowledge(nextSettings.vaultPath);
    // The search index is expensive (a file watcher + full scan), so it stays
    // lazy even though both the API surface and the butler can reach it.
    let searchInstance: SearchService | null = null;
    const getSearchService = (): SearchService => {
      if (searchInstance === null) {
        searchInstance = createSearch(nextSettings.vaultPath, workspace);
      }
      return searchInstance;
    };
    const planner = createPlanner(nextSettings.vaultPath, workspace, modelClient);
    // Which days of a week the user said are packed; read by the daily and
    // long-term planners, written only through the butler tool.
    const weekAvailability = createWeekAvailability(nextSettings.vaultPath);
    const longPlans = createLongPlans(
      nextSettings.vaultPath,
      workspace,
      modelClient,
      knowledge,
      weekAvailability
    );
    // Built before the butler so chat tools can create practice sets.
    const practice = createPractice(nextSettings.vaultPath);
    const commitments = createCommitments(nextSettings.vaultPath);
    const dependencies: ButlerFactoryDependencies = {
      workspaceService: workspace,
      provider: nextSettings.provider,
      apiKey,
      conversationStore,
      memoryService: memory,
      profileService: profile,
      knowledgeService: knowledge,
      getSearchService,
      planner,
      longPlans,
      practice,
      commitments,
      weekAvailability,
      modelClient,
      modelClientFor
    };
    const butler = createButler(nextSettings.vaultPath, dependencies);

    /**
     * The Sunday review's numbers, from the same sources the 复盘 page uses.
     * Projects opted out of check-ins are excluded so the recap never quotes
     * a project the user asked 阿咲 to ignore. Any read failure means null and
     * the check-in goes out without a stats section.
     */
    async function readWeeklyOverview(today: Date): Promise<WeeklyOverview | null> {
      try {
        const workspaces = (await workspace.listWorkspaces()).filter(
          (entry) => entry.checkIn !== 'off'
        );
        const allowed = new Set(workspaces.map((entry) => entry.id));
        const [snapshots, attempts, mistakes, topics, reviews] = await Promise.all([
          Promise.all(workspaces.map((entry) => workspace.getWorkspaceSnapshot(entry.id))),
          Promise.all(workspaces.map((entry) => practice.listAttempts(entry.id))),
          Promise.all(workspaces.map((entry) => practice.getMistakes(entry.id))),
          knowledge.list(),
          readReviews({ limit: 200 })
        ]);
        return weeklyOverview({
          tasks: snapshots.flatMap((entry) => entry.tasks),
          attempts: attempts.flat(),
          reviews: reviews.filter(
            (entry) => entry.workspaceId === undefined || allowed.has(entry.workspaceId)
          ),
          dueMistakes: mistakes.flat(),
          topics: topics.filter(
            (entry) => entry.workspaceId === undefined || allowed.has(entry.workspaceId)
          ),
          today
        });
      } catch {
        return null;
      }
    }

    /**
     * The Sunday review's honest receipt. Practice subjects live on the set,
     * so each workspace's attempts/mistakes are joined through its own set map
     * (seed set ids repeat across workspaces). Projects opted out of check-ins
     * are excluded; any read failure means null and the weekly message keeps
     * its previous shape.
     *
     * The accountability name is read live from settings so turning it off
     * takes effect on the next review without a service rebuild. It is only
     * ever used to build one sentence; it is never written to a commitment or
     * anywhere else.
     */
    async function readWeeklyHonest(today: Date): Promise<WeeklyHonest | null> {
      try {
        const workspaces = (await workspace.listWorkspaces()).filter(
          (entry) => entry.checkIn !== 'off'
        );
        const perWorkspace = await Promise.all(
          workspaces.map(async (entry) => {
            const [sets, attempts, mistakes] = await Promise.all([
              practice.listSets(entry.id),
              practice.listAttempts(entry.id),
              practice.getMistakes(entry.id)
            ]);
            return { sets, attempts, mistakes };
          })
        );
        const todayKey = formatLocalDate(today);
        const attempts = perWorkspace.flatMap((entry) => entry.attempts);
        const accuracyBySubject: Record<
          string,
          { answered: number; correct: number }
        > = {};
        const mistakes: WeeklyHonestMistake[] = [];
        for (const entry of perWorkspace) {
          const subjectBySetId = new Map<string, string>();
          for (const set of entry.sets) {
            const subject = set.subject.trim();
            if (subject !== '') subjectBySetId.set(set.id, subject);
          }
          const partial = weeklyAccuracyBySubject(
            entry.attempts,
            subjectBySetId,
            todayKey
          );
          for (const [subject, stats] of Object.entries(partial)) {
            const bucket = accuracyBySubject[subject] ?? {
              answered: 0,
              correct: 0
            };
            bucket.answered += stats.answered;
            bucket.correct += stats.correct;
            accuracyBySubject[subject] = bucket;
          }
          for (const mistake of entry.mistakes) {
            const subject = subjectBySetId.get(mistake.setId);
            mistakes.push(
              subject === undefined ? mistake : { ...mistake, subject }
            );
          }
        }
        // Promises resolved this week, for the optional accountability clause.
        // The name is read live and passed in; it never touches the records.
        const accountabilityName = (await settings.get()).accountabilityName;
        const resolvedCommitments =
          accountabilityName === undefined
            ? []
            : (await commitments.list())
                .filter(
                  (entry) =>
                    (entry.status === 'done' || entry.status === 'dropped') &&
                    entry.resolvedAt !== undefined
                )
                .map((entry) =>
                  projectResolvedCommitment({
                    id: entry.id,
                    text: entry.text,
                    due: entry.due,
                    status: entry.status as 'done' | 'dropped',
                    resolvedAt: entry.resolvedAt as string,
                    ...(entry.workspaceId ? { workspaceId: entry.workspaceId } : {})
                  })
                );
        return weeklyHonest({
          attempts,
          mistakes,
          today: todayKey,
          accuracyBySubject,
          resolvedCommitments,
          accountabilityName
        });
      } catch {
        return null;
      }
    }

    /**
     * The oldest promise due by `today`, for the morning line.
     *
     * A promise follows the person, not the project: it is returned even when
     * it was recorded inside a project whose check-in is off, because the user
     * made that promise out loud and the morning check still owes them the
     * question. Only tasks, memory and topics stay scoped to check-in projects.
     * Any read failure means null and the morning message keeps its shape.
     */
    async function readDueCommitment(today: Date): Promise<{ text: string; due: string } | null> {
      try {
        const pending = await commitments.pending(formatLocalDate(today));
        const match = pending[0];
        return match === undefined ? null : { text: match.text, due: match.due };
      } catch {
        return null;
      }
    }

    /**
     * The fresh-start fact for the morning after a missed review day.
     *
     * Like the promise, a review streak follows the person, not the project:
     * reviews recorded in any workspace (check-in off included) count, so the
     * line can never claim 「昨天没有复盘」 over a review that exists. Read
     * live on every check — no cache — so backfilling yesterday's review
     * removes the line that same day. Any read failure means null and the
     * morning message keeps its shape.
     */
    async function readReviewRecovery(today: Date): Promise<ReviewRecoveryLike | null> {
      try {
        const reviews = await readReviews({ limit: 200 });
        return { freshStart: isReviewFreshStart(reviews, formatLocalDate(today)) };
      } catch {
        return null;
      }
    }

    /**
     * The newest review `tomorrow` written before today, for the morning
     * bridge line (iter33 P0).
     *
     * Like the fresh-start fact, a review follows the person, not the
     * project: reviews recorded in any workspace (check-in off included)
     * count, so the line can hand back a step the user wrote anywhere. Read
     * live on every check — no cache — so a review that landed overnight is
     * handed back that same morning. Any read failure means null and the
     * morning message keeps its shape.
     */
    async function readTomorrowBridge(today: Date): Promise<TomorrowBridgeLike | null> {
      try {
        const reviews = await readReviews({ limit: 200 });
        return tomorrowBridge(reviews, formatLocalDate(today));
      } catch {
        return null;
      }
    }

        /**
     * The mute-resume facts for the first allowed check after a mute ended.
     *
     * Two write paths exist: a manual 恢复提醒 click stores today's date as
     * `resumedFrom` (plus the cut-short mute's last day as `resumedFromMuteEnd`)
     * and clears `snoozedUntil`; a natural expiry leaves the past
     * `snoozedUntil` in place. Peek reads whichever is pending (resume first),
     * consume clears exactly those keys and nothing else, so an untouched
     * settings file keeps its bytes.
     */
    async function peekResume(date: string): Promise<ResumeFacts | null> {
      const notifications = (await settings.get()).notifications;
      if (
        isLocalDate(notifications.resumedFrom) &&
        notifications.resumedFrom! <= date
      ) {
        const muteEnd = notifications.resumedFromMuteEnd;
        // A manual resume that cut the mute short names the real end. The
        // mute ended later than today, so this is the 「原定」 case; otherwise
        // the mute had reached today and the natural sentence is truthful.
        if (isLocalDate(muteEnd) && muteEnd! > notifications.resumedFrom!) {
          return { day: notifications.resumedFrom!, muteEnd };
        }
        return { day: notifications.resumedFrom! };
      }
      if (isLocalDate(notifications.snoozedUntil) && notifications.snoozedUntil < date) {
        return { day: notifications.snoozedUntil };
      }
      return null;
    }

    async function consumeResume(): Promise<void> {
      const notifications = (await settings.get()).notifications;
      if (isLocalDate(notifications.resumedFrom)) {
        // Clear both keys together: `resumedFromMuteEnd` is only ever the
        // material for one sentence and must not outlive its resume.
        await settings.update({
          notifications: { resumedFrom: '', resumedFromMuteEnd: '' }
        });
        return;
      }
      if (isLocalDate(notifications.snoozedUntil) && notifications.snoozedUntil < today()) {
        await settings.update({ notifications: { snoozedUntil: '' } });
      }
    }

    const checkIns = new ProactiveCheckInService({
      conversationStore,
      workspaceService: workspace,
      modelClient,
      getSettings: () => settings.get(),
      getDailyTokensUsed: dailyTokensUsed,
      // Read-only digest: the morning check-in names due mistakes without
      // touching grading or scheduling.
      practiceService: practice,
      // Read-only recap: the Sunday review quotes the week's real numbers.
      getWeeklyOverview: readWeeklyOverview,
      // Read-only honest receipt: calibration and one next subject.
      getWeeklyHonest: readWeeklyHonest,
      // Read-only promise revisit: at most one line, only on the morning.
      getDueCommitment: readDueCommitment,
      // Read-only fresh-start fact: one line on the morning after a missed
      // review day, computed live from the vault on every check.
      getReviewRecovery: readReviewRecovery,
      // Read-only tomorrow bridge: one line handing back the newest pre-today
      // review `tomorrow`, computed live from the vault on every check.
      getTomorrowBridge: readTomorrowBridge,
      // The one mute-resume sentence: peeked before composing, consumed once.
      getResume: () => peekResume(today()),
      consumeResume,
      // The weekly auto backup: fired after the review message lands, never
      // awaited by it; the spoken failure reason is cleared the same way.
      autoBackup,
      consumeBackupError: () => clearBackupError(settings),
      // The one-time scope sentence (iter34 P1): recorded once its message has
      // landed, so the next Sunday review stays quiet about the new scope.
      markWeeklyScopeNoted: () => settings.markWeeklyScopeNoted(),
      // The stage acceptance question (iter34 P3 ②): peeked from the first
      // exam project whose stage has not been asked about yet, and recorded on
      // that project only after the review carrying it has landed.
      getPendingPhaseAsk: async (): Promise<PendingPhaseAsk | null> => {
        try {
          return pendingPhaseAsk(await workspace.listWorkspaces());
        } catch {
          return null;
        }
      },
      markPhaseAsked: async (workspaceId: string, date: string): Promise<void> => {
        if (!workspace.updateWorkspace) return;
        await workspace.updateWorkspace({ workspaceId, phaseAskedAt: date });
      },
      // The sidebar refresh: the entry point broadcasts it to open windows.
      ...(options.onConversationChanged
        ? { onConversationChanged: options.onConversationChanged }
        : {}),
      now
    });

    return {
      vaultPath: nextSettings.vaultPath,
      providerSignature: JSON.stringify(nextSettings.provider),
      modelClient,
      videoModelClient,
      videoModelName: videoModel,
      workspace,
      butler,
      practice,
      memory,
      profile,
      knowledge,
      planner,
      longPlans,
      checkIns,
      commitments,
      weekAvailability,
      get search() {
        return getSearchService();
      },
      async dispose() {
        if (searchInstance === null) return;
        const current = searchInstance;
        searchInstance = null;
        await current.dispose();
      }
    };
  }

  async function rebuildServices(nextSettings: AppSettings): Promise<ActiveServices> {
    if (!pendingRebuild) {
      pendingRebuild = buildServices(nextSettings)
        .then(async (services) => {
          const previous = active;
          active = services;
          // Dispose the old watcher only after the new instance is usable, so a
          // failed rebuild keeps the current services alive.
          if (previous !== null && previous !== services) await previous.dispose();
          return services;
        })
        .finally(() => {
          pendingRebuild = null;
        });
    }
    return pendingRebuild;
  }

  async function getServices(): Promise<ActiveServices> {
    if (pendingRebuild) return pendingRebuild;
    if (active) return active;
    const snapshot = await state.read();
    return rebuildServices(snapshot.settings);
  }

  /**
   * Rebuilds only when the vault or provider actually changed. The API key is
   * handled separately by `setApiKey`, so routine settings writes are cheap.
   */
  async function syncServices(nextSettings: AppSettings): Promise<void> {
    if (!active) {
      await getServices();
      return;
    }
    if (
      active.vaultPath !== nextSettings.vaultPath ||
      active.providerSignature !== JSON.stringify(nextSettings.provider)
    ) {
      await rebuildServices(nextSettings);
    }
  }

  await rebuildServices(stored.settings);

  // The model client is resolved per run, so a settings or credential change
  // applies without rebuilding this service.
  const videoNotes =
    options.videoNotesService ??
    createVideoNotesService({
      getModelClient: async () => (await getServices()).videoModelClient,
      getModelName: async () => (await getServices()).videoModelName,
      now
    });

  const videoJobs: VideoJobsService = createVideoJobsService({
    filePath: join(options.userDataPath, 'video-notes-jobs.json'),
    now,
    runLesson: (input) => videoNotes.runLesson(input),
    estimate: (input) => videoNotes.estimate(input),
    refreshIndex: async (outputDir, videoPaths) => {
      await videoNotes.refreshIndex(outputDir, videoPaths);
    }
  });

  async function readReviews(input: ListReviewsInput = {}): Promise<ReviewRecord[]> {
    const services = await getServices();
    const root = services.vaultPath;
    const workspaceIds =
      input.workspaceId !== undefined
        ? [assertSafeSegment(input.workspaceId, 'workspace id')]
        : await listDirectories(workspacesDir(root));
    const dirs = [reviewsDir(root), ...workspaceIds.map((id) => reviewsDir(root, id))];
    const records: ReviewRecord[] = [];
    for (const dir of dirs) {
      for (const fileName of await listMarkdownFiles(dir)) {
        const date = reviewDateFromFile(fileName);
        if (date === null) continue;
        const raw = await readFileOrNull(join(dir, fileName));
        if (raw === null) continue;
        for (const entry of parseReviewFile(raw)) {
          records.push({
            date,
            submittedAt: entry.submittedAt,
            ...(entry.workspaceId !== undefined ? { workspaceId: entry.workspaceId } : {}),
            completed: entry.completed,
            stuck: entry.stuck,
            tomorrow: entry.tomorrow,
            skipped: entry.skipped === true
          });
        }
      }
    }
    const limit =
      typeof input.limit === 'number' && Number.isFinite(input.limit) && input.limit > 0
        ? Math.min(200, Math.floor(input.limit))
        : 30;
    records.sort(
      (a, b) =>
        b.submittedAt.localeCompare(a.submittedAt) ||
        b.date.localeCompare(a.date) ||
        (a.workspaceId ?? '').localeCompare(b.workspaceId ?? '')
    );
    return records.slice(0, limit);
  }

  const api: StudyCoachApi = {
    async getBootstrap() {
      const snapshot = await state.read();
      const storedApiKey = await secrets.hasApiKey();
      const hasApiKey = snapshot.settings.provider.kind === 'local-cli' || storedApiKey;
      return {
        needsOnboarding: !snapshot.onboarded,
        today: today(),
        hasApiKey,
        storedApiKey
      };
    },

    async completeWorkspaceOnboarding(input) {
      const services = await getServices();
      if (input.useDemo) {
        // Ensure the seed exists; the user can keep or edit the example workspaces.
        await services.workspace.listWorkspaces();
      } else {
        await services.workspace.createWorkspace({
          name: input.name,
          kind: input.kind,
          goal: input.goal,
          description: input.description
        });
      }

      await state.update((current) => ({ ...current, onboarded: true }));
    },

    async getSettings() {
      return settings.get();
    },

    async updateSettings(patch: Partial<AppSettings>) {
      const updated = await settings.update(patch);
      await syncServices(updated);
      if (options.onSettingsUpdated) {
        // OS integration is best-effort: the settings document is already saved.
        try {
          await options.onSettingsUpdated(updated);
        } catch {
          // Ignore; the next launch applies the stored value again.
        }
      }
      return updated;
    },

    async setApiKey(key: string) {
      await secrets.setApiKey(key);
      // The butler holds the resolved model client, so a key write must rebuild.
      await rebuildServices(await settings.get());
    },

    async scanLocalClis() {
      return scanLocalClis();
    },

    // The native file pickers and shell.openPath live in the Electron entry
    // point; these stubs keep the contract complete for headless contexts.
    async pickVideoFiles() {
      return null;
    },
    async pickVideoFolder() {
      return null;
    },
    async pickOutputDirectory() {
      return null;
    },
    async openPath() {
      throw new Error('打开文件需要在桌面应用中使用。');
    },
    async generateVideoNotes(input, onProgress) {
      // Legacy blocking call: enqueue a deck job, stream its progress and
      // resolve with the course that the job produced.
      const job = await videoJobs.enqueue({
        videoPaths: input.videoPaths,
        ...(input.outputDir !== undefined ? { outputDir: input.outputDir } : {})
      });
      const unsubscribe = videoJobs.onChanged((jobs) => {
        const current = jobs.find((entry) => entry.id === job.id);
        if (!current || current.status !== 'running') return;
        const index = current.lessons.findIndex((lesson) => lesson.status === 'running');
        if (index < 0) return;
        const lesson = current.lessons[index]!;
        onProgress?.({
          videoIndex: index,
          videoCount: current.lessons.length,
          videoPath: lesson.videoPath,
          stage: stageForStep(lesson.step),
          message: lesson.message ?? ''
        });
      });
      try {
        const settled = await videoJobs.settled(job.id);
        if (settled.status === 'cancelled') throw new Error('任务已取消。');
        const course = await videoNotes.refreshIndex(settled.outputDir, settled.videoPaths);
        return {
          outputDir: settled.outputDir,
          indexPath: course.indexPath,
          lessons: course.lessons,
          failures: settled.lessons
            .filter((lesson) => lesson.status === 'failed')
            .map((lesson) => ({
              videoPath: lesson.videoPath,
              message: lesson.message ?? '生成失败。'
            }))
        };
      } finally {
        unsubscribe();
      }
    },
    async enqueueVideoNotes(input) {
      return videoJobs.enqueue(input);
    },
    async estimateVideoNotes(input) {
      return videoJobs.estimate(input);
    },
    async listVideoJobs() {
      return videoJobs.list();
    },
    async cancelVideoJob(id) {
      return videoJobs.cancel(id);
    },
    async resumeVideoJob(id) {
      return videoJobs.resume(id);
    },
    async retryVideoLesson(input) {
      return videoJobs.retryLesson(input.jobId, input.videoPath);
    },
    async removeVideoJob(id) {
      await videoJobs.remove(id);
    },
    onVideoJobsChanged(listener) {
      return videoJobs.onChanged(listener);
    },

    async listWorkspaces() {
      return (await getServices()).workspace.listWorkspaces();
    },
    async createWorkspace(input) {
      return (await getServices()).workspace.createWorkspace(input);
    },
    async updateWorkspace(input) {
      const workspace = (await getServices()).workspace;
      if (!workspace.updateWorkspace) throw new Error('当前存储不支持更新项目。');
      return workspace.updateWorkspace(input);
    },
    async deleteWorkspace(workspaceId) {
      const workspace = (await getServices()).workspace;
      if (!workspace.deleteWorkspace) throw new Error('当前存储不支持删除项目。');
      return workspace.deleteWorkspace(workspaceId);
    },
    async getWorkspaceSnapshot(workspaceId) {
      return (await getServices()).workspace.getWorkspaceSnapshot(workspaceId);
    },
    async createTask(input) {
      return (await getServices()).workspace.createTask(input);
    },
    async updateWorkspaceTask(input) {
      const services = await getServices();
      const task = await services.workspace.updateWorkspaceTask(input);
      if (task.planId && task.planWeekId && task.planItemId) {
        // Keep the long plan in step with today's checkbox instead of
        // maintaining a second, drifting copy of the same fact.
        try {
          await services.longPlans.setItemDone({
            planId: task.planId,
            weekId: task.planWeekId,
            itemId: task.planItemId,
            kind: 'day',
            done: task.status === 'done'
          });
        } catch {
          // The task write stays authoritative even if the plan moved.
        }
      }
      if (task.status === 'done') {
        // Knowledge linking is additive metadata; the task write is authoritative.
        try {
          await services.knowledge.linkTask(task);
        } catch {
          // Keep the persisted task.
        }
      }
      return task;
    },
    async deleteTask(input) {
      const workspace = (await getServices()).workspace;
      if (!workspace.deleteTask) throw new Error('当前存储不支持删除任务。');
      return workspace.deleteTask(input);
    },
    async createNote(input) {
      const services = await getServices();
      const note = await services.workspace.createNote(input);
      try {
        await services.knowledge.linkNote(note);
      } catch {
        // Keep the persisted note.
      }
      return note;
    },
    async updateNote(input) {
      const services = await getServices();
      const note = await services.workspace.updateNote(input);
      try {
        await services.knowledge.linkNote(note);
      } catch {
        // Keep the persisted note.
      }
      return note;
    },
    async deleteNote(input) {
      const workspace = (await getServices()).workspace;
      if (!workspace.deleteNote) throw new Error('当前存储不支持删除笔记。');
      return workspace.deleteNote(input);
    },
    async getMemory(workspaceId) {
      return (await getServices()).workspace.getMemory(workspaceId);
    },
    async getReminders() {
      return (await getServices()).workspace.getReminders();
    },
    async createReminder(input) {
      const workspace = (await getServices()).workspace;
      if (!workspace.createReminder) throw new Error('当前存储不支持提醒。');
      return workspace.createReminder(input);
    },
    async updateReminder(input) {
      const workspace = (await getServices()).workspace;
      if (!workspace.updateReminder) throw new Error('当前存储不支持提醒。');
      return workspace.updateReminder(input);
    },
    async deleteReminder(input) {
      const workspace = (await getServices()).workspace;
      if (!workspace.deleteReminder) throw new Error('当前存储不支持提醒。');
      return workspace.deleteReminder(input);
    },
    async submitReview(input) {
      const services = await getServices();
      await services.workspace.submitReview(input);
      try {
        await services.knowledge.linkReview({
          ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
          date: input.date,
          answers: input.answers
        });
      } catch {
        // Keep the persisted review; knowledge evidence can be linked later.
      }
      // Memory synthesis is best-effort: the review record is authoritative and
      // must not be lost if the model (or memory file) fails.
      if (input.workspaceId !== undefined && input.answers?.skipped !== true) {
        try {
          await services.memory.synthesizeFromReview({
            workspaceId: input.workspaceId,
            date: input.date,
            answers: input.answers
          });
        } catch {
          // Keep the persisted review; a later synthesis can retry.
        }
      }
    },
    async listReviews(input) {
      return readReviews(input);
    },
    /**
     * Open promises for the notification center. Read-only and cheap: the
     * butler keeps writing them, this only projects the display fields.
     */
    async listPendingCommitments(input: { byDate: string }): Promise<CommitmentSummary[]> {
      const date = input?.byDate;
      if (typeof date !== 'string' || date.trim().length === 0) {
        throw new Error('日期不能为空。');
      }
      const pending = await (await getServices()).commitments.pending(date);
      return pending.map(summarizeCommitment);
    },
    /**
     * The reminders page projection: open promises by due date, optionally with
     * closed entries appended. Read-only; acting on one uses the channel below.
     */
    async listCommitments(input?: ListCommitmentsInput): Promise<CommitmentSummary[]> {
      return (await getServices()).commitments.listSummaries({
        ...(input?.includeResolved !== undefined
          ? { includeResolved: input.includeResolved }
          : {})
      });
    },
    /**
     * 改期 / 放下 / 完成, all through the existing `resolve` semantics. A
     * reschedule keeps the entry open with the new date; the other two close it.
     */
    async resolveCommitmentEntry(
      input: ResolveCommitmentEntryInput
    ): Promise<CommitmentSummary> {
      const service = (await getServices()).commitments;
      if (input.action === 'reschedule') {
        return summarizeCommitment(
          await service.resolve({ id: input.id, newDue: input.due })
        );
      }
      return summarizeCommitment(
        await service.resolve({
          id: input.id,
          outcome: input.action === 'done' ? 'done' : 'dropped'
        })
      );
    },
    /** Weeks from this week on, newest first; older weeks are not shown. */
    async listWeekAvailability() {
      const monday = mondayOfLocalDate(today());
      const records = await (await getServices()).weekAvailability.list();
      return records
        .filter((record) => record.weekStart >= monday)
        .sort((a, b) => b.weekStart.localeCompare(a.weekStart))
        .map((record) => ({
          weekStart: record.weekStart,
          busyDates: [...record.busyDates],
          ...(record.note ? { note: record.note } : {})
        }));
    },
    async clearWeekAvailability(input: { weekStart: string }): Promise<void> {
      await (await getServices()).weekAvailability.clear(input.weekStart);
    },
    async planWorkspace(input) {
      const services = await getServices();
      // The plan's day is resolved once and handed to both the busy-day read
      // and the planner, so the two can never disagree across a midnight
      // millisecond boundary when the caller omitted the date.
      const date = input.date ?? today();
      // A day the user said is especially full gets one small task instead of
      // a normal-sized plan — but only when this call does not pin the minutes
      // itself. The read is shared with the plan_workspace tool (`busyDayMinutes`)
      // and best-effort: a broken record never blocks planning.
      const weekAvailabilityMinutes =
        input.availableMinutes === undefined
          ? await busyDayMinutes(services.weekAvailability, date)
          : undefined;
      return services.planner.plan({
        ...input,
        date,
        ...(weekAvailabilityMinutes !== undefined ? { weekAvailabilityMinutes } : {})
      });
    },
    async listLongPlans(workspaceId) {
      return (await getServices()).longPlans.list(workspaceId);
    },
    async getLongPlan(planId) {
      return (await getServices()).longPlans.get(planId);
    },
    async createLongPlan(input) {
      return (await getServices()).longPlans.create(input);
    },
    async updateLongPlan(input) {
      return (await getServices()).longPlans.update(input);
    },
    async recalibrateLongPlan(input) {
      return (await getServices()).longPlans.recalibrate(input);
    },
    async setLongPlanItemDone(input) {
      return (await getServices()).longPlans.setItemDone(input);
    },
    async deleteLongPlan(planId) {
      await (await getServices()).longPlans.delete(planId);
    },
    async listPracticeSets(workspaceId) {
      return (await getServices()).practice.listSets(workspaceId);
    },
    async getPracticeSet(id) {
      return (await getServices()).practice.getSet(id);
    },
    async createPracticeSet(input) {
      return (await getServices()).practice.createSet(input);
    },
    async updatePracticeSet(input) {
      const practice = (await getServices()).practice;
      if (!practice.updateSet) throw new Error('当前存储不支持修改练习集。');
      return practice.updateSet(input);
    },
    async deletePracticeSet(input) {
      const practice = (await getServices()).practice;
      if (!practice.deleteSet) throw new Error('当前存储不支持删除练习集。');
      return practice.deleteSet(input);
    },
    async reviewPracticeMistake(input) {
      const practice = (await getServices()).practice;
      if (!practice.reviewMistake) throw new Error('当前存储不支持复习错题。');
      return practice.reviewMistake(input);
    },
    async setPracticeMistakeResolved(input) {
      const practice = (await getServices()).practice;
      if (!practice.setMistakeResolved) throw new Error('当前存储不支持更新错题。');
      return practice.setMistakeResolved(input);
    },
    async submitPracticeAnswer(input) {
      return (await getServices()).practice.submitAnswer(input);
    },
    async submitPracticeShortAnswer(input) {
      return (await getServices()).practice.submitShortAnswer(input);
    },
    async getPracticeMistakes(workspaceId) {
      return (await getServices()).practice.getMistakes(workspaceId);
    },
    async getPracticeDue(input) {
      return (await getServices()).practice.getDue(input.workspaceId, input.date);
    },
    async listPracticeAttempts(workspaceId) {
      return (await getServices()).practice.listAttempts(workspaceId);
    },
    async exportMistakeSheet(input) {
      const practice = (await getServices()).practice;
      if (!practice.exportMistakeSheet) throw new Error('当前存储不支持导出复习单。');
      return practice.exportMistakeSheet(input);
    },
    async setPracticeMistakeCause(input) {
      const practice = (await getServices()).practice;
      if (!practice.setMistakeCause) throw new Error('当前存储不支持保存错因。');
      return practice.setMistakeCause(input);
    },
    async archiveResolvedPracticeMistakes(input) {
      const practice = (await getServices()).practice;
      if (!practice.archiveResolvedMistakes) throw new Error('当前存储不支持清空已掌握。');
      return practice.archiveResolvedMistakes(input);
    },
    async listArchivedPracticeMistakes(workspaceId) {
      const practice = (await getServices()).practice;
      if (!practice.listArchivedMistakes) throw new Error('当前存储不支持读取归档。');
      return practice.listArchivedMistakes(workspaceId);
    },
    async restorePracticeMistake(input) {
      const practice = (await getServices()).practice;
      if (!practice.restoreArchivedMistake) throw new Error('当前存储不支持恢复归档错题。');
      return practice.restoreArchivedMistake(input);
    },
    async listMemory(workspaceId) {
      return (await getServices()).memory.list(workspaceId);
    },
    async synthesizeMemory(input) {
      return (await getServices()).memory.synthesizeFromReview(input);
    },
    async getMemoryProfile(workspaceId) {
      return (await getServices()).memory.getProfile(workspaceId);
    },
    async updateMemory(input) {
      const memory = (await getServices()).memory;
      if (!memory.updateRecord) throw new Error('当前存储不支持编辑记忆。');
      return memory.updateRecord(input);
    },
    async createMemory(input) {
      const memory = (await getServices()).memory;
      if (!memory.createRecord) throw new Error('当前存储不支持新增记忆。');
      return memory.createRecord(input);
    },
    async deleteMemory(input) {
      const memory = (await getServices()).memory;
      if (!memory.deleteRecord) throw new Error('当前存储不支持编辑记忆。');
      await memory.deleteRecord(input);
    },
    async listProfile() {
      return (await getServices()).profile.list();
    },
    async createProfileEntry(input) {
      return (await getServices()).profile.create(input);
    },
    async updateProfileEntry(input) {
      return (await getServices()).profile.update(input);
    },
    async deleteProfileEntry(input) {
      await (await getServices()).profile.delete(input);
    },
    async listKnowledgeTopics(workspaceId) {
      return (await getServices()).knowledge.list(workspaceId);
    },
    async createKnowledgeTopic(input) {
      return (await getServices()).knowledge.create(input);
    },
    async updateKnowledgeTopic(input) {
      return (await getServices()).knowledge.update(input);
    },
    async deleteKnowledgeTopic(id) {
      await (await getServices()).knowledge.delete(id);
    },
    async mergeKnowledgeTopics(input) {
      const knowledge = (await getServices()).knowledge;
      if (!knowledge.merge) throw new Error('当前存储不支持合并知识主题。');
      return knowledge.merge(input);
    },
    async getKnowledgeNote(topicId) {
      return (await getServices()).knowledge.getNote(topicId);
    },
    async saveKnowledgeNote(input) {
      return (await getServices()).knowledge.saveNote(input);
    },
    async getKnowledgeBacklinks(topicId) {
      return (await getServices()).knowledge.getBacklinks(topicId);
    },
    async searchWorkspace(input) {
      return (await getServices()).search.search(input.workspaceId, input.query, input.limit);
    },
    async searchAll(input) {
      return (await getServices()).search.searchAll(input.query, input.limit);
    },
    async rebuildSearchIndex() {
      await (await getServices()).search.rebuild();
    },
    async listConversations() {
      return conversationStore.list();
    },
    async getConversation(id) {
      return conversationStore.get(id);
    },
    async createConversation(input) {
      return conversationStore.create(input);
    },
    async appendConversationMessage(id, message) {
      return conversationStore.appendMessage(id, message);
    },
    async deleteConversation(id) {
      await conversationStore.delete(id);
    },
    async renameConversation(id, title) {
      return conversationStore.rename(id, title);
    },
    async setConversationPinned(id, pinned) {
      return conversationStore.setPinned(id, pinned);
    },
    async truncateConversationMessages(id, keepCount) {
      return conversationStore.truncateMessages(id, keepCount);
    },
    async searchConversations(query) {
      return conversationStore.search(query);
    },
    async setConversationModel(id, model) {
      return conversationStore.setModel(id, model);
    },
    async setConversationPermissions(id, permissions) {
      return conversationStore.setPermissions(id, permissions);
    },
    async getUsageSummary(days) {
      const requested =
        typeof days === 'number' && Number.isFinite(days) ? Math.trunc(days) : 7;
      const windowDays = Math.min(90, Math.max(1, requested));
      const [entries, current] = await Promise.all([usageStore.list(), settings.get()]);
      const summary = summarizeUsage(entries, windowDays, today());
      return {
        ...summary,
        estimatedCost: estimateUsageCost(
          summary.totals,
          current.budget.inputPricePerMillion,
          current.budget.outputPricePerMillion
        )
      };
    },
    async clearUsage() {
      await usageStore.clear();
    },
    async getFocusSnapshot() {
      return focusSnapshots.get();
    },
    async setFocusSnapshot(input) {
      await focusSnapshots.set(input);
    },
    onConversationOpened() {
      return () => undefined;
    },
    onConversationChanged() {
      // No-op here: this in-context api object has no windows to notify. The
      // electron entry point wires the real emitter via createAppContext's
      // `onConversationChanged` option (item 66 P2-6).
      return () => undefined;
    },
    async send(input: SendMessageInput) {
      return (await getServices()).butler.send(input);
    },
    async stream(input, onEvent, options) {
      return (await getServices()).butler.stream(input, onEvent, options);
    },
    async cancelStream() {
      // Cancellation is handled by the IPC stream registry.
    }
  };

  const context: AppContext = {
    api,
    state,
    settings,
    focusSnapshots,
    secrets,
    videoNotes,
    videoJobs,
    conversationStore,
    usage: usageStore,
    get workspace() {
      if (!active) throw new Error('项目服务尚未初始化。');
      return active.workspace;
    },
    get butler() {
      if (!active) throw new Error('阿咲服务尚未初始化。');
      return active.butler;
    },
    get practice() {
      if (!active) throw new Error('练习服务尚未初始化。');
      return active.practice;
    },
    get memory() {
      if (!active) throw new Error('记忆服务尚未初始化。');
      return active.memory;
    },
    get profile() {
      if (!active) throw new Error('个人档案服务尚未初始化。');
      return active.profile;
    },
    get knowledge() {
      if (!active) throw new Error('知识库服务尚未初始化。');
      return active.knowledge;
    },
    get planner() {
      if (!active) throw new Error('计划服务尚未初始化。');
      return active.planner;
    },
    get longPlans() {
      if (!active) throw new Error('长期计划服务尚未初始化。');
      return active.longPlans;
    },
    get checkIns() {
      if (!active) throw new Error('检查服务尚未初始化。');
      return active.checkIns;
    },
    get commitments() {
      if (!active) throw new Error('承诺服务尚未初始化。');
      return active.commitments;
    },
    get search() {
      if (!active) throw new Error('搜索服务尚未初始化。');
      return active.search;
    },
    async refreshServices() {
      await rebuildServices(await settings.get());
    },
    async dispose() {
      videoJobs.dispose();
      if (!active) return;
      const current = active;
      active = null;
      await current.dispose();
    }
  };

  return context;
}
