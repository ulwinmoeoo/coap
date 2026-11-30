const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const money = n => '฿' + Number(n || 0).toLocaleString();
const hm = x => new Date(x).toTimeString().slice(0, 5);
const view = h => { const el = $('#app'); if (el) el.innerHTML = h; };
const NEXT = { new: 'cooking', cooking: 'serving' };

let savedLang = 'en';
try {
  const l = localStorage.getItem('coap_staff_lang');
  if (l && I18N[l]) savedLang = l;
} catch (e) {}

let ME = null;
const ST = { tab: 'dash', range: 'today', br: 0, sess: [], orders: [], menu: [], cats: [], brs: [], tables: [],
  dash: null, dashErr: '', fid: null, started: false, lang: savedLang };
const t = k => (I18N[ST.lang] && I18N[ST.lang][k]) || I18N.en[k] || k;
const btnLbl = () => ({ new: t('startCooking'), cooking: t('markServing') });

function langBarHtml() {
  const cur = LANGS.find(x => x.code === ST.lang) || LANGS[0];
  return `<div class="lang-wrap">
    <span class="lang-flag" aria-hidden="true">${cur.flag}</span>
    <select class="lang-select" aria-label="Language" onchange="setLang(this.value)">
      ${LANGS.map(x => `<option value="${x.code}" ${ST.lang === x.code ? 'selected' : ''}>${x.flag} ${esc(x.label)}</option>`).join('')}
    </select>
  </div>`;
}
function setLang(code) {
  if (!I18N[code]) return;
  ST.lang = code;
  document.documentElement.lang = code;
  try { localStorage.setItem('coap_staff_lang', code); } catch (e) {}
  if (!ME) return boot();
  render();
}

function withTimeout(promise, ms = 6000, label = 'Connection timed out') {
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error(label)), ms))]);
}
function showFatalError(msg) {
  view(`<div class="center">
    <div style="font-size:40px;margin-bottom:8px">⚠️</div>${langBarHtml()}
    <h1>Staff Portal Error</h1>
    <p class="err" style="word-break:break-word">${esc(msg)}</p>
    <p class="mu">Check your internet connection, config.js, or Supabase permissions.</p>
    <button class="btn w" onclick="location.reload()">Reload</button>
  </div>`);
}
if (!window.supabase || !window.CFG || !CFG.url || !CFG.key) {
  showFatalError('Missing Supabase SDK or config.js (CFG.url / CFG.key).');
}
const sb = (window.supabase && window.CFG && CFG.url && CFG.key) ? supabase.createClient(CFG.url, CFG.key) : null;

const LOTTIE = {
  cooking: 'https://lottie.host/b41e5f7c-b39d-4c89-993a-2b1be5673788/LBghcwNCFv.lottie',
  serving: 'https://lottie.host/81e2c5aa-7a75-4703-b811-1eb7dbba0350/YPrU0xF0Px.lottie',
  bill: 'https://lottie.host/d8f5d6b7-1f8e-4821-8b2f-27c0794d4822/5RGXk9GFvC.lottie',
  done: 'https://lottie.host/3a7b9c1d-5e4f-4a2b-9c8d-1e2f3a4b5c6d/pO0RxNF8cg.lottie'
};

