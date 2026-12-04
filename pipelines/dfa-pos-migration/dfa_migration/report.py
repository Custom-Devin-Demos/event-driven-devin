"""Self-contained, DFA-branded HTML reconciliation report (no external assets)."""
from html import escape

CSS = """
:root{--navy:#0a2240;--navy2:#13335e;--gold:#b8975a;--bg:#f4f5f8;--ink:#1d2433;--muted:#667085;
--pass:#1f8a4c;--warn:#b7791f;--fail:#c0392b}
*{box-sizing:border-box}body{margin:0;font-family:-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;background:var(--bg);color:var(--ink)}
header{background:var(--navy);color:#fff;padding:18px 40px;display:flex;align-items:center;justify-content:space-between;border-bottom:4px solid var(--gold)}
.brand{display:flex;align-items:center;gap:14px}.mark{width:42px;height:42px;border:2px solid var(--gold);border-radius:50%;display:grid;place-items:center;font-weight:700;color:var(--gold);letter-spacing:.5px}
.wordmark{font-size:18px;letter-spacing:3px;font-weight:600}.wordmark small{display:block;font-size:11px;letter-spacing:2px;color:#c9d3e3;font-weight:400}
.meta{text-align:right;font-size:12px;color:#c9d3e3}main{max-width:1180px;margin:0 auto;padding:28px 40px 60px}
h1{font-size:24px;margin:0 0 4px}.sub{color:var(--muted);margin:0 0 20px}
.verdict{border-radius:10px;padding:16px 20px;color:#fff;display:flex;justify-content:space-between;align-items:center;margin-bottom:22px}
.verdict.ok{background:var(--pass)}.verdict.no{background:var(--fail)}.verdict b{font-size:18px;letter-spacing:.5px}
.kpis{display:grid;grid-template-columns:repeat(5,1fr);gap:14px;margin-bottom:24px}
.kpi{background:#fff;border-radius:10px;padding:14px 16px;border-top:3px solid var(--navy2);box-shadow:0 1px 2px rgba(16,24,40,.06)}
.kpi .v{font-size:24px;font-weight:700}.kpi .l{font-size:12px;color:var(--muted);text-transform:uppercase;letter-spacing:.6px}
.tabs{display:flex;gap:4px;border-bottom:2px solid #dde2ea;margin-bottom:16px}.tab{background:none;border:0;font:inherit;font-size:14px;padding:10px 16px;cursor:pointer;color:var(--muted);font-weight:600;border-bottom:3px solid transparent;margin-bottom:-2px}
.tab.on{color:var(--navy);border-color:var(--gold)}.panel{display:none}.panel.on{display:block}
table{width:100%;border-collapse:collapse;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 1px 2px rgba(16,24,40,.06);font-size:13px}
th{background:var(--navy);color:#fff;text-align:left;padding:9px 12px;font-weight:600}td{padding:8px 12px;border-bottom:1px solid #eef0f4;vertical-align:top}
tr:last-child td{border-bottom:none}.pill{display:inline-block;padding:2px 9px;border-radius:999px;font-size:11px;font-weight:700;color:#fff}
.PASS{background:var(--pass)}.WARN{background:var(--warn)}.FAIL{background:var(--fail)}code{background:#eef1f6;padding:1px 5px;border-radius:4px;font-size:12px}
.filter{display:flex;gap:10px;margin-bottom:12px}.filter input,.filter select{padding:8px 10px;border:1px solid #cfd6e2;border-radius:6px;font-size:13px}
.filter input{flex:1}.note{color:var(--muted);font-size:12px;margin-top:10px}footer{color:var(--muted);font-size:12px;text-align:center;padding:20px}
"""

JS = """
document.querySelectorAll('.tab').forEach(t=>t.onclick=()=>{document.querySelectorAll('.tab,.panel').forEach(e=>{e.classList.remove('on');e.removeAttribute('aria-selected')});
t.classList.add('on');t.setAttribute('aria-selected','true');document.getElementById(t.dataset.p).classList.add('on')});
const q=document.getElementById('q'),f=document.getElementById('f');function filt(){const s=q.value.toLowerCase(),c=f.value;
let n=0;document.querySelectorAll('#ex tbody tr').forEach(r=>{const v=(!c||r.dataset.c===c)&&r.textContent.toLowerCase().includes(s);r.style.display=v?'':'none';n+=v});
document.getElementById('n').textContent=n}
q.oninput=filt;f.onchange=filt;
"""


