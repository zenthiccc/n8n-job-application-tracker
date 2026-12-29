#!/usr/bin/env node
// Runs the workflows' Code nodes straight from workflows/*.json on synthetic data (PLAN.md milestone 5 -> Tests).
// No packages needed: node scripts/test_workflows.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const root = new URL('..', import.meta.url);
const workflow = (file) => JSON.parse(readFileSync(new URL(`workflows/${file}`, root)));
const codeOf = (wf, name) => {
  const node = wf.nodes.find((n) => n.name === name);
  assert.ok(node, `node "${name}" missing`);
  return node.parameters.jsCode;
};
// Minimal stand-ins for the n8n globals the nodes use.
const run = (code, { input = [], json = {}, nodes = {} }) => new Function('$input', '$', '$json', code)(
  { all: () => input.map((j) => ({ json: j })) },
  (name) => ({ all: () => (nodes[name] || []).map((j) => ({ json: j })), item: { json: (nodes[name] || [])[0] } }),
  json,
);

let failures = 0;
const test = (name, fn) => {
  try { fn(); console.log(`ok   ${name}`); } catch (e) { failures += 1; console.log(`FAIL ${name}\n     ${e.message}`); }
};

// Replies as "Collect reply" emits them: headers from samples/01-06, employer as the bridge returned it (samples/RESULTS.md).
const EMPLOYER = { '01': 'Brightloop Labs', '02': 'Harbor Pixel Co.', '03': 'Quillstack', '04': 'Tidewater Analytics',
  '05': 'Northpeak', '06': 'LumenReach' };
const sample = (n) => {
  const file = readFileSync(new URL(`samples/`, root).pathname + {
    '01': '01-interview.txt', '02': '02-screening_question-onlinejobs.txt', '03': '03-test_task.txt',
    '04': '04-rejection.txt', '05': '05-offer.txt', '06': '06-other_job_reply.txt' }[n], 'utf8');
  const header = (h) => (file.match(new RegExp(`^${h}: (.*)$`, 'm')) || [])[1] || '';
  const from = header('From');
  const fromAddress = (from.match(/<([^>]+)>/) || [, from])[1].toLowerCase();
  const replyTo = header('Reply-To');
  return { message_id: `m${n}`, sender: fromAddress === 'support@onlinejobs.ph' && replyTo ? replyTo : from,
    from_address: fromAddress, reply_to: replyTo, subject: header('Subject'), employer: EMPLOYER[n], category: 'interview' };
};
const replies = ['01', '02', '03', '04', '05', '06'].map(sample);

// Applications as the Sheets node reads the tab (headers = Form questions + formula columns).
const APPS = [
  { row_number: 2, Timestamp: '2026-12-01 09:00:00', Company: 'Brightloop Labs', Role: 'Automation Specialist', Where: 'Company site', 'Job link': '', 'Contact email': 'Priya@Brightloop.example.com', id: 'A261201090000' },
  { row_number: 3, Timestamp: '2026-12-02 10:00:00', Company: 'Harbor Pixel', Role: 'Workflow Automation VA', Where: 'onlinejobs.ph', 'Job link': 'https://www.onlinejobs.ph/jobseekers/job/123', 'Contact email': '', id: 'A261202100000' },
  { row_number: 4, Timestamp: '2026-12-03 11:00:00', Company: 'Quillstack Inc.', Role: 'AI Automation', Where: 'LinkedIn', 'Job link': 'https://careers.quillstack.example.org/jobs/12', 'Contact email': '', id: 'A261203110000' },
  { row_number: 5, Timestamp: '2026-12-04 12:00:00', Company: 'Tidewater Analytics', Role: 'Junior AI Developer', Where: 'Indeed', 'Job link': '', 'Contact email': 'hr@tidewater.example.net', id: 'A261204120000' },
  { row_number: 6, Timestamp: '2026-12-05 13:00:00', Company: 'Lumen Reach Digital', Role: 'Make.com / n8n Specialist', Where: 'Referral', 'Job link': '', 'Contact email': '', id: 'A261205130000' },
];

const reply = workflow('jrtGmailReplies1.json');
const match = codeOf(reply, 'Match application');
const matchAll = (apps, rs = replies, local = [{}]) => run(match, { input: apps,
  nodes: { 'Collect reply': rs, 'Get local applications': local } }).map((i) => i.json);

test('Collect reply flattens the email and the verdict', () => {
  const out = run(codeOf(reply, 'Collect reply'), {
    json: { category: 'offer', confidence: 0.9, employer: 'Northpeak', summary: 's', next_step: 'n' },
    nodes: { 'Normalize + filter': [{ message_id: 'x', received_at: '2026-12-14T12:00:00.000Z', sender: 'Grace <g@northpeak.example.com>',
      from_address: 'g@northpeak.example.com', reply_to: '', subject: 'Offer', body: 'long text', gmail_link: 'https://mail.google.com/mail/u/0/#all/x' }] },
  }).json;
  assert.equal(out.category, 'offer');
  assert.equal(out.sender, 'Grace <g@northpeak.example.com>');
  assert.equal(out.body, undefined, 'body must not travel further than the bridge');
});

