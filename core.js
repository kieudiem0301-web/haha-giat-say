/* HAHA Giặt Sấy - phần xử lý nghiệp vụ, dùng chung cho Google Apps Script và chế độ dùng thử.
   db: all(bảng), insert(bảng, dòng), update(bảng, id, thay đổi)
   env: now(), id(), hash(chuỗi), session: get/set/del, fails: get/set */
var SCHEMA = {
  Users:     ['id','username','name','role','salt','pinHash','active'],
  Services:  ['id','name','unit','price','minQty','minCharge','usePackage','active'],
  Customers: ['id','name','phone','address','type','packageKg','note','createdAt'],
  Orders:    ['id','reqId','code','customerId','items','packageKg','discount','shipFee','total','paid','status','pickup','pickedUp','delivery','address','dueAt','note','createdAt','createdBy','doneAt'],
  Payments:  ['id','reqId','orderId','customerId','amount','method','kind','at','by'],
  Expenses:  ['id','reqId','date','category','amount','note','by'],
  Machines:  ['id','name','type','status','orderId','startedAt','minutes','runs','lastService','active'],
  Settings:  ['id','value']
};
var NUMERIC = ['price','minQty','minCharge','packageKg','discount','shipFee','total','paid','amount','minutes','runs'];
var STATUSES = ['Chờ lấy','Mới nhận','Đang giặt','Đang sấy','Sẵn sàng','Đã giao','Đã hủy'];

function fail(msg) { throw { userMessage: msg }; }
function str(v, max) { return String(v == null ? '' : v).trim().slice(0, max || 200); }
function num(v, label) {
  var n = Number(v || 0);
  if (!isFinite(n) || n < 0 || n > 1e10) fail((label || 'Số') + ' không hợp lệ');
  return n;
}
function find(db, table, id) {
  var row = db.all(table).filter(function (r) { return r.id === id; })[0];
  if (!row) fail('Không tìm thấy dữ liệu, hãy tải lại');
  return row;
}
function dup(db, table, reqId) {
  return reqId && db.all(table).some(function (r) { return r.reqId === reqId; });
}
function day(iso) { // ngày theo giờ Việt Nam
  return new Date(new Date(iso).getTime() + 7 * 3600000).toISOString().slice(0, 10);
}

function seed(db, env, ownerPin, staffPin) {
  function user(username, name, role, pin) {
    var salt = env.id();
    db.insert('Users', { id: env.id(), username: username, name: name, role: role, salt: salt, pinHash: env.hash(salt + pin), active: '1' });
  }
  user('chu', 'Chủ tiệm', 'owner', ownerPin);
  user('nv', 'Nhân viên', 'staff', staffPin);
  [['Giặt sấy gấp', 'kg', 14000, 3, 35000, '1'], ['Giặt sấy khách sỉ', 'kg', 11000, 0, 0, ''],
   ['Chăn, mền', 'kg', 20000, 0, 0, ''], ['Sấy không giặt', 'kg', 8000, 0, 0, ''], ['Giặt gấu bông', 'cái', 30000, 0, 0, '']]
    .forEach(function (s) {
      db.insert('Services', { id: env.id(), name: s[0], unit: s[1], price: s[2], minQty: s[3], minCharge: s[4], usePackage: s[5], active: '1' });
    });
  [['Máy giặt 1', 'giặt'], ['Máy giặt 2', 'giặt'], ['Máy sấy 1', 'sấy']].forEach(function (m) {
    db.insert('Machines', { id: env.id(), name: m[0], type: m[1], status: 'Rảnh', orderId: '', startedAt: '', minutes: 0, runs: 0, lastService: day(env.now()), active: '1' });
  });
  [['shopName', 'HAHA'], ['shopPhone', ''], ['shopAddress', 'Phường Hoài Nhơn Đông, Gia Lai'], ['bankBin', ''], ['bankAccount', ''],
   ['paper', '80'], ['footer', 'Khiếu nại trong 24 giờ kể từ khi nhận đồ. Cảm ơn quý khách!']]
    .forEach(function (s) { db.insert('Settings', { id: s[0], value: s[1] }); });
}

