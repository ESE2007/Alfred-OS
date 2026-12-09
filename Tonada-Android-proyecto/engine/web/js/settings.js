'use strict';
/* Tonada – appearance helpers and the Settings screen (declarative registry with search) */

/* ---------- theme / accent ---------- */
let _themeTimer = null;
function resolveTheme() {
  const m = S.set.theme;
  if (m === 'system') return matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  if (m === 'daynight') {
    const toMin = s => { const [a, b] = (s || '0:0').split(':'); return (+a || 0) * 60 + (+b || 0); };
    const d = new Date(), now = d.getHours() * 60 + d.getMinutes(), ds = toMin(S.set.dayStart), ns = toMin(S.set.nightStart);
    const day = ds <= ns ? (now >= ds && now < ns) : (now >= ds || now < ns);
    return day ? 'light' : 'dark';
  }
  return ['light', 'black', 'dark'].includes(m) ? m : 'dark';
}
function applyTheme() {
  document.documentElement.dataset.theme = resolveTheme();
  clearInterval(_themeTimer);
  if (S.set.theme === 'daynight' || S.set.theme === 'system') _themeTimer = setInterval(() => { const th = resolveTheme(); if (document.documentElement.dataset.theme !== th) { document.documentElement.dataset.theme = th; applyAccent(); } }, 30000);
  document.documentElement.style.setProperty('--fs', S.set.fontScale || 100);
  applyAccent();
}
function readableOn(color) {
  const c = document.createElement('canvas').getContext('2d'); c.fillStyle = color; c.fillRect(0, 0, 1, 1);
  const [r, g, b] = c.getImageData(0, 0, 1, 1).data; return (0.299 * r + 0.587 * g + 0.114 * b) > 165 ? '#10131a' : '#fff';
}
function setAccentColor(color) {
  const root = document.documentElement.style;
  root.setProperty('--accent', color);
  root.setProperty('--accent-fg', readableOn(color));
  root.setProperty('--accent-soft', `color-mix(in srgb, ${color} 18%, transparent)`);
}
function applyAccent() {
  let c = S.set.accent; c = ACCENTS[c] || (/^#[0-9a-f]{6}$/i.test(c) ? c : ACCENTS.indigo);
  setAccentColor(c);
}
matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if (S.set.theme === 'system') applyTheme(); });

