'use strict';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => Math.round(n || 0).toLocaleString('vi-VN') + ' đ';
const when = iso => iso ? new Date(iso).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : '';
const localInput = d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const today = () => day(new Date().toISOString());
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

const store = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* chế độ riêng tư */ } },
  del: k => { try { localStorage.removeItem(k); } catch { /* bỏ qua */ } }
};

let S = null, token = store.get('haha_token'), tab = 'orders', filter = 'open', query = '', busy = false;
let range = null;

/* ---------- Kết nối: Google Apps Script, hoặc dữ liệu thử trên máy ---------- */
const demo = !API_URL;
let mem = null;
function demoCall(req) {
  const load = () => {
    if (!mem) { try { mem = JSON.parse(store.get('haha_demo')); } catch { mem = null; } }
    return mem;
  };
  const env = {
    now: () => new Date().toISOString(), id: uid, hash: s => 'demo:' + s,
    fails: { get: () => 0, set: () => {} },
    session: { set: (t, u) => store.set('haha_s_' + t, u), get: t => store.get('haha_s_' + t), del: t => store.del('haha_s_' + t), dropUser: () => {} }
  };
  const makeDb = data => ({
    data,
    all: t => data[t].map(r => ({ ...r })),
    insert: (t, r) => data[t].push({ ...r }),
    update: (t, id, p) => Object.assign(data[t].find(r => r.id === id), p)
  });
  if (!load()) {
    const empty = {}; Object.keys(SCHEMA).forEach(k => empty[k] = []);
    seed(makeDb(empty), env, '123456', '111111');
    mem = empty;
  }
  const db = makeDb(JSON.parse(JSON.stringify(mem)));
  const res = handle(db, env, req);
  if (res.ok) { mem = db.data; store.set('haha_demo', JSON.stringify(mem)); }
  return JSON.parse(JSON.stringify(res));
}

async function api(action, data, quiet) {
  if (busy) return false;
  busy = true;
  $$('button').forEach(b => b.disabled = true);
  let res;
  try {
    const req = { action, data, token };
    if (demo) res = demoCall(req);
    else {
      // text/plain để trình duyệt không gửi yêu cầu kiểm tra CORS mà Apps Script không hỗ trợ
      const r = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(req) });
      res = await r.json();
    }
  } catch (e) {
    res = { ok: false, error: 'Không kết nối được. Kiểm tra mạng rồi bấm lại.' };
  }
  busy = false;
  $$('button').forEach(b => b.disabled = false);
  if (!res.ok) {
    if (res.auth) { logoutLocal(); }
    if (!quiet) toast(res.error);
    return false;
  }
  if (res.token) { token = res.token; store.set('haha_token', token); }
  if (res.state) S = res.state;
  return true;
}
function logoutLocal() { token = null; S = null; store.del('haha_token'); $('#dlg').close(); render(); }
let toastTimer;
function toast(m) {
  const t = $('#toast'), d = $('#dlg');
  (d.open ? d : document.body).appendChild(t);
  t.textContent = m; t.style.display = 'block';
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.style.display = 'none', 3500);
}

