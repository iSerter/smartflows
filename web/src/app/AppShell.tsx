import { LazyMotion, MotionConfig, domAnimation } from 'motion/react'
import { Tooltip as RadixTooltip } from 'radix-ui'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { triggerTaskAction } from '../api'
import { HomeView } from '../features/home/HomeView'
import { NewTaskSheet } from '../features/home/NewTaskSheet'
import { RegisterRepoSheet } from '../features/home/RegisterRepoSheet'
import { RunsPanel } from '../features/runs/RunsPanel'
import { SettingsView } from '../features/settings/SettingsView'
import { TaskWorkspace } from '../features/workbench/TaskWorkspace'
import {
  isAtRoute,
  navigate,
  patchRoute,
  useRoute,
  type Route,
  type RoutePatch
} from '../lib/router'
import { useTheme } from '../lib/theme'
import { getBadgePresentation } from '../model/taskPresentation'
import { useProjectData } from '../state/projectData'
import { projectsQuery, queryClient, useLoadingBar } from '../state/queries'
import { sessionStore, useSessionState } from '../state/session'
import { liveSync } from '../state/sync'
import { useTaskDetail } from '../state/taskDetail'
import { useLiveSync } from '../state/useLiveSync'
import { Sheet, ToastProvider, pushToast } from '../ui'
import { LoadNotice } from './LoadNotice'
import { RunsDock } from './RunsDock'
import { Sidebar } from './Sidebar'
import { ReauthOverlaySheet } from './SignInSheet'
import { TopBar } from './TopBar'

function useViewportBuckets() {
  const [width, setWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440
  )
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return {
    compactViewport: width < 1024,
    wideViewport: width >= 1280
  }
}