/* ---------- audio-related preferences applied to the engine ---------- */
async function applyAudioPrefs() {
  if (!Engine.ready) return;
  Engine.setBalance(S.set.balance || 0); Engine.setMono(!!S.set.mono);
  if (S.eq) Engine.applyProfile(eqProfile());
  if (S.eq && S.eq.sink && S.eq.sink !== 'default') Engine.setSink(S.eq.sink);
}
function applySettingEffect(k) {
  if (['theme', 'dayStart', 'nightStart', 'fontScale', 'accent'].includes(k)) applyTheme();
  if (k === 'balance' && Engine.ready) Engine.setBalance(S.set.balance);
  if (k === 'mono' && Engine.ready) Engine.setMono(S.set.mono);
  if (['rgMode', 'rgPreamp', 'rgNoClip', 'rgPreferTags'].includes(k) && P.track && Engine.ready) P.deck.setRG(P.rgGain(P.track));
  if (['minDuration', 'maxDuration', 'excluded', 'multiArtist', 'multiAlbumArtist', 'multiComposer', 'multiGenre', 'sepArtist', 'sepAlbumArtist', 'sepComposer', 'sepGenre', 'ignoreWordsOn', 'ignoreWords', 'alnumSort', 'albumMergeAA', 'albumMergeYear', 'albumMergeFolder', 'useAlbumArtistFallback'].includes(k)) { rebuildIndex(); bus.emit('library'); }
  if (k === 'layout') { closeNowPlaying(); applyUiPrefs(); renderAll(); }
  if (['tabOrder', 'tabsHidden', 'albumView', 'gridSize', 'loadArt', 'folderArt', 'folderArtNames', 'folderMode', 'recentDays', 'noSwipeRemove'].includes(k)) renderAll();
  if (['artFit', 'showVolume', 'scrollText', 'perf'].includes(k)) { applyUiPrefs(); marqueeScan(); if (k === 'perf' && NP.open) { npOnTrack(); } }
  if (k === 'showFileNames') { rebuildIndex(); renderAll(); P.track && bus.emit('track'); }
  if (['showRemaining', 'iconsBefore', 'groupExtra', 'selAutoClose'].includes(k)) renderAll();
  if (k === 'speedLongOnly' || k === 'rememberPosMin') P.applyAdv();
  if (k === 'notifyTrack' && S.set.notifyTrack && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission();
}
function setS(k, v) { setSetting(k, v); applySettingEffect(k); }

/* ---------- controls ---------- */
const sw = (checked, on) => h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked, onchange: e => on(e.target.checked) }), h('span'));
function folderList(key, addLabel, afterChange) {
  const box = h('div', { style: { flex: 1 } });
  const draw = () => {
    box.replaceChildren(...(S.set[key] || []).map(f => h('div', { class: 'field-row', style: { padding: '4px 0' } }, ic('folder', 'sm'), h('span', { style: { flex: 1, wordBreak: 'break-all' } }, f), ib('x', t('Remove'), async () => {
      if (key === 'folders' && S.set.folders.length <= 1) { toast(t('Minimum 1 folder is required'), true); return; }
      setS(key, S.set[key].filter(x => x !== f)); draw(); afterChange && afterChange();
    }))), h('button', { class: 'btn sm', style: { marginTop: '6px' }, onclick: async () => { const p = await filePicker({ mode: 'folder', title: addLabel, start: S.caps.music }); if (p && !(S.set[key] || []).some(x => sameDir(x, p))) { setS(key, [...(S.set[key] || []), p]); draw(); afterChange && afterChange(); } } }, ic('folderplus', 'sm'), addLabel));
  };
  draw(); return box;
}
function dirField(key) {
  const inp = h('input', { type: 'text', value: S.set[key] || '', readOnly: true, style: { flex: 1, minWidth: 0 }, placeholder: t('Not set') });
  return h('div', { class: 'field-row', style: { flex: 1 } }, inp, h('button', { class: 'btn sm', onclick: async () => { const p = await filePicker({ mode: 'folder', title: t('Select folder'), start: S.set[key] || S.caps.documents }); if (p) { inp.value = p; setS(key, p); } } }, t('Choose…')), ib('x', t('Clear'), () => { inp.value = ''; setS(key, ''); }));
}
function tabsEditor() {
  const box = h('div', { style: { flex: 1 } });
  const draw = () => {
    box.replaceChildren(...S.set.tabOrder.map((k, i) => h('div', { class: 'field-row', style: { padding: '3px 0' } },
      ic(TABS[k].icon, 'sm'), h('span', { style: { flex: 1 } }, TABS[k].label()),
      ib('up', t('Move up'), () => { if (i > 0) { const a = S.set.tabOrder.slice(); [a[i - 1], a[i]] = [a[i], a[i - 1]]; setS('tabOrder', a); draw(); } }),
      ib('down', t('Move down'), () => { if (i < S.set.tabOrder.length - 1) { const a = S.set.tabOrder.slice(); [a[i + 1], a[i]] = [a[i], a[i + 1]]; setS('tabOrder', a); draw(); } }),
      k === 'playlists' ? h('span', { style: { width: '42px' } }) : sw(!S.set.tabsHidden.includes(k), v => setS('tabsHidden', v ? S.set.tabsHidden.filter(x => x !== k) : [...S.set.tabsHidden, k])))));
  };
  draw(); return box;
}
function accentEditor() {
  const box = h('div', { class: 'swatches', style: { display: 'flex', gap: '8px', flexWrap: 'wrap', flex: 1 } });
  const draw = () => {
    box.replaceChildren(...Object.entries(ACCENTS).map(([k, c]) => h('button', { title: k, style: { width: '28px', height: '28px', borderRadius: '50%', background: c, border: S.set.accent === k ? '3px solid var(--fg)' : '3px solid transparent' }, onclick: () => { setS('accent', k); draw(); } })),
      h('input', { type: 'color', value: /^#/.test(S.set.accent) ? S.set.accent : ACCENTS[S.set.accent] || '#6c7bff', title: t('Custom color'), style: { width: '34px', height: '30px', padding: '0', border: 0, background: 'none' }, onchange: e => { setS('accent', e.target.value); draw(); } }));
  };
  draw(); return box;
}
function outputEditor() {
  const sel = h('select', { style: { minWidth: '200px' }, onchange: async e => { S.eq.sink = e.target.value; KV.set('eq', S.eq, 300); if (Engine.ready) { const ok = await Engine.setSink(S.eq.sink); if (!ok) toast(t('Could not switch output device'), true); } } }, h('option', { value: 'default' }, t('System default')));
  (async () => {
    try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach(x => x.stop()); } catch { }
  })().finally(async () => { for (const o of await Engine.outputs()) if (o.id !== 'default') sel.append(h('option', { value: o.id, selected: S.eq.sink === o.id }, o.label)); sel.value = S.eq.sink || 'default'; });
  return sel;
}

/* ---------- registry ---------- */
function settingsRegistry() {
  const yn = (k, label, desc) => ({ label, desc, ctl: () => sw(S.set[k], v => setS(k, v)) });
  const sel = (k, label, opts, desc, num) => ({ label, desc, ctl: () => h('select', { onchange: e => setS(k, num ? +e.target.value : e.target.value) }, opts.map(([v, l]) => h('option', { value: v, selected: S.set[k] == v }, l))) });
  const nbr = (k, label, min, max, step, unit, desc) => ({ label, desc, ctl: () => h('div', { class: 'field-row' }, h('input', { type: 'number', min, max, step, value: S.set[k], style: { width: '90px' }, onchange: e => { let v = parseFloat(e.target.value); if (isNaN(v)) v = DEFAULTS[k]; v = clamp(v, min, max); e.target.value = v; setS(k, v); } }), unit ? h('span', { style: { color: 'var(--fg3)' } }, unit) : null) });
  const rng = (k, label, min, max, step, fmt, desc) => ({ label, desc, ctl: () => { const l = h('span', { style: { width: '54px', textAlign: 'right', color: 'var(--fg2)' } }, fmt(S.set[k])); return h('div', { class: 'field-row' }, h('input', { type: 'range', min, max, step, value: S.set[k], style: { width: '170px', '--p': ((S.set[k] - min) / (max - min) * 100) + '%' }, oninput: e => { l.textContent = fmt(+e.target.value); e.target.style.setProperty('--p', ((+e.target.value - min) / (max - min) * 100) + '%'); }, onchange: e => setS(k, +e.target.value) }), l); } });
  const txt = (k, label, desc, w) => ({ label, desc, ctl: () => h('input', { type: 'text', value: S.set[k] || '', style: { width: w || '230px' }, onchange: e => setS(k, e.target.value) }) });
  const custom = (label, desc, ctl, wide) => ({ label, desc, ctl, wide });
  const s_ = x => x + ' s';
  return [
    { id: 'appearance', icon: 'sun', title: t('Appearance'), items: [
      sel('lang', t('Language'), [['auto', t('Automatic')], ['en', 'English'], ['es', 'Español']], t('Takes effect after restarting the window')),
      sel('layout', t('Layout'), [['auto', t('Automatic (phone: Musicolet style, PC: classic)')], ['mus', t('Musicolet style (bottom tabs)')], ['classic', t('Classic (side bar)')]], t('Bottom tab bar, full-screen Now playing: tap the cover to see the lyrics')),
      sel('theme', t('Theme'), [['dark', t('Dark')], ['light', t('Light')], ['black', t('Black (AMOLED)')], ['system', t('Follow system')], ['daynight', t('Day / night schedule')]]),
      txt('dayStart', t('Light theme starts at (HH:MM)'), t('Used with "Day / night schedule"'), '90px'),
      txt('nightStart', t('Dark theme starts at (HH:MM)'), null, '90px'),
      custom(t('Accent color'), null, accentEditor, true),
      yn('accentArt', t('Adapt accent color to album art')),
      rng('fontScale', t('Interface size'), 80, 130, 5, v => v + '%'),
      sel('albumView', t('Default album view'), [['grid', t('Grid')], ['list', t('List')]]),
      rng('gridSize', t('Grid item size'), 120, 260, 10, v => v + ' px'),
      yn('loadArt', t('Load album art')), yn('folderArt', t('Use cover image files from the song\'s folder')),
      txt('folderArtNames', t('Cover file names'), t('Comma separated, without extension')),
      sel('perf', t('Performance mode'), [['auto', t('Automatic')], ['full', t('Full effects')], ['lite', t('Lite (low-end PC)')]], t('Lite turns off blur, shadows, animations and the visualizer so the player runs smoothly on older PCs')),
      sel('blur', t('Now playing background blur'), [[0, t('Off')], [1, t('Low')], [2, t('Medium')], [3, t('High')]], null, true),
      yn('vizOn', t('Show audio visualizer')), yn('centerInfo', t('Center song info in the bottom bar')),
      sel('ffButtons', t('Fast-forward / rewind buttons'), [['always', t('Always')], ['long', t('Only for long songs')], ['never', t('Never')]]),
      yn('seekThumbOnly', t('Seek only by dragging the thumb')),
      yn('showRemaining', t('Show remaining time instead of current time')), yn('showVolume', t('Show volume slider')),
      yn('showFileNames', t('Show file names instead of song titles')), yn('iconsBefore', t('Show icons before album and artist names')),
      yn('groupExtra', t('Show extra info in lists of albums, artists, genres and folders')), yn('scrollText', t('Scroll long song titles')),
      sel('artFit', t('Album art fitting'), [['cover', t('Fill the square (crop)')], ['contain', t('Fit inside the square')]]),
      sel('artTap', t('When I click the album art in Now playing'), [['viewer', t('Open the art viewer')], ['playpause', t('Play / pause')], ['lyrics', t('Show lyrics')], ['none', t('Nothing')]]),
      yn('selAutoClose', t('Close selection after an option is selected')),
      yn('notifyTrack', t('Show a desktop notification when the song changes (window in background)')),
      yn('keepAwakeNP', t('Keep screen on in Now playing')), yn('keepAwakeLyrics', t('Keep screen on while showing lyrics')),
      rng('lyricsSize', t('Lyrics text size'), 14, 48, 2, v => v + ' px'),
      sel('lyricsAlign', t('Lyrics alignment'), [['center', t('Center')], ['left', t('Left')]]),
      sel('lyricsSrc', t('Preferred lyrics source'), [['auto', t('Automatic (synchronized first)')], ['embedded', t('Embedded in the file first')]]),
      custom(t('Quick access shortcuts'), t('Buttons shown in Now playing'), () => h('button', { class: 'btn sm', onclick: customizeQuick }, t('Customize…'))),
      custom(t('Tabs'), t('Order and visibility of the library tabs'), tabsEditor, true),
      yn('rememberTabs', t('Remember last opened tab')), yn('noSwipeRemove', t('Disable removing queue songs by swiping')),
      yn('confirmExit', t('Ask for confirmation when exiting')),
    ] },
    { id: 'library', icon: 'folder', title: t('Library'), items: [
      custom(t('Folders to scan'), t('Where your music lives'), () => folderList('folders', t('Add folder'), () => rescan(true)), true),
      custom(t('Excluded folders'), t('Songs in these folders are hidden'), () => folderList('excluded', t('Exclude folder')), true),
      nbr('minDuration', t('Hide songs shorter than'), 0, 600, 5, t('seconds')),
      nbr('maxDuration', t('Hide songs longer than'), 0, 86400, 60, t('seconds (0 = no limit)')),
      custom(t('Main music folder'), t('Used as the starting folder in file pickers'), () => dirField('mainFolder'), true),
      custom(t('Library information'), t('Totals, excluded or missing songs'), () => h('button', { class: 'btn sm', onclick: openLibraryInfo }, t('Open…'))),
      yn('skipNomedia', t('Skip folders containing a ".nomedia" file')), yn('skipDot', t('Skip folders starting with a dot')), yn('scanOnStart', t('Scan the library when Tonada starts')), yn('autoRescan', t('Rescan automatically when the music folders change')),
      custom(t('Scan now'), null, () => h('button', { class: 'btn sm', onclick: () => rescan(true) }, ic('rot', 'sm'), t('Rescan library'))),
      yn('multiArtist', t('Split multiple artists in the Artists tab')), txt('sepArtist', t('Artist separators'), t('Space separated, e.g. ", & ; / feat."')),
      yn('multiAlbumArtist', t('Split multiple album artists')), txt('sepAlbumArtist', t('Album artist separators')),
      yn('multiComposer', t('Split multiple composers')), txt('sepComposer', t('Composer separators')),
      yn('multiGenre', t('Split multiple genres')), txt('sepGenre', t('Genre separators')),
      yn('useAlbumArtistFallback', t('Use artist when album artist is missing')),
      yn('ignoreWordsOn', t('Ignore leading words when sorting')), txt('ignoreWords', t('Words to ignore'), t('Comma separated')),
      yn('alnumSort', t('Natural number sorting (2 before 10)')),
      yn('albumMergeAA', t('Albums with different album artists are different')), yn('albumMergeYear', t('Albums with different years are different')), yn('albumMergeFolder', t('Albums in different folders are different')),
      sel('folderMode', t('Folders view'), [['hier', t('Hierarchy')], ['flat', t('Flat list')]]),
      nbr('recentDays', t('"Recently added" period'), 1, 365, 1, t('days')),
    ] },
    { id: 'playback', icon: 'play', title: t('Playback'), items: [
      rng('crossfade', t('Crossfade'), 0, 12, 1, s_), yn('gapless', t('Gapless playback')),
      rng('fadeIn', t('Fade in when starting'), 0, 5, 0.5, s_), rng('fadeOut', t('Fade out when pausing'), 0, 5, 0.5, s_),
      sel('rgMode', t('ReplayGain'), [['off', t('Off')], ['track', t('Track gain')], ['album', t('Album gain')], ['auto', t('Automatic')]]),
      rng('rgPreamp', t('ReplayGain pre-amp'), -12, 12, 0.5, v => (v > 0 ? '+' : '') + v + ' dB'), rng('rgPreampNoRG', t('Pre-amp for files without ReplayGain'), -12, 12, 0.5, v => (v > 0 ? '+' : '') + v + ' dB'), yn('rgNoClip', t('Prevent clipping')), yn('rgPreferTags', t('Prefer values in file tags')), yn('rgAuto', t('Calculate missing ReplayGain while playing')),
      custom(t('Calculate ReplayGain'), t('Analyze your whole library'), () => h('div', { class: 'field-row' }, h('button', { class: 'btn sm', onclick: () => openRGTool(Lib.visible) }, t('Analyze all songs…')), h('button', { class: 'btn sm', onclick: openRGAnyFile }, t('Analyze any audio file…')))),
      yn('perSongSpeed', t('Remember playback speed per song')),
      yn('speedLongOnly', t('Apply the global play speed only to audiobooks, podcasts and long audio files')),
      yn('rememberPos', t('Remember last position of audiobooks, podcasts and long audio files')),
      nbr('rememberPosMin', t('Minimum length of "long" audio files'), 1, 600, 1, t('minutes')),
      sel('resumePosMode', t('When playing a long audio file with a saved position'), [['ask', t('Ask whether to resume')], ['always', t('Always resume')], ['never', t('Never resume')]]),
      sel('endOfQueue', t('When the queue ends'), [['stop', t('Stop')], ['repeat', t('Repeat the queue')], ['nextQueue', t('Play the next queue from its start')], ['resumeNext', t('Resume the next queue')]]),
      yn('nextPrevFF', t('Next / previous buttons fast-forward / rewind')), nbr('ffSec', t('Fast-forward step'), 1, 120, 1, t('seconds')), nbr('rwSec', t('Rewind step'), 1, 120, 1, t('seconds')),
      sel('prevMode', t('Previous button'), [['restart', t('Restart the song if played for more than 10 s')], ['always', t('Always go to the previous song')], ['double', t('Restart first, press twice within 2 seconds for the previous song')]]),
      sel('resumeOnStart', t('When Tonada starts'), [['ask', t('Show last song, paused')], ['resume', t('Resume the last queue')], ['none', t('Start with nothing selected')]]),
      yn('autoPlayOnStart', t('Start playing automatically')),
      yn('pauseOnMute', t('Pause when volume reaches zero')), yn('resumeOnUnmute', t('Resume when volume is raised')), yn('noPlayAtZero', t('Don\'t start playing with zero volume')),
      yn('pauseOnDisconnect', t('Pause when the output device is disconnected')), yn('resumeOnConnect', t('Resume when an output device is connected')),
      sel('playedMode', t('Count a song as played after'), [['percent', t('A percentage of the song')], ['seconds', t('A number of seconds')]]),
      nbr('playedValue', t('Played threshold'), 1, 600, 1, t('% or seconds')),
      sel('queueConflict', t('Playing a list that already has a queue'), [['replace', t('Replace the queue content')], ['merge', t('Keep queue and add new songs')]]),
      yn('confirmRemoveQueue', t('Confirm before removing a queue')),
      yn('sleepFade', t('Fade out volume before the sleep timer stops playback')),
      yn('mono', t('Mono output')), rng('balance', t('Balance'), -1, 1, 0.05, v => v === 0 ? 'C' : (v < 0 ? 'L ' : 'R ') + Math.round(Math.abs(v) * 100)),
      custom(t('Output device'), t('Where audio is played'), outputEditor),
      custom(t('Equalizer'), null, () => h('button', { class: 'btn sm', onclick: openEqualizer }, ic('sliders', 'sm'), t('Open equalizer'))),
    ] },
    { id: 'controls', icon: 'ff', title: t('Media keys'), items: [
      yn('ignoreMediaSession', t('Ignore media keys and system media controls')),
      yn('multiPress', t('Multi-press on play/pause media key')),
      nbr('multiPressDelay', t('Press interval'), 150, 1000, 50, 'ms'),
      sel('pressDouble', t('Double press'), [['next', t('Next song')], ['prev', t('Previous song')], ['ff', t('Fast-forward')], ['toggle', t('Play / pause')], ['none', t('Nothing')]]),
      sel('pressTriple', t('Triple press'), [['prev', t('Previous song')], ['next', t('Next song')], ['ff', t('Fast-forward')], ['toggle', t('Play / pause')], ['none', t('Nothing')]]),
    ] },
    { id: 'remote', icon: 'phone', title: t('Mobile remote'), items: remoteSettingsItems() },
    { id: 'advanced', icon: 'gear', title: t('Advanced'), items: [
      sel('autoBackup', t('Automatic backup'), [['off', t('Off')], ['day', t('Daily')], ['week', t('Weekly')], ['month', t('Monthly')]]),
      custom(t('Backup folder'), null, () => dirField('backupDir'), true),
      custom(t('Backup / Restore'), null, () => h('button', { class: 'btn sm', onclick: openBackup }, t('Open…'))),
      sel('autoCSV', t('Export "Most played" to CSV automatically'), [['off', t('Off')], ['week', t('Weekly')], ['month', t('Monthly')], ['year', t('Yearly')]]),
      custom(t('CSV folder'), null, () => dirField('csvDir'), true),
      custom(t('Clean library database'), t('Remove deleted songs from playlists, favorites and history'), () => h('button', { class: 'btn sm', onclick: openDbClean }, t('Clean…'))),
      nbr('closeIdleMin', t('Close Tonada after being idle for'), 0, 600, 5, t('minutes (0 = never)')),
      txt('searchEngine', t('Web search URL'), t('The query is appended'), '300px'),
      txt('artQuery', t('Album art search'), t('<ar> artist, <al> album, <t> title'), '300px'),
      txt('lyricsQuery', t('Lyrics search'), null, '300px'),
      custom(t('Uninstall Tonada'), t('Opens the uninstaller. You can also choose to delete all your data (library, playlists, settings, history and cache).'), () => h('button', { class: 'btn sm danger', disabled: !S.caps.canUninstall, title: S.caps.canUninstall ? '' : t('Only available when installed with the installer'), onclick: async () => { if (await confirmBox(t('Tonada will close and the uninstaller will open. Continue?'), t('Uninstall'), true)) { try { await api.post('/api/uninstall', {}); } catch (e) { toast(e.message, true); } } } }, ic('trash', 'sm'), t('Uninstall…'))),
      custom(t('Restore defaults'), t('Resets all settings (not playlists or history)'), () => h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmBox(t('Reset all settings to their defaults?'), t('Reset'), true)) { const keep = { folders: S.set.folders }; S.set = { ...DEFAULTS, ...keep }; saveSettings(); KV.flush('settings').then(() => location.reload()); } } }, t('Reset…'))),
    ] },
  ];
}

