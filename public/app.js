// Agent gateway console.
// Security notes:
//  - Model replies and tool inputs can contain attacker-controlled text (fetched pages, files),
//    so everything is rendered with textContent. No HTML injection sinks anywhere.
//  - Passwords are sent once to /auth/login and never stored. The resulting short-lived token
//    lives in sessionStorage (this tab only) and is sent only to this origin.
//  - JWT payloads are decoded here for display only. The server verifies every request.
'use strict';
/* global AgentMarkdown */

const ROLES = {
  user: { label: 'User', storageKey: 'agw.token.user' },
  admin: { label: 'Admin', storageKey: 'agw.token.admin' },
};
const READ_FILE_SCOPE = 'tools:read_file';
const AUDIT_SCOPE = 'audit:read';

const $ = (sel) => document.querySelector(sel);
const el = (tag, props = {}, children = []) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'text') node.textContent = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else node.setAttribute(k, v);
  }
  for (const child of children) node.append(child);
  return node;
};

const state = { role: 'user', busy: false, loginEnabled: null, tab: 'checkpoint', auditBefore: null, modelName: 'Agent' };

// ---------- Session storage ----------
const sessions = {
  get(role) {
    try { return sessionStorage.getItem(ROLES[role].storageKey) || ''; } catch { return ''; }
  },
  set(role, token) {
    try {
      if (token) sessionStorage.setItem(ROLES[role].storageKey, token);
      else sessionStorage.removeItem(ROLES[role].storageKey);
    } catch { /* storage unavailable: session just won't survive a reload */ }
  },
};

function decodeJwt(token) {
  const parts = (token || '').trim().split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
    return {
      sub: String(payload.sub ?? ''),
      scopes: String(payload.scope ?? '').split(' ').filter(Boolean),
      exp: typeof payload.exp === 'number' ? payload.exp : null,
    };
  } catch {
    return null;
  }
}

/** Returns the current session for a role, dropping it if it has expired. */
function session(role) {
  const token = sessions.get(role);
  const info = decodeJwt(token);
  if (!info) return null;
  if (info.exp !== null && info.exp * 1000 <= Date.now()) {
    sessions.set(role, '');
    return null;
  }
  return { token, ...info };
}

/** The Admin view needs an admin account and the User view a regular one, so the demo stays unambiguous. */
function roleMismatch(role, info) {
  const isAdmin = info.scopes.includes(READ_FILE_SCOPE);
  if (role === 'admin' && !isAdmin) return `${info.sub} isn’t an admin account. Sign in with an admin account to use the Admin view.`;
  if (role === 'user' && isAdmin) return `${info.sub} is an admin account. Switch to the Admin view to use it.`;
  return null;
}

// ---------- Header and permissions ----------
function renderSession() {
  for (const role of Object.keys(ROLES)) {
    const s = session(role);
    $(`[data-sub-for="${role}"]`).textContent = s ? `Signed in as ${s.sub}` : 'Signed out';
  }
  const current = session(state.role);
  $('#session-button').textContent = current ? 'Sign out' : 'Sign in';
  const canAudit = Boolean(current?.scopes.includes(AUDIT_SCOPE));
  $('#tab-audit').hidden = !canAudit;
  if (!canAudit && state.tab === 'audit') showTab('checkpoint');

  const box = $('#permissions');
  box.replaceChildren();
  if (!current) {
    box.append(`Signed out of the ${ROLES[state.role].label} view. `, el('button', { type: 'button', class: 'ghost small', id: 'perm-signin', text: 'Sign in' }));
    $('#perm-signin').addEventListener('click', openSignin);
    return;
  }
  const canRead = current.scopes.includes(READ_FILE_SCOPE);
  const until = current.exp ? ` Session ends at ${new Date(current.exp * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.` : '';
  box.append(
    'Signed in as ',
    el('strong', { text: current.sub }),
    canRead ? '. Can fetch web pages and read sandbox files.' : '. Can fetch web pages. Reading files is not allowed for this account.',
    until,
  );
}

