'use strict';
/* Tonada – dialogs: song info, tag editor, lyrics editor, equalizer, sleep timer, speed/pitch, file operations */

function songInfo(tr) {
  dialog({ title: tr.t, cls: 'wide', body: h('dl', { class: 'infogrid', style: { padding: 0 } }, infoRows(tr).map(([k, v]) => [h('dt', null, k), h('dd', null, '' + v)])), buttons: [{ label: t('Show in file explorer'), run: () => { api.post('/api/reveal', { path: tr.p }); return false; }, keep: true }, { label: t('Close'), primary: true }] });
}

/* release a track's file handle before rewriting it */
async function releaseTracks(ids) {
  const set = new Set(ids), was = { cur: null };
  if (!P.started) return was;
  const cur = P.track && set.has(P.track.id) ? P.track : null;
  if (cur) { was.cur = { id: cur.id, time: P.time, playing: P.playing }; P.pause(true); }
  for (const d of Engine.decks) if (d.track && set.has(d.track.id)) { d.el.removeAttribute('src'); d.el.load(); d.track = null; }
  P.preloaded = null; await sleep(200);
  return was;
}
async function restoreAfter(was) {
  if (was && was.cur) { const q = P.q; if (q) { q.curId = was.cur.id; await P.loadCurrent(was.cur.playing, was.cur.time); } }
}
function applyUpdatedTracks(list) {
  for (const nt of list) {
    const i = S.tracks.findIndex(x => x.id === nt.id);
    if (i >= 0) S.tracks[i] = nt; else if (S.adhoc.has(nt.id)) S.adhoc.set(nt.id, nt);
  }
  rebuildIndex();
  if (P.track) { const nt = S.byId.get(P.track.id); if (nt) P.track = nt; }
  bus.emit('track');
}

