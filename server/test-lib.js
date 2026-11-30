/**
 * The gates' shared reporter: one PASS/FAIL line per check, a tally, and the exit
 * code. It imports nothing from src/, so each gate keeps control of its own
 * fixtures and environment.
 *
 *   const { ok, bad, assert, eq, note, section, finish } = gate();
 */
export function gate() {
  let passed = 0;
  let failed = 0;
  const failures = [];

  const ok = (name, detail = '') => {
    passed += 1;
    console.log(`  \x1b[32mPASS\x1b[0m  ${name}${detail ? `  \x1b[90m${detail}\x1b[0m` : ''}`);
  };
  const bad = (name, detail = '') => {
    failed += 1;
    failures.push(`${name} — ${detail}`);
    console.log(`  \x1b[31mFAIL\x1b[0m  ${name}${detail ? `  ${detail}` : ''}`);
  };
  const assert = (cond, name, detail = '') => {
    if (cond) ok(name, detail);
    else bad(name, detail);
    return Boolean(cond);
  };

  return {
    ok,
    bad,
    assert,
    eq: (actual, expected, name) =>
      assert(actual === expected, name, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`),
    note: (name, detail = '') => console.log(`  \x1b[90mNOTE\x1b[0m  ${name}${detail ? `  ${detail}` : ''}`),
    section: (title) => console.log(`\n\x1b[1m  ${title}\x1b[0m`),
    /** Print the tally and exit: 1 with the failure list, else 0 after `greenLine`. */
    finish(greenLine = '') {
      console.log(`\n  ${passed} passed, ${failed} failed`);
      if (failed) {
        console.log('\n  failures:');
        for (const f of failures) console.log(`    - ${f}`);
        console.log('');
        process.exit(1);
      }
      if (greenLine) console.log(`\n  \x1b[32mPASS\x1b[0m  ${greenLine}\n`);
      process.exit(0);
    },
  };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The slice of an Express response a route handler touches: `status()` and `json()`. */
export function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}
