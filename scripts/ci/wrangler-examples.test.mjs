import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkWranglerExamples, relayProblems } from './wrangler-examples.mjs';

const TEMPLATES = ['apps/link-worker/wrangler.example.toml', 'apps/link-worker/wrangler.preview.example.toml'];
const read = (path) => ({ path, text: readFileSync(path, 'utf8') });
const templates = TEMPLATES.map(read);
const ZEROS = '0'.repeat(32);

/** The problems of the first template after `from` was replaced by `to`. */
function after(from, to) {
  const [first, ...rest] = templates;
  assert.ok(typeof from === 'string' ? first.text.includes(from) : from.test(first.text), `${from} is not in the template`);
  return checkWranglerExamples([{ ...first, text: first.text.replace(from, to) }, ...rest]).failures;
}

test('the committed templates of the 4.0 relay pass', () => {
  const result = checkWranglerExamples(templates);
  assert.deepEqual(result.failures, []);
  assert.equal(result.files, 2);
  assert.ok(result.ids >= 2 && result.names >= 4);
});

test('a real account, database, team, host or app id fails, also in a comment', () => {
  // Made up here in pieces, so that no scanner takes them for real ones.
  const hex = '1a2b3c4d'.repeat(4);
  const cases = [
    [ZEROS, hex, /:8: a real id/],
    [ZEROS, hex.toUpperCase(), /:8: a real id/],
    ['workers_dev = false', `workers_dev = false\n# account ${hex}`, /:5: a real id/],
    ['workers_dev = false', `workers_dev = false\ndatabase_id = "${hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')}"`, /:5: a real id/],
    ['link.example.com', 'link.a-real-host.dev', /:7: a real name/],
    ['link.example.com', 'link.example.com.a-real-host.dev', /:7: a real name/],
    ['workers_dev = false', 'workers_dev = false\n# wss://10.20.30.40/ws', /:5: a real name/],
    ['workers_dev = false', 'workers_dev = false\nTOPIC = "com.someone.app"', /:5: a real name/],
    ['workers_dev = false', `workers_dev = false\nTEAM = "${'AB12C'}${'D34EF'}"`, /:5: looks like an Apple team/],
  ];
  for (const [from, to, expected] of cases) {
    const failures = after(from, to);
    assert.equal(failures.length, 1, `${to}: ${failures}`);
    assert.match(failures[0], expected);
    assert.ok(!failures[0].includes(hex) && !failures[0].includes('a-real-host'), 'the message must not repeat the value');
  }
});

test('nothing may store requests of the relay, and it needs its counters and its limit', () => {
  const top = 'workers_dev = false\n';
  const cases = [
    ['[observability]\nenabled = false', '[observability]\nenabled = true', /"observability\.enabled = false" is missing/],
    ['[observability.logs]\nenabled = false', '[observability.logs]\nenabled = true', /"observability\.logs\.enabled = false" is missing/],
    ['[observability.logs]\nenabled = false', '[observability.logs]\n# enabled = false', /"observability\.logs\.enabled = false" is missing/],
    ['invocation_logs = false', 'invocation_logs = true', /invocation_logs = false" is missing/],
    ['invocation_logs = false\n', '', /invocation_logs = false" is missing/],
    ['[observability.traces]\nenabled = false', '[observability.traces]\nenabled = true', /traces\.enabled = false" is missing/],
    ['[observability.traces]\nenabled = false\n', '', /traces\.enabled = false" is missing/],
    ['redact_query_string = true', 'redact_query_string = false', /redact_query_string = true" is missing/],
    [top, 'workers_dev = true\n', /"workers_dev = false" is missing/],
    // Below a table it is a setting of that table.
    [/workers_dev = false\n([^]*\[observability\]\n)/, '$1workers_dev = false\n', /"workers_dev = false" is missing/],
    ['binding = "COUNTS"', 'binding = "OTHER"', /the counters would have no place/],
    ['name = "UPGRADES"', 'name = "OTHER"', /nothing would limit new sockets/],
    ['name = "SIGNER"', 'name = "OTHER"', /no notification would be delivered/],
    [top, `${top}logpush = true\n`, /"logpush" sends requests to another place/],
    [top, `${top}tail_consumers = [{ service = "other" }]\n`, /"tail_consumers" sends requests/],
    ['[[migrations]]', '[[streaming_tail_consumers]]\nservice = "other"\n\n[[migrations]]', /"streaming_tail_consumers\.service" sends requests/],
    ['invocation_logs = false\n', 'invocation_logs = false\ndestinations = ["other"]\n', /"observability\.logs\.destinations" sends requests/],
    ['[[migrations]]', '[env.other.observability]\nenabled = true\n\n[[migrations]]', /"env\.other\.observability\.enabled" would replace checked settings/],
  ];
  for (const [from, to, expected] of cases) {
    const failures = after(from, to);
    assert.equal(failures.length, 1, `${to}: ${failures}`);
    assert.match(failures[0], expected);
  }
  assert.equal(relayProblems('').length, 9);
  assert.deepEqual(relayProblems(templates[0].text.replaceAll(' = ', '=').replaceAll('\n', ' # why\r\n')), []);
});

test('missing, local and unreadable configurations fail', () => {
  assert.ok(checkWranglerExamples([]).failures.some((failure) => /no configuration was found/.test(failure)));
  assert.ok(checkWranglerExamples([]).failures.some((failure) => /no ids or no names/.test(failure)));
  const local = { path: 'apps/relay-worker/wrangler.local.toml', text: `name = "x"\naccount_id = "${ZEROS}"` };
  assert.deepEqual(checkWranglerExamples([...templates, local]).failures, [`${local.path}: holds real values and must stay out of git`]);
  const empty = { path: 'apps/relay-worker/wrangler.toml', text: '' };
  assert.deepEqual(checkWranglerExamples([...templates, empty]).failures, [`${empty.path}: is no Wrangler configuration`]);
});