def _e(v):
    return escape("" if v is None else str(v))


def render_report(s, field_map, rows_by_entity=None, rejects=()):
    checks = s["checks"]
    rows = "".join(
        f"<tr><td><span class='pill {c['status']}'>{c['status']}</span></td><td><b>{_e(c['title'])}</b><br><code>{_e(c['name'])}</code></td>"
        f"<td>{c['source_count']:,}</td><td>{c['target_count']:,}</td><td>{_e(c['summary'])}</td><td>{len(c['exceptions'])}</td></tr>"
        for c in checks)
    ex_rows = "".join(
        f"<tr data-c='{_e(c['name'])}'><td><span class='pill {c['status']}'>{c['status']}</span> {_e(c['name'])}</td><td>{_e(e.get('key'))}</td>"
        f"<td>{_e(e.get('store'))}</td><td>{_e(e.get('detail'))}</td><td>{_e(e.get('source'))}</td><td>{_e(e.get('target'))}</td></tr>"
        for c in checks for e in c["exceptions"])
    options = "".join(f"<option value='{_e(c['name'])}'>{_e(c['name'])}</option>" for c in checks if c["exceptions"])
    fm_rows = ""
    for entity, spec in field_map["entities"].items():
        src = spec["source"] + (f" ⋈ {spec['join']['source']}" if spec.get("join") else "")
        for tgt, f in spec["fields"].items():
            req = "yes" if f.get("required") else ""
            fm_rows += (f"<tr><td>{_e(entity)}</td><td><code>{_e(tgt)}</code></td><td>{_e(src)}.<code>{_e(f['from'])}</code></td>"
                        f"<td>{_e(' → '.join(f.get('transform', [])))}</td><td>{req}</td></tr>")
    lookups = "".join(f"<tr><td><code>{_e(n)}</code></td><td>{_e(', '.join(f'{k} → {v}' for k, v in t.items()))}</td></tr>"
                      for n, t in field_map.get("lookups", {}).items())
    load_rows = "".join(
        f"<tr><td>{_e(k)}</td><td>{s['source_rows'].get(k, 0):,}</td><td>{s['converted'].get(k, 0):,}</td><td>{s['loaded'].get(k, 0):,}</td></tr>"
        for k in s["loaded"])
    samples = ""
    for entity, ent_rows in (rows_by_entity or {}).items():
        if ent_rows:
            cols = list(ent_rows[0])
            samples += (f"<h3>{_e(entity)} · first {min(5, len(ent_rows))} of {len(ent_rows):,} rows</h3><table><thead><tr>"
                        + "".join(f"<th>{_e(k)}</th>" for k in cols) + "</tr></thead><tbody>"
                        + "".join("<tr>" + "".join(f"<td>{_e(r.get(k))}</td>" for k in cols) + "</tr>" for r in ent_rows[:5])
                        + "</tbody></table>")
    reject_rows = "".join(f"<tr><td>{_e(r['entity'])}</td><td>{_e(r['key'])}</td><td>{_e(r['reason'])}</td></tr>" for r in rejects)
    reject_html = (f"<h3>Rows rejected by target constraints ({len(rejects)})</h3><table><thead><tr><th>Target table</th><th>Key</th>"
                   f"<th>Reason</th></tr></thead><tbody>{reject_rows}</tbody></table>") if rejects else ""
    c = s["counts"]
    verdict = ("<div class='verdict ok'><b>READY FOR CUTOVER</b><span>All blocking checks pass</span></div>" if s["ready_for_cutover"] else
               f"<div class='verdict no'><b>NOT READY FOR CUTOVER</b><span>{c['fail']} failing checks · {c['exceptions']} exceptions to resolve"
               f" · {c['warn']} warning{'s' if c['warn'] != 1 else ''}</span></div>")
    kpis = [("Items in scope", next(x["source_count"] for x in checks if x["name"] == "item_count") if any(x["name"] == "item_count" for x in checks) else "-"),
            ("Items loaded", s["loaded"].get("item", 0)), ("Store prices loaded", s["loaded"].get("item_price", 0)),
            ("Checks passed", f"{c['pass']}/{len(checks)}"), ("Blocking exceptions", c["exceptions"])]
    kpi_html = "".join(f"<div class='kpi'><div class='v'>{v:,}</div><div class='l'>{_e(l)}</div></div>" if isinstance(v, int) else
                       f"<div class='kpi'><div class='v'>{_e(v)}</div><div class='l'>{_e(l)}</div></div>" for l, v in kpis)
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><title>DFA POS migration · {_e(s['name'])}</title>
<meta name="viewport" content="width=device-width,initial-scale=1"><style>{CSS}</style></head><body>
<header><div class="brand"><div class="mark">DFA</div><div class="wordmark">DUTY FREE AMERICAS<small>POS MIGRATION · ITEM &amp; PRICE RECONCILIATION</small></div></div>
<div class="meta">Rollout <b>{_e(s['rollout'])}</b><br>{_e(s['generated_at'])}</div></header>
<main><h1>{_e(s['name'])}</h1><p class="sub">{_e(s['source_system'])} → {_e(s['target_system'])} · stores {_e(', '.join(s['stores']))} ·
field map <code>{_e(s['field_map'])}</code> v{_e(s['field_map_version'])}</p>
{verdict}<div class="kpis">{kpi_html}</div>
<div class="tabs" role="tablist"><button class="tab on" role="tab" aria-selected="true" data-p="p1">Reconciliation</button><button class="tab" role="tab" data-p="p2">Exceptions ({sum(len(x['exceptions']) for x in checks)})</button>
<button class="tab" role="tab" data-p="p3">Field map</button><button class="tab" role="tab" data-p="p4">Test load</button></div>
<section class="panel on" id="p1"><table><thead><tr><th>Status</th><th>Check</th><th>Source</th><th>Target</th><th>Result</th><th>Exceptions</th></tr></thead><tbody>{rows}</tbody></table>
<p class="note">Checks compare the target POS test load with an independent read of the source export, so a conversion bug cannot hide itself. The same checks run unchanged on every rollout.</p></section>
<section class="panel" id="p2"><div class="filter"><input id="q" placeholder="Search item code, store, detail…"><select id="f"><option value="">All checks</option>{options}</select></div>
<p class="note">Showing <b id="n">{sum(len(x['exceptions']) for x in checks)}</b> of {sum(len(x['exceptions']) for x in checks)} exceptions</p>
<table id="ex"><thead><tr><th>Check</th><th>Item / key</th><th>Store</th><th>Detail</th><th>Source</th><th>Target</th></tr></thead><tbody>{ex_rows}</tbody></table></section>
<section class="panel" id="p3"><table><thead><tr><th>Target entity</th><th>Target field</th><th>Source field</th><th>Transforms</th><th>Required</th></tr></thead><tbody>{fm_rows}</tbody></table>
<h3>Code lookups</h3><table><thead><tr><th>Lookup</th><th>Source → target codes</th></tr></thead><tbody>{lookups}</tbody></table></section>
<section class="panel" id="p4"><table><thead><tr><th>Target table</th><th>Source rows</th><th>Converted</th><th>Loaded</th></tr></thead><tbody>{load_rows}</tbody></table>
<p class="note">{s['conversion_errors']} conversion errors, {s['conversion_warnings']} conversion warnings, {s['load_rejects']} rows rejected by target constraints.
Full logs: <a href="conversion_log.csv">conversion_log.csv</a>, <a href="load_rejects.csv">load_rejects.csv</a>, <a href="exceptions.csv">exceptions.csv</a>.</p>
{reject_html}{samples}</section></main>
<footer>Duty Free Americas · Falic Group · sample data for demonstration</footer><script>{JS}</script></body></html>"""
