'use strict';
/* Tonada – library scan, opening files, audio cutter, ReplayGain tool, backup/restore, DB clean, most played, help */

/* ---------- scanning ---------- */
let _scanning = false;
async function rescan(force) {
  if (_scanning) return;
  const roots = S.set.folders || [];
  if (!roots.length) return;
  _scanning = true;
  const bar = () => $('#scanbar');
  try {
    await api.post('/api/scan', { roots, skipNomedia: S.set.skipNomedia, skipDot: S.set.skipDot, force: !!force });
    for (;;) {
      await sleep(350);
      const st = await api.get('/api/scan');
      if (bar()) bar().textContent = st.running ? `${t('Building the song library…')} ${st.done}/${st.found}` : `${Lib.visible.length} ${t('songs')}`;
      if (!st.running) break;
    }
    const prevGen = Lib.gen; await loadLibrary(); void prevGen;
    bus.emit('library');
  } catch (e) { toast(e.message, true); }
  _scanning = false;
}
/* ---------- automatic rescan: compare a cheap fingerprint of the music folders now and then ---------- */
let _fp = null, _fpBusy = false;
async function checkFolders() {
  if (!S.set.autoRescan || _scanning || _fpBusy || document.visibilityState !== 'visible') return;
  const roots = S.set.folders || []; if (!roots.length) return;
  _fpBusy = true;
  try {
    const r = await api.post('/api/fingerprint', { roots, excluded: S.set.excluded || [], skipDot: !!S.set.skipDot, skipNomedia: !!S.set.skipNomedia });
    if (!r || !r.fp) return;
    const changed = _fp !== null && r.fp !== _fp;
    _fp = r.fp;
    if (changed) { toast(t('Changes found in your music folders, updating the library…')); await rescan(false); }
  } catch { } finally { _fpBusy = false; }
}
function initAutoRescan() {
  setInterval(checkFolders, IS_PHONE ? 40000 : 60000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') setTimeout(checkFolders, 700); });
  window.addEventListener('focus', () => setTimeout(checkFolders, 700));
  setTimeout(checkFolders, 8000);   // baseline shortly after start (a start-up scan, if any, is skipped and checked next time)
}
async function addScanFolder() {
  const p = await filePicker({ mode: 'folder', title: t('Select the folders where you keep your audio files.'), start: S.caps.music });
  if (!p) return;
  if ((S.set.folders || []).some(f => sameDir(f, p))) { toast(t('That folder is already in the list'), true); return; }
  setSetting('folders', [...(S.set.folders || []), p]); await rescan(true); renderAll();
}

/* ---------- open files / folder ---------- */
function registerTracks(list) { list.forEach(x => { if (!S.byId.has(x.id)) { S.adhoc.set(x.id, x); S.byId.set(x.id, x); } }); }
async function openPaths(paths, name) {
  try {
    const r = await api.post('/api/adhoc', { paths });
    if (!r.tracks.length) { toast(t('No playable audio files found'), true); return; }
    registerTracks(r.tracks);
    await P.playTracks(r.tracks, null, { name: name || t('Opened files'), key: 'open:' + uid() });
  } catch (e) { toast(e.message, true); }
}
async function openFilesDialog() {
  const ps = await filePicker({ mode: 'file', multi: true, audio: true, title: t('Open files'), start: S.caps.music });
  if (ps && ps.length) openPaths(ps);
}
async function openFolderDialog() {
  const p = await filePicker({ mode: 'folder', title: t('Open folder'), start: S.caps.music });
  if (p) openPaths([p], baseName(p));
}
async function handleDrop(files) {
  const audio = [...files].filter(f => /\.(mp3|flac|ogg|oga|opus|m4a|m4b|aac|wav|aif|aiff|wma|ape|dsf|mp4|wv|mpc)$/i.test(f.name));
  if (!audio.length) { toast(t('No playable audio files found'), true); return; }
  toast(t('Loading…'));
  const tracks = [];
  for (const f of audio) { try { const r = await api.req('POST', '/api/upload?name=' + encodeURIComponent(f.name), f, true); tracks.push(r.track); } catch (e) { toast(e.message, true); } }
  if (tracks.length) { registerTracks(tracks); await P.playTracks(tracks, null, { name: t('Opened files'), key: 'open:' + uid() }); }
}

/* ---------- audio cutter ---------- */
async function decodeTrack(tr) {
  const ctx = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(2, 1, 44100);
  const get = async url => (await fetch(url)).arrayBuffer();
  try { return await ctx.decodeAudioData(await get(`/audio/${tr.id}`)); }
  catch { return await new (window.OfflineAudioContext)(2, 1, 44100).decodeAudioData(await get(`/audio/${tr.id}?tc=1`)); }
}
function encodeWAV(buf, a, b, fadeIn, fadeOut) {
  const sr = buf.sampleRate, ch = Math.min(2, buf.numberOfChannels), s0 = Math.floor(a * sr), s1 = Math.min(buf.length, Math.floor(b * sr)), n = s1 - s0;
  const out = new DataView(new ArrayBuffer(44 + n * ch * 2));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); out.setUint32(4, 36 + n * ch * 2, true); w(8, 'WAVEfmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, ch, true); out.setUint32(24, sr, true); out.setUint32(28, sr * ch * 2, true); out.setUint16(32, ch * 2, true); out.setUint16(34, 16, true); w(36, 'data'); out.setUint32(40, n * ch * 2, true);
  const data = []; for (let c = 0; c < ch; c++) data.push(buf.getChannelData(c));
  const fi = Math.floor(fadeIn * sr), fo = Math.floor(fadeOut * sr);
  let o = 44;
  for (let i = 0; i < n; i++) {
    let g = 1; if (fi && i < fi) g = i / fi; if (fo && i > n - fo) g = Math.min(g, (n - i) / fo);
    for (let c = 0; c < ch; c++) { const v = clamp(data[c][s0 + i] * g, -1, 1); out.setInt16(o, v < 0 ? v * 32768 : v * 32767, true); o += 2; }
  }
  return out.buffer;
}
async function openCutter(tr) {
  const body = h('div', null, h('div', { class: 'empty', style: { position: 'static', padding: '40px' } }, t('Decoding audio…')));
  const dlgC = dialog({ title: `${t('Audio cutter')} · ${tr.t}`, cls: 'wide', body, buttons: [{ label: t('Close'), primary: true }], onClose: () => { if (P.ab && P.ab.cutter) P.ab = null; } });
  let buf; try { buf = await decodeTrack(tr); } catch (e) { body.replaceChildren(h('p', null, t('Could not decode this file'))); return; }
  const dur = buf.duration; let a = 0, b = dur;
  const cv = h('canvas', { class: 'wave', width: 1000, height: 120, style: { cursor: 'ew-resize' } });
  const g = cv.getContext('2d'), W = 1000, H = 120;
  const peaks = new Float32Array(W); { const d0 = buf.getChannelData(0), step = Math.max(1, Math.floor(d0.length / W)); for (let i = 0; i < W; i++) { let m = 0; for (let j = i * step; j < Math.min(d0.length, (i + 1) * step); j += Math.max(1, step >> 6)) { const v = Math.abs(d0[j]); if (v > m) m = v; } peaks[i] = m; } }
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#6c7bff';
  const parseT = s => { s = (s + '').trim(); const m = s.match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/); return m ? (+(m[1] || 0)) * 60 + parseFloat(m[2]) : NaN; };
  const fmtT = s => { const m = Math.floor(s / 60); return `${m}:${(s - m * 60).toFixed(3).padStart(6, '0')}`; };
  const inA = h('input', { type: 'text', value: fmtT(0), style: { width: '110px' } }), inB = h('input', { type: 'text', value: fmtT(dur), style: { width: '110px' } });
  const lenLab = h('span', { style: { color: 'var(--fg2)' } });
  const draw = () => {
    g.clearRect(0, 0, W, H); g.fillStyle = 'rgba(128,128,128,.15)'; g.fillRect(0, 0, W, H);
    const xa = a / dur * W, xb = b / dur * W;
    for (let i = 0; i < W; i++) { const inside = i >= xa && i <= xb; g.fillStyle = inside ? accent : 'rgba(150,150,150,.5)'; const hh = Math.max(1, peaks[i] * H * 0.95); g.fillRect(i, (H - hh) / 2, 1, hh); }
    g.fillStyle = '#fff'; g.fillRect(xa - 1, 0, 3, H); g.fillRect(xb - 1, 0, 3, H);
    if (P.track && P.track.id === tr.id) { const x = P.time / dur * W; g.fillStyle = 'rgba(255,255,255,.6)'; g.fillRect(x, 0, 1, H); }
    inA.value = fmtT(a); inB.value = fmtT(b); lenLab.textContent = `${t('Length')}: ${fmtT(b - a)}`;
  };
  let drag = null;
  cv.addEventListener('mousedown', e => { const r = cv.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * dur; drag = Math.abs(x - a) < Math.abs(x - b) ? 'a' : 'b'; mv(e); });
  const mv = e => { if (!drag) return; const r = cv.getBoundingClientRect(), x = clamp((e.clientX - r.left) / r.width * dur, 0, dur); if (drag === 'a') a = Math.min(x, b - 0.05); else b = Math.max(x, a + 0.05); draw(); };
  window.addEventListener('mousemove', mv); window.addEventListener('mouseup', () => { drag = null; });
  inA.onchange = () => { const v = parseT(inA.value); if (!isNaN(v)) a = clamp(v, 0, b - 0.05); draw(); }; inB.onchange = () => { const v = parseT(inB.value); if (!isNaN(v)) b = clamp(v, a + 0.05, dur); draw(); };
  const repl = h('input', { type: 'checkbox' });
  const fin = h('input', { type: 'number', min: 0, max: 10, step: 0.5, value: 0, style: { width: '70px' } }), fout = h('input', { type: 'number', min: 0, max: 10, step: 0.5, value: 0, style: { width: '70px' } });
  const fmtSel = h('select', null, h('option', { value: 'wav' }, 'WAV (16-bit)'), ...(S.caps.ffmpeg ? [h('option', { value: 'same' }, t('Same format as original'))] : []));
  const preview = async () => {
    if (!P.track || P.track.id !== tr.id) await P.playTracks([tr], tr.id, { name: tr.t, key: 'one:' + tr.id });
    P.ab = { a, b, cutter: true }; P.seek(a); P.play();
  };
  body.replaceChildren(h('p', { style: { color: 'var(--fg3)', marginBottom: '8px' } }, t('Drag the handles to choose the part to keep. Trim the start and end of a song, or extract a portion into a new file.')), cv,
    h('div', { class: 'field-row', style: { margin: '12px 0', flexWrap: 'wrap' } }, h('label', null, t('Start')), inA, h('label', null, t('End')), inB, lenLab, h('span', { class: 'spacer' }), h('button', { class: 'btn sm', onclick: preview }, ic('play', 'sm'), t('Preview selection')), h('button', { class: 'btn sm', onclick: () => { if (P.ab && P.ab.cutter) P.ab = null; P.pause(); } }, ic('pause', 'sm'))),
    h('div', { class: 'field-row', style: { flexWrap: 'wrap' } }, h('label', null, t('Fade in (s)')), fin, h('label', null, t('Fade out (s)')), fout, h('label', null, t('Format')), fmtSel),
    h('label', { class: 'field-row', style: { marginTop: '10px' } }, repl, h('span', null, t('Replace the original file (it will be deleted)'))));
  draw();
  const tick = setInterval(() => { if (!document.body.contains(cv)) { clearInterval(tick); return; } draw(); }, 200);
  const save = async () => {
    const name = baseName(tr.p).replace(/\.[^.]+$/, '') + ' (cut)';
    const same = fmtSel.value === 'same'; const ext = same ? (tr.p.match(/\.[^.]+$/) || ['.mp3'])[0] : '.wav';
    const p = await filePicker({ mode: 'save', title: t('Save as'), start: dirName(tr.p), defaultName: name + ext });
    if (!p) return false;
    try {
      let res;
      if (same) res = await api.post('/api/cut', { id: tr.id, start: a, end: b, out: p });
      else { const wav = encodeWAV(buf, a, b, +fin.value || 0, +fout.value || 0); res = await api.req('POST', '/api/save?path=' + encodeURIComponent(p), wav, true); }
      toast(`${t('Saved')}: ${baseName(res.path)}`);
      if (repl.checked && res.path !== tr.p) { if (!(await confirmBox(t('The original file will be deleted and replaced by the new file.'), t('Replace'), true))) { rescan(false); return; } await releaseTracks([tr.id]); const dr = await api.post('/api/fsop', { op: 'delete', paths: [tr.p] }); if (dr.errors && dr.errors.length) toast(dr.errors[0], true); }
      await rescan(true); if (P.q && P.q.curId && !S.byId.has(P.q.curId)) { P.removeFromQueue([P.q.curId]); }
    } catch (e) { toast(e.message, true); return false; }
  };
  dlgC.foot.prepend(h('button', { class: 'btn primary', onclick: async () => { const r = await save(); if (r !== false) dlgC.close(); } }, ic('cut', 'sm'), t('Save selection as new file…')));
}

