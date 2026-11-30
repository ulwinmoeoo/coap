window.addEventListener('error', (e) => {
  document.body.innerHTML = `<pre style="padding:16px;color:#b91c1c;background:#fff;white-space:pre-wrap">JS Error: ${e.message}\n${e.filename}:${e.lineno}</pre>`;
});

let liveTypeFilter = 'all';

const CALL_I18N = {
  en: { callingStaff: 'Calling staff', ackCall: 'On my way' },
  th: { callingStaff: 'เรียกพนักงาน', ackCall: 'กำลังไป' },
  my: { callingStaff: 'ဝန်ထမ်းခေါ်နေသည်', ackCall: 'လာပါပြီ' },
  zh: { callingStaff: '呼叫服务员', ackCall: '马上到' },
  ru: { callingStaff: 'Вызов персонала', ackCall: 'Иду' }
};
Object.keys(CALL_I18N).forEach(l => { if (!I18N[l]) I18N[l] = {}; Object.assign(I18N[l], CALL_I18N[l]); });

async function boot() {
  if (!sb) return;
  try {
    const { data: { session }, error: sErr } = await withTimeout(
      sb.auth.getSession(), 6000, 'Auth session timed out'
    );
    if (sErr) return showFatalError(sErr.message);
    if (!session) return loginView();

    const { data: me, error: mErr } = await withTimeout(
      sb.from('staff').select('*').eq('user_id', session.user.id).maybeSingle(),
      6000, 'Loading staff profile timed out'
    );
    if (mErr) return showFatalError(mErr.message);
    if (!me) {
      return view(`<div class="center">${langBarHtml()}<h1>${esc(t('noAccess'))}</h1><p class="mu">${esc(t('noAccessSub'))}</p><button class="btn g" onclick="logout()">${esc(t('signOut'))}</button></div>`);
    }

    ME = me;
    if (me.role === 'admin') {
      const { data: a } = await withTimeout(
        sb.auth.mfa.getAuthenticatorAssuranceLevel(), 6000, '2FA check timed out'
      );
      if (a && a.currentLevel !== 'aal2') return mfaView();
    }
    start();
  } catch (err) {
    if (!ME) loginView('Connection slow or failed: ' + (err?.message || 'Timeout'));
    else showFatalError(err?.message || String(err));
  }
}

function loginView(err) {
  view(`<div class="center"><div style="font-size:40px;margin-bottom:8px">🔐</div>${langBarHtml()}<h1>${esc(t('loginTitle'))}</h1>
  <input id="em" class="in" type="email" placeholder="${esc(t('email'))}" autocomplete="username">
  <input id="pw" class="in" type="password" placeholder="${esc(t('password'))}" autocomplete="current-password">
  ${err ? `<div class="err">${esc(err)}</div>` : ''}
  <button class="btn w" style="margin-top:8px" onclick="login()">${esc(t('signIn'))}</button></div>`);
}

async function login() {
  getAudioCtx();
  try {
    const { error } = await withTimeout(
      sb.auth.signInWithPassword({ email: $('#em').value.trim(), password: $('#pw').value }),
      8000, 'Sign in timed out'
    );
    if (error) return loginView(t('wrongCreds'));
  } catch (e) {
    return loginView(e.message);
  }
  boot();
}

async function logout() {
  if (sb) await sb.auth.signOut().catch(() => {});
  location.reload();
}

async function mfaView(err) {
  const { data: f } = await sb.auth.mfa.listFactors();
  const v = (f.totp || [])[0];
  const codeBox = `<input id="code" class="in" inputmode="numeric" maxlength="6" placeholder="123456">${err ? `<div class="err">${esc(err)}</div>` : ''}`;
  if (v) {
    ST.fid = v.id;
    return view(`<div class="center">${langBarHtml()}<h1>${esc(t('mfaCodeTitle'))}</h1><p class="mu">${esc(t('mfaCodeSub'))}</p>${codeBox}
    <button class="btn w" onclick="mfaVerify()">${esc(t('verifyBtn'))}</button>
    <p><button class="btn g sm" onclick="logout()">${esc(t('signOut'))}</button></p></div>`);
  }
  for (const x of (f.all || [])) {
    if (x.factor_type === 'totp' && x.status !== 'verified') {
      await sb.auth.mfa.unenroll({ factorId: x.id });
    }
  }
  const { data, error } = await sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Admin ' + Date.now() });
  if (error) {
    return view(`<div class="center">${langBarHtml()}<h1>2FA setup failed</h1><p class="err">${esc(error.message)}</p></div>`);
  }
  ST.fid = data.id;
  view(`<div class="center">${langBarHtml()}<h1>${esc(t('mfaSetupTitle'))}</h1><p class="mu">${esc(t('mfaSetupSub'))}</p>
  <img src="${data.totp.qr_code}" alt="QR">
  <p class="mu" style="word-break:break-all">Secret: ${esc(data.totp.secret)}</p>${codeBox}
  <button class="btn w" onclick="mfaVerify()">${esc(t('confirmBtn'))}</button></div>`);
}