function setRole(role) {
  state.role = role;
  document.body.dataset.role = role;
  for (const btn of document.querySelectorAll('.role')) {
    btn.setAttribute('aria-checked', String(btn.dataset.role === role));
  }
  renderSession();
}

// ---------- Sign in / out ----------
function openSignin() {
  const label = ROLES[state.role].label;
  $('#signin-title').textContent = `Sign in to the ${label} view`;
  $('#signin-hint').textContent =
    state.loginEnabled === false
      ? 'Login isn’t set up on this server. Run npm run users in the project folder and restart, or use a token below.'
      : state.role === 'admin'
        ? 'Use an admin account. Admins can also read files from the sandbox.'
        : 'Use a regular user account.';
  $('#signin-error').textContent = '';
  $('#password').value = '';
  $('#token-input').value = '';
  $('#username').removeAttribute('aria-invalid');
  $('#password').removeAttribute('aria-invalid');
  $('#token-fallback').open = state.loginEnabled === false;
  $('#signin').showModal();
  (state.loginEnabled === false ? $('#token-input') : $('#username')).focus();
}

function acceptToken(token) {
  const info = decodeJwt(token);
  if (!info) return 'That doesn’t look like a token. Paste the full line from npm run tokens.';
  if (info.exp !== null && info.exp * 1000 <= Date.now()) return 'That token has expired. Mint a new one with npm run tokens.';
  const mismatch = roleMismatch(state.role, info);
  if (mismatch) return mismatch;
  // One role per browser: signing in as admin ends any regular user session.
  if (state.role === 'admin' && session('user')) sessions.set('user', '');
  sessions.set(state.role, token);
  $('#signin').close();
  renderSession();
  loadCheckpoints();
  return null;
}

async function signIn() {
  const username = $('#username').value.trim();
  const password = $('#password').value;
  const error = $('#signin-error');
  $('#username').setAttribute('aria-invalid', String(!username));
  $('#password').setAttribute('aria-invalid', String(!password));
  if (!username || !password) {
    error.textContent = 'Enter your username and password.';
    return;
  }

  const button = $('#signin-submit');
  button.disabled = true;
  button.textContent = 'Signing in…';
  error.textContent = '';
  try {
    const res = await fetch('/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
      credentials: 'omit',
      cache: 'no-store',
    });
    const body = await res.json().catch(() => null);
    if (res.status === 404) {
      state.loginEnabled = false;
      error.textContent = 'Login isn’t set up on this server. Run npm run users and restart, or use a token.';
      $('#token-fallback').open = true;
    } else if (res.status === 401) {
      error.textContent = 'Wrong username or password.';
      $('#password').value = '';
      $('#password').focus();
    } else if (res.status === 429) {
      error.textContent = body?.error?.message ?? 'Too many sign-in attempts. Wait a few minutes and try again.';
    } else if (!res.ok || !body?.token) {
      error.textContent = `Sign-in failed (HTTP ${res.status}).`;
    } else {
      const problem = acceptToken(body.token);
      if (problem) error.textContent = problem;
    }
  } catch {
    error.textContent = 'Couldn’t reach the server. Check that it’s running.';
  } finally {
    $('#password').value = '';
    button.disabled = false;
    button.textContent = 'Sign in';
  }
}

function signOut() {
  sessions.set(state.role, '');
  renderSession();
}

// ---------- Conversation ----------
function who(role) {
  const s = session(role);
  return `${ROLES[role].label}${s ? `: ${s.sub}` : ''}`;
}

// ---------- Markdown rendering (tree from markdown.js -> DOM, text only) ----------
function hostOf(href) {
  try {
    return new URL(href).hostname;
  } catch {
    return '';
  }
}

