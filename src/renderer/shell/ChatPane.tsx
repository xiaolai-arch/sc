import { useEffect, useRef, type ReactNode } from 'react';
import { BUTLER_REFERENCE_LABELS } from '../../shared/butler-stream';
import { homeGreeting } from '../../shared/greeting';
import { ChevronRightIcon, MenuIcon } from '../ui/icons';
import { Composer } from './Composer';
import { MarkdownText } from './MarkdownText';
import { MessageActions } from './MessageActions';
import {
  resultLinksFromTrace,
  stepsToTrace,
  type ChatResultKind,
  type ChatResultLink
} from './trace';
import { TraceFlow } from './TraceFlow';
import type { Workspace } from '../../shared/workspace';
import type { ButlerReference } from '../../shared/butler-stream';
import type { AgentPermissions, ChatAttachment } from '../../shared/attachments';
import type { ChatMessage } from './types';

type ChatPaneProps = {
  workspace: Workspace | null;
  /** Name the butler uses when greeting the user. */
  displayName?: string;
  /** Label for the current chat scope: a workspace, 日常 or 未分组. */
  contextLabel: string;
  homeTitle: string;
  homeGoal: string;
  homeHint: string;
  stats?: string[];
  messages: ChatMessage[];
  typing: boolean;
  /** A different conversation is loading; the composer is not yet targetable. */
  loading?: boolean;
  submitting?: boolean;
  onSend: (text: string) => void | boolean | Promise<void | boolean>;
  onFailedSend?: (text: string) => void;
  modelLabel: string;
  hasApiKey: boolean;
  onOpenSettings: () => void;
  dateLabel: string;
  onOpenProjects?: () => void;
  onStop?: () => void;
  onOpenSidebar?: () => void;
  sidebarOpen?: boolean;
  composerText: string;
  onComposerTextChange: (text: string) => void;
  editing?: boolean;
  onCancelEdit?: () => void;
  onRegenerate?: (messageId: string) => void;
  onEditMessage?: (messageId: string) => void;
  onOpenModelPicker?: () => void;
  /** Files staged for the next message. */
  attachments?: ChatAttachment[];
  onAttachmentsChange?: (attachments: ChatAttachment[]) => void;
  /** What the agent may do in this conversation. */
  permissions?: AgentPermissions;
  onPermissionsChange?: (permissions: AgentPermissions) => void;
  typingStatus?: string | null;
  /** Opens the record behind a "本次参考" row. */
  onOpenReference?: (reference: ButlerReference) => void;
  /** Result entry points: open the page a finished turn actually wrote to. */
  onOpenLongPlan?: () => void;
  onOpenTodayTasks?: () => void;
  onOpenProfile?: () => void;
  /** Compact next-step/reminder dashboard shown on the empty home screen. */
  homeOverview?: ReactNode;
};

function UserAttachments({ items }: { items?: ChatMessage['attachments'] }) {
  if (!items || items.length === 0) return null;
  return (
    <div className="mt-1.5 flex max-w-[85%] flex-wrap items-center justify-end gap-1.5">
      {items.map((attachment, index) => (
        <span
          key={`${attachment.name}-${index}`}
          className="max-w-[220px] truncate rounded-full bg-black/[0.05] px-2.5 py-1 text-[11px] text-gray-500 dark:bg-white/[0.08] dark:text-[#c7c7cc]"
        >
          {attachment.kind === 'image' ? '图片 · ' : ''}
          {attachment.name}
        </span>
      ))}
    </div>
  );
}