/* ---------- tag editor ---------- */
async function openTagEditor(trs) {
  const editable = trs.filter(x => x.ed);
  if (!editable.length) { infoBox(t('This file-format is not supported by the Tag Editor.')); return; }
  const single = editable.length === 1 ? editable[0] : null;
  let det = null;
  if (single) { try { det = await api.get('/api/tags/' + single.id); } catch (e) { toast(e.message, true); return; } }
  const common = k => { const v = new Set(editable.map(x => x[k] ?? '')); return v.size === 1 ? [...v][0] : ''; };
  const touched = new Set(); const vals = {};
  const mkInput = (key, label, tk, o = {}) => {
    const initial = single ? (det.track[tk] ?? '') : common(tk);
    const el = o.area ? h('textarea', { value: o.initial ?? initial, placeholder: single ? '' : t('(keep)'), rows: o.rows || 5 }) : h('input', { type: o.num ? 'number' : 'text', value: o.initial ?? initial, placeholder: single ? '' : t('(keep)') });
    el.addEventListener('input', () => touched.add(key)); vals[key] = el;
    return [h('label', null, label), el];
  };
  const rows = [];
  if (single) rows.push(...mkInput('title', t('Title'), 't'));
  rows.push(...mkInput('artist', t('Artist'), 'ar'), ...mkInput('album', t('Album'), 'al'), ...mkInput('albumArtist', t('Album artist'), 'aa'), ...mkInput('composer', t('Composer'), 'c'), ...mkInput('genre', t('Genre'), 'g'), ...mkInput('year', t('Year'), 'y', { num: true }));
  if (single) rows.push(...mkInput('track', t('Track'), 'tn', { num: true }));
  rows.push(...mkInput('disc', t('Disc number'), 'dn', { num: true }));
  if (single) {
    rows.push(...mkInput('comment', t('Comment'), '_', { initial: det.comment || '', area: true, rows: 2 }));
    rows.push(...mkInput('lyrics', t('Lyrics'), '_', { initial: det.lyrics || '', area: true, rows: 5 }));
    rows.push(h('label', null, t('Synchronized lyrics (LRC)')), h('div', null, (vals.synced = h('textarea', { rows: 4, value: det.synced || '', placeholder: '[00:12.50] …', style: { width: '100%' } })), h('div', { style: { marginTop: '6px' } }, h('button', { class: 'btn sm', onclick: () => { dlgRef.close(); openLyricsEditor(single); } }, ic('pen', 'sm'), t('Create / edit synchronized lyrics')))));
    vals.synced.addEventListener('input', () => touched.add('synced'));
  }
  // album art
  let newArt = null, removeArt = false;
  const artBox = h('div', { class: 'thumb', style: { width: '120px', height: '120px', borderRadius: '12px' } });
  const drawArt = () => { artBox.replaceChildren(); if (removeArt) { artBox.append(ic('music')); return; } if (newArt) { artBox.append(h('img', { src: newArt })); return; } const u = artUrl(editable[0], 240); if (u && (editable[0].art || S.set.folderArt)) { const im = h('img', { src: u }); im.onerror = () => { im.remove(); artBox.append(ic('music')); }; artBox.append(im); } else artBox.append(ic('music')); };
  drawArt();
  const pickArt = async () => {
    const p = await filePicker({ mode: 'file', title: t('Select Album Art'), exts: 'jpg,jpeg,png,webp,gif,bmp', start: S.caps.documents });
    if (!p) return;
    try { const b = await (await fetch('/api/file?path=' + encodeURIComponent(p))).blob(); newArt = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(b); }); removeArt = false; drawArt(); } catch (e) { toast(e.message, true); }
  };
  const artRow = h('div', { style: { display: 'flex', gap: '16px', alignItems: 'center', marginBottom: '14px' } }, artBox, h('div', { class: 'actions', style: { flexDirection: 'column', alignItems: 'flex-start' } },
    h('button', { class: 'btn sm', onclick: pickArt }, ic('ul', 'sm'), t('Select Album Art')),
    h('button', { class: 'btn sm', onclick: () => webSearch(S.set.artQuery, editable[0]) }, ic('search', 'sm'), t('Search Album Art')),
    h('button', { class: 'btn sm danger', onclick: () => { removeArt = true; newArt = null; drawArt(); } }, ic('trash', 'sm'), t('Remove album art'))));
  const skipped = trs.length - editable.length;
  const body = h('div', null, artRow, skipped ? h('p', { style: { color: 'var(--danger)', marginBottom: '8px' } }, `${skipped} ${t('songs cannot be edited (unsupported format)')}`) : null, h('div', { class: 'form' }, rows), single ? null : h('p', { style: { color: 'var(--fg3)', marginTop: '10px' } }, `${t('Only the fields you change will be applied to all')} ${editable.length} ${t('songs')}.`));
  const dlgRef = dialog({
    title: single ? t('Tag editor') : `${t('Tag editor')} · ${editable.length} ${t('songs')}`, cls: 'wide', body, buttons: [{ label: t('Cancel') }, {
      label: t('Save'), primary: true, run: async (d) => {
        const fields = {}; for (const k of touched) { const v = vals[k].value; fields[k] = v; }
        if (!Object.keys(fields).length && !newArt && !removeArt) return;
        const ids = editable.map(x => x.id);
        const was = await releaseTracks(ids);
        let r; try { r = await api.post('/api/tags/save', { ids, fields, art: newArt || '', artRemove: removeArt && !newArt }); } catch (e) { toast(e.message, true); await restoreAfter(was); return false; }
        applyUpdatedTracks(r.tracks || []);
        await restoreAfter(was);
        const errs = Object.keys(r.errors || {}).length;
        toast(errs ? `${errs} ${t('files could not be saved')}: ${Object.values(r.errors)[0]}` : t('Tags saved'), !!errs);
        if (NP.open) npBody();
      }
    }]
  });
}

