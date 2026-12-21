/* Share the current workspace, project or artifact and connect scoped agents. */
((root) => {
  'use strict';
  const sessionInfo = root.ArtifactSession.get();
  const workspaceAPI = '/api/workspaces/' + root.ArtifactSession.workspace;
  async function scopedRequest(path, payload) {
    const response = await fetch(path, payload === undefined ? {} : {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload),
    });
    root.ArtifactSession.observe(response);
    root.ArtifactSession.assertActive();
    const result = await response.json();
    if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : 'The request failed.');
    return result;
  }

  /** Connect an agent to the selected scope using the standard editor menu. */
  function connectAgent({kind, id, title, anchor, mcpUrl, manageHistory, presentation}) {
    if (document.querySelector('.studio-agent[open]')) return;
    const dialog = document.createElement('dialog');
    dialog.className = 'studio-share studio-agent';
    dialog.setAttribute('aria-labelledby', 'studio-agent-title');
    dialog.setAttribute('data-voice-exclude', '');
    dialog.innerHTML = `<header class="studio-share-header"><h2 id="studio-agent-title">Agent connection</h2><button type="button" aria-label="Close agent connection" data-agent-close>${root.SlideIcons.svg('close')}</button></header>
      <p class="studio-invite-note" data-agent-scope></p>
      <form class="studio-invite-form"><label>Agent name<input name="name" required maxlength="80" autofocus></label>
      <button type="submit" class="studio-share-system">Connect agent</button></form>
      <div class="studio-invite-result" hidden>
        <label for="studio-scope-token">Private token</label><div><input id="studio-scope-token" type="password" readonly><button type="button" class="studio-share-system" data-copy-token>Copy token</button></div>
        <p class="studio-invite-note">Set ARTIFACT_STUDIO_AGENT_TOKEN in your agent environment. The token is shown once.</p>
        <label for="studio-scope-codex">Codex</label><div><input id="studio-scope-codex" readonly><button type="button" class="studio-share-system" data-copy-codex>Copy</button></div>
        <label for="studio-scope-claude">Claude Code</label><div><input id="studio-scope-claude" readonly><button type="button" class="studio-share-system" data-copy-claude>Copy</button></div>
      </div>
      <div class="studio-access-list" aria-label="Your connections"></div>
      <p class="studio-share-status" role="status"></p><p class="studio-share-error" role="alert" hidden></p>`;
    dialog.querySelector('[data-agent-scope]').textContent = title;
    const form = dialog.querySelector('form'), output = dialog.querySelector('.studio-invite-result');
    const status = dialog.querySelector('[role="status"]'), error = dialog.querySelector('[role="alert"]');
    const failed = reason => { error.textContent = reason.message; error.hidden = false; };
    const agentsPath = workspaceAPI + '/agents';
    async function loadAgents() {
      const agents = await scopedRequest(agentsPath);
      const list = dialog.querySelector('.studio-access-list');
      const artifactPath = workspaceAPI + '/artifacts/' + encodeURIComponent(id);
      const available = presentation ? new Set((await scopedRequest(artifactPath + '/state'))
        .agents.filter(agent => agent.mine).map(agent => agent.id)) : new Set();
      const exactScope = agent => agent.kind === kind && agent.resource === id;
      const scopedAgents = agents.filter(agent => exactScope(agent) || available.has(agent.id));
      const historyPath = artifactPath + '/agents/';
      const requestSettings = presentation ? await Promise.all(scopedAgents.map(agent => available.has(agent.id) ? scopedRequest(historyPath + encodeURIComponent(agent.id) + '/collaborator-requests') : null)) : [];
      const historySettings = manageHistory ? await Promise.all(scopedAgents.map(agent =>
        scopedRequest(historyPath + encodeURIComponent(agent.id) + '/shared-history')
      )) : [];
      list.replaceChildren(...scopedAgents.map((agent, index) => {
        const row = document.createElement('div'), label = document.createElement('span'), button = document.createElement('button');
        row.className = 'studio-agent-connection';
        label.textContent = agent.name; button.textContent = 'Revoke'; button.type = 'button';
        button.addEventListener('click', async () => {
          button.disabled = true;
          try { await scopedRequest('/api/agents/' + encodeURIComponent(agent.id) + '/revoke', {}); await loadAgents(); }
          catch (reason) { failed(reason); button.disabled = false; }
        });
        row.append(label);
        if (manageHistory) {
          const permission = document.createElement('label');
          const checkbox = document.createElement('input');
          checkbox.type = 'checkbox';
          checkbox.checked = historySettings[index].enabled;
          checkbox.setAttribute('aria-label', 'Allow ' + agent.name + ' to read full Shared history');
          permission.className = 'studio-agent-history';
          permission.append(checkbox, 'Full Shared history');
          checkbox.addEventListener('change', async () => {
            const enabled = checkbox.checked;
            checkbox.disabled = true;
            error.hidden = true;
            try {
              const result = await scopedRequest(
                historyPath + encodeURIComponent(agent.id) + '/shared-history', {enabled}
              );
              checkbox.checked = result.enabled;
            } catch (reason) {
              checkbox.checked = !enabled;
              failed(reason);
            } finally {
              checkbox.disabled = false;
            }
          });
          row.append(permission);
        }
        if (available.has(agent.id)) {
            const setting = document.createElement('label');
            setting.className = 'studio-agent-requests';
            setting.textContent = 'Collaborator requests ';
            const select = document.createElement('select');
            const help = document.createElement('small');
            help.id = 'studio-agent-request-help-' + agent.id;
            help.textContent = 'Editors can message this agent in Shared. Suggest changes requires review for all of this connection’s edits on this presentation.';
            select.setAttribute('aria-label', 'Collaborator requests for ' + agent.name);
            select.setAttribute('aria-describedby', help.id);
            select.add(new Option('Off','off'));
            select.add(new Option('Apply directly','direct'));
            select.add(new Option('Suggest changes','suggest'));
            select.value = requestSettings[index].mode;
            select.addEventListener('change', async () => {
              const previous = requestSettings[index].mode;
              const restoreFocus = document.activeElement === select;
              select.disabled = true; error.hidden = true;
              try { const result = await scopedRequest(historyPath + encodeURIComponent(agent.id) + '/collaborator-requests', {mode:select.value}); requestSettings[index] = result; select.value = result.mode; }
              catch (reason) { select.value = previous; failed(reason); }
              finally { select.disabled = false; if(restoreFocus&&document.activeElement===document.body&&dialog.open)select.focus(); }
            });
            setting.append(select,help); row.append(setting);
        }
        if (exactScope(agent)) row.append(button);
        return row;
      }));
    }
    for (const name of ['token', 'codex', 'claude']) {
      dialog.querySelector('[data-copy-' + name + ']').addEventListener('click', async () => {
        const field = dialog.querySelector('#studio-scope-' + name);
        try { await navigator.clipboard.writeText(field.value); status.textContent = 'Copied.'; }
        catch { if (name === 'token') field.type = 'text'; field.focus(); field.select(); status.textContent = 'Copy the selected text.'; }
      });
    }
    form.addEventListener('submit', async event => {
      event.preventDefault(); const submit = event.submitter; submit.disabled = true; error.hidden = true;
      try {
        const result = await scopedRequest(agentsPath, {kind, resource: id, name: new FormData(form).get('name')});
        const url = result.mcp_url || mcpUrl;
        const serverName = 'artifact-studio-shared-' + result.id.slice(0,8);
        dialog.querySelector('#studio-scope-token').value = result.token;
        dialog.querySelector('#studio-scope-codex').value = 'codex mcp add ' + serverName + ' --url ' + url + ' --bearer-token-env-var ARTIFACT_STUDIO_AGENT_TOKEN';
        dialog.querySelector('#studio-scope-claude').value = "claude mcp add --transport http " + serverName + " " + url + " --header 'Authorization: Bearer ${ARTIFACT_STUDIO_AGENT_TOKEN}'";
        form.hidden = true; output.hidden = false; output.querySelector('button').focus();
        await loadAgents();
      } catch (reason) { failed(reason); }
      finally { submit.disabled = false; }
    });
    dialog.querySelector('[data-agent-close]').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => { dialog.remove(); anchor?.focus(); }, {once: true});
    document.body.append(dialog); dialog.showModal(); loadAgents().catch(failed);
  }

  /** Create a one-person Studio invitation without leaving the current editor. */
  async function openInvitation({kind, id, title, anchor}) {
    if (!root.StudioInvitation.available || document.querySelector('.studio-invite[open]')) return;
    const trigger = anchor?.closest("button,a") || anchor?.querySelector("button,a") || document.activeElement;
    const dialog = document.createElement('dialog');
    dialog.className = 'studio-share studio-invite';
    dialog.setAttribute('data-voice-exclude', '');
    dialog.setAttribute('aria-labelledby', 'studio-invite-title');
    dialog.innerHTML = `<header class="studio-share-header"><h2 id="studio-invite-title">Share link</h2><button type="button" data-invite-close aria-label="Close share link">${root.SlideIcons.svg('close')}</button></header>
      <div class="studio-share-item"><span class="studio-share-file">${root.SlideIcons.svg(kind === 'project' ? 'folder' : 'share')}</span><div><strong data-invite-title></strong><span>${kind === 'workspace' ? 'All projects and artifacts in this workspace' : kind === 'project' ? 'All current and future artifacts in this project' : 'This artifact only'}</span></div></div>
      <form class="studio-invite-form">
        <label>Email address<input type="email" name="email" required autofocus autocomplete="email" maxlength="254"></label>
        <label>Access<select name="role"><option value="view">Can view</option><option value="comment">Can comment</option><option value="edit">Can edit</option></select></label>
        <label>Link expires<select name="expiry"><option value="7d">In 7 days</option><option value="never">Never</option></select></label>
        <button type="submit" class="studio-share-system">Create link</button>
      </form>
      <p class="studio-invite-note">Only this email can accept. The recipient must be allowed to sign in.</p>
      <div class="studio-invite-result" hidden><label for="studio-invitation-link">Invitation link</label><div><input id="studio-invitation-link" readonly spellcheck="false"><button type="button" class="studio-share-system">Copy link</button></div></div>
      <details class="studio-invite-manage"><summary>Manage access</summary><div class="studio-access-list" aria-live="polite"></div></details>
      <section class="studio-grant-recovery" hidden><h3>Restore previous human access</h3><p>Review every person and permission before restoring access to this workspace.</p><div class="studio-grant-identities"></div><p class="studio-grant-archive"></p><label><input type="checkbox" data-confirm-grants> I reviewed these people and permissions</label><button type="button" class="studio-share-system" data-restore-grants disabled>Restore human access</button></section>
      <p class="studio-share-status" role="status"></p><p class="studio-share-error" role="alert" hidden></p>`;
    dialog.querySelector('[data-invite-title]').textContent = title;
    const form = dialog.querySelector('form');
    const output = dialog.querySelector('.studio-invite-result');
    const link = output.querySelector('input');
    const notice = dialog.querySelector('[role="status"]');
    const error = dialog.querySelector('[role="alert"]');
    const manage = dialog.querySelector('.studio-invite-manage');
    const recovery = dialog.querySelector('.studio-grant-recovery');
    {
      fetch(workspaceAPI + '/grant-recovery').then(async response => {
        if (response.status === 404) return;
        root.ArtifactSession.observe(response); root.ArtifactSession.assertActive();
        if (!response.ok) throw new Error('Previous access cannot be restored in this workspace.');
        const preview = await response.json();
        if (!dialog.open || !preview.grants.length) return;
        const list = recovery.querySelector('.studio-grant-identities');
        list.replaceChildren(...preview.grants.map(grant => {
          const row = document.createElement('p');
          row.textContent = `${grant.email} · ${grant.role} · ${grant.kind}${grant.resource ? ' ' + grant.resource : ''} · Identity ${grant.person}`;
          return row;
        }));
        recovery.querySelector('.studio-grant-archive').textContent = `Owner ${preview.owner} · Archive SHA-256 ${preview.archive_sha256}`;
        recovery.hidden = false;
        const confirm = recovery.querySelector('[data-confirm-grants]'), button = recovery.querySelector('[data-restore-grants]');
        confirm.addEventListener('change', () => { button.disabled = !confirm.checked; });
        button.addEventListener('click', async () => {
          button.disabled = true;
          try { await scopedRequest(workspaceAPI + '/grant-recovery', {preview_hash:preview.preview_hash,restore_human_grants:true}); recovery.hidden = true; const menuEntry = document.querySelector('[data-restore-access]'); if (menuEntry) menuEntry.hidden = true; notice.textContent = 'Human access restored.'; if (manage.open) await loadAccess(); }
          catch (reason) { error.textContent = reason.message; error.hidden = false; button.disabled = !confirm.checked; }
        });
      }).catch(reason => { if (dialog.open) { error.textContent = reason.message; error.hidden = false; } });
    }
    const roleNames = {view:'Can view',comment:'Can comment',edit:'Can edit'};
    function roleControl(item, access, row) {
      const select = form.elements.role.cloneNode(true);
      select.removeAttribute('name');
      select.value = item.role;
      select.setAttribute('aria-label', 'Access for ' + item.email);
      const confirm = document.createElement('div');
      confirm.className = 'studio-role-confirm';
      confirm.hidden = true;
      const summary = document.createElement('span');
      const save = document.createElement('button'), cancel = document.createElement('button');
      save.textContent = 'Confirm'; cancel.textContent = 'Cancel';
      save.type = cancel.type = 'button';
      confirm.append(summary, cancel, save);
      const reset = () => { select.value = item.role; confirm.hidden = true; select.focus(); };
      cancel.onclick = reset;
      const apply = async () => {
        const role = select.value;
        const controls = row.querySelectorAll('button, select');
        controls.forEach(control => control.disabled = true);
        error.hidden = true; notice.textContent = '';
        try {
          await scopedRequest(workspaceAPI + '/access/' + encodeURIComponent(item.id) + '/role',
            {kind, resource:id, expected:item.role, role});
          if (form.elements.email.value.trim().toLowerCase() === item.email) output.hidden = true;
          notice.textContent = item.email + ' · ' + roleNames[role];
          await loadAccess();
        } catch (reason) {
          controls.forEach(control => control.disabled = false);
          reset(); error.textContent = reason.message; error.hidden = false;
        }
      };
      save.onclick = apply;
      select.onchange = () => {
        if (select.value === item.role) { reset(); return; }
        const rank = role => Object.keys(roleNames).indexOf(role);
        const pending = access.invitations.some(link => link.email === item.email);
        const inherited = access.grants.some(grant => grant.inherited && grant.email === item.email && rank(grant.role) > rank(select.value));
        if (!pending && !inherited && rank(select.value) < rank(item.role)) { void apply(); return; }
        summary.textContent = `Change access for ${item.email} to “${roleNames[select.value]}” for ${title}?`
          + (pending ? ' This also cancels the pending link.' : '')
          + (inherited ? ' Higher access from a parent will still apply.' : '');
        confirm.hidden = false;
      };
      row.append(select, confirm);
    }
    let accessVersion = 0;
    async function loadAccess() {
      const version = ++accessVersion;
      const query = new URLSearchParams({kind, resource: id});
      const access = await scopedRequest(workspaceAPI + '/access?' + query);
      if (version !== accessVersion || !dialog.open) return;
      const list = manage.querySelector('.studio-access-list');
      const rows = [...access.grants, ...access.invitations.map(item => ({...item, pending: true}))];
      list.replaceChildren(...rows.map(item => {
        const row = document.createElement('div'), label = document.createElement('span'), button = document.createElement('button');
        const direct = !item.pending && !item.inherited;
        label.textContent = item.email + (direct ? '' : ' · ' + roleNames[item.role]) + (item.pending && item.expires === 0 ? ' · No expiry' : '');
        button.textContent = item.inherited ? 'Manage parent' : item.pending ? 'Cancel link' : 'Remove';
        button.type = 'button';
        button.addEventListener('click', async () => {
          if (item.inherited) {
            dialog.close();
            await openInvitation({kind:item.kind,id:item.resource,title:item.kind==='project'?'Parent project':'Workspace',anchor:trigger});
            return;
          }
          button.disabled = true;
          try { await scopedRequest(workspaceAPI + '/access/' + encodeURIComponent(item.id) + '/revoke', {kind,resource:id}); await loadAccess(); }
          catch (reason) { error.textContent=reason.message;error.hidden=false;button.disabled=false; }
        });
        row.append(label);
        if (direct) roleControl(item, access, row);
        row.append(button);
        return row;
      }));
      if (!rows.length) list.textContent = 'Only you have access.';
    }
    manage.addEventListener('toggle', () => {
      if (manage.open) loadAccess().catch(reason => { error.textContent=reason.message;error.hidden=false; });
    });
    dialog.querySelector('[data-invite-close]').addEventListener('click', () => dialog.close());
    const copyButton = output.querySelector('button');
    const showCopyResult = copied => {
      if (!dialog.open) return;
      notice.textContent = copied ? 'Link copied.' : 'Use Copy link to copy your invitation.';
      copyButton.focus();
    };
    copyButton.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(link.value); showCopyResult(true); }
      catch { link.focus(); link.select(); notice.textContent = 'Copy the selected link.'; }
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const submit = event.submitter;
      if (submit.disabled) return;
      submit.disabled = true; error.hidden = true; output.hidden = true; notice.textContent = '';
      const fields = new FormData(form);
      const invitation = scopedRequest(workspaceAPI + '/invitations', {
        kind, resource: id, email: fields.get('email'), role: fields.get('role'),
        no_expiry: fields.get('expiry') === 'never',
      });
      // Start the clipboard write while the submit gesture still grants access.
      const copy = (async () => {
        const clipboard = navigator.clipboard;
        if (root.ClipboardItem && clipboard?.write) {
          const text = invitation.then(result => new Blob([result.url], {type: 'text/plain'}));
          void text.catch(() => {});
          await clipboard.write([new root.ClipboardItem({'text/plain': text})]);
        } else {
          const {url} = await invitation;
          await clipboard.writeText(url);
        }
        return true;
      })().catch(() => false);
      try {
        const result = await invitation;
        link.value = result.url;
        output.hidden = false;
        copyButton.focus();
        showCopyResult(await copy);
        if (manage.open) await loadAccess();
      } catch (reason) { error.textContent = reason.message; error.hidden = false; }
      finally { submit.disabled = false; }
    });
    dialog.addEventListener('close', () => { dialog.remove(); trigger?.focus(); }, {once: true});
    document.body.append(dialog);
    dialog.showModal();
  }
  function openScope(scope) {
    const query = new URLSearchParams();
    if (scope.kind === 'project' || scope.kind === 'artifact') query.set(scope.kind, scope.resource);
    root.location.replace(root.ArtifactSession.home(scope.workspace) + (query.size ? '?' + query : ''));
  }
  /** Reopen existing access without replaying the invitation or changing a role. */
  async function showJoin(session, token) {
    const hash = root.location.hash;
    const existing = await scopedRequest('/api/invitations/resolve', {token}).catch(() => null);
    if (hash !== root.location.hash) return;
    if (existing?.workspace) { openScope(existing); return; }
    if (document.querySelector('.studio-join[open]')) return;
    const dialog = document.createElement('dialog');
    dialog.className = 'studio-share studio-join';
    dialog.setAttribute('aria-labelledby', 'studio-join-title');
    dialog.innerHTML = `<header class="studio-share-header"><h2 id="studio-join-title">Join Artifact Studio</h2><button type="button" aria-label="Close invitation">${root.SlideIcons.svg('close')}</button></header>
      <p class="studio-invite-note"></p><form class="studio-invite-form"><button class="studio-share-system" type="submit">Join</button></form>
      <p class="studio-share-error" role="alert" hidden></p>`;
    dialog.querySelector('.studio-invite-note').textContent = session.email ? 'Join as ' + session.email : 'Join with your signed-in account.';
    dialog.querySelector('[aria-label="Close invitation"]').addEventListener('click', () => dialog.close());
    dialog.querySelector('form').addEventListener('submit', async event => {
      event.preventDefault(); const submit = event.submitter;
      const error = dialog.querySelector('[role="alert"]');
      submit.disabled = true; error.hidden = true;
      try {
        openScope(await scopedRequest('/api/invitations/accept', {token}));
      } catch (reason) {
        error.textContent = reason.message; error.hidden = false; submit.disabled = false;
      }
    });
    dialog.addEventListener('close', () => {
      const url = new URL(root.location.href); url.hash = '';
      root.history.replaceState(null, '', url); dialog.remove();
    }, {once:true});
    document.body.append(dialog); dialog.showModal();
  }

  root.StudioInvitation = {available: false, open: openInvitation};

  sessionInfo.then(session => {

    if (session.collaboration_url !== '/together') return;
    const showCurrentInvitation = () => {
      const token = new URLSearchParams(root.location.hash.slice(1)).get('invite');
      if (token && token.length <= 200) showJoin(session, token);
    };
    root.addEventListener('hashchange', showCurrentInvitation);
    showCurrentInvitation();
    root.StudioInvitation.available = !session.scoped_editor || session.workspace_owner === true;
    document.documentElement.toggleAttribute('data-workspace-owner', session.workspace_owner === true);
    const restoreAccess = document.querySelector('[data-restore-access]');
    if (restoreAccess && root.StudioInvitation.available) {
      scopedRequest(workspaceAPI + '/grant-recovery').then(preview => {
        if (!preview.grants.length) return;
        restoreAccess.hidden = false;
        restoreAccess.addEventListener('click', event => {
          event.preventDefault();
          document.querySelector('#hub-tools-menu')?.hidePopover();
          void openInvitation({kind:'workspace',id:'',title:'Current workspace',anchor:restoreAccess});
        });
      }).catch(() => {});
    }
    document.querySelectorAll('#connect-button, [data-hub-connect]').forEach(entry => {
      entry.addEventListener('click', event => {
        event.preventDefault();
        event.stopImmediatePropagation();
        const params = new URLSearchParams(root.location.search);
        const designs = params.get('view') === 'designs';
        const artifact = designs ? null : params.get('deck') || params.get('artifact');
        const project = designs ? null : params.get('project');
        if (!artifact && (!project || project === 'shared-with-me') && session.scoped_editor && !session.workspace_owner) {
          const dialog = document.createElement('dialog');
          dialog.className = 'studio-share';
          dialog.innerHTML = '<header class="studio-share-header"><h2>Agent connection</h2><button type="button" aria-label="Close">×</button></header><p class="studio-invite-note">Open a shared artifact to connect an agent.</p>';
          dialog.querySelector('button').onclick = () => dialog.close();
          dialog.addEventListener('close', () => dialog.remove(), {once:true});
          document.body.append(dialog); dialog.showModal();
          return;
        }
        const kind = artifact ? 'artifact' : project ? 'project' : 'workspace';
        const title = (document.querySelector('.hub-edit-heading h1, #sorter-presentation-title, .hub-heading h1')?.textContent || '').trim()
          || (kind === 'workspace' ? 'Current workspace' : kind === 'project' ? 'Current project' : 'Current artifact');
        connectAgent({
          kind, id: artifact || project || '', title, anchor: entry, mcpUrl: root.location.origin + '/mcp',
          presentation: !!params.get('deck'),
          manageHistory: !!params.get('deck') && (!session.scoped_editor || session.workspace_owner === true),
        });

      }, {capture: true});
    });
  }).catch(() => {});

  root.addEventListener('artifact-session-expired', () => { root.StudioInvitation.available = false; });
})(window);