function renderInline(nodes, parent) {
  for (const n of nodes) {
    switch (n.type) {
      case 'text': {
        const parts = n.text.split('\n');
        parts.forEach((part, idx) => {
          if (idx > 0) parent.append(el('br'));
          if (part) parent.append(part);
        });
        break;
      }
      case 'code':
        parent.append(el('code', { text: n.text }));
        break;
      case 'strong':
        renderInline(n.children, parent.appendChild(el('strong')));
        break;
      case 'em':
        renderInline(n.children, parent.appendChild(el('em')));
        break;
      case 'del':
        renderInline(n.children, parent.appendChild(el('del')));
        break;
      case 'link': {
        // Re-checked here, not only in the parser: only http(s) and mailto become links.
        if (!AgentMarkdown.SAFE_URL.test(n.href)) {
          renderInline(n.children, parent);
          break;
        }
        const a = el('a', { href: n.href, target: '_blank', rel: 'noopener noreferrer nofollow', title: n.href });
        renderInline(n.children, a);
        parent.append(a);
        // Show where a link really goes when its text says something else.
        const host = hostOf(n.href);
        const label = a.textContent;
        if (host && !label.includes(host)) parent.append(el('span', { class: 'link-host', text: ` (${host})` }));
        break;
      }
      case 'image':
        // Never fetch model-supplied image URLs: they can leak data to whoever hosts them.
        parent.append(el('span', { class: 'image-blocked', title: 'Images in replies are not loaded', text: `[image: ${n.alt || 'untitled'}]` }));
        break;
    }
  }
}

function copyButton(getText) {
  const btn = el('button', { type: 'button', class: 'copy', text: 'Copy' });
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(getText());
      btn.textContent = 'Copied';
    } catch {
      btn.textContent = 'Copy failed';
    }
    setTimeout(() => (btn.textContent = 'Copy'), 1500);
  });
  return btn;
}

function renderBlocks(blocks, parent) {
  for (const b of blocks) {
    switch (b.type) {
      case 'paragraph':
        renderInline(b.children, parent.appendChild(el('p')));
        break;
      case 'heading': {
        const tag = b.level <= 2 ? 'h4' : b.level === 3 ? 'h5' : 'h6';
        renderInline(b.children, parent.appendChild(el(tag)));
        break;
      }
      case 'code': {
        const code = el('code', { text: b.text });
        const head = el('div', { class: 'code-head' }, [el('span', { text: b.lang || 'text' }), copyButton(() => b.text)]);
        parent.append(el('div', { class: 'code-block' }, [head, el('pre', {}, [code])]));
        break;
      }
      case 'quote':
        renderBlocks(b.children, parent.appendChild(el('blockquote')));
        break;
      case 'hr':
        parent.append(el('hr'));
        break;
      case 'list': {
        const list = el(b.ordered ? 'ol' : 'ul', b.ordered && b.start !== 1 ? { start: String(b.start) } : {});
        for (const item of b.items) {
          const li = el('li');
          // Tight list item: render a lone paragraph inline.
          if (item.length === 1 && item[0].type === 'paragraph') renderInline(item[0].children, li);
          else renderBlocks(item, li);
          list.append(li);
        }
        parent.append(list);
        break;
      }
      case 'table': {
        const cell = (tag, content, align) => {
          const c = el(tag, align === 'center' || align === 'right' ? { class: `align-${align}` } : {});
          renderInline(content, c);
          return c;
        };
        const thead = el('thead', {}, [el('tr', {}, b.header.map((h, i) => cell('th', h, b.align[i])))]);
        const tbody = el('tbody', {}, b.rows.map((r) => el('tr', {}, r.map((c, i) => cell('td', c, b.align[i])))));
        parent.append(el('div', { class: 'table-wrap' }, [el('table', {}, [thead, tbody])]));
        break;
      }
    }
  }
}

function markdownBody(text) {
  const body = el('div', { class: 'msg-body md' });
  renderBlocks(AgentMarkdown.parse(text), body);
  return body;
}