/* ---------- ReplayGain calculation tool ---------- */
function openRGTool(trs) {
  const rows = trs.map(tr => ({ tr, el: h('div', { class: 't2' }, S.rgcache[tr.id] ? `${S.rgcache[tr.id].tg} dB` : (tr.tg != null ? `${tr.tg} dB (${t('from tags')})` : '—')) }));
  const bar = h('div', { class: 'progress', style: { margin: '10px 0' } }, h('i', { style: { width: '0%' } }));
  const list = h('div', { style: { maxHeight: '40vh', overflow: 'auto' } }, rows.map(r => h('div', { class: 'row', style: { position: 'relative', height: '44px', padding: '0 4px' } }, h('div', { class: 'txt' }, h('div', { class: 't1' }, r.tr.t), h('div', { class: 't2' }, artistName(r.tr))), r.el)));
  let stop = false, running = false;
  const d = dialog({
    title: t('Calculate ReplayGain'), cls: 'wide', body: h('div', null, h('p', { style: { color: 'var(--fg3)' } }, t('Analyze audio files and calculate their ReplayGain (EBU R128, reference −18 LUFS). Results are stored in Tonada and used when ReplayGain mode is on.')), bar, list), onClose: () => { stop = true; },
    buttons: [{ label: t('Close') }, { label: t('Calculate'), primary: true, keep: true, run: async (dd) => {
      if (running) return; running = true; const btn = dd.foot.querySelector('.btn.primary'); btn.disabled = true;
      const lufs = {};
      for (let i = 0; i < rows.length && !stop; i++) {
        const r = rows[i]; r.el.textContent = t('Analyzing…');
        try { const res = await analyseReplayGain(r.tr.id); S.rgcache[r.tr.id] = res; lufs[r.tr.id] = res.lufs; r.el.textContent = `${res.tg > 0 ? '+' : ''}${res.tg} dB`; } catch { r.el.textContent = t('Error'); }
        bar.firstChild.style.width = ((i + 1) / rows.length * 100) + '%';
      }
      // album gain from energy mean of tracks sharing the album
      const byAlbum = new Map(); rows.forEach(r => { if (r.tr.al && lufs[r.tr.id] != null) (byAlbum.get(r.tr.al) || byAlbum.set(r.tr.al, []).get(r.tr.al)).push(r.tr.id); });
      for (const ids of byAlbum.values()) { if (ids.length < 2) continue; const L = 10 * Math.log10(ids.reduce((s, id) => s + Math.pow(10, lufs[id] / 10), 0) / ids.length); ids.forEach(id => { S.rgcache[id].ag = +(-18 - L).toFixed(2); }); }
      KV.set('rgcache', S.rgcache, 100); running = false; btn.disabled = false; toast(t('ReplayGain calculated'));
      if (P.track) P.deck.setRG(P.rgGain(P.track));
    } }]
  });
}