/* ---------- Hộp thoại ---------- */
function modal(html, onSubmit) {
  const d = $('#dlg');
  document.body.appendChild($('#toast'));
  d.innerHTML = `<form method="dialog">${html}<div class="row between" style="margin-top:14px">
    <button type="button" data-close>Đóng</button>${onSubmit ? '<button class="p" type="submit">Lưu</button>' : ''}</div></form>`;
  $('[data-close]', d).onclick = () => d.close();
  const f = $('form', d), reqId = uid();
  f.onsubmit = async e => {
    e.preventDefault();
    if (!onSubmit) return;
    const data = Object.fromEntries(new FormData(f));
    $$('input[type=checkbox]', f).forEach(c => data[c.name] = c.checked);
    if (await onSubmit({ ...data, reqId }, f) !== false) render();
  };
  if (!d.open) d.showModal();
  return f;
}
const field = (label, name, value = '', attrs = '') => `<label>${label}<input name="${name}" value="${esc(value)}" ${attrs}></label>`;
const num_ = 'type="number" min="0" step="any" inputmode="decimal"';
const check = (label, name, on) => `<label class="ck"><input type="checkbox" name="${name}" ${on ? 'checked' : ''}>${label}</label>`;
const options = (list, sel) => list.map(([v, t]) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(t)}</option>`).join('');
const methods = `<label>Hình thức<select name="method">${options([['Tiền mặt', 'Tiền mặt'], ['Chuyển khoản', 'Chuyển khoản']])}</select></label>`;

const cust = id => S.customers.find(c => c.id === id) || { name: '?', phone: '', packageKg: 0 };
const items = o => JSON.parse(o.items || '[]');
const owes = o => o.status === 'Đã hủy' ? 0 : o.total - o.paid;
const isOpen = o => o.status !== 'Đã giao' && o.status !== 'Đã hủy';
const late = o => isOpen(o) && o.dueAt && new Date(o.dueAt) < new Date();

/* ---------- VietQR (tạo ngay trên máy, không gửi dữ liệu đi đâu) ---------- */
function crc16(s) {
  let c = 0xFFFF;
  for (let i = 0; i < s.length; i++) {
    c ^= s.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) c = ((c & 0x8000) ? (c << 1) ^ 0x1021 : c << 1) & 0xFFFF;
  }
  return c.toString(16).toUpperCase().padStart(4, '0');
}
const tlv = (id, v) => id + String(v.length).padStart(2, '0') + v;
function vietQR(bin, account, amount, info) {
  const bank = tlv('00', 'A000000727') + tlv('01', tlv('00', bin) + tlv('01', account)) + tlv('02', 'QRIBFTTA');
  const s = tlv('00', '01') + tlv('01', '12') + tlv('38', bank) + tlv('53', '704') + tlv('54', String(Math.round(amount))) +
    tlv('58', 'VN') + tlv('62', tlv('08', info.replace(/[^A-Za-z0-9 ]/g, '').slice(0, 25))) + '6304';
  return s + crc16(s);
}
function qrSvg(text) {
  const q = qrcode(0, 'M'); q.addData(text); q.make();
  return q.createSvgTag({ cellSize: 4, margin: 8, scalable: true });
}
const payQR = (o, amount) => S.settings.bankBin && S.settings.bankAccount && amount > 0
  ? qrSvg(vietQR(S.settings.bankBin, S.settings.bankAccount, amount, o.code.replace('-', ' '))) : '';

/* ---------- In phiếu và tem túi ---------- */
function print_(html) {
  const w = S.settings.paper === '58' ? 58 : 80;
  let st = $('#pagecss') || document.head.appendChild(Object.assign(document.createElement('style'), { id: 'pagecss' }));
  st.textContent = `@page{size:${w}mm auto;margin:0}@media print{#print{width:${w - 6}mm}}`;
  $('#print').innerHTML = html;
  window.print();
}
function receipt(o) {
  const c = cust(o.customerId), s = S.settings, rest = owes(o);
  print_(`<h1>${esc(s.shopName)}</h1><p class="c">${esc(s.shopAddress)}<br>${esc(s.shopPhone)}</p>
    <p class="code">${esc(o.code)}</p><p>Khách: ${esc(c.name)} ${esc(c.phone)}<br>Nhận: ${when(o.createdAt)}<br>Hẹn trả: <b>${when(o.dueAt)}</b></p>
    <table>${items(o).map(i => `<tr><td>${esc(i.name)}<br>${i.qty} ${esc(i.unit)} × ${money(i.price)}${i.covered ? ` (trừ gói ${i.covered} kg)` : ''}</td><td class="r">${money(i.amount)}</td></tr>`).join('')}
    ${o.shipFee ? `<tr><td>Phí giao nhận</td><td class="r">${money(o.shipFee)}</td></tr>` : ''}${o.discount ? `<tr><td>Giảm giá</td><td class="r">-${money(o.discount)}</td></tr>` : ''}
    <tr><td><b>Tổng</b></td><td class="r"><b>${money(o.total)}</b></td></tr><tr><td>Đã trả</td><td class="r">${money(o.paid)}</td></tr><tr><td><b>Còn lại</b></td><td class="r"><b>${money(rest)}</b></td></tr></table>
    ${o.note ? `<p>Ghi chú: ${esc(o.note)}</p>` : ''}${payQR(o, rest) ? `<div class="c">${payQR(o, rest)}<p>Quét để chuyển khoản</p></div>` : ''}<p class="c">${esc(s.footer)}</p>`);
}
function bagTag(o) {
  const link = location.href.split('#')[0] + '#o=' + o.code;
  print_(`<p class="code">${esc(o.code)}</p><div class="c">${qrSvg(link)}</div><p class="c"><b>${esc(cust(o.customerId).name)}</b><br>Hẹn: ${when(o.dueAt)}<br>${esc(o.note)}</p>`);
}