function toolChips(toolCalls) {
  if (!toolCalls?.length) return null;
  return el('ul', { class: 'tool-chips', 'aria-label': 'Tools used' }, toolCalls.map((c) =>
    el('li', { class: 'tool-chip', dataset: { status: c.status }, title: c.reason ? c.reason.replace(/^Tool call denied: /, '') : '' }, [
      el('span', { class: 'chip-dot', 'aria-hidden': 'true' }),
      `${c.name} `,
      el('span', { class: 'chip-status', text: (STAMP_TEXT[c.status] ?? c.status).toLowerCase() }),
    ])));
}

function addMessage({ from, role, text, kind, markdown = false, toolCalls, model }) {
  $('#messages-empty')?.remove();
  const meta = from === 'person' ? who(role) : model || state.modelName;
  const children = [el('div', { class: 'msg-meta', text: meta })];
  children.push(markdown ? markdownBody(text) : el('div', { class: 'msg-body', text }));
  const chips = toolChips(toolCalls);
  if (chips) children.push(chips);
  const item = el('li', { class: `msg from-${from}${kind ? ` ${kind}` : ''}`, dataset: { role } }, children);
  $('#messages').append(item);
  item.scrollIntoView({ block: 'end', behavior: 'smooth' });
  return item;
}

// ---------- Checkpoint ledger ----------
const STAMP_TEXT = { ok: 'Allowed', denied: 'Denied', error: 'Failed' };

function addLedgerEntry({ role, requestId, toolCalls, stopReason, time: when = new Date() }) {
  $('#entries-empty')?.remove();
  const time = when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const head = el('div', { class: 'entry-head', dataset: { role }, title: `Request ID ${requestId}` }, [
    el('strong', { text: who(role) }),
    ` at ${time}`,
    stopReason && stopReason !== 'completed' ? `, stopped: ${stopReason.replace(/_/g, ' ')}` : '',
  ]);

  const body = toolCalls.length === 0
    ? el('p', { class: 'no-calls', text: 'No tools used.' })
    : el('ol', { class: 'calls' }, toolCalls.map((call) => {
      const children = [
        el('span', { class: 'call-tool', text: call.name }),
        el('span', { class: 'stamp', dataset: { status: call.status }, text: STAMP_TEXT[call.status] ?? call.status }),
        el('code', { class: 'call-input', text: JSON.stringify(call.input) }),
      ];
      if (call.reason) children.push(el('span', { class: 'call-reason', text: call.reason.replace(/^Tool call denied: /, '') }));
      return el('li', { class: 'call', dataset: { status: call.status } }, children);
    }));
  $('#entries').prepend(el('li', { class: 'entry' }, [head, body]));
}

// Rebuilds the ledger from the database so it survives reloads and restarts.
async function loadCheckpoints() {
  const current = session(state.role);
  if (!current) return;
  try {
    const res = await fetch('/checkpoints?limit=100', { headers: { authorization: `Bearer ${current.token}` }, credentials: 'omit', cache: 'no-store' });
    if (!res.ok) return;
    const { events } = await res.json();
    const groups = new Map();
    for (const e of [...events].reverse()) {
      if (!groups.has(e.requestId)) groups.set(e.requestId, []);
      groups.get(e.requestId).push(e);
    }
    if (groups.size === 0) return;
    $('#entries').replaceChildren();
    for (const [requestId, list] of groups) {
      addLedgerEntry({
        role: state.role,
        requestId,
        time: new Date(list[0].at),
        toolCalls: list.map((e) => ({ name: e.tool, status: e.status, input: e.target ?? '', reason: e.reasonCode ? e.reasonCode.replace(/_/g, ' ') : '' })),
      });
    }
  } catch { /* ledger stays as it is */ }
}

// ---------- Activity tabs ----------
function showTab(tab) {
  state.tab = tab;
  for (const name of ['checkpoint', 'audit']) {
    $(`#tab-${name}`).setAttribute('aria-selected', String(name === tab));
    $(`#panel-${name}`).hidden = name !== tab;
  }
  if (tab === 'audit') loadAudit(true);
}