/* ---------- backup / restore ---------- */
function openBackup() {
  const body = h('div');
  const PARTS = { settings: t('Settings'), playlists: t('Playlists'), favorites: t('Favorites'), queues: t('Queues'), history: t('Play-counts (data for \'Most played\', \'Recently played\' lists)'), prefs: t('Per-song settings (play speed, lyrics source)'), eq: t('Equalizer'), misc: t('Other preferences'), rgcache: t('ReplayGain data') };
  const draw = () => {
    body.replaceChildren(
      h('p', { style: { color: 'var(--fg3)', marginBottom: '12px' } }, t('Backup Tonada\'s Playlists, Favorites, Play-count and Settings.')),
      h('div', { class: 'actions' },
        h('button', { class: 'btn primary', onclick: async () => { await Promise.all(Object.keys(KV.timers).map(n => KV.flush(n))); const stamp = new Date().toISOString().slice(0, 10); const p = await filePicker({ mode: 'save', title: t('Manual backup'), start: S.set.backupDir || S.caps.documents, defaultName: `Tonada-backup-${stamp}.zip` }); if (!p) return; try { await api.post('/api/backup/create', { path: p }); toast(t('Backup created successfully.')); } catch (e) { toast(e.message, true); } } }, ic('dl', 'sm'), t('Backup now')),
        h('button', { class: 'btn', onclick: restore }, ic('restore', 'sm'), t('Restore from a backup…'))),
      h('p', { style: { color: 'var(--fg3)', marginTop: '16px' } }, t('Automatic backup can be enabled in Settings › Advanced.')));
  };
  async function restore() {
    const p = await filePicker({ mode: 'file', title: t('Select a \'.zip\' file containing the backup'), exts: 'zip', start: S.set.backupDir || S.caps.documents });
    if (!p) return;
    let info; try { info = await api.get('/api/backup/inspect?path=' + encodeURIComponent(p)); } catch (e) { toast(t('An error occurred while reading backup!'), true); return; }
    const chosen = new Set(info.parts);
    const notes = h('input', { type: 'checkbox', checked: info.notes > 0, disabled: !info.notes });
    const bd = h('div', null, h('p', { style: { color: 'var(--fg3)', marginBottom: '8px' } }, t('Select what you want to restore.')),
      ...info.parts.map(k => h('label', { class: 'field-row', style: { padding: '5px 0' } }, h('input', { type: 'checkbox', checked: true, onchange: e => e.target.checked ? chosen.add(k) : chosen.delete(k) }), h('span', null, PARTS[k] || k))),
      h('label', { class: 'field-row', style: { padding: '5px 0' } }, notes, h('span', null, `${t('Bookmarks/Notes')} (${info.notes})`)));
    dialog({ title: t('Restore'), body: bd, buttons: [{ label: t('Cancel') }, { label: t('Restore'), primary: true, run: async () => { try { let n = 0; if (chosen.has('playlists')) { chosen.delete('playlists'); const pr = await restorePlaylistsDialog(p); if (pr && pr.chosen.length) { mergePlaylists(pr.chosen, pr.mode); await KV.flush('playlists'); n += pr.chosen.length; } } if (chosen.size || notes.checked) { const r = await api.post('/api/backup/restore', { path: p, parts: [...chosen], notes: notes.checked }); n += r.restored; } toast(`${t('Restored')}: ${n}`); setTimeout(() => location.reload(), 900); } catch (e) { toast(e.message, true); return false; } } }] });
  }
  draw();
  dialog({ title: t('Backup / Restore'), cls: 'wide', body, buttons: [{ label: t('Close'), primary: true }] });
}

