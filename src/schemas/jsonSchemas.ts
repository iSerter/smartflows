/**
 * Closed Draft-07 compatible JSON Schemas passed to CLI `--json-schema` /
 * `--output-schema` flags and validated via Zod in Layer 2.
 *
 * Every object explicitly declares `additionalProperties: false` and `required`
 * for strict compatibility across Claude Code, Codex, Antigravity, and OpenCode.
 */

export const FINDING_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'category', 'severity', 'title', 'evidence', 'suggestedFix', 'anchor'],
  properties: {
    id: { type: 'string', minLength: 1 },
    category: { type: 'string', minLength: 1 },
    severity: { type: 'string', enum: ['BLOCKER', 'MAJOR', 'MODERATE', 'MINOR'] },
    title: { type: 'string', minLength: 1 },
    evidence: { type: 'string', minLength: 1 },
    suggestedFix: { type: 'string', minLength: 1 },
    reopensFindingId: { type: 'string' },
    anchor: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'targetId'],
      properties: {
        kind: { type: 'string', enum: ['plan_section'] },
        targetId: { type: 'string', minLength: 1 },
        heading: { type: 'string' }
      }
    }
  }
}

export const CLARIFY_OUTPUT_JSON_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  additionalProperties: false,
  required: ['questions'],
  properties: {
    questions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'question', 'whyCodeCannotAnswer', 'options', 'defaultOption'],
        properties: {
          id: { type: 'string', minLength: 1 },
          question: { type: 'string', minLength: 1 },
          whyCodeCannotAnswer: { type: 'string', minLength: 1 },
          options: {
            type: 'array',
            minItems: 2,
            items: { type: 'string', minLength: 1 }
          },
          defaultOption: { type: 'string', minLength: 1 }
        }
      }
    }
  }
}

export const PROPOSAL_REVIEW_OUTPUT_JSON_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'findings', 'factChecks', 'mustAdoptIdeas', 'designForks'],
  properties: {
    summary: { type: 'string', minLength: 1 },
    findings: {
      type: 'array',
      items: FINDING_JSON_SCHEMA
    },
    factChecks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['claim', 'verdict', 'evidence'],
        properties: {
          claim: { type: 'string', minLength: 1 },
          verdict: { type: 'string', enum: ['verified', 'incorrect', 'unverified'] },
          evidence: { type: 'string', minLength: 1 }
        }
      }
    },
    mustAdoptIdeas: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'sourceProposalId', 'title', 'rationale'],
        properties: {
          id: { type: 'string', minLength: 1 },
          sourceProposalId: { type: 'string', minLength: 1 },
          title: { type: 'string', minLength: 1 },
          rationale: { type: 'string', minLength: 1 },
          targetHeadingHint: { type: 'string' }
        }
      }
    },
    designForks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['topic', 'competingPositions', 'recommendation'],
        properties: {
          topic: { type: 'string', minLength: 1 },
          competingPositions: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['proposalId', 'approach'],
              properties: {
                proposalId: { type: 'string', minLength: 1 },
                approach: { type: 'string', minLength: 1 }
              }
            }
          },
          recommendation: { type: 'string', minLength: 1 }
        }
      }
    }
  }
}

export const SYNTHESIS_STEP_B_OUTPUT_JSON_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  additionalProperties: false,
  required: ['executiveSummary', 'entries', 'decisions'],
  properties: {
    executiveSummary: { type: 'string', minLength: 1 },
    entries: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['findingId', 'sourceId', 'kind', 'title', 'resolution'],
        properties: {
          findingId: { type: 'string', minLength: 1 },
          sourceId: { type: 'string', minLength: 1 },
          kind: { type: 'string', enum: ['finding', 'must_adopt', 'master_blocking'] },
          title: { type: 'string', minLength: 1 },
          resolution: {
            type: 'string',
            enum: ['adopted', 'rejected', 'superseded_by_human_note']
          },
          targetHeading: { type: 'string' },
          summaryOfChange: { type: 'string' },
          rationale: { type: 'string' },
          noteId: { type: 'string' }
        }
      }
    },
    decisions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'topic', 'chosenDesign', 'rejectedAlternatives', 'rationale', 'sourceIds'],
        properties: {
          id: { type: 'string', minLength: 1 },
          topic: { type: 'string', minLength: 1 },
          chosenDesign: { type: 'string', minLength: 1 },
          rejectedAlternatives: {
            type: 'array',
            items: { type: 'string' }
          },
          rationale: { type: 'string', minLength: 1 },
          sourceIds: {
            type: 'array',
            items: { type: 'string' }
          }
        }
      }
    }
  }
}

export const MASTER_REVIEW_OUTPUT_JSON_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  additionalProperties: false,
  required: [
    'approved',
    'summary',
    'rubricChecks',
    'spotChecks',
    'blockingIssues',
    'nonBlockingNotes'
  ],
  properties: {
    approved: { type: 'boolean' },
    summary: { type: 'string', minLength: 1 },
    rubricChecks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['criterion', 'passed', 'notes'],
        properties: {
          criterion: { type: 'string', minLength: 1 },
          passed: { type: 'boolean' },
          notes: { type: 'string', minLength: 1 }
        }
      }
    },
    spotChecks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['findingId', 'targetHeading', 'verifiedInSubstance', 'notes'],
        properties: {
          findingId: { type: 'string', minLength: 1 },
          targetHeading: { type: 'string', minLength: 1 },
          verifiedInSubstance: { type: 'boolean' },
          notes: { type: 'string', minLength: 1 }
        }
      }
    },
    blockingIssues: {
      type: 'array',
      items: FINDING_JSON_SCHEMA
    },
    nonBlockingNotes: {
      type: 'array',
      items: { type: 'string' }
    }
  }
}