async function mfaVerify() {
  const ch = await sb.auth.mfa.challenge({ factorId: ST.fid });
  if (ch.error) return mfaView(ch.error.message);
  const r = await sb.auth.mfa.verify({ factorId: ST.fid, challengeId: ch.data.id, code: $('#code').value.trim() });
  if (r.error) return mfaView(t('mfaInvalid'));
  boot();
}

async function start() {
  if (ST.started) return;
  ST.started = true;
  const [b, c] = await Promise.all([
    sb.from('branches').select('*').order('id'),
    sb.from('categories').select('*').order('sort')
  ]);
  ST.brs = b.data || [];
  ST.cats = c.data || [];
  await refresh();
  sb.channel('live').on('postgres_changes', { event: '*', schema: 'public' }, () => refresh()).subscribe();
  setInterval(refresh, 3500);
}

function dashRange() {
  const n = new Date(), day0 = new Date(n.getFullYear(), n.getMonth(), n.getDate());
  const back = { today: 0, '7': 6, '30': 29 }[ST.range] || 0;
  const from = new Date(day0); from.setDate(from.getDate() - back);
  const to = new Date(day0); to.setDate(to.getDate() + 1);
  return [from.toISOString(), to.toISOString()];
}

async function loadDash() {
  const [from, to] = dashRange();
  const { data, error } = await withTimeout(
    sb.rpc('dashboard', { p_from: from, p_to: to, p_branch: ST.br || null }), 8000
  );
  ST.dashErr = error ? error.message : '';
  ST.dash = error ? null : data;
}

async function loadMenu() {
  const { data } = await sb.from('menu_items').select('*').order('id');
  ST.menu = data || [];
}

async function refresh() {
  try {
    if (ME.role === 'kitchen') {
      const since = new Date(Date.now() - 12 * 3600e3).toISOString();
      let { data, error } = await withTimeout(
        sb.from('orders')
          .select('id,table_label,status,order_type,ordered_by,created_at,order_items(name,qty,returned_qty,note)')
          .eq('branch_id', ME.branch_id).gte('created_at', since).order('created_at'),
        6000
      );
      if (error) {
        ({ data } = await withTimeout(
          sb.from('orders')
            .select('id,table_label,status,created_at,order_items(name,qty,returned_qty)')
            .eq('branch_id', ME.branch_id).gte('created_at', since).order('created_at'),
          6000
        ));
      }
      ST.orders = data || [];
    } else {
      let { data, error } = await withTimeout(
        sb.from('sessions')
          .select('id,status,order_type,staff_called_at,opened_at,tables(label,branch_id,branches(name)),orders(id,status,order_type,table_label,ordered_by,created_at,order_items(id,name,price,qty,returned_qty,note))')
          .neq('status', 'closed').order('opened_at'),
        6000
      );
      if (error) {
        ({ data } = await withTimeout(
          sb.from('sessions')
            .select('id,status,opened_at,tables(label,branch_id,branches(name)),orders(id,status,created_at,order_items(id,name,price,qty,returned_qty))')
            .neq('status', 'closed').order('opened_at'),
          6000
        ));
      }
      ST.sess = data || [];
      if (ST.tab === 'dash') await loadDash();
      if (ST.tab === 'menu' && !document.activeElement?.closest('.ar,#addf')) await loadMenu();
    }
    notifyStaffChanges();
    notifyStaffCalls();
    lastSyncErr = '';
    if (!document.activeElement?.closest('.in,.ar,.lang-select')) render();
  } catch (e) {
    const m = (e && e.message) || String(e);
    if (m !== lastSyncErr) { lastSyncErr = m; showToast('Sync error', m, true); }
  }
}
let lastSyncErr = '';

function head() {
  const granted = ('Notification' in window) && Notification.permission === 'granted';
  const who = ME.role === 'admin'
    ? t('admin')
    : t('kitchen') + ' · ' + ((ST.brs.find(x => x.id === ME.branch_id) || {}).name || '');
  return `<div class="top"><b>🍽 ${esc(who)}</b>
  <button class="btn ${granted ? 'g' : ''} sm" onclick="enableNotiAndSound()">${esc(granted ? t('testNoti') : t('enablePush'))}</button>
  <button class="btn g sm" onclick="logout()">${esc(t('signOut'))}</button></div>
  <div class="noprint" style="padding:8px 12px 0;max-width:900px;margin:auto">${langBarHtml()}</div>`;
}