/* ---------- Đơn hàng ---------- */
function orderCard(o, extra = '') {
  const c = cust(o.customerId), rest = owes(o);
  return `<div class="card" data-order="${esc(o.id)}">
    <div class="row between"><b>${esc(o.code)} · ${esc(c.name)}</b><span class="tag">${esc(o.status)}</span></div>
    <div class="row between"><span class="mute">${items(o).map(i => `${esc(i.name)} ${i.qty} ${esc(i.unit)}`).join(', ') || 'Chưa cân'}</span><b>${money(o.total)}</b></div>
    <div class="row between mute"><span class="${late(o) ? 'bad' : ''}">${o.dueAt ? 'Hẹn ' + when(o.dueAt) : ''}${late(o) ? ' · TRỄ' : ''}</span><span class="${rest ? 'warn' : ''}">${rest ? 'Còn ' + money(rest) : (o.total ? 'Đã trả đủ' : '')}</span></div>${extra}</div>`;
}
function viewOrders() {
  const q = query.toLowerCase();
  const list = S.orders.filter(o => {
    if (q) { const c = cust(o.customerId); return (o.code + ' ' + c.name + ' ' + c.phone).toLowerCase().includes(q); }
    return filter === 'open' ? isOpen(o) : filter === 'ready' ? o.status === 'Sẵn sàng' : filter === 'debt' ? owes(o) > 0 : true;
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 150);
  return `<button class="p" style="width:100%" id="new">+ Nhận đơn mới</button>
    <label><input id="q" placeholder="Tìm mã đơn, tên, số điện thoại" value="${esc(query)}"></label>
    <div class="row">${[['open', 'Đang làm'], ['ready', 'Sẵn sàng'], ['debt', 'Còn nợ'], ['all', 'Tất cả']].map(([k, t]) => `<button data-filter="${k}" class="${filter === k ? 'p' : ''}">${t}</button>`).join('')}</div>
    <div id="list">${list.map(o => orderCard(o)).join('') || '<p class="mute">Không có đơn nào.</p>'}</div>`;
}

function orderForm(o) {
  const used = o ? items(o) : [];
  const services = S.services.filter(s => s.active || used.some(i => i.serviceId === s.id));
  const c = o ? cust(o.customerId) : null;
  const f = modal(`<h2>${o ? 'Sửa đơn ' + esc(o.code) : 'Nhận đơn mới'}</h2>
    ${o ? `<p>${esc(c.name)} ${esc(c.phone)}</p>` : field('Số điện thoại', 'phone', '', 'type="tel" list="phones"') +
      `<datalist id="phones">${S.customers.filter(x => x.phone).map(x => `<option value="${esc(x.phone)}">${esc(x.name)}</option>`).join('')}</datalist>` +
      field('Tên khách', 'name', '', 'required')}
    <p class="mute" id="pkg"></p>
    ${services.map(s => field(`${esc(s.name)} (${money(s.price)}/${esc(s.unit)})`, 'q_' + s.id, (used.find(i => i.serviceId === s.id) || {}).qty || '', num_)).join('')}
    ${check('Trừ vào gói kg trả trước', 'usePackage', o ? o.packageKg > 0 : true)}
    ${check('Lấy đồ tận nhà', 'pickup', o?.pickup)}${check('Giao đồ tận nhà', 'delivery', o?.delivery)}
    ${field('Địa chỉ giao nhận', 'address', o?.address || '')}
    ${field('Phí giao nhận (đ)', 'shipFee', o?.shipFee || '', num_)}${field('Giảm giá (đ)', 'discount', o?.discount || '', num_)}
    ${field('Hẹn trả', 'due', localInput(o?.dueAt ? new Date(o.dueAt) : new Date(Date.now() + 86400000)), 'type="datetime-local"')}
    ${field('Ghi chú (vết bẩn, đồ dễ phai…)', 'note', o?.note || '')}
    ${o ? '' : field('Khách trả trước (đ)', 'paidNow', '', num_) + methods}
    <p class="big" id="sum"></p>`,
    async d => {
      d.items = services.map(s => ({ serviceId: s.id, qty: d['q_' + s.id] }));
      d.dueAt = d.due ? new Date(d.due).toISOString() : '';
      if (o) d.id = o.id;
      const before = new Set(S.orders.map(x => x.id));
      if (!await api('saveOrder', d)) return false;
      const saved = o ? S.orders.find(x => x.id === o.id) : S.orders.find(x => !before.has(x.id));
      render();
      if (saved) orderDetail(saved.id); else $('#dlg').close();
      return false;
    });
  const found = () => o ? c : S.customers.find(x => x.phone && x.phone === (f.phone.value || '').replace(/[^0-9+]/g, ''));
  const preview = () => {
    const k = found();
    const left = k ? k.packageKg + (o ? o.packageKg : 0) : 0;
    $('#pkg', f).textContent = k ? `Khách quen: ${k.name}${left ? ` · còn ${left} kg trong gói` : ''}` : '';
    const db = { all: () => S.services };
    try {
      const p = price(db, services.map(s => ({ serviceId: s.id, qty: f['q_' + s.id].value })), f.usePackage.checked ? left : 0);
      $('#sum', f).textContent = 'Tổng: ' + money(p.sum + Number(f.shipFee.value) - Number(f.discount.value));
    } catch (e) { $('#sum', f).textContent = e.userMessage || ''; }
  };
  f.oninput = e => {
    if (e.target.name === 'phone' && found()) { f.elements.name.value = found().name; f.address.value ||= found().address; }
    preview();
  };
  preview();
}

function orderDetail(id) {
  const o = S.orders.find(x => x.id === id);
  if (!o) return;
  const c = cust(o.customerId), rest = owes(o), owner = S.me.role === 'owner';
  const flow = ['Mới nhận', 'Đang giặt', 'Đang sấy', 'Sẵn sàng', 'Đã giao'];
  const f = modal(`${orderCard(o)}
    <p>${c.phone ? `<a href="tel:${esc(c.phone)}">Gọi ${esc(c.phone)}</a> · <a href="https://zalo.me/${esc(c.phone)}" target="_blank" rel="noopener">Zalo</a>` : ''}
    ${o.address ? `<br>Địa chỉ: ${esc(o.address)}` : ''}${o.note ? `<br>Ghi chú: ${esc(o.note)}` : ''}<br><span class="mute">Nhận ${when(o.createdAt)} bởi ${esc(o.createdBy)}</span></p>
    ${isOpen(o) ? `<div class="row">${flow.filter(s => s !== o.status).map(s => `<button type="button" data-st="${s}">${s}</button>`).join('')}</div>` : ''}
    <div class="row" style="margin-top:10px">
      ${rest > 0 ? '<button type="button" class="p" id="collect">Thu tiền</button>' : ''}
      ${payQR(o, rest) ? '<button type="button" id="showqr">Mã QR chuyển khoản</button>' : ''}
      <button type="button" id="r">In phiếu</button><button type="button" id="t">In tem túi</button>
      ${isOpen(o) ? '<button type="button" id="edit">Sửa đơn</button>' : ''}
      ${owner && o.paid > 0 ? '<button type="button" class="d" id="refund">Hoàn tiền</button>' : ''}
      ${owner && isOpen(o) ? '<button type="button" class="d" id="cancel">Hủy đơn</button>' : ''}
    </div><div class="qr" id="qrbox"></div>`);
  const act = async (action, data) => { if (await api(action, data)) { render(); orderDetail(id); } };
  $$('[data-st]', f).forEach(b => b.onclick = () => {
    if (b.dataset.st === 'Đã giao' && rest > 0 && !confirm(`Khách còn nợ ${money(rest)}. Giao đồ và ghi nợ?`)) return;
    act('setStatus', { id, status: b.dataset.st });
  });
  const on = (sel, fn) => { const b = $(sel, f); if (b) b.onclick = fn; };
  on('#r', () => receipt(o)); on('#t', () => bagTag(o)); on('#edit', () => orderForm(o));
  on('#showqr', () => $('#qrbox', f).innerHTML = payQR(o, rest) + `<p><b>${money(rest)}</b><br><span class="mute">Kiểm tra tiền đã về tài khoản rồi mới bấm Thu tiền.</span></p>`);
  on('#cancel', () => confirm('Hủy đơn này?') && act('setStatus', { id, status: 'Đã hủy' }));
  on('#refund', () => confirm(`Đã trả lại khách ${money(o.paid)}?`) && act('refund', { id }));
  on('#collect', () => modal(`<h2>Thu tiền ${esc(o.code)}</h2>${field('Số tiền (đ)', 'amount', rest, num_)}${methods}`,
    async d => { if (!await api('pay', { ...d, id })) return false; render(); orderDetail(id); return false; }));
}

/* ---------- Giao nhận ---------- */
function viewDelivery() {
  const pick = S.orders.filter(o => o.status === 'Chờ lấy');
  const give = S.orders.filter(o => o.delivery && isOpen(o) && o.status !== 'Chờ lấy').sort((a, b) => (b.status === 'Sẵn sàng') - (a.status === 'Sẵn sàng') || a.dueAt.localeCompare(b.dueAt));
  const info = o => `<div class="row between"><span>${esc(o.address)}</span><a data-stop href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(o.address)}" target="_blank" rel="noopener">Bản đồ</a></div>`;
  return `<h2>Cần đến lấy (${pick.length})</h2>${pick.map(o => orderCard(o, info(o))).join('') || '<p class="mute">Không có.</p>'}
    <h2>Cần giao trả (${give.length})</h2>${give.map(o => orderCard(o, info(o))).join('') || '<p class="mute">Không có.</p>'}`;
}

/* ---------- Khách hàng và công nợ ---------- */
const debtOf = id => S.orders.filter(o => o.customerId === id).reduce((s, o) => s + owes(o), 0);
function viewCustomers() {
  const q = query.toLowerCase();
  const list = S.customers.map(c => ({ ...c, debt: debtOf(c.id) })).filter(c => (c.name + ' ' + c.phone).toLowerCase().includes(q))
    .sort((a, b) => b.debt - a.debt || a.name.localeCompare(b.name, 'vi'));
  return `<div class="card"><div class="mute">Tổng khách đang nợ</div><div class="big">${money(list.reduce((s, c) => s + c.debt, 0))}</div></div>
    <label><input id="q" placeholder="Tìm tên, số điện thoại" value="${esc(query)}"></label>
    <div id="list">${list.slice(0, 150).map(c => `<div class="card" data-cust="${esc(c.id)}"><div class="row between"><b>${esc(c.name)}</b><span class="tag">${esc(c.type)}</span></div>
      <div class="row between mute"><span>${esc(c.phone)}${c.packageKg ? ` · gói còn ${c.packageKg} kg` : ''}</span><span class="${c.debt ? 'warn' : ''}">${c.debt ? 'Nợ ' + money(c.debt) : ''}</span></div></div>`).join('') || '<p class="mute">Chưa có khách. Khách được tạo khi nhận đơn.</p>'}</div>`;
}
function customerDetail(id) {
  const c = cust(id), debt = debtOf(id);
  const history = S.orders.filter(o => o.customerId === id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 20);
  const f = modal(`<h2>${esc(c.name)}</h2>
    <div class="row">${debt ? `<button type="button" class="p" id="debt">Thu nợ ${money(debt)}</button>` : ''}<button type="button" id="pack">Bán gói kg</button></div>
    ${field('Tên', 'name', c.name, 'required')}${field('Điện thoại', 'phone', c.phone, 'type="tel"')}${field('Địa chỉ', 'address', c.address)}
    <label>Loại khách<select name="type">${options([['Lẻ', 'Lẻ'], ['Tháng', 'Tháng'], ['Sỉ', 'Sỉ']], c.type)}</select></label>${field('Ghi chú', 'note', c.note)}
    <h2>Lịch sử gần đây</h2><table>${history.map(o => `<tr><td>${esc(o.code)}</td><td>${esc(o.status)}</td><td class="r">${money(o.total)}</td></tr>`).join('')}</table>`,
    async d => { if (!await api('saveCustomer', { ...d, id })) return false; $('#dlg').close(); });
  const sub = (title, body, action, extra) => modal(`<h2>${title}</h2>${body}${methods}`,
    async d => { if (!await api(action, { ...d, ...extra })) return false; render(); customerDetail(id); return false; });
  if (debt) $('#debt', f).onclick = () => sub('Thu nợ', field('Số tiền (đ)', 'amount', debt, num_), 'payDebt', { customerId: id });
  $('#pack', f).onclick = () => sub('Bán gói kg trả trước', field('Số kg', 'kg', '30', num_) + field('Giá gói (đ)', 'amount', '360000', num_), 'sellPackage', { customerId: id });
}

/* ---------- Máy giặt, máy sấy ---------- */
function viewMachines() {
  return S.machines.filter(m => m.active).map(m => {
    const left = m.status === 'Đang chạy' ? Math.ceil((new Date(m.startedAt).getTime() + m.minutes * 60000 - Date.now()) / 60000) : 0;
    const o = S.orders.find(x => x.id === m.orderId);
    const days = Math.floor((Date.now() - new Date(m.lastService).getTime()) / 86400000);
    return `<div class="card"><div class="row between"><b>${esc(m.name)}</b><span class="tag">${esc(m.status)}</span></div>
      ${m.status === 'Đang chạy' ? `<div class="${left <= 0 ? 'bad' : ''}">${left > 0 ? 'Còn khoảng ' + left + ' phút' : 'ĐÃ XONG, lấy đồ ra'}${o ? ' · ' + esc(o.code) : ''}</div>` : ''}
      <div class="mute ${days >= 90 || m.runs >= 300 ? 'warn' : ''}">${m.runs} mẻ từ lần bảo trì ${esc(m.lastService.split('-').reverse().join('/'))}${days >= 90 || m.runs >= 300 ? ' · ĐẾN HẠN BẢO TRÌ' : ''}</div>
      <div class="row" style="margin-top:8px">${m.status === 'Rảnh' ? `<button class="p" data-run="${m.id}">Cho chạy</button><button data-m="${m.id}" data-s="Hỏng">Báo hỏng</button>` : `<button class="p" data-m="${m.id}" data-s="Rảnh">${m.status === 'Hỏng' ? 'Đã sửa xong' : 'Lấy đồ ra'}</button>`}
      ${S.me.role === 'owner' && m.status !== 'Đang chạy' ? `<button data-serviced="${m.id}">Đã bảo trì</button>` : ''}</div></div>`;
  }).join('') + (S.me.role === 'owner' ? '<button id="addm">+ Thêm máy</button>' : '');
}

/* ---------- Thu chi, báo cáo (chỉ chủ tiệm) ---------- */
function viewReport() {
  range ||= { from: today().slice(0, 8) + '01', to: today() };
  const inR = d => d >= range.from && d <= range.to;
  const orders = S.orders.filter(o => o.status !== 'Đã hủy' && inR(day(o.createdAt)));
  const pays = S.payments.filter(p => inR(day(p.at))), exps = S.expenses.filter(e => inR(e.date));
  const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
  const got = sum(pays, p => p.amount), spent = sum(exps, e => e.amount);
  const kg = sum(orders, o => sum(items(o), i => i.unit === 'kg' ? i.qty : 0));
  const end = range.to < today() ? range.to : today();
  const days = Math.max(1, Math.round((new Date(end) - new Date(range.from)) / 86400000) + 1);
  const done = orders.filter(o => o.doneAt && o.dueAt);
  const lateRate = done.length ? Math.round(done.filter(o => o.doneAt > o.dueAt).length / done.length * 100) : 0;
  const box = (t, v, cls = '') => `<div class="card"><div class="mute">${t}</div><div class="big ${cls}">${v}</div></div>`;
  const group = (a, k) => Object.entries(a.reduce((m, x) => (m[x[k]] = (m[x[k]] || 0) + x.amount, m), {}));
  const table = rows => rows.length ? `<table>${rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td class="r">${money(v)}</td></tr>`).join('')}</table>` : '<p class="mute">Chưa có.</p>';
  return `<div class="row"><label>Từ<input type="date" id="from" value="${range.from}"></label><label>Đến<input type="date" id="to" value="${range.to}"></label></div>
    <div class="grid">${box('Tiền đã thu', money(got))}${box('Đã chi', money(spent))}${box('Thu trừ chi', money(got - spent), got < spent ? 'bad' : '')}
    ${box('Tiền đơn phát sinh', money(sum(orders, o => o.total)))}${box('Số đơn', orders.length)}${box('Kg trung bình/ngày', (kg / days).toFixed(1), kg / days < 43 ? 'warn' : '')}${box('Đơn trả trễ', lateRate + '%')}</div>
    <p class="mute">Mốc hoà vốn trong kế hoạch: 43 kg/ngày. Đơn cũ hơn 120 ngày đã đóng không tính vào số đơn và số kg; xem trong Google Sheets.</p>
    <h2>Thu theo hình thức</h2>${table(group(pays, 'method'))}
    <div class="row between"><h2>Khoản chi</h2><button class="p" id="adde">+ Ghi khoản chi</button></div>${table(group(exps, 'category'))}
    <table>${exps.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 50).map(e => `<tr><td>${esc(e.date.split('-').reverse().join('/'))}</td><td>${esc(e.category)} ${esc(e.note)}</td><td class="r">${money(e.amount)}</td></tr>`).join('')}</table>`;
}

/* ---------- Cài đặt (chỉ chủ tiệm) ---------- */
const BANKS = [['', '— Chọn ngân hàng —'], ['970436', 'Vietcombank'], ['970415', 'VietinBank'], ['970418', 'BIDV'], ['970405', 'Agribank'], ['970422', 'MB Bank'], ['970407', 'Techcombank'], ['970416', 'ACB'], ['970432', 'VPBank'], ['970423', 'TPBank'], ['970403', 'Sacombank']];
function viewSettings() {
  const s = S.settings;
  return `<form class="card" id="setf"><h2>Tiệm</h2>${field('Tên tiệm', 'shopName', s.shopName)}${field('Điện thoại', 'shopPhone', s.shopPhone)}${field('Địa chỉ', 'shopAddress', s.shopAddress)}${field('Dòng cuối phiếu', 'footer', s.footer)}
    <label>Khổ giấy in<select name="paper">${options([['80', '80 mm'], ['58', '58 mm']], s.paper)}</select></label>
    <label>Ngân hàng nhận chuyển khoản<select name="bankBin">${options(BANKS, s.bankBin)}</select></label>${field('Số tài khoản', 'bankAccount', s.bankAccount, 'inputmode="numeric"')}
    <button class="p">Lưu cài đặt</button></form>
    <h2>Bảng giá</h2>${S.services.map(x => `<div class="card" data-svc="${x.id}"><div class="row between"><b>${esc(x.name)}</b><span>${money(x.price)}/${esc(x.unit)}${x.active ? '' : ' · đã ẩn'}</span></div></div>`).join('')}<button data-svc="">+ Thêm dịch vụ</button>
    <h2>Tài khoản</h2>${S.users.map(u => `<div class="card" data-user="${u.id}"><div class="row between"><b>${esc(u.name)}</b><span class="mute">${esc(u.username)} · ${u.role === 'owner' ? 'chủ tiệm' : 'nhân viên'}${u.active ? '' : ' · đã khóa'}</span></div></div>`).join('')}<button id="addu">+ Thêm nhân viên</button>`;
}

/* ---------- Khung chính ---------- */
const save = (action, extra = {}) => async d => { if (!await api(action, { ...d, ...extra })) return false; $('#dlg').close(); };

function render() {
  const app = $('#app');
  const banner = demo ? '<div class="demo">CHẾ ĐỘ DÙNG THỬ · dữ liệu chỉ nằm trên máy này</div>' : '';
  if (!S) {
    app.innerHTML = `${banner}<form class="login" id="lf"><h1>HAHA Giặt Sấy</h1>${field('Tên đăng nhập', 'username', '', 'autocapitalize="none" autocomplete="username" required')}
      ${field('Mã PIN', 'pin', '', 'type="password" inputmode="numeric" autocomplete="current-password" required')}<button class="p" style="width:100%">Đăng nhập</button>
      ${demo ? '<p class="mute">Dùng thử: chủ tiệm <b>chu / 123456</b>, nhân viên <b>nv / 111111</b></p>' : ''}</form>`;
    $('#lf').onsubmit = async e => { e.preventDefault(); if (await api('login', Object.fromEntries(new FormData(e.target)))) { tab = 'orders'; render(); openHash(); } };
    return;
  }
  const owner = S.me.role === 'owner';
  const tabs = [['orders', 'Đơn', viewOrders], ['delivery', 'Giao nhận', viewDelivery], ['customers', 'Khách', viewCustomers], ['machines', 'Máy', viewMachines]]
    .concat(owner ? [['report', 'Thu chi', viewReport], ['settings', 'Cài đặt', viewSettings]] : []);
  const cur = tabs.find(t => t[0] === tab) || tabs[0];
  app.innerHTML = `${banner}<header><b>${esc(S.settings.shopName)}</b><span class="row"><span>${esc(S.me.name)}</span><button id="reload">Tải lại</button><button id="out">Thoát</button></span></header>
    <main>${cur[2]()}</main><nav>${tabs.map(t => `<button data-tab="${t[0]}" class="${t === cur ? 'on' : ''}">${t[1]}</button>`).join('')}</nav>`;
  bind(app);
}

function bind(app) {
  const each = (sel, ev, fn) => $$(sel, app).forEach(el => el[ev] = e => fn(el, e));
  each('[data-tab]', 'onclick', el => { tab = el.dataset.tab; query = ''; render(); window.scrollTo(0, 0); });
  each('#reload', 'onclick', async () => { if (await api('sync')) render(); });
  each('#out', 'onclick', async () => { await api('logout', {}, true); logoutLocal(); });
  each('#new', 'onclick', () => orderForm());
  each('[data-filter]', 'onclick', el => { filter = el.dataset.filter; query = ''; render(); });
  each('#q', 'oninput', el => { query = el.value; render(); const q = $('#q'); q.focus(); q.setSelectionRange(query.length, query.length); });
  each('[data-order]', 'onclick', (el, e) => { if (!e.target.closest('a')) orderDetail(el.dataset.order); });
  each('[data-cust]', 'onclick', el => customerDetail(el.dataset.cust));
  each('[data-run]', 'onclick', el => {
    const m = S.machines.find(x => x.id === el.dataset.run);
    const waiting = S.orders.filter(o => ['Mới nhận', 'Đang giặt', 'Đang sấy'].includes(o.status));
    modal(`<h2>${esc(m.name)}</h2><label>Đơn<select name="orderId">${options([['', 'Không gắn đơn']].concat(waiting.map(o => [o.id, o.code + ' · ' + cust(o.customerId).name])))}</select></label>${field('Số phút', 'minutes', m.type === 'sấy' ? 40 : 50, num_)}`, save('startMachine', { id: m.id }));
  });
  each('[data-m]', 'onclick', async el => { if (await api('setMachine', { id: el.dataset.m, status: el.dataset.s })) render(); });
  each('[data-serviced]', 'onclick', async el => { if (confirm('Ghi nhận đã bảo trì hôm nay?') && await api('setMachine', { id: el.dataset.serviced, serviced: true })) render(); });
  each('#addm', 'onclick', () => modal(`<h2>Thêm máy</h2>${field('Tên máy', 'name', '', 'required')}<label>Loại<select name="type">${options([['giặt', 'Máy giặt'], ['sấy', 'Máy sấy']])}</select></label>`, save('addMachine')));
  each('#from,#to', 'onchange', el => { if (el.value) range[el.id] = el.value; render(); });
  each('#adde', 'onclick', () => modal(`<h2>Ghi khoản chi</h2>${field('Ngày', 'date', today(), 'type="date" required')}<label>Loại<select name="category">${options(['Điện', 'Nước', 'Hoá chất, túi', 'Lương', 'Thuê nhà', 'Bảo trì', 'Xăng giao nhận', 'Quảng bá', 'Khác'].map(x => [x, x]))}</select></label>${field('Số tiền (đ)', 'amount', '', num_)}${field('Ghi chú', 'note')}`, save('addExpense')));
  each('#setf', 'onsubmit', async (el, e) => { e.preventDefault(); if (await api('saveSettings', Object.fromEntries(new FormData(el)))) { render(); toast('Đã lưu'); } });
  each('[data-svc]', 'onclick', el => {
    const x = S.services.find(s => s.id === el.dataset.svc) || { unit: 'kg', active: '1' };
    modal(`<h2>Dịch vụ</h2>${field('Tên', 'name', x.name, 'required')}<label>Đơn vị<select name="unit">${options([['kg', 'kg'], ['cái', 'cái'], ['đôi', 'đôi'], ['bộ', 'bộ']], x.unit)}</select></label>${field('Đơn giá (đ)', 'price', x.price, num_)}
      ${field('Mức tối thiểu (số lượng)', 'minQty', x.minQty || '', num_)}${field('Dưới mức tối thiểu thì tính (đ)', 'minCharge', x.minCharge || '', num_)}${check('Được trừ vào gói kg', 'usePackage', x.usePackage)}${check('Đang bán', 'active', x.active)}`, save('saveService', { id: x.id }));
  });
  each('[data-user]', 'onclick', el => {
    const u = S.users.find(x => x.id === el.dataset.user);
    modal(`<h2>${esc(u.username)}</h2>${field('Tên hiển thị', 'name', u.name)}${field('PIN mới (6–12 số)', 'pin', '', 'type="password" inputmode="numeric" required')}${u.role === 'owner' ? '' : check('Cho phép đăng nhập', 'active', u.active)}`, save('setPin', { id: u.id }));
  });
  each('#addu', 'onclick', () => modal(`<h2>Thêm nhân viên</h2>${field('Tên đăng nhập (không dấu)', 'username', '', 'required autocapitalize="none"')}${field('Tên hiển thị', 'name')}${field('PIN (6–12 số)', 'pin', '', 'type="password" inputmode="numeric" required')}`, save('addStaff')));
}

/* Quét tem túi bằng camera sẽ mở đúng đơn */
function openHash() {
  const m = location.hash.match(/^#o=([\w-]+)$/);
  if (!m || !S) return;
  const o = S.orders.find(x => x.code === m[1]);
  if (o) orderDetail(o.id);
}
window.addEventListener('hashchange', openHash);
// Tự cập nhật mỗi phút khi không mở hộp thoại hay đang gõ
setInterval(async () => {
  if (S && !$('#dlg').open && document.visibilityState === 'visible' && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) {
    if (await api('sync', {}, true)) render();
  }
}, 60000);

(async () => {
  render();
  if (token && await api('sync', {}, true)) { render(); openHash(); }
})();
