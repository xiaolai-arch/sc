import { useCallback, useEffect, useRef, useState } from 'react';
import {
  formatLocalDate,
  isLocalDateTimeSeconds,
  localDaysBetween
} from '../../shared/date';
import { friendlyErrorMessage } from '../../shared/errors';
import {
  BACKUP_CARRIES_NOUNS,
  backupCopiedLabel,
  MIGRATION_STEP_LINE_SETTINGS_ADOPTED
} from '../../shared/backup-copy';
import { isBackupDirectoryValid } from '../../shared/ipc';
import {
  MAX_ACCOUNTABILITY_NAME,
  type BackupSettings,
  type LocalCliAgent,
  type LocalCliEffort,
  type NotificationSettings,
  type ProviderConfig
} from '../../shared/types';
import type {
  LocalCliEntry,
  LocalCliFeature,
  LocalCliModelOption
} from '../../shared/local-cli';
import type { UsageDay, UsageSummary } from '../../shared/usage';
import {
  loadThemePreference,
  setThemePreference,
  type ThemePreference
} from '../theme';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { CheckIcon } from '../ui/icons';
import { Input } from '../ui/Input';
import { Label } from '../ui/Label';
import { Select } from '../ui/Select';
import {
  catalogOptions,
  inheritModelLabel,
  localCliModels,
  optionLabel,
  useLocalCliModels
} from '../local-cli-models';

type SettingsPageProps = {
  onClose: () => void;
  embedded?: boolean;
  /** Full-page mode: the surrounding page owns the heading and back button. */
  page?: boolean;
  /** Whether the Electron/browser session already holds a stored key. */
  hasApiKey?: boolean;
  /** Reports unsaved edits so the shell can guard navigation. */
  onDirtyChange?: (dirty: boolean) => void;
};

const providerLabels: Record<ProviderConfig['kind'], string> = {
  anthropic: 'Anthropic',
  'openai-compatible': 'OpenAI 兼容',
  ollama: 'Ollama',
  'local-cli': '本地 CLI agent'
};

const cliAgents: LocalCliAgent[] = ['codex', 'claude', 'zcode', 'opencode'];

const cliAgentLabels: Record<LocalCliAgent, string> = {
  codex: 'Codex',
  claude: 'Claude Code',
  zcode: 'ZCode',
  opencode: 'OpenCode'
};

const cliFeatureLabels: Record<LocalCliFeature, string> = {
  streaming: '流式',
  reasoning: '思考',
  'native-tools': '原生工具',
  web: '联网',
  sessions: '会话',
  mcp: 'MCP',
  skills: '技能',
  models: '模型列表',
  images: '图片',
  sandbox: '沙箱'
};

const cliModelOriginLabels: Record<LocalCliModelOption['origin'], string> = {
  config: '本机配置',
  catalog: '模型目录',
  alias: '别名',
  mapping: '环境映射',
  cli: 'CLI 列表'
};

const CUSTOM_MODEL_VALUE = '__custom__';

/**
 * 设置页数据去向文案（spec「设置页数据去向文案」，2026-11-28 主人裁定 A：
 * 两句缺一不可）。渲染条件必须是精确条件——第一句只对**远端** provider
 * （anthropic / openai-compatible）；ollama 默认走本机 127.0.0.1、local-cli
 * 是本机子进程，都不是远端，**不能**用「非 local-cli」近似（会把 ollama 误报）。
 */
const REMOTE_DATA_NOTICE = '使用该模型时，对话内容与所选项目的片段会发送到其服务方';
const NATIVE_TOOLS_DATA_NOTICE = '该模式允许 CLI 自行读写本库与联网，不受片段边界约束';

/** Four questions a settings page must answer, with a jump to each answer. */
const SETTINGS_GROUPS: Array<{ label: string; target: string }> = [
  { label: '本机 AI', target: 'settings-model-section' },
  { label: '提醒与后台', target: 'settings-notifications' },
  { label: '个人与外观', target: 'settings-profile-section' },
  { label: '数据与备份', target: 'settings-backup' }
];

const THEME_OPTIONS: Array<{ value: ThemePreference; label: string }> = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' }
];

/** A saved key belongs to one endpoint; changing it requires re-entry. */
function providerEndpoint(provider: ProviderConfig): string {
  if (provider.kind === 'anthropic') return 'anthropic';
  if (provider.kind === 'local-cli') return `local-cli:${provider.agent}`;
  return `${provider.kind}:${provider.baseURL}`;
}

/** One-line provider state for the collapsed API panel's summary. */
function providerSummary(kind: ProviderConfig['kind'], agent: LocalCliAgent): string {
  if (kind === 'local-cli') return `当前使用：${cliAgentLabels[agent]}（本机 CLI）`;
  if (kind === 'anthropic') return '当前使用：Anthropic API';
  if (kind === 'openai-compatible') return '当前使用：OpenAI 兼容 API';
  return '当前使用：Ollama';
}

function cliAuthLabel(entry: LocalCliEntry): string {
  if (entry.auth === 'ready') return '已登录';
  if (entry.auth === 'missing') return '未登录';
  return '登录状态未知';
}

function cliAuthClass(entry: LocalCliEntry): string {
  if (entry.auth === 'ready') {
    return 'text-[#1d7a36] dark:text-[#7ee787]';
  }
  if (entry.auth === 'missing') {
    return 'text-[#b25000] dark:text-[#ffa657]';
  }
  return 'text-gray-500 dark:text-[#a1a1a6]';
}

/**
 * The 「上次备份：…」 label for a stored timestamp: `今天 HH:mm` for a same-day
 * export, otherwise `N 天前`. Null when the record is unreadable, so the
 * status line can say 「从未备份过。」 instead of a wrong fact.
 */
function backupAgeLabel(lastBackupAt: string, today: string): string | null {
  if (!isLocalDateTimeSeconds(lastBackupAt)) return null;
  const days = localDaysBetween(lastBackupAt.slice(0, 10), today);
  // Same-day shows the clock time; a skewed-future stamp still reads as today.
  if (days <= 0) return `今天 ${lastBackupAt.slice(11, 16)}`;
  return `${days} 天前`;
}

/** The 「上次成功：…」 label; days only, so today is just 「今天」。 */
function backupSuccessLabel(lastBackupAt: string, today: string): string | null {
  if (!isLocalDateTimeSeconds(lastBackupAt)) return null;
  const days = localDaysBetween(lastBackupAt.slice(0, 10), today);
  if (days <= 0) return '今天';
  return `${days} 天前`;
}

/**
 * The parent folder of a backup folder path, for the one-time auto-backup ask
 * ("每周备份到同一个文件夹"). The renderer has no node:path; both separators
 * are accepted and a separator-less path is returned unchanged.
 */
function parentDirectory(path: string): string {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return cut > 0 ? path.slice(0, cut) : path;
}