test('a failed classification is kept as "unclassified", not dropped', () => {
  const mail = { message_id: 'x', received_at: '2026-12-14T12:00:00.000Z', sender: 'Grace <g@northpeak.example.com>',
    from_address: 'g@northpeak.example.com', reply_to: '', subject: 'Offer', gmail_link: 'https://mail.google.com/mail/u/0/#all/x' };
  const out = run(codeOf(reply, 'Collect reply'), {
    json: { error: { message: 'connect ECONNREFUSED 192.168.65.254:8765' } },
    nodes: { 'Normalize + filter': [mail] },
  }).json;
  assert.equal(out.category, 'unclassified');
  assert.equal(out.subject, 'Offer');
  assert.match(out.summary, /ECONNREFUSED/);
  assert.equal(out.next_step, 'Open the email and sort it by hand.');
  const filter = reply.nodes.find((n) => n.name === 'Job replies only').parameters.conditions.conditions[0].leftValue;
  assert.match(filter, /\?\? 'unclassified'/, 'the filter must let failed items through');
});

test('each sample reply finds its application by the intended rule', () => {
  const got = Object.fromEntries(matchAll(APPS).map((r) => [r.message_id, r.application_id]));
  assert.deepEqual(got, {
    m01: 'A261201090000', // 1: same contact email (case-insensitive)
    m02: 'A261202100000', // 3: onlinejobs.ph relay, employer "Harbor Pixel Co." ~ company "Harbor Pixel"
    m03: 'A261203110000', // 2: sender domain = job link domain
    m04: 'A261204120000', // 2: same domain as contact email, different person
    m05: '',              // no application for Northpeak
    m06: 'A261205130000', // 4: role in the subject
  });
});

test('applications outside the Sheet are matched when the Sheet has none', () => {
  const local = [{ ...APPS[0], id: '2026-12-01-brightloop' }, { ...APPS[2], id: '2026-12-03-quillstack' }];
  const ids = (sheet) => matchAll(sheet, replies, local).map((r) => r.application_id);
  assert.equal(ids([{}])[0], '2026-12-01-brightloop');
  assert.equal(ids(APPS)[0], 'A261201090000', 'the Sheet wins when both list it');
  assert.equal(matchAll([{}], replies, [{ error: 'bridge down' }])[0].application_id, '');
});

test('only the bridge gets the email text, looked up by message id', () => {
  const node = reply.nodes.find((n) => n.name === 'File reply (bridge)');
  const expr = node.parameters.jsonBody.replace(/^=\{\{|\}\}$/g, '');
  const mails = [{ json: { message_id: 'a', body: 'first' } }, { json: { message_id: 'b', body: 'second' } }];
  const out = JSON.parse(new Function('$json', '$', `return ${expr}`)({ message_id: 'b', category: 'offer' }, () => ({ all: () => mails })));
  assert.deepEqual(out, { event: 'reply', message_id: 'b', category: 'offer', body: 'second' });
  assert.ok(!JSON.stringify(reply.nodes.find((n) => n.name === 'Append to Sheet').parameters).includes('body'));
});

test('label is "Company – Role"', () => {
  assert.equal(matchAll(APPS)[0].application, 'Brightloop Labs – Automation Specialist');
});

test('email tie goes to the latest application', () => {
  const twice = [...APPS, { ...APPS[0], row_number: 9, Timestamp: '2026-12-10 08:00:00', Role: 'n8n Developer', id: 'A261210080000' }];
  assert.equal(matchAll(twice)[0].application_id, 'A261210080000');
});

test('two companies matching by name is ambiguous: no match', () => {
  const gmailReply = { ...replies[0], sender: 'Priya <jrt-synthetic-1@zoho.com>', from_address: 'jrt-synthetic-1@zoho.com', subject: 'Quick question' };
  const two = [{ ...APPS[0], 'Contact email': '' }, { ...APPS[0], 'Contact email': '', Role: 'Ops', id: 'A2' }];
  assert.equal(matchAll(two, [gmailReply])[0].application_id, '');
});

test('free-mail and job-board domains never match by domain', () => {
  const r = { ...replies[0], sender: 'x <jrt-synthetic-2@zoho.com>', from_address: 'jrt-synthetic-2@zoho.com', employer: '', subject: 'hello' };
  const apps = [{ ...APPS[0], Company: 'Zed', Role: 'Zed role', 'Contact email': 'jrt-synthetic-3@zoho.com' },
    { ...APPS[1], Company: 'Yon', Role: 'Yon role' }];
  assert.equal(matchAll(apps, [r])[0].application_id, '');
});

test('empty tab, error item and blank rows are ignored', () => {
  assert.equal(matchAll([{}])[0].application_id, '');
  assert.equal(matchAll([{ error: 'Sheet "Applications" not found' }])[0].application, '');
  assert.equal(matchAll([{ row_number: 7, Company: '', Role: '', id: '' }])[1].application_id, '');
});