/* ---------- lyrics editor (LRC) ---------- */
async function openLyricsEditor(tr) {
  let L; try { L = await loadLyrics(tr); } catch { L = { sources: [], pick: null }; }
  const dir = dirName(tr.p), base = baseName(tr.p).replace(/\.[^.]+$/, '');
  const lrcPath = (L.sources.find(s => s.path) || {}).path || joinPath(dir, base + '.lrc');
  const ta = h('textarea', { rows: 16, style: { width: '100%', fontFamily: 'Consolas,monospace', lineHeight: 1.5 }, value: (L.pick && L.pick.text) || '', placeholder: t('One line per row. Use "Stamp line" while the song plays to add [mm:ss.xx] timestamps.') });
  const stamp = () => {
    const v = ta.value, pos = ta.selectionStart; let s = v.lastIndexOf('\n', pos - 1) + 1, e = v.indexOf('\n', pos); if (e < 0) e = v.length;
    const line = v.slice(s, e).replace(/^(\[\d+:\d+(?:[.:]\d+)?\])+\s*/, '');
    const tag = formatLRC(P.track && P.track.id === tr.id ? P.time : 0);
    ta.value = v.slice(0, s) + tag + line + v.slice(e);
    const next = ta.value.indexOf('\n', s) + 1 || ta.value.length; ta.setSelectionRange(next, next); ta.focus();
  };
  ta.addEventListener('keydown', e => { if (e.key === 'F8' || (e.ctrlKey && e.key === 'Enter')) { e.preventDefault(); stamp(); } });
  const info = h('p', { style: { color: 'var(--fg3)', marginBottom: '8px' } }, t('Play the song, put the cursor in a line and press F8 (or Stamp line) when it is sung. The cursor moves to the next line.'));
  const tools = h('div', { class: 'actions', style: { marginBottom: '8px' } },
    h('button', { class: 'btn sm', onclick: () => { if (!P.track || P.track.id !== tr.id) P.playTracks([tr], tr.id, { name: tr.t, key: 'one:' + tr.id }); else P.toggle(); } }, ic('play', 'sm'), t('Play / Pause')),
    h('button', { class: 'btn sm primary', onclick: stamp }, ic('clock', 'sm'), t('Stamp line'), h('span', { class: 'kbd' }, 'F8')),
    h('button', { class: 'btn sm', onclick: () => P.seekBy(-5) }, ic('rewind', 'sm'), '5s'), h('button', { class: 'btn sm', onclick: () => P.seekBy(5) }, ic('ff', 'sm'), '5s'),
    h('button', { class: 'btn sm', onclick: () => { ta.value = ta.value.replace(/^(\[\d+:\d+(?:[.:]\d+)?\])+\s*/gm, ''); } }, t('Remove timestamps')));
  dialog({
    title: `${t('Lyrics')} · ${tr.t}`, cls: 'wide', body: h('div', null, info, tools, ta), buttons: [
      { left: h('small', { style: { color: 'var(--fg3)' } }, baseName(lrcPath)) },
      { label: t('Cancel') },
      { label: t('Save as .lrc file'), run: async () => { try { await api.post('/api/lyrics/save', { path: lrcPath, text: ta.value }); toast(t('Saved')); if (NP.open && NP.tab === 'lyrics') npBody(); } catch (e) { toast(e.message, true); return false; } } },
      ...(tr.ed ? [{ label: t('Save in song tags'), primary: true, run: async () => {
        const synced = parseLRCClient(ta.value).length >= 2; const was = await releaseTracks([tr.id]);
        try { const f = synced ? { synced: ta.value, lyrics: ta.value.replace(/^(\[\d+:\d+(?:[.:]\d+)?\])+\s*/gm, '') } : { lyrics: ta.value }; const r = await api.post('/api/tags/save', { ids: [tr.id], fields: f }); applyUpdatedTracks(r.tracks || []); toast(t('Tags saved')); } catch (e) { toast(e.message, true); }
        await restoreAfter(was); if (NP.open && NP.tab === 'lyrics') npBody();
      } }] : []),
    ]
  });
}
function formatLRC(sec) { sec = Math.max(0, sec); const m = Math.floor(sec / 60), s = sec - m * 60; return `[${pad(m)}:${s.toFixed(2).padStart(5, '0')}]`; }