function render() {
  view(head() + (ME.role === 'kitchen' ? kitchen() : admin()));
}

function orderTypeBadge(type) {
  const isTakeAway = type === 'take_away';
  return `<span class="badge ${isTakeAway ? 'b' : 'r'}">${esc(isTakeAway ? t('takeAway') : t('dineIn'))}</span>`;
}

function kitchen() {
  const recent = Date.now() - 30 * 60e3, B = btnLbl();
  const col = (st, label, anim) => {
    const l2 = ST.orders.filter(o => o.status === st && (st !== 'serving' || new Date(o.created_at) > recent));
    return `<div><h2 style="gap:8px">${anim ? `<dotlottie-player src="${anim}" background="transparent" speed="1" style="width:32px;height:32px;margin:0" loop autoplay></dotlottie-player>` : ''}<span>${esc(label)} (${l2.length})</span></h2>${l2.map(o => {
      const isTakeAway = o.order_type === 'take_away';
      const titleText = isTakeAway ? `${t('takeAway')} · ${o.table_label || ''}` : `${t('table')} ${o.table_label}`;
      return `<div class="card"><div class="row"><div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap"><b style="font-size:17px">${esc(titleText)}</b>${orderTypeBadge(o.order_type)}</div><span class="mu">#${o.id} · ${hm(o.created_at)}</span></div>
      ${o.ordered_by ? `<div style="font-weight:600;margin:2px 0">👤 ${esc(o.ordered_by)}</div>` : ''}
      ${o.order_items.filter(x => x.qty - (x.returned_qty || 0) > 0).map(x => `<div class="row" style="align-items:flex-start"><div><span><b class="pr">${x.qty - (x.returned_qty || 0)}x</b> ${esc(x.name)}</span>${x.note ? `<div class="mu" style="font-size:12px;margin-top:2px">📝 ${esc(x.note)}</div>` : ''}</div></div>`).join('')}
      ${NEXT[st] ? `<button class="btn sm w ${st === 'cooking' ? 'ok' : ''}" style="margin-top:8px" onclick="adv(${o.id},'${NEXT[st]}')">${esc(B[st])}</button>` : ''}</div>`;
    }).join('') || `<div class="card"><p class="mu" style="margin:0">${esc(t('nothingHere'))}</p></div>`}</div>`;
  };
  return `<div class="wrap"><div class="cols">${col('new', t('newCol'), '')}${col('cooking', t('cookingCol'), LOTTIE.cooking)}${col('serving', t('servingCol'), LOTTIE.serving)}</div></div>`;
}

async function adv(id, st) {
  getAudioCtx();
  const { data, error } = await sb.from('orders').update({ status: st }).eq('id', id).select('id,status');
  if (error) return showToast('Update failed', error.message, true);
  if (!data || !data.length) {
    return showToast('Permission denied', 'Kitchen cannot update this order (check RLS policy).', true);
  }
  seenOrderStatus[id] = st;
  showToast('✓', `#${id} → ${st}`);
  refresh();
}

const remaining = i => i.qty - (i.returned_qty || 0);
const sessTotal = s => (s.orders || []).reduce((a, o) => a + o.order_items.reduce((x, i) => x + i.price * remaining(i), 0), 0);
const sessType = s => s.order_type || ((s.orders || [])[0]?.order_type) || 'dine_in';

function branchChips() {
  return `<div class="chips"><button class="chip ${ST.br === 0 ? 'on' : ''}" onclick="setBr(0)">${esc(t('allBranches'))}</button>${ST.brs.map(b => `<button class="chip ${ST.br === b.id ? 'on' : ''}" onclick="setBr(${b.id})">${esc(b.name)}</button>`).join('')}</div>`;
}

