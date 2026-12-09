'use strict';
/* Tonada – UI building blocks: thumbnails, menus, dialogs, virtual list, pickers */

function thumb(tr, size, cls = '', icon = 'music') {
  const d = h('div', { class: 'thumb ' + cls });
  const url = tr && artUrl(tr, Math.max(size || 160, artPx((size || 160) / 2)));
  if (url) {
    const img = h('img', { src: url, loading: 'lazy', decoding: 'async', alt: '' });
    img.onerror = () => { img.remove(); d.append(ic(icon)); };
    d.append(img);
  } else d.append(ic(icon));
  return d;
}

/* ---------- menus ---------- */
let _menu = null;
function closeMenu() { if (_menu) { _menu.remove(); _menu = null; document.removeEventListener('mousedown', _menuAway, true); document.removeEventListener('keydown', _menuKey, true); } }
function _menuAway(e) { if (_menu && !_menu.contains(e.target)) closeMenu(); }
function _menuKey(e) { if (e.key === 'Escape') { closeMenu(); e.stopPropagation(); } }
function menu(items, x, y) {
  closeMenu();
  const el = h('div', { class: 'menu' });
  for (const it of items) {
    if (!it) continue;
    if (it.sep) { el.append(h('div', { class: 'msep' })); continue; }
    if (it.header) { el.append(h('div', { class: 'mh' }, it.header)); continue; }
    const row = h('div', { class: 'mi' + (it.danger ? ' danger' : ''), onclick: e => { e.stopPropagation(); if (it.sub) { openSub(row, it.sub); return; } closeMenu(); it.run && it.run(); } },
      it.icon ? ic(it.icon, 'sm') : h('span', { style: { width: '16px' } }), h('span', null, it.label), it.check ? ic('check', 'sm') : null, it.key ? h('span', { class: 'k' }, it.key) : null, it.sub ? h('span', { class: 'k' }, ic('right', 'sm')) : null);
    el.append(row);
  }
  function openSub(row, sub) { const r = row.getBoundingClientRect(); menu(sub, r.right - 4, r.top - 6); }
  document.body.append(el);
  const r = el.getBoundingClientRect();
  el.style.left = Math.max(6, Math.min(x, innerWidth - r.width - 8)) + 'px';
  el.style.top = Math.max(6, Math.min(y, innerHeight - r.height - 8)) + 'px';
  _menu = el;
  setTimeout(() => { document.addEventListener('mousedown', _menuAway, true); document.addEventListener('keydown', _menuKey, true); }, 0);
  return el;
}
function menuAt(el, items) { const r = el.getBoundingClientRect(); menu(items, r.left, r.bottom + 4); }
function ctxMenu(e, items) { e.preventDefault(); e.stopPropagation(); menu(items, e.clientX, e.clientY); }