/* ---------- equalizer ---------- */
function eqKey() { return S.misc.deviceKey || 'default'; }
function eqProfile() { const d = S.eq.devices[eqKey()]; return d || S.eq.base; }
function applyEq() { if (Engine.ready) Engine.applyProfile(eqProfile()); KV.set('eq', S.eq, 800); }
function interpGains(gains, fromFreqs, toFreqs) {
  const lf = fromFreqs.map(Math.log);
  return toFreqs.map(f => { const x = Math.log(f); if (x <= lf[0]) return gains[0]; if (x >= lf[lf.length - 1]) return gains[gains.length - 1]; let i = 0; while (lf[i + 1] < x) i++; const k = (x - lf[i]) / (lf[i + 1] - lf[i]); return +(gains[i] * (1 - k) + gains[i + 1] * k).toFixed(1); });
}
function fmtHz(f) { return f >= 1000 ? (f / 1000) + 'k' : '' + f; }
async function openEqualizer() {
  await P.init();
  const outs = await Engine.outputs();
  let p = eqProfile();
  const body = h('div');
  const draw = () => {
    p = eqProfile(); body.replaceChildren();
    const sw = (checked, on) => h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked, onchange: e => on(e.target.checked) }), h('span'));
    const names = [...Object.keys(PRESET10), ...S.eq.presets.map(x => x.name)];
    const preset = h('select', { onchange: e => { const n = e.target.value; const cu = S.eq.presets.find(x => x.name === n); if (cu) { p.gains[p.bands] = cu.bands === p.bands ? cu.gains.slice() : interpGains(cu.gains, EQ_FREQS[cu.bands], EQ_FREQS[p.bands]); p.preamp = cu.preamp || 0; p.bass = cu.bass || 0; } else { p.gains[p.bands] = resamplePreset(PRESET10[n], p.bands); } p.preset = n; applyEq(); draw(); } },
      h('option', { value: '', disabled: true, selected: !names.includes(p.preset) }, t('Custom')), ...names.map(n => h('option', { value: n, selected: p.preset === n }, PRESET10[n] ? t(n) : '★ ' + n)));
    const bandsSel = h('select', { onchange: e => { p.bands = +e.target.value; applyEq(); draw(); } }, [3, 5, 10, 15, 31].map(n => h('option', { value: n, selected: p.bands === n }, `${n} ${t('bands')}`)));
    body.append(h('div', { class: 'field-row', style: { marginBottom: '8px', flexWrap: 'wrap' } }, h('b', null, t('Equalizer')), sw(p.on, v => { p.on = v; applyEq(); }), preset, bandsSel,
      h('button', { class: 'btn sm', onclick: async () => { const n = await promptBox(t('Save preset'), p.preset && !PRESET10[p.preset] ? p.preset : '', t('Preset name')); if (!n) return; S.eq.presets = S.eq.presets.filter(x => x.name !== n); S.eq.presets.push({ name: n, bands: p.bands, gains: p.gains[p.bands].slice(), preamp: p.preamp, bass: p.bass }); p.preset = n; applyEq(); draw(); } }, ic('check', 'sm'), t('Save preset')),
      S.eq.presets.some(x => x.name === p.preset) ? h('button', { class: 'btn sm danger', onclick: () => { S.eq.presets = S.eq.presets.filter(x => x.name !== p.preset); p.preset = ''; applyEq(); draw(); } }, ic('trash', 'sm'), t('Delete this preset')) : null,
      h('button', { class: 'btn sm', onclick: () => { Object.assign(p, newEqProfile(), { on: p.on, bands: p.bands }); applyEq(); draw(); } }, ic('rot', 'sm'), t('Reset'))));
    const wrap = h('div', { class: 'eqwrap' });
    EQ_FREQS[p.bands].forEach((f, i) => {
      const lab = h('small', null, '0');
      const r = h('input', { type: 'range', min: -15, max: 15, step: 0.5, value: p.gains[p.bands][i] || 0, oninput: e => { p.gains[p.bands][i] = +e.target.value; lab.textContent = e.target.value; p.preset = ''; applyEq(); } });
      lab.textContent = r.value; wrap.append(h('div', { class: 'eqb' }, lab, r, h('small', null, fmtHz(f))));
    });
    body.append(wrap);
    const slider = (label, min, max, step, val, on, fmt) => { const v = h('span', { style: { minWidth: '58px', textAlign: 'right', color: 'var(--fg2)' } }, fmt(val)); const r = rangeEl({ min, max, step, value: val, oninput: x => { v.textContent = fmt(x); on(x); } }); return [h('label', null, label), h('div', { class: 'field-row' }, r, v)]; };
    const db = x => (x > 0 ? '+' : '') + x + ' dB';
    body.append(h('div', { class: 'form', style: { marginTop: '10px' } },
      ...slider(t('Pre-amp'), -12, 12, 0.5, p.preamp, v => { p.preamp = v; applyEq(); }, db),
      ...slider(t('Bass boost'), 0, 15, 0.5, p.bass, v => { p.bass = v; applyEq(); }, db),
      ...slider(t('Virtualizer'), 0, 1, 0.05, p.virt, v => { p.virt = v; applyEq(); }, v => Math.round(v * 100) + '%'),
      ...slider(t('Audio channel balance'), -1, 1, 0.05, S.set.balance || 0, v => { setSetting('balance', v); Engine.setBalance(v); }, v => v === 0 ? 'C' : (v < 0 ? 'L ' : 'R ') + Math.round(Math.abs(v) * 100))));
    const r = p.reverb;
    body.append(h('div', { class: 'setsec' }, t('Reverb effects')), h('div', { class: 'field-row' }, sw(r.on, v => { r.on = v; applyEq(); }), h('span', null, t('Enable reverb'))),
      h('div', { class: 'form', style: { marginTop: '8px' } },
        ...slider(t('Decay time'), 0.3, 6, 0.1, r.decay, v => { r.decay = v; applyEq(); }, v => v.toFixed(1) + ' s'),
        ...slider(t('Reverb delay'), 0, 100, 1, r.delay, v => { r.delay = v; applyEq(); }, v => v + ' ms'),
        ...slider(t('Decay HF ratio'), 0.1, 1, 0.05, r.hf, v => { r.hf = v; applyEq(); }, v => Math.round(v * 100) + '%'),
        ...slider(t('Reverb level'), 0, 1, 0.05, r.level, v => { r.level = v; applyEq(); }, v => Math.round(v * 100) + '%')));
    // output device
    const devSel = h('select', { onchange: async e => { const id = e.target.value; const o = outs.find(x => x.id === id); S.eq.sink = id; S.misc.deviceKey = o ? (o.label || id) : 'default'; saveMisc(); await Engine.setSink(id); applyEq(); draw(); } }, h('option', { value: 'default' }, t('System default')), ...outs.filter(o => o.id !== 'default').map(o => h('option', { value: o.id, selected: S.eq.sink === o.id }, o.label)));
    const sep = !!S.eq.devices[eqKey()];
    body.append(h('div', { class: 'setsec' }, t('Output device')), h('div', { class: 'field-row', style: { flexWrap: 'wrap' } }, devSel,
      h('label', { class: 'field-row' }, sw(sep, v => { if (v) S.eq.devices[eqKey()] = JSON.parse(JSON.stringify(S.eq.base)); else delete S.eq.devices[eqKey()]; applyEq(); draw(); }), h('span', null, t('Separate equalizer for this device')))),
      h('small', { style: { color: 'var(--fg3)' } }, `${t('Current device')}: ${eqKey()}`));
  };
  draw();
  dialog({ title: t('Equalizer'), cls: 'wide', body, buttons: [{ label: t('Close'), primary: true }] });
}

