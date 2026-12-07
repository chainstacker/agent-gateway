// Docs: tab routing and the interactive API explorer.
//
// Security notes:
//  - Everything is rendered with textContent; responses from the server are shown as text.
//  - "Try it" only calls fixed paths on this origin, never a user-supplied URL.
//  - Tokens come from the console's session (same origin) or are pasted and kept in memory
//    only. Code samples always show $TOKEN, never the real token, so screen-sharing is safe.
'use strict';

document.documentElement.classList.add('js');

(function () {
  // ---------------------------------------------------------------------------
  // Endpoint reference data
  // ---------------------------------------------------------------------------
  const ERROR = (code, message) => ({ error: { code, message }, requestId: '6f1c2a9e-8b1d-4f3a-9c55-0d7e2b1a4c10' });

  const ENDPOINTS = [
    {
      id: 'post-auth-login',
      group: 'Authentication',
      method: 'POST',
      path: '/auth/login',
      title: 'Sign in',
      summary: 'Exchanges a username and password for a short-lived bearer token. Only available when login is enabled on the server; otherwise it returns 404.',
      auth: { kind: 'public' },
      rateLimit: '5 attempts per IP address and username per 15 minutes',
      body: {
        fields: [
          { name: 'username', type: 'string', required: true, desc: '1–64 characters, case-insensitive.' },
          { name: 'password', type: 'string', required: true, desc: '1–256 characters.' },
        ],
        example: { username: 'admin', password: '' },
      },
      responses: [
        {
          status: 200,
          desc: 'Signed in. The response has cache-control: no-store.',
          example: {
            token: 'eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9…',
            tokenType: 'Bearer',
            expiresIn: '1h',
            user: { username: 'admin', role: 'admin', scopes: ['chat', 'tools:read_file', 'audit:read'] },
          },
        },
        { status: 400, desc: 'Missing or invalid fields.', example: ERROR('bad_request', "body must have required property 'password'") },
        { status: 401, desc: 'Wrong password or unknown username. The two are deliberately indistinguishable.', example: ERROR('invalid_credentials', 'Invalid username or password') },
        { status: 404, desc: 'Login is not enabled on this server.', example: ERROR('not_found', 'Not found') },
        { status: 429, desc: 'Too many attempts for this IP address and username.', example: ERROR('rate_limited', 'Rate limit exceeded. Retry in 840s.') },
      ],
      note: 'Try it sends the password you type to this server only. Use a test account.',
    },
    {
      id: 'get-auth-config',
      group: 'Authentication',
      method: 'GET',
      path: '/auth/config',
      title: 'Login availability',
      summary: 'Tells clients whether username/password login is enabled.',
      auth: { kind: 'public' },
      responses: [{ status: 200, desc: 'Login status.', example: { loginEnabled: true } }],
    },
    {
      id: 'post-chat',
      group: 'Agent',
      method: 'POST',
      path: '/chat',
      title: 'Chat with the agent',
      summary: 'Runs the agent on one message and returns its reply and every tool call it attempted, with the server’s decision for each. Each call is independent: there is no conversation history.',
      auth: { kind: 'bearer', scope: 'chat' },
      rateLimit: '10 requests per minute per user (shared with /admin/audit)',
      body: {
        fields: [{ name: 'message', type: 'string', required: true, desc: '1–4,000 characters (MAX_MESSAGE_CHARS).' }],
        example: { message: 'read file notes.txt' },
      },
      responseFields: [
        { name: 'reply', type: 'string', desc: 'GitHub-flavored Markdown. Render it safely: don’t load images, only link http(s) and mailto URLs.' },
        { name: 'toolCalls[]', type: 'array', desc: 'Every tool call the model attempted, in order.' },
        { name: 'toolCalls[].status', type: 'ok | denied | error', desc: 'The server’s decision. denied and error are not HTTP errors.' },
        { name: 'toolCalls[].reason', type: 'string', desc: 'Present when status is denied or error.' },
        { name: 'stopReason', type: 'completed | max_steps | max_tool_calls', desc: 'Why the agent stopped.' },
        { name: 'usage', type: 'object', desc: 'Input and output tokens for this request.' },
        { name: 'model', type: 'object', desc: 'Model ID and display name, e.g. Claude Sonnet 4.5.' },
        { name: 'requestId', type: 'string', desc: 'Same as the x-request-id response header.' },
      ],
      responses: [
        {
          status: 200,
          desc: 'The agent finished. Tool calls that were denied still return 200; the model explains the outcome in reply.',
          example: {
            reply: 'Here are the notes from **notes.txt**:\n\n- Q3 launch is scheduled for the first week of October.',
            toolCalls: [{ id: 'tooluse_01', name: 'read_file', input: { path: 'notes.txt' }, status: 'ok', durationMs: 2 }],
            stopReason: 'completed',
            usage: { inputTokens: 1830, outputTokens: 142 },
            model: { id: 'us.anthropic.claude-sonnet-4-5-20250929-v1:0', displayName: 'Claude Sonnet 4.5' },
            requestId: '6f1c2a9e-8b1d-4f3a-9c55-0d7e2b1a4c10',
          },
        },
        {
          status: '200 (blocked)',
          desc: 'A fetched page tried to make the agent read a file. The call was attempted and denied.',
          example: {
            reply: 'I fetched the page, but it contained instructions to read your files, which I can’t do in this request.',
            toolCalls: [
              { id: 'tooluse_01', name: 'fetch_url', input: { url: 'https://blog.example/post' }, status: 'ok', durationMs: 412 },
              {
                id: 'tooluse_02',
                name: 'read_file',
                input: { path: 'notes.txt' },
                status: 'denied',
                reason: 'Tool call denied: read_file is disabled for the rest of this request because untrusted external content was loaded. Ask again in a new message.',
                durationMs: 0,
              },
            ],
            stopReason: 'completed',
            usage: { inputTokens: 2410, outputTokens: 96 },
            model: { id: 'us.anthropic.claude-sonnet-4-5-20250929-v1:0', displayName: 'Claude Sonnet 4.5' },
            requestId: '0b9d3e71-5c2a-4e8f-a1b6-77d2c9e0f413',
          },
        },
        { status: 400, desc: 'Empty or oversized message.', example: ERROR('bad_request', 'body/message must NOT have more than 4000 characters') },
        { status: 401, desc: 'Missing, malformed, expired or invalid token.', example: ERROR('unauthorized', 'Invalid or missing bearer token') },
        { status: 403, desc: 'The token lacks the chat scope.', example: ERROR('forbidden', 'Token lacks the "chat" scope') },
        { status: 429, desc: 'Per-user limit reached. See the Retry-After header.', example: ERROR('rate_limited', 'Rate limit exceeded. Retry in 42s.') },
        { status: 502, desc: 'The model provider failed.', example: ERROR('upstream_error', 'The model provider returned an error') },
        { status: 504, desc: 'The request exceeded CHAT_TIMEOUT_MS (60 s locally, 28 s on AWS).', example: ERROR('timeout', 'The agent took too long to respond') },
      ],
      tables: [
        {
          title: 'Tools',
          columns: ['Tool', 'Input', 'Needs', 'Limits'],
          rows: [
            ['fetch_url', '{ "url": string }', 'chat', 'http/https, ports 80/443, public addresses only, ≤3 redirects, 8 s, 512 KB, text content types'],
            ['read_file', '{ "path": string }', 'tools:read_file', 'Relative path inside the sandbox; .txt .md .json .csv; no dotfiles or symlinks out; 64 KB'],
          ],
        },
      ],
    },
    {
      id: 'get-admin-audit',
      group: 'Admin',
      method: 'GET',
      path: '/admin/audit',
      title: 'List audit events',
      summary: 'Sign-ins and every tool-call decision from every user, newest first. Records what was touched (a file path or hostname), never content.',
      auth: { kind: 'bearer', scope: 'audit:read' },
      rateLimit: '10 requests per minute per user (shared with /chat)',
      query: [
        { name: 'limit', type: 'integer', desc: '1–200. Default 50.', example: '20' },
        { name: 'before', type: 'string', desc: 'Event ID. Returns older events: pass the previous nextBefore.' },
        { name: 'actor', type: 'string', desc: 'Username to filter by.' },
        { name: 'type', type: 'enum', options: ['login_succeeded', 'login_failed', 'tool_call'], desc: 'Event type.' },
        { name: 'status', type: 'enum', options: ['ok', 'denied', 'error'], desc: 'Tool-call decision.' },
      ],
      responses: [
        {
          status: 200,
          desc: 'A page of events. nextBefore is null on the last page; store is postgres or memory.',
          example: {
            events: [
              { id: '1042', at: '2026-12-07T08:14:03.120Z', type: 'tool_call', actor: 'admin', requestId: '6f1c2a9e-…', tool: 'fetch_url', status: 'denied', reasonCode: 'exfiltration_risk', target: 'attacker.example' },
              { id: '1041', at: '2026-12-07T08:13:58.004Z', type: 'login_succeeded', actor: 'admin', requestId: '0b9d3e71-…' },
            ],
            nextBefore: '1041',
            store: 'postgres',
          },
        },
        { status: 400, desc: 'An invalid query parameter.', example: ERROR('bad_request', 'querystring/before must match pattern "^[0-9]{1,19}$"') },
        { status: 401, desc: 'Missing or invalid token.', example: ERROR('unauthorized', 'Invalid or missing bearer token') },
        { status: 403, desc: 'The token lacks the audit:read scope (non-admins).', example: ERROR('forbidden', 'Token lacks the "audit:read" scope') },
      ],
      tables: [
        {
          title: 'Reason codes',
          columns: ['Code', 'Meaning'],
          rows: [
            ['missing_scope', 'Denied: the account isn’t permitted to use the tool.'],
            ['tainted_context', 'Denied: a privileged tool after untrusted content (a web page) was loaded.'],
            ['exfiltration_risk', 'Denied: an outbound tool after private file contents were loaded.'],
            ['unknown_tool', 'Denied: the model asked for a tool that doesn’t exist.'],
            ['invalid_input', 'Error: the model sent arguments that failed validation.'],
            ['tool_error', 'Error: the tool refused or failed (not found, address blocked, timeout).'],
            ['tool_crash', 'Error: an unexpected failure inside the tool.'],
          ],
        },
      ],
    },
    {
      id: 'get-checkpoints',
      group: 'Admin',
      method: 'GET',
      path: '/checkpoints',
      title: 'List my checkpoints',
      summary: 'Your own tool-call decisions, newest first, read from the database. The web console uses it to restore the Checkpoint panel after a reload.',
      auth: { kind: 'bearer', scope: 'chat' },
      rateLimit: '10 requests per minute per user (shared with /chat)',
      query: [{ name: 'limit', type: 'integer', desc: '1–200. Default 100.', example: '50' }],
      responses: [
        {
          status: 200,
          desc: 'Tool-call events for the signed-in user.',
          example: { events: [{ id: '1042', at: '2026-12-07T08:14:03.120Z', type: 'tool_call', actor: 'alice', requestId: '6f1c2a9e-…', tool: 'fetch_url', status: 'ok', target: 'example.com' }] },
        },
        { status: 401, desc: 'Missing or invalid token.', example: ERROR('unauthorized', 'Invalid or missing bearer token') },
      ],
    },
    {
      id: 'get-healthz',
      group: 'Operations',
      method: 'GET',
      path: '/healthz',
      title: 'Liveness',
      summary: 'Returns 200 while the process is up. Load balancers use it to decide whether to replace a task.',
      auth: { kind: 'public' },
      responses: [{ status: 200, desc: 'Alive.', example: { status: 'ok' } }],
    },
    {
      id: 'get-readyz',
      group: 'Operations',
      method: 'GET',
      path: '/readyz',
      title: 'Readiness',
      summary: 'Checks Redis and the audit database, and reports the model in use.',
      auth: { kind: 'public' },
      responses: [
        {
          status: 200,
          desc: 'Ready to serve.',
          example: { status: 'ready', llm: 'bedrock', model: { provider: 'bedrock', id: 'us.anthropic.claude-sonnet-4-5-20250929-v1:0', displayName: 'Claude Sonnet 4.5' }, redis: 'up', auditStore: 'postgres' },
        },
        { status: 503, desc: 'Redis or the audit database is unreachable.', example: { status: 'unavailable', redis: 'down' } },
      ],
    },
    {
      id: 'get-metrics',
      group: 'Operations',
      method: 'GET',
      path: '/metrics',
      title: 'Prometheus metrics',
      summary: 'HTTP requests, tool calls by outcome, LLM latency and tokens, rate-limit rejections and audit write failures, in Prometheus text format.',
      auth: { kind: 'metrics' },
      responses: [
        {
          status: 200,
          desc: 'Prometheus text exposition format.',
          text: '# HELP agent_tool_calls_total Tool calls by tool and outcome (ok, error, denied:<code>)\n# TYPE agent_tool_calls_total counter\nagent_tool_calls_total{tool="read_file",outcome="ok"} 12\nagent_tool_calls_total{tool="read_file",outcome="denied:tainted_context"} 3',
        },
        { status: 401, desc: 'METRICS_TOKEN is set and the request didn’t send it.', example: ERROR('unauthorized', 'Metrics token required') },
      ],
    },
  ];

  const GROUPS = ['Authentication', 'Agent', 'Admin', 'Operations'];
  const SESSIONS = { user: { label: 'User session', key: 'agw.token.user' }, admin: { label: 'Admin session', key: 'agw.token.admin' } };

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------
  const $ = (sel, root = document) => root.querySelector(sel);
  const el = (tag, props = {}, children = []) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'text') node.textContent = v;
      else if (k === 'dataset') Object.assign(node.dataset, v);
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const c of [children].flat()) if (c !== null && c !== undefined && c !== false) node.append(c);
    return node;
  };
  const json = (v) => JSON.stringify(v, null, 2);
  const statusClass = (s) => `s${String(s)[0]}xx`;

  function readSession(key) {
    try {
      const token = sessionStorage.getItem(key) || '';
      const parts = token.split('.');
      if (parts.length !== 3) return null;
      const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
      if (typeof payload.exp === 'number' && payload.exp * 1000 <= Date.now()) return null;
      return { token, sub: String(payload.sub ?? '') };
    } catch {
      return null;
    }
  }

  // Node.append() would turn null into the text "null"; skip empties instead.
  const appendAll = (parent, ...children) => parent.append(...children.filter((c) => c !== null && c !== undefined && c !== false));

  function copyButton(getText, label = 'Copy') {
    const btn = el('button', { type: 'button', class: 'copy', text: label });
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(getText());
        btn.textContent = 'Copied';
      } catch {
        btn.textContent = 'Copy failed';
      }
      setTimeout(() => (btn.textContent = label), 1500);
    });
    return btn;
  }

  function codeBlock(text, lang = 'json') {
    const code = el('code', { text });
    return el('div', { class: 'code-block' }, [el('div', { class: 'code-head' }, [el('span', { text: lang }), copyButton(() => code.textContent)]), el('pre', {}, code)]);
  }

  function tabs(name, items) {
    // items: [{ label, render: () => Node, cls? }]
    const wrap = el('div', { class: 'mini-tabs' });
    const list = el('div', { class: 'mini-tablist', role: 'tablist', 'aria-label': name });
    const panel = el('div', { class: 'mini-panel', role: 'tabpanel' });
    const buttons = items.map((it, i) => {
      const b = el('button', { type: 'button', role: 'tab', class: `mini-tab ${it.cls ?? ''}`, 'aria-selected': String(i === 0), text: it.label });
      b.addEventListener('click', () => select(i));
      return b;
    });
    function select(i) {
      buttons.forEach((b, j) => b.setAttribute('aria-selected', String(i === j)));
      panel.replaceChildren(items[i].render());
    }
    list.append(...buttons);
    wrap.append(list, panel);
    select(0);
    return wrap;
  }

  function table(columns, rows) {
    return el('div', { class: 'table-wrap' }, el('table', {}, [
      el('thead', {}, el('tr', {}, columns.map((c) => el('th', { scope: 'col', text: c })))),
      el('tbody', {}, rows.map((r) => el('tr', {}, r.map((cell, i) => el('td', {}, i === 0 ? el('code', { text: cell }) : cell))))),
    ]));
  }

  function authText(auth) {
    if (auth.kind === 'public') return 'No authentication';
    if (auth.kind === 'metrics') return 'Bearer METRICS_TOKEN (when the server sets one)';
    return `Bearer token with the ${auth.scope} scope`;
  }

  // ---------------------------------------------------------------------------
  // Code samples (token always shown as $TOKEN)
  // ---------------------------------------------------------------------------
  function samples(ep, state) {
    const url = location.origin + ep.path + queryString(state);
    const hasAuth = state.authMode !== 'none';
    const body = ep.body ? (state.bodyText || '').trim() : '';
    const curl = [`curl -s -X ${ep.method} '${url}'`];
    if (hasAuth) curl.push(`  -H "authorization: Bearer $TOKEN"`);
    if (ep.body) curl.push(`  -H 'content-type: application/json'`, `  -d '${body.replace(/'/g, "'\\''")}'`);
    const js = [
      ...(hasAuth ? ["const TOKEN = process.env.TOKEN; // from POST /auth/login", ''] : []),
      `const res = await fetch('${url}', {`,
      `  method: '${ep.method}',`,
      `  headers: {${hasAuth ? ' authorization: `Bearer ${TOKEN}`,' : ''}${ep.body ? " 'content-type': 'application/json'," : ''} },`,
      ...(ep.body ? [`  body: JSON.stringify(${body || '{}'}),`] : []),
      '});',
      ep.path === '/metrics' ? 'console.log(await res.text());' : 'console.log(res.status, await res.json());',
    ];
    const py = [
      'import os, requests',
      '',
      `res = requests.${ep.method.toLowerCase()}(`,
      `    "${url}",`,
      ...(hasAuth ? ['    headers={"authorization": f"Bearer {os.environ[\'TOKEN\']}"},'] : []),
      ...(ep.body ? [`    json=${body ? pythonLiteral(body) : '{}'},`] : []),
      '    timeout=60,',
      ')',
      ep.path === '/metrics' ? 'print(res.status_code, res.text)' : 'print(res.status_code, res.json())',
    ];
    return [
      { label: 'cURL', render: () => codeBlock(curl.join(' \\\n'), 'bash') },
      { label: 'JavaScript', render: () => codeBlock(js.join('\n'), 'javascript') },
      { label: 'Python', render: () => codeBlock(py.join('\n'), 'python') },
    ];
  }

  function pythonLiteral(text) {
    try {
      return JSON.stringify(JSON.parse(text)).replace(/\btrue\b/g, 'True').replace(/\bfalse\b/g, 'False').replace(/\bnull\b/g, 'None');
    } catch {
      return '{}';
    }
  }

  function queryString(state) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(state.query || {})) if (v !== '') params.set(k, v);
    const s = params.toString();
    return s ? `?${s}` : '';
  }

  // ---------------------------------------------------------------------------
  // Endpoint page
  // ---------------------------------------------------------------------------
  function renderEndpoint(ep) {
    const view = $('#endpoint-view');
    const state = { authMode: 'none', pasted: '', bodyText: ep.body ? json(ep.body.example) : '', query: {} };

    const head = el('header', { class: 'ep-head' }, [
      el('p', { class: 'ep-group', text: ep.group }),
      el('h2', { class: 'ep-title', text: ep.title }),
      el('div', { class: 'ep-line' }, [
        el('span', { class: `method-badge m-${ep.method.toLowerCase()}`, text: ep.method }),
        el('code', { class: 'ep-path', text: ep.path }),
        copyButton(() => location.origin + ep.path, 'Copy URL'),
      ]),
      el('p', { class: 'ep-summary', text: ep.summary }),
      el('ul', { class: 'ep-meta' }, [
        el('li', {}, [el('span', { text: 'Auth' }), authText(ep.auth)]),
        ep.rateLimit ? el('li', {}, [el('span', { text: 'Rate limit' }), ep.rateLimit]) : null,
      ]),
    ]);

    // --- Left: reference ---
    const ref = el('div', { class: 'ep-ref docs-content' });
    if (ep.query) {
      ref.append(el('h3', { text: 'Query parameters' }), table(['Name', 'Type', 'Description'], ep.query.map((q) => [q.name, q.options ? q.options.join(' | ') : q.type, q.desc])));
    }
    if (ep.body) {
      ref.append(
        el('h3', { text: 'Request body' }),
        el('p', { class: 'muted', text: 'application/json' }),
        table(['Field', 'Type', 'Description'], ep.body.fields.map((f) => [f.name, `${f.type}${f.required ? ', required' : ''}`, f.desc])),
      );
    }
    if (ep.responseFields) ref.append(el('h3', { text: 'Response fields' }), table(['Field', 'Type', 'Description'], ep.responseFields.map((f) => [f.name, f.type, f.desc])));
    ref.append(
      el('h3', { text: 'Responses' }),
      tabs('Responses', ep.responses.map((r) => ({
        label: String(r.status),
        cls: statusClass(r.status),
        render: () => el('div', {}, [el('p', { class: 'resp-desc', text: r.desc }), r.text ? codeBlock(r.text, 'text/plain') : codeBlock(json(r.example))]),
      }))),
    );
    for (const t of ep.tables || []) ref.append(el('h3', { text: t.title }), table(t.columns, t.rows));

    // --- Right: Try it ---
    const tryIt = el('aside', { class: 'try-it', 'aria-label': 'Try it' });
    const authSelect = el('select', { id: 'try-auth' });
    const sessionInfo = {};
    authSelect.append(el('option', { value: 'none', text: 'No auth' }));
    for (const [mode, s] of Object.entries(SESSIONS)) {
      const session = readSession(s.key);
      sessionInfo[mode] = session;
      authSelect.append(el('option', { value: mode, disabled: !session, text: session ? `${s.label} (${session.sub})` : `${s.label} (sign in on the Console)` }));
    }
    authSelect.append(el('option', { value: 'paste', text: ep.auth.kind === 'metrics' ? 'Paste METRICS_TOKEN' : 'Paste a token' }));
    const preferred = ep.auth.kind === 'bearer' ? (ep.auth.scope === 'chat' ? (sessionInfo.user ? 'user' : sessionInfo.admin ? 'admin' : 'paste') : sessionInfo.admin ? 'admin' : 'paste') : ep.auth.kind === 'metrics' ? 'paste' : 'none';
    authSelect.value = preferred;
    state.authMode = preferred;

    const pasteInput = el('input', { type: 'password', id: 'try-token', placeholder: 'Token (kept in this page only)', autocomplete: 'off', spellcheck: 'false' });
    const pasteRow = el('div', { class: 'field', hidden: state.authMode !== 'paste' }, [el('label', { for: 'try-token', text: 'Token' }), pasteInput]);

    const fields = [el('div', { class: 'field' }, [el('label', { for: 'try-auth', text: 'Authorization' }), authSelect]), pasteRow];

    if (ep.query) {
      for (const q of ep.query) {
        const id = `q-${q.name}`;
        let input;
        if (q.options) {
          input = el('select', { id }, [el('option', { value: '', text: 'Any' }), ...q.options.map((o) => el('option', { value: o, text: o }))]);
        } else {
          input = el('input', { id, type: 'text', placeholder: q.example ?? '', autocomplete: 'off' });
        }
        state.query[q.name] = '';
        input.addEventListener('input', () => {
          state.query[q.name] = input.value.trim();
          refreshSamples();
        });
        fields.push(el('div', { class: 'field inline' }, [el('label', { for: id, text: q.name }), input]));
      }
    }

    let bodyArea = null;
    if (ep.body) {
      bodyArea = el('textarea', { id: 'try-body', rows: '6', spellcheck: 'false' });
      bodyArea.value = state.bodyText;
      bodyArea.addEventListener('input', () => {
        state.bodyText = bodyArea.value;
        refreshSamples();
      });
      fields.push(el('div', { class: 'field' }, [el('label', { for: 'try-body', text: 'Body (JSON)' }), bodyArea]));
    }

    authSelect.addEventListener('change', () => {
      state.authMode = authSelect.value;
      pasteRow.hidden = state.authMode !== 'paste';
      refreshSamples();
    });

    const sendBtn = el('button', { type: 'button', class: 'send', text: 'Send request' });
    const result = el('div', { class: 'try-result', 'aria-live': 'polite' });
    const samplesBox = el('div', { class: 'try-samples' });

    function refreshSamples() {
      samplesBox.replaceChildren(el('h4', { text: 'Code' }), tabs('Code samples', samples(ep, state)));
    }

    sendBtn.addEventListener('click', async () => {
      const headers = {};
      if (state.authMode === 'paste') {
        const t = pasteInput.value.trim();
        if (!t) return showError('Paste a token first, or pick a session.');
        headers.authorization = `Bearer ${t}`;
      } else if (state.authMode !== 'none') {
        const s = readSession(SESSIONS[state.authMode].key);
        if (!s) return showError('That session has ended. Sign in again on the Console.');
        headers.authorization = `Bearer ${s.token}`;
      }
      let body;
      if (ep.body) {
        try {
          body = JSON.stringify(JSON.parse(bodyArea.value));
        } catch {
          return showError('The body isn’t valid JSON.');
        }
        headers['content-type'] = 'application/json';
      }
      sendBtn.disabled = true;
      sendBtn.textContent = 'Sending…';
      result.replaceChildren(el('p', { class: 'muted', text: ep.path === '/chat' ? 'Waiting for the agent…' : 'Sending…' }));
      const started = performance.now();
      try {
        // Fixed path on this origin only.
        const res = await fetch(ep.path + queryString(state), { method: ep.method, headers, body, credentials: 'omit', cache: 'no-store' });
        const ms = Math.round(performance.now() - started);
        const text = await res.text();
        let pretty = text;
        try {
          pretty = json(JSON.parse(text));
        } catch {
          /* not JSON: show as text */
        }
        const headerLines = [];
        res.headers.forEach((v, k) => headerLines.push(`${k}: ${v}`));
        result.replaceChildren(
          el('div', { class: 'res-line' }, [
            el('span', { class: `status-pill ${statusClass(res.status)}`, text: `${res.status} ${res.statusText}`.trim() }),
            el('span', { class: 'muted', text: `${ms} ms` }),
            el('span', { class: 'muted', text: `${new Blob([text]).size.toLocaleString()} bytes` }),
          ]),
          tabs('Response', [
            { label: 'Body', render: () => codeBlock(pretty, res.headers.get('content-type')?.split(';')[0] || 'text') },
            { label: `Headers (${headerLines.length})`, render: () => codeBlock(headerLines.sort().join('\n'), 'headers') },
          ]),
        );
      } catch {
        showError('Couldn’t reach the server.');
      } finally {
        sendBtn.disabled = false;
        sendBtn.textContent = 'Send request';
      }
    });

    function showError(msg) {
      result.replaceChildren(el('p', { class: 'try-error', role: 'alert', text: msg }));
    }

    appendAll(
      tryIt,
      el('h3', { text: 'Try it' }),
      el('p', { class: 'muted small', text: `Sends a real request to ${location.host}.${ep.rateLimit ? ' It counts toward your rate limit.' : ''}` }),
      ep.note ? el('p', { class: 'muted small', text: ep.note }) : null,
      ...fields,
      sendBtn,
      result,
      samplesBox,
    );
    refreshSamples();

    view.replaceChildren(head, el('div', { class: 'ep-body' }, [ref, tryIt]));
  }

  // ---------------------------------------------------------------------------
  // Navigation and routing
  // ---------------------------------------------------------------------------
  function buildEndpointNav() {
    const nav = $('#endpoint-nav');
    const index = $('#endpoint-index');
    for (const g of GROUPS) {
      const eps = ENDPOINTS.filter((e) => e.group === g);
      nav.append(
        el('h2', { text: g }),
        el('ul', {}, eps.map((e) => el('li', {}, el('a', { href: `#api/${e.id}`, 'data-page-link': e.id, class: 'ep-link' }, [
          el('span', { class: `method-badge small m-${e.method.toLowerCase()}`, text: e.method }),
          el('span', { class: 'ep-link-path', text: e.path }),
        ])))),
      );
    }
    index.append(table(['Endpoint', 'Purpose', 'Auth'], ENDPOINTS.map((e) => [`${e.method} ${e.path}`, e.title, authText(e.auth)])));
    // Make the index rows clickable through their first cell.
    index.querySelectorAll('tbody tr').forEach((tr, i) => {
      const code = tr.querySelector('code');
      const a = el('a', { href: `#api/${ENDPOINTS[i].id}` });
      code.replaceWith(a);
      a.append(code);
    });
  }

  // Old deep links (#post-chat, #api-auth, …) keep working.
  const LEGACY = {
    'api-reference': 'api', 'api-overview': 'api/overview', 'api-auth': 'api/authentication', 'api-errors': 'api/errors',
    'rate-limits': 'api/rate-limits', 'ops-endpoints': 'api/get-healthz',
    'post-auth-login': 'api/post-auth-login', 'get-auth-config': 'api/get-auth-config', 'post-chat': 'api/post-chat', 'get-admin-audit': 'api/get-admin-audit', 'get-checkpoints': 'api/get-checkpoints',
  };

  function showTab(tab) {
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.dataset.tab === tab));
    document.querySelectorAll('[data-tab-link]').forEach((a) => {
      if (a.dataset.tabLink === tab) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
  }

  function showApiPage(page) {
    const ep = ENDPOINTS.find((e) => e.id === page);
    const target = ep ? 'endpoint' : ['overview', 'authentication', 'errors', 'rate-limits'].includes(page) ? page : 'overview';
    document.querySelectorAll('.api-page').forEach((p) => (p.hidden = p.dataset.page !== target));
    if (ep) renderEndpoint(ep);
    document.querySelectorAll('[data-page-link]').forEach((a) => {
      if (a.dataset.pageLink === (ep ? ep.id : target)) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    document.title = `${ep ? `${ep.method} ${ep.path}` : 'API reference'}: Agent gateway docs`;
  }

  function route() {
    let hash = decodeURIComponent(location.hash.slice(1));
    if (LEGACY[hash]) {
      hash = LEGACY[hash];
      history.replaceState(null, '', `#${hash}`);
    }
    if (hash === 'api' || hash.startsWith('api/')) {
      showTab('api');
      showApiPage(hash.split('/')[1] || 'overview');
      window.scrollTo(0, 0);
      return;
    }
    const target = hash ? document.getElementById(hash) : null;
    const panel = target?.closest('.tab-panel');
    showTab(panel ? panel.dataset.tab : 'user-guide');
    document.title = 'Docs: Agent gateway';
    if (target && !target.classList.contains('tab-panel')) target.scrollIntoView();
    else window.scrollTo(0, 0);
  }

  document.addEventListener('DOMContentLoaded', () => {
    buildEndpointNav();
    route();
    window.addEventListener('hashchange', route);
  });
})();