function ReferenceList({
  items,
  onOpen
}: {
  items: ButlerReference[];
  onOpen?: (reference: ButlerReference) => void;
}) {
  return (
    <details className="mt-3 rounded-xl border border-black/[0.06] bg-[#f5f5f7]/70 px-3 py-2 dark:border-white/10 dark:bg-white/[0.04]">
      <summary className="cursor-pointer list-none text-[12px] font-medium text-gray-500 outline-none dark:text-[#8e8e93]">
        本次参考 · {items.length}
      </summary>
      <ul className="mt-1.5 space-y-1">
        {items.map((reference) => {
          const label = BUTLER_REFERENCE_LABELS[reference.kind];
          const body = (
            <>
              <span className="shrink-0 text-gray-400 dark:text-[#8e8e93]">{label}</span>
              <span className="min-w-0 truncate text-gray-600 dark:text-[#c7c7cc]">
                {reference.title}
              </span>
            </>
          );
          return (
            <li key={`${reference.kind}:${reference.id}`} className="min-w-0">
              {onOpen ? (
                <button
                  type="button"
                  onClick={() => onOpen(reference)}
                  title={reference.detail ?? reference.title}
                  className="flex w-full items-baseline gap-2 text-left text-[12px] hover:underline"
                >
                  {body}
                </button>
              ) : (
                <span
                  title={reference.detail ?? reference.title}
                  className="flex w-full items-baseline gap-2 text-[12px]"
                >
                  {body}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}

/** Result entry points under the answer; nothing renders without a real result. */
function ResultLinks({
  links,
  onOpen
}: {
  links: ChatResultLink[];
  onOpen: Record<ChatResultKind, (() => void) | undefined>;
}) {
  const linkClass =
    'inline-flex items-center gap-1 rounded-full border border-black/[0.06] bg-[#f5f5f7]/70 px-2.5 py-1 text-[12px] font-medium text-[#0071e3] transition-all duration-300 hover:opacity-80 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071e3]/30 motion-reduce:transition-none motion-reduce:active:scale-100 dark:border-white/10 dark:bg-white/[0.06] dark:text-[#4da3ff]';
  return (
    <div className="mt-2 flex min-w-0 flex-wrap items-center gap-2">
      {links.map((link) => {
        const open = onOpen[link.kind];
        if (!open) {
          return (
            <span key={link.kind} className={linkClass}>
              {link.label}
            </span>
          );
        }
        return (
          <button key={link.kind} type="button" onClick={open} className={linkClass}>
            <ChevronRightIcon className="h-3 w-3 shrink-0" />
            {link.label}
          </button>
        );
      })}
    </div>
  );
}

export function ChatPane({
  workspace,
  displayName = 'xiaolai',
  contextLabel,
  homeTitle,
  homeGoal,
  homeHint,
  stats = [],
  messages,
  typing,
  loading = false,
  submitting = false,
  onSend,
  onFailedSend,
  modelLabel,
  hasApiKey,
  onOpenSettings,
  dateLabel,
  onOpenProjects,
  onStop,
  onOpenSidebar,
  sidebarOpen = false,
  typingStatus = null,
  onOpenReference,
  onOpenLongPlan,
  onOpenTodayTasks,
  onOpenProfile,
  homeOverview,
  composerText,
  onComposerTextChange,
  editing = false,
  onCancelEdit,
  onRegenerate,
  onEditMessage,
  onOpenModelPicker,
  attachments = [],
  onAttachmentsChange,
  permissions,
  onPermissionsChange
}: ChatPaneProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const showWelcome = messages.length === 0 && !typing && !loading;
  const lastRole = messages[messages.length - 1]?.role;
  const lastUserMessageId = [...messages].reverse().find((message) => message.role === 'user')?.id;
  const lastMessage = messages[messages.length - 1];
  // A trailing user message means the previous assistant is not regeneratable:
  // doing so would truncate and lose the unanswered question.
  const lastAssistantMessageId =
    lastMessage?.role === 'assistant' ? lastMessage.id : undefined;

  useEffect(() => {
    if (messages.length === 0 && !typing) return;
    const node = scrollRef.current;
    if (!node) return;
    if (atBottomRef.current || lastRole === 'user') {
      node.scrollTo?.({ top: node.scrollHeight });
    }
  }, [messages, typing, lastRole]);

  const modelBanner = !hasApiKey ? (
    <div className="flex items-center justify-between gap-3 rounded-xl bg-[#0071e3]/5 px-4 py-2.5 dark:bg-[#0a84ff]/10">
      <p className="text-[13px] text-gray-500 dark:text-[#a1a1a6]">
        未配置模型，当前使用模板计划。
      </p>
      <button
        type="button"
        onClick={onOpenSettings}
        className="shrink-0 rounded-full px-2 py-1 text-[13px] font-medium text-[#0071e3] transition-all duration-300 hover:opacity-80 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071e3]/30 motion-reduce:transition-none motion-reduce:active:scale-100 dark:text-[#4da3ff]"
      >
        去设置
      </button>
    </div>
  ) : null;

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col bg-white dark:bg-[#0f0f10]">
      <header
        className={`flex h-12 shrink-0 items-center justify-between gap-3 border-b border-gray-200/70 px-4 dark:border-white/10 md:px-6 ${
          showWelcome ? 'md:hidden' : ''
        }`}
      >
        <div className="flex min-w-0 items-center gap-2">
          {onOpenSidebar ? (
            <button
              type="button"
              aria-label="打开导航"
              aria-expanded={sidebarOpen}
              onClick={onOpenSidebar}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-gray-500 transition-all duration-300 hover:bg-black/[0.04] hover:opacity-80 hover:text-black active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071e3]/30 motion-reduce:transition-none motion-reduce:active:scale-100 dark:text-[#8e8e93] dark:hover:bg-white/[0.06] dark:hover:text-[#f5f5f7] md:hidden"
            >
              <MenuIcon className="h-4 w-4" />
            </button>
          ) : null}
          <span className="text-[13px] font-medium text-black dark:text-[#f5f5f7]">阿咲</span>
          <span className="text-[12px] text-gray-400 dark:text-[#8e8e93]">/</span>
          {workspace && onOpenProjects ? (
            <button
              type="button"
              aria-label={`打开项目：${workspace.name}`}
              onClick={onOpenProjects}
              className="max-w-[180px] truncate rounded-full px-2 py-1 text-[12px] font-medium text-gray-500 transition-all duration-300 hover:bg-black/[0.04] hover:opacity-80 hover:text-[#0071e3] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071e3]/30 motion-reduce:transition-none motion-reduce:active:scale-100 dark:text-[#8e8e93] dark:hover:bg-white/[0.06] dark:hover:text-[#4da3ff]"
            >
              {workspace.name}
            </button>
          ) : (
            <span className="truncate text-[12px] text-gray-500 dark:text-[#8e8e93]">
              {contextLabel}
            </span>
          )}
          <span className="truncate text-[12px] text-gray-500 dark:text-[#8e8e93]">
            · {dateLabel}
          </span>
        </div>
      </header>

      {showWelcome ? (
        <div className="relative flex min-h-0 flex-1 flex-col overflow-y-auto">
          {modelBanner ? (
            <div className="mx-auto w-full max-w-[760px] px-4 pt-4 md:px-0">
              {modelBanner}
            </div>
          ) : null}
          <div className="flex flex-1 items-center justify-center px-4 py-10 md:px-6">
            <div className="w-full max-w-[680px] -translate-y-[3vh]">
              <div className="flex flex-col items-center text-center">
                <p className="text-[12px] text-gray-400 dark:text-[#8e8e93]">
                  {homeGreeting(displayName, new Date())}
                </p>
                <h1 className="mt-1 text-[22px] font-semibold tracking-tight text-black dark:text-[#f5f5f7]">
                  {homeTitle}
                </h1>
                <p className="mt-2 text-[14px] leading-6 text-gray-500 dark:text-[#8e8e93]">
                  {homeGoal}
                </p>
                <p className="mt-1 text-[13px] leading-6 text-gray-400 dark:text-[#8e8e93]">
                  {homeHint}
                </p>
                {stats.length > 0 ? (
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                    {stats.map((stat) => (
                      <span
                        key={stat}
                        className="rounded-full bg-[#f5f5f7] px-3 py-1 text-[11px] text-gray-500 dark:bg-white/[0.08] dark:text-[#a1a1a6]"
                      >
                        {stat}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>

              {homeOverview ? <div className="mt-6 text-left">{homeOverview}</div> : null}

              <div className="mt-8">
                <Composer
                  hero
                  modelLabel={modelLabel}
                  text={composerText}
                  onTextChange={onComposerTextChange}
                  onSend={onSend}
                  {...(onFailedSend ? { onFailedSend } : {})}
                  disabled={typing || loading || submitting}
                  submitting={submitting}
                  {...(onOpenModelPicker ? { onOpenModelPicker } : {})}
                  attachments={attachments}
                  {...(onAttachmentsChange ? { onAttachmentsChange } : {})}
                  {...(permissions ? { permissions } : {})}
                  {...(onPermissionsChange ? { onPermissionsChange } : {})}
                />
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {!showWelcome ? (
      <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        onScroll={() => {
          const node = scrollRef.current;
          if (!node) return;
          atBottomRef.current =
            node.scrollHeight - node.scrollTop - node.clientHeight < 80;
        }}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-6 md:px-6"
      >
        <div className="mx-auto w-full max-w-[760px] space-y-6">
          {modelBanner}

          {loading ? (
            <p className="text-[13px] text-gray-500 dark:text-[#8e8e93]" role="status">
              正在打开对话…
            </p>
          ) : null}

          {messages.map((message) => {
            if (message.role === 'user') {
              return (
                <div key={message.id} className="group flex flex-col items-end">
                  <p className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl bg-[#0071e3] px-4 py-2.5 text-[14px] leading-6 text-white">
                    {message.text}
                  </p>
                  <UserAttachments items={message.attachments} />
                  {message.id === lastUserMessageId && onEditMessage ? (
                    <MessageActions
                      text={message.text}
                      showCopy={false}
                      disabled={typing || Boolean(message.streaming)}
                      onEdit={() => onEditMessage(message.id)}
                    />
                  ) : null}
                </div>
              );
            }
            const trace = message.trace ?? stepsToTrace(message.steps);
            // Entry points belong to a finished answer; while it streams the
            // work-process header is the live signal instead.
            const resultLinks = message.streaming ? [] : resultLinksFromTrace(trace);
            return (
              <div key={message.id} className="group">
                <div className="min-w-0">
                  <p className="text-[12px] font-medium text-gray-500 dark:text-[#8e8e93]">阿咲</p>
                  <TraceFlow
                    items={trace}
                    running={message.streaming === true}
                    referencesCount={message.references?.length ?? 0}
                    {...(message.startedAt !== undefined ? { startedAt: message.startedAt } : {})}
                  />
                  {message.text ? (
                    <div className="mt-1">
                      <MarkdownText text={message.text} />
                    </div>
                  ) : null}
                  {resultLinks.length > 0 ? (
                    <ResultLinks
                      links={resultLinks}
                      onOpen={{
                        plan: onOpenLongPlan,
                        task: onOpenTodayTasks,
                        profile: onOpenProfile
                      }}
                    />
                  ) : null}
                  {message.references && message.references.length > 0 ? (
                    <ReferenceList
                      items={message.references}
                      {...(onOpenReference ? { onOpen: onOpenReference } : {})}
                    />
                  ) : null}
                  {message.notice ? (
                    <p
                      role="status"
                      className="mt-2 text-[12px] leading-5 text-[#b25000] dark:text-[#ffb340]"
                    >
                      {message.notice}
                    </p>
                  ) : null}
                  <MessageActions
                    text={message.text}
                    disabled={typing || Boolean(message.streaming)}
                    {...(message.id === lastAssistantMessageId && onRegenerate
                      ? { onRegenerate: () => onRegenerate(message.id) }
                      : {})}
                  />
                </div>
              </div>
            );
          })}

          {typing && (typingStatus || !messages.some((message) => message.streaming)) ? (
            <p className="text-[13px] text-gray-500 dark:text-[#8e8e93]" role="status">
              {typingStatus ?? '正在输入…'}
            </p>
          ) : null}
        </div>
      </div>

      <Composer
        modelLabel={modelLabel}
        text={composerText}
        onTextChange={onComposerTextChange}
        onSend={onSend}
        {...(onFailedSend ? { onFailedSend } : {})}
        disabled={typing || loading || submitting}
        submitting={submitting}
        editing={editing}
        attachments={attachments}
        {...(onAttachmentsChange ? { onAttachmentsChange } : {})}
        {...(permissions ? { permissions } : {})}
        {...(onPermissionsChange ? { onPermissionsChange } : {})}
        {...(onStop && typing ? { onStop } : {})}
        {...(onCancelEdit ? { onCancelEdit } : {})}
        {...(onOpenModelPicker ? { onOpenModelPicker } : {})}
      />
      </div>
      ) : null}
    </div>
  );
}