export function SettingsPage({
  onClose,
  embedded = false,
  page = false,
  hasApiKey = false,
  onDirtyChange
}: SettingsPageProps) {
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [kind, setKind] = useState<ProviderConfig['kind']>('anthropic');
  const [savedProvider, setSavedProvider] = useState<ProviderConfig | null>(null);
  const [model, setModel] = useState('');
  const [baseURL, setBaseURL] = useState('');
  const [cliAgent, setCliAgent] = useState<LocalCliAgent>('codex');
  const [cliCommand, setCliCommand] = useState('codex');
  const [cliEffort, setCliEffort] = useState<LocalCliEffort | ''>('');
  const [cliIsolate, setCliIsolate] = useState(false);
  const [cliNativeTools, setCliNativeTools] = useState(false);
  const [modelCustom, setModelCustom] = useState(false);
  const [testingCli, setTestingCli] = useState(false);
  // The scan is shared with the chat model picker: one source, one process spawn.
  const cliModels = useLocalCliModels();
  const cliScan = cliModels.scan;
  const cliScanning = cliModels.loading;
  const cliScanError = cliModels.error;
  const [apiKey, setApiKey] = useState('');
  const [keyConfigured, setKeyConfigured] = useState<boolean | null>(hasApiKey);
  const [confirmClearKey, setConfirmClearKey] = useState(false);
  const [clearingKey, setClearingKey] = useState(false);
  // The API panel holds provider selection and credentials. It starts closed so
  // the common local-CLI case stays uncluttered, but opens for an API provider.
  const [apiAdvancedOpen, setApiAdvancedOpen] = useState(false);

  const [sessions, setSessions] = useState('4');
  const [tokens, setTokens] = useState('200000');
  const [inputPrice, setInputPrice] = useState('0');
  const [outputPrice, setOutputPrice] = useState('0');
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [usageError, setUsageError] = useState<string | null>(null);
  const [confirmClearUsage, setConfirmClearUsage] = useState(false);
  const [clearingUsage, setClearingUsage] = useState(false);
  const [theme, setTheme] = useState<ThemePreference>(() => loadThemePreference());
  const [exportingBackup, setExportingBackup] = useState(false);
  const [restoringBackup, setRestoringBackup] = useState(false);
  const [restoreSafetyPath, setRestoreSafetyPath] = useState<string | null>(null);
  const [backupStatus, setBackupStatus] = useState<{
    kind: 'success' | 'canceled' | 'error';
    message: string;
    /** Second line of an export success: what the backup actually carried. */
    detail?: string;
  } | null>(null);
  // The persisted last-backup facts; written by the export flow in the main
  // process, so the page only reads and refreshes them.
  const [backupInfo, setBackupInfo] = useState<BackupSettings | null>(null);
  // item 66 P2-2: whether the stored auto-backup directory failed the stat
  // check (missing, or replaced by a file). In-app line only — no popup, no
  // toast, no new notification channel (item 52). null-safe: a bridge without
  // the stat channel simply never shows the warning.
  const [autoDestinationInvalid, setAutoDestinationInvalid] = useState(false);
  // Why this session's export failed. A failure from before this session (an
  // auto backup) falls back to the persisted `lastBackupError` reason.
  const [backupFailureReason, setBackupFailureReason] = useState<string | null>(null);
  // The weekly auto-backup switch saves immediately (not through 保存设置),
  // like the export facts it sits beside.
  const [autoBackupEnabled, setAutoBackupEnabled] = useState(false);
  const [autoBackupBusy, setAutoBackupBusy] = useState(false);
  // The one-time ask after the first successful manual export. `destination`
  // is the parent folder of the export just made, so 「每周备份」 can store it.
  const [autoBackupAsk, setAutoBackupAsk] = useState<{ destination: string } | null>(null);
  const [notifications, setNotifications] = useState<NotificationSettings>({
    enabled: true,
    morning: '08:00',
    evening: '21:30',
    weekly: '20:00',
    weeklyEnabled: true,
    behindSchedule: '20:30',
    behindScheduleEnabled: true,
    dndStart: '23:00',
    dndEnd: '07:30'
  });
  const [launchAtLogin, setLaunchAtLogin] = useState(false);
  const [strictMastery, setStrictMastery] = useState(false);
  const [displayName, setDisplayName] = useState('xiaolai');
  // The local accountability name: '' means off, and clearing the input turns
  // the feature off everywhere (nothing else persists the name).
  const [accountabilityName, setAccountabilityName] = useState('');
  // Opt-in: the Sunday review appends one line about the last export. Off
  // (absent) by default; saved through the normal 保存 flow.
  const [backupAgeLine, setBackupAgeLine] = useState(false);
  const baselineRef = useRef<string | null>(null);
  const [dirty, setDirty] = useState(false);

  function formSnapshot(apiKeyValue = apiKey): string {
    return JSON.stringify([
      kind,
      model,
      baseURL,
      cliAgent,
      cliCommand,
      cliEffort,
      cliIsolate,
      cliNativeTools,
      sessions,
      tokens,
      inputPrice,
      outputPrice,
      notifications,
      launchAtLogin,
      strictMastery,
      displayName,
      accountabilityName,
      backupAgeLine,
      apiKeyValue
    ]);
  }

  useEffect(() => {
    if (!loaded) return;
    const current = formSnapshot();
    if (baselineRef.current === null) {
      baselineRef.current = current;
      setDirty(false);
      return;
    }
    setDirty(current !== baselineRef.current);
  }, [
    loaded,
    kind,
    model,
    baseURL,
    cliAgent,
    cliCommand,
    cliEffort,
    cliIsolate,
    cliNativeTools,
    sessions,
    tokens,
    inputPrice,
    outputPrice,
    notifications,
    launchAtLogin,
    strictMastery,
    displayName,
    accountabilityName,
    backupAgeLine,
    apiKey
  ]);

  useEffect(() => {
    if (dirty) setStatus(null);
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  const [saving, setSaving] = useState(false);
  const [saveRecoveryRequired, setSaveRecoveryRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const runCliScan = useCallback(async () => {
    await localCliModels.load(true);
  }, []);

  const load = useCallback(async () => {
    const api = window.studyCoach;
    if (!api) {
      setLoadError('应用桥接不可用，请刷新页面重试。');
      setLoaded(true);
      return;
    }
    setLoadError(null);
    try {
      const usagePromise: Promise<UsageSummary | null> =
        typeof api.getUsageSummary === 'function'
          ? api.getUsageSummary(7).catch((cause: unknown) => {
              setUsageError(friendlyErrorMessage(cause, '用量读取失败。'));
              return null;
            })
          : Promise.resolve(null);
      const [value, usageSummary, bootstrap] = await Promise.all([
        api.getSettings(),
        usagePromise,
        typeof api.getBootstrap === 'function'
          ? api.getBootstrap().catch(() => null)
          : Promise.resolve(null)
      ]);
      // Older bridges do not report the actual secret status for local CLI.
      setKeyConfigured(
        bootstrap?.storedApiKey ??
          (typeof api.getBootstrap === 'function' || value.provider.kind === 'local-cli'
            ? null
            : hasApiKey)
      );
      setSavedProvider(value.provider);
      setKind(value.provider.kind);
      // An API user must land on the credentials they configured, not on a
      // collapsed panel that looks like the local-CLI default.
      setApiAdvancedOpen(value.provider.kind !== 'local-cli');
      setModel(value.provider.model ?? '');
      setBaseURL('baseURL' in value.provider ? value.provider.baseURL : '');
      if (value.provider.kind === 'local-cli') {
        setCliAgent(value.provider.agent);
        setCliCommand(value.provider.command ?? value.provider.agent);
        setCliEffort(value.provider.effort ?? '');
        setCliIsolate(value.provider.isolate === true);
        setCliNativeTools(value.provider.nativeTools === true);
      }
      setSessions(String(value.budget.proactiveSessionsPerDay));
      setTokens(String(value.budget.dailyTokens));
      setInputPrice(String(value.budget.inputPricePerMillion ?? 0));
      setOutputPrice(String(value.budget.outputPricePerMillion ?? 0));
      setUsage(usageSummary);
      setNotifications({
        enabled: value.notifications.enabled ?? true,
        morning: value.notifications.morning ?? '08:00',
        evening: value.notifications.evening ?? '21:30',
        weekly: value.notifications.weekly ?? '20:00',
        weeklyEnabled: value.notifications.weeklyEnabled ?? true,
        behindSchedule: value.notifications.behindSchedule ?? '20:30',
        behindScheduleEnabled: value.notifications.behindScheduleEnabled ?? true,
        dndStart: value.notifications.dndStart ?? '23:00',
        dndEnd: value.notifications.dndEnd ?? '07:30'
      });
      setLaunchAtLogin(value.launchAtLogin);
      setStrictMastery(value.strictMastery === true);
      setDisplayName(value.displayName?.trim() || 'xiaolai');
      setAccountabilityName(value.accountabilityName ?? '');
      setBackupAgeLine(value.backup?.ageLineEnabled === true);
      setAutoBackupEnabled(value.backup?.autoEnabled === true);
      setBackupInfo(value.backup ?? null);
      setBackupFailureReason(null);
      setLoaded(true);
    } catch (cause) {
      setLoadError(friendlyErrorMessage(cause, '加载设置失败。'));
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // item 66 P2-2: the directory is stat'ed when the card shows it (settings
  // loaded on mount) and again whenever it changes (the picker's refresh
  // rewrites `backupInfo`). Keyed on the path string, so both timings are the
  // same effect and a stale answer can never outlive the path it checked.
  const autoDestinationPath = backupInfo?.autoDestination ?? null;
  useEffect(() => {
    const api = window.studyCoach;
    if (!autoDestinationPath || typeof api?.statBackupDirectory !== 'function') {
      setAutoDestinationInvalid(false);
      return undefined;
    }
    let cancelled = false;
    void api
      .statBackupDirectory(autoDestinationPath)
      .then((status) => {
        if (!cancelled) setAutoDestinationInvalid(!isBackupDirectoryValid(status));
      })
      .catch(() => {
        // A failed check is not evidence of a broken directory; the line
        // hides and the next render/pick retries.
        if (!cancelled) setAutoDestinationInvalid(false);
      });
    return () => {
      cancelled = true;
    };
  }, [autoDestinationPath]);

  useEffect(() => {
    if (!loaded || kind !== 'local-cli') return;
    // The store owns caching: a scan from another bridge is discarded and
    // replaced, so this is cheap after the first load.
    void localCliModels.load();
  }, [loaded, kind]);

  function updateKind(next: ProviderConfig['kind']) {
    if (next === kind) return;
    setApiKey('');
    setKind(next);
    if (next === 'ollama') {
      setBaseURL('http://127.0.0.1:11434/v1');
    } else if (kind === 'ollama' && baseURL === 'http://127.0.0.1:11434/v1') {
      setBaseURL('');
    }
    if (next === 'local-cli' && !cliCommand.trim()) {
      setCliCommand(cliAgent);
    }
  }

  function changeCliAgent(next: LocalCliAgent) {
    if (next === cliAgent) return;
    setApiKey('');
    setCliAgent(next);
    setCliCommand(next);
    setCliNativeTools(false);
    // A model override belongs to the agent it was chosen for; switching agents
    // starts from "inherit" instead of carrying an id the new CLI cannot parse.
    setModel('');
    setModelCustom(false);
  }

  function useCliEntry(entry: LocalCliEntry) {
    if (!entry.installed) return;
    changeCliAgent(entry.agent);
    setCliCommand(entry.command);
    setStatus(`已选择 ${entry.label}${entry.version ? ` ${entry.version}` : ''}`);
  }

  /**
   * Checks the selected CLI the way a turn would: it must be installed, and a
   * missing login is reported as such instead of a generic failure.
   */
  async function testCliConnection() {
    setTestingCli(true);
    setError(null);
    setStatus(null);
    try {
      await localCliModels.load();
      const entry = localCliModels.get(cliAgent);
      const label = cliAgentLabels[cliAgent];
      if (!entry) {
        setError(cliModels.error ?? '扫描结果里没有这个 CLI，请重新扫描。');
        return;
      }
      if (!entry.installed) {
        setError(`未检测到 ${label}${entry.installHint ? `，可以运行 ${entry.installHint}` : ''}。`);
        return;
      }
      if (entry.auth === 'ready') {
        setStatus(`${label} 已登录，可以开始对话。`);
        return;
      }
      if (entry.auth === 'missing') {
        setError(`${label} 已安装，但尚未登录，请先在终端完成登录。`);
        return;
      }
      setStatus(`${label} 已安装，但无法确认登录状态；可以先在终端试运行一次。`);
    } catch (cause) {
      setError(friendlyErrorMessage(cause, '检测本机 CLI 失败。'));
    } finally {
      setTestingCli(false);
    }
  }

  async function save() {
    const api = window.studyCoach;
    if (!api) {
      setError('应用桥接不可用，请刷新页面重试。');
      return;
    }
    setError(null);
    setStatus(null);
    const sessionsNumber = Number(sessions);
    const tokensNumber = Number(tokens);
    const inputPriceNumber = Number(inputPrice);
    const outputPriceNumber = Number(outputPrice);
    const trimmedDisplayName = displayName.trim();
    if (!trimmedDisplayName) {
      setError('请填写称呼。');
      return;
    }
    const trimmedAccountabilityName = accountabilityName.trim();
    if ([...trimmedAccountabilityName].length > MAX_ACCOUNTABILITY_NAME) {
      setError(`问责对象不能超过 ${MAX_ACCOUNTABILITY_NAME} 字。`);
      return;
    }
    if (kind !== 'local-cli' && !model.trim()) {
      setError('请填写模型名称。');
      return;
    }    if ((kind === 'openai-compatible' || kind === 'ollama') && !baseURL.trim()) {
      setError('请填写 Base URL。');
      return;
    }
    if (kind === 'local-cli' && !cliCommand.trim()) {
      setError('请填写本地 CLI 命令。');
      return;
    }
    if (!Number.isInteger(sessionsNumber) || sessionsNumber < 0) {
      setError('每日主动会话次数需为非负整数。');
      return;
    }
    if (!Number.isInteger(tokensNumber) || tokensNumber < 0) {
      setError('每日 token 上限需为非负整数。');
      return;
    }
    if (!Number.isFinite(inputPriceNumber) || inputPriceNumber < 0) {
      setError('输入价格需为非负数字。');
      return;
    }
    if (!Number.isFinite(outputPriceNumber) || outputPriceNumber < 0) {
      setError('输出价格需为非负数字。');
      return;
    }
    setSaving(true);
    try {
      const provider: ProviderConfig =
        kind === 'anthropic'
          ? { kind, model }
          : kind === 'local-cli'
            ? {
                kind,
                agent: cliAgent,
                command: cliCommand.trim(),
                ...(cliAgent !== 'zcode' && model.trim() ? { model: model.trim() } : {}),
                ...(cliAgent === 'codex' ||
                cliAgent === 'claude' ||
                cliAgent === 'opencode'
                  ? cliEffort
                    ? { effort: cliEffort }
                    : {}
                  : {}),
                ...(cliAgent === 'claude' && cliIsolate && !cliNativeTools
                  ? { isolate: true }
                  : {}),
                ...(cliNativeTools ? { nativeTools: true } : {})
              }
            : { kind, baseURL, model };
      const endpointChanged =
        savedProvider !== null &&
        providerEndpoint(savedProvider) !== providerEndpoint(provider);
      if (endpointChanged) {
        // A key issued for the previous endpoint must never be sent to the new
        // one. Clear it before rebuilding services, then save a new key if given.
        await api.setApiKey('');
        setKeyConfigured(false);
      }
      await api.updateSettings({
        displayName: trimmedDisplayName,
        provider,
        budget: {
          proactiveSessionsPerDay: sessionsNumber,
          dailyTokens: tokensNumber,
          inputPricePerMillion: inputPriceNumber,
          outputPricePerMillion: outputPriceNumber
        },
        notifications,
        launchAtLogin,
        strictMastery,
        // '' reaches the service as an explicit clear, removing the key.
        accountabilityName: trimmedAccountabilityName,
        // Merged field-by-field: the recorded last-backup facts survive.
        backup: { ageLineEnabled: backupAgeLine }
      });
      setSavedProvider(provider);
      if (apiKey.trim()) {
        await api.setApiKey(apiKey.trim());
        setKeyConfigured(true);
      }
      setSavedProvider(provider);
      setApiKey('');
      setStatus('已保存');
      baselineRef.current = formSnapshot('');
      setDirty(false);
      // Re-price the existing summary with the just-saved prices. A refresh
      // failure must not turn the successful save into an error.
      try {
        if (typeof api.getUsageSummary === 'function') {
          setUsage(await api.getUsageSummary(7));
        }
      } catch (cause) {
        setUsageError(friendlyErrorMessage(cause, '用量读取失败。'));
      }
    } catch {
      // Both bridge calls can reject after writing (service rebuild may fail).
      // Re-read the persisted endpoint before allowing a retry, or an old key
      // could otherwise be sent to a different endpoint on that retry.
      setKeyConfigured(null);
      setApiKey('');
      try {
        const current = await api.getSettings();
        setSavedProvider(current.provider);
        setError('保存未完成：部分设置可能已生效，密钥可能已被清除或保存。请检查设置并重新输入密钥后重试。');
      } catch {
        setSaveRecoveryRequired(true);
      }
    } finally {
      setSaving(false);
    }
  }

  async function clearApiKey() {
    const api = window.studyCoach;
    if (!api) return;
    if (!confirmClearKey) {
      setConfirmClearKey(true);
      return;
    }
    setClearingKey(true);
    setError(null);
    try {
      await api.setApiKey('');
      setKeyConfigured(false);
      setApiKey('');
      setConfirmClearKey(false);
      setStatus('已清除 API Key');
    } catch {
      setKeyConfigured(null);
      setConfirmClearKey(false);
      setError('清除密钥未完成，密钥可能已被清除；请重新打开设置检查。');
    } finally {
      setClearingKey(false);
    }
  }

  async function clearUsage() {
    const api = window.studyCoach;
    if (!api || typeof api.clearUsage !== 'function') return;
    setClearingUsage(true);
    setUsageError(null);
    try {
      await api.clearUsage();
      setConfirmClearUsage(false);
      if (typeof api.getUsageSummary === 'function') {
        setUsage(await api.getUsageSummary(7));
      }
    } catch (cause) {
      setUsageError(friendlyErrorMessage(cause, '清空用量失败，请重试。'));
    } finally {
      setClearingUsage(false);
    }
  }

  function chooseTheme(preference: ThemePreference) {
    setTheme(preference);
    setThemePreference(preference);
  }

  /**
   * Re-reads the last-backup facts the main process just recorded. Best-effort:
   * the status line must never turn a finished export into an error, and a
   * failed read keeps the previous facts. Returns the fresh facts so callers
   * can decide the one-time auto-backup ask from what is really stored.
   */
  async function refreshBackupInfo(): Promise<BackupSettings | null> {
    const api = window.studyCoach;
    if (!api || typeof api.getSettings !== 'function') return null;
    try {
      const backup = (await api.getSettings()).backup ?? null;
      setBackupInfo(backup);
      return backup;
    } catch {
      // Keep the previous status line.
      return backupInfo;
    }
  }

  async function exportBackup() {
    const api = window.studyCoach;
    if (!api || typeof api.exportBackup !== 'function') {
      setBackupStatus({ kind: 'error', message: '当前版本不支持导出备份。' });
      return;
    }
    setExportingBackup(true);
    setBackupStatus(null);
    try {
      const result = await api.exportBackup();
      if (result === null) {
        setBackupStatus({ kind: 'canceled', message: '已取消' });
      } else {
        // First line stays the destination; the second lists what was copied.
        const copiedDetail = backupCopiedLabel(result.copied);
        setBackupStatus({
          kind: 'success',
          message: `已导出到 ${result.path}`,
          ...(copiedDetail ? { detail: copiedDetail } : {})
        });
        // The main process recorded the success; the status line quotes it.
        setBackupFailureReason(null);
        const backup = await refreshBackupInfo();
        // The one-time ask (P1): only after a successful manual export, and
        // only while the ask has never been answered. Both answers persist
        // `autoBackupAsked`, so a restart never asks again.
        if (backup?.autoBackupAsked !== true) {
          setAutoBackupAsk({ destination: parentDirectory(result.path) });
        }
      }
    } catch (cause) {
      const reason = friendlyErrorMessage(cause, '导出备份失败，请重试。');
      // item 66 P2-4: the reason lives only in the persistent status line —
      // the red alert repeated the same sentence one line above it. The
      // status line is the more complete surface (reason + last success).
      setBackupStatus(null);
      setBackupFailureReason(reason);
      await refreshBackupInfo();
    } finally {
      setExportingBackup(false);
    }
  }

  /**
   * Answers the one-time auto-backup ask. Both answers write
   * `autoBackupAsked: true` (no re-asking after a restart); enabling also
   * turns the switch on with the export's parent folder as the destination.
   * 默认关 is never silently overridden — only an explicit 每周备份 enables.
   */
  async function answerAutoBackupAsk(enable: boolean, destination?: string) {
    const api = window.studyCoach;
    if (!api || typeof api.updateSettings !== 'function') return;
    setAutoBackupAsk(null);
    try {
      await api.updateSettings({
        backup: {
          autoBackupAsked: true,
          ...(enable
            ? {
                autoEnabled: true,
                ...(destination ? { autoDestination: destination } : {})
              }
            : {})
        }
      });
      const backup = await refreshBackupInfo();
      setAutoBackupEnabled(backup?.autoEnabled === true);
    } catch (cause) {
      setBackupStatus({
        kind: 'error',
        message: friendlyErrorMessage(cause, '保存自动备份设置失败，请重试。')
      });
    }
  }

  /**
   * Saves the switch immediately: it is a flow switch, not a form field, and
   * a failed save rolls the toggle back instead of pretending it stuck.
   */
  async function toggleAutoBackup(next: boolean) {
    const api = window.studyCoach;
    if (!api || typeof api.updateSettings !== 'function' || autoBackupBusy) return;
    const previous = autoBackupEnabled;
    setAutoBackupEnabled(next);
    setAutoBackupBusy(true);
    try {
      await api.updateSettings({ backup: { autoEnabled: next } });
      await refreshBackupInfo();
    } catch (cause) {
      setAutoBackupEnabled(previous);
      setBackupStatus({
        kind: 'error',
        message: friendlyErrorMessage(cause, '保存自动备份设置失败，请重试。')
      });
    } finally {
      setAutoBackupBusy(false);
    }
  }

  /** Picks the auto-backup destination; the path is stored, not the switch. */
  async function pickAutoBackupDirectory() {
    const api = window.studyCoach;
    if (!api || typeof api.chooseBackupDirectory !== 'function') return;
    try {
      const picked = await api.chooseBackupDirectory();
      if (!picked) return;
      await api.updateSettings({ backup: { autoDestination: picked } });
      await refreshBackupInfo();
    } catch (cause) {
      setBackupStatus({
        kind: 'error',
        message: friendlyErrorMessage(cause, '保存自动备份目录失败，请重试。')
      });
    }
  }

  async function restoreBackup() {
    const api = window.studyCoach;
    if (!api || typeof api.restoreBackup !== 'function') {
      setBackupStatus({ kind: 'error', message: '当前版本不支持恢复备份。' });
      return;
    }
    const confirmed = window.confirm(
      `从备份恢复会覆盖当前${BACKUP_CARRIES_NOUNS}。恢复前会自动保存一份当前数据的快照；当前设置和 API Key 保持不变。新机器上没有设置时，备份里的设置会一起还原。继续？`
    );
    if (!confirmed) {
      setBackupStatus({ kind: 'canceled', message: '已取消恢复' });
      return;
    }
    setRestoringBackup(true);
    setBackupStatus(null);
    setRestoreSafetyPath(null);
    try {
      const result = await api.restoreBackup();
      if (result === null) {
        setBackupStatus({ kind: 'canceled', message: '已取消' });
      } else {
        setRestoreSafetyPath(result.safetyPath);
        setBackupStatus({ kind: 'success', message: '恢复完成，重启后生效。' });
      }
    } catch (cause) {
      setBackupStatus({
        kind: 'error',
        message: friendlyErrorMessage(cause, '恢复备份失败，请重试。')
      });
    } finally {
      setRestoringBackup(false);
    }
  }

  function resetPrototype() {
    if (!window.studyCoachPrototype) return;
    if (window.confirm('清除原型数据并重新开始？')) {
      window.studyCoachPrototype.reset();
    }
  }

  const editedEndpoint = kind === 'anthropic' ? 'anthropic' : kind === 'local-cli'
    ? `local-cli:${cliAgent}` : `${kind}:${baseURL}`;
  const endpointWillChange = savedProvider !== null && providerEndpoint(savedProvider) !== editedEndpoint;
  const cliEntry = cliScan?.entries.find((entry) => entry.agent === cliAgent) ?? null;
  const cliCatalog = cliEntry?.modelCatalog ?? null;
  const cliModelOptions = catalogOptions(cliCatalog);
  const cliModelTrimmed = model.trim();
  const cliModelKnown = cliModelOptions.some((option) => option.id === cliModelTrimmed);
  // While the scan is still running, an unknown id may turn out to be a known
  // one; showing the custom input now would make it flash and disappear.
  const cliModelPending = cliScanning && cliModelTrimmed !== '' && !cliModelKnown;
  const cliModelIsCustom =
    modelCustom || (cliModelTrimmed !== '' && !cliModelKnown && !cliScanning);
  const cliModelSelectValue = cliModelIsCustom
    ? CUSTOM_MODEL_VALUE
    : cliModelTrimmed;
  const cliInheritLabel = inheritModelLabel(cliCatalog);
  const today = formatLocalDate(new Date());
  // The persistent backup status line, always present (常驻): facts only, no
  // red, no badge, no backup count. A failed outcome names the reason when
  // this session produced one (manual export) or the last auto backup left a
  // persisted reason, and keeps the last success's age as a second line.
  const backupFailed =
    backupInfo?.lastBackupOutcome === 'failed' || backupFailureReason !== null;
  const backupFailureDisplay =
    backupFailureReason ??
    (typeof backupInfo?.lastBackupError === 'string' && backupInfo.lastBackupError.trim() !== ''
      ? backupInfo.lastBackupError
      : null);
  const backupAge =
    backupInfo?.lastBackupAt !== undefined
      ? backupAgeLabel(backupInfo.lastBackupAt, today)
      : null;
  const backupSuccessAge =
    backupInfo?.lastBackupAt !== undefined
      ? backupSuccessLabel(backupInfo.lastBackupAt, today)
      : null;
  const backupStatusLines: string[] = backupFailed
    ? [
        backupFailureDisplay
          ? `上次备份没有成功（${backupFailureDisplay}）。`
          : '上次备份没有成功。',
        ...(backupSuccessAge ? [`上次成功：${backupSuccessAge}。`] : [])
      ]
    : backupAge
      ? [`上次备份：${backupAge}`]
      : ['从未备份过。'];
  const todayUsage: UsageDay = usage?.days.find((day) => day.date === today) ?? {
    date: today,
    inputTokens: 0,
    outputTokens: 0,
    calls: 0
  };
  const conversationToday = todayUsage.conversation ?? {
    inputTokens: todayUsage.inputTokens,
    outputTokens: todayUsage.outputTokens,
    calls: todayUsage.calls
  };
  const videoNotesToday = todayUsage.videoNotes ?? {
    inputTokens: 0,
    outputTokens: 0,
    calls: 0
  };
  const tokenLimit = Number.parseInt(tokens, 10);
  // Video-note usage never pauses proactive check-ins (design 4.7/Q10).
  const todayTokens = conversationToday.inputTokens + conversationToday.outputTokens;
  const budgetExhausted =
    Number.isInteger(tokenLimit) && tokenLimit >= 0 && todayTokens >= tokenLimit;

  return (
    <div>
      <header
        className={
          embedded || page
            ? 'flex flex-wrap items-center justify-between gap-3'
            : 'flex flex-col gap-6 md:flex-row md:items-end md:justify-between'
        }
      >
        <div>
          <h2
            className={
              page
                ? 'sr-only'
                : embedded
                  ? 'text-[15px] font-semibold tracking-tight text-black dark:text-[#f5f5f7]'
                  : 'text-3xl font-semibold tracking-tight text-black dark:text-[#f5f5f7] md:text-4xl'
            }
          >
            设置
          </h2>
          {!page ? (
            <p className={embedded ? 'mt-0.5 text-[12px] text-gray-500 dark:text-[#8e8e93]' : 'mt-2 text-gray-500 dark:text-[#a1a1a6]'}>
              管理个人资料、模型、提醒与数据。
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!page ? (
            <Button variant="secondary" size="sm" onClick={onClose}>
              关闭
            </Button>
          ) : null}
          <Button size="sm" disabled={saving || clearingKey || saveRecoveryRequired} onClick={() => void save()}>
            {saving ? '正在保存…' : '保存设置'}
          </Button>
        </div>
      </header>

      {status || error || saveRecoveryRequired ? (
        <div className="mt-4 flex flex-wrap items-center gap-4">
          {saveRecoveryRequired ? (
            <p role="alert" className="text-sm text-[#d70015] dark:text-[#ff7b72]">
              保存未完成，部分设置或密钥可能已改变，且无法核对当前设置。请重新打开设置并检查后重试。
            </p>
          ) : null}
          {status ? (
            <p role="status" className="inline-flex items-center gap-2 text-sm text-[#1d1d1f] dark:text-[#f5f5f7]">
              <CheckIcon className="h-4 w-4 text-[#34c759]" />
              {status}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-[#d70015] dark:text-[#ff7b72]">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}

      {loadError ? (
        <div className="mt-8">
          <p role="alert" className="text-sm text-[#d70015] dark:text-[#ff7b72]">
            {loadError}
          </p>
          <Button className="mt-4" variant="secondary" onClick={() => void load()}>
            重新加载
          </Button>
        </div>
      ) : !loaded ? (
        <p className="mt-10 text-gray-500 dark:text-[#a1a1a6]">正在加载设置…</p>
      ) : (
        <>
          <div className="mt-8">
          <nav
            aria-label="设置分组"
            className="flex flex-wrap gap-1.5 rounded-2xl border border-black/[0.06] bg-[#f5f5f7]/70 p-1.5 dark:border-white/10 dark:bg-white/[0.04]"
          >
            {SETTINGS_GROUPS.map((group) => (
              <button
                key={group.label}
                type="button"
                onClick={() =>
                  document
                    .getElementById(group.target)
                    ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                }
                className="rounded-full px-3 py-1.5 text-[12px] text-gray-600 transition-colors hover:bg-white hover:text-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071e3]/30 dark:text-[#a1a1a6] dark:hover:bg-white/[0.08] dark:hover:text-[#f5f5f7]"
              >
                {group.label}
              </button>
            ))}
          </nav>
          </div>
        <div className="mt-6 grid gap-8">
          <Card id="settings-profile-section">
            <h3 className="text-[17px] font-semibold tracking-tight text-black dark:text-[#f5f5f7]">个人</h3>
            <p className="mt-2 text-gray-500 dark:text-[#a1a1a6]">阿咲在首页和侧边栏怎么称呼你。</p>
            <div className="mt-6 max-w-sm">
              <Label htmlFor="settings-display-name">称呼</Label>
              <Input
                id="settings-display-name"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                maxLength={24}
              />
            </div>
          </Card>
          <Card id="settings-model-section">
            <h3 className="text-[17px] font-semibold tracking-tight text-black dark:text-[#f5f5f7]">模型</h3>
            <p className="mt-2 text-gray-500 dark:text-[#a1a1a6]">
              默认使用本机已登录的 CLI；需要接入 API 提供商时展开下方的高级设置。
            </p>

            {kind === 'local-cli' && endpointWillChange ? (
              <p className="mt-3 text-sm text-[#b25000] dark:text-[#ffa657]">保存切换时会清除旧端点的 API Key。</p>
            ) : null}
            {kind === 'local-cli' ? (
              <div className="mt-6 grid gap-5 md:grid-cols-2">
                <div className="rounded-xl border border-black/[0.06] bg-[#f5f5f7]/70 p-4 dark:border-white/[0.08] dark:bg-white/[0.03] md:col-span-2">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-sm font-medium text-[#1d1d1f] dark:text-[#f5f5f7]">本机 CLI</p>
                      <p className="mt-1 text-xs leading-5 text-gray-500 dark:text-[#a1a1a6]">
                        扫描 PATH、Homebrew、nvm/asdf/mise 和登录 shell，检测版本、登录状态与原生能力。
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => void runCliScan()}
                        disabled={cliScanning}
                      >
                        {cliScanning ? '正在扫描…' : cliScan ? '重新扫描' : '扫描本机 CLI'}
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => void testCliConnection()}
                        disabled={cliScanning || testingCli}
                      >
                        {testingCli ? '正在检测…' : '测试连接'}
                      </Button>
                    </div>
                  </div>
                  {cliScanError ? (
                    <p role="alert" className="mt-3 text-xs text-[#d70015] dark:text-[#ff7b72]">
                      {cliScanError}
                    </p>
                  ) : null}
                  {cliScan ? (
                    <div
                      className="mt-3 grid gap-2"
                      role="list"
                      aria-label="本机 CLI 扫描结果"
                    >
                      {cliScan.entries.map((entry) => (
                        <div
                          key={entry.agent}
                          role="listitem"
                          className="rounded-lg bg-white/80 p-3 dark:bg-black/20"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-[#1d1d1f] dark:text-[#f5f5f7]">
                                {entry.label}
                                {entry.version ? (
                                  <span className="rounded-full bg-black/[0.05] px-2 py-0.5 text-[11px] font-normal text-gray-500 dark:bg-white/[0.08] dark:text-[#a1a1a6]">
                                    {entry.version}
                                  </span>
                                ) : null}
                                {entry.installed ? (
                                  <span className={`text-[11px] font-normal ${cliAuthClass(entry)}`}>
                                    {cliAuthLabel(entry)}
                                  </span>
                                ) : null}
                              </p>
                              <p
                                className="mt-1 truncate text-xs text-gray-500 dark:text-[#a1a1a6]"
                                title={entry.installed ? entry.path : entry.installHint}
                              >
                                {entry.installed ? entry.path : `未安装 · ${entry.installHint}`}
                              </p>
                              {entry.installed && entry.features.length > 0 ? (
                                <div className="mt-2 flex flex-wrap gap-1">
                                  {entry.features.map((feature) => (
                                    <span
                                      key={feature}
                                      className="rounded-full bg-[#0071e3]/8 px-2 py-0.5 text-[11px] text-[#0066cc] dark:bg-[#0a84ff]/15 dark:text-[#4da3ff]"
                                    >
                                      {cliFeatureLabels[feature]}
                                    </span>
                                  ))}
                                </div>
                              ) : null}
                              {entry.modelCatalog?.defaultModel ? (
                                <p className="mt-1 truncate text-[11px] text-gray-500 dark:text-[#8e8e93]">
                                  CLI 默认模型：{entry.modelCatalog.defaultModel}
                                </p>
                              ) : null}
                              {entry.models?.length ? (
                                <p className="mt-1 text-[11px] text-gray-500 dark:text-[#8e8e93]">
                                  {entry.models.length} 个可用模型
                                </p>
                              ) : null}
                              {entry.authDetail && entry.auth !== 'ready' ? (
                                <p className="mt-1 text-[11px] text-gray-500 dark:text-[#8e8e93]">
                                  {entry.authDetail}
                                </p>
                              ) : null}
                              {entry.error ? (
                                <p className="mt-1 text-[11px] text-[#d70015] dark:text-[#ff7b72]">
                                  {entry.error}
                                </p>
                              ) : null}
                            </div>
                            <div className="shrink-0">
                              {entry.installed ? (
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="sm"
                                  aria-label={`使用 ${entry.label}`}
                                  onClick={() => useCliEntry(entry)}
                                >
                                  使用
                                </Button>
                              ) : (
                                <span className="text-[11px] text-gray-500 dark:text-[#8e8e93]">
                                  未安装
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
                <div>
                  <Label htmlFor="settings-cli-agent">CLI agent</Label>
                  <Select
                    id="settings-cli-agent"
                    value={cliAgent}
                    onChange={(event) =>
                      changeCliAgent(event.target.value as LocalCliAgent)
                    }
                  >
                    {cliAgents.map((agent) => (
                      <option key={agent} value={agent}>
                        {cliAgentLabels[agent]}
                      </option>
                    ))}
                  </Select>
                </div>
                {cliAgent === 'zcode' ? null : (
                  <div>
                    <Label htmlFor="settings-cli-model">模型</Label>
                    <Select
                      id="settings-cli-model"
                      aria-label="模型"
                      value={cliModelSelectValue}
                      onChange={(event) => {
                        const next = event.target.value;
                        if (next === CUSTOM_MODEL_VALUE) {
                          setModelCustom(true);
                          return;
                        }
                        setModelCustom(false);
                        setModel(next);
                      }}
                    >
                      <option value="">{cliInheritLabel}</option>
                      {cliModelPending ? (
                        <option value={cliModelTrimmed}>{cliModelTrimmed}（读取中…）</option>
                      ) : null}
                      {cliModelOptions.map((option) => (
                        <option key={`${option.origin}:${option.id}`} value={option.id}>
                          {optionLabel(option)}（{cliModelOriginLabels[option.origin]}）
                        </option>
                      ))}
                      <option value={CUSTOM_MODEL_VALUE}>自定义模型 ID…</option>
                    </Select>
                    {cliModelIsCustom ? (
                      <Input
                        className="mt-2"
                        aria-label="自定义模型 ID"
                        value={model}
                        onChange={(event) => setModel(event.target.value)}
                        placeholder="输入 CLI 支持的模型 ID"
                      />
                    ) : null}
                    <p className="mt-2 text-[12px] leading-5 text-gray-500 dark:text-[#8e8e93]">
                      {cliModelOptions.length > 0
                        ? `本机读到 ${cliModelOptions.length} 个候选${
                            cliCatalog?.files.length ? `，来源：${cliCatalog.files.join('、')}` : ''
                          }。留空表示不传 --model，完全跟随 CLI 自己的设置。`
                        : '本机配置里没有读到模型列表；留空表示完全跟随 CLI 自己的设置，不需要猜型号。'}
                    </p>
                    {cliCatalog?.warnings.length ? (
                      <p className="mt-1 text-[12px] text-[#b25000] dark:text-[#ffa657]">
                        {cliCatalog.warnings.join('；')}
                      </p>
                    ) : null}
                  </div>
                )}
                {cliAgent === 'codex' || cliAgent === 'claude' || cliAgent === 'opencode' ? (
                  <div>
                    <Label htmlFor="settings-cli-effort">推理强度</Label>
                    <Select
                      id="settings-cli-effort"
                      value={cliEffort}
                      onChange={(event) =>
                        setCliEffort(event.target.value as LocalCliEffort | '')
                      }
                    >
                      <option value="">
                        {cliCatalog?.defaultEffort
                          ? `跟随 CLI（配置：${cliCatalog.defaultEffort}）`
                          : '跟随 CLI'}
                      </option>
                      <option value="low">低</option>
                      <option value="medium">中</option>
                      <option value="high">高</option>
                    </Select>
                  </div>
                ) : null}
                <p className="text-sm leading-6 text-gray-500 dark:text-[#a1a1a6] md:col-span-2">
                  当前使用：{cliAgentLabels[cliAgent]}
                  {cliEntry?.installed ? '' : '（未检测到安装）'} ·{' '}
                  {model.trim()
                    ? `模型 ${model.trim()}`
                    : cliCatalog?.defaultModel
                      ? `继承 CLI 默认（${cliCatalog.defaultModel}）`
                      : '继承 CLI 默认'}
                  。不选模型时 ASAKI 不会传 --model，CLI 按自己的配置运行。
                </p>
                <label className="flex items-start gap-3 rounded-xl border border-black/[0.06] p-3 text-sm text-gray-500 dark:border-white/[0.08] dark:text-[#a1a1a6] md:col-span-2">
                  <input
                    type="checkbox"
                    aria-label="使用 CLI 原生工具"
                    checked={cliNativeTools}
                    onChange={(event) => setCliNativeTools(event.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded-[4px] accent-[#0071e3]"
                  />
                  <span>
                    使用 CLI 原生工具（完整 agent 模式）
                    <span className="mt-1 block text-xs text-gray-500 dark:text-[#8e8e93]">
                      让 CLI 在 vault 中直接读文件、改笔记、运行命令和使用联网工具；关闭时只把它当成一次性文本模型，并在临时目录中运行。
                    </span>
                    {cliNativeTools ? (
                      <span className="mt-1 block text-xs text-[#d70015] dark:text-[#ff7b72]">
                        {NATIVE_TOOLS_DATA_NOTICE}
                      </span>
                    ) : null}
                  </span>
                </label>
                <details className="rounded-xl border border-black/[0.06] px-3 py-2 text-sm text-gray-500 dark:border-white/[0.08] dark:text-[#a1a1a6] md:col-span-2">
                  <summary className="cursor-pointer select-none py-1 text-[13px] font-medium text-[#1d1d1f] dark:text-[#f5f5f7]">
                    高级设置（命令路径、隔离模式）
                  </summary>
                  <div className="mt-3 grid gap-4 md:grid-cols-2">
                    <div>
                      <Label htmlFor="settings-cli-command">CLI 命令</Label>
                      <Input id="settings-cli-command" value={cliCommand} onChange={(event) => setCliCommand(event.target.value)} placeholder="codex" />
                    </div>
                    {cliAgent === 'claude' ? (
                      <label className="flex items-start gap-3 text-sm text-gray-500 dark:text-[#a1a1a6] md:col-span-2">
                        <input
                          type="checkbox"
                          checked={cliIsolate}
                          disabled={cliNativeTools}
                          onChange={(event) => setCliIsolate(event.target.checked)}
                          className="mt-0.5 h-4 w-4 rounded-[4px] accent-[#0071e3] disabled:opacity-40"
                        />
                        <span>
                          隔离 Claude Code 全局配置（--bare）
                          <span className="mt-1 block text-xs text-gray-500 dark:text-[#8e8e93]">
                            跳过 hooks / skills / CLAUDE.md，思考过程不会被本机全局配置污染。需要 API Key，OAuth 登录可能不可用。
                            {cliNativeTools ? ' 原生工具模式会忽略 --bare。' : ''}
                          </span>
                        </span>
                      </label>
                    ) : null}
                  </div>
                </details>
                {cliAgent === 'zcode' ? (
                  <p className="text-sm text-gray-500 dark:text-[#a1a1a6] md:col-span-2">
                    zcode 的模型和推理强度在 zcode 内切换（/model），本应用不会覆盖。
                  </p>
                ) : null}
                <p className="text-sm text-gray-500 dark:text-[#a1a1a6] md:col-span-2">
                  使用本机已登录的 CLI agent，不需要 API key。关闭原生工具时命令在临时目录中运行；
                  开启后 CLI 在当前 vault workspace 中运行，并使用它自己的文件、命令与联网工具。
                  Codex 使用 -c model_reasoning_effort，Claude 使用 --effort，opencode 使用
                  --model provider/model#variant。Claude 会逐字返回思考；Codex 的 --json 只在思考完成后返回整段。
                </p>
              </div>
            ) : null}

            <details
              open={apiAdvancedOpen}
              className="mt-5 rounded-xl border border-black/[0.06] px-3 py-2 text-sm text-gray-500 dark:border-white/[0.08] dark:text-[#a1a1a6]"
            >
              <summary
                className="cursor-pointer select-none py-1 text-[13px] font-medium text-[#1d1d1f] dark:text-[#f5f5f7]"
                onClick={(event) => {
                  // Drive the panel from state so a closed panel renders no
                  // provider/credential inputs at all, not just hidden ones.
                  event.preventDefault();
                  setApiAdvancedOpen((open) => !open);
                }}
              >
                高级：接入方式与 API 凭据 · {providerSummary(kind, cliAgent)}
              </summary>
              {apiAdvancedOpen ? (
                <div className="mt-3 grid gap-5 md:grid-cols-2">
                  {kind === 'anthropic' || kind === 'openai-compatible' ? (
                    <p
                      className="text-sm leading-6 text-gray-500 dark:text-[#a1a1a6] md:col-span-2"
                      // 验收 29①②：仅远端 provider 的数据去向说明（ollama 本机、
                      // local-cli 子进程都不渲染——精确条件，不用近似）。
                    >
                      {REMOTE_DATA_NOTICE}
                    </p>
                  ) : null}
                  <div>
                    <Label htmlFor="settings-provider">提供商</Label>
                    <Select
                      id="settings-provider"
                      value={kind}
                      onChange={(event) =>
                        updateKind(event.target.value as ProviderConfig['kind'])
                      }
                    >
                      {(Object.keys(providerLabels) as ProviderConfig['kind'][]).map(
                        (value) => (
                          <option key={value} value={value}>
                            {providerLabels[value]}
                          </option>
                        )
                      )}
                    </Select>
                  </div>
                  {kind !== 'local-cli' ? (
                    <div>
                      <Label htmlFor="settings-model">模型名称</Label>
                      <Input
                        id="settings-model"
                        value={model}
                        onChange={(event) => setModel(event.target.value)}
                      />
                    </div>
                  ) : null}
                  {kind === 'openai-compatible' || kind === 'ollama' ? (
                    <div className="md:col-span-2">
                      <Label htmlFor="settings-base-url">Base URL</Label>
                      <Input
                        id="settings-base-url"
                        value={baseURL}
                        onChange={(event) => {
                          setApiKey('');
                          setBaseURL(event.target.value);
                        }}
                        placeholder="https://api.example.com/v1"
                      />
                    </div>
                  ) : null}
                  {kind !== 'local-cli' ? (
                    <div className="md:col-span-2">
                      <div className="flex items-center justify-between gap-2">
                        <Label htmlFor="settings-api-key">API Key</Label>
                        <span
                          className={`text-[12px] font-medium ${
                            keyConfigured
                              ? 'text-[#1d7a36] dark:text-[#7ee787]'
                              : 'text-gray-500 dark:text-[#a1a1a6]'
                          }`}
                        >
                          {keyConfigured === null ? '状态未知' : keyConfigured ? '已配置' : '未配置'}
                        </span>
                      </div>
                      <Input
                        id="settings-api-key"
                        type="password"
                        value={apiKey}
                        onChange={(event) => setApiKey(event.target.value)}
                        placeholder={endpointWillChange ? '输入新端点的 API Key（可留空）' : keyConfigured ? '已保存，留空则保持不变' : '粘贴 API Key'}
                        autoComplete="off"
                      />
                      {endpointWillChange ? (
                        <p className="mt-2 text-sm text-[#b25000] dark:text-[#ffa657]">
                          保存时会清除旧端点的密钥，避免发送给新端点；留空则新端点没有密钥。修改提供商或 Base URL 时，未保存的密钥输入会清空。
                        </p>
                      ) : null}
                      <p className="mt-2 text-sm text-gray-500 dark:text-[#a1a1a6]">
                        {window.studyCoachPrototype
                          ? '原型模式下，API Key 只保存在当前页面内存，刷新页面即清空。'
                          : 'API Key 通过系统钥匙串加密保存（Electron safeStorage），不会写入 vault、日志或测试快照；对话时只发送给当前选择的模型服务。'}
                      </p>
                      {keyConfigured !== false ? (
                        <div className="mt-2 flex items-center gap-2">
                          <Button
                            type="button"
                            variant="danger"
                            size="sm"
                            disabled={clearingKey || saving}
                            onClick={() => void clearApiKey()}
                          >
                            {clearingKey
                              ? '正在清除…'
                              : confirmClearKey
                                ? '确认清除'
                                : '清除已保存的密钥'}
                          </Button>
                          {confirmClearKey ? (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => setConfirmClearKey(false)}
                            >
                              取消
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <p className="text-sm leading-6 text-gray-500 dark:text-[#a1a1a6] md:col-span-2">
                      当前使用本机 CLI。需要改用 API 时在这里选择提供商；本机 CLI
                      的设置会保留，随时可以切回。
                    </p>
                  )}
                </div>
              ) : null}
            </details>
          </Card>

          <Card id="settings-budget">
            <h3 className="text-[17px] font-semibold tracking-tight text-black dark:text-[#f5f5f7]">预算</h3>
            <p className="mt-2 text-gray-500 dark:text-[#a1a1a6]">限制每天主动调用模型的次数与 token 用量。</p>
            <div className="mt-6 grid gap-5 md:grid-cols-2">
              <div>
                <Label htmlFor="settings-sessions">每日主动会话次数</Label>
                <Input
                  id="settings-sessions"
                  type="number"
                  min={0}
                  value={sessions}
                  onChange={(event) => setSessions(event.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="settings-tokens">每日 token 上限</Label>
                <Input
                  id="settings-tokens"
                  type="number"
                  min={0}
                  value={tokens}
                  onChange={(event) => setTokens(event.target.value)}
                />
                <p className="mt-1 text-[12px] text-gray-500 dark:text-[#a1a1a6]">
                  今日 token 达到上限后，主动检查会暂停；0 表示暂停主动检查。
                </p>
              </div>
              <div>
                <Label htmlFor="settings-input-price">输入价格（元/百万 token）</Label>
                <Input
                  id="settings-input-price"
                  type="number"
                  min={0}
                  step="0.01"
                  value={inputPrice}
                  onChange={(event) => setInputPrice(event.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="settings-output-price">输出价格（元/百万 token）</Label>
                <Input
                  id="settings-output-price"
                  type="number"
                  min={0}
                  step="0.01"
                  value={outputPrice}
                  onChange={(event) => setOutputPrice(event.target.value)}
                />
              </div>
            </div>
          </Card>

          <Card id="settings-learning">
            <h3 className="text-[17px] font-semibold tracking-tight text-black dark:text-[#f5f5f7]">
              学习与练习
            </h3>
            <p className="mt-2 text-gray-500 dark:text-[#a1a1a6]">
              默认按间隔答对就算掌握。想让判定更严格一点，可以打开下面这一项。
            </p>
            <label className="mt-4 flex items-start gap-3 text-sm font-medium text-gray-500 dark:text-[#a1a1a6]">
              <input
                type="checkbox"
                checked={strictMastery}
                onChange={(event) => setStrictMastery(event.target.checked)}
                className="mt-0.5 h-5 w-5 shrink-0 rounded-[4px] accent-[#0071e3]"
              />
              <span>
                更严的掌握判定：只有隔了至少 3 天后，在简答题上再答对一次，错题才算掌握
                <span className="mt-1 block text-xs font-normal text-gray-500 dark:text-[#8e8e93]">
                  默认关闭。打开后选择题答对不再直接判掌握。
                </span>
              </span>
            </label>
          </Card>

          <Card id="settings-usage">
            <h3 className="text-[17px] font-semibold tracking-tight text-black dark:text-[#f5f5f7]">
              用量与成本
            </h3>
            <p className="mt-2 text-gray-500 dark:text-[#a1a1a6]">本地统计，只记录 token 与调用次数，不上传。</p>
            {usageError ? (
              <p role="alert" className="mt-3 text-sm text-[#d70015] dark:text-[#ff7b72]">
                {usageError}
              </p>
            ) : null}
            {usage === null || usage.totals.calls === 0 ? (
              <div className="mt-4 space-y-1">
                <p className="text-sm text-gray-500 dark:text-[#a1a1a6]">
                  还没有用量记录。和阿咲对话后这里会显示本地统计。
                </p>
                <p className="text-sm text-gray-500 dark:text-[#a1a1a6]">
                  每日 token 上限：{Number.isInteger(tokenLimit) ? tokenLimit : '不限'}
                </p>
              </div>
            ) : (
              <>
                <div className="mt-6 grid gap-5 md:grid-cols-2">
                  <div>
                    <p className="text-sm font-medium text-gray-500 dark:text-[#a1a1a6]">今日</p>
                    <p className="mt-1 text-[12px] font-medium text-gray-500 dark:text-[#a1a1a6]">
                      对话
                    </p>
                    <p className="text-sm text-black dark:text-[#f5f5f7]">
                      输入 {conversationToday.inputTokens} · 输出{' '}
                      {conversationToday.outputTokens} · 调用 {conversationToday.calls}
                    </p>
                    <p className="mt-1 text-[12px] font-medium text-gray-500 dark:text-[#a1a1a6]">
                      视频课件
                    </p>
                    <p className="text-sm text-black dark:text-[#f5f5f7]">
                      输入 {videoNotesToday.inputTokens} · 输出 {videoNotesToday.outputTokens} · 调用{' '}
                      {videoNotesToday.calls}
                    </p>
                    <p
                      className={
                        budgetExhausted
                          ? 'mt-1 text-sm text-[#d70015] dark:text-[#ff7b72]'
                          : 'mt-1 text-sm text-gray-500 dark:text-[#a1a1a6]'
                      }
                    >
                      每日 token（对话）：{todayTokens} /{' '}
                      {Number.isInteger(tokenLimit) ? tokenLimit : '不限'}
                      {budgetExhausted ? '（预算已用完，主动检查会暂停）' : ''}
                    </p>
                    <p className="mt-1 text-[12px] text-gray-500 dark:text-[#a1a1a6]">
                      视频课件用量不计入主动提醒的预算。
                    </p>
                  </div>
                  <div>
                    <p className="text-sm font-medium text-gray-500 dark:text-[#a1a1a6]">最近 7 天</p>
                    <p className="mt-1 text-sm text-black dark:text-[#f5f5f7]">
                      输入 {usage.totals.inputTokens} · 输出 {usage.totals.outputTokens} · 调用{' '}
                      {usage.totals.calls}
                    </p>
                  </div>
                </div>
                <p className="mt-4 text-sm text-gray-500 dark:text-[#a1a1a6]">
                  {usage.estimatedCost === null
                    ? '设置单价后可估算成本'
                    : `估算成本 ¥${usage.estimatedCost.toFixed(2)}`}
                </p>
                <div className="mt-4 divide-y divide-gray-100 dark:divide-white/[0.08]">
                  {usage.days.map((day) => (
                    <div
                      key={day.date}
                      className="flex items-center justify-between gap-3 py-1.5 text-xs text-gray-500 dark:text-[#a1a1a6]"
                    >
                      <span>{day.date}</span>
                      <span>
                        输入 {day.inputTokens} · 输出 {day.outputTokens} · {day.calls} 次
                      </span>
                    </div>
                  ))}
                </div>
                <div className="mt-4 flex justify-end">
                  {confirmClearUsage ? (
                    <Button
                      variant="danger"
                      size="sm"
                      disabled={clearingUsage}
                      onClick={() => void clearUsage()}
                    >
                      确认清空
                    </Button>
                  ) : (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setConfirmClearUsage(true)}
                    >
                      清空用量
                    </Button>
                  )}
                </div>
              </>
            )}
          </Card>

          <Card id="settings-backup">
            <h3 className="text-[17px] font-semibold tracking-tight text-black dark:text-[#f5f5f7]">
              数据与备份
            </h3>
            <p className="mt-2 text-gray-500 dark:text-[#a1a1a6]">
              备份包含项目、记录、对话、设置和用量的副本。恢复会覆盖{BACKUP_CARRIES_NOUNS}；当前设置与
              API Key 保持不变。
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Button
                size="sm"
                disabled={exportingBackup || restoringBackup}
                onClick={() => void exportBackup()}
              >
                {exportingBackup ? '正在导出…' : '导出备份…'}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={exportingBackup || restoringBackup}
                onClick={() => void restoreBackup()}
              >
                {restoringBackup ? '正在恢复…' : '从备份恢复…'}
              </Button>
              {restoreSafetyPath ? (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void window.studyCoach?.restartApp?.()}
                >
                  立即重启
                </Button>
              ) : null}
              {backupStatus ? (
                <p
                  {...(backupStatus.kind === 'success'
                    ? { role: 'status' }
                    : backupStatus.kind === 'error'
                      ? { role: 'alert' }
                      : {})}
                  className={
                    backupStatus.kind === 'error'
                      ? 'text-sm text-[#d70015] dark:text-[#ff7b72]'
                      : 'text-sm text-gray-500 dark:text-[#a1a1a6]'
                  }
                >
                  {backupStatus.message}
                </p>
              ) : null}
              {backupStatus?.detail ? (
                <p className="w-full text-sm text-gray-500 dark:text-[#a1a1a6]">
                  {backupStatus.detail}
                </p>
              ) : null}
              {restoreSafetyPath ? (
                <p className="text-sm text-gray-500 dark:text-[#a1a1a6]">
                  恢复前的数据已保存在 {restoreSafetyPath}
                </p>
              ) : null}
            </div>
            {autoBackupAsk ? (
              <div className="mt-3 space-y-2 text-sm text-gray-700 dark:text-[#d5d5d7]">
                <p>以后每周自动备份到同一个文件夹吗？可以随时在设置里改。</p>
                <div className="flex flex-wrap gap-3">
                  <Button
                    size="sm"
                    onClick={() => void answerAutoBackupAsk(true, autoBackupAsk.destination)}
                  >
                    每周备份
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void answerAutoBackupAsk(false)}
                  >
                    暂不
                  </Button>
                </div>
              </div>
            ) : null}
            <div className="mt-3 space-y-1 text-sm text-gray-500 dark:text-[#a1a1a6]">
              {backupStatusLines.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
            <label className="mt-4 flex min-h-11 items-center gap-3 text-sm font-medium text-gray-500 dark:text-[#a1a1a6]">
              <input
                type="checkbox"
                checked={autoBackupEnabled}
                disabled={autoBackupBusy}
                onChange={(event) => void toggleAutoBackup(event.target.checked)}
                className="h-5 w-5 rounded-[4px] accent-[#0071e3]"
              />
              每周自动备份
            </label>
            <p className="text-sm text-gray-500 dark:text-[#a1a1a6]">
              把项目、记录和对话复制到你选的文件夹。备份是普通文件夹，不含 API
              Key，用文件管理器就能直接打开。
            </p>
            {notifications.weeklyEnabled === false ? (
              <p className="mt-1 text-sm text-gray-500 dark:text-[#a1a1a6]">
                周复盘关闭时不会自动备份。
              </p>
            ) : null}
            <div className="mt-2 flex flex-wrap items-center gap-3 text-sm text-gray-500 dark:text-[#a1a1a6]">
              <p>
                {backupInfo?.autoDestination
                  ? `自动备份到：${backupInfo.autoDestination}`
                  : '未选择目录，自动备份不会运行'}
              </p>
              <Button
                size="sm"
                variant="secondary"
                disabled={autoBackupBusy}
                onClick={() => void pickAutoBackupDirectory()}
              >
                选择目录…
              </Button>
            </div>
            {autoDestinationInvalid && backupInfo?.autoDestination ? (
              // item 66 P2-2: the in-app validity warning. Red reuses the
              // card's existing error color; it is a rendered line, not a
              // popup/toast/notification, so no new channel of any kind.
              <p className="mt-1 text-sm text-[#d70015] dark:text-[#ff7b72]">
                备份目录当前不存在或已不可用，自动备份会暂时失败；请重新选择有效目录。
              </p>
            ) : null}
            <label className="mt-4 flex min-h-11 items-center gap-3 text-sm font-medium text-gray-500 dark:text-[#a1a1a6]">
              <input
                type="checkbox"
                checked={backupAgeLine}
                onChange={(event) => setBackupAgeLine(event.target.checked)}
                className="h-5 w-5 rounded-[4px] accent-[#0071e3]"
              />
              周复盘里提到上次备份
            </label>
            <div className="mt-4 space-y-1 text-sm text-gray-500 dark:text-[#a1a1a6]">
              <p>在新电脑安装 ASAKI。</p>
              <p>把整个备份文件夹复制过去，在「数据与备份 → 从备份恢复…」选择它。</p>
              {/* 换机第三行与首启恢复入口共用同一常量，不得复制字符串 */}
              <p>{MIGRATION_STEP_LINE_SETTINGS_ADOPTED}</p>
            </div>
          </Card>

          <Card id="settings-notifications">
            <h3 className="text-[17px] font-semibold tracking-tight text-black dark:text-[#f5f5f7]">通知</h3>
            <p className="mt-2 text-gray-500 dark:text-[#a1a1a6]">设置早间计划、晚间复盘与周日复盘提醒。</p>
            <label className="mt-6 flex min-h-11 items-center gap-3 text-sm font-medium text-gray-500 dark:text-[#a1a1a6]">
              <input
                type="checkbox"
                checked={notifications.enabled}
                onChange={(event) =>
                  setNotifications((current) => ({ ...current, enabled: event.target.checked }))
                }
                className="h-5 w-5 rounded-[4px] accent-[#0071e3]"
              />
              启用提醒
            </label>
            <div className="mt-5 grid gap-5 md:grid-cols-2">
              <div>
                <Label htmlFor="settings-morning">早间时间</Label>
                <Input
                  id="settings-morning"
                  type="time"
                  value={notifications.morning}
                  onChange={(event) =>
                    setNotifications((current) => ({ ...current, morning: event.target.value }))
                  }
                />
              </div>
              <div>
                <Label htmlFor="settings-evening">晚间时间</Label>
                <Input
                  id="settings-evening"
                  type="time"
                  value={notifications.evening}
                  onChange={(event) =>
                    setNotifications((current) => ({ ...current, evening: event.target.value }))
                  }
                />
              </div>
              <div>
                <Label htmlFor="settings-dnd-start">免打扰开始</Label>
                <Input
                  id="settings-dnd-start"
                  type="time"
                  value={notifications.dndStart}
                  onChange={(event) =>
                    setNotifications((current) => ({ ...current, dndStart: event.target.value }))
                  }
                />
              </div>
              <div>
                <Label htmlFor="settings-dnd-end">免打扰结束</Label>
                <Input
                  id="settings-dnd-end"
                  type="time"
                  value={notifications.dndEnd}
                  onChange={(event) =>
                    setNotifications((current) => ({ ...current, dndEnd: event.target.value }))
                  }
                />
              </div>
            </div>
            <label className="mt-5 flex min-h-11 items-center gap-3 text-sm font-medium text-gray-500 dark:text-[#a1a1a6]">
              <input
                type="checkbox"
                checked={notifications.weeklyEnabled}
                onChange={(event) =>
                  setNotifications((current) => ({
                    ...current,
                    weeklyEnabled: event.target.checked
                  }))
                }
                className="h-5 w-5 rounded-[4px] accent-[#0071e3]"
              />
              周日复盘
            </label>
            <div className="mt-3 max-w-xs">
              <Label htmlFor="settings-weekly">周复盘时间</Label>
              <Input
                id="settings-weekly"
                type="time"
                value={notifications.weekly}
                onChange={(event) =>
                  setNotifications((current) => ({ ...current, weekly: event.target.value }))
                }
              />
            </div>
            <label className="mt-5 flex min-h-11 items-center gap-3 text-sm font-medium text-gray-500 dark:text-[#a1a1a6]">
              <input
                type="checkbox"
                aria-label="落后提醒"
                checked={notifications.behindScheduleEnabled}
                onChange={(event) =>
                  setNotifications((current) => ({
                    ...current,
                    behindScheduleEnabled: event.target.checked
                  }))
                }
                className="h-5 w-5 rounded-[4px] accent-[#0071e3]"
              />
              落后提醒
              <span className="text-xs font-normal text-gray-500 dark:text-[#8e8e93]">
                当天过半任务还没完成时提醒一次
              </span>
            </label>
            <div className="mt-3 max-w-xs">
              <Label htmlFor="settings-behind-schedule">落后提醒时间</Label>
              <Input
                id="settings-behind-schedule"
                type="time"
                value={notifications.behindSchedule}
                onChange={(event) =>
                  setNotifications((current) => ({
                    ...current,
                    behindSchedule: event.target.value
                  }))
                }
              />
            </div>
            <div className="mt-8 border-t border-black/[0.06] pt-6 dark:border-white/[0.08]">
              <div className="flex items-end justify-between gap-3">
                <Label htmlFor="settings-accountability">问责对象（可选）</Label>
                {accountabilityName.trim() !== '' ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setAccountabilityName('')}
                  >
                    清空
                  </Button>
                ) : null}
              </div>
              <div className="mt-2 max-w-xs">
                <Input
                  id="settings-accountability"
                  value={accountabilityName}
                  onChange={(event) => setAccountabilityName(event.target.value)}
                  maxLength={MAX_ACCOUNTABILITY_NAME}
                  placeholder="例如：小林"
                />
              </div>
              <p className="mt-2 text-[12px] leading-5 text-gray-500 dark:text-[#8e8e93]">
                只在提醒里陈述事实，例如「你告诉过 A 的是周五」。不会联系、不会发送给任何人，一键清空。
              </p>
            </div>
          </Card>

          <Card id="settings-appearance">
            <h3 className="text-[17px] font-semibold tracking-tight text-black dark:text-[#f5f5f7]">
              外观
            </h3>
            <p className="mt-2 text-gray-500 dark:text-[#a1a1a6]">默认跟随系统；偏好只保存在本机。</p>
            <div
              role="group"
              aria-label="主题"
              className="mt-4 inline-flex rounded-full bg-[#f5f5f7] dark:bg-white/[0.08] p-1"
            >
              {THEME_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={theme === option.value}
                  onClick={() => chooseTheme(option.value)}
                  className={`rounded-full px-4 py-2 text-sm font-medium transition-all duration-300 ease-[cubic-bezier(0.25,0.1,0.25,1)] hover:opacity-80 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071e3]/30 motion-reduce:transition-none motion-reduce:active:scale-100 ${
                    theme === option.value
                      ? 'bg-white text-black dark:bg-[#242426] dark:text-[#f5f5f7] shadow-sm'
                      : 'text-gray-500 dark:text-[#a1a1a6] hover:text-black dark:hover:text-[#f5f5f7]'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </Card>

          {/* The web server has no login item to offer: it runs for as long as
              the terminal that started it does. */}
          {window.studyCoachSurface === 'web' ? null : (
            <Card id="settings-launch">
              <h3 className="text-[17px] font-semibold tracking-tight text-black dark:text-[#f5f5f7]">
                启动
              </h3>
              <label className="mt-4 flex min-h-11 items-center gap-3 text-sm font-medium text-gray-500 dark:text-[#a1a1a6]">
                <input
                  type="checkbox"
                  checked={launchAtLogin}
                  onChange={(event) => setLaunchAtLogin(event.target.checked)}
                  className="h-5 w-5 rounded-[4px] accent-[#0071e3]"
                />
                开机自启
              </label>
            </Card>
          )}

          {window.studyCoachPrototype ? (
            <div className="border-t border-gray-200 pt-6">
              <Button variant="danger" size="sm" onClick={resetPrototype}>
                清除原型数据并重新开始
              </Button>
            </div>
          ) : null}

        </div>
        </>
      )}
    </div>
  );
}
