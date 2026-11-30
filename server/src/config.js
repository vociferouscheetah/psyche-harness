import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/** The repo root — two levels up from server/src. */
export const repoRoot = resolve(here, '..', '..');

/**
 * `PSYCHE_CONFIG` points the daemon at a different config file, which is how
 * the gates run against fixture vaults they own: a test never touches a real one.
 */
export const configPath = process.env.PSYCHE_CONFIG
  ? resolve(process.env.PSYCHE_CONFIG)
  : resolve(repoRoot, 'psyche.config.json');

const VALID_HARNESSES = new Set(['claude', 'agy', 'grok', 'hermes', 'shell']);

/**
 * The profiles a config gets when it names none: one per (harness, model,
 * effort, tier) choice the Terminals picker offers. Mirrors psyche.config.json.
 */
export const DEFAULT_PROFILES = [
  { name: 'opus',   label: 'Claude (Opus 5.5)',   harness: 'claude', model: 'claude-opus-5-5',       effort: 'max',   tier: 'frontier' },
  { name: 'fable',  label: 'Claude (Fable 5.2)',  harness: 'claude', model: 'claude-fable-5-2',      effort: 'max',   tier: 'frontier' },
  { name: 'argon',  label: 'Gemini (Argon)',      harness: 'agy',    model: 'gemini-4-argon-high',                      tier: 'frontier' },
  { name: 'grok',   label: 'Grok (4.7)',          harness: 'grok',   model: 'grok-4.7',              effort: 'xhigh', tier: 'frontier' },
  { name: 'sonnet', label: 'Claude (Sonnet 5.5)', harness: 'claude', model: 'claude-sonnet-5-5',     effort: 'high',  tier: 'worker'   },
  { name: 'flash',  label: 'Gemini (Flash)',      harness: 'agy',    model: 'gemini-3.8-flash-high',                    tier: 'worker'   },
  { name: 'qwen',   label: 'Qwen (Local)',        harness: 'grok',   model: 'qwen-local',            tier: 'local',   probe: 'http://127.0.0.1:11434/v1/models' },
  { name: 'hermes', label: 'Hermes (Local)',      harness: 'hermes', model: 'qwen-local',            tier: 'local',   probe: 'http://127.0.0.1:11434/v1/models' },
  { name: 'shell',  label: 'Shell',               harness: 'shell' },
];

/** Where each permission tier may write. Exported to your own PreToolUse hooks. */
export const DEFAULT_SCOPES = {
  projects: ['.'],
  research: ['./research'],
  suggest:  ['.psyche/suggestions'],
};

export const DEFAULT_TIERS = {
  frontier: { write: ['projects', 'research', 'suggest'] },
  worker:   { write: ['research', 'suggest'] },
  local:    { write: ['suggest'], shell: false },
};

/** Relative paths resolve against the config file's folder; separators are `/`. */
const absolutePath = (p) => (isAbsolute(p) ? p : resolve(dirname(configPath), p)).replace(/\\/g, '/');

/**
 * psyche.config.json is the single source of truth for vaults, projects and the port.
 * Read fresh on boot; nothing is invented when the file is malformed — it fails loud.
 * A config that omits profiles/scopes/tiers receives the tables above; any block
 * that is present is validated strictly.
 */
export function validateConfig(cfg) {
  if (!Array.isArray(cfg.vaults)) throw new Error('psyche.config.json: "vaults" must be an array');
  if (!Array.isArray(cfg.projects)) throw new Error('psyche.config.json: "projects" must be an array');
  if (typeof cfg.serverPort !== 'number') throw new Error('psyche.config.json: "serverPort" must be a number');
  for (const entry of [...cfg.vaults, ...cfg.projects]) entry.path = absolutePath(entry.path);

  if (cfg.scopes === undefined) {
    cfg.scopes = structuredClone(DEFAULT_SCOPES);
  } else {
    if (!cfg.scopes || typeof cfg.scopes !== 'object' || Array.isArray(cfg.scopes)) {
      throw new Error('psyche.config.json: "scopes" must be an object');
    }
    for (const [scopeName, globs] of Object.entries(cfg.scopes)) {
      if (!Array.isArray(globs) || !globs.every(g => typeof g === 'string' && g.length > 0)) {
        throw new Error(`psyche.config.json: scope "${scopeName}" must be an array of non-empty glob strings`);
      }
    }
  }

  if (cfg.tiers === undefined) {
    cfg.tiers = structuredClone(DEFAULT_TIERS);
  } else {
    if (!cfg.tiers || typeof cfg.tiers !== 'object' || Array.isArray(cfg.tiers)) {
      throw new Error('psyche.config.json: "tiers" must be an object');
    }
    for (const [tierName, spec] of Object.entries(cfg.tiers)) {
      if (!spec || typeof spec !== 'object' || !Array.isArray(spec.write)) {
        throw new Error(`psyche.config.json: tier "${tierName}" must have a "write" array`);
      }
      for (const s of spec.write) {
        if (typeof s !== 'string' || !(s in cfg.scopes)) {
          throw new Error(`psyche.config.json: tier "${tierName}" references unknown scope "${s}"`);
        }
      }
      if (spec.shell !== undefined && typeof spec.shell !== 'boolean') {
        throw new Error(`psyche.config.json: tier "${tierName}".shell must be a boolean`);
      }
    }
  }

  if (cfg.profiles === undefined) {
    cfg.profiles = structuredClone(DEFAULT_PROFILES);
  } else {
    if (!Array.isArray(cfg.profiles) || cfg.profiles.length === 0) {
      throw new Error('psyche.config.json: "profiles" must be a non-empty array');
    }
    const seen = new Set();
    for (const p of cfg.profiles) {
      if (!p || typeof p !== 'object' || typeof p.name !== 'string' || !p.name.trim()) {
        throw new Error('psyche.config.json: each profile must have a non-empty string "name"');
      }
      if (seen.has(p.name)) {
        throw new Error(`psyche.config.json: duplicate profile name "${p.name}"`);
      }
      seen.add(p.name);
      if (typeof p.harness !== 'string' || !VALID_HARNESSES.has(p.harness)) {
        throw new Error(`psyche.config.json: profile "${p.name}" has invalid harness "${p.harness}"`);
      }
      if (p.tier !== undefined && !(p.tier in cfg.tiers)) {
        throw new Error(`psyche.config.json: profile "${p.name}" references unknown tier "${p.tier}"`);
      }
    }
  }

  return cfg;
}

export function loadConfig() {
  const raw = readFileSync(configPath, 'utf8');
  const cfg = JSON.parse(raw);
  return validateConfig(cfg);
}

export const config = loadConfig();
export const PORT = Number(process.env.PSYCHE_PORT ?? config.serverPort);

/** The configured project called `name`, or null. */
export const projectByName = (name) => config.projects.find((p) => p.name === name) ?? null;