const SUBTASK_NODE_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'id',
    'slug',
    'title',
    'wave',
    'isSharedContractWave0',
    'dependsOn',
    'ownedPaths',
    'verifyCommands',
    'specMarkdown'
  ],
  properties: {
    // Same format as `SubtaskIdSchema`.
    id: { type: 'string', pattern: '^T[0-9]{2,}$' },
    slug: { type: 'string', minLength: 1 },
    title: { type: 'string', minLength: 1 },
    wave: { type: 'integer', minimum: 0 },
    isSharedContractWave0: { type: 'boolean' },
    dependsOn: {
      type: 'array',
      items: { type: 'string' }
    },
    ownedPaths: {
      type: 'array',
      minItems: 1,
      items: { type: 'string', minLength: 1 }
    },
    verifyCommands: {
      type: 'array',
      minItems: 1,
      items: { type: 'string', minLength: 1 }
    },
    specMarkdown: { type: 'string', minLength: 1 }
  }
}

// Required in both split answers, like `sizeJustification`. May be empty.
const MANUAL_WORK_JSON_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['path', 'instructions'],
    properties: {
      path: { type: 'string', minLength: 1 },
      instructions: { type: 'string', minLength: 1 }
    }
  }
}

export const TASK_GRAPH_OUTPUT_JSON_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  additionalProperties: false,
  required: ['subtasks', 'sizeJustification', 'manualWork'],
  properties: {
    subtasks: {
      type: 'array',
      minItems: 1,
      items: SUBTASK_NODE_JSON_SCHEMA
    },
    // Required because strict structured output rejects optional keys. May be empty.
    sizeJustification: { type: 'string' },
    manualWork: MANUAL_WORK_JSON_SCHEMA
  }
}

const CODE_FINDING_JSON_SCHEMA = {
  ...FINDING_JSON_SCHEMA,
  properties: {
    ...FINDING_JSON_SCHEMA.properties,
    anchor: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'file'],
      properties: {
        kind: { type: 'string', enum: ['code_location'] },
        file: { type: 'string', minLength: 1 },
        startLine: { type: 'integer', minimum: 1 },
        endLine: { type: 'integer', minimum: 1 }
      }
    }
  }
}

export const CODE_REVIEW_OUTPUT_JSON_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  additionalProperties: false,
  required: ['approved', 'summary', 'findings', 'nonBlockingNotes'],
  properties: {
    approved: { type: 'boolean' },
    summary: { type: 'string', minLength: 1 },
    findings: { type: 'array', items: CODE_FINDING_JSON_SCHEMA },
    nonBlockingNotes: { type: 'array', items: { type: 'string' } }
  }
}

export const BUILDER_REPORT_OUTPUT_JSON_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'testsAdded', 'findingsLedgerEntries'],
  properties: {
    summary: { type: 'string', minLength: 1 },
    testsAdded: { type: 'array', items: { type: 'string', minLength: 1 } },
    findingsLedgerEntries: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['findingId', 'sourceId', 'kind', 'title', 'resolution'],
        properties: {
          findingId: { type: 'string', minLength: 1 },
          sourceId: { type: 'string', minLength: 1 },
          kind: { type: 'string', enum: ['code_finding', 'integration_finding'] },
          title: { type: 'string', minLength: 1 },
          resolution: {
            type: 'string',
            enum: ['fixed', 'rejected_false_positive', 'plan_invalidated']
          },
          summaryOfChange: { type: 'string' },
          rationale: { type: 'string' },
          citedFile: { type: 'string' },
          citedTest: { type: 'string' }
        }
      }
    },
    noChangeReason: { type: 'string', minLength: 1 },
    escalation: {
      type: 'object',
      additionalProperties: false,
      required: ['findingIds', 'evidence', 'affectedHeadings', 'proposedPlanDelta'],
      properties: {
        findingIds: { type: 'array', items: { type: 'string', minLength: 1 } },
        evidence: { type: 'string', minLength: 1 },
        affectedHeadings: { type: 'array', items: { type: 'string', minLength: 1 } },
        proposedPlanDelta: { type: 'string', minLength: 1 }
      }
    }
  }
}

export const AMEND_SPLIT_OUTPUT_JSON_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  additionalProperties: false,
  required: ['changed', 'added', 'removedIds', 'unchangedIds', 'sizeJustification', 'manualWork'],
  properties: {
    changed: { type: 'array', items: SUBTASK_NODE_JSON_SCHEMA },
    added: { type: 'array', items: SUBTASK_NODE_JSON_SCHEMA },
    removedIds: { type: 'array', items: { type: 'string', minLength: 1 } },
    unchangedIds: { type: 'array', items: { type: 'string', minLength: 1 } },
    sizeJustification: { type: 'string' },
    manualWork: MANUAL_WORK_JSON_SCHEMA
  }
}
