/**
 * A stand-in for `claude-monitor --once --output json`, shaped from the real
 * 4.0.0 payload.
 *
 * PSYCHE_FIXTURE_MODE:
 *   official  both windows captured from the statusline — nothing estimated
 *   local     the shape you get with no statusline hook installed: a five-hour
 *             local estimate and a seven-day window that is simply unknown
 *   noise     the local payload behind a progress banner
 *   garbage   non-JSON on stdout, exit 0
 *   fail      exit 1
 *
 * The mode vocabulary matches ccusage-fake.mjs on purpose: one env var puts
 * both stubs into the same failure, which is what the gate actually asserts.
 */

const mode = process.env.PSYCHE_FIXTURE_MODE ?? 'official';

if (mode === 'fail') {
  process.stderr.write('claude-monitor: no data paths found\n');
  process.exit(1);
}
if (mode === 'garbage') {
  process.stdout.write('claude-monitor: rich output, not json\n');
  process.exit(0);
}

const official = mode === 'official';

const payload = {
  schema_version: '1.0',
  generated_at: '2026-01-04T01:00:00+00:00',
  tool: { name: 'claude-monitor', version: '4.0.0' },
  source: { kind: official ? 'statusline' : 'claude_code_jsonl' },
  confidence: official ? 'official' : 'local_estimate',
  stale: false,
  plan: 'custom',
  limits: {
    five_hour: official
      ? {
          used_percentage: 25.5,
          tokens_used: null,
          token_limit: null,
          resets_at: '2026-01-04T05:00:00+00:00',
          resets_at_epoch: 1767502800,
          source: { kind: 'statusline' },
          confidence: 'official',
        }
      : {
          used_percentage: 45.5,
          tokens_used: 455000,
          token_limit: 1000000,
          resets_at: '2026-01-04T05:00:00+00:00',
          resets_at_epoch: 1767502800,
          source: { kind: 'claude_code_jsonl' },
          confidence: 'local_estimate',
        },
    seven_day: official
      ? {
          used_percentage: 50.5,
          tokens_used: null,
          token_limit: null,
          resets_at: '2026-01-08T00:00:00+00:00',
          resets_at_epoch: 1767830400,
          source: { kind: 'statusline' },
          confidence: 'official',
        }
      : {
          used_percentage: null,
          tokens_used: null,
          token_limit: null,
          resets_at: null,
          resets_at_epoch: null,
          source: { kind: 'claude_code_jsonl' },
          confidence: 'unknown',
        },
  },
  local: {
    is_active: true,
    session_start: '2026-01-04T00:00:00+00:00',
    session_end: '2026-01-04T05:00:00+00:00',
    cost_usd: 100,
    sent_messages: 500,
    burn_rate_tokens_per_minute: 2500000.5,
    burn_rate_cost_per_hour: 100.5,
  },
  forecast: {
    predicted_tokens_exhausted_at: '2026-01-04T02:00:00+00:00',
    predicted_tokens_exhausted_epoch: 1767492000,
    tokens_remaining: 545000,
    minutes_remaining: 60.5,
    basis: 'input_output_tokens_per_minute',
    confidence: 'local_estimate',
  },
  status: { code: 0, label: 'ok' },
};

if (mode === 'noise') process.stdout.write('Scanning ~/.claude/projects…\n');
process.stdout.write(JSON.stringify(payload, null, 2));
process.stdout.write('\n');