// Digest: Open replies -> two Gmail lookups -> Check threads -> search/get follow-ups -> Resolve follow-ups -> (Build digest) + (Answered only -> get my reply -> Format reply update).
const dwf = workflow('jrtMorningDigest1.json');
const openCode = codeOf(dwf, 'Open replies');
const checkCode = codeOf(dwf, 'Check threads');
const expandCode = codeOf(dwf, 'Expand follow-up candidates');
const resolveCode = codeOf(dwf, 'Resolve follow-ups');
const buildCode = codeOf(dwf, 'Build digest');
const formatCode = codeOf(dwf, 'Format reply update');
const day = (d) => new Date(Date.now() - d * 86400000).toLocaleString('sv-SE', { timeZone: 'Asia/Manila' }).slice(0, 16);
let nextId = 0;
const row = (o) => ({ received_at: day(1), from: 'x', employer: 'Acme', subject: 's', category: 'interview', next_step: '', status: 'new',
  application: 'Acme – Dev', gmail_link: `https://mail.google.com/mail/u/0/#all/19b2c0ffee${(nextId += 1)}`, ...o });
const failedLookup = () => ({ error: { message: 'Requested entity was not found.' } });
const b64url = (s) => Buffer.from(s, 'utf8').toString('base64url');
const metaMsg = ({ id, labels = ['INBOX'], internalDate, from = '', to = '', cc = '', subject = '', snippet = '' }) => ({
  id,
  labelIds: labels,
  internalDate: String(internalDate),
  snippet,
  payload: {
    headers: [
      ...(from ? [{ name: 'From', value: from }] : []),
      ...(to ? [{ name: 'To', value: to }] : []),
      ...(cc ? [{ name: 'Cc', value: cc }] : []),
      ...(subject ? [{ name: 'Subject', value: subject }] : []),
    ],
  },
});
// Runs the digest the way n8n does: items cross nodes as JSON; with nothing open the Gmail and downstream nodes never run.
const resolveDigest = (rows, threadOf = failedLookup, followUpsOf = () => []) => {
  const open = JSON.parse(JSON.stringify(run(openCode, { input: rows }).map((i) => i.json)));
  if (!open.length) return [];
  const checked = JSON.parse(JSON.stringify(run(checkCode, { input: open.map(threadOf), nodes: { 'Open replies': open } }).map((i) => i.json)));
  const searches = checked.map((r) => {
    const msgs = r.is_answered ? [] : followUpsOf(r);
    return msgs && msgs.error ? msgs : { messages: (msgs || []).map((m) => ({ id: m.id })) };
  });
  const expanded = JSON.parse(JSON.stringify(run(expandCode, { input: searches, nodes: { 'Check threads': checked } }).map((i) => i.json)));
  const byId = new Map();
  checked.forEach((r) => {
    if (r.is_answered) return;
    const msgs = followUpsOf(r);
    if (Array.isArray(msgs)) msgs.forEach((m) => { if (m?.id) byId.set(m.id, m); });
  });
  const fetched = expanded.map((c) => (c._noop ? { resultSizeEstimate: 0 } : (byId.get(c.candidate_id) || failedLookup())));
  return JSON.parse(JSON.stringify(run(resolveCode, {
    input: fetched,
    nodes: { 'Check threads': checked, 'Gmail: search follow-ups': searches },
  }).map((i) => i.json)));
};
const checkThreads = (rows, threadOf = failedLookup) => resolveDigest(rows, threadOf);
const digest = (rows, threadOf = failedLookup, followUpsOf = () => []) => {
  const resolved = resolveDigest(rows, threadOf, followUpsOf);
  if (!resolved.length) return [];
  return run(buildCode, { input: resolved }).map((i) => i.json);
};
// A Gmail thread (format=minimal) holding the reply, plus your own messages `hours` after it (negative = before).
const HOUR = 3600000;
const thread = (sentHours = [], { labels = ['SENT'] } = {}) => (r) => {
  const at = r.t + 5 * 60000; // Gmail's time is exact; the Sheet's received_at is cut to the minute
  return { id: 't1', messages: [{ id: r.message_id, labelIds: ['INBOX', 'UNREAD'], internalDate: String(at) },
    ...sentHours.map((h, k) => ({ id: `s${k}`, labelIds: labels, internalDate: String(at + h * HOUR) }))] };
};

test('digest lists open replies oldest first with age, next step and unmatched flag', () => {
  const [out] = digest([
    row({ employer: 'Brightloop Labs', received_at: day(0), next_step: 'confirm by Wed' }),
    row({ employer: 'Quillstack', category: 'test_task', received_at: day(3), application: '' }),
    row({ employer: 'Done Co', status: 'done' }),
  ]);
  assert.equal(out.title, '2 open job replies');
  assert.equal(out.message, '• test task – Quillstack (3d) (no application)\n• interview – Brightloop Labs (today): confirm by Wed');
});

test('digest treats a reply linked by hand (application_id only) as matched', () => {
  const [out] = digest([row({ application: '', application_id: 'A261215093000' })]);
  assert.doesNotMatch(out.message, /no application/);
});

test('digest reads US-style dates too', () => {
  const us = new Date(Date.now() - 2 * 86400000).toLocaleString('en-US', { timeZone: 'Asia/Manila', hour12: false }).replace(',', '');
  const [out] = digest([row({ received_at: us })]);
  assert.match(out.message, /\(2d\)/);
});

test('digest caps at 10 lines', () => {
  const [out] = digest(Array.from({ length: 13 }, (_, i) => row({ employer: `E${i}` })));
  assert.equal(out.message.split('\n').length, 11);
  assert.match(out.message, /\+3 more$/);
});