function dashView() {
  const rng = [['today', 'rToday'], ['7', 'r7'], ['30', 'r30']];
  let h = branchChips() + `<div class="chips">${rng.map(([k, l]) => `<button class="chip ${ST.range === k ? 'on' : ''}" onclick="setRange('${k}')">${esc(t(l))}</button>`).join('')}</div>`;
  if (ST.dashErr) return h + `<div class="card"><p class="err">${esc(t('dashError'))}</p><p class="mu" style="word-break:break-word">${esc(ST.dashErr)}</p></div>`;
  const d = ST.dash;
  if (!d) return h + `<div class="card"><p class="mu" style="margin:0">…</p></div>`;
  const kpi = (l, v, s) => `<div class="card"><div class="mu">${esc(l)}</div><div class="kpi-val">${v}</div>${s ? `<div class="kpi-sub">${esc(s)}</div>` : ''}</div>`;
  h += `<div class="dash-grid">${kpi(t('grossSale'), money(d.gross), t('grossSaleSub') + ': ' + money(d.open_gross))}${kpi(t('returnTitle'), money(d.returned), t('returnSub'))}${kpi(t('netSale'), money(d.net))}${kpi(t('ordersLabel'), d.orders || 0)}</div>`;
  const hrs = d.by_hour || [], mx = Math.max(1, ...hrs.map(x => +x.amount));
  h += `<div class="card"><b>${esc(t('saleByTime'))}</b>${hrs.length ? hrs.map(x => `<div class="bar-row"><span class="bar-lbl">${String(x.hour).padStart(2, '0')}:00</span><div class="bar-track"><div class="bar-fill" style="width:${(+x.amount / mx * 100).toFixed(1)}%"></div></div><span class="bar-amt">${money(x.amount)}</span></div>`).join('') : `<p class="mu">${esc(t('noSalesData'))}</p>`}</div>`;
  const pop = d.popular || [], pm = Math.max(1, ...pop.map(x => +x.qty));
  h += `<div class="card"><b>${esc(t('popularItem'))}</b>${pop.length ? pop.map(x => `<div class="bar-row"><span class="bar-lbl" style="min-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(x.name)}</span><div class="bar-track"><div class="bar-fill" style="width:${(+x.qty / pm * 100).toFixed(1)}%"></div></div><span class="bar-amt">${x.qty} ${esc(t('sold'))}</span></div>`).join('') : `<p class="mu">${esc(t('noSalesData'))}</p>`}</div>`;
  return h;
}

function liveView() {
  const B = btnLbl();
  const typeChips = `<div class="chips">
    <button class="chip ${liveTypeFilter === 'all' ? 'on' : ''}" onclick="setTypeFilter('all')">${esc(t('allTypes'))}</button>
    <button class="chip ${liveTypeFilter === 'dine_in' ? 'on' : ''}" onclick="setTypeFilter('dine_in')">${esc(t('dineIn'))}</button>
    <button class="chip ${liveTypeFilter === 'take_away' ? 'on' : ''}" onclick="setTypeFilter('take_away')">${esc(t('takeAway'))}</button>
  </div>`;

  let h = branchChips() + typeChips + `<div style="margin-bottom:10px"><button class="btn" onclick="openTakeAwayModal()">${esc(t('newTakeAwayBtn'))}</button></div>`;
  const l = ST.sess.filter(s => {
    const brOk = ST.br === 0 || s.tables.branch_id === ST.br;
    const tyOk = liveTypeFilter === 'all' || sessType(s) === liveTypeFilter;
    return brOk && tyOk;
  });
  l.sort((a, b) => (b.staff_called_at ? 1 : 0) - (a.staff_called_at ? 1 : 0));
  if (!l.length) h += `<div class="card"><p class="mu" style="margin:0">${esc(t('noOpenTables'))}</p></div>`;
  l.forEach(s => {
    const os = (s.orders || []).sort((a, b) => a.id - b.id);
    const stype = sessType(s);
    const heading = stype === 'take_away'
      ? `${esc(s.tables.branches.name)} · ${esc(os[0]?.table_label || t('takeAway'))}`
      : `${esc(s.tables.branches.name)} · ${esc(t('table'))} ${esc(s.tables.label)}`;
    h += `<div class="card"><div class="row"><div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap"><b>${heading}</b>${orderTypeBadge(stype)}${s.staff_called_at ? `<span class="badge b">🔔 ${esc(t('callingStaff'))}</span>` : ''}</div>${s.status === 'bill_requested' ? `<span class="badge b">${esc(t('billReq'))}</span>` : `<span class="badge">${esc(t('open'))}</span>`}</div>
    ${s.staff_called_at ? `<button class="btn ok sm w" style="margin:6px 0" onclick="ackCall('${s.id}')">✓ ${esc(t('ackCall'))}</button>` : ''}
    ${os.map(o => `<div style="border-bottom:1px solid var(--ln);padding:8px 0"><div class="row"><span><b>#${o.id}</b> ${orderTypeBadge(o.order_type || stype)} <span class="badge ${o.status === 'serving' ? 'r' : ''}">${esc(o.status)}</span>${o.ordered_by ? ` <span class="mu">👤 ${esc(o.ordered_by)}</span>` : ''}</span>${NEXT[o.status] ? `<button class="btn g sm" onclick="adv(${o.id},'${NEXT[o.status]}')">${esc(B[o.status])}</button>` : ''}</div>
      ${o.order_items.map(i => `<div class="row" style="align-items:flex-start"><span class="mu"><b>${remaining(i)}x</b> ${esc(i.name)}${i.returned_qty ? ` <span class="badge b">${i.returned_qty} ${esc(t('returnedTag'))}</span>` : ''}${i.note ? `<div style="font-size:12px;margin-top:2px">📝 ${esc(i.note)}</div>` : ''}</span>${remaining(i) > 0 ? `<button class="btn g sm" onclick="returnItem(${i.id})">↩ ${esc(t('returnBtn'))}</button>` : ''}</div>`).join('')}</div>`).join('') || `<p class="mu">${esc(t('noOrdersYet'))}</p>`}
    <div class="row" style="margin-top:6px"><b>${esc(t('total'))}</b><span class="tot">${money(sessTotal(s))}</span></div>
    <button class="btn ${s.status === 'bill_requested' ? 'ok' : 'g'} w" style="margin-top:6px" onclick="done('${s.id}')">${esc(t('paidDone'))}</button></div>`;
  });
  return h;
}