/* Tính tiền: luôn tính ở máy chủ theo bảng giá, không tin số tiền gửi lên */
function price(db, input, packageAvailable) {
  var items = [], sum = 0, pkg = 0;
  (input || []).forEach(function (it) {
    var qty = Math.round(num(it.qty, 'Số lượng') * 100) / 100;
    if (!qty) return;
    var s = find(db, 'Services', it.serviceId);
    var covered = s.usePackage && s.unit === 'kg' ? Math.min(qty, packageAvailable - pkg) : 0;
    covered = Math.max(0, Math.round(covered * 100) / 100);
    var rest = qty - covered;
    var amount = Math.round(rest * s.price);
    if (!covered && s.minQty && qty < s.minQty) amount = s.minCharge;
    pkg = Math.round((pkg + covered) * 100) / 100;
    sum += amount;
    items.push({ serviceId: s.id, name: s.name, unit: s.unit, qty: qty, price: s.price, covered: covered, amount: amount });
  });
  return { items: items, sum: sum, packageKg: pkg };
}

function pay(db, env, order, amount, method, user, reqId) {
  db.insert('Payments', { id: env.id(), reqId: reqId || '', orderId: order.id, customerId: order.customerId, amount: amount, method: method === 'Chuyển khoản' ? 'Chuyển khoản' : 'Tiền mặt', kind: 'đơn', at: env.now(), by: user.name });
  db.update('Orders', order.id, { paid: order.paid + amount });
}