test('digest sends nothing when no reply is open', () => {
  assert.deepEqual(run(openCode, { input: [row({ status: 'done' }), row({ status: 'Done' })] }), []);
  assert.deepEqual(digest([]), []);
});

test('Open replies takes the message id from gmail_link', () => {
  const [a, b] = run(openCode, { input: [row({ gmail_link: 'https://mail.google.com/mail/u/0/#all/19b2abc0123def45' }), row({ gmail_link: '' })] })
    .map((i) => i.json);
  assert.equal(a.message_id, '19b2abc0123def45');
  assert.equal(b.message_id, '');
});

test('digest leaves out a reply you answered later in the same thread', () => {
  const rows = [row({ employer: 'Answered Co' }), row({ employer: 'Waiting Co' })];
  const out = digest(rows, (r) => (r.employer === 'Answered Co' ? thread([2]) : thread([]))(r));
  assert.equal(out[0].title, '1 open job reply');
  assert.equal(out[0].message, '• interview – Waiting Co (1d)\n+1 marked "replied" in the Sheet');
  assert.equal(out[0].answered, 1);
});

test('your message from before the reply (the application itself) does not count', () => {
  const [out] = digest([row({ employer: 'Applied Co' })], thread([-24]));
  assert.match(out.message, /Applied Co/);
  assert.equal(out.answered, 0);
});

test('a draft is not an answer', () => {
  const [out] = digest([row({ employer: 'Draft Co' })], thread([1], { labels: ['DRAFT'] }));
  assert.match(out.message, /Draft Co/);
});

test('a failed Gmail lookup keeps the reply in the digest', () => {
  const [out] = digest([row({ employer: 'Lost Co', gmail_link: '' })]);
  assert.match(out.message, /Lost Co/);
});

test('reply found in thread under another id: falls back to received_at', () => {
  const [out] = digest([row({ employer: 'Moved Co' })], (r) => ({ messages: [{ id: 'other', labelIds: ['SENT'], internalDate: String(r.t + 2 * HOUR) }] }));
  assert.equal(out, undefined, 'answered two hours after received_at, so nothing is left to push');
});

test('everything answered: no push, but Check threads still tags rows for Sheet update', () => {
  const rows = [row({ received_at: '2026-12-18 09:00' }), row({ received_at: '2026-12-18 10:00' })];
  assert.deepEqual(digest(rows, thread([3])), []);
  const checked = checkThreads(rows, thread([4, 1]));
  assert.equal(checked.length, 2);
  assert.equal(checked[0].is_answered, true);
  assert.equal(checked[0].sent_message_id, 's1', 'picks the earliest SENT message after the reply');
  assert.equal(checked[0].replied_at, '2026-12-18 10:05');
});

test('Format reply update extracts plain text and strips wrapped quoted replies', () => {
  const answered = [
    { gmail_link: 'https://mail.google.com/mail/u/0/#all/m1', replied_at: '2026-12-19 10:15' },
    { gmail_link: 'https://mail.google.com/mail/u/0/#all/m2', replied_at: '2026-12-19 10:20' },
  ];
  const body1 = [
    'Hi Priya,',
    '',
    'Thursday at 10am works great for me! Looking forward to it.',
    '',
    'On Wed, Dec 16, 2026 at 2:15 PM Priya Nair',
    '<priya@brightloop.example.com> wrote:',
    '',
    '> Could you join a 30-minute video call on Thursday?',
  ].join('\r\n');
  const body2 = [
    'Thanks for the update!',
    '',
    'On Thu, Dec 17, 2026 at 1:06\u202fAM Alex Rivera <alex@northpeak.example.com>',
    'wrote:',
    '',
    '> Original message here',
  ].join('\r\n');
  const sentMsg1 = {
    id: 's1',
    snippet: 'fallback snippet',
    payload: {
      mimeType: 'multipart/mixed',
      parts: [
        { mimeType: 'text/plain', filename: 'notes.txt', body: { data: b64url('attachment should be ignored') } },
        {
          mimeType: 'multipart/alternative',
          parts: [
            { mimeType: 'text/plain', body: { data: b64url(body1) } },
            { mimeType: 'text/html', body: { data: b64url('<p>HTML version</p>') } },
          ],
        },
      ],
    },
  };
  const sentMsg2 = { id: 's2', payload: { mimeType: 'text/plain', body: { data: b64url(body2) } } };
  const [out1, out2] = run(formatCode, { input: [sentMsg1, sentMsg2], nodes: { 'Answered only': answered } }).map((i) => i.json);
  assert.deepEqual(out1, {
    gmail_link: 'https://mail.google.com/mail/u/0/#all/m1',
    status: 'replied',
    replied_at: '2026-12-19 10:15',
    my_reply: 'Hi Priya,\n\nThursday at 10am works great for me! Looking forward to it.',
  });
  assert.equal(out2.my_reply, 'Thanks for the update!');
});