// ---------- Audit log (admins) ----------
const EVENT_TEXT = { login_succeeded: 'signed in', login_failed: 'failed to sign in', tool_call: 'called' };

function auditRow(e) {
  const what = e.type === 'tool_call' ? `${e.actor} called ${e.tool}` : `${e.actor} ${EVENT_TEXT[e.type] ?? e.type}`;
  const children = [el('span', { class: 'audit-what', text: what })];
  if (e.status) {
    children.push(el('span', { class: 'badge', dataset: { status: e.status }, text: STAMP_TEXT[e.status] ?? e.status }));
  } else if (e.type === 'login_failed') {
    children.push(el('span', { class: 'badge', dataset: { status: 'denied' }, text: 'Failed' }));
  }
  const reason = e.reasonCode ? `, ${e.reasonCode.replace(/_/g, ' ')}` : '';
  children.push(el('span', { class: 'audit-when', text: `${new Date(e.at).toLocaleString()}${reason}` }));
  if (e.target) children.push(el('code', { class: 'audit-target', text: e.target }));
  return el('li', { class: 'audit-row', title: `Request ID ${e.requestId}` }, children);
}

async function loadAudit(reset) {
  const current = session(state.role);
  const note = $('#audit-note');
  if (!current?.scopes.includes(AUDIT_SCOPE)) return;
  if (reset) {
    state.auditBefore = null;
    $('#audit-list').replaceChildren();
  }
  const params = new URLSearchParams({ limit: '25' });
  if ($('#audit-status').value) params.set('status', $('#audit-status').value);
  if ($('#audit-type').value) params.set('type', $('#audit-type').value);
  if (state.auditBefore) params.set('before', state.auditBefore);
  note.textContent = 'Loading…';
  try {
    const res = await fetch(`/admin/audit?${params}`, { headers: { authorization: `Bearer ${current.token}` }, cache: 'no-store', credentials: 'omit' });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      note.textContent = res.status === 401 ? 'Your session has ended. Sign in again.' : body?.error?.message ?? `Couldn’t load the audit log (HTTP ${res.status}).`;
      return;
    }
    for (const e of body.events) $('#audit-list').append(auditRow(e));
    state.auditBefore = body.nextBefore;
    $('#audit-more').hidden = !body.nextBefore;
    const count = $('#audit-list').children.length;
    const where = body.store === 'postgres' ? 'Stored in Postgres.' : 'Stored in memory: lost when the server restarts.';
    note.textContent = count === 0 ? `No matching events yet. ${where}` : `${count} event${count === 1 ? '' : 's'} shown. ${where}`;
  } catch {
    note.textContent = 'Couldn’t reach the server.';
  }
}

// ---------- Chat API ----------
function explainError(status, body, role) {
  const label = ROLES[role].label;
  const message = body?.error?.message;
  switch (status) {
    case 401: return `Your ${label} session has ended. Sign in again to continue.`;
    case 403: return `This ${label} account isn’t allowed to chat.`;
    case 429: return `${message ?? 'Rate limit reached.'} The limit is per account, so the other view still works.`;
    case 400: return `The server couldn’t accept that message: ${message ?? 'invalid request'}.`;
    case 502: return 'The model provider returned an error. Check the Bedrock key, region and model ID in .env.';
    case 504: return 'The agent took too long and the request was stopped.';
    default: return message ? `Error ${status}: ${message}` : `Unexpected error (HTTP ${status}).`;
  }
}

