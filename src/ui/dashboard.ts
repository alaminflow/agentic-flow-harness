export function renderDashboardHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>AFH — AlaminFlow Engineering Harness</title>
  <style>
    :root {
      --bg: #0d1117;
      --surface: #161b22;
      --border: #30363d;
      --text: #e6edf3;
      --muted: #8b949e;
      --accent: #58a6ff;
      --ok: #3fb950;
      --warn: #d29922;
      --err: #f85149;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
      background: var(--bg); color: var(--text); line-height: 1.5;
    }
    header {
      padding: 16px 24px; border-bottom: 1px solid var(--border);
      display: flex; align-items: center; justify-content: space-between;
      background: var(--surface);
    }
    header h1 { margin: 0; font-size: 18px; letter-spacing: -0.01em; }
    button {
      background: var(--surface); color: var(--text); border: 1px solid var(--border);
      padding: 6px 12px; border-radius: 6px; cursor: pointer; font-size: 13px;
    }
    button:hover { border-color: var(--accent); }
    button.primary { background: #1f6feb; border-color: #1f6feb; color: #fff; }
    button.ok { border-color: var(--ok); color: var(--ok); }
    button.err { border-color: var(--err); color: var(--err); }
    main { max-width: 1200px; margin: 0 auto; padding: 20px 24px; display: grid; gap: 20px; }
    .metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; }
    .card {
      background: var(--surface); border: 1px solid var(--border);
      border-radius: 8px; padding: 14px 16px;
    }
    .metric-val { font-size: 24px; font-weight: 700; margin-top: 4px; }
    .metric-lbl { font-size: 12px; color: var(--muted); text-transform: uppercase; }
    h2 { margin: 0 0 12px; font-size: 15px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); }
    th { color: var(--muted); font-weight: 600; }
    .badge {
      display: inline-block; padding: 2px 8px; border-radius: 12px; font-size: 11px;
      border: 1px solid var(--border); background: rgba(255,255,255,0.03);
    }
    .badge.completed, .badge.approved, .badge.passed { color: var(--ok); border-color: var(--ok); }
    .badge.failed, .badge.denied { color: var(--err); border-color: var(--err); }
    .badge.pending, .badge.running, .badge.verifying { color: var(--warn); border-color: var(--warn); }
    pre {
      background: #010409; border: 1px solid var(--border); padding: 12px;
      border-radius: 6px; overflow: auto; font-size: 12px; max-height: 360px;
    }
    .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
    @media (max-width: 820px) { .grid-2 { grid-template-columns: 1fr; } }
  </style>