test('Format reply update falls back to HTML (stripping gmail_quote) and then snippet', () => {
  const answered = [
    { gmail_link: 'https://mail.google.com/mail/u/0/#all/m1', replied_at: '2026-12-19 10:15' },
    { gmail_link: 'https://mail.google.com/mail/u/0/#all/m2', replied_at: '2026-12-19 11:00' },
  ];
  const htmlMsg = {
    id: 's1',
    payload: {
      mimeType: 'text/html',
      body: { data: b64url('<div>Sounds good &amp; I&#39;ll be there!</div><div class="gmail_quote">Old message</div>') },
    },
  };
  const snippetMsg = { id: 's2', snippet: 'Thanks&#39; a lot &mdash; sent!', payload: { mimeType: 'multipart/mixed', parts: [] } };
  const out = run(formatCode, { input: [htmlMsg, snippetMsg], nodes: { 'Answered only': answered } }).map((i) => i.json);
  assert.equal(out[0].my_reply, "Sounds good & I'll be there!");
  assert.equal(out[1].my_reply, "Thanks' a lot &mdash; sent!");
});

test('Format reply update caps length, escapes Sheets formula prefixes, and tolerates fetch errors', () => {
  const answered = [
    { gmail_link: 'https://mail.google.com/mail/u/0/#all/m1', replied_at: '2026-12-19 10:15' },
    { gmail_link: 'https://mail.google.com/mail/u/0/#all/m2', replied_at: '2026-12-19 10:20' },
    { gmail_link: 'https://mail.google.com/mail/u/0/#all/m3', replied_at: '2026-12-19 10:25' },
  ];
  const longText = 'word '.repeat(150);
  const out = run(formatCode, {
    input: [
      { id: 's1', payload: { mimeType: 'text/plain', body: { data: b64url(longText) } } },
      { id: 's2', payload: { mimeType: 'text/plain', body: { data: b64url('+1 sounds great!') } } },
      { error: { message: 'Request failed with status code 500' } },
    ],
    nodes: { 'Answered only': answered },
  }).map((i) => i.json);
  assert.equal(out[0].my_reply.length <= 500, true);
  assert.match(out[0].my_reply, /…$/);
  assert.equal(out[1].my_reply, "'+1 sounds great!");
  assert.deepEqual(out[2], {
    gmail_link: 'https://mail.google.com/mail/u/0/#all/m3',
    status: 'replied',
    replied_at: '2026-12-19 10:25',
    my_reply: '',
  });
});

test('Mark replied in Sheet updates status, replied_at and my_reply matched on gmail_link', () => {
  const node = dwf.nodes.find((n) => n.name === 'Mark replied in Sheet');
  assert.ok(node, 'Mark replied in Sheet node missing');
  assert.equal(node.parameters.operation, 'update');
  assert.equal(node.parameters.columns.mappingMode, 'autoMapInputData');
  assert.deepEqual(node.parameters.columns.matchingColumns, ['gmail_link']);
  assert.equal(node.parameters.options.handlingExtraData, 'insertInNewColumn');
});

test('Expand follow-up candidates emits a _noop sentinel when there are no candidates', () => {
  const out = run(expandCode, {
    input: [{ resultSizeEstimate: 0 }],
    nodes: { 'Check threads': [{ message_id: 'm1', is_answered: false }] },
  }).map((i) => i.json);
  assert.deepEqual(out, [{ candidate_id: '', _noop: true }]);
});

test('digest detects automated assessment completion confirmation and marks row done', () => {
  const r = row({
    received_at: '2026-12-16 23:18',
    from: '"Online Assessment Sent by Brightloop Hiring Team" <noreply@testtrick.com>',
    employer: 'Brightloop Labs',
    category: 'test_task',
    next_step: 'Complete the online assessment',
  });
  const confirm = (openRow) => [metaMsg({
    id: 'confirm1',
    labels: ['INBOX', 'CATEGORY_UPDATES'],
    internalDate: openRow.since + 33 * HOUR,
    from: '"Online Assessment Sent by Brightloop Labs Team" <noreply@testtrick.com>',
    subject: 'Assessment Completed For',
    snippet: 'Online Assessment Sent By Brightloop Labs SUBMITTED Thank you for taking the time to complete our assessment.',
  })];
  assert.deepEqual(digest([r], thread([]), confirm), [], 'completed assessment should not trigger a push');
  const [resolved] = resolveDigest([r], thread([]), confirm);
  assert.equal(resolved.is_answered, true);
  assert.equal(resolved.new_status, 'done');
  assert.equal(resolved.sent_message_id, '');
  assert.match(resolved.confirmation_note, /^\[confirmed\] Assessment Completed For/);
  const [sheetUpdate] = run(formatCode, { input: [{ resultSizeEstimate: 0 }], nodes: { 'Answered only': [resolved] } }).map((i) => i.json);
  assert.equal(sheetUpdate.status, 'done');
  assert.equal(sheetUpdate.replied_at, resolved.replied_at);
  assert.match(sheetUpdate.my_reply, /^\[confirmed\] Assessment Completed For/);
});

test('digest detects Calendly/third-party scheduling confirmation naming the employer', () => {
  const r = row({
    received_at: '2026-12-18 09:00',
    from: 'Priya Nair <priya@brightloop.example.com>',
    employer: 'Brightloop Labs',
    category: 'interview',
  });
  const confirm = (openRow) => [metaMsg({
    id: 'cal1',
    internalDate: openRow.since + 2 * HOUR,
    from: 'Calendly <notifications@calendly.com>',
    subject: 'Confirmed: 30-Minute Interview with Brightloop Labs',
    snippet: 'Your event has been scheduled for Thursday at 10:00 AM.',
  })];
  assert.deepEqual(digest([r], thread([]), confirm), []);
  const [resolved] = resolveDigest([r], thread([]), confirm);
  assert.equal(resolved.new_status, 'done');
});