/* ---------- DB clean ---------- */
function openDbClean() {
  const has = id => S.byId.has(id);
  const count = { pl: 0, fav: 0, hist: 0, q: 0 };
  S.playlists.forEach(p => count.pl += p.ids.filter(i => !has(i)).length);
  count.fav = [...S.favorites].filter(i => !has(i)).length;
  count.hist = S.history.filter(([i]) => !has(i)).length;
  S.queues.list.forEach(q => count.q += q.ids.filter(i => !has(i)).length);
  const total = count.pl + count.fav + count.hist + count.q;
  const body = h('div', null, h('p', { style: { color: 'var(--fg2)' } }, t('Songs that no longer exist in your library can be removed from your playlists, favorites, queues and play history.')),
    h('div', { class: 'kv', style: { marginTop: '12px' } }, [[t('Playlists'), count.pl], [t('Favorites'), count.fav], [t('Queues'), count.q], [t('Play history'), count.hist]].map(([k, v]) => h('div', { class: 'tile' }, h('b', null, v), h('small', null, k)))),
    !Lib.visible.length ? h('p', { style: { color: 'var(--danger)', marginTop: '12px' } }, t('Your library is empty. Scan your folders first, otherwise everything would be removed.')) : null);
  dialog({ title: t('Clean library database'), body, buttons: [{ label: t('Cancel') }, { label: t('Clean'), primary: true, run: () => {
    if (!Lib.visible.length || !total) return;
    S.playlists.forEach(p => p.ids = p.ids.filter(has)); savePlaylists();
    S.favorites = new Set([...S.favorites].filter(has)); saveFavs();
    S.history = S.history.filter(([i]) => has(i)); rebuildStats(); KV.set('history', S.history, 100);
    S.queues.list.forEach(q => { q.ids = q.ids.filter(has); q.shuf = null; if (!has(q.curId)) q.curId = q.ids[0] || null; }); saveQueues();
    toast(`${total} ${t('entries removed')}`); renderAll();
  } }] });
}