/* ---------- dialogs ---------- */
const dialogs = [];
function dialog(o) {
  const body = h('div', { class: 'body' }, o.body);
  const foot = h('div', { class: 'foot' });
  const dlg = h('div', { class: 'dlg ' + (o.cls || ''), role: 'dialog' }, o.title ? h('h3', null, o.title) : null, body, foot);
  const scrim = h('div', { class: 'scrim', onmousedown: e => { if (e.target === scrim && o.dismiss !== false) close(); } }, dlg);
  const api_ = { el: dlg, body, foot, scrim, close, setBody(n) { body.replaceChildren(...[].concat(n)); } };
  function close(val) { scrim.remove(); const i = dialogs.indexOf(api_); if (i >= 0) dialogs.splice(i, 1); o.onClose && o.onClose(val); }
  for (const b of (o.buttons || [])) {
    if (b.left) { foot.append(h('div', { class: 'l' }, b.left)); continue; }
    const btn = h('button', { class: 'btn ' + (b.primary ? 'primary ' : '') + (b.danger ? 'danger ' : ''), onclick: async () => { if (b.run) { const r = await b.run(api_); if (r === false) return; } if (!b.keep) close(b.value); } }, b.label);
    foot.append(btn); b.el = btn;
  }
  $('#layer').append(scrim); dialogs.push(api_);
  const first = $('input[type=text],input[type=number],textarea', dlg) || $('.btn.primary', dlg);
  if (first) setTimeout(() => { first.focus(); first.select && first.type !== 'checkbox' && first.select(); }, 30);
  scrim.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA' && o.enter !== false) { const p = foot.querySelector('.btn.primary'); if (p && e.target.tagName !== 'BUTTON') p.click(); } });
  return api_;
}
function confirmBox(msg, okLabel, danger, title) {
  return new Promise(res => dialog({
    title: title || t('Are you sure?'), body: h('p', { style: { color: 'var(--fg2)', whiteSpace: 'pre-line' } }, msg), onClose: v => res(v === true),
    buttons: [{ label: t('Cancel'), value: false }, { label: okLabel || t('OK'), primary: !danger, danger, value: true }]
  }));
}
function infoBox(msg, title) { return new Promise(res => dialog({ title: title || t('Information'), body: h('p', { style: { color: 'var(--fg2)', whiteSpace: 'pre-line' } }, msg), onClose: res, buttons: [{ label: t('OK'), primary: true }] })); }
function promptBox(title, value = '', ph = '', okLabel) {
  return new Promise(res => {
    const inp = h('input', { type: 'text', value, placeholder: ph, style: { width: '100%' } });
    let result = null;
    dialog({ title, body: inp, onClose: () => res(result), buttons: [{ label: t('Cancel') }, { label: okLabel || t('OK'), primary: true, run: () => { const v = inp.value.trim(); if (!v) { inp.focus(); return false; } result = v; } }] });
  });
}
function chooseBox(title, options, cur) {
  return new Promise(res => {
    const d = dialog({ title, body: h('div', null, options.map(o => h('div', { class: 'mi', style: { display: 'flex', gap: '10px', padding: '10px 12px', borderRadius: '8px', cursor: 'pointer', alignItems: 'center' }, onclick: () => { d.close(o.value); } }, h('span', { style: { width: '18px' } }, o.value === cur ? ic('check', 'sm') : ''), h('div', null, h('div', null, o.label), o.desc ? h('small', { style: { color: 'var(--fg3)' } }, o.desc) : null)))), onClose: v => res(v), buttons: [{ label: t('Cancel') }] });
  });
}

/* ---------- virtual list ---------- */
function vlist(o) {
  const el = h('div', { class: 'vlist' });
  const inner = h('div', { class: 'inner' }); el.append(inner);
  let items = o.items || [], rows = new Map(), rowH = o.rowH || 56;
  const buffer = 6;
  function layout() { inner.style.height = items.length * rowH + 'px'; paint(true); }
  function paint(force) {
    const top = el.scrollTop, hh = el.clientHeight || 600;
    const a = Math.max(0, Math.floor(top / rowH) - buffer), b = Math.min(items.length, Math.ceil((top + hh) / rowH) + buffer);
    for (const [i, r] of rows) if (force || i < a || i >= b) { r.remove(); rows.delete(i); }
    for (let i = a; i < b; i++) {
      if (rows.has(i)) continue;
      const r = o.render(items[i], i);
      r.classList.add('row'); r.style.height = rowH + 'px'; r.style.top = i * rowH + 'px'; r.dataset.i = i;
      inner.append(r); rows.set(i, r);
    }
  }
  el.addEventListener('scroll', () => paint(false), { passive: true });
  new ResizeObserver(() => paint(false)).observe(el);
  const api_ = {
    el, get items() { return items; },
    set(n) { items = n; layout(); },
    refresh() { paint(true); },
    scrollTo(i, center = true) { el.scrollTop = Math.max(0, i * rowH - (center ? (el.clientHeight - rowH) / 2 : 0)); paint(false); },
    rowAt(i) { return rows.get(i); },
    get rowH() { return rowH; },
  };
  layout();
  return api_;
}

/* ---------- empty state / section ---------- */
function emptyState(big, small) { return h('div', { class: 'empty' }, h('div', null, h('div', { class: 'big' }, big), small ? h('div', null, small) : null)); }

