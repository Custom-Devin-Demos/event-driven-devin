(function () {
var API = '/api/32aec7cc';
var ALERTS_OFF = /[?&]reports=off\b/.test(location.search);
var $ = function (id) { return document.getElementById(id); };
var state = { auctions: [], results: [], bids: [], selected: null, rejected: [], log: [], busy: false };
var fmtN = function (n, d) { return Number(n).toLocaleString('en-GB', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); };
function money(mn) { return '\u00a3' + (mn >= 1000 ? (mn / 1000).toFixed(2).replace(/\.?0+$/, '') + 'bn' : fmtN(mn, mn % 1 ? 1 : 0) + 'mn'); }
function num(v) { var t = String(v).trim().replace(/,(?=\d{3}(\D|$))/g, ''); return /^\d+(\.\d+)?$/.test(t) ? Number(t) : NaN; }
function esc(s) { var d = document.createElement('div'); d.textContent = String(s); return d.innerHTML; }
function dmy(iso) { return new Date(iso + 'T12:00:00Z').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' }); }
function dmyy(iso) { return new Date(iso + 'T12:00:00Z').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }); }
function hms(d) { return new Date(d).toLocaleTimeString('en-GB', { timeZone: 'Europe/London', hour12: false }); }
function current() { return state.auctions.find(function (x) { return x.auctionId === state.selected; }); }
// Clean price per 100 nominal from a semi-annual yield, on whole remaining coupon periods.
function price(a, y) {
  if (!(y > 0)) return NaN;
  var n = Math.max(1, Math.round((new Date(a.maturity) - Date.now()) / (365.25 * 86400000) * 2)), r = y / 200, c = a.coupon / 2;
  return c * (1 - Math.pow(1 + r, -n)) / r + 100 * Math.pow(1 + r, -n);
}
function log(text, bad) { state.log.unshift({ at: Date.now(), text: text, bad: bad }); state.log = state.log.slice(0, 60); renderLog(); }

function renderCalendar() {
  var rows = '<tr class="grp"><td colspan="4">OPEN FOR BIDDING</td></tr>';
  var row = function (a) {
    var failed = a.status === 'OPEN' && state.rejected.length;
    return '<tr class="pick' + (a.auctionId === state.selected ? ' sel' : '') + '" tabindex="0" data-id="' + a.auctionId + '"><td>' + esc(a.security) + '</td><td class="num">' + fmtN(a.sizeMn) + '</td><td>' + dmy(a.auctionDate) +
      '</td><td class="st ' + (failed ? 'bad' : a.status === 'OPEN' ? 'open' : 'wait') + '">' + (failed ? 'Bid rejected' : a.status === 'OPEN' ? 'Open' : 'Announced') + '</td></tr>';
  };
  rows += state.auctions.filter(function (a) { return a.status === 'OPEN'; }).map(row).join('');
  rows += '<tr class="grp"><td colspan="4">ANNOUNCED</td></tr>' + state.auctions.filter(function (a) { return a.status !== 'OPEN'; }).map(row).join('');
  rows += '<tr class="grp"><td colspan="4">RECENT RESULTS</td></tr>' + state.results.map(function (r) {
    return '<tr><td>' + esc(r.security) + '<div class="dim" title="Cover, average accepted yield, tail">' + r.cover.toFixed(2) + 'x \u00b7 ' + r.avgYield.toFixed(3) + '% \u00b7 ' + r.tailBp.toFixed(1) + 'bp</div></td><td class="num">' + fmtN(r.sizeMn) +
      '<div class="dim">Alloc ' + fmtN(r.allocatedMn, r.allocatedMn % 1 ? 1 : 0) + '</div></td><td>' + dmy(r.date) + '</td><td class="st wait">Closed</td></tr>';
  }).join('');
  $('auctions').innerHTML = rows;
  $('cal-count').textContent = state.auctions.length + ' upcoming';
}
function renderHeader() {
  var a = current(); if (!a) return;
  var open = a.status === 'OPEN';
  $('a-name').textContent = a.name; $('crumb').textContent = a.security;
  $('a-sub').textContent = a.isin + '  \u00b7  ' + a.auctionId + '  \u00b7  ' + (open ? 'Bidding open' : 'Announced, bidding opens ' + dmyy(a.auctionDate));
  $('closes').textContent = open ? 'to close of bidding, ' + hms(a.cutoff) + ' London' : 'bidding not yet open';
  if (!open) { $('countdown').textContent = dmy(a.auctionDate); $('countdown').className = 't'; }
  var t = [['Issuer', a.issuerName], ['Format', a.format], ['Amount on offer', '\u00a3' + fmtN(a.sizeMn) + 'mn nominal'], ['Auction date', dmyy(a.auctionDate)],
    ['Coupon', a.coupon.toFixed(3) + '% semi-annual'], ['Maturity', dmyy(a.maturity)], ['Settlement', dmyy(a.settlement) + ' (T+1)'], ['Bid increment', '\u00a31mn \u00b7 0.001%'],
    ['When-issued yield', a.wiBid.toFixed(3) + ' / ' + a.wiAsk.toFixed(3)], ['Previous auction', dmy(a.previous.date) + ' \u00b7 cover ' + a.previous.cover.toFixed(2) + 'x'],
    ['Previous avg yield', a.previous.avgYield.toFixed(3) + '% \u00b7 tail ' + a.previous.tailBp.toFixed(1) + 'bp'], ['Firm bid limit', '\u00a3' + fmtN(a.maxBidMn) + 'mn']];
  $('terms').innerHTML = t.map(function (x) { return '<div><dt>' + x[0] + '</dt><dd>' + esc(x[1]) + '</dd></div>'; }).join('');
  $('t-sec').textContent = a.security; $('t-isin').textContent = a.isin; $('t-settle').textContent = dmyy(a.settlement);
  $('submit').disabled = !open || state.busy;
  $('t-note').textContent = open ? 'Bids are firm once accepted and may be amended or withdrawn until the close of bidding.' : 'Bidding for this auction opens on ' + dmyy(a.auctionDate) + '.';
  calc();
}
function calc() {
  var a = current(); if (!a) return;
  var n = num($('nominal').value), y = num($('yield').value), p = price(a, y);
  var used = state.bids.filter(function (b) { return b.auctionId === a.auctionId; }).reduce(function (s, b) { return s + b.nominalMn; }, 0);
  $('t-price').textContent = isNaN(p) ? '-' : p.toFixed(3);
  $('t-cash').textContent = isNaN(p) || isNaN(n) ? '-' : '\u00a3' + fmtN(n * p * 10000);
  $('t-limit').textContent = '\u00a3' + fmtN(a.maxBidMn) + 'mn';
  $('t-used').textContent = '\u00a3' + fmtN(used) + 'mn (' + Math.round(used / a.maxBidMn * 100) + '%)';
}
function renderBids() {
  var a = current(); if (!a) return;
  var rows = state.rejected.concat(state.bids).filter(function (b) { return b.auctionId === a.auctionId; }).sort(function (x, y) { return x.at < y.at ? 1 : -1; });
  $('no-bids').style.display = rows.length ? 'none' : '';
  $('bid-count').textContent = rows.length + (rows.length === 1 ? ' bid' : ' bids') + ' \u00b7 ' + '\u00a3' + fmtN(state.bids.filter(function (b) { return b.auctionId === a.auctionId; }).reduce(function (s, b) { return s + b.nominalMn; }, 0)) + 'mn accepted';
  $('bids').innerHTML = rows.map(function (b) {
    var ok = b.status === 'ACCEPTED', p = price(a, Number(b.yieldPct));
    return '<tr><td>' + hms(b.at) + '</td><td>' + esc(b.bidId || b.requestId || '') + '</td><td>Competitive</td><td class="num">' + fmtN(b.nominalMn, b.nominalMn % 1 ? 1 : 0) + '</td><td class="num">' + Number(b.yieldPct).toFixed(3) +
      '</td><td class="num">' + p.toFixed(3) + '</td><td>' + esc(b.user || state.user || '') + '</td><td class="st ' + (ok ? 'ok' : 'bad') + '">' + (ok ? 'Accepted' : 'Not accepted') + '</td></tr>';
  }).join('');
}
function renderLog() {
  $('log').innerHTML = state.log.map(function (l) { return '<tr' + (l.bad ? ' class="e"' : '') + '><td>' + hms(l.at) + '</td><td>' + esc(l.text) + '</td></tr>'; }).join('');
}
function renderImpact() {
  var on = state.rejected.length > 0;
  $('impact').classList.toggle('on', on);
  $('k-gw').textContent = on ? 'Rejecting bids' : 'Accepting bids';
  $('gw-dot').className = on ? 'dot bad' : 'dot';
  if (!on) return;
  $('i-rej').textContent = state.rejected.length;
  $('i-nom').textContent = money(state.rejected.reduce(function (s, r) { return s + r.nominalMn; }, 0));
  $('i-risk').textContent = money(state.auctions.filter(function (a) { return a.status === 'OPEN'; }).reduce(function (s, a) { return s + a.sizeMn; }, 0));
}
function select(id, quiet) {
  var a = state.auctions.find(function (x) { return x.auctionId === id; });
  if (!a) return;
  state.selected = id;
  $('yield').value = a.indicativeYield.toFixed(3);
  $('msg').className = 'msg';
  renderCalendar(); renderHeader(); renderBids(); tick();
  if (!quiet) log('Selected ' + a.security + ' (' + a.auctionId + ')');
}
function load(first) {
  return fetch(API + '/auctions').then(function (r) { return r.json(); }).then(function (d) {
    state.auctions = d.auctions; state.results = d.results || []; state.bids = d.bids; state.user = d.dealer.user;
    $('firm').textContent = d.dealer.name; $('user').textContent = d.dealer.user + ' \u00b7 ' + d.dealer.role;
    $('upd').textContent = hms(Date.now());
    if (first) {
      var open = d.auctions.find(function (a) { return a.status === 'OPEN'; }) || d.auctions[0];
      log('Session ' + $('sid').textContent + ' established for ' + d.dealer.user + '@' + d.dealer.firmId);
      if (open) { log('Calendar loaded: ' + d.summary.open + ' auction open, \u00a3' + fmtN(d.summary.totalSizeMn) + 'mn on offer'); select(open.auctionId, true); }
    } else { renderCalendar(); renderHeader(); renderBids(); }
    renderImpact();
  });
}
function tick() {
  $('london').textContent = hms(Date.now());
  var a = current(); if (!a || a.status !== 'OPEN' || !a.cutoff) return;
  var left = Math.floor((new Date(a.cutoff) - Date.now()) / 1000);
  if (left <= 0) { load(); return; }
  $('countdown').textContent = String(Math.floor(left / 60)).padStart(2, '0') + ':' + String(left % 60).padStart(2, '0');
  $('countdown').className = left < 180 ? 't late' : 't';
}
function show(kind, text, small) {
  var m = $('msg'); m.className = 'msg ' + kind; m.textContent = text;
  if (small) { var s = document.createElement('small'); s.textContent = small; m.appendChild(s); }
}
function pick(e) { var tr = e.target.closest('tr.pick'); return tr && tr.dataset.id; }

$('auctions').addEventListener('click', function (e) { var id = pick(e); if (id) select(id); });
$('auctions').addEventListener('keydown', function (e) {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  var id = pick(e); if (!id) return;
  e.preventDefault(); select(id);
  var again = $('auctions').querySelector('tr[data-id="' + id + '"]'); if (again) again.focus();
});
$('nominal').addEventListener('input', calc); $('yield').addEventListener('input', calc);
$('refresh').addEventListener('click', function () { load().then(function () { log('Calendar refreshed'); }); });
$('clear').addEventListener('click', function () { var a = current(); $('nominal').value = ''; $('yield').value = a ? a.indicativeYield.toFixed(3) : ''; $('msg').className = 'msg'; calc(); $('nominal').focus(); });
$('ticket').addEventListener('submit', function (e) {
  e.preventDefault();
  var a = current();
  if (state.busy || !a || a.status !== 'OPEN') return;
  var body = { auctionId: a.auctionId, nominalMn: num($('nominal').value), yieldPct: num($('yield').value) };
  $('nominal').setAttribute('aria-invalid', isNaN(body.nominalMn)); $('yield').setAttribute('aria-invalid', isNaN(body.yieldPct));
  state.busy = true; $('submit').disabled = true; $('submit').textContent = 'Submitting\u2026'; $('msg').className = 'msg';
  var label = (isNaN(body.nominalMn) ? '?' : fmtN(body.nominalMn)) + 'mn @ ' + (isNaN(body.yieldPct) ? '?' : body.yieldPct.toFixed(3)) + '%';
  log('Bid submitted: ' + a.auctionId + ' ' + label);
  var headers = { 'Content-Type': 'application/json' };
  if (ALERTS_OFF) headers['X-Demo-Alerts'] = 'off';
  var identity = {};
  try { identity = { devinUserId: localStorage.getItem('devinUserId') || '', devinOrgId: localStorage.getItem('devinOrgId') || '', devinEmail: localStorage.getItem('devinEmail') || '' }; } catch (e) { /* storage unavailable */ }
  fetch(API + '/bids', { method: 'POST', headers: headers, body: JSON.stringify(Object.assign({}, body, identity)) })
    .then(function (r) { return r.json().then(function (d) { return { status: r.status, d: d }; }); })
    .then(function (res) {
      if (res.status === 201) {
        show('ok', 'Bid accepted: \u00a3' + fmtN(res.d.nominalMn) + 'mn at ' + res.d.yieldPct.toFixed(3) + '%', 'Reference ' + res.d.bidId);
        log('Bid accepted: ' + res.d.bidId + ' ' + label);
        return load();
      }
      if (res.status >= 500) {
        state.rejected.push({ auctionId: a.auctionId, security: a.security, nominalMn: body.nominalMn, yieldPct: body.yieldPct, status: 'NOT ACCEPTED', requestId: res.d.requestId, at: new Date().toISOString() });
        show('err', res.d.error || 'Bid not accepted.', 'Reference ' + (res.d.requestId || 'n/a') + '. Your bid has not been placed.');
        log('Bid NOT accepted: ' + (res.d.requestId || '') + ' ' + label + ' (HTTP ' + res.status + ' ' + (res.d.code || '') + ')', true);
        renderCalendar(); renderBids(); renderImpact();
      } else {
        show('err', res.d.error || 'Bid not accepted.');
        log('Bid rejected by validation: ' + (res.d.error || res.d.code), true);
      }
    })
    .catch(function () { show('err', 'Bid not accepted. Check your connection and try again.'); log('Bid not sent: network error', true); })
    .then(function () { state.busy = false; $('submit').textContent = 'Submit bid'; renderHeader(); });
});

// Contact Support: files a ticket to the support desk channel; it never pages on-call.
function lastRej() { return state.rejected[state.rejected.length - 1]; }
function lastRef() { var r = lastRej(); return r && r.requestId; }
function supClose() { $('support').classList.remove('on'); $('support-open').focus(); }
$('support-open').addEventListener('click', function (e) {
  e.preventDefault();
  var a = current(), rej = lastRej();
  // A failed bid's reference travels with the auction it was for, not the one now selected.
  $('sup-ctx').textContent = $('firm').textContent + (rej ? ' \u00b7 ' + rej.auctionId + ' \u00b7 last reference ' + rej.requestId : (a ? ' \u00b7 ' + a.auctionId : ''));
  $('sup-fb').textContent = ''; $('sup-fb').className = 'fb'; $('sup-send').disabled = false;
  if (rej && !$('sup-title').value) { $('sup-cat').selectedIndex = 0; $('sup-title').value = 'Bid not accepted for ' + rej.security; }
  $('support').classList.add('on'); ($('sup-title').value ? $('sup-desc') : $('sup-title')).focus();
});
$('support').addEventListener('keydown', function (e) {
  if (e.key !== 'Tab') return;
  var f = Array.prototype.filter.call($('support').querySelectorAll('button, input, select, textarea'), function (el) { return !el.disabled; });
  var first = f[0], last = f[f.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});
$('sup-x').addEventListener('click', supClose); $('sup-cancel').addEventListener('click', supClose);
$('support').addEventListener('click', function (e) { if (e.target === $('support')) supClose(); });
document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && $('support').classList.contains('on')) supClose(); });
$('sup-form').addEventListener('submit', function (e) {
  e.preventDefault();
  var fb = $('sup-fb'), body = { category: $('sup-cat').value, title: $('sup-title').value, description: $('sup-desc').value, page: location.pathname, reference: lastRef() || undefined };
  $('sup-send').disabled = true; fb.className = 'fb'; fb.textContent = 'Sending...';
  fetch(API + '/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
    .then(function (res) {
      if (!res.ok) { fb.className = 'fb err'; fb.textContent = res.d.error || 'Ticket not sent.'; $('sup-send').disabled = false; return; }
      fb.className = 'fb ok';
      fb.textContent = 'Ticket ' + res.d.ticketId + ' recorded.';
      log('Support ticket ' + res.d.ticketId + ' recorded');
      $('sup-title').value = ''; $('sup-desc').value = '';
    })
    .catch(function () { fb.className = 'fb err'; fb.textContent = 'Ticket not sent. Check your connection and try again.'; $('sup-send').disabled = false; });
});

$('sid').textContent = 'BAS-' + Math.random().toString(16).slice(2, 10).toUpperCase();
fetch(API + '/config').then(function (r) { return r.json(); }).then(function (c) { $('disclaimer').textContent = c.disclaimer; $('sup-cat').innerHTML = (c.feedbackCategories || []).map(function (x) { return '<option>' + esc(x) + '</option>'; }).join(''); });
load(true); setInterval(tick, 1000);
})();