function openSettings() {
  const reg = settingsRegistry();
  let sec = S.misc.setSec || 'appearance', q = '';
  const content = h('div', { class: 'set-content' });
  const nav = h('div', { class: 'set-nav' });
  const row = it => h('div', { class: 'setrow', style: it.wide ? { flexWrap: 'wrap' } : null }, h('div', { class: 'lbl', style: it.wide ? { flex: '1 1 100%' } : null }, h('b', null, it.label), it.desc ? h('small', null, it.desc) : null), it.ctl());
  const draw = () => {
    nav.replaceChildren(...reg.map(s => h('button', { class: 'nav' + (sec === s.id && !q ? ' on' : ''), onclick: () => { sec = s.id; S.misc.setSec = sec; q = ''; search.value = ''; draw(); } }, ic(s.icon), h('span', null, s.title))));
    content.replaceChildren();
    if (q) {
      const nq = norm(q); let n = 0;
      for (const s of reg) { const hits = s.items.filter(it => norm(it.label + ' ' + (it.desc || '')).includes(nq)); if (!hits.length) continue; content.append(h('div', { class: 'sectionh', style: { padding: '16px 0 4px' } }, s.title), ...hits.map(row)); n += hits.length; }
      if (!n) content.append(emptyState(t('No settings found')));
    } else { const s = reg.find(x => x.id === sec) || reg[0]; content.append(h('div', { class: 'sectionh', style: { padding: '16px 0 4px' } }, s.title), ...s.items.map(row)); }
    content.scrollTop = 0;
  };
  const search = h('input', { type: 'text', placeholder: t('Search settings'), style: { width: '100%' }, oninput: debounce(e => { q = e.target.value.trim(); draw(); }, 120) });
  const d = dialog({ title: t('Settings'), cls: 'xwide settings', body: h('div', { class: 'set-outer' }, h('div', { style: { padding: '0 0 10px' } }, search), h('div', { class: 'set-box' }, nav, content)), buttons: [{ label: t('Close'), primary: true }], onClose: () => { saveMisc(); } });
  draw();
}