/* ---------- sleep timer ---------- */
function openSleepTimer() {
  const body = h('div'); let timer = null;
  const fade = h('input', { type: 'checkbox', checked: S.set.sleepFade });
  const phone = document.documentElement.classList.contains('android');
  const endSel = h('select', null, [['pause', t('Stop playback')], ['quit', t('Stop and close Tonada')], ...(S.caps.power ? [['sleep', t('Stop and put the computer to sleep')], ['shutdown', t('Stop and shut down the computer')]] : [])].map(([v, l]) => h('option', { value: v, selected: (S.misc.sleepEnd || 'pause') === v }, l)));
  const start = cfg => { S.misc.sleepEnd = endSel.value; saveMisc(); P.setSleep({ ...cfg, fade: fade.checked, end: endSel.value }); setSetting('sleepFade', fade.checked); toast(t('Sleep timer set')); d.close(); };
  const endTxt = s => ({ quit: ' · ' + t('close Tonada'), sleep: ' · ' + t('computer sleep'), shutdown: ' · ' + t('shut down') }[s.end] || '');
  const describe = s => (({ min: `${s.value} min`, clock: `${t('at')} ${s.value}`, songs: `${s.value} ${t('songs')}`, after: t('After this song') }[s.kind] || '') + endTxt(s));
  const draw = () => {
    body.replaceChildren();
    if (P.sleep) {
      const s = P.sleep; const left = s.endAt ? Math.max(0, (s.endAt - Date.now()) / 1000) : null;
      const lab = h('b', null, left != null ? fmtTime(left) : s.kind === 'songs' ? `${s.left} ${t('songs left')}` : t('After this song'));
      timer = setInterval(() => { if (!P.sleep) { clearInterval(timer); return; } if (P.sleep.endAt) lab.textContent = fmtTime(Math.max(0, (P.sleep.endAt - Date.now()) / 1000)); }, 500);
      body.append(h('div', { class: 'tile', style: { display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '12px' } }, ic('moon'), h('div', { style: { flex: 1 } }, t('Tonada will stop in'), ' ', lab), h('button', { class: 'btn sm', onclick: () => { P.setSleep(null); draw(); } }, t('Reset timer'))));
    }
    const min = h('input', { type: 'number', min: 1, max: 1440, value: S.misc.sleepMin || 30, style: { width: '90px' } });
    const clock = h('input', { type: 'time', value: S.misc.sleepClock || '23:00', style: { width: '120px' } });
    const nsongs = h('input', { type: 'number', min: 1, max: 999, value: S.misc.sleepSongs || 3, style: { width: '90px' } });
    body.append(h('div', { class: 'setsec', style: { paddingTop: 0 } }, t('When the time is up')), endSel,
      h('div', { class: 'setsec' }, t('Stop after')),
      h('div', { class: 'chips', style: { padding: 0 } }, [5, 10, 15, 30, 45, 60, 90].map(m => h('span', { class: 'chip', onclick: () => start({ kind: 'min', value: m }) }, `${m} min`))),
      h('div', { class: 'form', style: { gridTemplateColumns: '200px 1fr', marginTop: '10px' } },
        h('label', null, t('Stop after N minutes')), h('div', { class: 'field-row' }, min, h('button', { class: 'btn sm primary', onclick: () => { S.misc.sleepMin = +min.value; saveMisc(); start({ kind: 'min', value: +min.value || 30 }); } }, t('Start'))),
        h('label', null, t('Stop after hh:mm time')), h('div', { class: 'field-row' }, clock, h('button', { class: 'btn sm primary', onclick: () => { S.misc.sleepClock = clock.value; saveMisc(); start({ kind: 'clock', value: clock.value }); } }, t('Start'))),
        h('label', null, t('Stop after N songs')), h('div', { class: 'field-row' }, nsongs, h('button', { class: 'btn sm primary', onclick: () => { S.misc.sleepSongs = +nsongs.value; saveMisc(); start({ kind: 'songs', value: +nsongs.value || 1 }); } }, t('Start'))),
        h('label', null, t('Stop after this song')), h('div', null, h('button', { class: 'btn sm primary', onclick: () => start({ kind: 'after' }) }, t('Start')))),
      h('label', { class: 'field-row', style: { marginTop: '14px' } }, fade, h('span', null, t('Gradually fade out volume of the last song'))));
    const hist = S.misc.sleepHist || [];
    if (hist.length) body.append(h('div', { class: 'setsec' }, t('Sleep timer history')), h('div', { class: 'chips', style: { padding: 0 } }, hist.map(x => h('span', { class: 'chip', onclick: () => start(x) }, describe(x)))));
  };
  const d = dialog({ title: t('Sleep timer'), cls: 'wide', body, onClose: () => clearInterval(timer), buttons: [{ label: t('Close'), primary: true }] });
  draw();
}