async function send(text) {
  if (state.busy) return;
  const role = state.role;
  const current = session(role);
  if (!current) {
    renderSession();
    openSignin();
    return;
  }

  state.busy = true;
  $('#send').disabled = true;
  addMessage({ from: 'person', role, text });
  const pending = addMessage({ from: 'agent', role, text: 'Thinking', kind: 'pending' });

  try {
    const res = await fetch('/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${current.token}` },
      body: JSON.stringify({ message: text }),
      credentials: 'omit',
      cache: 'no-store',
    });
    const body = await res.json().catch(() => null);
    pending.remove();
    if (!res.ok) {
      addMessage({ from: 'agent', role, text: explainError(res.status, body, role), kind: 'problem' });
      if (res.status === 401) {
        sessions.set(role, '');
        renderSession();
      }
      return;
    }
    if (body.model?.displayName) state.modelName = body.model.displayName;
    addMessage({ from: 'agent', role, text: body.reply || '_No reply._', markdown: true, toolCalls: body.toolCalls, model: body.model?.displayName });
    addLedgerEntry({ role, requestId: body.requestId, toolCalls: body.toolCalls ?? [], stopReason: body.stopReason });
    if (state.tab === 'audit') loadAudit(true);
  } catch {
    pending.remove();
    addMessage({ from: 'agent', role, text: 'Couldn’t reach the server. Check that it’s running on this address.', kind: 'problem' });
  } finally {
    state.busy = false;
    $('#send').disabled = false;
  }
}

async function checkServer() {
  const status = $('#status');
  try {
    const [ready, auth] = await Promise.all([
      fetch('/readyz', { cache: 'no-store' }),
      fetch('/auth/config', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    const body = await ready.json();
    state.loginEnabled = auth ? Boolean(auth.loginEnabled) : null;
    status.dataset.state = ready.ok ? 'up' : 'down';
    if (ready.ok) {
      const model = body.model ?? { provider: body.llm, displayName: body.llm };
      state.modelName = model.displayName;
      const where = model.provider === 'bedrock' ? ' on Bedrock' : '';
      status.textContent = `${model.displayName}${where}`;
      status.title = model.id ? `Model ID: ${model.id}` : '';
      status.dataset.state = model.provider === 'mock' ? 'mock' : 'up';
    } else {
      status.textContent = 'Server not ready';
    }
  } catch {
    status.dataset.state = 'down';
    status.textContent = 'Server offline';
  }
}

// ---------- Wire up ----------
document.addEventListener('DOMContentLoaded', async () => {
  for (const btn of document.querySelectorAll('.role')) {
    btn.addEventListener('click', () => setRole(btn.dataset.role));
  }
  $('.roles').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const next = state.role === 'user' ? 'admin' : 'user';
    setRole(next);
    $(`.role[data-role="${next}"]`).focus();
  });

  $('#composer').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('#input').value.trim();
    if (!text) return;
    $('#input').value = '';
    send(text);
  });
  $('#input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      $('#composer').requestSubmit();
    }
  });
  for (const chip of document.querySelectorAll('.check')) {
    chip.addEventListener('click', () => send(chip.dataset.prompt));
  }
  $('#clear').addEventListener('click', () => {
    $('#messages').replaceChildren(el('li', { class: 'empty', id: 'messages-empty', text: 'Conversation cleared.' }));
    $('#entries').replaceChildren(el('li', { class: 'empty', id: 'entries-empty', text: 'Tool calls will appear here after your next message.' }));
  });

  $('#tab-checkpoint').addEventListener('click', () => showTab('checkpoint'));
  $('#tab-audit').addEventListener('click', () => showTab('audit'));
  $('#audit-refresh').addEventListener('click', () => loadAudit(true));
  $('#audit-status').addEventListener('change', () => loadAudit(true));
  $('#audit-type').addEventListener('change', () => loadAudit(true));
  $('#audit-more').addEventListener('click', () => loadAudit(false));

  $('#session-button').addEventListener('click', () => (session(state.role) ? signOut() : openSignin()));
  $('#signin-form').addEventListener('submit', (e) => {
    e.preventDefault();
    signIn();
  });
  $('#signin-cancel').addEventListener('click', () => $('#signin').close());
  $('#token-use').addEventListener('click', () => {
    const problem = acceptToken($('#token-input').value.trim());
    if (problem) $('#signin-error').textContent = problem;
  });

  setRole('user');
  await checkServer();
  loadCheckpoints();
  if (!session('user') && !session('admin')) openSignin();
});