/* ---------- most played ---------- */
function csvEscape(v) { v = '' + v; return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
function mostPlayedCSV(rows, artists) {
  if (artists) return 'Rank,Artist,Plays,Percentage\n' + mostPlayedArtists(rows).map((a, i) => [i + 1, a.name, a.count, a.pct.toFixed(2) + '%'].map(csvEscape).join(',')).join('\n') + '\n';
  return 'Rank,Title,Artist,Album,Plays\n' + rows.map((r, i) => [i + 1, r.tr.t, r.tr.ar || '', r.tr.al || '', r.count].map(csvEscape).join(',')).join('\n') + '\n';
}
function openMostPlayed() {
  let period = S.misc.mpPeriod || 'all', view = 'songs';
  const body = h('div', { style: { display: 'flex', flexDirection: 'column', height: '64vh' } });
  const draw = () => {
    const rows = mostPlayed(period); body.replaceChildren();
    const sel = h('select', { onchange: e => { period = e.target.value; S.misc.mpPeriod = period; saveMisc(); draw(); } }, Object.entries(PERIODS).map(([k, v]) => h('option', { value: k, selected: k === period }, v[0])));
    const total = rows.reduce((s, r) => s + r.count, 0);
    body.append(h('div', { class: 'actions', style: { marginBottom: '8px' } }, sel, h('span', { class: 'chip' + (view === 'songs' ? ' on' : ''), onclick: () => { view = 'songs'; draw(); } }, t('Songs')), h('span', { class: 'chip' + (view === 'artists' ? ' on' : ''), onclick: () => { view = 'artists'; draw(); } }, t('Artists')),
      h('span', { class: 'spacer' }), h('small', { style: { color: 'var(--fg3)' } }, `${rows.length} ${t('songs')} · ${total} ${t('plays')}`),
      h('button', { class: 'btn sm', onclick: () => { const txt = view === 'artists' ? mostPlayedArtists(rows).slice(0, 25).map((a, i) => `${i + 1}. ${a.name} — ${a.count} (${a.pct.toFixed(1)}%)`).join('\n') : rows.slice(0, 25).map((r, i) => `${i + 1}. ${r.tr.t} — ${artistName(r.tr)} (${r.count})`).join('\n'); navigator.clipboard.writeText(`${PERIODS[period][0]}\n${txt}`).then(() => toast(t('Copied to clipboard.'))); } }, ic('copy', 'sm'), t('Copy')),
      h('button', { class: 'btn sm', onclick: async () => { const p = await filePicker({ mode: 'save', title: t('Export to CSV file'), start: S.set.csvDir || S.caps.documents, defaultName: `most-played-${period}${view === 'artists' ? '-artists' : ''}.csv` }); if (!p) return; await fetch('/api/save?path=' + encodeURIComponent(p), { method: 'POST', body: '﻿' + mostPlayedCSV(rows, view === 'artists') }); toast(t('Done')); } }, ic('dl', 'sm'), t('Export to CSV file')),
      h('button', { class: 'btn sm primary', onclick: () => { if (rows.length) { P.playTracks(rows.map(r => r.tr), null, { name: `${t('Most played')} · ${PERIODS[period][0]}`, key: 'mp:' + period }); } } }, ic('play', 'sm'), t('Play')),
      h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmBox(t('Clear playback history'), t('Clear'), true)) { clearHistory(); draw(); } } }, ic('trash', 'sm'))));
    const host = h('div', { style: { position: 'relative', flex: 1, minHeight: 0, border: '1px solid var(--line)', borderRadius: '10px', overflow: 'hidden' } }); body.append(host);
    if (!rows.length) { host.append(emptyState(t('No plays in this period yet'))); return; }
    if (view === 'songs') {
      const l = vlist({ items: rows, rowH: 52, render: (r, i) => h('div', { class: 'row', onclick: () => P.playTracks(rows.map(x => x.tr), r.tr.id, { name: `${t('Most played')} · ${PERIODS[period][0]}`, key: 'mp:' + period }) }, h('span', { class: 'meta', style: { minWidth: '30px' } }, i + 1), thumb(r.tr, 80, '', 'music'), h('div', { class: 'txt' }, h('div', { class: 't1' }, r.tr.t), h('div', { class: 't2' }, artistName(r.tr))), h('b', null, '×' + r.count)) });
      host.append(l.el);
    } else {
      const arts = mostPlayedArtists(rows), max = arts[0].count;
      const l = vlist({ items: arts, rowH: 48, render: (a, i) => h('div', { class: 'row' }, h('span', { class: 'meta', style: { minWidth: '30px' } }, i + 1), h('div', { class: 'txt' }, h('div', { class: 't1' }, a.name), h('div', { class: 'bar-h', style: { width: (a.count / max * 100) + '%', marginTop: '4px' } })), h('span', { class: 'meta', style: { minWidth: '90px' } }, `${a.count} · ${a.pct.toFixed(1)}%`)) });
      host.append(l.el);
    }
  };
  draw();
  dialog({ title: t('Most played'), cls: 'xwide', body, buttons: [{ label: t('Close'), primary: true }] });
}
async function runAutoExports() {
  const mode = S.set.autoCSV, dir = S.set.csvDir; if (mode === 'off' || !dir) return;
  const now = new Date(); let start, end, key;
  if (mode === 'week') { const d = new Date(now); d.setHours(0, 0, 0, 0); const dow = (d.getDay() + 6) % 7; end = new Date(d); end.setDate(d.getDate() - dow); start = new Date(end); start.setDate(end.getDate() - 7); key = 'w' + +start; }
  else if (mode === 'month') { end = new Date(now.getFullYear(), now.getMonth(), 1); start = new Date(end.getFullYear(), end.getMonth() - 1, 1); key = 'm' + +start; }
  else { end = new Date(now.getFullYear(), 0, 1); start = new Date(end.getFullYear() - 1, 0, 1); key = 'y' + +start; }
  const last = (S.misc.csvLast ||= {}); if (last[mode] === key) return;
  const rows = mostPlayed(null, start / 1000, end / 1000); last[mode] = key; saveMisc();
  if (!rows.length) return;
  const tag = start.toISOString().slice(0, 10);
  try {
    await fetch('/api/save?path=' + encodeURIComponent(joinPath(dir, `most-played-songs-${mode}-${tag}.csv`)), { method: 'POST', body: '﻿' + mostPlayedCSV(rows) });
    await fetch('/api/save?path=' + encodeURIComponent(joinPath(dir, `most-played-artists-${mode}-${tag}.csv`)), { method: 'POST', body: '﻿' + mostPlayedCSV(rows, true) });
    toast(t('Most played data exported to CSV'));
  } catch { }
}

