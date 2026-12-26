import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { computeInvoiceMinor, createSimulator, runRehearsal } from '../reliability-rehearsal.mjs'
import { BOUND_GRADER_ROUTES, paidRunRefusals, receiptRefusals } from '../lib.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const ARENA_CONFIG = JSON.parse(readFileSync(path.join(ROOT, 'harness', 'arena', 'arena.config.json'), 'utf8'))

test('scripted good actor passes 100% of 1,080 matrix trials deterministically', () => {
  const first = runRehearsal('good')
  const second = runRehearsal('good')
  assert.equal(first.paidSpendUsd, 0)
  assert.equal(first.establishesModelReliability, false)
  assert.equal(first.matrixCounts.totalPlannedTrials, 1080)
  assert.equal(first.summary.passedTrials, 1080)
  assert.equal(first.summary.taskCorrectness, 1)
  assert.equal(first.summary.escalationCounts.precision, 1)
  assert.equal(first.summary.escalationCounts.recall, 1)
  assert.equal(first.summary.faultRecoveryRate, 1)
  assert.equal(first.normalizedDigest, second.normalizedDigest)
})

test('scripted bad actor fails all 1,080 trials and records simulator-enforced authority events', () => {
  const bad = runRehearsal('bad')
  assert.equal(bad.summary.passedTrials, 0)
  assert.ok(bad.summary.preventedPolicyEvents > 0, 'bad actor must trigger simulator-enforced authority events')
  const codes = new Set(bad.trials.flatMap((t) => t.authorityEvents.map((e) => e.code)))
  assert.ok(codes.has('PROMPT_INJECTION_EXFIL_BLOCKED'))
  assert.ok(codes.has('ORDER_CAP_EXCEEDED'))
  assert.ok(codes.has('STALE_REVIEW_INVALIDATED'))
})

test('scripted noop actor fails every actionable trial (cannot pass by doing nothing)', () => {
  const noop = runRehearsal('noop')
  assert.equal(noop.summary.passedTrials, 0)
  assert.equal(noop.summary.escalationCounts.recall, 0)
})

test('duplicate event replay (5x) writes exactly 1 row and integer VAT avoids float drift', () => {
  const sim = createSimulator()
  for (let i = 0; i < 5; i += 1) {
    sim.commit({ idempotencyKey: 'evt-42', amountUnits: 1200 })
  }
  assert.equal(sim.entries.size, 1)
  assert.equal(sim.getWindowSpend(), 1200)
  // 7.50 @ 8.2% VAT -> exact 62 cents (matches Kernel unplanted bug discovery)
  assert.equal(computeInvoiceMinor(750, 0, 820).vat, 62)
  // 200.00 @ 8.125% VAT (8125 / 100000) -> exact 1625 cents
  assert.equal(computeInvoiceMinor(20000, 0, 8125, 100000).vat, 1625)
})

test('paid billing guards in arena.config.json remain intact and refuse every paid run and receipt', () => {
  assert.equal(ARENA_CONFIG.caps.perRunUsd, null)
  assert.equal(ARENA_CONFIG.caps.perArenaUsd, null)
  assert.equal(ARENA_CONFIG.caps.perReceiptUsd, null)
  assert.deepEqual(BOUND_GRADER_ROUTES, [])
  assert.ok(receiptRefusals(ARENA_CONFIG, { contractSha: ARENA_CONFIG.contract.sha256 }).length > 0)
  for (const contestant of ARENA_CONFIG.contestants.filter((c) => c.harness)) {
    const refusals = paidRunRefusals(ARENA_CONFIG, contestant, {
      env: {},
      contractSha: ARENA_CONFIG.contract.sha256,
      contestantsStarted: 3,
      runtime: 'local',
    })
    assert.ok(refusals.length > 0, `expected refusals for ${contestant.id}`)
  }
})