/* ---------- file / folder pickers ---------- */
function filePicker(o) {
  // o: {title, mode:'folder'|'file'|'save', start, exts, audio, defaultName, multi}
  return new Promise(async res => {
    let cur = o.start || '', sel = null, selMulti = new Set(), result = null;
    const list = h('div', { class: 'list' }), crumbs = h('div', { class: 'crumbs' });
    const nameIn = o.mode === 'save' ? h('input', { type: 'text', value: o.defaultName || '', style: { width: '100%', marginTop: '8px' } }) : null;
    const places = h('div', { class: 'chips', style: { padding: '0 0 8px' } });
    const body = h('div', { class: 'fb' }, places, crumbs, list, nameIn);
    const okBtn = { label: o.mode === 'folder' ? t('Select this folder') : o.mode === 'save' ? t('Save') : t('Open'), primary: true, run: () => {
      if (o.mode === 'folder') { result = cur; }
      else if (o.mode === 'save') { const n = nameIn.value.trim(); if (!n || !cur) return false; result = joinPath(cur, n); }
      else { if (o.multi ? !selMulti.size : !sel) return false; result = o.multi ? [...selMulti] : sel; }
    } };
    const extra = [];
    if (o.mode === 'folder') extra.push({ left: h('button', { class: 'btn sm', onclick: async () => { const n = await promptBox(t('New folder'), '', t('Folder name')); if (n && cur) { try { await api.post('/api/fsop', { op: 'mkdir', dest: cur, name: n }); load(cur); } catch (e) { toast(e.message, true); } } } }, ic('folderplus', 'sm'), t('New folder')) });
    dialog({ title: o.title || t('Select'), cls: 'wide', body, onClose: () => res(result), buttons: [...extra, { label: t('Cancel') }, okBtn] });
    async function load(p) {
      let r;
      try { r = await api.get('/api/fs?path=' + encodeURIComponent(p) + (o.mode !== 'folder' ? '&files=1' : '') + (o.audio ? '&audio=1' : '') + (o.exts ? '&exts=' + o.exts : '')); }
      catch (e) { toast(e.message, true); return; }
      cur = r.path; sel = null; selMulti.clear();
      places.replaceChildren(...(r.places || []).map(pl => h('span', { class: 'chip', onclick: () => load(pl.path) }, pl.name)), ...(r.drives || []).map(d => h('span', { class: 'chip', onclick: () => load(d.path) }, d.name)));
      crumbs.replaceChildren();
      if (r.parent !== undefined && cur) crumbs.append(h('button', { class: 'btn sm', onclick: () => load(r.parent) }, ic('up', 'sm'), t('Up')));
      crumbs.append(h('span', { style: { color: 'var(--fg2)', wordBreak: 'break-all' } }, cur || t('Computer')));
      list.replaceChildren(...r.entries.map(e => {
        const row = h('div', { class: 'it', onclick: () => { if (e.dir) { if (o.mode === 'folder') { $$('.it.on', list).forEach(x => x.classList.remove('on')); row.classList.add('on'); sel = e.path; } } else if (o.multi) { row.classList.toggle('on'); selMulti.has(e.path) ? selMulti.delete(e.path) : selMulti.add(e.path); } else { $$('.it.on', list).forEach(x => x.classList.remove('on')); row.classList.add('on'); sel = e.path; if (nameIn) nameIn.value = e.name; } },
          ondblclick: () => { if (e.dir) load(e.path); }
        }, ic(e.dir ? 'folder' : 'music', 'sm'), h('span', { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, e.name), !e.dir ? h('small', { style: { color: 'var(--fg3)' } }, fmtSize(e.size)) : null);
        if (e.dir) row.append(h('button', { class: 'ib', style: { width: '28px', height: '28px' }, title: t('Open'), onclick: ev => { ev.stopPropagation(); load(e.path); } }, ic('right', 'sm')));
        return row;
      }));
      if (!r.entries.length) list.append(h('div', { class: 'empty', style: { position: 'static', padding: '30px' } }, t('Empty folder')));
    }
    if (!cur) cur = S.set.mainFolder || (S.caps && S.caps.music) || '';
    load(cur);
  });
}