function qrView() {
  const base = new URL('./', location.href).href;
  const list = (ST.tables || []).filter(tb => ST.br === 0 || tb.branch_id === ST.br);
  return `<div class="noprint">${branchChips()}<p class="mu">${esc(t('qrHint'))}</p><button class="btn" onclick="window.print()">${esc(t('printQr'))}</button></div>
  <div class="qr-grid">${list.map(tb => {
    const q = qrcode(0, 'H'); q.addData(base + '?t=' + tb.token); q.make();
    return `<div class="qr-card"><div class="qr-br">${esc(tb.branches.name)}</div><div class="qr-no">${esc(tb.label)}</div>
      <img src="${q.createDataURL(8, 4)}" alt="QR"><div class="qr-sc">SCAN · สั่งอาหาร · မှာယူရန် · 扫码点餐</div></div>`;
  }).join('')}</div>`;
}

function menuView() {
  let h = `<div class="card" id="addf"><b>${esc(t('addItemTitle'))}</b>
  <select id="ac" class="in">${ST.cats.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select>
  <input id="an" class="in" placeholder="${esc(t('itemName'))}"><input id="at" class="in" placeholder="${esc(t('thaiName'))}"><input id="ap" class="in" type="number" placeholder="${esc(t('pricePlaceholder'))}">
  <input id="ai" class="in" placeholder="${esc(t('photoUrl'))}"><button class="btn w" style="margin-top:6px" onclick="addItem()">${esc(t('addBtn'))}</button></div>`;
  ST.cats.forEach(c => {
    const l = ST.menu.filter(m => m.category_id === c.id); if (!l.length) return;
    h += `<h2>${esc(c.name)}</h2><div class="card" style="padding:4px 12px">${l.map(i => `<div class="ar">
    <div style="flex:1;min-width:0"><b>${esc(i.name)}</b><br><span class="mu">${esc(i.name_th)}</span></div>
    <input type="number" value="${i.price}" onchange="upd(${i.id},{price:+this.value})">
    <label><input type="checkbox" ${i.active ? 'checked' : ''} onchange="upd(${i.id},{active:this.checked})"> ${esc(t('on'))}</label>
    <button class="btn g sm" onclick="openOptEditor(${i.id})">⚙</button>
    <button class="btn g sm" onclick="delItem(${i.id})">✕</button></div>`).join('')}</div>`;
  });
  return h;
}

function admin() {
  const tabs = [['dash', 'dashTab'], ['live', 'liveTables'], ['menu', 'menuTab'], ['qr', 'qrTab']];
  const body = ST.tab === 'live' ? liveView() : ST.tab === 'menu' ? menuView() : ST.tab === 'qr' ? qrView() : dashView();
  return `<div class="wrap"><div class="chips noprint">${tabs.map(([k, l]) => `<button class="chip ${ST.tab === k ? 'on' : ''}" onclick="tab('${k}')">${esc(t(l))}</button>`).join('')}</div>${body}</div>`;
}

function setTypeFilter(f) { liveTypeFilter = f; render(); }

