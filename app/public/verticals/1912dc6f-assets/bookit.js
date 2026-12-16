/* global window */
// In-browser stand-in for the BookIt booking API (BKT_RULES_PKG / BKT_AVAIL_PKG rules) over the seed data.
(function () {
  var S = window.BKT_SEED, appts = S.appts, seq = 500000;
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  var ms = function (ts) { return Date.parse(ts.replace(' ', 'T') + 'Z'); };
  var fmt = function (t) { var d = new Date(t); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) + ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':00'; };
  var by = function (rows, k, v) { return rows.filter(function (r) { return r[k] == v; })[0]; };
  var pts = function (amt, tier) { return Math.floor(amt * (tier == 'G' ? 1.5 : tier == 'S' ? 1.25 : 1) + 1e-9); };
  var biz = ms(S.biz);
  function busy(sty, t0, t1) {
    return appts.some(function (a) { return a.sty_id == sty && (a.appt_stat == 'BK' || a.appt_stat == 'CM') && ms(a.appt_strt_ts) < t1 && ms(a.appt_end_ts) > t0; });
  }
  function cancel(id, cb, now) {
    var a = by(appts, 'appt_id', id);
    if (!a || a.appt_stat != 'BK') throw 'BKT-20005: appointment not open';
    var st = ms(a.appt_strt_ts), cd = null, fee = 0;
    if (now >= st) { cd = 'NS'; fee = Math.round(a.prc_amt * S.ns) / 100; }
    else if (cb == 'G' && st - now < S.lcHrs * 3600e3) { cd = 'LC'; fee = Math.round(a.prc_amt * S.lc) / 100; }
    a.appt_stat = 'CX'; a.cxl_by = cb; a.cxl_ts = fmt(now); a.fee_cd = cd; a.fee_amt = fee;
    return [{appt_id: a.appt_id, appt_stat: 'CX', cxl_by: cb, fee_cd: cd, fee_amt: fee}];
  }
  S.cxl.forEach(function (c) { cancel(c[0], c[1], ms(c[2])); });
  var R = {
    'GET /api/ref': function () {
      return {biz_ts: [{ts: S.biz}], stores: S.stores, stylists: S.stylists, services: S.services, guests: S.guests};
    },
    'GET /api/slots': function (q) {
      var svc = by(S.services, 'svc_id', q.svc), dur = svc.dur_min * 60e3, out = [];
      S.stylists.filter(function (y) { return y.str_id == q.str && (!q.sty || y.sty_id == q.sty); }).forEach(function (y) {
        S.shifts.filter(function (h) { return h[0] == y.sty_id && h[1] >= q.from && h[1] <= q.to; }).forEach(function (h) {
          var end = ms(h[1] + ' ' + h[3] + ':00');
          for (var t = ms(h[1] + ' ' + h[2] + ':00'); t + dur <= end; t += 30 * 60e3) {
            if (t > biz && !busy(y.sty_id, t, t + dur)) out.push({sty_id: y.sty_id, sty_nm: y.sty_nm, slot_ts: fmt(t)});
          }
        });
      });
      return out;
    },
    'GET /api/waitl': function (q) {
      return S.waitl.filter(function (w) { return w.str_id == q.str; }).map(function (w) {
        var y = by(S.stylists, 'sty_id', w.sty_id);
        return {waitl_id: w.waitl_id, cust_nm: by(S.guests, 'cust_id', w.cust_id).cust_nm, sty_nm: y ? y.sty_nm : null, win_strt_ts: w.win_strt_ts, win_end_ts: w.win_end_ts, waitl_stat: w.waitl_stat};
      });
    },
    'GET /api/appts': function (q) {
      var c = by(S.guests, 'cust_id', q.cust);
      return appts.filter(function (a) { return a.cust_id == q.cust; }).sort(function (a, b) { return a.appt_strt_ts < b.appt_strt_ts ? -1 : a.appt_strt_ts > b.appt_strt_ts ? 1 : a.appt_id - b.appt_id; }).map(function (a) {
        return {appt_id: a.appt_id, str_nm: by(S.stores, 'str_id', a.str_id).str_nm, sty_nm: by(S.stylists, 'sty_id', a.sty_id).sty_nm, svc_nm: by(S.services, 'svc_id', a.svc_id).svc_nm,
          appt_strt_ts: a.appt_strt_ts, appt_stat: a.appt_stat, cxl_by: a.cxl_by, fee_cd: a.fee_cd, fee_amt: a.fee_amt, prc_amt: a.prc_amt, pts_qty: pts(a.prc_amt, c.lyl_tier_cd)};
      });
    },
    'POST /api/book': function (q) {
      var svc = by(S.services, 'svc_id', q.svc), y = by(S.stylists, 'sty_id', q.sty), c = by(S.guests, 'cust_id', q.cust);
      if (!svc || !y || !c) throw 'BKT-20002: unknown guest, stylist or service';
      var ts = q.ts.replace('T', ' ').slice(0, 16) + ':00', t0 = ms(ts), t1 = t0 + svc.dur_min * 60e3, day = ts.slice(0, 10), end = fmt(t1);
      if (t0 <= biz) throw 'BKT-20003: slot is in the past';
      if (!S.shifts.some(function (h) { return h[0] == y.sty_id && h[1] == day && h[2] <= ts.slice(11, 16) && h[3] >= end.slice(11, 16); })) throw 'BKT-20004: stylist not on shift';
      if (busy(y.sty_id, t0, t1)) throw 'BKT-20001: slot already taken';
      var id = seq++;
      if (appts.filter(function (a) { return a.cust_id == c.cust_id && a.appt_stat == 'NS' && ms(a.appt_strt_ts) > biz - 90 * 864e5; }).length >= 3) throw 'BKT-20017: guest on no-show hold, see front desk';
      var a = {appt_id: id, cust_id: c.cust_id, str_id: y.str_id, sty_id: y.sty_id, svc_id: svc.svc_id, appt_strt_ts: ts, appt_end_ts: end, appt_stat: 'BK', cxl_by: null, cxl_ts: null, fee_cd: null, fee_amt: 0, prc_amt: svc.prc_amt};
      appts.push(a);
      return [{appt_id: a.appt_id, appt_stat: 'BK', appt_strt_ts: ts, appt_end_ts: end, prc_amt: svc.prc_amt, pts_est: pts(svc.prc_amt, c.lyl_tier_cd)}];
    },
    'POST /api/cancel': function (q) { return cancel(+q.appt, q.by, biz); }
  };
  window.bookitApi = function (m, u) {
    if (u == '/brand.json') return Promise.resolve(window.BKT_BRAND);
    var p = u.split('?'), q = {};
    (p[1] || '').split('&').forEach(function (kv) { if (kv) { kv = kv.split('='); q[kv[0]] = decodeURIComponent(kv[1] || ''); } });
    try { return Promise.resolve(R[m + ' ' + p[0]](q)); } catch (e) { return Promise.resolve({err: String(e)}); }
  };
})();
