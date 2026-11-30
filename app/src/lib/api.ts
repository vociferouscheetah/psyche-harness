/**
 * Thin fetch wrapper. Dev goes through the Vite proxy on 5177 → 8899;
 * production is same-origin because the server serves app/dist.
 */

export interface ProfileStatus {
  name: string;
  label: string;
  harness: string;
  model: string | null;
  effort: string | null;
  tier: string | null;
  available: boolean;
  why: string | null;
}

export interface PtyStatus {
  ok: boolean;
  error: string | null;
  cap: number;
  live: number;
  total: number;
  profiles?: ProfileStatus[];
}

export interface Health {
  ok: boolean;
  name: string;
  version: string;
  startedAt: string;
  port: number;
  node: string;
  mode: string;
  vaults: { name: string; sensitive: boolean }[];
  projects: string[];
  pty?: PtyStatus;
}

export interface GraphCount {
  ok: boolean;
  vault: string;
  path: string;
  notes: number;
  files: number;
  dirs: number;
  folders: Record<string, number>;
  ms: number;
  cached: boolean;
}

export interface AgentRecord {
  id: string | null;
  sessionId: string | null;
  name: string | null;
  state: string | null;
  kind: string | null;
  cwd: string | null;
  startedAt: number | string | null;
}

export interface AgentsProbe {
  ok: boolean;
  daemon: 'up' | 'down' | 'absent';
  reason: string | null;
  count: number;
  running: number;
  agents: AgentRecord[];
}

export interface SessionRow {
  id: string;
  harness?: 'claude' | 'agy' | 'grok' | string;
  title: string;
  autoTitled?: boolean;
  turns?: number | null;
  project: string;
  status: string;
  live?: boolean;
  started: string | null;
  lastActivity: string | null;
  sessionKind: string;
  cwd: string;
  notePath: string;
  noteUri: string;
  noteMtime: string;
  /** The bridge does not record cost yet; the column tells the truth about that. */
  costUsd?: number | null;
}

export interface SessionsPayload {
  ok: boolean;
  sessions: SessionRow[];
  count: number;
  live: number;
  source: string;
  bridged: boolean;
  cached: boolean;
}

export interface PaneSummary {
  id: string;
  name: string;
  project: string;
  cwd: string;
  kind: string;
  harness?: string | null;
  tier?: string | null;
  command: string;
  pid: number;
  cols: number;
  rows: number;
  createdAt: string;
  lastActivity: string;
  bytes: number;
  scrollback: number;
  clients: number;
  exited: boolean;
  exitCode: number | null;
  signal: number | null;
}

export interface PanesPayload extends PtyStatus {
  panes: PaneSummary[];
}

export interface DispatchResult {
  ok: boolean;
  dryRun: boolean;
  project?: string;
  cwd?: string;
  argv?: string[];
  exe?: string;
  exitCode?: number | null;
  stdout?: string;
  stderr?: string;
  sessionId?: string | null;
  elapsedMs?: number;
  error?: string;
  known?: string[];
}

export interface ResumeEligibility {
  ok: boolean;
  sessionId: string;
  harness?: string;
  eligible: boolean;
  idleMs: number;
  requiredIdleMs: number;
  waitMs: number;
  lastActivity: string;
  sidechainActive: boolean;
  error?: string;
}

export interface ResumeResult {
  ok: boolean;
  harness?: string;
  refused?: boolean;
  reason?: string;
  message?: string;
  waitMs?: number;
  idleMs?: number;
  sidechainActive?: boolean;
  pid?: number | null;
  log?: string | null;
  argv?: string[];
  cwd?: string;
  dryRun?: boolean;
  error?: string;
}

/* -- the quota instrument -------------------------------------------------- */

/** One rate-limit window. `estimated` is false only for a statusline capture. */
export interface QuotaWindow {
  usedPercentage: number | null;
  tokensUsed: number | null;
  tokenLimit: number | null;
  resetsAt: string | null;
  resetsAtEpoch: number | null;
  confidence: string;
  source: string | null;
  estimated: boolean;
}

export interface QuotaCapture {
  installed: boolean;
  path: string;
  capturedAt: string | null;
  ageMs: number | null;
  install: { file: string; settings: Record<string, unknown>; why: string };
}

/** One row of the official meter's `limits[]` — including the per-model
    weekly meter (`weekly_scoped`) that only the oauth endpoint reports. */
export interface QuotaLimit {
  kind: string;
  label: string;
  model: string | null;
  percent: number;
  severity: string;
  resetsAt: string | null;
  resetsAtEpoch: number | null;
  active: boolean;
}