/* ---------- help / about / welcome ---------- */
function openFAQ() {
  const Q = [
    [t('Why multiple queues?'), t('Tonada keeps up to 20 queues. Playing a song from any list creates (or reuses) a queue named after that list, so the queue you carefully prepared is never replaced by accident. Each queue remembers its own position.')],
    [t('How do I add my music?'), t('Open Settings › Library › Folders to scan, or use the folder button in the Folders tab. Songs are scanned in the background and re-checked when you press "Rescan library".')],
    [t('Which formats are supported?'), t('MP3, AAC/M4A, FLAC, OGG/Opus, WAV, AIFF and DSF play natively. WMA, APE, WavPack, MPC and other rare formats play if ffmpeg.exe is placed next to Tonada.exe (it is only used to convert them on the fly).')],
    [t('Which formats can I tag?'), t('The tag editor writes MP3 (ID3v2), FLAC and M4A/MP4 files. Other formats can still be played and read.')],
    [t('How do synchronized lyrics work?'), t('Put a .lrc file with the same name next to the song, or embed lyrics in the tags. You can also create them from the Lyrics tab: play the song and press F8 on every line.')],
    [t('What is the Equalizer’s per-device option?'), t('You can keep a different equalizer setup for each output device (speakers, headphones, Bluetooth).')],
    [t('Keyboard shortcuts'), t('Space: play/pause · ←/→: seek ∓5 s · Ctrl+←/→: previous/next · ↑/↓: volume · M: mute · S: shuffle · R: repeat · F: favorite · L: lyrics · Q: queue · N: Now playing · Ctrl+F: search · Esc: close.')],
    [t('Why can\'t I find some songs?'), t('Songs are hidden if their folder is in the excluded list, if they are shorter or longer than the duration limits in Settings › Library, or if the folder is not in "Folders to scan". Open More › Library information to see every excluded file and the reason.')],
    [t('Does Tonada send data anywhere?'), t('No. Everything runs locally; the only network access is the optional web search for lyrics or album art that opens in your browser when you ask for it.')],
  ];
  dialog({ title: t('Frequently asked questions (FAQs)'), cls: 'wide', body: h('div', null, Q.map(([q, a]) => h('details', { style: { padding: '10px 0', borderBottom: '1px solid var(--line)' } }, h('summary', { style: { cursor: 'pointer', fontWeight: 600 } }, q), h('p', { style: { color: 'var(--fg2)', marginTop: '6px', userSelect: 'text' } }, a)))), buttons: [{ label: t('Close'), primary: true }] });
}
function openAboutOld() {
  dialog({ title: 'Tonada', body: h('div', { style: { userSelect: 'text' } }, h('div', { style: { display: 'flex', gap: '14px', alignItems: 'center', marginBottom: '12px' } }, h('img', { src: 'icon.png', style: { width: '64px', borderRadius: '14px' } }), h('div', null, h('b', null, `Tonada ${S.caps.version || ''}`), h('div', { style: { color: 'var(--fg2)' } }, t('Music player for Windows')))),
    h('p', { style: { color: 'var(--fg2)' } }, t('Tonada is an independent desktop music player inspired by the feature set of the Android player Musicolet. It is a new implementation written from scratch and is not affiliated with or endorsed by its developers.')),
    h('p', { style: { color: 'var(--fg3)', marginTop: '10px' } }, `${t('Data folder')}: ${S.caps.dataDir || ''}`)), buttons: [{ label: t('Close'), primary: true }] });
}
function openWelcome() {
  let folders = [S.caps.music].filter(Boolean);
  const list = h('div'); const draw = () => { list.replaceChildren(...folders.map(f => h('div', { class: 'setrow' }, ic('folder', 'sm'), h('div', { class: 'lbl' }, f), h('button', { class: 'ib', onclick: () => { folders = folders.filter(x => x !== f); draw(); } }, ic('x', 'sm'))))); if (!folders.length) list.append(h('p', { style: { color: 'var(--fg3)', padding: '10px 0' } }, t('Minimum 1 folder is required'))); };
  draw();
  const d = dialog({
    title: t('Welcome to Tonada'), cls: 'wide', dismiss: false, body: h('div', null, h('p', { style: { color: 'var(--fg2)', marginBottom: '10px' } }, t('Select the folders where you keep your audio files.')), list, h('button', { class: 'btn sm', style: { marginTop: '10px' }, onclick: async () => { const p = await filePicker({ mode: 'folder', title: t('Add folder'), start: S.caps.music }); if (p && !folders.includes(p)) { folders.push(p); draw(); } } }, ic('folderplus', 'sm'), t('Add folder'))),
    buttons: [{ label: t('Start scanning'), primary: true, run: async () => { if (!folders.length) return false; setSetting('folders', folders); S.misc.welcomed = true; saveMisc(); rescan(true).then(() => renderAll()); } }]
  });
}