/* ---------- speed & pitch ---------- */
function openSpeedDialog(tr) {
  tr = tr || P.track; if (!tr) return;
  const isCur = P.track && P.track.id === tr.id;
  let perSong = S.set.perSongSpeed; let speed = (perSong && trackPref(tr.id).speed) || S.misc.speed || 1;
  const body = h('div');
  const draw = () => {
    body.replaceChildren();
    const num = h('input', { type: 'number', min: 0.25, max: 4, step: 0.0001, value: speed, style: { width: '110px' }, onchange: e => { speed = clamp(+e.target.value || 1, .25, 4); apply(); draw(); } });
    const r = rangeEl({ min: 0.25, max: 4, step: 0.01, value: speed, oninput: v => { speed = v; num.value = v; apply(); } });
    const pr = rangeEl({ min: -12, max: 12, step: 0.1, value: P.pitch, oninput: v => { P.setPitch(+v.toFixed(1)); pl.textContent = (v > 0 ? '+' : '') + v.toFixed(1) + ' st'; } });
    const pl = h('span', { style: { minWidth: '70px', textAlign: 'right' } }, (P.pitch > 0 ? '+' : '') + P.pitch.toFixed(1) + ' st');
    body.append(h('div', { class: 'form', style: { gridTemplateColumns: '120px 1fr' } }, h('label', null, t('Play speed')), h('div', { class: 'field-row' }, r, num, '×'), h('label', null, t('Pitch')), h('div', { class: 'field-row' }, pr, pl)),
      h('div', { class: 'chips', style: { padding: '12px 0 0' } }, [0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2].map(v => h('span', { class: 'chip' + (speed === v ? ' on' : ''), onclick: () => { speed = v; apply(); draw(); } }, '×' + v))),
      h('label', { class: 'field-row', style: { marginTop: '14px' } }, h('input', { type: 'checkbox', checked: perSong, onchange: e => { perSong = e.target.checked; setSetting('perSongSpeed', perSong); apply(); } }), h('span', null, t('Remember play speed for this song only'))),
      !S.set.perSongSpeed && false ? null : null);
    if (!Engine.pitchOk && Engine.ready) body.append(h('p', { style: { color: 'var(--danger)', marginTop: '8px' } }, t('Pitch shifting is not available on this system.')));
  };
  const apply = () => {
    if (perSong) { if (speed === 1) delete trackPref(tr.id).speed; else trackPref(tr.id).speed = speed; savePrefs(); }
    else { S.misc.speed = speed; saveMisc(); }
    if (isCur) P.applyAdv(); bus.emit('speed');
  };
  draw();
  dialog({ title: `${t('Play speed and Pitch')} · ${tr.t}`, cls: 'wide', body, buttons: [{ label: t('Reset'), run: () => { speed = 1; P.setPitch(0); apply(); draw(); return false; }, keep: true }, { label: t('Close'), primary: true }] });
}

