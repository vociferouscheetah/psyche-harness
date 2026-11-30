/**
 * test-converse.js — the conversation gate.
 *
 * `/api/converse` merges two transcripts into one timeline so you can watch
 * two agents talk. The merge is the part that can be quietly wrong: a stream
 * that renders beautifully in the wrong ORDER still looks like a conversation,
 * which is exactly the kind of bug nobody reports and everybody half-notices.
 *
 *   1. STAMPS    an untimed row inherits its OWN file's last stamp, not the
 *                other file's — the thing that decides who appears to speak first
 *   2. MERGE     ordered by timestamp, stable where stamps tie, tags preserved
 *   3. GUARDS    the route refuses what it cannot serve, with a reason
 *   4. WORDS     a message between agents renders its words, not its key names
 */
import { mergeTurns, stampForward, tailConversation } from './src/routes/tail.js';
import { fakeRes, gate } from './test-lib.js';

const { assert, section, finish } = gate();

section('stamps — who appears to speak first');
{
  const rows = stampForward([
    { ts: '2026-10-24T10:00:00Z', text: 'one' },
    { ts: null, text: 'still one' },
    { ts: '2026-10-24T10:00:05Z', text: 'two' },
    { text: 'still two' },
  ]);
  assert(rows.map((r) => r.ts).join('|') ===
    '2026-10-24T10:00:00Z|2026-10-24T10:00:00Z|2026-10-24T10:00:05Z|2026-10-24T10:00:05Z',
    'an untimed row inherits the stamp above it',
    'a tool result is a continuation, not an event at the dawn of time');
  assert(stampForward([{ text: 'untimed' }])[0].ts === null,
    'a file that never carried a stamp stays null rather than inventing one');
  const original = [{ ts: 'x', text: 'a' }, { text: 'b' }];
  stampForward(original);
  assert(original[1].ts === undefined, 'and the caller\'s rows are not mutated');
}

section('merge — one timeline, two voices');
{
  const left = [
    { ts: '2026-10-24T10:00:00Z', side: 'a', text: 'claude asks' },
    { ts: '2026-10-24T10:00:30Z', side: 'a', text: 'claude follows up' },
  ];
  const right = [{ ts: '2026-10-24T10:00:15Z', side: 'b', text: 'argon answers' }];
  const merged = mergeTurns(left, right);
  assert(merged.map((r) => r.side).join('') === 'aba',
    'the two voices interleave by time, not by file',
    merged.map((r) => r.text).join(' / '));
  assert(merged.every((r) => r.side && r.text), 'every row keeps its side tag through the merge');

  /* A tie is the common case, not the exotic one: two harnesses writing in the
     same second is ordinary. Stable means the answer does not change between
     renders of the same two files. */
  const tied = mergeTurns(
    [{ ts: 'T', side: 'a', text: '1' }, { ts: 'T', side: 'a', text: '2' }],
    [{ ts: 'T', side: 'b', text: '3' }],
  );
  assert(tied.map((r) => r.text).join('') === '123',
    'rows sharing a stamp keep the order they were read in');
  assert(mergeTurns([], []).length === 0, 'two empty transcripts are an empty conversation');
  const oneSided = mergeTurns([{ ts: 'T', side: 'a', text: 'alone' }], []);
  assert(oneSided.length === 1 && oneSided[0].side === 'a',
    'a silent partner does not break the stream',
    'one side can wait minutes before the other says anything');
}

section('guards — it refuses what it cannot serve');
{
  // The SSE no-ops let a guard that fails to fire reach its assertion instead of throwing.
  const call = async (query) => {
    const res = Object.assign(fakeRes(), { set() { return this; }, flushHeaders() {}, write: () => true, end() {}, on() {} });
    await tailConversation({ query, params: {}, on() {} }, res);
    return res;
  };

  const UUID_A = '11111111-1111-4111-8111-111111111111';
  const UUID_B = '22222222-2222-4222-8222-222222222222';

  let r = await call({ a: 'not-a-uuid', b: UUID_B });
  assert(r.statusCode === 400 && /UUID/.test(r.body?.error ?? ''),
    'a malformed id is a 400 with a reason', JSON.stringify(r.body));

  r = await call({ a: UUID_A, b: UUID_A });
  assert(r.statusCode === 400 && /two different/.test(r.body?.error ?? ''),
    'a session cannot converse with itself', JSON.stringify(r.body));

  r = await call({ a: '00000000-0000-4000-8000-000000000000', b: '00000000-0000-4000-8000-000000000001' });
  assert(r.statusCode === 404 && Array.isArray(r.body?.missing),
    'a missing transcript 404s and NAMES which side is missing',
    'a 404 must say which transcript is missing');
}

section('words — what one agent says to another');
{
  const { toolSummary } = await import('./src/adapters/claude.js');

  const said = toolSummary('SendMessage', {
    to: 'dev-62',
    summary: 'answer the design question',
    message: 'the doctrine correction was right',
  });
  assert(said === 'the doctrine correction was right',
    'a message between agents renders its WORDS',
    'the words, not the key names "to, message, summary"');
  assert(!/^to, message/.test(said), 'and never falls through to the key names');

  assert(toolSummary('Bash', { command: 'python ask.py --to argon', description: 'ask argon' })
    === 'python ask.py --to argon',
    'and the command hint still wins for a shell call, unchanged');
}

finish('converse gate green — two transcripts merge into one ordered conversation.');