export function AppShell() {
  const session = useSessionState()
  const { preference: themePref, setPreference: setThemePref } = useTheme()
  const { compactViewport, wideViewport } = useViewportBuckets()
  const parsedRoute = useRoute()

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false)
  const [inspectorOpen, setInspectorOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1280 : true
  )
  const [newTaskOpen, setNewTaskOpen] = useState(false)
  const [registerRepoOpen, setRegisterRepoOpen] = useState(false)

  const dirtyRef = useRef(false)
  const [dirty, setDirty] = useState(false)
  const handleDirtyChange = useCallback((next: boolean) => {
    dirtyRef.current = next
    setDirty(next)
  }, [])

  const mayLeave = useCallback(
    () =>
      !dirtyRef.current ||
      window.confirm('You have unsaved changes. Leave this view anyway?'),
    []
  )

  const safeNavigate = useCallback(
    (next: Route) => {
      if (mayLeave()) navigate(next)
    },
    [mayLeave]
  )

  /** For work that ends with a new page. Stays if the user has moved on in the meantime. */
  const leaveAfterWait = useCallback(
    (from: Route | null, patch: RoutePatch) => {
      if (from && isAtRoute(from) && mayLeave()) patchRoute(from, patch, { replace: false })
    },
    [mayLeave]
  )

  const activeProjectId =
    parsedRoute?.projectId || session.defaultProjectId || ''

  const authReady = session.status === 'authenticated'
  useLiveSync()
  const loadingBarVisible = useLoadingBar()
  const projectData = useProjectData(authReady, activeProjectId)

  // Redirect empty / unknown project routes to a valid project Home
  useEffect(() => {
    if (!projectData.projectsLoaded) return
    const fallbackProjectId =
      projectData.defaultProjectId || projectData.projects[0]?.id || ''
    if (!fallbackProjectId) return

    if (!parsedRoute) {
      navigate({ kind: 'home', projectId: fallbackProjectId }, { replace: true })
      return
    }

    const exists = projectData.projects.some((p) => p.id === parsedRoute.projectId)
    if (!exists) {
      pushToast({
        title: 'Unknown repository in URL',
        description: `Switched to ${projectData.projects[0]?.name ?? 'default repository'}.`,
        tone: 'info'
      })
      navigate({ kind: 'home', projectId: fallbackProjectId }, { replace: true })
    }
  }, [
    parsedRoute,
    projectData.projectsLoaded,
    projectData.projects,
    projectData.defaultProjectId
  ])

  const openTaskSlug = parsedRoute?.kind === 'task' ? parsedRoute.slug : null
  const taskDetail = useTaskDetail(authReady, activeProjectId, openTaskSlug)

  // A deleted task leads back to Home, but never away from unsaved edits. An answer from an
  // earlier visit does not count while a new request is on its way.
  const taskGone = taskDetail.notFound && !taskDetail.refreshing
  useEffect(() => {
    if (openTaskSlug === null || !taskGone || dirty) return
    pushToast({
      title: `Task '${openTaskSlug}' not found`,
      description: 'Returned to repository Home.',
      tone: 'attention'
    })
    navigate({ kind: 'home', projectId: activeProjectId }, { replace: true })
  }, [openTaskSlug, taskGone, dirty, activeProjectId])

  const activeProject = projectData.projects.find((p) => p.id === activeProjectId)
  const activeTaskSummary = openTaskSlug
    ? projectData.tasks?.find((t) => t.slug === openTaskSlug)
    : undefined

  const attentionCount = (projectData.tasks ?? []).filter(
    (t) => getBadgePresentation(t.state.badge).needsHumanAttention
  ).length

  const routeKind = parsedRoute?.kind ?? 'home'
  const runsDockOpen =
    parsedRoute && parsedRoute.kind !== 'runs' ? Boolean(parsedRoute.runsOpen) : false

  const toggleRunsDock = useCallback(
    (nextOpen: boolean) => {
      if (!parsedRoute || parsedRoute.kind === 'runs') return
      patchRoute(parsedRoute, { runsOpen: nextOpen ? true : undefined })
    },
    [parsedRoute]
  )

  const handleOpenRunsDock = useCallback(() => {
    toggleRunsDock(true)
  }, [toggleRunsDock])

  const handleStartPlanning = useCallback(
    async (slug: string) => {
      if (!parsedRoute) return
      try {
        await triggerTaskAction({
          slug,
          projectId: activeProjectId,
          action: 'plan'
        })
        pushToast({
          title: 'Planning started',
          description: `Streaming agents for ${slug}.`,
          tone: 'info'
        })
        void liveSync.refetchTask(activeProjectId, slug)
        leaveAfterWait(parsedRoute, { kind: 'task', slug, runsOpen: true })
      } catch (err: any) {
        pushToast({
          title: 'Could not start planning',
          description: err?.message ?? String(err),
          tone: 'danger'
        })
      }
    },
    [activeProjectId, parsedRoute, leaveAfterWait]
  )

  const handleResolveTask = useCallback(
    async (slug: string, action: 'complete' | 'cancel' | 'reopen') => {
      if (!activeProjectId) return
      try {
        await triggerTaskAction({
          slug,
          projectId: activeProjectId,
          action
        })
        await liveSync.refetchTask(activeProjectId, slug)
        if (action === 'reopen') {
          pushToast({
            title: `Reopened ${slug}`,
            tone: 'info'
          })
        } else {
          pushToast({
            title:
              action === 'complete'
                ? `Marked ${slug} as completed`
                : `Cancelled ${slug}`,
            tone: action === 'complete' ? 'success' : 'neutral',
            actionLabel: 'Undo',
            onAction: () => {
              void triggerTaskAction({
                slug,
                projectId: activeProjectId,
                action: 'reopen'
              }).then(() => liveSync.refetchTask(activeProjectId, slug))
            }
          })
        }
      } catch (err: any) {
        pushToast({
          title: `Could not ${action} ${slug}`,
          description: err?.message ?? String(err),
          tone: 'danger'
        })
      }
    },
    [activeProjectId]
  )

  const handleRemovedProject = useCallback(async (removedId: string) => {
    await liveSync.refetchProjects()
    const list = queryClient.getQueryData(projectsQuery().queryKey)
    const nextPid =
      list?.defaultProjectId || list?.projects.find((p) => p.id !== removedId)?.id
    if (nextPid) patchRoute({ projectId: removedId }, { kind: 'home', projectId: nextPid })
  }, [])

  const sidebarNode = (
    <Sidebar
      collapsed={!compactViewport && sidebarCollapsed}
      activeKind={routeKind}
      activeSlug={openTaskSlug}
      tasks={projectData.tasks}
      tasksError={projectData.tasksError}
      hasUnreadableTasks={projectData.unreadableTasks.length > 0}
      onRetryTasks={projectData.retryTasks}
      projectUnavailable={projectData.projectUnavailable}
      onSelectHome={() => {
        setMobileSidebarOpen(false)
        if (activeProjectId) safeNavigate({ kind: 'home', projectId: activeProjectId })
      }}
      onSelectTask={(slug) => {
        setMobileSidebarOpen(false)
        if (activeProjectId) {
          safeNavigate({ kind: 'task', projectId: activeProjectId, slug })
        }
      }}
      onSelectSettings={() => {
        setMobileSidebarOpen(false)
        if (activeProjectId) {
          safeNavigate({ kind: 'settings', projectId: activeProjectId, tab: 'doctor' })
        }
      }}
      onOpenNewTask={() => {
        setMobileSidebarOpen(false)
        setNewTaskOpen(true)
      }}
      onOpenRegister={() => {
        setMobileSidebarOpen(false)
        setRegisterRepoOpen(true)
      }}
    />
  )

  return (
    <LazyMotion features={domAnimation}>
      <MotionConfig
        reducedMotion="user"
        transition={{ duration: 0.18, ease: [0.2, 0.8, 0.2, 1] }}
      >
        <RadixTooltip.Provider>
          <ToastProvider>
            <div className="flex h-screen flex-col overflow-hidden bg-canvas text-fg">
              <TopBar
                projects={projectData.projects}
                activeProjectId={activeProjectId}
                defaultProjectId={projectData.defaultProjectId}
                activeTask={activeTaskSummary}
                attentionCount={attentionCount}
                criticalAlertCount={projectData.criticalCount}
                loadingBarVisible={loadingBarVisible}
                themePref={themePref}
                onThemeChange={setThemePref}
                onToggleSidebar={() => {
                  if (compactViewport) setMobileSidebarOpen((v) => !v)
                  else setSidebarCollapsed((v) => !v)
                }}
                onSelectProject={(pid) => {
                  safeNavigate({ kind: 'home', projectId: pid })
                }}
                onOpenRegister={() => setRegisterRepoOpen(true)}
                onRemovedProject={(id) => void handleRemovedProject(id)}
                onNavigateHome={() => {
                  if (activeProjectId) safeNavigate({ kind: 'home', projectId: activeProjectId })
                }}
                runsOpen={routeKind === 'runs' || runsDockOpen}
                onToggleRuns={() => {
                  if (routeKind === 'runs' && activeProjectId) {
                    safeNavigate({ kind: 'home', projectId: activeProjectId })
                  } else {
                    toggleRunsDock(!runsDockOpen)
                  }
                }}
                showInspectorToggle={routeKind === 'task'}
                inspectorOpen={inspectorOpen}
                onToggleInspector={() => setInspectorOpen((v) => !v)}
              />

              <div className="flex flex-1 min-h-0 overflow-hidden">
                {/* Desktop Sidebar */}
                {!compactViewport && sidebarNode}

                {/* Mobile Sidebar Drawer (<1024px) */}
                {compactViewport && (
                  <Sheet
                    open={mobileSidebarOpen}
                    onOpenChange={setMobileSidebarOpen}
                    side="left"
                    size="sm"
                    title="Workspace"
                  >
                    <div className="-mx-5 -my-4 h-[calc(100vh-5rem)]">{sidebarNode}</div>
                  </Sheet>
                )}

                {/* Main Content + Bottom Runs Dock */}
                <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
                  {projectData.projectsError !== null && (
                    <LoadNotice
                      className="m-4 shrink-0"
                      title={
                        projectData.projectsLoaded
                          ? 'Could not refresh the repository list. Showing the last loaded state.'
                          : 'Could not load the repository list'
                      }
                      detail={projectData.projectsError}
                      onRetry={projectData.retryProjects}
                    />
                  )}
                  <main className="flex-1 min-h-0 overflow-y-auto">
                    {routeKind === 'home' && (
                      <HomeView
                        project={activeProject}
                        tasks={projectData.tasks}
                        unreadableTasks={projectData.unreadableTasks}
                        tasksError={projectData.tasksError}
                        onRetryTasks={projectData.retryTasks}
                        alerts={projectData.alerts}
                        alertsError={projectData.alertsError}
                        onRefreshAlerts={projectData.recheckAlerts}
                        onOpenTask={(slug) =>
                          safeNavigate({ kind: 'task', projectId: activeProjectId, slug })
                        }
                        onOpenClarify={(slug) =>
                          safeNavigate({
                            kind: 'task',
                            projectId: activeProjectId,
                            slug,
                            clarify: true
                          })
                        }
                        onOpenNewTask={() => setNewTaskOpen(true)}
                        onStartPlanning={(slug) => void handleStartPlanning(slug)}
                        onOpenRuns={handleOpenRunsDock}
                        onResolveTask={(slug, action) => void handleResolveTask(slug, action)}
                      />
                    )}

                    {routeKind === 'task' && parsedRoute?.kind === 'task' && (
                      <TaskWorkspace
                        key={`${parsedRoute.projectId}::${parsedRoute.slug}`}
                        route={parsedRoute}
                        detail={taskDetail.detail}
                        error={taskDetail.error}
                        notFound={taskDetail.notFound}
                        compactViewport={compactViewport}
                        wideViewport={wideViewport}
                        inspectorOpen={inspectorOpen}
                        onInspectorOpenChange={setInspectorOpen}
                        onReloadDetail={taskDetail.reload}
                        onDirtyChange={handleDirtyChange}
                      />
                    )}

                    {routeKind === 'runs' && (
                      <div className="mx-auto max-w-6xl px-6 py-7 space-y-4">
                        <div>
                          <h1 className="text-xl font-semibold tracking-tight text-fg">
                            Live Agent Runs
                          </h1>
                          <p className="text-xs text-fg-secondary">
                            Real-time tool calls, thinking traces, and process-group cancellation across your local CLI agents.
                          </p>
                        </div>
                        <RunsPanel
                          activeProjectId={activeProjectId}
                          projects={projectData.projects}
                          expanded
                          onOpenTask={(pid, slug) =>
                            safeNavigate({ kind: 'task', projectId: pid, slug })
                          }
                        />
                      </div>
                    )}

                    {routeKind === 'settings' && parsedRoute?.kind === 'settings' && (
                      <SettingsView
                        key={activeProjectId}
                        projectId={activeProjectId}
                        activeTab={parsedRoute.tab ?? 'doctor'}
                        onSelectTab={(tab) =>
                          navigate(
                            { ...parsedRoute, tab },
                            { replace: true }
                          )
                        }
                        onConfigSaved={() => liveSync.refetchProject(activeProjectId)}
                        onDirtyChange={handleDirtyChange}
                      />
                    )}
                  </main>

                  {/* Dockable Runs Panel (hidden only when expanded full-page at #/p/:id/runs) */}
                  {routeKind !== 'runs' && !compactViewport && (
                    <RunsDock
                      open={runsDockOpen}
                      activeProjectId={activeProjectId}
                      projects={projectData.projects}
                      onToggleOpen={toggleRunsDock}
                      onExpandFull={() => {
                        if (activeProjectId) {
                          safeNavigate({ kind: 'runs', projectId: activeProjectId })
                        }
                      }}
                      onOpenTask={(pid, slug) =>
                        safeNavigate({ kind: 'task', projectId: pid, slug })
                      }
                    />
                  )}

                  {/* Compact viewport full-height Runs sheet */}
                  {routeKind !== 'runs' && compactViewport && (
                    <Sheet
                      open={runsDockOpen}
                      onOpenChange={toggleRunsDock}
                      size="lg"
                      title="Live Runs"
                    >
                      <RunsPanel
                        activeProjectId={activeProjectId}
                        projects={projectData.projects}
                        onOpenTask={(pid, slug) => {
                          toggleRunsDock(false)
                          safeNavigate({ kind: 'task', projectId: pid, slug })
                        }}
                      />
                    </Sheet>
                  )}
                </div>
              </div>

              {/* Global Slide-over Sheets */}
              <NewTaskSheet
                open={newTaskOpen}
                onOpenChange={setNewTaskOpen}
                projectId={activeProjectId}
                config={projectData.config}
                onCreated={(slug, launched) => {
                  void liveSync.refetchTask(activeProjectId, slug)
                  // This function is the one from the click, so the user may have moved on.
                  leaveAfterWait(parsedRoute, {
                    kind: 'task',
                    slug,
                    ...(launched ? { runsOpen: true } : {})
                  })
                }}
              />

              <RegisterRepoSheet
                open={registerRepoOpen}
                onOpenChange={setRegisterRepoOpen}
                onRegistered={(proj) => {
                  void liveSync.refetchProjects().then(() => {
                    leaveAfterWait(parsedRoute, { kind: 'home', projectId: proj.id })
                  })
                }}
              />

              {/* Draft-preserving 401 re-authentication overlay */}
              <ReauthOverlaySheet
                open={session.reauthRequired}
                onAuthenticated={(defaultPid) => void sessionStore.markAuthenticated(defaultPid)}
              />
            </div>
          </ToastProvider>
        </RadixTooltip.Provider>
      </MotionConfig>
    </LazyMotion>
  )
}