/* ---------- file operations ---------- */
async function fileOpToFolder(op, trs) {
  const dest = await filePicker({ mode: 'folder', title: op === 'copy' ? t('Copy to a folder') : t('Move to a folder'), start: dirName(trs[0].p) });
  if (!dest) return;
  let was; if (op === 'move') was = await releaseTracks(trs.map(x => x.id));
  try {
    const r = await api.post('/api/fsop', { op, paths: trs.map(x => x.p), dest });
    toast(`${r.ok} ${op === 'copy' ? t('files copied') : t('files moved')}${r.errors.length ? ' · ' + r.errors.length + ' ' + t('errors') : ''}`, !!r.errors.length);
  } catch (e) { toast(e.message, true); }
  await rescan(true); if (was) { if (was.cur && !S.byId.has(was.cur.id)) { P.removeFromQueue([was.cur.id]); } else await restoreAfter(was); }
}
async function deleteFiles(trs) {
  if (!(await confirmBox(`${trs.length} ${t('files will be deleted permanently from storage. This cannot be undone.')}`, t('Delete permanently'), true))) return;
  const ids = trs.map(x => x.id);
  await releaseTracks(ids);
  try {
    const r = await api.post('/api/fsop', { op: 'delete', paths: trs.map(x => x.p) });
    toast(`${r.ok} ${t('files deleted')}${r.errors.length ? ' · ' + r.errors[0] : ''}`, !!r.errors.length);
  } catch (e) { toast(e.message, true); }
  S.queues.list.forEach(q => { q.ids = q.ids.filter(i => !ids.includes(i) || fileStillThere(i)); });
  await rescan(true);
  if (P.q && P.q.curId && !S.byId.has(P.q.curId)) { const q = P.q; const ord = orderOf(q).filter(i => S.byId.has(i)); q.ids = q.ids.filter(i => S.byId.has(i)); q.curId = ord[0] || null; await P.loadCurrent(false); }
  bus.emit('queue');
}
function fileStillThere(id) { return S.byId.has(id); }