async function openTakeAwayModal() {
  if (!ST.menu.length) await loadMenu();
  const activeMenu = ST.menu.filter(m => m.active);
  const defaultBr = ST.br || (ST.brs[0] && ST.brs[0].id) || 1;
  const root = $('#modal-root');
  root.innerHTML = `<div class="modal-backdrop" id="ta-bg"><div class="modal-card" style="max-width:440px;text-align:left;max-height:85vh;overflow:auto">
    <div class="modal-title">${esc(t('takeAwayTitle'))}</div>
    <label class="mu" style="display:block;margin-top:8px">${esc(t('takeAwayBranch'))}</label>
    <select id="ta-br" class="in">${ST.brs.map(b => `<option value="${b.id}" ${b.id === defaultBr ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select>
    <label class="mu" style="display:block;margin-top:6px">${esc(t('takeAwayLabel'))}</label>
    <input id="ta-lbl" class="in" placeholder="${esc(t('takeAwayLabelPH'))}">
    <div style="margin-top:8px;max-height:260px;overflow:auto;border-top:1px solid var(--ln)">
      ${activeMenu.map(m => `<div style="padding:8px 0;border-bottom:1px solid var(--ln)">
        <div class="row">
          <div style="flex:1;min-width:0"><b>${esc(m.name)}</b> <span class="pr">${money(m.price)}</span></div>
          <input type="number" min="0" max="20" value="0" data-ta-qty="${m.id}" style="width:68px;padding:6px;border:1px solid var(--ln);border-radius:8px;background:var(--card)">
        </div>
        <input type="text" maxlength="200" data-ta-note="${m.id}" class="in" style="margin:6px 0 0;padding:7px 9px;font-size:13px" placeholder="${esc(t('takeAwayNotePH'))}">
      </div>`).join('')}
    </div>
    <div class="modal-actions" style="margin-top:12px">
      <button class="btn g" id="ta-cancel">${esc(t('cancel'))}</button>
      <button class="btn ok" id="ta-ok">${esc(t('takeAwayCreate'))}</button>
    </div>
  </div></div>`;

  const close = () => { root.innerHTML = ''; };
  $('#ta-cancel').onclick = close;
  $('#ta-bg').onclick = e => { if (e.target.id === 'ta-bg') close(); };
  $('#ta-ok').onclick = async () => {
    const items = [];
    document.querySelectorAll('[data-ta-qty]').forEach(inp => {
      const id = +inp.dataset.taQty;
      const qty = parseInt(inp.value, 10) || 0;
      if (qty > 0) {
        const noteEl = document.querySelector(`[data-ta-note="${id}"]`);
        const note = (noteEl?.value || '').trim() || null;
        items.push({ id, qty, note });
      }
    });
    if (!items.length) return showToast('!', t('takeAwayNeedItem'), true);
    const brId = +$('#ta-br').value;
    const lbl = $('#ta-lbl').value.trim() || 'Take Away';
    const { data, error } = await sb.rpc('create_takeaway_order', {
      p_branch_id: brId,
      p_label: lbl,
      p_items: items
    });
    if (error) return showToast('Failed', error.message, true);
    close();
    showToast('✓', `${t('takeAwayCreated')} #${data?.order_id || ''}`);
    refresh();
  };
}

async function tab(k) {
  ST.tab = k;
  try {
    if (k === 'dash') await loadDash();
    if (k === 'menu') await loadMenu();
    if (k === 'qr') {
      const { data } = await sb.from('tables').select('id,label,token,branch_id,branches(name)').order('id');
      ST.tables = data || [];
    }
  } catch (e) {}
  render();
}

async function setBr(b) {
  ST.br = b;
  if (ST.tab === 'dash') { try { await loadDash(); } catch (e) {} }
  render();
}

async function setRange(r) {
  ST.range = r;
  try { await loadDash(); } catch (e) {}
  render();
}

async function returnItem(id) {
  const item = ST.sess.flatMap(s => s.orders || []).flatMap(o => o.order_items).find(i => i.id === id);
  if (!item || remaining(item) < 1) return;
  const res = await showReturnModal({ name: item.name, max: remaining(item) });
  if (!res) return;
  const { data, error } = await sb.rpc('return_item', { p_item_id: id, p_qty: res.qty, p_reason: res.reason });
  if (error || !data) return showToast('Failed', error ? error.message : 'Not allowed (admin + 2FA, open table only).', true);
  showToast('✓', `${item.name} ×${res.qty}`);
  refresh();
}

async function done(id) {
  getAudioCtx();
  const ok = await showConfirm({
    title: t('closeSessionTitle'),
    text: t('closeSessionText'),
    lottieUrl: LOTTIE.bill,
    fallbackEmoji: '🧾',
    okText: t('paidDoneBtn')
  });
  if (!ok) return;
  const { data, error } = await sb.rpc('close_session', { p_session_id: id });
  if (error || !data) return showToast('Failed', error ? error.message : 'Not allowed (admin + 2FA required).', true);
  seenBillSessions.delete(id);
  showToast('✓', t('paidDoneBtn'));
  refresh();
}

async function upd(id, patch) {
  const { error } = await sb.from('menu_items').update(patch).eq('id', id);
  if (error) showToast('Update failed', error.message, true); else showToast('✓', t('menuTab'));
  await loadMenu();
  render();
}

async function delItem(id) {
  const ok = await showConfirm({
    title: t('delItemTitle'),
    text: t('delItemText'),
    fallbackEmoji: '🗑️',
    danger: true,
    okText: t('deleteBtn')
  });
  if (!ok) return;
  const { error } = await sb.from('menu_items').delete().eq('id', id);
  if (error) showToast('Delete failed', error.message, true); else showToast('✓', t('deleteBtn'));
  await loadMenu();
  render();
}

