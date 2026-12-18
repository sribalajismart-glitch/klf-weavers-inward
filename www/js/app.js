/* KLF Weavers Inward - Android app + web app (same screens).
 * Talks to the Weavers Fabric Inward server (server.py):
 *   POST /api/login, GET /api/me, POST /api/me/pin, POST /api/logout
 *   GET  /api/running-orders        weaving orders (Running Sheet)
 *   POST /api/inward/create         save a DC slip (Col K updated via queue)
 *   GET  /api/inward/ledger         slips
 *   POST /api/agent/scan-image, /api/agent/reply   AI DC slip reader
 *   GET  /api/alerts, /api/status, /api/sheet/sync-from-google
 *   /api/wo/*, /api/yarn/*      weaver orders + weft yarn delivery (v1.2)
 */
(function () {
  'use strict';
  const VERSION = '1.2.0';
  const colourOf = (d) => { const m = String(d || '').match(/\bCOL(?:OU?R)?\s*[:.\-]?\s*([^/|]+?)\s*$/i); const c = m ? m[1].replace(/^[:.\-\s]+/, '').replace(/\s+/g, ' ').trim() : ''; return /[a-z0-9]/i.test(c) ? c.slice(0, 28) : ''; };
  const $ = (id) => document.getElementById(id);
  const MAX_PIECES = 40;

  // ---------- environment ----------
  const Cap = window.Capacitor;
  const isNative = !!(Cap && ((Cap.isNativePlatform && Cap.isNativePlatform()) || (Cap.getPlatform && Cap.getPlatform() === 'android')));
  const servedByServer = !isNative && /^https?:$/.test(location.protocol) && location.pathname.indexOf('/app') === 0;

  function load(key, def) { try { const v = localStorage.getItem(key); return v == null ? def : JSON.parse(v); } catch (e) { return def; } }
  function save(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* ignore */ } }
  let settings = Object.assign({ server: 'http://192.168.1.47:8081', lastMobile: '', slipPrinter: '', slipPrinterName: '', slipCols: '48' }, load('wi.settings', {}));
  let token = load('wi.token', '');
  const base = () => servedByServer ? '' : String(settings.server || '').replace(/\/+$/, '');

  // ---------- helpers ----------
  const esc = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const num = (v) => { const n = parseFloat(String(v == null ? '' : v).replace(/,/g, '')); return isNaN(n) ? 0 : n; };
  const fmt = (n, d = 2) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
  const today = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  let toastTimer;
  function toast(msg, kind) {
    const t = $('toast'); t.textContent = msg; t.className = 'toast' + (kind ? ' ' + kind : '');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), 3000);
  }
  function dialog(title, html, buttons) {
    $('dlgTitle').textContent = title; $('dlgBody').innerHTML = html;
    const box = $('dlgActions'); box.innerHTML = '';
    box.style.gridTemplateColumns = buttons.length > 1 ? '1fr 1fr' : '1fr';
    buttons.forEach((b) => {
      const el = document.createElement('button'); el.className = 'btn ' + (b.cls || 'secondary'); el.textContent = b.text;
      el.onclick = () => { if (!b.keep) $('dialog').classList.add('hidden'); if (b.fn) b.fn(); };
      box.appendChild(el);
    });
    $('dialog').classList.remove('hidden');
  }
  const ask = (title, html, yes = 'Yes', no = 'Cancel') => new Promise((res) => dialog(title, html, [{ text: no, fn: () => res(false) }, { text: yes, cls: 'blue', fn: () => res(true) }]));

  function api(path, body, timeoutMs = 15000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers['X-Auth-Token'] = token;
    const opt = { signal: ctrl.signal, headers };
    if (body !== undefined) { opt.method = 'POST'; opt.body = JSON.stringify(body); }
    return fetch(base() + path, opt).then(async (r) => {
      const text = await r.text();
      let data; try { data = text ? JSON.parse(text) : {}; } catch (e) { throw new Error('Server sent an unexpected reply (' + r.status + ')'); }
      if (r.status === 401) { showLogin(); throw new Error('Please log in again'); }
      if (data && data.code === 'must_change_pin') { pinDialog(true); throw new Error('Set your PIN first'); }
      data._status = r.status;
      setNet(true);
      return data;
    }).catch((e) => {
      const msg = e.name === 'AbortError' ? 'Server did not answer (check office Wi-Fi)' : e.message;
      if (/fetch|network|answer/i.test(msg)) setNet(false, msg);
      throw new Error(msg);
    }).finally(() => clearTimeout(timer));
  }
  function setNet(ok, msg) {
    const b = $('netBanner');
    if (ok) b.classList.add('hidden'); else { b.textContent = msg || 'Cannot reach the server'; b.classList.remove('hidden'); }
  }

  // ---------- login ----------
  let me = null;
  function showLogin() {
    $('appView').classList.add('hidden'); $('loginView').classList.remove('hidden');
    $('lgServerRow').classList.toggle('hidden', servedByServer);
    $('lgServer').value = settings.server || '';
    $('lgMobile').value = settings.lastMobile || '';
  }
  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('lgErr').classList.add('hidden');
    if (!servedByServer) { settings.server = $('lgServer').value.trim() || settings.server; save('wi.settings', settings); }
    try {
      token = '';
      const d = await api('/api/login', { mobile: $('lgMobile').value, pin: $('lgPin').value });
      if (d.status !== 'success') throw new Error(d.error || 'Login failed');
      token = d.token; save('wi.token', token);
      settings.lastMobile = $('lgMobile').value; save('wi.settings', settings);
      $('lgPin').value = '';
      start(d.user);
    } catch (err) { $('lgErr').textContent = err.message; $('lgErr').classList.remove('hidden'); }
  });
  function pinDialog(forced) {
    dialog(forced ? 'Set your own PIN' : 'Change PIN',
      `<p class="muted small">${forced ? 'First login: replace the starting PIN with your own 4 to 8 digit PIN.' : 'Choose a 4 to 8 digit PIN.'}</p>
       <label class="lbl">Current PIN</label><input id="pOld" type="password" inputmode="numeric">
       <label class="lbl">New PIN</label><input id="pNew" type="password" inputmode="numeric">
       <label class="lbl">New PIN again</label><input id="pNew2" type="password" inputmode="numeric">
       <div id="pErr" class="warn red hidden"></div>`,
      [...(forced ? [] : [{ text: 'Cancel' }]), { text: 'Save PIN', cls: 'blue', keep: true, fn: async () => {
        const err = $('pErr');
        if ($('pNew').value !== $('pNew2').value) { err.textContent = 'New PINs do not match'; err.classList.remove('hidden'); return; }
        try {
          const d = await api('/api/me/pin', { old_pin: $('pOld').value, new_pin: $('pNew').value });
          if (d.status !== 'success') throw new Error(d.error);
          $('dialog').classList.add('hidden'); toast('PIN changed', 'good');
          if (forced) { me.must_change = false; start(me); }
        } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); }
      } }]);
  }

  async function start(user) {
    me = user;
    $('loginView').classList.add('hidden'); $('appView').classList.remove('hidden');
    $('staffLine').textContent = `Weavers Inward · ${user.name.split(' ')[0]}`;
    $('meName').textContent = user.name;
    $('meLine').textContent = `${user.mobile} · ${user.role === 'admin' ? 'Admin' : 'Staff'}`;
    $('serverCard').classList.toggle('hidden', servedByServer);
    $('sServer').value = settings.server;
    $('verLine').textContent = `KLF Weavers Inward v${VERSION}` + (isNative ? ' (Android)' : '');
    if (user.must_change) { pinDialog(true); return; }
    const perms = user.role === 'admin' ? ['inward', 'wo'] : (user.perms || []);
    const inward = perms.includes('inward'), wo = perms.includes('wo');
    const bar = document.querySelector('.tabbar');
    bar.querySelectorAll('[data-p]').forEach((b) => b.classList.toggle('hidden', !perms.includes(b.dataset.p)));
    const tabs = bar.querySelectorAll('button:not(.hidden)').length;
    bar.style.gridTemplateColumns = `repeat(${tabs || 1}, 1fr)`; bar.classList.toggle('hidden', !tabs);
    if (!inward && !wo) { $('noAccessText').textContent = 'Your login has no screens yet. Ask the admin to give you access.'; show('noaccess'); return; }
    if (!inward) { await loadOrders(); show('wo'); return; }
    if (wo) loadWO();
    $('inDate').value = today();
    await loadOrders();
    restoreDraft();
    refreshAlerts();
  }

  // ---------- navigation ----------
  function show(v) {
    document.querySelectorAll('.view').forEach((x) => x.classList.toggle('active', x.id === 'view-' + v));
    document.querySelectorAll('.tabbar button').forEach((b) => b.classList.toggle('on', b.dataset.v === v.replace(/detail$|form$/, '')));
    window.scrollTo(0, 0);
    if (v === 'wo') loadWO();
    if (v === 'slips') loadSlips();
    if (v === 'alerts') loadAlerts();
    if (v === 'settings') { loadStatus(); renderInUse(); }
  }
  document.querySelectorAll('.tabbar button').forEach((b) => b.addEventListener('click', () => show(b.dataset.v)));
  $('settingsBtn').onclick = () => show('settings');
  $('refreshBtn').onclick = async () => { await loadOrders(); refreshAlerts(); if (me && me.perms && (me.role === 'admin' || me.perms.includes('wo'))) loadWO(); toast('Updated'); };

  // ---------- orders ----------
  let orders = [], current = null, orderFilter = 'open';
  const isWeaving = (o) => { const wo = num(o.weaving_order_meters), r = num(o.received_meters); return o.order_status !== 'Completed' && (wo <= 0 || r < wo * 0.94); };
  let lateIds = new Set();
  async function loadOrders() {
    try {
      orders = (await api('/api/running-orders')).filter((o) => o.weaver);
      if (current) current = orders.find((o) => o.id === current.id) || null;
      renderStats(); renderOrders(); renderSummary();
    } catch (e) { toast(e.message, 'bad'); }
  }
  function renderStats() {
    const open = orders.filter(isWeaving);
    const pending = open.reduce((a, o) => a + Math.max(0, num(o.weaving_order_meters) * 0.94 - num(o.received_meters)), 0);
    $('stats').innerHTML = `<div class="stat"><small>Weaving now</small><b>${open.length}</b></div>
      <div class="stat"><small>Pending to weave</small><b>${fmt(pending, 0)} m</b></div>
      <div class="stat"><small>Late orders</small><b style="color:var(--red)">${lateIds.size}</b></div>
      <div class="stat"><small>Weavers</small><b>${new Set(open.map((o) => o.weaver.toLowerCase())).size}</b></div>`;
  }
  function orderHtml(o, btn) {
    const wo = num(o.weaving_order_meters), r = num(o.received_meters), pct = wo > 0 ? Math.min(100, r / wo * 100) : 0;
    const unit = (o.klf_skdf || 'KLF').toUpperCase();
    const badges = [`<span class="badge ${unit === 'SKDF' ? 'purple' : 'blue'}">${unit}</span>`];
    if (o.order_status === 'Completed') badges.push('<span class="badge red">Settled</span>');
    else if (lateIds.has(o.id)) badges.push('<span class="badge red">Late</span>');
    else if (!isWeaving(o)) badges.push('<span class="badge green">Woven</span>');
    if (o.delivery_date) badges.push(`<span class="badge">Due ${esc(o.delivery_date)}</span>`);
    badges.push(`<span class="badge">Row #${o.sheet_row}</span>`);
    return `<div class="top"><div><div class="buyer">${esc(o.weaver)}</div>
        <div class="meta">${esc(o.buyer)} · PO <b>${esc(o.po_no || '-')}</b>${o.weaving_order_no ? ' · <span class="wo">WO ' + esc(o.weaving_order_no) + '</span>' : ''}</div></div></div>
      <div class="q">${esc(o.description)}</div>
      <div class="bar${r > wo && wo > 0 ? ' over' : ''}"><i style="width:${pct}%"></i></div>
      <div class="nums"><span>Received <b>${fmt(r, 1)}</b></span><span>Warp <b>${wo > 0 ? fmt(wo, 0) : '-'}</b></span><span>${wo > 0 ? '<b>' + pct.toFixed(0) + '%</b>' : ''}</span></div>
      <div class="badges">${badges.join('')}</div>${btn || ''}`;
  }
  const match = (o, q) => !q || [o.weaver, o.buyer, o.po_no, o.description, o.weaving_order_no, o.klf_skdf].join(' ').toLowerCase().includes(q);
  function renderOrders() {
    const q = $('orderSearch').value.toLowerCase().trim();
    const list = orders.filter((o) => match(o, q) && (orderFilter === 'all' || (orderFilter === 'open' && isWeaving(o)) ||
      (orderFilter === 'late' && lateIds.has(o.id)) || (orderFilter === 'done' && !isWeaving(o))));
    $('orderList').innerHTML = list.length ? list.map((o) => `<div class="order">${orderHtml(o,
      o.order_status === 'Completed' ? '' : `<button class="btn blue sm go" data-pick="${o.id}">Inward for this order</button>`)}</div>`).join('')
      : '<div class="empty">No orders here.</div>';
  }
  $('orderList').addEventListener('click', (e) => { const b = e.target.closest('[data-pick]'); if (b) { pickOrder(+b.dataset.pick); show('entry'); } });
  $('orderFilter').addEventListener('click', (e) => {
    const b = e.target.closest('.chip'); if (!b) return;
    orderFilter = b.dataset.f; $('orderFilter').querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === b)); renderOrders();
  });
  $('orderSearch').addEventListener('input', renderOrders);

  // order picker
  $('pickOrderBtn').onclick = () => { $('orderSheet').classList.remove('hidden'); $('pickSearch').value = ''; renderPick(); setTimeout(() => $('pickSearch').focus(), 50); };
  $('closeOrderSheet').onclick = () => $('orderSheet').classList.add('hidden');
  $('pickSearch').addEventListener('input', renderPick);
  function renderPick() {
    const q = $('pickSearch').value.toLowerCase().trim();
    const list = orders.filter((o) => isWeaving(o) && match(o, q)).slice(0, 60);
    $('pickList').innerHTML = list.length ? list.map((o) => `<button class="pick" data-id="${o.id}"><b>${esc(o.weaver)}</b>
      <span class="muted small">${esc(o.buyer)} · PO ${esc(o.po_no || '-')} · Row #${o.sheet_row}</span><br>
      <span class="small">${esc((o.description || '').slice(0, 70))}</span><br>
      <span class="small">Recv <b>${fmt(num(o.received_meters), 1)}</b> / ${num(o.weaving_order_meters) ? fmt(num(o.weaving_order_meters), 0) : '-'} m</span></button>`).join('')
      : '<div class="empty">No open order matches.</div>';
  }
  $('pickList').addEventListener('click', (e) => { const b = e.target.closest('.pick'); if (b) { pickOrder(+b.dataset.id); $('orderSheet').classList.add('hidden'); setTimeout(() => $('dcNo').focus(), 80); } });
  function pickOrder(id) {
    current = orders.find((o) => o.id === id) || null;
    if (current) $('unit').value = (current.klf_skdf || 'KLF').toUpperCase() === 'SKDF' ? 'SKDF' : 'KLF';
    renderSummary(); calc(); saveDraft();
  }
  function renderSummary() {
    const box = $('orderSummary');
    if (!current) { box.classList.add('hidden'); $('pickOrderBtn').innerHTML = 'Tap to choose order &#9662;'; return; }
    $('pickOrderBtn').innerHTML = `${esc(current.weaver)} · PO ${esc(current.po_no || '-')} &#9662;`;
    box.classList.remove('hidden');
    box.innerHTML = `<b>${esc(current.weaver)}</b> <span class="badge ${(current.klf_skdf || '').toUpperCase() === 'SKDF' ? 'purple' : 'blue'}">${esc((current.klf_skdf || 'KLF').toUpperCase())}</span><br>
      ${esc(current.buyer)} · PO <b>${esc(current.po_no || '-')}</b> · Row #${current.sheet_row}${current.weaving_order_no ? ' · WO ' + esc(current.weaving_order_no) : ''}<br>
      <span class="muted">${esc(current.description)}</span><br>
      Warp <b>${num(current.weaving_order_meters) ? fmt(num(current.weaving_order_meters), 0) : '-'} m</b> · Received <b>${fmt(num(current.received_meters), 1)} m</b>` +
      (current.order_status === 'Completed' ? '<div class="warn red">This order is settled. No more inward is allowed.</div>' : '');
    $('saveBtn').disabled = current.order_status === 'Completed';
  }

  // ---------- pieces (same behaviour as Dispatch roll entry) ----------
  function pieceInputs() { return Array.from($('pieces').querySelectorAll('input')); }
  function buildPieces(values) {
    const vals = (values || []).filter((v) => num(v) > 0).map(String);
    const n = Math.min(MAX_PIECES, Math.max(6, Math.ceil((vals.length + 1) / 3) * 3));
    $('pieces').innerHTML = Array.from({ length: n }, (_, i) => `<div class="piece"><small>${i + 1}</small><input inputmode="decimal" enterkeyhint="next" value="${esc(vals[i] || '')}"></div>`).join('');
    calc();
  }
  $('pieces').addEventListener('input', () => { growPieces(); calc(); saveDraft(); });
  $('pieces').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.target.tagName !== 'INPUT') return;
    e.preventDefault();
    growPieces();
    const ins = pieceInputs(); const i = ins.indexOf(e.target);
    if (ins[i + 1]) ins[i + 1].focus(); else $('saveBtn').focus();
  });
  function growPieces() {
    const ins = pieceInputs();
    const last = ins.map((x) => x.value.trim() !== '').lastIndexOf(true);
    if (last >= ins.length - 2 && ins.length < MAX_PIECES) {
      const vals = ins.map((x) => x.value); const focus = ins.indexOf(document.activeElement);
      buildPieces(vals.filter((v) => v.trim() !== '').concat([]));
      if (focus >= 0) { const again = pieceInputs()[focus]; if (again) { again.focus(); const v = again.value; again.value = ''; again.value = v; } }
    }
  }
  const pieces = () => pieceInputs().map((x) => num(x.value)).filter((v) => v > 0).map((v) => Math.round(v * 100) / 100);
  function calc() {
    const ps = pieces(), tot = ps.reduce((a, b) => a + b, 0);
    pieceInputs().forEach((x) => x.classList.toggle('filled', x.value.trim() !== ''));
    $('tMeters').textContent = fmt(tot); $('tPcs').textContent = ps.length;
    if (current) {
      const after = num(current.received_meters) + tot, wo = num(current.weaving_order_meters);
      $('tAfter').textContent = fmt(after, 1);
      $('tBal').textContent = wo > 0 ? fmt(wo - after, 0) : '-';
      $('rpHint').textContent = wo > 0 && after > wo ? `More than the warp (${fmt(wo, 0)} m) - check the order` : '';
    } else { $('tAfter').textContent = '-'; $('tBal').textContent = '-'; $('rpHint').textContent = 'Choose the weaving order first'; }
    const odd = ps.filter((p) => p > 250 || p < 1);
    const w = $('pieceWarn');
    if (odd.length) { w.textContent = `Check piece length ${odd.join(', ')} m - looks unusual (typed 4570 for 45.70?)`; w.classList.remove('hidden'); } else w.classList.add('hidden');
  }

  // ---------- draft ----------
  function saveDraft() {
    const d = { order: current ? current.id : null, dc: $('dcNo').value, pieces: pieceInputs().map((x) => x.value).filter((v) => v.trim()),
      vehicle: $('vehicle').value, remarks: $('remarks').value, mis: $('dMis').value, pin: $('dPin').value, ret: $('dRet').value, ts: Date.now() };
    if (d.pieces.length || d.dc) save('wi.draft', d); else localStorage.removeItem('wi.draft');
  }
  ['dcNo', 'vehicle', 'remarks', 'dMis', 'dPin', 'dRet'].forEach((id) => $(id).addEventListener('input', saveDraft));
  function restoreDraft() {
    const d = load('wi.draft', null);
    buildPieces([]);
    if (!d || (!d.pieces.length && !d.dc) || Date.now() - d.ts > 3 * 86400000) return;
    if (d.order && orders.find((o) => o.id === d.order)) pickOrder(d.order);
    $('dcNo').value = d.dc || ''; $('vehicle').value = d.vehicle || ''; $('remarks').value = d.remarks || '';
    $('dMis').value = d.mis || ''; $('dPin').value = d.pin || ''; $('dRet').value = d.ret || '';
    buildPieces(d.pieces);
    $('draftNote').textContent = `Unsaved entry restored (${d.pieces.length} pieces). Check and save.`;
    $('draftNote').classList.remove('hidden');
  }
  function clearForm() {
    $('dcNo').value = ''; ['vehicle', 'remarks', 'dMis', 'dPin', 'dRet'].forEach((id) => $(id).value = '');
    buildPieces([]); $('draftNote').classList.add('hidden'); localStorage.removeItem('wi.draft');
  }
  $('clearBtn').onclick = async () => { if (await ask('Clear the form?', 'The pieces you typed will be removed.', 'Clear')) clearForm(); };

  // ---------- save ----------
  let saving = false;
  $('saveBtn').onclick = () => saveInward(false);
  async function saveInward(split) {
    if (saving) return;
    if (!current) { toast('Choose the weaving order first', 'bad'); return $('pickOrderBtn').click(); }
    const dc = $('dcNo').value.trim();
    if (!dc) { toast('Enter the weaver DC number', 'bad'); return $('dcNo').focus(); }
    const ps = pieces(); const tot = ps.reduce((a, b) => a + b, 0);
    if (!ps.length) { toast('Enter at least one piece', 'bad'); return pieceInputs()[0].focus(); }
    const ded = num($('dMis').value) + num($('dPin').value) + num($('dRet').value);
    if (ded > tot) return toast('Deductions are more than the meters', 'bad');
    if (!split) {
      const odd = ps.filter((p) => p > 250 || p < 1);
      if (odd.length && !(await ask('Unusual piece length', `Piece(s) <b>${odd.join(', ')} m</b> look unusual. Save anyway?`, 'Save anyway'))) return;
      const wo = num(current.weaving_order_meters), after = num(current.received_meters) + tot;
      if (wo > 0 && after > wo && !(await ask('More than the warp', `Received will become <b>${fmt(after, 1)} m</b>, more than the warp <b>${fmt(wo, 0)} m</b> for Row #${current.sheet_row}. Is this the right order?`, 'Yes, save'))) return;
    }
    saving = true; $('saveBtn').disabled = true; $('saveBtn').textContent = 'Saving...';
    try {
      const d = await api('/api/inward/create', {
        running_order_id: current.id, weaver_dc_no: dc, inward_date: $('inDate').value || today(), pieces: ps, total_meters: tot,
        klf_skdf: $('unit').value, vehicle_no: $('vehicle').value.trim(), remarks: $('remarks').value.trim(),
        mistake_meters: num($('dMis').value), pinless_meters: num($('dPin').value), return_meters: num($('dRet').value), allow_dc_split: split
      }, 30000);
      if (d.status === 'success') {
        clearForm(); saved(d); loadOrders();
      } else if (d.code === 'duplicate_dc_other_order' && d.can_split) {
        if (await ask('DC already entered', esc(d.error) + '<br><br>Is this <b>one DC slip split across two orders</b>?', 'Yes, split', 'No')) { saving = false; return saveInward(true); }
      } else if (d.code === 'stale_order') {
        dialog('Order list changed', esc(d.error), [{ text: 'OK', cls: 'blue' }]); current = null; renderSummary(); loadOrders();
      } else {
        dialog('Not saved', esc(d.error || d.message || 'Error'), [{ text: 'OK', cls: 'blue' }]);
      }
    } catch (e) {
      dialog('Not saved', esc(e.message) + '<br><br>Your entry is kept on this phone. Try again when connected.', [{ text: 'OK', cls: 'blue' }]);
    } finally {
      saving = false; $('saveBtn').disabled = !current || current.order_status === 'Completed'; $('saveBtn').textContent = 'Save inward';
    }
  }
  function shareText(d) {
    const o = orders.find((x) => x.sheet_row == d.sheet_row && String(x.po_no || '') === String(d.po_no || '')) || orders.find((x) => x.sheet_row == d.sheet_row);
    const warp = o ? num(o.weaving_order_meters) : 0, total = num(d.new_received) || (o ? num(o.received_meters) : 0);
    return `Inward ${d.inward_no}\n${d.weaver_name} · DC ${d.weaver_dc_no}\n${d.no_of_pieces} pcs · ${fmt(d.total_meters)} m\nPO ${d.po_no} · Row #${d.sheet_row}\nWarp meter ${warp ? fmt(warp) + ' m' : '-'}\nTotal received ${fmt(total)} m`;
  }
  async function share(text) {
    const SharePlugin = isNative && Cap.Plugins && Cap.Plugins.Share;
    try {
      if (SharePlugin) return await SharePlugin.share({ text });
      if (navigator.share) return await navigator.share({ text });
    } catch (e) { return; }
    window.open('https://t.me/share/url?url=%20&text=' + encodeURIComponent(text), '_blank');
  }
  function saved(d) {
    dialog(`Saved ${d.inward_no}`, `<div class="order" style="margin-bottom:8px">
        <div class="buyer">${esc(d.weaver_name)} · DC ${esc(d.weaver_dc_no)}</div>
        <div class="nums" style="margin-top:8px"><span>Pieces <b>${d.no_of_pieces}</b></span><span>Meters <b>${fmt(d.total_meters)}</b></span></div>
        <div class="meta" style="margin-top:6px">Received ${fmt(d.previous_received)} → <b>${fmt(d.new_received)} m</b> (Row #${d.sheet_row})</div></div>
      <div class="small ${d.sync_ok ? 'ok' : 'wait'}">${esc(d.sync_status)}</div>`,
      [{ text: 'Share', fn: () => share(shareText(d)) }, { text: 'Next slip', cls: 'blue' }]);
  }

  // ---------- slips ----------
  let slipRange = 'today', slips = [];
  $('slipRange').addEventListener('click', (e) => { const b = e.target.closest('.chip'); if (!b) return; slipRange = b.dataset.r; $('slipRange').querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === b)); loadSlips(); });
  let slipT; $('slipSearch').addEventListener('input', () => { clearTimeout(slipT); slipT = setTimeout(loadSlips, 350); });
  async function loadSlips() {
    const p = new URLSearchParams(), d = new Date();
    if (slipRange === 'today') p.set('from_date', today());
    if (slipRange === 'week') { const w = new Date(); w.setDate(w.getDate() - 6); p.set('from_date', today(w)); }
    if (slipRange === 'month') p.set('from_date', `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`);
    if ($('slipSearch').value.trim()) p.set('search', $('slipSearch').value.trim());
    try {
      const r = await api('/api/inward/ledger?' + p.toString());
      const s = r.summary; slips = r.records.slice(0, 200);
      $('slipStats').innerHTML = `<div class="stat"><small>Slips</small><b>${s.total_records}</b></div><div class="stat"><small>Meters</small><b>${fmt(s.total_meters, 1)}</b></div>`;
      $('slipList').innerHTML = slips.length ? slips.map((x, i) => {
        const inSheet = (x.sync_status || '').startsWith('Synced');
        return `<div class="slip" data-i="${i}"><div class="top"><div><b>${esc(x.weaver_name)}</b>
          <div class="meta">DC <b>${esc(x.weaver_dc_no)}</b> · PO ${esc(x.po_no)} · ${esc(x.inward_date)}</div>${colourOf(x.fabric_quality) ? `<div class="meta"><span style="display:inline-block;margin-top:4px;padding:2px 10px;border-radius:999px;background:#eef2ff;color:#3730a3;font-weight:700">${esc(colourOf(x.fabric_quality))}</span></div>` : ''}</div>
          <div><div class="m">${fmt(num(x.total_meters))}</div><div class="meta" style="text-align:right">${x.no_of_pieces} pcs</div></div></div>
          <div class="foot"><span>${esc(x.inward_no)}</span><span class="${inSheet ? 'ok' : (x.linked ? 'wait' : '')}">${inSheet ? '✓ in sheet' : (x.linked ? 'sheet pending' : 'history')}</span></div></div>`;
      }).join('') : '<div class="empty">No slips for this period.</div>';
    } catch (e) { toast(e.message, 'bad'); }
  }
  $('slipList').addEventListener('click', (e) => {
    const el = e.target.closest('.slip'); if (!el) return;
    const x = slips[+el.dataset.i];
    const btns = [{ text: 'Share', fn: () => share(shareText({ inward_no: x.inward_no, weaver_name: x.weaver_name, weaver_dc_no: x.weaver_dc_no, no_of_pieces: x.no_of_pieces, total_meters: num(x.total_meters), po_no: x.po_no, sheet_row: x.running_sheet_row, new_received: num(x.new_received) })) },
      { text: 'Close', cls: 'blue' }];
    if (me.role === 'admin') btns.unshift({ text: 'Delete', fn: () => delSlip(x) });
    dialog(`${x.inward_no}`, `<b>${esc(x.weaver_name)}</b> · DC ${esc(x.weaver_dc_no)}<br><span class="muted small">${esc(x.buyer_name)} · PO ${esc(x.po_no)} · ${esc(x.inward_date)}${colourOf(x.fabric_quality) ? ' · <b>' + esc(colourOf(x.fabric_quality)) + '</b>' : ''}</span>
      <div class="pcs-chips">${(x.pieces_list || []).map((p, j) => `<span class="chip2">#${j + 1} <b>${fmt(num(p))}</b></span>`).join('')}</div>
      <div class="nums"><span>Gross <b>${fmt(num(x.total_meters))}</b></span><span>Net OK <b>${fmt(num(x.net_okay_meters))}</b></span></div>
      <p class="muted small">${esc(x.sync_status)}</p>`, btns);
  });
  async function delSlip(x) {
    if (!(await ask('Delete this slip?', `${esc(x.weaver_name)} DC ${esc(x.weaver_dc_no)} (${fmt(num(x.total_meters))} m).<br>Meters are taken back from the order and the Google Sheet. The slip stays in the Recycle Bin.`, 'Delete'))) return;
    try { const d = await api(`/api/inward/delete/${x.id}`, {}); toast(d.status === 'success' ? 'Deleted' : (d.error || 'Not deleted'), d.status === 'success' ? 'good' : 'bad'); loadSlips(); loadOrders(); }
    catch (e) { toast(e.message, 'bad'); }
  }

  // ---------- scan ----------
  let scanImg = '';
  $('scanFile').addEventListener('change', (e) => {
    const f = e.target.files[0]; if (!f) return;
    const rd = new FileReader();
    rd.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        const MAX = 1280; let w = img.width, h = img.height;
        if (w > MAX || h > MAX) { if (w >= h) { h = Math.round(h * MAX / w); w = MAX; } else { w = Math.round(w * MAX / h); h = MAX; } }
        const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').drawImage(img, 0, 0, w, h);
        scanImg = c.toDataURL('image/jpeg', 0.8);
        $('scanPreview').src = scanImg; $('scanPreview').classList.remove('hidden'); $('scanBtn').classList.remove('hidden');
      };
      img.src = ev.target.result;
    };
    rd.readAsDataURL(f);
  });
  $('scanBtn').onclick = async () => {
    $('scanBtn').disabled = true; $('scanBtn').textContent = 'Reading slip...';
    try { showScan(await api('/api/agent/scan-image', { image_base64: scanImg, mime_type: 'image/jpeg', caption: $('scanNote').value }, 120000)); }
    catch (e) { toast(e.message, 'bad'); }
    finally { $('scanBtn').disabled = false; $('scanBtn').textContent = 'Read slip with AI'; }
  };
  async function answer(t) { if (!t) return; $('scanAns').value = ''; try { showScan(await api('/api/agent/reply', { text: t }, 60000)); } catch (e) { toast(e.message, 'bad'); } }
  $('scanAnsBtn').onclick = () => answer($('scanAns').value.trim());
  $('scanOpts').addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (b) answer(b.dataset.a); });
  function showScan(d) {
    $('scanResult').classList.remove('hidden');
    $('scanText').textContent = d.reply || d.error || 'Done.';
    let o = '';
    if (d.status === 'question') {
      if (d.stage === 'meters') {
        if (d.extracted && d.extracted.printed != null) o += `<button class="opt" data-a="1">1: Written ${d.extracted.printed} m</button>`;
        if (d.extracted && d.extracted.sum != null) o += `<button class="opt" data-a="2">2: Pieces ${d.extracted.sum} m</button>`;
      } else (d.options || []).forEach((x, i) => { o += `<button class="opt" data-a="${i + 1}">${i + 1}: ${esc(typeof x === 'string' ? x : `Row #${x.sheet_row} · PO ${x.po_no || '-'}`)}</button>`; });
      o += '<button class="opt grey" data-a="CANCEL">Cancel</button>';
    }
    if (d.status === 'posted') { o += '<button class="opt red" data-a="UNDO">Wrong? UNDO</button>'; loadOrders(); }
    $('scanOpts').innerHTML = o;
  }

  // ---------- alerts ----------
  async function refreshAlerts() {
    try {
      const a = await api('/api/alerts');
      lateIds = new Set(a.late.map((x) => x.order_id));
      $('alertDot').classList.toggle('hidden', !(a.late.length + a.idle.length));
      renderStats(); renderOrders();
      return a;
    } catch (e) { return null; }
  }
  async function loadAlerts() {
    const a = await refreshAlerts(); if (!a) return;
    $('idleDays').textContent = a.idle_days;
    $('lateList').innerHTML = a.late.length ? a.late.map((x) => `<div class="alert-card"><div class="top"><b>${esc(x.weaver)}</b><span class="badge red">${x.days_late} days late</span></div>
      <div class="meta">${esc(x.buyer)} · PO ${esc(x.po_no)} · Row #${x.sheet_row} · due ${esc(x.delivery_date)}</div>
      <div class="nums" style="margin-top:6px"><span>Received <b>${fmt(x.received, 0)}</b></span><span>Warp <b>${x.warp ? fmt(x.warp, 0) : '-'}</b></span><span>Pending <b>${x.pending != null ? fmt(x.pending, 0) : '-'}</b></span></div></div>`).join('')
      : '<div class="empty">No late orders.</div>';
    $('idleList').innerHTML = a.idle.length ? a.idle.map((x) => `<div class="alert-card idle"><div class="top"><b>${esc(x.weaver)}</b><span class="badge amber">${x.days_idle == null ? 'no inward yet' : x.days_idle + ' days'}</span></div>
      <div class="meta">${x.open_orders} open order(s) · rows ${x.rows.map((r) => '#' + r).join(', ')}</div>
      <div class="meta">Pending ~${fmt(x.pending, 0)} m · last inward ${esc(x.last_inward || '-')}</div></div>`).join('')
      : '<div class="empty">Every weaver delivered recently.</div>';
  }

  // ---------- settings ----------
  async function loadStatus() {
    try {
      const s = await api('/api/status');
      $('syncLine').textContent = `Auto-sync: ${s.sync.enabled ? 'every ' + s.sync.minutes + ' min' : 'off'} · last ${s.sync.last_at || '-'} · waiting to send: ${s.queue.pending}`;
    } catch (e) { $('syncLine').textContent = e.message; }
  }
  $('syncBtn').onclick = async () => {
    toast('Syncing...');
    try { const d = await api('/api/sheet/sync-from-google', undefined, 60000); toast(d.status === 'success' ? 'Google Sheet synced' : (d.message || 'Sync problem'), d.status === 'success' ? 'good' : 'bad'); loadOrders(); loadStatus(); }
    catch (e) { toast(e.message, 'bad'); }
  };
  $('testServerBtn').onclick = async () => {
    settings.server = $('sServer').value.trim(); save('wi.settings', settings);
    try { const d = await api('/api/health'); $('serverResult').textContent = `Connected: ${d.app} ${d.version}`; }
    catch (e) { $('serverResult').textContent = e.message; }
  };
  $('pinBtn').onclick = () => pinDialog(false);
  $('logoutBtn').onclick = async () => { try { await api('/api/logout', {}); } catch (e) { /* ignore */ } token = ''; save('wi.token', ''); showLogin(); };

  // ---------- weaver orders + weft yarn (v1.2, same rules as the desktop: server checks everything) ----------
  const Native = isNative && Cap.Plugins && Cap.Plugins.KlfNative;   // order PDF share
  const isAdmin = () => me && me.role === 'admin';
  const dmy = (s) => s ? String(s).slice(8, 10) + '-' + String(s).slice(5, 7) + '-' + String(s).slice(0, 4) : '';
  async function apiText(path) {
    const r = await fetch(base() + path, { headers: token ? { 'X-Auth-Token': token } : {} });
    const t = await r.text();
    if (!r.ok) { let m = ''; try { m = JSON.parse(t).error; } catch (e) { /* not json */ } throw new Error(m || 'Server error ' + r.status); }
    return t;
  }
  // 80mm slip: phone -> Bluetooth/LAN slip printer (ESC/POS, same as KLF Dispatch); browser -> slip window that prints itself
  const BtPrinter = isNative && Cap.Plugins && Cap.Plugins.BtPrinter;
  // The server's slip page is the single source of the slip's content; turn it into printer lines.
  function slipJob(html) {
    const body = new DOMParser().parseFromString(html, 'text/html').body;
    const p = new Printers.EscPos(parseInt(settings.slipCols, 10) || 48);
    if (Printers.logo()) p.image(Printers.logo());
    for (const el of body.children) {
      const t = el.textContent.replace(/\s+/g, ' ').trim(), cl = el.classList;
      if (el.tagName === 'H1') p.line(t, { align: 'center', bold: true, dark: true, h: 2 });
      else if (el.tagName === 'HR') p.rule('-');
      else if (el.tagName === 'TABLE') el.querySelectorAll('tr').forEach((tr) => { const td = tr.querySelectorAll('td'); p.lr(td[0].textContent.trim() + ':', td[1].textContent.trim(), { bold: true }); });
      else if (cl.contains('big')) p.line(t, { align: 'center', bold: true, w: 2, h: 2 });
      else if (cl.contains('b')) p.line(' ' + t + ' ', { align: 'center', bold: true, invert: true });
      else if (cl.contains('c')) Printers.headerLines(t, p.cols).forEach((x) => p.line(x, { align: 'center' }));
      else if (cl.contains('sig')) { const sp = el.querySelectorAll('span'); p.feed(3); p.lr(sp[0].innerHTML.replace(/<br>/gi, ' '), sp[1] ? sp[1].textContent : ''); }
      else if (el.tagName === 'DIV' && t) Printers.wrap(t, p.cols).forEach((x) => p.line(x));
    }
    return p.cut().result();
  }
  async function sendToPrinter(job) {
    if (!settings.slipPrinter) {
      if (await ask('No slip printer', 'Choose the slip printer once in Settings (Find printers).', 'Open Settings')) show('settings');
      return false;
    }
    try { await BtPrinter.print({ address: settings.slipPrinter, data: Printers.toBase64(job.bytes) }); return true; }
    catch (e) { return (await ask('Print failed', esc(e.message || e), 'Retry', 'Skip')) ? sendToPrinter(job) : false; }
  }
  async function printSlip(id, win) {
    try {
      const html = await apiText('/api/yarn/slip?id=' + id);
      if (BtPrinter) { if (await sendToPrinter(slipJob(html))) toast('Slip printed', 'good'); }
      else if (win) { win.document.write(html); win.document.close(); }
    } catch (e) { if (win) win.close(); toast('Slip not printed: ' + e.message, 'bad'); }
  }
  // ---- printer setup (Settings), same search as KLF Dispatch: paired + nearby Bluetooth + Wi-Fi/LAN port 9100
  function renderInUse() {
    const a = settings.slipPrinter, label = !a ? 'Not set – press Find printers' : a.startsWith('tcp:') ? (settings.slipPrinterName ? settings.slipPrinterName + ' · ' : '') + 'Wi-Fi/LAN · ' + a.slice(4) : (settings.slipPrinterName || a) + ' · Bluetooth';
    $('inUseList').innerHTML = `<div class="prow"><div class="ico">SLIP</div><div class="info"><b>80mm yarn slip printer</b><span>${esc(label)}</span></div>${a ? '<span class="pill-ok">Set</span>' : ''}</div>`;
    $('sSlipCols').value = settings.slipCols || '48';
  }
  function usePrinter(d) { settings.slipPrinter = d.address; settings.slipPrinterName = d.name || ''; save('wi.settings', settings); renderInUse(); toast('Slip printer set', 'good'); }
  let found = [];
  function renderFound() {
    $('foundList').innerHTML = found.map((d, i) => `<div class="prow"><div class="info"><b>${esc(d.name || d.address)}</b><span>${esc(d.kind === 'lan' ? 'Wi-Fi/LAN · ' + d.host + ':' + d.port : 'Bluetooth · ' + (d.paired ? 'paired' : 'not paired'))}</span></div>
      <div class="acts">${d.kind === 'bluetooth' && !d.paired ? `<button class="btn secondary sm" data-pair="${i}">Pair</button>` : `<button class="btn secondary sm" data-use="${i}">Use</button>`}</div></div>`).join('');
  }
  $('findPrintersBtn').onclick = async () => {
    if (!BtPrinter) return toast('Printer search works in the Android app', 'bad');
    const btn = $('findPrintersBtn'), t0 = Date.now(), all = new Map(), errors = [];
    btn.disabled = true; btn.textContent = 'Searching…';
    const add = (list) => (list || []).forEach((d) => all.set(d.address, Object.assign({}, all.get(d.address) || {}, d)));
    await Promise.all([
      BtPrinter.listPaired().then((r) => add((r.devices || []).map((d) => Object.assign({ kind: 'bluetooth', paired: true }, d)))).catch((e) => errors.push(e.message || String(e))),
      BtPrinter.discover({ seconds: 10 }).then((r) => add(r.devices)).catch((e) => errors.push(e.message || String(e))),
      BtPrinter.scanLan({}).then((r) => add(r.devices)).catch((e) => errors.push(e.message || String(e)))
    ]);
    found = [...all.values()].sort((a, b) => (a.kind === 'lan' ? 0 : 1) - (b.kind === 'lan' ? 0 : 1) || (b.paired ? 1 : 0) - (a.paired ? 1 : 0));
    renderFound();
    $('findInfo').textContent = 'Found ' + found.length + ' in ' + Math.round((Date.now() - t0) / 1000) + ' s' + (errors.length ? ' · ' + errors[0] : '');
    btn.disabled = false; btn.textContent = 'Find printers';
  };
  $('foundList').addEventListener('click', async (e) => {
    const u = e.target.closest('[data-use]'); if (u) return usePrinter(found[+u.dataset.use]);
    const pr = e.target.closest('[data-pair]'); if (!pr) return;
    const d = found[+pr.dataset.pair];
    try {
      await BtPrinter.pair({ address: d.address }); toast('Confirm pairing on the screen (PIN 0000 or 1234)');
      setTimeout(async () => { try { const r = await BtPrinter.listPaired(); if ((r.devices || []).some((x) => x.address === d.address)) { d.paired = true; renderFound(); } } catch (x) { /* ignore */ } }, 8000);
    } catch (x) { dialog('Pairing', esc(x.message || x), [{ text: 'OK', cls: 'blue' }]); }
  });
  $('lanUseBtn').onclick = () => {
    const m = $('lanIp').value.trim().replace(/^tcp:/i, '').match(/^([A-Za-z0-9.-]+)(?::(\d{1,5}))?$/);
    if (!m) return toast('Type the printer IP, e.g. 192.168.1.60', 'bad');
    usePrinter({ address: 'tcp:' + m[1] + ':' + (m[2] || '9100'), name: 'LAN ' + m[1] });
  };
  $('sSlipCols').onchange = () => { settings.slipCols = $('sSlipCols').value; save('wi.settings', settings); };
  $('testSlipBtn').onclick = async () => { if (!BtPrinter) return toast('Printing works in the Android app', 'bad'); if (await sendToPrinter(Printers.testSlip(parseInt(settings.slipCols, 10)))) toast('Test sent', 'good'); };
  $('printerCard').classList.toggle('hidden', !BtPrinter);
  if (window.Printers) Printers.loadLogo('img/logo.png');
  async function orderPdf(o) {
    const path = '/api/wo/pdf?download=1&id=' + o.id;
    if (!Native) return window.open(base() + path, '_blank');
    toast('Getting PDF...');
    try { await Native.sharePdf({ url: base() + path, token, name: `Weaving_Order_${String(o.wo_no).replace(/[^A-Za-z0-9_-]+/g, '_')}_v${o.version}.pdf` }); }
    catch (e) { toast('PDF: ' + (e.message || e), 'bad'); }
  }

  let woList = [], woF = 'approved', woLoaded = false;
  const woState = (o) => o.closed ? 'closed' : o.status;
  const woBadge = (o) => o.closed ? '<span class="badge">Closed (settled)</span>' : o.status === 'approved' ? '<span class="badge green">Approved</span>' : '<span class="badge amber">Waiting approval</span>';
  function setWoF(f) { woF = f; $('woF').querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c.dataset.f === f)); }
  async function loadWO() {
    try {
      const d = await api('/api/wo/list');
      if (!d.orders) throw new Error(d.error || 'Weaver orders not loaded');
      if (!woLoaded && isAdmin() && d.pending.orders) setWoF('pending');
      woLoaded = true; woList = d.orders;
      const n = isAdmin() ? d.pending.orders + d.pending.extras : 0;
      $('woDot').classList.toggle('hidden', !n);
      renderWO();
    } catch (e) { toast(e.message, 'bad'); }
  }
  function renderWO() {
    const q = $('woQ').value.toLowerCase().trim();
    const list = woList.filter((o) => (woF === 'all' || woState(o) === woF) && (!q || q.split(/\s+/).every((w) => [o.weaver, o.wo_no, o.po_no, o.buyer, o.design, o.firm].join(' ').toLowerCase().includes(w))));
    $('woList').innerHTML = list.length ? list.map((o) => `<div class="order" data-wo="${o.id}">
      <div class="top"><div><div class="buyer">${esc(o.weaver)}</div><div class="meta">WO <b>${esc(o.wo_no)}</b> v${o.version} · ${esc(o.buyer)} · PO ${esc(o.po_no || '-')}</div></div>${woBadge(o)}</div>
      <div class="q">${esc(o.design)}${o.pending_extras ? ' · <b style="color:var(--red)">' + o.pending_extras + ' extra delivery request</b>' : ''}</div>
      <div class="bar"><i style="width:${o.yarn_allowed ? Math.min(100, o.yarn_delivered / o.yarn_allowed * 100) : 0}%"></i></div>
      <div class="nums"><span>Weft given <b>${fmt(o.yarn_delivered, 1)}</b></span><span>Allowed <b>${fmt(o.yarn_allowed, 1)} kg</b></span></div></div>`).join('')
      : '<div class="empty">Nothing here.</div>';
  }
  $('woF').addEventListener('click', (e) => { const b = e.target.closest('.chip'); if (b) { setWoF(b.dataset.f); renderWO(); } });
  $('woQ').addEventListener('input', renderWO);
  $('woList').addEventListener('click', (e) => { const c = e.target.closest('[data-wo]'); if (c) openWO(+c.dataset.wo); });
  $('woNew').onclick = () => woForm(null);

  // ---- detail
  async function openWO(id) {
    let o; try { o = await api('/api/wo/get?id=' + id); if (!o.id) throw new Error(o.error || 'Not found'); } catch (e) { return toast(e.message, 'bad'); }
    const ok = o.status === 'approved', canDeliver = ok && !o.closed;
    $('woDetail').innerHTML = `<button class="back" id="wdBack">‹ Weaver orders</button>
      <div class="card"><div class="row-between"><h3 style="margin:0">${esc(o.weaver)}</h3>${woBadge(o)}</div>
        <div class="meta muted small" style="margin-top:4px">WO <b>${esc(o.wo_no)}</b> v${o.version} · <span class="badge ${o.firm === 'SKDF' ? 'purple' : 'blue'}">${esc(o.firm)}</span> · ${esc(o.buyer)} · PO ${esc(o.po_no || '-')}${o.delivery_date ? ' · <b>Delivery ' + esc(dmy(o.delivery_date)) + '</b>' : ''}</div>
        <div class="small" style="margin-top:6px">${esc(o.design)}</div>
        ${!ok ? `<div class="warn">Waiting for the owner's approval (drafted by ${esc(o.updated_by.split(' (')[0])} ${esc(o.updated_at.slice(0, 16))}). Order PDF and yarn delivery are locked until then.</div>${isAdmin() ? '<button class="btn blue full" id="wdApprove">Approve order &amp; wages</button>' : ''}` : ''}
        ${o.closed ? '<div class="warn">Order settled, so it is closed: no more yarn can go out. Returns are still accepted.</div>' : ''}
        <div class="stats"><div class="stat"><small>Total warp</small><b>${fmt(o.total_warp, 0)} m</b></div><div class="stat"><small>Fabric (crimp ${o.crimp_pct}%)</small><b>${fmt(o.fabric_meters, 0)} m</b></div>
          <div class="stat"><small>Wages</small><b>${o.wages}p<span class="muted small"> /pick</span></b></div><div class="stat"><small>Beams</small><b style="font-size:14px">${o.beams.map((b) => fmt(b, 0)).join(' + ')}</b></div></div>
        <p class="muted small">Warp ${esc(o.warp_count)} · Weft ${esc(o.weft_count)} · ${esc(o.weave)} · Reed ${o.reed} · Pick ${o.pick} · On-loom ${o.onloom_width}" · Weaving width ${o.weaving_width}"${o.remarks ? ' · ' + esc(o.remarks) : ''}</p>
        <div class="btn2">${ok ? '<button class="btn secondary" id="wdPdf">Order PDF</button>' : ''}${!o.closed ? '<button class="btn secondary" id="wdEdit">Edit</button>' : ''}<button class="btn secondary" id="wdLedger">Yarn ledger</button></div></div>
      <h2 class="sec">Weft yarn (kg)</h2>
      <div class="list">${o.yarn.map((y, i) => `<div class="order"><div class="top"><div><div class="buyer">${esc(y.shade || y.color)}</div><div class="meta">${esc(y.count || '-')} · ${y.gpm} g/m</div></div>
          <div><div class="m" style="color:${y.balance <= 0 ? 'var(--red)' : 'var(--green)'}">${fmt(y.balance, 3)}</div><div class="meta" style="text-align:right">balance kg</div></div></div>
        <div class="bar"><i style="width:${y.allowed ? Math.min(100, (y.delivered - y.returned) / y.allowed * 100) : 0}%"></i></div>
        <div class="nums"><span>Allowed <b>${fmt(y.allowed, 3)}</b></span><span>Given <b>${fmt(y.delivered, 3)}</b></span><span>Back <b>${fmt(y.returned, 3)}</b></span></div>
        ${y.extra ? `<div class="meta">Planned ${fmt(y.planned, 3)} + extra ${fmt(y.extra, 3)}</div>` : ''}
        <div class="btn3">${canDeliver ? `<button class="btn blue sm" data-dl="${i}">Deliver</button>` : ''}${y.delivered - y.returned > 0 ? `<button class="btn secondary sm" data-rt="${i}">Return</button>` : ''}${ok && !o.closed ? `<button class="btn secondary sm" data-ex="${i}">Extra delivery</button>` : ''}</div></div>`).join('')}</div>
      ${o.extras.length ? '<h2 class="sec">Extra delivery requests</h2>' + o.extras.map((x) => `<div class="${x.status === 'pending' ? 'warn' : 'card'}"><b>${fmt(x.kg, 3)} kg ${esc(x.color)}</b> · ${esc(x.reason)}<div class="muted small">by ${esc(x.requested_by.split(' (')[0])} ${esc(x.requested_at.slice(0, 16))}</div>
        ${x.status === 'pending' ? (isAdmin() ? `<div class="btn2"><button class="btn secondary sm" data-xr="${x.id}">Reject</button><button class="btn blue sm" data-xa="${x.id}">Approve</button></div>` : '<b>Waiting for owner</b>') : `<span class="badge ${x.status === 'approved' ? 'green' : 'red'}">${x.status}</span> <span class="muted small">by ${esc(x.decided_by.split(' (')[0])}</span>`}</div>`).join('') : ''}
      <h2 class="sec">Yarn slips</h2>
      <div class="list">${o.moves.length ? o.moves.map((m) => `<div class="slip"><div class="top"><div><b>${esc(m.slip_no)}</b> ${m.kind === 'return' ? '<span class="badge amber">Return</span>' : ''}
          <div class="meta">${dmy(m.move_date)} · ${esc(m.color)}${m.lot ? ' · lot ' + esc(m.lot) : ''}${m.bags ? ' · ' + esc(m.bags) + ' bags' : ''}</div></div><div class="m">${fmt(m.kg, 3)}</div></div>
        <div class="btn2"><button class="btn secondary sm" data-slip="${m.id}">Print 80mm slip</button>${isAdmin() ? `<button class="btn secondary sm" data-del="${m.id}" style="color:var(--red)">Delete</button>` : ''}</div></div>`).join('') : '<div class="empty">No yarn given yet.</div>'}</div>
      <details class="card more"><summary>Approval &amp; change log</summary>${o.log.map((l) => `<div class="logline"><span class="muted">${esc(l.ts)}</span> · <b>${esc(l.who.split(' (')[0])}</b> · ${esc(l.detail)}</div>`).join('') || '<div class="muted small">-</div>'}</details>`;
    show('wodetail');
    const P = $('woDetail'), again = () => { openWO(o.id); loadWO(); };
    const done = (d) => { toast(d.message || d.error, d.status === 'success' ? 'good' : 'bad'); again(); };
    $('wdBack').onclick = () => show('wo');
    if ($('wdApprove')) $('wdApprove').onclick = async () => {
      if (await ask('Approve this order?', `WO <b>${esc(o.wo_no)}</b> for ${esc(o.weaver)}<br>Wages <b>${o.wages} paise / pick</b><br>Warp ${fmt(o.total_warp)} m · weft ${fmt(o.yarn.reduce((a, y) => a + y.planned, 0), 3)} kg`, 'Approve'))
        done(await api('/api/wo/approve', { id: o.id }).catch((e) => ({ error: e.message })));
    };
    if ($('wdPdf')) $('wdPdf').onclick = () => orderPdf(o);
    if ($('wdEdit')) $('wdEdit').onclick = () => woForm(o);
    $('wdLedger').onclick = () => yarnLedger(o.weaver);
    P.querySelectorAll('[data-dl]').forEach((b) => b.onclick = () => yarnMove(o, o.yarn[+b.dataset.dl], 'deliver', again));
    P.querySelectorAll('[data-rt]').forEach((b) => b.onclick = () => yarnMove(o, o.yarn[+b.dataset.rt], 'return', again));
    P.querySelectorAll('[data-ex]').forEach((b) => b.onclick = () => extraReq(o, o.yarn[+b.dataset.ex], again));
    P.querySelectorAll('[data-slip]').forEach((b) => b.onclick = () => printSlip(b.dataset.slip, BtPrinter ? null : window.open('', '_blank', 'width=420,height=700')));
    P.querySelectorAll('[data-xa],[data-xr]').forEach((b) => b.onclick = async () => done(await api('/api/yarn/extra-decide', { id: +(b.dataset.xa || b.dataset.xr), approve: !!b.dataset.xa }).catch((e) => ({ error: e.message }))));
    P.querySelectorAll('[data-del]').forEach((b) => b.onclick = () => dialog('Delete this yarn slip?', '<p class="muted small">The kg go back to the order balance. The reason is saved in the log.</p><label class="lbl">Reason</label><input id="ydWhy"><div id="ydErr" class="warn red hidden"></div>',
      [{ text: 'Cancel' }, { text: 'Delete', cls: 'blue', keep: true, fn: async () => {
        const why = $('ydWhy').value.trim(); if (why.length < 3) { $('ydErr').textContent = 'Write the reason'; return $('ydErr').classList.remove('hidden'); }
        $('dialog').classList.add('hidden'); done(await api('/api/yarn/delete', { id: +b.dataset.del, reason: why }).catch((e) => ({ error: e.message })));
      } }]));
  }
  function yarnMove(o, y, kind, after) {
    const max = kind === 'deliver' ? y.balance : y.delivered - y.returned;
    dialog(`${kind === 'deliver' ? 'Deliver' : 'Return'} weft · ${y.shade || y.color}`,
      `<p class="muted small">${esc(o.weaver)} · WO ${esc(o.wo_no)} · ${kind === 'deliver' ? 'balance' : 'can return up to'} <b>${fmt(max, 3)} kg</b></p>
       <div class="grid2"><div><label class="lbl">kg *</label><input id="ymKg" inputmode="decimal"></div><div><label class="lbl">Date</label><input id="ymDate" type="date" value="${today()}"></div>
         <div><label class="lbl">Yarn lot / count</label><input id="ymLot"></div><div><label class="lbl">Bags / cones</label><input id="ymBags"></div></div>
       <label class="lbl">Remarks</label><input id="ymRem"><div id="ymErr" class="warn red hidden"></div>`,
      [{ text: 'Cancel' }, { text: 'Save & print slip', cls: 'blue', keep: true, fn: async () => {
        const win = BtPrinter ? null : window.open('', '_blank', 'width=420,height=700');   // opened on the tap so the browser allows it
        const d = await api('/api/yarn/move', { order_id: o.id, color: y.color, kind, kg: num($('ymKg').value), date: $('ymDate').value, lot: $('ymLot').value, bags: $('ymBags').value, remarks: $('ymRem').value }).catch((e) => ({ error: e.message }));
        if (d.status !== 'success') { if (win) win.close(); $('ymErr').textContent = d.error; return $('ymErr').classList.remove('hidden'); }
        $('dialog').classList.add('hidden'); toast(d.message, 'good'); printSlip(d.move_id, win); after();
      } }]);
    setTimeout(() => $('ymKg').focus(), 50);
  }
  function extraReq(o, y, after) {
    dialog(`Extra delivery request · ${y.shade || y.color}`, `<p class="muted small">The owner approves it; then that much more yarn can be delivered for this order. Balance now ${fmt(y.balance, 3)} kg.</p>
      <div class="grid2"><div><label class="lbl">Extra kg to deliver</label><input id="exKg" inputmode="decimal"></div><div><label class="lbl">Reason</label><input id="exWhy" placeholder="weft breakage..."></div></div><div id="exErr" class="warn red hidden"></div>`,
      [{ text: 'Cancel' }, { text: 'Send delivery request', cls: 'blue', keep: true, fn: async () => {
        const d = await api('/api/yarn/extra', { order_id: o.id, color: y.color, kg: num($('exKg').value), reason: $('exWhy').value.trim() }).catch((e) => ({ error: e.message }));
        if (d.status !== 'success') { $('exErr').textContent = d.error; return $('exErr').classList.remove('hidden'); }
        $('dialog').classList.add('hidden'); toast('Extra delivery request sent to the owner for approval', 'good'); after();
      } }]);
  }
  async function yarnLedger(weaver) {
    let d; try { d = await api('/api/yarn/weaver-ledger?weaver=' + encodeURIComponent(weaver)); } catch (e) { return toast(e.message, 'bad'); }
    dialog(`${weaver} · yarn ledger`, `<div class="badges">${Object.entries(d.balance).map(([c, b]) => `<span class="badge blue">${esc(c)}: ${fmt(b, 3)} kg with weaver</span>`).join('') || '<span class="muted small">No yarn given yet.</span>'}</div>
      <div class="list" style="margin-top:10px;max-height:50vh;overflow:auto">${d.moves.slice().reverse().map((m) => `<div class="logline"><b>${dmy(m.move_date)}</b> · ${esc(m.slip_no)} · WO ${esc(m.wo_no)} · ${esc(m.color)}<br>
        ${m.kind === 'deliver' ? 'Out <b>' + fmt(m.kg, 3) + '</b>' : 'Back <b>' + fmt(m.kg, 3) + '</b>'} kg · balance <b>${fmt(m.balance, 3)}</b></div>`).join('')}</div>
      <p class="muted small">Balance = yarn given minus yarn returned. Used yarn is checked when the weaver bill is entered.</p>`, [{ text: 'Close', cls: 'blue' }]);
  }

  // ---- form (new / edit) - same fields and calculation as the desktop
  const neOf = (v) => { const m = String(v || '').trim().match(/^(\d+(?:\.\d+)?)\s*(?:s|ne)?$/i); return m ? +m[1] : 0; };
  function woForm(o) {
    const used = new Set(woList.filter((w) => !o || w.id !== o.id).map((w) => w.running_order_id));   // one weaver order per Running Sheet order
    const ro = orders.filter((r) => !used.has(r.id) && (r.order_status !== 'Completed' || (o && r.id === o.running_order_id)));
    const v = o || { beams: [], wefts: [{}, {}], firm: 'KLF' };
    const inp = (id, label, val, extra) => `<div><label class="lbl">${label}</label><input id="${id}" value="${esc(val == null || val === 0 ? '' : val)}" ${extra || ''}></div>`;
    $('woForm').innerHTML = `<button class="back" id="wfBack">‹ Back</button>
      <div class="card"><h3 style="margin:0">${o ? 'Edit WO ' + esc(o.wo_no) : 'New weaver order'}</h3>
        <p class="muted small">${o && o.status === 'approved' ? 'This order is approved. Saving a change sends it back for approval (new version).' : 'Saved orders wait for the owner’s approval. PDF and yarn delivery open after approval.'}</p>
        <label class="lbl">Running Sheet order (weaver · PO · buyer) *</label>
        <select id="fRo"><option value="">Choose...</option>${ro.map((r) => `<option value="${r.id}" ${v.running_order_id === r.id ? 'selected' : ''}>${esc(r.weaver)} · PO ${esc(r.po_no || '-')} · ${esc(r.buyer)} · Row #${r.sheet_row}</option>`).join('')}</select>
        <div class="grid2"><div><label class="lbl">Firm</label><select id="fFirm"><option ${v.firm === 'KLF' ? 'selected' : ''}>KLF</option><option ${v.firm === 'SKDF' ? 'selected' : ''}>SKDF</option></select></div>
          ${inp('fWo', 'Weaving Order No *', v.wo_no)}${inp('fBuyer', 'Buyer', v.buyer)}${inp('fPo', 'Buyer Ref / PO', v.po_no)}</div>
        ${inp('fDesign', 'Design *', v.design)}
        <div class="grid2">${inp('fDue', 'Delivery date', v.delivery_date, 'type="date"')}${inp('fWages', 'Wages (paise / pick) *', v.wages, 'inputmode="decimal"')}</div></div>
      <div class="card"><h3 style="margin:0">Construction</h3>
        <div class="grid2">${inp('fWarpC', 'Warp count', v.warp_count)}${inp('fWeftC', 'Weft count', v.weft_count)}${inp('fWeave', 'Weave', v.weave)}${inp('fReed', 'On-loom reed', v.reed, 'inputmode="decimal"')}
          ${inp('fPick', 'On-loom pick', v.pick, 'inputmode="decimal"')}${inp('fWidth', 'On-loom width (inch)', v.onloom_width, 'inputmode="decimal"')}
          <div><label class="lbl">Weaving width (+2.5)</label><input id="fWW" disabled></div>${inp('fCrimp', 'Crimp %', v.crimp_pct, 'inputmode="decimal"')}</div></div>
      <div class="card"><h3 style="margin:0">Warp beams (m) <span class="muted small">up to 8</span></h3>
        <div class="beams" id="fBeams" style="margin-top:8px">${Array.from({ length: 8 }, (_, i) => `<input placeholder="B${i + 1}" inputmode="decimal" value="${v.beams[i] || ''}">`).join('')}</div></div>
      <div class="card"><h3 style="margin:0">Weft <span class="muted small">count, colour, g per fabric metre</span></h3>
        <div id="fWefts" style="margin-top:8px"></div><button class="btn secondary sm" id="fAddW">+ Add weft</button></div>
      <div class="roll-panel"><span class="rp-title">WEFT YARN FOR THIS ORDER</span>
        <div class="rp-grid"><div><small>Total warp</small><b id="sWarp">-</b></div><div><small>Fabric m</small><b id="sFab">-</b></div><div><small>Total weft</small><b class="big" id="sKg">-</b></div></div>
        <div class="rp-hint" id="sChk"></div></div>
      <div class="card"><label class="lbl" style="margin-top:0">Remarks</label><input id="fRem" value="${esc(v.remarks || '')}"><div id="fErr" class="warn red hidden"></div></div>
      <div class="actions"><button class="btn ${isAdmin() ? 'secondary' : 'blue'}" id="fSave">Save &amp; send for approval</button>${isAdmin() ? '<button class="btn blue" id="fSaveA">Save &amp; approve</button>' : ''}</div>`;
    const wrow = (w) => `<div class="wrow"><input data-n placeholder="Count" value="${esc(w.count || '')}"><input data-c placeholder="Colour" value="${esc(w.color || '')}"><input data-g placeholder="g/m" inputmode="decimal" value="${w.gpm || ''}"><button class="linkbtn" data-x aria-label="Remove">×</button><div class="k" data-k></div></div>`;
    $('fWefts').innerHTML = v.wefts.map(wrow).join('');
    $('fAddW').onclick = () => { $('fWefts').insertAdjacentHTML('beforeend', wrow({})); calc(); };
    $('fWefts').addEventListener('click', (e) => { if (e.target.dataset.x !== undefined) { e.target.closest('.wrow').remove(); calc(); } });
    $('fRo').onchange = () => {
      const r = orders.find((x) => x.id === +$('fRo').value); if (!r) return;
      $('fFirm').value = (r.klf_skdf || '').toUpperCase() === 'SKDF' ? 'SKDF' : 'KLF';
      $('fBuyer').value = r.buyer || ''; $('fPo').value = r.po_no || '';
      if (!$('fWo').value) $('fWo').value = r.weaving_order_no || '';
      if (!$('fDesign').value) $('fDesign').value = r.description || '';
      if (!$('fCrimp').value && num(r.crimp_pct) > 0 && num(r.crimp_pct) < 30) $('fCrimp').value = r.crimp_pct;
      if (!$('fWages').value && num(r.weaver_pick_rate)) $('fWages').value = num(String(r.weaver_pick_rate).replace(/p.*/i, ''));
      calc();
    };
    const beams = () => [...$('fBeams').querySelectorAll('input')].map((i) => num(i.value)).filter((x) => x > 0);
    const wefts = () => [...$('fWefts').querySelectorAll('.wrow')].map((r) => ({ count: r.querySelector('[data-n]').value.trim(), color: r.querySelector('[data-c]').value.trim(), gpm: num(r.querySelector('[data-g]').value) })).filter((w) => w.count || w.color || w.gpm);
    function calc() {
      const w = num($('fWidth').value), ww = w ? w + 2.5 : 0; $('fWW').value = ww ? ww.toFixed(2) : '';
      const tw = beams().reduce((a, b) => a + b, 0), fab = tw * (1 - num($('fCrimp').value) / 100);
      let tot = 0;
      $('fWefts').querySelectorAll('.wrow').forEach((r) => { const kg = fab * num(r.querySelector('[data-g]').value) / 1000; tot += kg; r.querySelector('[data-k]').textContent = kg ? '= ' + fmt(kg, 3) + ' kg' : ''; });
      $('sWarp').textContent = fmt(tw, 0); $('sFab').textContent = fmt(fab, 0); $('sKg').textContent = fmt(tot, 1) + ' kg';
      const rc = [...new Set(wefts().map((x) => x.count).filter(Boolean))];
      const ne = neOf($('fWeftC').value) || (rc.length === 1 ? neOf(rc[0]) : 0), pick = num($('fPick').value), sum = wefts().reduce((a, x) => a + x.gpm, 0);
      const exp = ne && pick && ww ? pick * ww / (ne * 1.6934) : 0;
      $('sChk').textContent = exp && sum ? (Math.abs(sum - exp) / exp > 0.05
        ? `Check g/m: colours add up to ${fmt(sum, 2)} g/m, but pick ${pick} x ${ww}" with ${ne}s weft gives about ${fmt(exp, 2)} g/m.`
        : `g/m matches the construction (about ${fmt(exp, 2)} g/m) ✓`) : (sum ? '' : 'Enter colours and g/m.');
    }
    $('woForm').oninput = calc; calc();
    const payload = () => ({ id: o ? o.id : undefined, running_order_id: +$('fRo').value || null, firm: $('fFirm').value, wo_no: $('fWo').value.trim(),
      buyer: $('fBuyer').value.trim(), po_no: $('fPo').value.trim(), design: $('fDesign').value.trim(), warp_count: $('fWarpC').value.trim(),
      weft_count: $('fWeftC').value.trim(), weave: $('fWeave').value.trim(), reed: num($('fReed').value), pick: num($('fPick').value),
      onloom_width: num($('fWidth').value), crimp_pct: num($('fCrimp').value), wages: num($('fWages').value), beams: beams(), wefts: wefts(), remarks: $('fRem').value.trim(), delivery_date: $('fDue').value });
    let busy = false;
    const save = async (approve) => {
      if (busy) return; busy = true; $('fErr').classList.add('hidden');
      try {
        const d = await api('/api/wo/save', payload()).catch((e) => ({ error: e.message }));
        if (d.status !== 'success') { $('fErr').textContent = d.error || 'Not saved'; $('fErr').classList.remove('hidden'); return $('fErr').scrollIntoView({ block: 'center' }); }
        if (approve) { const a = await api('/api/wo/approve', { id: d.id }).catch((e) => ({ error: e.message })); if (a.status !== 'success' && !/Already/.test(a.error || '')) toast(a.error, 'bad'); }
        toast(approve ? 'Saved and approved' : 'Saved - waiting for approval', 'good');
        setWoF(approve ? 'approved' : 'pending'); loadWO(); openWO(d.id);
      } finally { busy = false; }
    };
    $('fSave').onclick = () => save(false);
    if ($('fSaveA')) $('fSaveA').onclick = () => save(true);
    $('wfBack').onclick = () => (o ? openWO(o.id) : show('wo'));
    show('woform');
  }

  // ---------- boot ----------
  (async () => {
    if (!token && servedByServer) { /* cookie from desktop login also works */ }
    try {
      const d = await api('/api/me');
      if (d.status === 'success') return start(d.user);
    } catch (e) { /* not logged in or offline */ }
    showLogin();
  })();
  if ('serviceWorker' in navigator && servedByServer) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
