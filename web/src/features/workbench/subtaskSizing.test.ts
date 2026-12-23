import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { ImplementationStateWire } from '../../../../src/schemas/wireTypes'
import type { EvaluatedTaskStateDto } from '../../api'
import { SubtaskDagView } from './SubtaskDagView'
import { SubtaskSizingNotice } from './SubtaskSizingNotice'

type Graph = NonNullable<ComponentProps<typeof SubtaskDagView>['taskGraph']>

const NOTICE = 'aria-label="Subtask count above target"'
const noop = () => {}

function makeGraph(count: number, over: Partial<Graph> = {}): Graph {
  return {
    subtasks: Array.from({ length: count }, (_, i) => ({
      id: `T${i + 1}`,
      slug: `subtask-${i + 1}`,
      title: `Subtask ${i + 1}`,
      wave: 0,
      isSharedContractWave0: false,
      dependsOn: [],
      ownedPaths: ['src/a.ts']
    })),
    sizing: { targetSubtasks: { min: 1, max: 2 }, justification: 'Independent adapters.' },
    ...over
  }
}

const implementation: ImplementationStateWire = {
  started: true,
  running: false,
  readyToMerge: false,
  currentWave: 0,
  waves: [{ wave: 0, status: 'open', subtaskIds: ['T1'], checks: 'none', passes: [] }],
  subtasks: [
    {
      subtaskId: 'T1',
      title: 'Subtask 1',
      wave: 0,
      status: 'ready',
      audit: 'none',
      checks: 'none',
      passes: [],
      unacknowledgedProtectedPaths: [],
      unsandboxed: false
    }
  ],
  readySubtaskIds: [],
  landedSubtaskIds: [],
  pause: null,
  openEscalations: [],
  warnings: []
}

const renderDag = (taskGraph: Graph, board = false) =>
  renderToStaticMarkup(
    createElement(SubtaskDagView, {
      taskGraph,
      subtaskPaths: [],
      onOpenSubtaskSpec: noop,
      state: { canImplement: true, ...(board ? { implementation } : {}) } as EvaluatedTaskStateDto,
      handlers: { busy: false, onAction: noop, onStart: noop, onStop: noop }
    })
  )
const renderNotice = (graph: Graph) => renderToStaticMarkup(createElement(SubtaskSizingNotice, { graph }))

describe('subtask sizing notice', () => {
  it.each([
    ['plain DAG', false, 'Execution Subtask DAG'],
    ['Wave Board', true, 'Wave Board']
  ])('appears in the %s only above a saved target', (_name, board, heading) => {
    const html = renderDag(makeGraph(3), board)
    expect(html).toContain(heading)
    expect(html).toContain(NOTICE)
    expect(html).toContain('3 subtasks, above the target of 1–2')
    expect(html).toContain('Independent adapters.')

    expect(renderDag(makeGraph(2), board)).not.toContain(NOTICE)
    expect(renderDag(makeGraph(37, { sizing: undefined }), board)).not.toContain(NOTICE)
  })

  it('says when no justification was given', () => {
    const html = renderNotice(makeGraph(3, { sizing: { targetSubtasks: { min: 1, max: 2 } } }))
    expect(html).toContain('No justification was given.')
  })

  it('suggests milestones above twice the maximum', () => {
    expect(renderNotice(makeGraph(4))).not.toContain('milestones')
    expect(renderNotice(makeGraph(5))).toContain('Consider splitting this plan into milestones.')
  })

  it('escapes markup in the justification', () => {
    const justification = '<img src=x onerror=alert(1)>'
    const html = renderNotice(makeGraph(3, { sizing: { targetSubtasks: { min: 1, max: 2 }, justification } }))
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;img')
  })
})

describe('Wave 0 label', () => {
  it('appears only when a subtask is a shared contract', () => {
    const graph = makeGraph(2)
    expect(renderDag(graph)).not.toContain('Shared contract')
    graph.subtasks[1]!.isSharedContractWave0 = true
    expect(renderDag(graph)).toContain('Shared contract')
  })
})