test('digest ignores reminder emails, rejection thank-yous, and other employers on the same platform', () => {
  const r = row({
    received_at: '2026-12-16 23:18',
    from: '"Online Assessment Sent by Brightloop Labs" <noreply@testtrick.com>',
    employer: 'Brightloop Labs',
    category: 'test_task',
  });
  const falseCandidates = (openRow) => [
    metaMsg({
      id: 'rem1',
      internalDate: openRow.since + 12 * HOUR,
      from: '"Online Assessment Sent by Brightloop Labs" <noreply@testtrick.com>',
      subject: 'Reminder: Complete your assessment before it expires',
      snippet: 'You have not yet completed your assessment for Brightloop Labs.',
    }),
    metaMsg({
      id: 'rem2',
      internalDate: openRow.since + 13 * HOUR,
      from: '"Online Assessment Sent by Brightloop Labs" <noreply@testtrick.com>',
      subject: 'Your Brightloop Labs assessment',
      snippet: 'You have not completed your assessment yet. Once you have completed your assessment we will review it.',
    }),
    metaMsg({
      id: 'other1',
      internalDate: openRow.since + 15 * HOUR,
      from: '"Online Assessment Sent by Other Corp" <noreply@testtrick.com>',
      subject: 'Assessment Completed For',
      snippet: 'Thank you for completing the assessment for Other Corp.',
    }),
    metaMsg({
      id: 'rej1',
      internalDate: openRow.since + 20 * HOUR,
      from: 'hr@brightloop.example.com',
      subject: 'Update on your application',
      snippet: 'Thank you for taking the time to apply to Brightloop Labs. Unfortunately we went with another candidate.',
    }),
  ];
  const [out] = digest([r], thread([]), falseCandidates);
  assert.equal(out.count, 1);
  assert.match(out.message, /Brightloop Labs/);
});

test('digest detects cross-thread SENT replies by sender, company domain, or multi-word employer', () => {
  const r1 = row({ received_at: '2026-12-18 09:00', from: 'Priya <priya@brightloop.example.com>', employer: 'Brightloop Labs' });
  const r2 = row({ received_at: '2026-12-18 10:00', from: 'noreply@testtrick.com', employer: 'Harbor Pixel' });
  const r3 = row({ received_at: '2026-12-18 11:00', from: 'alex@northpeak.example.com', employer: 'Northpeak' });
  const followUps = (openRow) => {
    if (openRow.employer === 'Brightloop Labs') {
      return [metaMsg({
        id: 'sent_domain',
        labels: ['SENT'],
        internalDate: openRow.since + 3 * HOUR,
        to: 'hiring@brightloop.example.com',
        subject: 'Following up on interview',
      })];
    }
    if (openRow.employer === 'Harbor Pixel') {
      return [metaMsg({
        id: 'sent_emp',
        labels: ['SENT'],
        internalDate: openRow.since + 2 * HOUR,
        to: 'founder@custom-agency.example.net',
        subject: 'Harbor Pixel assessment question',
      })];
    }
    // Draft and earlier SENT should NOT count
    return [
      metaMsg({ id: 'draft1', labels: ['DRAFT', 'SENT'], internalDate: openRow.since + HOUR, to: 'alex@northpeak.example.com' }),
      metaMsg({ id: 'old1', labels: ['SENT'], internalDate: openRow.since - HOUR, to: 'alex@northpeak.example.com' }),
    ];
  };
  const resolved = resolveDigest([r1, r2, r3], thread([]), followUps);
  assert.equal(resolved[0].is_answered, true);
  assert.equal(resolved[0].new_status, 'replied');
  assert.equal(resolved[0].sent_message_id, 'sent_domain');
  assert.equal(resolved[1].is_answered, true);
  assert.equal(resolved[1].new_status, 'replied');
  assert.equal(resolved[1].sent_message_id, 'sent_emp');
  assert.equal(resolved[2].is_answered, false);
});

test('digest footer reports both replied and done counts when mixed', () => {
  const rows = [
    row({ employer: 'Replied Co', from: 'a@replied.example.com' }),
    row({ employer: 'Completed Co', from: 'noreply@testtrick.com', category: 'test_task' }),
    row({ employer: 'Still Open Co', from: 'b@open.example.com' }),
  ];
  const [out] = digest(
    rows,
    (r) => (r.employer === 'Replied Co' ? thread([2]) : thread([]))(r),
    (r) => (r.employer === 'Completed Co' ? [metaMsg({
      id: 'c1',
      internalDate: r.since + 2 * HOUR,
      from: 'noreply@testtrick.com',
      subject: 'Assessment Completed',
      snippet: 'Completed Co assessment submitted.',
    })] : []),
  );
  assert.equal(out.title, '1 open job reply');
  assert.equal(out.message, '• interview – Still Open Co (1d)\n+1 marked "replied", +1 marked "done" in the Sheet');
  assert.equal(out.answered, 2);
});