async function addItem() {
  const n = $('#an').value.trim(), p = +$('#ap').value;
  if (!n || !p) return showToast('!', t('itemName') + ' + ' + t('pricePlaceholder'), true);
  const { error } = await sb.from('menu_items').insert({
    category_id: +$('#ac').value,
    name: n,
    name_th: $('#at').value.trim() || null,
    price: p,
    image_url: $('#ai').value.trim() || null
  });
  if (error) return showToast('Add failed', error.message, true);
  showToast('✓', n);
  await loadMenu();
  render();
}

const seenCalls = {};
let callsInit = false;
function notifyStaffCalls() {
  if (!ME || ME.role !== 'admin') return;
  (ST.sess || []).forEach(s => {
    const cur = s.staff_called_at || null;
    if (callsInit && cur && cur !== seenCalls[s.id]) {
      const tbl = `${s.tables?.branches?.name || ''} · ${t('table')} ${s.tables?.label || ''}`.trim();
      sendWebPush('🔔 ' + t('callingStaff'), tbl, 'call-' + s.id, 'bill');
      showToast('🔔 ' + t('callingStaff'), tbl);
    }
    seenCalls[s.id] = cur;
  });
  callsInit = true;
}
async function ackCall(id) {
  getAudioCtx();
  const { data, error } = await sb.rpc('ack_staff_call', { p_session_id: id });
  if (error || !data) return showToast('Failed', error ? error.message : 'Not allowed (admin + 2FA required).', true);
  seenCalls[id] = null;
  refresh();
}

/* ---------- option editor (admin) ---------- */
const OPT_I18N = {
  en: { oeTitle: 'Options', oeGroupName: 'Group name (e.g. Spicy level)', oeThai: 'Thai name', oeRequired: 'Required', oeMax: 'Max choices', oeAddOpt: '+ Add option', oeAddGroup: '+ Add option group', oeOptName: 'Option name', oeExtra: 'Extra ฿', oeAvail: 'In stock', oeClose: 'Close', oeNone: 'No option groups yet.' },
  th: { oeTitle: 'ตัวเลือก', oeGroupName: 'ชื่อกลุ่ม (เช่น ความเผ็ด)', oeThai: 'ชื่อภาษาไทย', oeRequired: 'จำเป็น', oeMax: 'เลือกได้สูงสุด', oeAddOpt: '+ เพิ่มตัวเลือก', oeAddGroup: '+ เพิ่มกลุ่มตัวเลือก', oeOptName: 'ชื่อตัวเลือก', oeExtra: 'บวกเพิ่ม ฿', oeAvail: 'มีของ', oeClose: 'ปิด', oeNone: 'ยังไม่มีกลุ่มตัวเลือก' },
  my: { oeTitle: 'Option များ', oeGroupName: 'အုပ်စုအမည် (ဥပမာ အစပ်အဆင့်)', oeThai: 'ထိုင်းအမည်', oeRequired: 'မဖြစ်မနေ', oeMax: 'အများဆုံးရွေးရန်', oeAddOpt: '+ Option ထည့်ရန်', oeAddGroup: '+ Option အုပ်စု ထည့်ရန်', oeOptName: 'Option အမည်', oeExtra: 'ထပ်ကြေး ฿', oeAvail: 'ရှိသည်', oeClose: 'ပိတ်မည်', oeNone: 'Option အုပ်စု မရှိသေးပါ။' },
  zh: { oeTitle: '选项', oeGroupName: '分组名称（如：辣度）', oeThai: '泰文名称', oeRequired: '必选', oeMax: '最多可选', oeAddOpt: '+ 添加选项', oeAddGroup: '+ 添加选项组', oeOptName: '选项名称', oeExtra: '加价 ฿', oeAvail: '有货', oeClose: '关闭', oeNone: '还没有选项组。' },
  ru: { oeTitle: 'Опции', oeGroupName: 'Название группы (напр. Острота)', oeThai: 'Название на тайском', oeRequired: 'Обязательно', oeMax: 'Макс. выбор', oeAddOpt: '+ Добавить опцию', oeAddGroup: '+ Добавить группу опций', oeOptName: 'Название опции', oeExtra: 'Доплата ฿', oeAvail: 'В наличии', oeClose: 'Закрыть', oeNone: 'Групп опций пока нет.' }
};
Object.keys(OPT_I18N).forEach(l => { if (!I18N[l]) I18N[l] = {}; Object.assign(I18N[l], OPT_I18N[l]); });