/* ---------- sound + web push ---------- */
let audioCtx = null;
function getAudioCtx() {
  if (!audioCtx) { const C = window.AudioContext || window.webkitAudioContext; if (C) audioCtx = new C(); }
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  return audioCtx;
}
const ALERT_BOOST = 3.2;   // loudness: 1.8 = loud, 3.2 = very loud, 4+ = maximum (may distort)
let audioBus = null;
function getBus(ctx) {
  if (audioBus && audioBus.ctx === ctx) return audioBus.node;
  const boost = ctx.createGain(); boost.gain.value = ALERT_BOOST;
  const limiter = ctx.createDynamicsCompressor();   // hard limiter: loud but not broken
  limiter.threshold.value = -4; limiter.knee.value = 0; limiter.ratio.value = 20;
  limiter.attack.value = 0.001; limiter.release.value = 0.08;
  boost.connect(limiter); limiter.connect(ctx.destination);
  audioBus = { ctx, node: boost };
  return boost;
}
function playTone(freq = 2093, duration = 0.2, delay = 0, type = 'square', peak = 1.0) {
  try {
    const ctx = getAudioCtx(); if (!ctx) return;
    const start = ctx.currentTime + delay, osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.type = type; osc.frequency.setValueAtTime(freq, start);
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(peak, start + 0.008);
    gain.gain.setValueAtTime(peak, start + duration * 0.7);
    gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
    osc.connect(gain); gain.connect(getBus(ctx));
    osc.start(start); osc.stop(start + duration + 0.03);
  } catch (e) {}
}
// Phone speakers are loudest around 2-4 kHz, so these notes are high on purpose.
function playAlertSound(kind = 'order') {
  if (kind === 'bill') {            // urgent: rising 3 notes, 3 times
    [0, 0.85, 1.7].forEach(o => {
      playTone(2093, 0.2, o, 'square', 1);
      playTone(2637, 0.2, o + 0.22, 'square', 1);
      playTone(3136, 0.4, o + 0.44, 'square', 1);
    });
  } else {                          // new order: ding-dong, 3 times
    [0, 0.6, 1.2].forEach(o => {
      playTone(2093, 0.18, o, 'square', 1);
      playTone(2637, 0.34, o + 0.2, 'square', 1);
    });
  }
}
document.addEventListener('pointerdown', () => { getAudioCtx(); }, { passive: true });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

async function showSystemNotification(title, opts) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return false;
  try {
    if ('serviceWorker' in navigator) {
      const reg = await Promise.race([navigator.serviceWorker.ready, new Promise(r => setTimeout(() => r(null), 2500))]);
      if (reg) { await reg.showNotification(title, opts); return true; }
    }
  } catch (e) {}
  try { new Notification(title, opts); return true; } catch (e) {}
  return false;
}
function sendWebPush(title, body, tag = 'staff-alert', soundKind = 'order') {
  playAlertSound(soundKind);
  try { if (navigator.vibrate) navigator.vibrate(soundKind === 'bill' ? [250, 120, 250, 120, 250] : [200, 100, 200]); } catch (e) {}
  showSystemNotification(title, { body, tag, renotify: true, vibrate: [200, 100, 200] });
}

let wakeLock = null;
async function keepAwake() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible') wakeLock = await navigator.wakeLock.request('screen');
  } catch (e) {}
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (ST.wake) keepAwake();
  if (ME && typeof refresh === 'function') refresh();
});

async function enableNotiAndSound() {
  getAudioCtx(); playAlertSound('bill');
  ST.wake = true; keepAwake();
  if (!('Notification' in window)) {
    showToast('Sound alerts on', 'System notifications are not supported here (iPhone: Share → Add to Home Screen first).');
    return render();
  }
  if (Notification.permission === 'default') { try { await Notification.requestPermission(); } catch (e) {} }
  if (Notification.permission === 'granted') {
    const ok = await showSystemNotification('🔔 Staff Alerts Enabled', { body: 'You will be alerted for new orders and bills.', tag: 'staff-perm', renotify: true });
    showToast(ok ? 'Push enabled' : 'Sound + toast only', ok ? 'Keep this page open. Screen stays awake.' : 'System notification could not be shown on this browser.', !ok);
  } else showToast('Notifications blocked', 'Allow notifications for this site in browser settings.', true);
  render();
}

let firstLoadDone = false;
const seenOrderIds = new Set(), seenOrderStatus = {}, seenBillSessions = new Set();
function notifyStaffChanges() {
  if (ME?.role === 'kitchen') {
    ST.orders.forEach(o => {
      if (!firstLoadDone) { seenOrderIds.add(o.id); seenOrderStatus[o.id] = o.status; return; }
      if (!seenOrderIds.has(o.id)) {
        seenOrderIds.add(o.id); seenOrderStatus[o.id] = o.status;
        sendWebPush('🆕 New Order #' + o.id, `Table ${o.table_label} placed a new order!`, 'k-ord-' + o.id);
        showToast('New Order!', `Table ${o.table_label} · Order #${o.id}`);
      } else seenOrderStatus[o.id] = o.status;
    });
  } else {
    ST.sess.forEach(s => {
      const tbl = `${s.tables?.branches?.name || ''} · Table ${s.tables?.label || ''}`.trim();
      (s.orders || []).forEach(o => {
        if (!firstLoadDone) { seenOrderIds.add(o.id); seenOrderStatus[o.id] = o.status; return; }
        if (!seenOrderIds.has(o.id)) {
          seenOrderIds.add(o.id); seenOrderStatus[o.id] = o.status;
          sendWebPush('🆕 New Order #' + o.id, `${tbl} placed an order.`, 'a-ord-' + o.id);
          showToast('New Order!', `${tbl} · #${o.id}`);
        } else seenOrderStatus[o.id] = o.status;
      });
      if (s.status === 'bill_requested') {
        if (!firstLoadDone) seenBillSessions.add(s.id);
        else if (!seenBillSessions.has(s.id)) {
          seenBillSessions.add(s.id);
          sendWebPush('🧾 Bill Requested!', `${tbl} asked for the bill.`, 'bill-' + s.id, 'bill');
          showToast('Bill Requested!', `${tbl} asked for the bill.`);
        }
      } else seenBillSessions.delete(s.id);
    });
  }
  firstLoadDone = true;
}