// ---- Letters and stats

const lettersWf = workflow('jrtLettersStats1.json');
const LETTERS = [
  { application_id: 'a1', sent_on: '2026-12-01', company: 'Brightloop Labs', role: 'Automation Specialist', match: 'strong', pay: '$12/h',
    job_link: 'https://www.onlinejobs.ph/jobseekers/job/1', letter: '=Hello', check: '', replies: [{ date: '2026-12-04', category: '' }] },
  { application_id: 'a2', sent_on: '2026-12-10', company: 'Quillstack', role: 'Data Engineer', match: 'medium', pay: '',
    job_link: 'https://jobs.quillstack.example.com/7', letter: 'Hi', check: '', replies: [] },
  { application_id: 'a3', sent_on: '', company: 'Northpeak', role: 'Developer', match: 'strong', pay: '',
    job_link: '', letter: 'Hey', check: 'no sent date', replies: [] },
];
const sync = ({ letters = LETTERS, sheet = [{}], forms = [{}], oldLetters = [{}], oldStats = [{}] } = {}) => {
  const combined = run(codeOf(lettersWf, 'Combine applications'), { nodes: {
    'Get letters (bridge)': letters, 'Read replies': sheet, 'Read applications': forms } }).map((i) => i.json);
  const rows = run(codeOf(lettersWf, 'Changed letters'), { input: combined, nodes: { 'Read letters': oldLetters } }).map((i) => i.json);
  const stats = run(codeOf(lettersWf, 'Changed stats'), { input: combined, nodes: { 'Read stats': oldStats } }).map((i) => i.json);
  return { rows, stats, stat: (g) => stats.find((r) => r.group === g) };
};

test('letters: one row each, with replies from both places counted once', () => {
  const { rows } = sync({ sheet: [
    { received_at: '2026-12-04 09:00', category: 'interview', application_id: 'a1' },
    { received_at: '12/14/2026 8:05:00', category: 'screening_question', application_id: 'a2' },
  ] });
  const got = Object.fromEntries(rows.map((r) => [r.application_id, [r.replies, r.last_reply]]));
  assert.deepEqual(got, { a1: [1, 'interview (2026-12-04)'], a2: [1, 'screening question (2026-12-14)'], a3: [0, ''] });
  assert.equal(lettersWf.nodes.find((n) => n.name === 'Save letters').parameters.options.cellFormat, 'RAW', 'a letter must not become a formula');
});

test('letters: a second run writes nothing, an edit writes only that row', () => {
  const first = sync();
  const again = sync({ oldLetters: first.rows, oldStats: first.stats });
  assert.deepEqual([again.rows, again.stats], [[], []]);
  const edited = LETTERS.map((l) => (l.application_id === 'a2' ? { ...l, letter: 'Hi again' } : l));
  assert.deepEqual(sync({ letters: edited, oldLetters: first.rows }).rows.map((r) => r.application_id), ['a2']);
});

test('stats: stages, rates and days to the first reply', () => {
  const { stat } = sync({ sheet: [
    { received_at: '2026-12-05 09:00', category: 'interview', application_id: 'a1' },
    { received_at: '2026-12-09 09:00', category: 'interview', application_id: 'a1' },
    { received_at: '2026-12-20 09:00', category: 'offer', application_id: 'a1' },
    { received_at: '2026-12-11 09:00', category: 'rejection', application_id: 'a2' },
    { received_at: '2026-12-11 09:00', category: 'interview', application_id: '' },
  ] });
  const all = stat('All applications');
  assert.deepEqual([all.applications, all.replied, all.interviews, all.offers, all.rejections], [3, 2, 1, 1, 1]);
  assert.deepEqual([all.reply_rate, all.interview_rate, all.offer_rate], [0.667, 0.333, 0.333]);
  assert.equal(all.median_days_to_reply, 2, 'a1 took 3 days, a2 took 1; a3 has no sent date');
  assert.equal(stat('Replies without an application').replied, 1);
  assert.equal(stat('onlinejobs.ph').applications, 1);
  assert.equal(stat('strong match').reply_rate, 0.5);
  assert.equal(stat('no sent date').applications, 1);
});

test('stats: Form applications count too, and the same job is not counted twice', () => {
  const forms = [
    { id: 'F1', Timestamp: '12/2/2026 10:00:00', Company: 'Harbor Pixel', Role: 'VA', Where: 'LinkedIn', 'Job link': '' },
    { id: 'F2', Timestamp: '12/1/2026 10:00:00', Company: 'Brightloop Labs', Role: 'Automation Specialist', Where: 'onlinejobs.ph', 'Job link': 'https://onlinejobs.ph/jobseekers/job/1/?utm_source=mail' },
  ];
  const { stat, rows } = sync({ forms, sheet: [{ received_at: '2026-12-08 09:00', category: 'offer', application_id: 'F2' }] });
  assert.equal(stat('All applications').applications, 4);
  assert.equal(stat('LinkedIn').applications, 1);
  assert.equal(stat('onlinejobs.ph').offers, 1, 'a reply linked to the Form entry counts for the letter');
  assert.ok(!rows.some((r) => r.application_id.startsWith('F')), 'only applications with a letter are in the Letters tab');
  assert.equal(sync({ letters: [{}], forms }).stat('All applications').applications, 2, 'works without letters');
});

