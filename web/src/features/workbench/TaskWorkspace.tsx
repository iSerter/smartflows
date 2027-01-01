import {
  CheckCircle2,
  CheckSquare,
  Edit3,
  FilePlus2,
  GitMerge,
  Info,
  ListTree,
  MessageSquarePlus,
  MoreHorizontal,
  RotateCcw,
  SearchCheck,
  ShieldCheck,
  StickyNote,
  XCircle
} from 'lucide-react'
import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import {
  saveTaskBrief,
  saveTaskMasterPlan,
  type ApiError,
  type FullTaskDetail,
  type WorkflowCatalogEntryWire
} from '../../api'
import { LoadNotice, RefreshNotice } from '../../app/LoadNotice'
import { cn } from '../../lib/cn'
import type { AnchoredHeading } from '../../lib/headingAnchors'
import {
  navigate,
  patchRoute,
  type DiffLayoutMode,
  type InspectorTabId,
  type Route,
  type TaskViewMode
} from '../../lib/router'
import type { ChecklistFixTarget } from '../../model/approvalChecklist'
import {
  buildDocCatalog,
  type DocCatalogItem,
  type QuickComparePreset
} from '../../model/docCatalog'
import {
  buildDraftStorageKey,
  clearDraftFromStorage,
  createInitialEditorSession,
  editorSessionReducer,
  readDraftFromStorage,
  unsavedDraft,
  writeDraftToStorage,
  type EditableDocKind
} from '../../model/editorSession'
import type { BoardAction } from '../../model/implementationModel'
import { hasLiveMasterRun, type NextActionKind } from '../../model/taskPresentation'
import {
  Button,
  MenuContent,
  MenuItem,
  MenuRoot,
  MenuSeparator,
  MenuTrigger,
  Sheet,
  Tooltip,
  pushToast
} from '../../ui'
import { useTaskAction, type ActionOutcome } from '../../state/actions'
import { manualWorkOf, protectedPathsScope, wavePaths } from '../../model/buildActivity'
import { BuildStatus } from './BuildStatus'
import { ClarifySheet } from '../clarify/ClarifySheet'
import { DocumentBar } from './DocumentBar'
import { EscalationBanner } from './EscalationBanner'
import { LifecycleStepper } from './LifecycleStepper'
import type { HeadingJumpRequest } from './MarkdownReader'
import { NextActionCard } from './NextActionCard'
import { ProvenancePopover } from './ProvenancePopover'
import { ReaderCanvas } from './ReaderCanvas'
import { AcknowledgeSheet, type Acknowledgement } from './sheets/AcknowledgeSheet'
import { ImplementSheet, type ImplementScope } from './sheets/ImplementSheet'
import { SubtaskDiffSheet, type DiffTarget } from './sheets/SubtaskDiffSheet'
import { FindingsTab } from './inspector/FindingsTab'
import { InfoTab } from './inspector/InfoTab'
import { NotesTab } from './inspector/NotesTab'
import { OutlineTab } from './inspector/OutlineTab'
import { ApproveSheet } from './sheets/ApproveSheet'
import { ChangeWorkflowSheet } from './sheets/ChangeWorkflowSheet'
import { ConflictSheet, type ConflictStrategy } from './sheets/ConflictSheet'
import { MasterSheet } from './sheets/MasterSheet'
import { ReviewSheet } from './sheets/ReviewSheet'
import { ProposeSheet } from './sheets/ProposeSheet'

type TaskRoute = Extract<Route, { kind: 'task' }>

