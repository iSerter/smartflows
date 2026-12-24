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
import { navigate, useRoute, type Route } from '../lib/router'
import { useTheme } from '../lib/theme'
import { getBadgePresentation } from '../model/taskPresentation'
import { liveEventsStore } from '../state/liveEvents'
import { useProjectData } from '../state/projectData'
import { sessionStore, useSessionState } from '../state/session'
import { useTaskDetail } from '../state/taskDetail'
import { Sheet, ToastProvider, pushToast } from '../ui'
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
  const handleDirtyChange = useCallback((dirty: boolean) => {
    dirtyRef.current = dirty
  }, [])

  const safeNavigate = useCallback((next: Route, opts?: { replace?: boolean }) => {
    if (
      dirtyRef.current &&
      !window.confirm('You have unsaved changes. Leave this view anyway?')
    ) {
      return
    }
    navigate(next, opts)
  }, [])

  const activeProjectId =
    parsedRoute?.projectId || session.defaultProjectId || ''

  const projectData = useProjectData(session.status === 'authenticated', activeProjectId)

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
  const taskDetail = useTaskDetail(activeProjectId, openTaskSlug)

  // Navigate back to Home with notice when a deep-linked task returns 404
  useEffect(() => {
    if (parsedRoute?.kind === 'task' && taskDetail.notFound && activeProjectId) {
      pushToast({
        title: `Task '${parsedRoute.slug}' not found`,
        description: 'Returned to repository Home.',
        tone: 'attention'
      })
      navigate({ kind: 'home', projectId: activeProjectId }, { replace: true })
    }
  }, [parsedRoute, taskDetail.notFound, activeProjectId])

  // Keep refs for persistent SSE store callbacks (EventSource NEVER recreates on project switch!)
  const activeProjectRef = useRef(activeProjectId)
  activeProjectRef.current = activeProjectId
  const openSlugRef = useRef(openTaskSlug)
  openSlugRef.current = openTaskSlug
  const refreshProjectDataRef = useRef(projectData.refreshProjectData)
  refreshProjectDataRef.current = projectData.refreshProjectData
  const reloadDetailRef = useRef(taskDetail.reload)
  reloadDetailRef.current = taskDetail.reload
  const projectsRef = useRef(projectData.projects)
  projectsRef.current = projectData.projects

  useEffect(() => {
    liveEventsStore.setCallbacks({
      getActiveProjectId: () => activeProjectRef.current,
      getOpenTaskSlug: () => openSlugRef.current,
      onRefetchTasks: (pid) => {
        void refreshProjectDataRef.current(pid, { background: true })
      },
      onRefetchTaskDetail: () => {
        void reloadDetailRef.current()
      },
      onErrorToast: (pid, slug, reason) => {
        const projName = projectsRef.current.find((p) => p.id === pid)?.name
        pushToast({
          title: `Background run failed (${slug})`,
          description: projName ? `[${projName}] ${reason}` : reason,
          tone: 'danger',
          durationMs: 8000
        })
      },
      onUnauthorized: () => {
        sessionStore.requireReauth()
      }
    })
  }, [])

  useEffect(() => {
    if (session.status !== 'authenticated' || session.reauthRequired) return
    liveEventsStore.start()
    void liveEventsStore.refreshRuns()
    return () => {
      liveEventsStore.stop()
    }
  }, [session.status, session.reauthRequired])

  const activeProject = projectData.projects.find((p) => p.id === activeProjectId)
  const activeTaskSummary = openTaskSlug
    ? projectData.tasks.find((t) => t.slug === openTaskSlug)
    : undefined

  const attentionCount = projectData.tasks.filter(
    (t) => getBadgePresentation(t.state.badge).needsHumanAttention
  ).length

  const routeKind = parsedRoute?.kind ?? 'home'
  const runsDockOpen =
    parsedRoute && parsedRoute.kind !== 'runs' ? Boolean(parsedRoute.runsOpen) : false

  const toggleRunsDock = useCallback(
    (nextOpen: boolean) => {
      if (!parsedRoute || parsedRoute.kind === 'runs') return
      navigate(
        {
          ...parsedRoute,
          runsOpen: nextOpen ? true : undefined
        },
        { replace: true }
      )
    },
    [parsedRoute]
  )

  const handleOpenRunsDock = useCallback(() => {
    toggleRunsDock(true)
  }, [toggleRunsDock])

  const handleStartPlanning = useCallback(
    async (slug: string) => {
      if (!activeProjectId) return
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
        void projectData.refreshProjectData(activeProjectId, { background: true })
        navigate(
          { kind: 'task', projectId: activeProjectId, slug, runsOpen: true },
          { replace: false }
        )
      } catch (err: any) {
        pushToast({
          title: 'Could not start planning',
          description: err?.message ?? String(err),
          tone: 'danger'
        })
      }
    },
    [activeProjectId, projectData]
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
        await projectData.refreshProjectData(activeProjectId, { background: true })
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
              }).then(() =>
                projectData.refreshProjectData(activeProjectId, { background: true })
              )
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
    [activeProjectId, projectData]
  )

  const handleRemovedProject = useCallback(
    async (removedId: string) => {
      const updated = await projectData.refreshProjects()
      if (removedId === activeProjectId) {
        const nextPid =
          updated.defaultProjectId ||
          updated.projects.find((p) => p.id !== removedId)?.id ||
          ''
        if (nextPid) {
          navigate({ kind: 'home', projectId: nextPid }, { replace: true })
        }
      }
    },
    [activeProjectId, projectData]
  )

  const sidebarNode = (
    <Sidebar
      collapsed={!compactViewport && sidebarCollapsed}
      activeKind={routeKind}
      activeSlug={openTaskSlug}
      tasks={projectData.tasks}
      tasksKnown={!projectData.error && projectData.unreadableTasks.length === 0}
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
                loadingBarVisible={projectData.refreshing || taskDetail.refreshing}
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
                  <main className="flex-1 min-h-0 overflow-y-auto">
                    {routeKind === 'home' && (
                      <HomeView
                        project={activeProject}
                        tasks={projectData.tasks}
                        unreadableTasks={projectData.unreadableTasks}
                        alerts={projectData.alerts}
                        onRefreshAlerts={() => {
                          if (activeProjectId) {
                            void projectData.refreshAlerts(activeProjectId)
                          }
                        }}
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
                        route={parsedRoute}
                        detail={taskDetail.detail}
                        loading={taskDetail.loading}
                        error={taskDetail.error}
                        compactViewport={compactViewport}
                        wideViewport={wideViewport}
                        inspectorOpen={inspectorOpen}
                        onInspectorOpenChange={setInspectorOpen}
                        onReloadDetail={async () => {
                          await Promise.all([
                            taskDetail.reload(),
                            projectData.refreshProjectData(activeProjectId, { background: true })
                          ])
                        }}
                        onOpenRunsDock={handleOpenRunsDock}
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
                        projectId={activeProjectId}
                        activeTab={parsedRoute.tab ?? 'doctor'}
                        onSelectTab={(tab) =>
                          navigate(
                            { ...parsedRoute, tab },
                            { replace: true }
                          )
                        }
                        onConfigSaved={async () => {
                          await projectData.refreshProjectData(activeProjectId, {
                            background: true
                          })
                        }}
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
                  void projectData.refreshProjectData(activeProjectId, { background: true })
                  navigate({
                    kind: 'task',
                    projectId: activeProjectId,
                    slug,
                    ...(launched ? { runsOpen: true } : {})
                  })
                }}
              />

              <RegisterRepoSheet
                open={registerRepoOpen}
                onOpenChange={setRegisterRepoOpen}
                onRegistered={(proj) => {
                  void projectData.refreshProjects()
                  safeNavigate({ kind: 'home', projectId: proj.id })
                }}
              />

              {/* Draft-preserving 401 re-authentication overlay */}
              <ReauthOverlaySheet
                open={session.reauthRequired}
                onAuthenticated={(defaultPid) => {
                  sessionStore.markAuthenticated(defaultPid)
                  liveEventsStore.start()
                  void liveEventsStore.refreshRuns()
                  if (activeProjectId) {
                    void projectData.refreshProjectData(activeProjectId, { background: true })
                  }
                }}
              />
            </div>
          </ToastProvider>
        </RadixTooltip.Provider>
      </MotionConfig>
    </LazyMotion>
  )
}