var ACTIONS = {
  saveOrder: function (db, env, user, d) {
    var old = d.id ? find(db, 'Orders', d.id) : null;
    if (!old && dup(db, 'Orders', d.reqId)) return;
    if (old && (old.status === 'Đã giao' || old.status === 'Đã hủy')) fail('Đơn đã đóng, không sửa được');

    var customer;
    if (old) customer = find(db, 'Customers', old.customerId);
    else {
      var phone = str(d.phone, 15).replace(/[^0-9+]/g, ''), name = str(d.name, 60);
      if (!name) fail('Nhập tên khách');
      customer = db.all('Customers').filter(function (c) { return phone && c.phone === phone; })[0];
      if (!customer) {
        customer = { id: env.id(), name: name, phone: phone, address: str(d.address), type: 'Lẻ', packageKg: 0, note: '', createdAt: env.now() };
        db.insert('Customers', customer);
      }
    }
    var available = customer.packageKg + (old ? old.packageKg : 0);
    var p = price(db, d.items, d.usePackage ? available : 0);
    if (!p.items.length && !d.pickup) fail('Nhập số kg hoặc số lượng');
    var discount = num(d.discount, 'Giảm giá'), shipFee = num(d.shipFee, 'Phí giao');
    if (discount > p.sum + shipFee) fail('Giảm giá lớn hơn tiền đơn');
    var total = p.sum + shipFee - discount;
    if (old && total < old.paid) fail('Tiền đơn mới thấp hơn số khách đã trả');

    var o = { items: JSON.stringify(p.items), packageKg: p.packageKg, discount: discount, shipFee: shipFee, total: total,
      pickup: d.pickup ? '1' : '', delivery: d.delivery ? '1' : '', address: str(d.address), dueAt: str(d.dueAt, 30), note: str(d.note, 500) };
    if (o.pickup || o.delivery) { if (!o.address) fail('Nhập địa chỉ giao nhận'); }
    db.update('Customers', customer.id, { packageKg: Math.round((available - p.packageKg) * 100) / 100 });

    if (old) { db.update('Orders', old.id, o); return; }
    var today = day(env.now()).slice(2).replace(/-/g, '');
    var seq = db.all('Orders').filter(function (x) { return x.code.indexOf('HH' + today) === 0; }).length + 1;
    o.id = env.id(); o.reqId = str(d.reqId, 60); o.code = 'HH' + today + '-' + ('00' + seq).slice(-3);
    o.customerId = customer.id; o.paid = 0; o.status = d.pickup ? 'Chờ lấy' : 'Mới nhận';
    o.pickedUp = ''; o.createdAt = env.now(); o.createdBy = user.name; o.doneAt = '';
    db.insert('Orders', o);
    var first = num(d.paidNow, 'Tiền trả trước');
    if (first > total) fail('Tiền trả trước lớn hơn tiền đơn');
    if (first) pay(db, env, o, first, d.method, user);
  },

  setStatus: function (db, env, user, d) {
    var o = find(db, 'Orders', d.id);
    if (STATUSES.indexOf(d.status) < 0) fail('Trạng thái không hợp lệ');
    if (o.status === 'Đã hủy' || o.status === 'Đã giao') fail('Đơn đã đóng');
    if (d.status === 'Đã hủy') {
      if (user.role !== 'owner') fail('Chỉ chủ tiệm được hủy đơn');
      if (o.paid > 0) fail('Đơn đã thu tiền, hãy hoàn tiền trước khi hủy');
      var c = find(db, 'Customers', o.customerId);
      db.update('Customers', c.id, { packageKg: c.packageKg + o.packageKg });
    } else if (d.status !== 'Chờ lấy' && JSON.parse(o.items || '[]').length === 0) {
      fail('Hãy cân đồ và sửa đơn trước');
    }
    var patch = { status: d.status };
    if (d.status !== 'Chờ lấy' && o.pickup) patch.pickedUp = '1';
    if (d.status === 'Đã giao') patch.doneAt = env.now();
    db.update('Orders', o.id, patch);
  },

  pay: function (db, env, user, d) {
    if (dup(db, 'Payments', d.reqId)) return;
    var o = find(db, 'Orders', d.id), amount = num(d.amount, 'Số tiền');
    if (o.status === 'Đã hủy') fail('Đơn đã hủy');
    if (!amount || amount > o.total - o.paid) fail('Số tiền phải từ 1 đến số còn nợ');
    pay(db, env, o, amount, d.method, user, d.reqId);
  },

  refund: function (db, env, user, d) {
    var o = find(db, 'Orders', d.id);
    if (!o.paid) fail('Đơn chưa thu tiền');
    db.insert('Payments', { id: env.id(), reqId: '', orderId: o.id, customerId: o.customerId, amount: -o.paid, method: d.method === 'Chuyển khoản' ? 'Chuyển khoản' : 'Tiền mặt', kind: 'hoàn', at: env.now(), by: user.name });
    db.update('Orders', o.id, { paid: 0 });
  },

  payDebt: function (db, env, user, d) { // trả nợ gộp: trừ vào đơn cũ trước
    if (dup(db, 'Payments', d.reqId)) return;
    var left = num(d.amount, 'Số tiền');
    var open = db.all('Orders').filter(function (o) { return o.customerId === d.customerId && o.status !== 'Đã hủy' && o.total > o.paid; })
      .sort(function (a, b) { return a.createdAt < b.createdAt ? -1 : 1; });
    var debt = open.reduce(function (s, o) { return s + o.total - o.paid; }, 0);
    if (!left || left > debt) fail('Số tiền phải từ 1 đến tổng nợ');
    open.forEach(function (o, i) {
      var part = Math.min(left, o.total - o.paid);
      if (part > 0) { pay(db, env, o, part, d.method, user, i === 0 ? d.reqId : ''); left -= part; }
    });
  },

  saveCustomer: function (db, env, user, d) {
    var c = find(db, 'Customers', d.id), name = str(d.name, 60);
    if (!name) fail('Nhập tên khách');
    db.update('Customers', c.id, { name: name, phone: str(d.phone, 15).replace(/[^0-9+]/g, ''), address: str(d.address), type: str(d.type, 20), note: str(d.note, 500) });
  },

  sellPackage: function (db, env, user, d) {
    if (dup(db, 'Payments', d.reqId)) return;
    var c = find(db, 'Customers', d.customerId), kg = num(d.kg, 'Số kg'), amount = num(d.amount, 'Số tiền');
    if (!kg || !amount) fail('Nhập số kg và số tiền của gói');
    db.update('Customers', c.id, { packageKg: c.packageKg + kg });
    db.insert('Payments', { id: env.id(), reqId: str(d.reqId, 60), orderId: '', customerId: c.id, amount: amount, method: d.method === 'Chuyển khoản' ? 'Chuyển khoản' : 'Tiền mặt', kind: 'gói', at: env.now(), by: user.name });
  },

  startMachine: function (db, env, user, d) {
    var m = find(db, 'Machines', d.id);
    if (m.status !== 'Rảnh') fail('Máy không rảnh');
    var minutes = num(d.minutes, 'Số phút') || 45;
    if (d.orderId) {
      var o = find(db, 'Orders', d.orderId);
      if (['Mới nhận', 'Đang giặt', 'Đang sấy'].indexOf(o.status) < 0) fail('Đơn này không ở bước giặt sấy');
      db.update('Orders', o.id, { status: m.type === 'sấy' ? 'Đang sấy' : 'Đang giặt' });
    }
    db.update('Machines', m.id, { status: 'Đang chạy', orderId: str(d.orderId, 60), startedAt: env.now(), minutes: minutes, runs: m.runs + 1 });
  },

  setMachine: function (db, env, user, d) {
    var m = find(db, 'Machines', d.id);
    if (d.serviced) {
      if (user.role !== 'owner') fail('Chỉ chủ tiệm ghi bảo trì');
      db.update('Machines', m.id, { status: 'Rảnh', orderId: '', runs: 0, lastService: day(env.now()) });
    } else {
      db.update('Machines', m.id, { status: d.status === 'Hỏng' ? 'Hỏng' : 'Rảnh', orderId: '', startedAt: '' });
    }
  },

  addMachine: function (db, env, user, d) {
    var name = str(d.name, 40);
    if (!name) fail('Nhập tên máy');
    db.insert('Machines', { id: env.id(), name: name, type: d.type === 'sấy' ? 'sấy' : 'giặt', status: 'Rảnh', orderId: '', startedAt: '', minutes: 0, runs: 0, lastService: day(env.now()), active: '1' });
  },

  addExpense: function (db, env, user, d) {
    if (dup(db, 'Expenses', d.reqId)) return;
    var amount = num(d.amount, 'Số tiền');
    if (!amount || !/^\d{4}-\d{2}-\d{2}$/.test(d.date)) fail('Nhập ngày và số tiền');
    db.insert('Expenses', { id: env.id(), reqId: str(d.reqId, 60), date: d.date, category: str(d.category, 30), amount: amount, note: str(d.note), by: user.name });
  },

  saveService: function (db, env, user, d) {
    var s = { name: str(d.name, 60), unit: str(d.unit, 10) || 'kg', price: num(d.price, 'Giá'), minQty: num(d.minQty), minCharge: num(d.minCharge), usePackage: d.usePackage ? '1' : '', active: d.active ? '1' : '' };
    if (!s.name || !s.price) fail('Nhập tên và giá dịch vụ');
    if (d.id) db.update('Services', find(db, 'Services', d.id).id, s);
    else { s.id = env.id(); db.insert('Services', s); }
  },

  saveSettings: function (db, env, user, d) {
    db.all('Settings').forEach(function (s) {
      if (d[s.id] !== undefined) db.update('Settings', s.id, { value: str(d[s.id], 300) });
    });
  },

  setPin: function (db, env, user, d) {
    var u = find(db, 'Users', d.id), pin = str(d.pin, 20);
    if (!/^\d{6,12}$/.test(pin)) fail('PIN gồm 6 đến 12 chữ số');
    var salt = env.id();
    db.update('Users', u.id, { salt: salt, pinHash: env.hash(salt + pin), name: str(d.name, 60) || u.name, active: u.role === 'owner' || d.active ? '1' : '' });
    env.session.dropUser(u.id);
  },

  addStaff: function (db, env, user, d) {
    var username = str(d.username, 20).toLowerCase(), pin = str(d.pin, 20);
    if (!/^[a-z0-9]{2,20}$/.test(username)) fail('Tên đăng nhập viết liền, không dấu');
    if (db.all('Users').some(function (u) { return u.username === username; })) fail('Tên đăng nhập đã có');
    if (!/^\d{6,12}$/.test(pin)) fail('PIN gồm 6 đến 12 chữ số');
    var salt = env.id();
    db.insert('Users', { id: env.id(), username: username, name: str(d.name, 60) || username, role: 'staff', salt: salt, pinHash: env.hash(salt + pin), active: '1' });
  },

  sync: function () {}
};
var OWNER_ONLY = ['refund', 'addMachine', 'addExpense', 'saveService', 'saveSettings', 'setPin', 'addStaff'];