/* ---------- toast + modals ---------- */
function showToast(title, msg, error = false) {
  const box = $('#toast-box'); if (!box) return;
  if (box.children.length > 2) box.firstChild.remove();
  const el = document.createElement('div');
  el.className = `toast-card ${error ? 'error' : ''}`;
  el.innerHTML = `<div class="toast-thumb">${error ? '⚠️' : '🔔'}</div>
    <div class="toast-info"><div class="toast-title">${esc(title)}</div><div class="toast-sub">${esc(msg)}</div></div>
    <div class="toast-check">${error ? '!' : '✓'}</div><div class="toast-bar"></div>`;
  box.appendChild(el);
  setTimeout(() => { el.classList.add('hide'); setTimeout(() => el.remove(), 280); }, 2600);
}

function showConfirm({ title, text, lottieUrl = LOTTIE.done, fallbackEmoji = '✅', danger = false, okText = 'Confirm', showCancel = true }) {
  return new Promise(resolve => {
    const root = $('#modal-root');
    root.innerHTML = `<div class="modal-backdrop" id="m-bg"><div class="modal-card">
      <div class="lottie-wrap" style="width:114px;height:114px">
        <dotlottie-player src="${lottieUrl}" background="transparent" speed="1" style="width:96px;height:96px" loop autoplay
          onerror="this.outerHTML='<div style=font-size:44px>${fallbackEmoji}</div>'"></dotlottie-player>
      </div>
      <div class="modal-title">${esc(title)}</div>
      <div class="modal-text">${esc(text)}</div>
      <div class="modal-actions">
        ${showCancel ? `<button class="btn g" id="m-cancel">${esc(t('cancel'))}</button>` : ''}
        <button class="btn ${danger ? 'danger' : 'ok'}" id="m-ok">${esc(okText)}</button>
      </div></div></div>`;
    const close = v => { root.innerHTML = ''; resolve(v); };
    if (showCancel) $('#m-cancel').onclick = () => close(false);
    $('#m-ok').onclick = () => close(true);
    $('#m-bg').onclick = e => { if (e.target.id === 'm-bg' && showCancel) close(false); };
  });
}

function showReturnModal({ name, max }) {
  return new Promise(resolve => {
    const root = $('#modal-root');
    root.innerHTML = `<div class="modal-backdrop" id="m-bg"><div class="modal-card">
      <div class="modal-title">${esc(t('returnItemTitle'))}</div>
      <div class="modal-text">${esc(name)}</div>
      <label class="mu" style="display:block;text-align:left">${esc(t('returnQty'))} (1–${max})</label>
      <input id="r-qty" class="in" type="number" min="1" max="${max}" value="1" inputmode="numeric">
      <label class="mu" style="display:block;text-align:left">${esc(t('returnReason'))}</label>
      <input id="r-why" class="in" placeholder="${esc(t('returnReasonPH'))}">
      <div class="modal-actions">
        <button class="btn g" id="m-cancel">${esc(t('cancel'))}</button>
        <button class="btn danger" id="m-ok">${esc(t('returnConfirm'))}</button>
      </div></div></div>`;
    const close = v => { root.innerHTML = ''; resolve(v); };
    $('#m-cancel').onclick = () => close(null);
    $('#m-ok').onclick = () => {
      const q = Math.max(1, Math.min(max, parseInt($('#r-qty').value, 10) || 1));
      close({ qty: q, reason: $('#r-why').value.trim() || null });
    };
    $('#m-bg').onclick = e => { if (e.target.id === 'm-bg') close(null); };
  });
}