test('stats: job links that differ only in their job id are different jobs', () => {
  const letters = [{ ...LETTERS[0], job_link: 'https://ph.indeed.com/viewjob?jk=111&from=mail', replies: [] }];
  const forms = [{ id: 'F1', Timestamp: 46360, Company: 'Harbor Pixel', Role: 'VA', Where: '', 'Job link': 'https://ph.indeed.com/viewjob?jk=222' }];
  const { stat, rows } = sync({ letters, forms, sheet: [{ received_at: 46365.5, category: 'offer', application_id: 'F1' }] });
  assert.deepEqual([stat('Indeed').applications, stat('Indeed').offers, rows[0].replies], [2, 1, 0]);
});

test('letters: the latest reply of the last day wins', () => {
  const { rows } = sync({ sheet: [
    { received_at: '2026-12-04 9:00', category: 'interview', application_id: 'a1' },
    { received_at: '2026-12-04 17:00', category: 'rejection', application_id: 'a1' },
  ] });
  assert.equal(rows.find((r) => r.application_id === 'a1').last_reply, 'rejection (2026-12-04)');
});

test('stats: Sheet serial dates and ids made of digits', () => {
  const letters = [{ ...LETTERS[1], application_id: '42', sent_on: '2026-12-10' }];
  const forms = [{ id: 7, Timestamp: 46370.5, Company: 'B', Role: 'C', Where: 'LinkedIn', 'Job link': '' }]; // 2026-12-14 12:00
  const { stat, rows } = sync({ letters, forms, sheet: [
    { received_at: 46368.75, category: 'interview', application_id: 42 }, // 2026-12-12 18:00
    { received_at: 46371, category: 'offer', application_id: '7' },
  ] });
  assert.equal(rows[0].last_reply, 'interview (2026-12-12)');
  assert.deepEqual([stat('sent 2026-12').applications, stat('sent 2026-12').offers, stat('LinkedIn').median_days_to_reply], [2, 1, 1]);
  for (const name of ['Read replies', 'Read applications']) {
    assert.equal(lettersWf.nodes.find((n) => n.name === name).parameters.options.outputFormatting.values.date, 'SERIAL_NUMBER');
  }
});

test('stats: known job boards are not counted as company sites', () => {
  const at = (job_link) => sync({ letters: [{ ...LETTERS[0], job_link }] }).stats.find((r) => r.section === 'source').group;
  assert.deepEqual(['https://www.upwork.com/jobs/1', 'https://ph.jobstreet.com.ph/2', 'https://quillstack.example.com/jobs'].map(at),
    ['Upwork', 'JobStreet', 'Company or other site']);
});

test('answers sent outside Gmail mark only the matching rows that are still new', () => {
  const mail = (id) => `https://mail.google.com/mail/u/0/#all/${id}`;
  const answered = (link, answer = 'Hi, any day works.') => ({ date: '2026-12-28', category: 'interview', link, answered_on: '2026-12-29', answer });
  const letters = [{ application_id: 'a1', replies: [answered(mail('m1')), answered(mail('m2')), answered(mail('m5'), 'x'.repeat(900)),
    { date: '2026-12-28', category: 'interview', link: mail('m3') }, answered('https://v2.onlinejobs.ph/message/conversation/m4'), answered('')] },
  { application_id: 'a2' }];
  const sheet = [['m1', 'new'], ['m2', 'done'], ['m3', 'new'], ['m4', 'new'], ['m5', ' New ']].map(([id, status]) => ({ gmail_link: mail(id), status }));
  const out = run(codeOf(lettersWf, 'Answered elsewhere'), { nodes: { 'Get letters (bridge)': letters, 'Read replies': [...sheet, { status: 'new' }] } }).map((i) => i.json);
  assert.deepEqual(out[0], { gmail_link: mail('m1'), status: 'replied', replied_at: '2026-12-29', my_reply: 'Hi, any day works.' });
  assert.deepEqual(out.map((r) => r.gmail_link), [mail('m1'), mail('m5')]);
  assert.equal(out[1].my_reply.length, 500);
});

test('email text is written to the Sheet as plain values, never as a formula', () => {
  const nodes = [reply, lettersWf].flatMap((w) => w.nodes)
    .filter((n) => n.type.endsWith('.googleSheets') && n.parameters.operation !== 'read');
  assert.deepEqual(nodes.map((n) => [n.name, n.parameters.options.cellFormat]),
    [['Append to Sheet', 'RAW'], ['Save letters', 'RAW'], ['Save stats', 'RAW'], ['Save answers', 'RAW']]);
});

test('a bridge restart is retried before a reply is given up as unclassified', () => {
  const node = reply.nodes.find((n) => n.name === 'Classify (bridge)');
  assert.deepEqual([node.retryOnFail, node.maxTries, node.waitBetweenTries, node.onError], [true, 3, 5000, 'continueRegularOutput']);
});

test('stats: a group that disappears is reset, not left with old numbers', () => {
  const { stat } = sync({ oldStats: [{ group: 'Indeed', section: 'source', applications: 9, replied: 4 }] });
  assert.deepEqual([stat('Indeed').applications, stat('Indeed').reply_rate], [0, 0]);
});

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