function snapshot(db, env, user) {
  var since = new Date(new Date(env.now()).getTime() - 120 * 86400000).toISOString();
  var out = {
    me: { name: user.name, role: user.role },
    services: db.all('Services'), customers: db.all('Customers'), machines: db.all('Machines'),
    orders: db.all('Orders').filter(function (o) { return o.createdAt >= since || (o.status !== 'Đã hủy' && (o.status !== 'Đã giao' || o.total > o.paid)); }),
    settings: {}
  };
  db.all('Settings').forEach(function (s) { out.settings[s.id] = s.value; });
  if (user.role === 'owner') {
    out.payments = db.all('Payments');
    out.expenses = db.all('Expenses');
    out.users = db.all('Users').map(function (u) { return { id: u.id, username: u.username, name: u.name, role: u.role, active: u.active }; });
  }
  return out;
}

function handle(db, env, req) {
  try {
    var d = req.data || {};
    if (req.action === 'login') {
      var name = str(d.username, 20).toLowerCase();
      var f = env.fails.get(name);
      if (f >= 5) fail('Sai quá 5 lần, thử lại sau 15 phút');
      var u = db.all('Users').filter(function (x) { return x.username === name && x.active; })[0];
      if (!u || env.hash(u.salt + str(d.pin, 20)) !== u.pinHash) { env.fails.set(name, f + 1); fail('Sai tên đăng nhập hoặc PIN'); }
      env.fails.set(name, 0);
      var token = env.id() + env.id();
      env.session.set(token, u.id);
      return { ok: true, token: token, state: snapshot(db, env, u) };
    }
    var uid = env.session.get(String(req.token || ''));
    var user = uid && db.all('Users').filter(function (x) { return x.id === uid && x.active; })[0];
    if (!user) return { ok: false, auth: true, error: 'Phiên đã hết, hãy đăng nhập lại' };
    if (req.action === 'logout') { env.session.del(req.token); return { ok: true }; }
    if (!Object.prototype.hasOwnProperty.call(ACTIONS, req.action)) fail('Lệnh không hợp lệ');
    if (OWNER_ONLY.indexOf(req.action) >= 0 && user.role !== 'owner') fail('Chỉ chủ tiệm được làm việc này');
    ACTIONS[req.action](db, env, user, d);
    return { ok: true, state: snapshot(db, env, user) };
  } catch (e) {
    if (db.rollback) db.rollback();
    return { ok: false, error: e.userMessage || ('Lỗi hệ thống: ' + (e.message || e)) };
  }
}
if (typeof module !== 'undefined') module.exports = { SCHEMA: SCHEMA, NUMERIC: NUMERIC, seed: seed, handle: handle };
