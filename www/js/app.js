/* KLF Weavers Inward - Android app + web app (same screens).
 * Talks to the Weavers Fabric Inward server (server.py):
 *   POST /api/login, GET /api/me, POST /api/me/pin, POST /api/logout
 *   GET  /api/running-orders        weaving orders (Running Sheet)
 *   POST /api/inward/create         save a DC slip (Col K updated via queue)
 *   GET  /api/inward/ledger         slips
 *   POST /api/agent/scan-image, /api/agent/reply   AI DC slip reader
 *   GET  /api/alerts, /api/status, /api/sheet/sync-from-google
 */
(function () {
  'use strict';
  const VERSION = '1.1.0';
  const colourOf = (d) => { const m = String(d || '').match(/\bCOL(?:OU?R)?\s*[:.\-]?\s*([^/|]+?)\s*$/i); const c = m ? m[1].replace(/^[:.\-\s]+/, '').replace(/\s+/g, ' ').trim() : ''; return /[a-z0-9]/i.test(c) ? c.slice(0, 28) : ''; };
  const $ = (id) => document.getElementById(id);
  const MAX_PIECES = 40;

  // ---------- environment ----------
  const Cap = window.Capacitor;
  const isNative = !!(Cap && ((Cap.isNativePlatform && Cap.isNativePlatform()) || (Cap.getPlatform && Cap.getPlatform() === 'android')));
  const servedByServer = !isNative && /^https?:$/.test(location.protocol) && location.pathname.indexOf('/app') === 0;

  function load(key, def) { try { const v = localStorage.getItem(key); return v == null ? def : JSON.parse(v); } catch (e) { return def; } }
  function save(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* ignore */ } }
  let settings = Object.assign({ server: 'http://192.168.1.47:8081', lastMobile: '' }, load('wi.settings', {}));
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
    const inward = user.role === 'admin' || (user.perms || []).includes('inward');
    document.querySelector('.tabbar').classList.toggle('hidden', !inward);
    if (!inward) {
      $('noAccessText').textContent = (user.perms || []).includes('wo')
        ? 'Your login is for Weaver orders & yarn only. Use it on the office computer for now; those screens come to the phone app in the next update.'
        : 'Your login has no screens yet. Ask the admin to give you access.';
      show('noaccess'); return;
    }
    $('inDate').value = today();
    await loadOrders();
    restoreDraft();
    refreshAlerts();
  }

  // ---------- navigation ----------
  function show(v) {
    document.querySelectorAll('.view').forEach((x) => x.classList.toggle('active', x.id === 'view-' + v));
    document.querySelectorAll('.tabbar button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
    window.scrollTo(0, 0);
    if (v === 'slips') loadSlips();
    if (v === 'alerts') loadAlerts();
    if (v === 'settings') loadStatus();
  }
  document.querySelectorAll('.tabbar button').forEach((b) => b.addEventListener('click', () => show(b.dataset.v)));
  $('settingsBtn').onclick = () => show('settings');
  $('refreshBtn').onclick = async () => { await loadOrders(); refreshAlerts(); toast('Updated'); };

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