export interface AllTimeModelRow {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalTokens: number;
  /** List-price counterfactual (cache writes at the 5-minute rate); null when
      the rate card does not know the model. */
  costUsd: number | null;
}

/** What the ledger would have billed at vendor list rates — an estimate by
    nature for subscription/provisional cards, and labelled as one in estimates[]. */
export interface AllTimeCost {
  currency: string;
  rateCardDate: string;
  inputUsd: number;
  outputUsd: number;
  cacheReadUsd: number;
  cacheWrite5mUsd: number;
  cacheWrite1hUsd: number;
  /** Gemini only: cached reads priced as fresh input, minus what they did cost. */
  cacheSavingsUsd?: number;
  total5mUsd: number;
  total1hUsd: number;
  unpriced: string[];
}

/** Long-run ledger counted from the first session on this machine. */
export interface AllTime {
  source: string;
  firstSessionDate: string | null;
  /** When this reading was assembled (not the CLI's own date). */
  computedAt: string | null;
  /** Baseline count, and the date it was last recomputed on. */
  baseline?: { source: string; through: string | null } | null;
  /** Psyche's own per-day ledger, folded in for every day after the baseline. */
  extended?: { days: number; from: string; through: string; source: string } | null;
  /** The last day either half covers — what "behind" is measured from. */
  coveredThrough?: string | null;
  totalSessions: number | null;
  totalMessages: number | null;
  models: AllTimeModelRow[];
  totals: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheCreationTokens: number;
    totalTokens: number;
  };
  /** Gemini only: Antigravity logs no cache write, so it is estimated (part of input, $0). */
  estimatedCacheWrites?: { tokens: number; costUsd: number; method: string };
  cost: AllTimeCost;
}

export interface BurnBlock {
  startTime: string | null;
  endTime: string | null;
  totalTokens: number | null;
  costUsd: number | null;
  entries: number | null;
  models: string[];
  tokensPerMinute: number | null;
  costPerHour: number | null;
  projectedTokens: number | null;
  projectedCostUsd: number | null;
  remainingMinutes: number | null;
  estimated: boolean;
  source: string;
}

export interface DailyRow {
  date: string;
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  costUsd: number | null;
  models: string[];
}

export interface ProjectRow {
  project: string;
  path: string;
  known: boolean;
  sessions: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  lastActivity: string | null;
  topSession: string | null;
  notePath: string | null;
  noteUri: string | null;
}

export interface ToolReport {
  name: string;
  call: string;
  available: boolean;
  via: string;
  argv: string[] | null;
  ms: number;
  error: string | null;
}

export interface TokensPayload {
  ok: boolean;
  ready: boolean;
  provider?: 'claude' | 'gemini' | 'grok';
  providers?: Record<string, TokensPayload>;
  refreshing?: boolean;
  cached?: boolean;
  stale?: boolean;
  ageMs?: number | null;
  ms?: number;
  generatedAt: string | null;
  quota: {
    plan: string | null;
    tier: string | null;
    official: boolean;
    /** When the official meter was last read — it runs on its own 20s clock. */
    meterAt?: string | null;
    fiveHour: QuotaWindow;
    sevenDay: QuotaWindow;
    limits: QuotaLimit[];
    capture: QuotaCapture;
  };
  burn: {
    tokensPerMinute: number | null;
    costPerHour: number | null;
    estimated: boolean;
    source: string | null;
    forecast: {
      exhaustedAt: string | null;
      minutesRemaining: number | null;
      tokensRemaining: number | null;
      basis: string | null;
      pctPerMinute?: number;
      estimated: boolean;
    } | null;
    block: BurnBlock | null;
  };
  daily: DailyRow[];
  weekly: { week: string; totalTokens: number; costUsd: number | null; models: string[] }[];
  projects: ProjectRow[];
  totals: {
    totalTokens: number | null;
    costUsd: number | null;
    days: number;
    sessions: number;
    unattributedSessions?: number;
    /** Where the on-disk record begins — retention deletes behind this date. */
    since?: string | null;
    chartDays?: number;
  };
  allTime: AllTime | null;
  effort: { title: string; levels: string[]; body: string; flag: string };
  tools: ToolReport[];
  /** Dotted paths of every number nobody measured. The page labels from this. */
  estimates: string[];
  warnings: string[];
}

/* -- Nocturne, the scheduled side ------------------------------------------ */

