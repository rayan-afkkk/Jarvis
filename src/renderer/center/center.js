(() => {
  'use strict';
  const api = window.jarvis;
  const $ = (id) => document.getElementById(id);
  const el = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v !== undefined && v !== null) n.setAttribute(k, v);
    }
    for (const kid of kids) if (kid) n.append(kid);
    return n;
  };

  let S = null; // full state from main
  const ACCENTS = ['#FF8A3D', '#A78BFA', '#B8F15A', '#5BD6F0', '#F2F2F2'];
  const SKILL_LABELS = { apps: 'Apps & files', web: 'Web & YouTube', media: 'Music & volume', system: 'System', weather: 'Weather', timers: 'Timers & reminders', memory: 'Memory', routines: 'Routines', ghost: 'Ghost cursor', notifications: 'Notifications', screen: 'Screen & selection' };
  const STEP_TYPES = {
    open_app: { label: 'Open app', key: 'name', ph: 'Spotify' },
    open_url: { label: 'Open website', key: 'url', ph: 'github.com' },
    play_youtube: { label: 'Play on YouTube', key: 'query', ph: 'lofi hip hop' },
    web_search: { label: 'Search the web', key: 'query', ph: 'what to search' },
    media_control: { label: 'Music control', key: 'action', ph: 'play / pause / next' },
    volume: { label: 'Set volume', key: 'level', ph: '0-100', extra: { action: 'set' } },
    say: { label: 'Say something', key: 'text', ph: 'Study mode is on.' },
    start_ghost_task: { label: 'Ghost task', key: 'task', ph: 'Open Notion and create a page called Today' },
    briefing: { label: 'Morning briefing' },
    lock_screen: { label: 'Lock screen' }
  };

  const get = (path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), S.settings);
  const save = (partial) => api.invoke('center:save-settings', partial).then((st) => render(st));
  const setPath = (path, value) => {
    const parts = path.split('.');
    const out = {};
    let o = out;
    parts.slice(0, -1).forEach((p) => (o = o[p] = {}));
    o[parts[parts.length - 1]] = value;
    return out;
  };

  // ---------- Tabs ----------
  function goto(tab) {
    document.querySelectorAll('.nav').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('section.tab').forEach((s) => (s.hidden = s.dataset.tab !== tab));
    api.send('center:meter', tab === 'home');
  }
  document.querySelectorAll('.nav').forEach((b) => b.addEventListener('click', () => goto(b.dataset.tab)));
  document.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => goto(b.dataset.goto)));
  api.on('center:goto', goto);

  // ---------- Render ----------
  function fmtUptime(ms) {
    const m = Math.floor(ms / 60000);
    return m < 60 ? `${m} m` : `${Math.floor(m / 60)} h ${m % 60} m`;
  }

  function renderUpdate(u) {
    const btn = $('updateInstall');
    btn.hidden = true;
    $('updateCheck').hidden = false;
    if (!u) return;
    const since = u.checkedAt ? ` · checked ${new Date(u.checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
    const text = {
      disabled: u.mode === 'dev' ? 'Development copy: updates come from the source code' : "This install can't update itself. Get new versions from Releases",
      idle: `v${u.current}`,
      checking: 'Checking for updates…',
      latest: `You're on the latest version (v${u.current})${since}`,
      downloading: `Downloading v${u.version}… ${u.percent || 0}%`,
      ready: `v${u.version} is downloaded and ready`,
      available: `v${u.version} is out (you have v${u.current})`,
      error: `Couldn't check: ${u.error}${since}`
    }[u.status];
    $('updateStatus').textContent = text || `v${u.current}`;
    if (u.status === 'ready' || u.status === 'available') {
      btn.hidden = false;
      btn.textContent = u.status === 'ready' ? 'Restart to update' : 'Download';
    }
    if (u.status === 'disabled') $('updateCheck').hidden = true;
  }

  function render(state) {
    S = state;
    document.documentElement.style.setProperty('--accent', get('accent'));
    $('version').textContent = `v${S.version} · ${S.platformName}`;
    $('keyBanner').hidden = S.hasKey;
    $('aliveText').textContent = `Alive · up ${fmtUptime(S.uptimeMs)}`;
    $('hotkeyLabel').textContent = (get('wake.hotkey') || '').replace('CommandOrControl', S.platform === 'darwin' ? '⌘' : 'Ctrl');

    document.querySelectorAll('.switch[data-setting]').forEach((sw) => sw.setAttribute('aria-checked', String(!!get(sw.dataset.setting))));
    $('sens').value = Math.round(get('wake.clapSensitivity') * 100);
    $('sensVal').textContent = `${$('sens').value}%`;
    $('wsens').value = Math.round((get('wake.wordSensitivity') ?? 0.5) * 100);
    $('wsensVal').textContent = `${$('wsens').value}%`;
    if (S.wakeStatus && S.wakeStatus !== 'ready' && S.wakeStatus !== 'loading') $('wordStatus').textContent = `Not available: ${S.wakeStatus.replace(/^unavailable: /, '')}`;

    renderUpdate(S.update);
    $('liveStatus').textContent = !get('voice.live')
      ? 'Off. Uses record, think, then speak'
      : S.liveStatus
        ? `${S.liveStatus.startsWith('On') ? 'Answers instantly as you talk, and you can cut in any time' : S.liveStatus}`
        : 'Add your Gemini key to turn it on';

    // Notifications
    const ns = S.notificationStatus || 'off';
    $('notifStatus').textContent = !get('notifications.mirror')
      ? 'Off. Turn on to see WhatsApp, Mail, Teams… in the notch'
      : ns === 'watching'
        ? 'Watching. Say “reply” on one to answer by voice'
        : ns.startsWith('unavailable')
          ? `Not available: ${ns.replace(/^unavailable: /, '')}`
          : 'Starting…';
    $('notifList').replaceChildren(
      ...(S.notifications || []).slice(0, 5).map((n) =>
        el('li', {}, el('span', { text: `${n.app} · ${n.title}${n.body ? `: ${n.body}` : ''}` }), el('span', { class: 'muted small', text: new Date(n.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }))
      )
    );

    // Activity
    const act = $('activity');
    act.replaceChildren(
      ...(S.activity.length
        ? S.activity.slice(-40).reverse().map((a) => el('li', {}, el('time', { text: new Date(a.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }), el('span', { text: a.text })))
        : [el('li', { class: 'empty', text: 'Nothing yet. Say “Hey Jarvis” to start.' })])
    );

    // Reminders
    $('reminders').replaceChildren(
      ...(S.reminders.length
        ? S.reminders.map((r) =>
            el('li', {}, el('span', { text: `${r.kind === 'timer' ? 'Timer' : 'Reminder'} · ${r.text}` }), el('span', { class: 'muted small', text: new Date(r.at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) }), el('button', { class: 'x', text: 'Cancel', onclick: () => api.invoke('center:reminder-cancel', r.id).then(render) }))
          )
        : [el('li', { class: 'empty', text: 'No timers or reminders.' })])
    );

    // Skills
    const skills = get('skills');
    $('skills').replaceChildren(
      ...Object.keys(SKILL_LABELS).map((k) =>
        el('button', { class: 'chip', 'aria-pressed': String(skills[k] !== false), text: SKILL_LABELS[k], onclick: () => save({ skills: { [k]: skills[k] === false } }) })
      )
    );

    renderRoutines();
    renderMemory();
    renderLessons();
    renderSettings();
  }

  // ---------- Home actions ----------
  $('askForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = $('askInput').value.trim();
    if (!text) return;
    $('askInput').value = '';
    const box = $('lastReply');
    box.hidden = false;
    box.textContent = 'Thinking…';
    const res = await api.invoke('center:ask', text);
    box.textContent = res.error ? `⚠ ${res.error}` : res.reply || 'Done.';
  });
  $('talkBtn').addEventListener('click', () => api.send('center:talk'));
  $('quitBtn').addEventListener('click', () => {
    if (confirm('Shut Jarvis down completely? It will stop listening until you open it again.')) api.send('center:quit');
  });
  document.querySelectorAll('.switch[data-setting]').forEach((sw) =>
    sw.addEventListener('click', () => save(setPath(sw.dataset.setting, sw.getAttribute('aria-checked') !== 'true')))
  );
  $('sens').addEventListener('input', () => ($('sensVal').textContent = `${$('sens').value}%`));
  $('sens').addEventListener('change', () => save({ wake: { clapSensitivity: Number($('sens').value) / 100 } }));
  $('wsens').addEventListener('input', () => ($('wsensVal').textContent = `${$('wsens').value}%`));
  $('wsens').addEventListener('change', () => save({ wake: { wordSensitivity: Number($('wsens').value) / 100 } }));

  api.on('center:level', (rms) => ($('meter').style.width = `${Math.min(100, Math.round(Math.sqrt(rms) * 220))}%`));
  api.on('center:clap', (kind) => {
    $('clapSeen').textContent = kind === 'double' ? 'Double clap!' : kind === 'word' ? '“Hey Jarvis” heard' : 'Clap';
    clearTimeout(window.__clapT);
    window.__clapT = setTimeout(() => ($('clapSeen').textContent = ''), 1500);
  });
  api.on('center:update', render);

  // ---------- Routines ----------
  let routineDraft = null;
  function renderRoutines() {
    if (routineDraft) return; // don't clobber edits in progress
    const list = $('routineList');
    const routines = get('routines') || [];
    list.replaceChildren(
      ...(routines.length ? routines.map((r, i) => routineCard(r, i)) : [el('p', { class: 'empty', text: 'No routines yet.' })])
    );
  }

  function routineCard(r, idx, editing = false) {
    if (!editing) {
      return el(
        'div',
        { class: 'routine' },
        el(
          'div',
          { class: 'top' },
          el('div', { class: 'col grow' }, el('span', { class: 't', text: r.name }), el('span', { class: 'muted small', text: r.description || `${r.steps.length} steps` })),
          el('button', { class: 'btn primary', text: 'Run', onclick: () => api.invoke('center:run-routine', r.id) }),
          el('button', { class: 'btn', text: 'Edit', onclick: () => editRoutine(idx) })
        )
      );
    }
    const name = el('input', { value: r.name, placeholder: 'Routine name', 'aria-label': 'Routine name' });
    const desc = el('input', { value: r.description || '', placeholder: 'Short description', 'aria-label': 'Description' });
    const steps = el('div', { class: 'stack' });
    const addStep = (s) => {
      const sel = el('select', { 'aria-label': 'Step type' }, ...Object.entries(STEP_TYPES).map(([k, v]) => el('option', { value: k, text: v.label })));
      sel.value = s.tool in STEP_TYPES ? s.tool : 'say';
      const inp = el('input', { 'aria-label': 'Step value' });
      const sync = () => {
        const t = STEP_TYPES[sel.value];
        inp.hidden = !t.key;
        inp.placeholder = t.ph || '';
      };
      const t0 = STEP_TYPES[sel.value];
      inp.value = t0.key && s.args ? s.args[t0.key] ?? '' : '';
      sel.addEventListener('change', sync);
      sync();
      const row = el('div', { class: 'step' }, sel, inp, el('button', { class: 'icon-btn', 'aria-label': 'Remove step', text: '✕', onclick: () => row.remove() }));
      row._read = () => {
        const t = STEP_TYPES[sel.value];
        const args = { ...(t.extra || {}) };
        if (t.key) args[t.key] = t.key === 'level' ? Number(inp.value) : inp.value.trim();
        return { tool: sel.value, args };
      };
      steps.append(row);
    };
    (r.steps || []).forEach(addStep);
    return el(
      'div',
      { class: 'routine' },
      el('div', { class: 'top' }, name, desc),
      steps,
      el(
        'div',
        { class: 'row' },
        el('button', { class: 'btn', text: '+ Step', onclick: () => addStep({ tool: 'open_app', args: {} }) }),
        el('button', {
          class: 'btn primary',
          text: 'Save',
          onclick: () => {
            const routines = [...(get('routines') || [])];
            const next = { id: r.id || `r${Date.now().toString(36)}`, name: name.value.trim() || 'Untitled', description: desc.value.trim(), steps: [...steps.children].map((c) => c._read()) };
            if (idx >= 0) routines[idx] = next;
            else routines.push(next);
            routineDraft = null;
            save({ routines });
          }
        }),
        el('button', { class: 'btn', text: 'Cancel', onclick: () => { routineDraft = null; renderRoutines(); } }),
        idx >= 0
          ? el('button', {
              class: 'btn danger push',
              text: 'Delete',
              onclick: () => {
                routineDraft = null;
                save({ routines: (get('routines') || []).filter((_, i) => i !== idx) });
              }
            })
          : null
      )
    );
  }

  function editRoutine(idx) {
    const routines = get('routines') || [];
    const r = idx >= 0 ? routines[idx] : { name: '', description: '', steps: [{ tool: 'open_app', args: {} }] };
    routineDraft = r;
    const list = $('routineList');
    list.replaceChildren(...routines.map((x, i) => (i === idx ? routineCard(x, i, true) : routineCard(x, i))));
    if (idx < 0) list.prepend(routineCard(r, -1, true));
  }
  $('addRoutine').addEventListener('click', () => editRoutine(-1));

  // ---------- Memory ----------
  function renderMemory() {
    $('memList').replaceChildren(
      ...(S.memories.length
        ? S.memories.map((m) => el('li', {}, el('span', { text: m.text }), el('button', { class: 'x', text: 'Forget', onclick: () => api.invoke('center:memory-delete', m.id).then(render) })))
        : [el('li', { class: 'empty', text: 'Nothing remembered yet.' })])
    );
  }
  function renderLessons() {
    const list = S.lessons || [];
    $('lessonList').replaceChildren(
      ...(list.length
        ? [...list].reverse().map((l) =>
            el('li', {}, el('span', { text: l.text }), el('span', { class: 'tag', text: l.source === 'user' ? 'taught' : 'learned' }), el('button', { class: 'x', text: 'Remove', onclick: () => api.invoke('center:lesson-delete', l.id).then(render) }))
          )
        : [el('li', { class: 'empty', text: 'No tips yet. The ghost learns as it works.' })])
    );
  }
  $('lessonForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('lessonInput').value.trim();
    if (!v) return;
    $('lessonInput').value = '';
    api.invoke('center:lesson-add', v).then(render);
  });
  $('memForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('memInput').value.trim();
    if (!v) return;
    $('memInput').value = '';
    api.invoke('center:memory-add', v).then(render);
  });

  // ---------- Settings ----------
  let settingsFilled = false;
  function renderSettings() {
    const fill = (id, v) => {
      if (document.activeElement !== $(id)) $(id).value = v ?? '';
    };
    fill('chatModel', get('chatModel'));
    fill('ghostModel', get('ghostModel'));
    fill('ghostSmartModel', get('ghostSmartModel'));
    fill('voiceStyle', get('voice.style'));
    $('voiceStyle').placeholder = S.defaultStyle || '';
    const provider = get('voice.provider') || 'gemini';
    $('voiceProvider').value = provider;
    $('geminiVoiceField').hidden = provider !== 'gemini';
    $('styleField').hidden = provider !== 'gemini';
    $('systemVoiceField').hidden = provider === 'gemini';
    const gv = $('geminiVoice');
    if (gv.options.length !== (S.geminiVoices || []).length) {
      gv.replaceChildren(...(S.geminiVoices || []).map(([name, desc]) => el('option', { value: name, text: `${name} · ${desc}` })));
    }
    gv.value = get('voice.geminiVoice') || 'Charon';
    $('ttsInfo').textContent = provider === 'gemini' && S.ttsModel ? `Model: ${S.ttsModel}` : '';
    fill('userTitle', get('userTitle'));
    fill('userName', get('userName'));
    fill('city', get('city'));
    fill('hotkey', get('wake.hotkey'));
    $('notchStyle').value = get('notchStyle') || 'auto';
    fill('ghostSteps', get('safety.ghostMaxSteps'));
    $('voiceRate').value = Math.round((get('voice.rate') || 1) * 100);
    $('rateVal').textContent = `${$('voiceRate').value}%`;
    $('keyStatus').textContent = S.hasKey ? `Key saved (${S.keyHint}). Stored encrypted on this laptop.` : 'No key yet.';
    const vs = $('voiceName');
    const current = get('voice.name') || '';
    if (vs.options.length - 1 !== S.voices.length) {
      vs.replaceChildren(el('option', { value: '', text: 'Automatic' }), ...S.voices.map((v) => el('option', { value: v.name, text: `${v.name} (${v.lang})` })));
    }
    vs.value = current;
    $('accents').replaceChildren(
      ...ACCENTS.map((c) => el('button', { class: 'swatch', style: `background:${c}`, 'aria-label': `Accent ${c}`, 'aria-pressed': String(get('accent') === c), onclick: () => save({ accent: c }) }))
    );
    if (!settingsFilled) {
      settingsFilled = true;
      if (!S.hasKey) goto('settings');
    }
  }

  const bindText = (id, path, transform = (v) => v.trim()) =>
    $(id).addEventListener('change', () => save(setPath(path, transform($(id).value))));
  bindText('chatModel', 'chatModel');
  bindText('ghostModel', 'ghostModel');
  bindText('ghostSmartModel', 'ghostSmartModel');
  bindText('voiceStyle', 'voice.style');
  $('voiceProvider').addEventListener('change', () => save({ voice: { provider: $('voiceProvider').value } }));
  $('geminiVoice').addEventListener('change', () => save({ voice: { geminiVoice: $('geminiVoice').value } }).then(() => api.send('center:test-voice')));
  bindText('userTitle', 'userTitle');
  bindText('userName', 'userName');
  bindText('hotkey', 'wake.hotkey');
  $('notchStyle').addEventListener('change', () => save({ notchStyle: $('notchStyle').value }));
  bindText('ghostSteps', 'safety.ghostMaxSteps', (v) => Math.max(5, Math.min(80, Number(v) || 30)));
  $('city').addEventListener('change', () => save({ city: $('city').value.trim(), location: null }));
  $('voiceName').addEventListener('change', () => save({ voice: { name: $('voiceName').value } }));
  $('voiceRate').addEventListener('input', () => ($('rateVal').textContent = `${$('voiceRate').value}%`));
  $('voiceRate').addEventListener('change', () => save({ voice: { rate: Number($('voiceRate').value) / 100 } }));
  $('testVoice').addEventListener('click', () => api.send('center:test-voice'));

  $('saveKey').addEventListener('click', async () => {
    const key = $('apiKey').value.trim();
    if (!key) return;
    $('keyStatus').textContent = 'Checking key…';
    const res = await api.invoke('center:set-api-key', key);
    if (res.ok) {
      $('apiKey').value = '';
      fillModels(res.models || []);
      render(res.state);
      $('keyStatus').textContent = `Key works. ${res.models ? res.models.length : 0} models available.`;
    } else {
      $('keyStatus').textContent = res.error;
    }
  });

  function fillModels(models) {
    $('modelList').replaceChildren(...models.map((m) => el('option', { value: m.id, text: m.label })));
    $('modelsStatus').textContent = models.length ? `${models.length} models loaded. Click a model box to pick.` : '';
  }
  $('loadModels').addEventListener('click', async () => {
    $('modelsStatus').textContent = 'Loading…';
    const res = await api.invoke('center:list-models');
    if (res.error) $('modelsStatus').textContent = res.error;
    else fillModels(res.models);
  });

  $('updateCheck').addEventListener('click', () => {
    $('updateStatus').textContent = 'Checking for updates…';
    api.invoke('center:update-check').then(render);
  });
  $('updateInstall').addEventListener('click', () => api.invoke('center:update-install').then(render));
  api.invoke('center:get-state').then((st) => {
    render(st);
    goto(st.hasKey ? 'home' : 'settings');
  });
  setInterval(() => api.invoke('center:get-state').then((st) => { if (!routineDraft) render(st); }), 30000);
})();