export function TaskWorkspace({
  route,
  detail,
  workflows = [],
  error,
  notFound,
  compactViewport,
  wideViewport,
  inspectorOpen,
  onInspectorOpenChange,
  onReloadDetail,
  onDirtyChange
}: {
  route: TaskRoute
  detail: FullTaskDetail | null
  workflows?: WorkflowCatalogEntryWire[]
  /** Can come with a detail from before. */
  error: string | null
  notFound: boolean
  compactViewport: boolean
  wideViewport: boolean
  inspectorOpen: boolean
  onInspectorOpenChange: (open: boolean) => void
  onReloadDetail: () => Promise<void>
  onDirtyChange: (dirty: boolean) => void
}) {
  const [activeSheet, setActiveSheet] = useState<
    null | 'propose' | 'review' | 'master' | 'approve' | 'conflict' | 'change-workflow'
  >(null)
  const { run, isBusy } = useTaskAction()
  const busyAction = isBusy(route.projectId, route.slug)
  const [buildScope, setBuildScope] = useState<ImplementScope | null>(null)
  const [diffTarget, setDiffTarget] = useState<DiffTarget | null>(null)
  const [acknowledging, setAcknowledging] = useState<
    { kind: 'protected-paths'; subtaskId: string } | { kind: 'baseline' } | null
  >(null)
  const [findingsScope, setFindingsScope] = useState('')
  const [jumpRequest, setJumpRequest] = useState<HeadingJumpRequest | null>(null)
  const jumpNonceRef = useRef(0)

  const [editorSession, dispatchEditor] = useReducer(
    editorSessionReducer,
    undefined,
    createInitialEditorSession
  )

  const editorIsDirty =
    editorSession.status === 'dirty' || editorSession.status === 'conflict'

  useEffect(() => {
    onDirtyChange(editorIsDirty)
    return () => onDirtyChange(false)
  }, [editorIsDirty, onDirtyChange])

  const catalog = useMemo(() => (detail ? buildDocCatalog(detail) : null), [detail])

  const primaryKey = useMemo(() => {
    if (!catalog) return 'brief'
    if (route.doc && catalog.byKey.has(route.doc)) return route.doc
    return catalog.defaultPrimaryKey
  }, [catalog, route.doc])

  const secondaryKey = useMemo(() => {
    if (!catalog) return 'brief'
    if (route.cmp && catalog.byKey.has(route.cmp)) return route.cmp
    return catalog.defaultSecondaryKey
  }, [catalog, route.cmp])

  const mode: TaskViewMode = route.mode ?? 'read'
  const diffLayout: DiffLayoutMode = route.diff ?? 'unified'
  const inspectorTab: InspectorTabId = route.inspector ?? 'outline'

  const updateTaskRoute = useCallback(
    (patch: Partial<Omit<TaskRoute, 'kind'>>, opts: { replace: boolean } = { replace: true }) => {
      patchRoute({ kind: 'task', projectId: route.projectId, slug: route.slug }, patch, opts)
    },
    [route.projectId, route.slug]
  )
  const openRunsDock = useCallback(() => updateTaskRoute({ runsOpen: true }), [updateTaskRoute])

  // Observe external disk updates while editing (SSE drift detection without mutating baseSha256)
  useEffect(() => {
    if (!detail || editorSession.status === 'idle' || !editorSession.kind) return
    // Right after saving, the page still holds the text from before.
    if (editorSession.status === 'saved') return
    const liveSha =
      editorSession.kind === 'master'
        ? detail.state.masterPlanState.diskSha256
        : detail.state.currentBriefSha256
    const liveContent =
      editorSession.kind === 'master'
        ? detail.documents.masterPlanMarkdown
        : detail.documents.briefMarkdown
    dispatchEditor({
      type: 'EXTERNAL_DISK_UPDATE',
      diskSha256: liveSha,
      diskContent: liveContent
    })
  }, [
    detail?.state.masterPlanState.diskSha256,
    detail?.state.currentBriefSha256,
    detail?.documents.masterPlanMarkdown,
    detail?.documents.briefMarkdown,
    editorSession.status,
    editorSession.kind
  ])

  // Drafts are written 300 ms after the last change, or at once when the page or the editor goes away.
  const pendingDraftRef = useRef<{ key: string; content: string } | null>(null)
  const draft = unsavedDraft(editorSession)
  pendingDraftRef.current =
    editorSession.kind && draft !== null
      ? { key: buildDraftStorageKey(route.projectId, route.slug, editorSession.kind), content: draft }
      : null
  const flushDraft = useCallback(() => {
    const pending = pendingDraftRef.current
    if (pending) writeDraftToStorage(pending.key, pending.content)
  }, [])

  useEffect(() => {
    if (draft === null) return
    const timer = setTimeout(flushDraft, 300)
    return () => clearTimeout(timer)
  }, [draft, flushDraft])

  useEffect(() => {
    window.addEventListener('pagehide', flushDraft)
    return () => {
      window.removeEventListener('pagehide', flushDraft)
      flushDraft()
    }
  }, [flushDraft])

  const closeEditor = useCallback(() => {
    flushDraft()
    dispatchEditor({ type: 'DISCARD' })
  }, [flushDraft])

  // Sync deep-linked `?h=...` on initial load / route change
  useEffect(() => {
    if (!route.h) return
    jumpNonceRef.current += 1
    setJumpRequest({ heading: route.h, nonce: jumpNonceRef.current })
  }, [route.h, route.slug])

  const startEditingDoc = useCallback(
    (kind: EditableDocKind) => {
      if (!detail) return
      const baseSha256 =
        kind === 'master'
          ? detail.state.masterPlanState.diskSha256
          : detail.state.currentBriefSha256
      const baseContent =
        kind === 'master'
          ? (detail.documents.masterPlanMarkdown ?? '')
          : detail.documents.briefMarkdown

      const draftKey = buildDraftStorageKey(route.projectId, route.slug, kind)
      const restoredDraft = readDraftFromStorage(draftKey)
      if (restoredDraft !== null && restoredDraft !== baseContent) {
        pushToast({
          title: 'Restored unsaved draft',
          description: 'Recovered your in-progress draft from this tab.',
          tone: 'info'
        })
      }

      dispatchEditor({
        type: 'START_EDIT',
        kind,
        baseSha256,
        baseContent,
        restoredDraft
      })
      updateTaskRoute({ doc: kind, mode: 'edit' })
    },
    [detail, route.projectId, route.slug, updateTaskRoute]
  )

  // If URL already has mode=edit on reload, initialize the editor session automatically
  useEffect(() => {
    if (!detail || !catalog) return
    if (mode === 'edit' && editorSession.status === 'idle') {
      const doc = catalog.byKey.get(primaryKey)
      if (doc?.editableKind) {
        startEditingDoc(doc.editableKind)
      } else {
        updateTaskRoute({ mode: 'read' })
      }
    }
  }, [detail, catalog, mode, primaryKey, editorSession.status, startEditingDoc, updateTaskRoute])

  const confirmLeaveDirtyEditor = useCallback((): boolean => {
    if (!editorIsDirty) return true
    return window.confirm('You have unsaved editor changes. Leave edit mode? (Your draft stays saved in this tab.)')
  }, [editorIsDirty])

  const handleSaveEditor = useCallback(async () => {
    if (!editorSession.kind) return
    dispatchEditor({ type: 'SAVE_START' })
    const expectedSha256 = editorSession.baseSha256 ?? undefined
    const kind = editorSession.kind
    const draftContent = editorSession.draftContent

    try {
      let newSha = ''
      if (kind === 'brief') {
        const res = await saveTaskBrief(
          route.slug,
          draftContent,
          route.projectId,
          expectedSha256
        )
        newSha = res.briefSha256
      } else {
        const res = await saveTaskMasterPlan({
          slug: route.slug,
          content: draftContent,
          expectedSha256,
          projectId: route.projectId
        })
        newSha = res.sha256
      }

      // First, so that leaving at this moment cannot bring the saved draft back.
      pendingDraftRef.current = null
      clearDraftFromStorage(buildDraftStorageKey(route.projectId, route.slug, kind))
      dispatchEditor({ type: 'SAVE_SUCCESS', newSha256: newSha, savedContent: draftContent })
      pushToast({
        title: kind === 'master' ? 'Master plan saved' : 'Task brief saved',
        description: 'Saved cleanly with CAS verification.',
        tone: 'success'
      })
      await onReloadDetail()
      updateTaskRoute({ mode: 'read' })
    } catch (err: any) {
      const apiErr = err as ApiError
      if (apiErr?.code === 'CAS_CONFLICT') {
        await onReloadDetail()
        dispatchEditor({
          type: 'SAVE_CONFLICT',
          currentSha256: apiErr.currentSha256 ?? null,
          errorMessage: apiErr.message
        })
      } else {
        dispatchEditor({
          type: 'SAVE_ERROR',
          errorMessage: apiErr?.message ?? String(err)
        })
      }
    }
  }, [editorSession, route.projectId, route.slug, onReloadDetail, updateTaskRoute])

  const token = detail?.activity.token ?? ''
  const target = { projectId: route.projectId, slug: route.slug, token }

  const runAction = async (
    action: string,
    payload?: Record<string, unknown>,
    successMsg?: string
  ): Promise<void> => {
    await startAction(action, payload, successMsg)
  }

  const startAction = (
    action: string,
    payload?: Record<string, unknown>,
    successMsg?: string
  ): Promise<ActionOutcome> =>
    run({
      ...target,
      action,
      payload,
      // These can run for several subtasks or escalations at once.
      target: [payload?.subtaskId, payload?.escalationId].filter(Boolean).join() || undefined,
      failure: `Action failed (${action})`,
      onAccepted: (res) => {
        setActiveSheet(null)
        setBuildScope(null)
        setAcknowledging(null)
        if (res?.queued) {
          pushToast({
            title: successMsg ?? `Started ${action}`,
            description: 'Streaming live output in the Runs dock.',
            tone: 'info'
          })
          openRunsDock()
        } else if (successMsg) {
          pushToast({ title: successMsg, tone: 'success' })
        }
      }
    })

  const handleToggleArchive = (item: DocCatalogItem) => {
    const { proposalId } = item
    if (!proposalId) return
    const wasInactive = item.proposalStatus === 'inactive'
    const setArchived = (archived: boolean, onAccepted?: () => void) =>
      void run({
        ...target,
        action: archived ? 'archive-proposal' : 'restore-proposal',
        payload: { proposalId },
        target: proposalId,
        failure: `Could not ${archived ? 'archive' : 'restore'} ${proposalId}`,
        onAccepted
      })
    setArchived(!wasInactive, () =>
      pushToast({
        title: wasInactive ? `Restored ${proposalId}` : `Archived ${proposalId}`,
        tone: 'neutral',
        actionLabel: 'Undo',
        onAction: () => setArchived(wasInactive)
      })
    )
  }

  const focusHeading = useCallback(
    (targetHeading: string, forceMaster: boolean) => {
      jumpNonceRef.current += 1
      const nextNonce = jumpNonceRef.current

      if (forceMaster) {
        const masterInCompare =
          mode === 'compare' && (primaryKey === 'master' || secondaryKey === 'master')
        if (!masterInCompare) {
          updateTaskRoute({
            doc: 'master',
            mode: mode === 'edit' || mode === 'diff' ? 'read' : mode,
            h: targetHeading
          })
        } else {
          updateTaskRoute({ h: targetHeading })
        }
      } else {
        updateTaskRoute({
          mode: mode === 'edit' || mode === 'diff' ? 'read' : mode,
          h: targetHeading
        })
      }

      setJumpRequest({ heading: targetHeading, nonce: nextNonce })
    },
    [mode, primaryKey, secondaryKey, updateTaskRoute]
  )

  const handleHeadingMissing = useCallback(
    (heading: string, suggestion: AnchoredHeading | null) => {
      pushToast({
        title: 'Heading not found in current document',
        description: suggestion
          ? `"${heading}" is not present. Closest match: "${suggestion.text}".`
          : `"${heading}" is not present in this revision.`,
        tone: 'attention',
        ...(suggestion
          ? {
              actionLabel: 'Jump to closest',
              onAction: () => focusHeading(suggestion.rawLine, false)
            }
          : {})
      })
    },
    [focusHeading]
  )

  const implementation = detail?.state.implementation
  const openFindings = (scope: string) => {
    setFindingsScope(scope)
    updateTaskRoute({ inspector: 'findings' })
    onInspectorOpenChange(true)
  }
  const openBoard = (patch: Partial<TaskRoute> = {}) => {
    if (!confirmLeaveDirtyEditor()) return
    closeEditor()
    updateTaskRoute({ doc: 'dag', mode: 'read', ...patch })
  }
  const openDoctor = () =>
    navigate({ kind: 'settings', projectId: route.projectId, tab: 'doctor' })
  const openWorkflowSettings = () =>
    navigate({ kind: 'settings', projectId: route.projectId, tab: 'workflows' })

  const handleBoardAction = (action: BoardAction, subtaskId?: string) => {
    switch (action.id) {
      case 'run-subtask':
      case 'run-wave':
      case 'rebuild-fresh':
        setBuildScope((action.request?.payload ?? {}) as ImplementScope)
        break
      case 'rerun-checks':
        void runAction('check', { ...action.request?.payload }, `Checks of ${subtaskId} started`)
        break
      case 'view-diff':
        if (subtaskId) setDiffTarget({ subtaskId })
        break
      case 'view-findings':
        openFindings(subtaskId ?? '')
        break
      case 'ack-protected-paths':
        if (subtaskId) setAcknowledging({ kind: 'protected-paths', subtaskId })
        break
      case 'ack-baseline':
        setAcknowledging({ kind: 'baseline' })
        break
      case 'revise-master':
        setActiveSheet('master')
        break
      case 'open-doctor':
        openDoctor()
        break
      case 'watch-live':
        openRunsDock()
        break
    }
  }

  const handleNextAction = (kind: NextActionKind) => {
    switch (kind) {
      case 'change-workflow':
        setActiveSheet('change-workflow')
        break
      case 'restore-workflow':
        openWorkflowSettings()
        break
      case 'start-implementation':
      case 'resume-implementation':
        setBuildScope({})
        break
      case 'resolve-implementation':
        if (implementation?.pause?.reason === 'review-blocked') {
          setFindingsScope(implementation.pause.scopeId ?? '')
          onInspectorOpenChange(true)
          openBoard({ inspector: 'findings' })
        } else openBoard()
        break
      case 'view-merge-instructions':
        openBoard()
        break
      case 'ack-protected-paths': {
        const scopeId = implementation ? protectedPathsScope(implementation) : null
        if (scopeId) setAcknowledging({ kind: 'protected-paths', subtaskId: scopeId })
        else openBoard()
        break
      }
      case 'ack-baseline':
        setAcknowledging({ kind: 'baseline' })
        break
      case 'open-doctor':
        openDoctor()
        break
      case 'start-planning':
        void runAction('plan', undefined, 'Planning batch started')
        break
      case 'watch-live':
        openRunsDock()
        break
      case 'answer-clarify':
        updateTaskRoute({ clarify: true }, { replace: false })
        break
      case 'resolve-conflict':
        setActiveSheet('conflict')
        break
      case 'synthesize-master':
      case 'revise-master':
        setActiveSheet('master')
        break
      case 'approve-and-split':
      case 'review-edits-and-approve':
        setActiveSheet('approve')
        break
      case 'split-into-subtasks':
        void runAction('split', undefined, 'Subtask DAG split started')
        break
      case 'view-subtask-dag':
        updateTaskRoute({ doc: 'dag', mode: 'read' })
        break
      case 'reopen-task':
        handleResolutionChange('reopen')
        break
    }
  }

  const handleResolutionChange = (action: 'complete' | 'cancel' | 'reopen') => {
    const reopen = { ...target, action: 'reopen', failure: 'Could not reopen task' }
    if (action === 'reopen') {
      void run({
        ...reopen,
        onAccepted: () =>
          void pushToast({
            title: 'Task reopened',
            description: 'Restored computed readiness state.',
            tone: 'info'
          })
      })
      return
    }
    void run({
      ...target,
      action,
      failure: `Could not ${action} task`,
      onAccepted: () =>
        void pushToast({
          title: action === 'complete' ? 'Marked as completed' : 'Task cancelled',
          tone: action === 'complete' ? 'success' : 'neutral',
          actionLabel: 'Undo',
          onAction: () => void run(reopen)
        })
    })
  }

  const handleFixChecklist = (target: ChecklistFixTarget) => {
    switch (target.kind) {
      case 'conflict':
        setActiveSheet('conflict')
        break
      case 'edit-master':
        startEditingDoc('master')
        break
      case 'findings':
        updateTaskRoute({ inspector: 'findings' })
        onInspectorOpenChange(true)
        break
      case 'revise-master':
        setActiveSheet('master')
        break
    }
  }

  if (!detail && error === null) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-xs text-fg-muted">
        Loading workspace…
      </div>
    )
  }

  if (!detail || !catalog) {
    return (
      <div className="p-6">
        <LoadNotice
          title="Could not load this task"
          detail={error}
          onRetry={() => void onReloadDetail()}
        />
      </div>
    )
  }

  // Read from the live state, so the sheet always lists what the server would accept.
  const waitingWave =
    acknowledging?.kind === 'protected-paths' ? /^W(\d+)$/.exec(acknowledging.subtaskId) : null
  const waitingPaths =
    acknowledging?.kind !== 'protected-paths'
      ? []
      : waitingWave
        ? implementation
          ? wavePaths(implementation, Number(waitingWave[1]))
          : []
        : (implementation?.subtasks.find((t) => t.subtaskId === acknowledging.subtaskId)
            ?.unacknowledgedProtectedPaths ?? [])
  const acknowledgement: Acknowledgement | null =
    acknowledging?.kind === 'protected-paths' && waitingPaths.length > 0
      ? { ...acknowledging, paths: waitingPaths }
      : acknowledging?.kind === 'baseline' && implementation?.pause?.reason === 'baseline-red'
        ? {
            kind: 'baseline',
            message: implementation.pause.message,
            evidencePaths: implementation.pause.evidencePaths
          }
        : null
  const escalations = implementation?.openEscalations ?? []

  const primaryDoc = catalog.byKey.get(primaryKey) ?? catalog.items[0]!
  const secondaryDoc = catalog.byKey.get(secondaryKey) ?? catalog.items[0]!

  const inspectorBody = (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-1 border-b border-hairline bg-surface px-3 py-2.5">
        {(
          [
            { id: 'outline', label: 'Outline', icon: ListTree },
            { id: 'findings', label: 'Findings', icon: CheckSquare },
            { id: 'notes', label: 'Notes', icon: StickyNote },
            { id: 'info', label: 'Info', icon: Info }
          ] as const
        ).map(({ id, label, icon: Icon }) => {
          const active = inspectorTab === id
          return (
            <button
              key={id}
              type="button"
              onClick={() => updateTaskRoute({ inspector: id })}
              className={cn(
                'inline-flex flex-1 items-center justify-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer',
                active
                  ? 'bg-accent-tint text-accent-link font-semibold'
                  : 'text-fg-secondary hover:bg-surface-subtle hover:text-fg'
              )}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span>{label}</span>
            </button>
          )
        })}
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        {inspectorTab === 'outline' && (
          <OutlineTab
            markdown={primaryDoc.content}
            isMasterOrPlan={
              primaryDoc.key === 'master' || primaryDoc.group === 'plans'
            }
            onJumpToHeading={(h) => focusHeading(h, false)}
          />
        )}
        {inspectorTab === 'findings' && (
          <FindingsTab
            detail={detail}
            slug={route.slug}
            projectId={route.projectId}
            initialSearch={findingsScope}
            onOpenCode={setDiffTarget}
            onJumpToMasterHeading={(h) => focusHeading(h, true)}
          />
        )}
        {inspectorTab === 'notes' && (
          <NotesTab
            projectId={route.projectId}
            slug={route.slug}
            detail={detail}
            onNoteAdded={onReloadDetail}
          />
        )}
        {inspectorTab === 'info' && (
          <InfoTab
            detail={detail}
            projectId={route.projectId}
            slug={route.slug}
            onReloadDetail={onReloadDetail}
            onOpenChangeWorkflow={() => setActiveSheet('change-workflow')}
            onOpenWorkflowSettings={openWorkflowSettings}
            onWorktreeRemoved={() => {
              patchRoute(
                { kind: 'task', projectId: route.projectId, slug: route.slug },
                { kind: 'home' }
              )
            }}
          />
        )}
      </div>
    </div>
  )

  return (
    <div className="flex h-full min-h-0 overflow-hidden">
      {/* Main Task Column */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Task Header: Stepper + NextAction + Secondary Action Bar */}
        <div className="shrink-0 space-y-3.5 border-b border-hairline bg-canvas px-5 py-4">
          {error !== null &&
            (notFound ? (
              <LoadNotice
                title="This task no longer exists on disk"
                detail="Your unsaved edits are still here. Copy them if you need them."
                onRetry={() => void onReloadDetail()}
              />
            ) : (
              <RefreshNotice detail={error} onRetry={() => void onReloadDetail()} />
            ))}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <LifecycleStepper state={detail.state} />
            <ProvenancePopover detail={detail} />
          </div>

          <NextActionCard
            detail={detail}
            busy={busyAction}
            onTriggerNextAction={handleNextAction}
          />

          <BuildStatus
            projectId={route.projectId}
            slug={route.slug}
            state={implementation}
            manualWork={manualWorkOf(implementation, detail.records?.taskGraph)}
            canImplement={Boolean(detail.state.canImplement)}
            stale={error !== null}
            busy={busyAction}
            onCleanUp={() => setBuildScope({ cleanup: true })}
            onReviewPaths={(subtaskId) => setAcknowledging({ kind: 'protected-paths', subtaskId })}
          />

          {escalations.length > 0 && (
            <div className="max-h-72 overflow-y-auto">
              <EscalationBanner
                escalations={escalations}
                busy={busyAction}
                onRevise={() => setActiveSheet('master')}
                onDismiss={(escalationId, rationale) =>
                  void runAction(
                    'dismiss-escalation',
                    { escalationId, rationale },
                    `Dismissed ${escalationId}`
                  )
                }
              />
            </div>
          )}

          {/* Secondary Action Bar (unbounded actions always 1 click away) */}
          <div className="flex flex-wrap items-center gap-2">
            <Tooltip content="Request additional plan proposal(s)">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setActiveSheet('propose')}
              >
                <FilePlus2 className="h-4 w-4" />
                <span>+ Proposal</span>
              </Button>
            </Tooltip>

            <Tooltip content="Launch targeted review with custom rubric">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setActiveSheet('review')}
              >
                <SearchCheck className="h-4 w-4" />
                <span>+ Review &amp; rubric</span>
              </Button>
            </Tooltip>

            <Tooltip content="Synthesize or revise the Master Plan">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setActiveSheet('master')}
              >
                <GitMerge className="h-4 w-4" />
                <span>
                  {detail.state.masterPlanState.exists
                    ? 'Revise master'
                    : 'Synthesize master'}
                </span>
              </Button>
            </Tooltip>

            <Tooltip content="Add human note (never launches an agent)">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  updateTaskRoute({ inspector: 'notes' })
                  onInspectorOpenChange(true)
                }}
              >
                <MessageSquarePlus className="h-4 w-4" />
                <span>Add note</span>
              </Button>
            </Tooltip>

            {primaryDoc.editableKind && mode !== 'edit' && (
              <Tooltip content={`Edit ${primaryDoc.shortLabel} (CAS protected)`}>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => startEditingDoc(primaryDoc.editableKind!)}
                >
                  <Edit3 className="h-4 w-4" />
                  <span>Edit</span>
                </Button>
              </Tooltip>
            )}

            <MenuRoot>
              <MenuTrigger asChild>
                <Button variant="ghost" size="sm" aria-label="More actions" className="px-2.5">
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </MenuTrigger>
              <MenuContent align="start">
                {detail.state.masterPlanState.exists && (
                  <MenuItem onSelect={() => setActiveSheet('approve')}>
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>Approve &amp; split…</span>
                  </MenuItem>
                )}
                {detail.state.conflict && (
                  <MenuItem
                    onSelect={() => setActiveSheet('conflict')}
                    disabled={hasLiveMasterRun(detail.state)}
                    destructive
                  >
                    <span>Resolve edit conflict…</span>
                  </MenuItem>
                )}
                <MenuItem onSelect={() => startEditingDoc('brief')}>
                  <Edit3 className="h-3.5 w-3.5" />
                  <span>Edit task brief</span>
                </MenuItem>
                {detail.state.masterPlanState.exists && (
                  <MenuItem onSelect={() => startEditingDoc('master')}>
                    <Edit3 className="h-3.5 w-3.5" />
                    <span>Edit master plan</span>
                  </MenuItem>
                )}
                <MenuItem onSelect={() => updateTaskRoute({ clarify: true }, { replace: false })}>
                  <span>Open Clarify gate…</span>
                </MenuItem>

                <MenuSeparator />

                {detail.state.badge !== 'COMPLETED' && (
                  <MenuItem onSelect={() => handleResolutionChange('complete')}>
                    <CheckCircle2 className="h-3.5 w-3.5 text-success-fg" />
                    <span>Mark as completed</span>
                  </MenuItem>
                )}

                {(detail.state.badge === 'COMPLETED' || detail.state.badge === 'CANCELLED') && (
                  <MenuItem onSelect={() => handleResolutionChange('reopen')}>
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Reopen task</span>
                  </MenuItem>
                )}

                {detail.state.badge !== 'CANCELLED' && (
                  <MenuItem
                    destructive
                    onSelect={() => handleResolutionChange('cancel')}
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    <span>Cancel task</span>
                  </MenuItem>
                )}
              </MenuContent>
            </MenuRoot>
          </div>
        </div>

        {/* Horizontal Document Bar */}
        <DocumentBar
          catalog={catalog}
          primaryKey={primaryKey}
          secondaryKey={secondaryKey}
          mode={mode}
          compactViewport={compactViewport}
          onSelectPrimary={(key) => {
            if (!confirmLeaveDirtyEditor()) return
            closeEditor()
            updateTaskRoute({
              doc: key,
              mode: mode === 'edit' ? 'read' : mode
            })
          }}
          onSelectSecondary={(key) => updateTaskRoute({ cmp: key })}
          onSwapPanes={() =>
            updateTaskRoute({ doc: secondaryKey, cmp: primaryKey })
          }
          onSelectMode={(nextMode) => {
            if (nextMode === mode) return
            if (mode === 'edit' && !confirmLeaveDirtyEditor()) return
            if (nextMode === 'edit' && primaryDoc.editableKind) {
              startEditingDoc(primaryDoc.editableKind)
            } else {
              closeEditor()
              updateTaskRoute({ mode: nextMode })
            }
          }}
          onQuickCompare={(preset: QuickComparePreset) => {
            if (!confirmLeaveDirtyEditor()) return
            closeEditor()
            updateTaskRoute({
              doc: preset.leftKey,
              cmp: preset.rightKey,
              mode: compactViewport && preset.preferredMode === 'compare' ? 'read' : preset.preferredMode
            })
          }}
          onToggleArchive={handleToggleArchive}
        />

        {/* Reader / Compare / Diff / Edit / DAG Canvas */}
        <div className="flex-1 min-h-0 overflow-hidden">
          <ReaderCanvas
            detail={detail}
            primaryDoc={primaryDoc}
            secondaryDoc={secondaryDoc}
            mode={mode}
            diffLayout={diffLayout}
            compactViewport={compactViewport}
            jumpRequest={jumpRequest}
            onHeadingMissing={handleHeadingMissing}
            onDiffLayoutChange={(next) => updateTaskRoute({ diff: next })}
            onOpenSubtaskSpec={(docKey) => updateTaskRoute({ doc: docKey, mode: 'read' })}
            onToggleArchive={handleToggleArchive}
            boardHandlers={{
              busy: busyAction,
              onAction: handleBoardAction,
              onStart: () => setBuildScope({}),
              onStop: () =>
                void runAction('stop-implementation', undefined, 'Stopping the build')
            }}
            editorSession={editorSession}
            onChangeDraft={(content) => dispatchEditor({ type: 'CHANGE_DRAFT', content })}
            onSaveEditor={handleSaveEditor}
            onCancelEditor={() => {
              if (!confirmLeaveDirtyEditor()) return
              closeEditor()
              updateTaskRoute({ mode: 'read' })
            }}
            onRebaseEditor={() => {
              if (!editorSession.kind) return
              const liveSha =
                editorSession.kind === 'master'
                  ? detail.state.masterPlanState.diskSha256
                  : detail.state.currentBriefSha256
              const liveContent =
                editorSession.kind === 'master'
                  ? (detail.documents.masterPlanMarkdown ?? '')
                  : detail.documents.briefMarkdown
              dispatchEditor({
                type: 'REBASE_ON_DISK',
                newBaseSha256: liveSha,
                newBaseContent: liveContent,
                keepDraft: true
              })
            }}
            onReloadEditorDisk={() => {
              if (!editorSession.kind) return
              const liveSha =
                editorSession.kind === 'master'
                  ? detail.state.masterPlanState.diskSha256
                  : detail.state.currentBriefSha256
              const liveContent =
                editorSession.kind === 'master'
                  ? (detail.documents.masterPlanMarkdown ?? '')
                  : detail.documents.briefMarkdown
              clearDraftFromStorage(
                buildDraftStorageKey(route.projectId, route.slug, editorSession.kind)
              )
              dispatchEditor({
                type: 'REBASE_ON_DISK',
                newBaseSha256: liveSha,
                newBaseContent: liveContent,
                keepDraft: false
              })
            }}
          />
        </div>
      </div>

      {/* Pinned Inspector (>=1280px) */}
      {wideViewport && inspectorOpen && (
        <aside
          aria-label="Task inspector"
          className="w-[360px] shrink-0 border-l border-hairline bg-surface overflow-hidden"
        >
          {inspectorBody}
        </aside>
      )}

      {/* Slide-over Inspector Sheet (<1280px) */}
      {!wideViewport && (
        <Sheet
          open={inspectorOpen}
          onOpenChange={onInspectorOpenChange}
          size="sm"
          title="Inspector"
        >
          <div className="-mx-5 -my-4 h-[calc(100vh-5rem)]">{inspectorBody}</div>
        </Sheet>
      )}

      {/* Action & Gate Sheets */}
      <ProposeSheet
        open={activeSheet === 'propose'}
        onOpenChange={(o) => !o && setActiveSheet(null)}
        slug={route.slug}
        projectId={route.projectId}
        config={detail.config}
        busy={busyAction}
        onLaunch={(payload) => runAction('propose', payload, 'Proposal batch started')}
      />

      <ReviewSheet
        open={activeSheet === 'review'}
        onOpenChange={(o) => !o && setActiveSheet(null)}
        slug={route.slug}
        projectId={route.projectId}
        detail={detail}
        busy={busyAction}
        onLaunch={(payload) => runAction('review', payload, 'Review started')}
      />

      <MasterSheet
        open={activeSheet === 'master'}
        onOpenChange={(o) => !o && setActiveSheet(null)}
        slug={route.slug}
        projectId={route.projectId}
        detail={detail}
        busy={busyAction}
        onLaunch={(payload) =>
          runAction(
            'master',
            {
              ...payload,
              // Review passes alone do not write a new plan, so they have no use for it.
              ...(escalations.length > 0 && !payload.skipInitialSynthesis
                ? { fromEscalation: true }
                : {})
            },
            'Master synthesis started'
          )
        }
      />

      <ApproveSheet
        open={activeSheet === 'approve'}
        onOpenChange={(o) => !o && setActiveSheet(null)}
        slug={route.slug}
        projectId={route.projectId}
        detail={detail}
        busy={busyAction}
        onApprove={({ split, acknowledgeStaleBrief }) =>
          runAction(
            'approve',
            { split, acknowledgeStaleBrief },
            split ? 'Master plan approved — splitting into subtasks' : 'Master plan approved'
          )
        }
        onSplitOnly={() => runAction('split', undefined, 'Subtask DAG split started')}
        onFixTarget={handleFixChecklist}
      />

      <ConflictSheet
        open={activeSheet === 'conflict'}
        onOpenChange={(o) => !o && setActiveSheet(null)}
        detail={detail}
        busy={busyAction}
        onInspectDiff={() =>
          updateTaskRoute({ doc: 'master', cmp: 'candidate', mode: 'diff' })
        }
        onResolve={(strategy: ConflictStrategy) =>
          runAction(
            'resolve-conflict',
            { strategy },
            strategy === 'merge' ? 'Conflict merge started' : 'Conflict resolved'
          )
        }
      />

      <ImplementSheet
        scope={buildScope}
        onClose={() => setBuildScope(null)}
        slug={route.slug}
        projectId={route.projectId}
        detail={detail}
        busy={busyAction}
        onLaunch={async (payload, allowLocal) => {
          if (allowLocal && (await startAction('allow-local', {})) !== 'accepted') return
          await runAction('implement', payload, payload.cleanup ? 'Clean-up started' : 'Build started')
        }}
      />

      <AcknowledgeSheet
        request={acknowledgement}
        onClose={() => setAcknowledging(null)}
        busy={busyAction}
        onViewDiff={(subtaskId) => {
          setAcknowledging(null)
          setDiffTarget({ subtaskId })
        }}
        onAccept={(request) =>
          request.kind === 'baseline'
            ? runAction('ack-baseline', undefined, 'Failing baseline accepted')
            : runAction(
                'ack-protected-paths',
                { subtaskId: request.subtaskId, paths: request.paths },
                `Protected files of ${request.subtaskId} accepted`
              )
        }
      />

      <SubtaskDiffSheet
        target={diffTarget}
        onClose={() => setDiffTarget(null)}
        slug={route.slug}
        projectId={route.projectId}
      />

      <ClarifySheet
        open={Boolean(route.clarify)}
        onOpenChange={(open) => {
          if (!open) updateTaskRoute({ clarify: undefined }, { replace: true })
        }}
        slug={route.slug}
        projectId={route.projectId}
        detail={detail}
        onSubmitted={(continued) => {
          if (continued) openRunsDock()
        }}
      />

      <ChangeWorkflowSheet
        open={activeSheet === 'change-workflow'}
        onOpenChange={(o) => !o && setActiveSheet(null)}
        projectId={route.projectId}
        slug={route.slug}
        detail={detail}
        workflows={workflows}
      />
    </div>
  )
}