const OE = { itemId: 0, groups: [] };
async function openOptEditor(id) { OE.itemId = id; if (await oeLoad()) oeRender(); }
async function oeLoad() {
  const { data, error } = await sb.from('option_groups').select('*, options(*)').eq('menu_item_id', OE.itemId).order('sort').order('id');
  if (error) { showToast('Options', error.message + ' (run migration_options.sql)', true); return false; }
  OE.groups = (data || []).map(g => Object.assign({}, g, { options: (g.options || []).slice().sort((a, b) => ((a.sort || 0) - (b.sort || 0)) || (a.id - b.id)) }));
  return true;
}
function oeRender() {
  const item = ST.menu.find(m => m.id === OE.itemId);
  $('#modal-root').innerHTML = `<div class="modal-backdrop"><div class="modal-card" style="width:min(560px,94vw);max-height:88vh;overflow:auto;text-align:left">
    <div class="row"><b style="font-size:18px">${esc(t('oeTitle'))}: ${esc(item ? item.name : '')}</b><button class="btn g sm" onclick="oeClose()">${esc(t('oeClose'))}</button></div>
    ${OE.groups.length ? '' : `<p class="mu">${esc(t('oeNone'))}</p>`}
    ${OE.groups.map(g => `<div class="card" style="margin-top:10px">
      <input class="in" value="${esc(g.name)}" placeholder="${esc(t('oeGroupName'))}" onchange="oeSet('option_groups',${g.id},'name',this.value.trim())">
      <input class="in" value="${esc(g.name_th || '')}" placeholder="${esc(t('oeThai'))}" onchange="oeSet('option_groups',${g.id},'name_th',this.value.trim()||null)">
      <div class="row" style="flex-wrap:wrap"><label><input type="checkbox" ${g.required ? 'checked' : ''} onchange="oeSet('option_groups',${g.id},'required',this.checked)"> ${esc(t('oeRequired'))}</label>
        <label>${esc(t('oeMax'))} <input type="number" min="1" class="in" style="width:64px;display:inline-block;margin:0" value="${g.max_select}" onchange="oeSet('option_groups',${g.id},'max_select',Math.max(1,parseInt(this.value,10)||1))"></label>
        <button class="btn g sm" onclick="oeDel('option_groups',${g.id})">✕</button></div>
      ${g.options.map(o => `<div class="ar" style="flex-wrap:wrap">
        <input class="in" style="flex:2;min-width:120px;margin:0" value="${esc(o.name)}" placeholder="${esc(t('oeOptName'))}" onchange="oeSet('options',${o.id},'name',this.value.trim())">
        <input class="in" style="flex:2;min-width:100px;margin:0" value="${esc(o.name_th || '')}" placeholder="${esc(t('oeThai'))}" onchange="oeSet('options',${o.id},'name_th',this.value.trim()||null)">
        <input type="number" min="0" value="${o.price_add}" title="${esc(t('oeExtra'))}" onchange="oeSet('options',${o.id},'price_add',Math.max(0,+this.value||0))">
        <label><input type="checkbox" ${o.available ? 'checked' : ''} onchange="oeSet('options',${o.id},'available',this.checked)"> ${esc(t('oeAvail'))}</label>
        <button class="btn g sm" onclick="oeDel('options',${o.id})">✕</button></div>`).join('')}
      <button class="btn g sm" style="margin-top:6px" onclick="oeAddOpt(${g.id})">${esc(t('oeAddOpt'))}</button></div>`).join('')}
    <button class="btn w" style="margin-top:10px" onclick="oeAddGroup()">${esc(t('oeAddGroup'))}</button></div></div>`;
}
function oeClose() { $('#modal-root').innerHTML = ''; }
async function oeSet(tbl, id, col, val) {
  const { error } = await sb.from(tbl).update({ [col]: val }).eq('id', id);
  if (error) showToast('Save failed', error.message, true); else showToast('✓', '');
}
async function oeAddGroup() {
  const { error } = await sb.from('option_groups').insert({ menu_item_id: OE.itemId, name: 'New group', required: false, max_select: 1, sort: OE.groups.length });
  if (error) return showToast('Failed', error.message, true);
  if (await oeLoad()) oeRender();
}
async function oeAddOpt(gid) {
  const g = OE.groups.find(x => x.id === gid);
  const { error } = await sb.from('options').insert({ group_id: gid, name: 'New option', price_add: 0, available: true, sort: g ? g.options.length : 0 });
  if (error) return showToast('Failed', error.message, true);
  if (await oeLoad()) oeRender();
}
async function oeDel(tbl, id) {
  const ok = await showConfirm({ title: t('delItemTitle'), text: t('delItemText'), fallbackEmoji: '🗑️', danger: true, okText: t('deleteBtn') });
  if (ok) {
    const { error } = await sb.from(tbl).delete().eq('id', id);
    if (error) showToast('Failed', error.message, true);
    await oeLoad();
  }
  oeRender();
}

boot();