</head>
<body>
  <header>
    <h1>AlaminFlow Engineering Harness (AFH)</h1>
    <div>
      <button class="primary" onclick="refreshAll()">Refresh</button>
    </div>
  </header>
  <main>
    <section class="metrics" id="metrics"></section>

    <div class="grid-2">
      <section class="card">
        <h2>Projects</h2>
        <div id="projects"></div>
      </section>
      <section class="card">
        <h2>Pending Approvals</h2>
        <div id="approvals"></div>
      </section>
    </div>

    <section class="card">
      <h2>Recent Tasks</h2>
      <div id="tasks"></div>
    </section>

    <section class="card">
      <h2>Recent Runs (Click to inspect)</h2>
      <div id="runs"></div>
      <div id="run-detail" style="margin-top:16px; display:none;">
        <h2>Run Inspector</h2>
        <h3>Live Output</h3>
        <pre id="run-terminal" style="background:#0a0e14;color:#d6e2f0;max-height:260px;overflow:auto;"></pre>
        <pre id="run-detail-json"></pre>
      </div>
    </section>
  </main>

  <script>
    async function api(path, opts) {
      const res = await fetch(path, opts);
      return res.json();
    }
    function esc(s) {
      return String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
    }
    async function decide(id, decision) {
      await api('/api/approvals/' + id + '/decide', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision })
      });
      refreshAll();
    }
    let activeEventSource = null;
    async function inspectRun(id) {
      if (activeEventSource) {
        activeEventSource.close();
        activeEventSource = null;
      }
      const data = await api('/api/runs/' + id);
      document.getElementById('run-detail').style.display = 'block';
      document.getElementById('run-detail-json').textContent = JSON.stringify(data, null, 2);
      const term = document.getElementById('run-terminal');
      const seenEventIds = new Set((data.events || []).map(e => e.id));
      term.textContent = (data.events || [])
        .filter(e => e.event_type === 'run.output')
        .map(e => { try { return JSON.parse(e.payload_json).chunk || ''; } catch { return ''; } })
        .join('');
      if (typeof EventSource !== 'undefined') {
        activeEventSource = new EventSource('/api/runs/' + id + '/stream');
        activeEventSource.onmessage = (msg) => {
          try {
            const ev = JSON.parse(msg.data);
            if (seenEventIds.has(ev.id)) return;
            seenEventIds.add(ev.id);
            if (ev.event_type === 'run.output') {
              const p = JSON.parse(ev.payload_json);
              if (p.chunk) {
                term.textContent += p.chunk;
                term.scrollTop = term.scrollHeight;
              }
            }
          } catch {}
        };
        activeEventSource.addEventListener('done', () => {
          if (activeEventSource) { activeEventSource.close(); activeEventSource = null; }
        });
      }
    }
    async function refreshAll() {
      const [status, projects, tasks, runs, approvals] = await Promise.all([
        api('/api/status'),
        api('/api/projects'),
        api('/api/tasks'),
        api('/api/runs'),
        api('/api/approvals')
      ]);

      const passPct = Math.round((status.verificationPassRate ?? 1) * 100) + '%';
      document.getElementById('metrics').innerHTML = [
        ['Tasks', status.totalTasks],
        ['Completed', status.completedTasks],
        ['Failed', status.failedTasks],
        ['Runs', status.totalRuns],
        ['Tool Calls', status.toolCallCount],
        ['Verify Pass', passPct],
        ['Tokens (In/Out)', (status.totalInputTokens ?? 0) + ' / ' + (status.totalOutputTokens ?? 0)],
        ['Cost (USD)', '$' + Number(status.totalCostUsd ?? 0).toFixed(4)]
      ].map(([l, v]) => '<div class="card"><div class="metric-lbl">' + esc(l) + '</div><div class="metric-val">' + esc(v) + '</div></div>').join('');

      document.getElementById('projects').innerHTML = projects.length === 0
        ? '<p style="color:var(--muted)">No projects yet. Run <code>afh init</code> inside a repo.</p>'
        : '<table><tr><th>Name</th><th>Path</th></tr>' + projects.map(p => '<tr><td>' + esc(p.name) + '</td><td><code>' + esc(p.root_path) + '</code></td></tr>').join('') + '</table>';

      const pending = approvals.filter(a => a.status === 'pending');
      document.getElementById('approvals').innerHTML = pending.length === 0
        ? '<p style="color:var(--muted)">No pending approvals.</p>'
        : '<table><tr><th>Action</th><th>Decision</th></tr>' + pending.map(a =>
            '<tr><td>' + esc(a.action_summary) + '</td><td>' +
            '<button class="ok" onclick="decide(\\'' + esc(a.id) + '\\', \\'approved\\')">Approve</button> ' +
            '<button class="err" onclick="decide(\\'' + esc(a.id) + '\\', \\'denied\\')">Deny</button></td></tr>'
          ).join('') + '</table>';

      document.getElementById('tasks').innerHTML = tasks.length === 0
        ? '<p style="color:var(--muted)">No tasks yet.</p>'
        : '<table><tr><th>ID</th><th>Title</th><th>Type</th><th>Status</th></tr>' + tasks.slice(0, 20).map(t =>
            '<tr><td><code>' + esc(t.id.slice(0,8)) + '</code></td><td>' + esc(t.title) + '</td><td>' + esc(t.type) + '</td><td><span class="badge ' + esc(t.status) + '">' + esc(t.status) + '</span></td></tr>'
          ).join('') + '</table>';

      document.getElementById('runs').innerHTML = runs.length === 0
        ? '<p style="color:var(--muted)">No runs yet.</p>'
        : '<table><tr><th>Run ID</th><th>Adapter</th><th>Attempt</th><th>Status</th><th>Inspect</th></tr>' + runs.slice(0, 20).map(r =>
            '<tr><td><code>' + esc(r.id.slice(0,8)) + '</code></td><td>' + esc(r.adapter_name || '-') + '</td><td>' + esc(r.attempt) + '</td><td><span class="badge ' + esc(r.status) + '">' + esc(r.status) + '</span></td><td><button onclick="inspectRun(\\'' + esc(r.id) + '\\')">View</button></td></tr>'
          ).join('') + '</table>';
    }
    refreshAll();
  </script>
</body>
</html>`;
}
