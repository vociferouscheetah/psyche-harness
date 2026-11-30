/**
 * A stand-in for ccusage, shaped exactly like the real thing (verified against
 * ccusage 20.0.19). The gate points `PSYCHE_CCUSAGE_CMD` at it so the
 * tools-present path is deterministic and offline.
 *
 * Behaviour is chosen by argv, and by PSYCHE_FIXTURE_MODE:
 *   ok      the JSON below
 *   noise   the JSON with a progress banner printed in front of it
 *   garbage non-JSON on stdout, exit 0
 *   fail    exit 1 with a message on stderr
 */

const mode = process.env.PSYCHE_FIXTURE_MODE ?? 'ok';
const isBlocks = process.argv.includes('blocks');

if (mode === 'fail') {
  process.stderr.write('ccusage: could not load usage data\n');
  process.exit(1);
}
if (mode === 'garbage') {
  process.stdout.write('not json at all\n');
  process.exit(0);
}

const day = (date, totalTokens, cost) => ({
  agent: 'all',
  cacheCreationTokens: Math.round(totalTokens * 0.01),
  cacheReadTokens: Math.round(totalTokens * 0.97),
  inputTokens: 800,
  modelsUsed: ['claude-fable-5'],
  outputTokens: Math.round(totalTokens * 0.002),
  period: date,
  totalCost: cost,
  totalTokens,
});

const session = (id, totalTokens, cost, lastActivity) => ({
  agent: 'claude',
  cacheCreationTokens: Math.round(totalTokens * 0.02),
  cacheReadTokens: Math.round(totalTokens * 0.95),
  inputTokens: 40,
  metadata: { lastActivity },
  modelsUsed: ['claude-opus-5'],
  outputTokens: Math.round(totalTokens * 0.01),
  period: id,
  totalCost: cost,
  totalTokens,
});

const payload = isBlocks
  ? {
      blocks: [
        {
          actualEndTime: '2026-01-04T01:00:00.000Z',
          burnRate: { costPerHour: 100, tokensPerMinute: 2000000 },
          costUSD: 100,
          endTime: '2026-01-04T05:00:00.000Z',
          entries: 500,
          id: '2026-01-04T00:00:00.000Z',
          isActive: true,
          isGap: false,
          models: ['claude-fable-5', 'claude-opus-5'],
          projection: { remainingMinutes: 240, totalCost: 500, totalTokens: 580000000 },
          startTime: '2026-01-04T00:00:00.000Z',
          tokenCounts: {
            cacheCreationInputTokens: 4000000,
            cacheReadInputTokens: 95000000,
            inputTokens: 50000,
            outputTokens: 950000,
          },
          totalTokens: 100000000,
        },
      ],
    }
  : {
      daily: [
        day('2026-01-01', 200000000, 200),
        day('2026-01-02', 500000000, 500),
        day('2026-01-03', 300000000, 300),
      ],
      weekly: [{ agent: 'all', modelsUsed: ['claude-fable-5'], period: '2026-01-01', totalCost: 1000, totalTokens: 1000000000 }],
      // Two ids that exist nowhere under ~/.claude/projects, so the gate can
      // assert the unattributed bucket without depending on this machine's disk.
      session: [
        session('psyche-fixture-session-a', 600000000, 600, '2026-01-03T18:00:00.000Z'),
        session('psyche-fixture-session-b', 400000000, 400, '2026-01-02T09:30:00.000Z'),
      ],
      totals: { totalCost: 1000, totalTokens: 1000000000 },
    };

if (mode === 'noise') process.stdout.write('Loading usage data…\n');
process.stdout.write(JSON.stringify(payload, null, 2));
process.stdout.write('\n');