function openAbout() {
  const sect = (title, body) => h('details', { style: { padding: '10px 0', borderTop: '1px solid var(--line)' } }, h('summary', { style: { cursor: 'pointer', fontWeight: 600 } }, title), h('div', { style: { color: 'var(--fg2)', marginTop: '6px', userSelect: 'text' } }, body));
  dialog({ title: 'Tonada', cls: 'wide', body: h('div', { style: { userSelect: 'text' } },
    h('div', { style: { display: 'flex', gap: '14px', alignItems: 'center', marginBottom: '12px' } }, h('img', { src: 'icon.png', style: { width: '64px', borderRadius: '14px' } }), h('div', null, h('b', null, `Tonada ${S.caps.version || ''}`), h('div', { style: { color: 'var(--fg2)' } }, t('Music player for Windows')))),
    h('p', { style: { color: 'var(--fg2)', marginBottom: '10px' } }, t('Tonada is an independent desktop music player inspired by the feature set of the Android player Musicolet. It is a new implementation written from scratch and is not affiliated with or endorsed by its developers.')),
    sect(t('What\'s new'), t('Version 1.0: first release. Multiple queues, equalizer per output device, synchronized lyrics, tag editor, audio cutter, ReplayGain, backups, most played statistics and more.')),
    sect(t('Privacy policy'), t('Tonada does not collect, store or send any personal data. Your library, playlists and settings stay in the data folder on your computer. The only network access happens when you ask for a web search.')),
    sect(t('Open source licenses'), t('Tonada is built with the Go standard library (BSD-3-Clause). See THIRD-PARTY.txt in the installation folder.')),
    sect(t('Credits'), t('Design and engineering: Tonada project. Inspired by the Musicolet music player for Android.')),
    h('p', { style: { color: 'var(--fg3)', marginTop: '10px' } }, `${t('Data folder')}: ${S.caps.dataDir || ''}`)), buttons: [{ label: t('Close'), primary: true }] });
}