export interface QueueJob {
  name: string;
  file: string;
  schedule: string;
  scheduleKind: string;
  nextOccurrence: string | null;
  model: string;
  enabled: boolean;
  project: string;
  cwd: string;
  maxTurns: number;
  timeoutMinutes: number;
  catchupHours: number;
  permissionMode: string;
  mcp: boolean;
  terminalCondition: string;
  promptChars: number;
  valid: boolean;
  refusals: string[];
}

export interface QueuePreset {
  name: string;
  file: string;
  model: string;
  schedule: string;
  enabled: boolean;
  valid: boolean;
  refusals: string[];
  terminalCondition: string;
  summary: string;
}

export interface QueueRun {
  day: string;
  file: string;
  job: string;
  occurrence: string | null;
  occurrenceAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  status: string;
  exitCode: number | null;
  model: string | null;
  sessionId: string | null;
  costUsd: number | null;
  numTurns: number | null;
  forced: boolean;
  out: string | null;
  error: string | null;
  writtenAt?: string;
}

/** A prerequisite is a fact about the machine. Nothing in the app can set one. */
export interface QueuePrerequisite {
  id: string;
  label: string;
  met: boolean;
  detail: string;
  why: string;
}

export interface QueuePayload {
  ok: boolean;
  exists: boolean;
  dir: string;
  jobsDir?: string;
  runsDir?: string;
  presetsDir?: string;
  runner?: string;
  docs?: { spec: string; arm: string };
  armed: boolean;
  arming: {
    dcg: { installed: boolean; path: string | null; probe: string; why: string };
    task: { registered: boolean; name: string; state: string | null; probe: string; why: string };
  };
  prerequisites?: QueuePrerequisite[];
  counts: { jobs: number; valid: number; refused: number; presets: number; runs: number };
  jobs: QueueJob[];
  presets: QueuePreset[];
  runs: QueueRun[];
  runsTruncated?: boolean;
  warnings: string[];
  cached?: boolean;
}

/** The two numbers the status bar shows: what needs you, and everything waiting. */
export interface LedgerCount {
  ok: boolean;
  major: number;
  total: number;
  at?: string;
}
export const getLedgerCount = (signal?: AbortSignal) => getJSON<LedgerCount>('/api/ledger/count', signal);

export async function getJSON<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, { signal, headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`${path} → ${res.status}`);
  return (await res.json()) as T;
}

/** POST that returns the parsed body even on 4xx/5xx — a refusal is data. */
export async function postJSON<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`${path} → ${res.status} ${text.slice(0, 200)}`);
  }
}

export const getHealth = (signal?: AbortSignal) => getJSON<Health>('/api/health', signal);
export const getGraphCount = (signal?: AbortSignal) => getJSON<GraphCount>('/api/graph-count', signal);
export const getAgents = (signal?: AbortSignal) => getJSON<AgentsProbe>('/api/agents', signal);
export const getSessions = (signal?: AbortSignal) => getJSON<SessionsPayload>('/api/sessions', signal);
export const getPanes = (signal?: AbortSignal) => getJSON<PanesPayload>('/api/pty/panes', signal);

/**
 * The quota instrument. A cold read shells out to two CLIs and takes ~10s, so
 * `wait` is explicit: the page asks for the full read, the boot screen asks for
 * whatever is already there and takes `ready:false` for an answer.
 */
export const getTokens = (
  opts: { wait?: number; refresh?: boolean; provider?: string } = {},
  signal?: AbortSignal,
) => {
  const q = new URLSearchParams();
  if (opts.wait !== undefined) q.set('wait', String(opts.wait));
  if (opts.refresh) q.set('refresh', '1');
  if (opts.provider) q.set('provider', opts.provider);
  const qs = q.toString();
  return getJSON<TokensPayload>(`/api/tokens${qs ? `?${qs}` : ''}`, signal);
};

/** Nocturne. Read-only by construction — there is no arm/run/edit counterpart. */
export const getQueue = (signal?: AbortSignal) => getJSON<QueuePayload>('/api/queue', signal);

export const getResumeEligibility = (id: string, signal?: AbortSignal) =>
  getJSON<ResumeEligibility>(`/api/resume/${id}`, signal);

export const dispatch = (body: { project: string; prompt: string; mode: 'bg'; dryRun?: boolean }) =>
  postJSON<DispatchResult>('/api/dispatch', body);

export const resume = (body: { sessionId: string; prompt: string; dryRun?: boolean }) =>
  postJSON<ResumeResult>('/api/resume', body);
