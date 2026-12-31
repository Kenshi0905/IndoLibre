"""Offline gallery for verified Cuttack telemetry and unmodified captures."""
import json
from html import escape
from pathlib import Path

def report(root):
    def load(name):
        return json.loads((root/(name+'.json')).read_bytes())
    final, browser, audit = map(load, ('parity','browser','decoded'))
    if not (final["passed"] and browser["passed"] and
            browser["graphSha256"] == final["graphSha256"] == audit["graphSha256"]):
        raise ValueError("Need valid matching receipts")
    runs = browser['runs']
    if [r['id'] for r in runs] != [r['id'] for r in final['drives']]:
        raise ValueError("Route receipts disagree")
    overview = "".join(f'<div><b>{final[k]["matched"]:,}</b><span>{title}</span></div>'
        for k,title in [('road','Highway ways'),('building','OSM buildings'),('poi','Mapped POIs'),('coverage','500 m tiles')])
    cards = []
    for i,r in enumerate(sorted(runs, key=lambda r: (not r['id'].startswith('cda'),not r['id'].endswith('_market')))):
        car="Liana" if r["car"]=="liana" else "GT3"
        name = escape(r["name"])
        ident=r["id"]
        cards.append(f"""<article>
        <a href="browser/{ident}.png"><img loading="lazy" width="1280" height="720"
         alt="Driving the {car} near {name}" src="browser/{ident}.png"></a>
        <div class="details"><small>{i+1:02} &nbsp; / &nbsp; {car} &nbsp; · &nbsp; OSM way {r['way']}</small>
        <h2>{name}</h2>
        <p><strong>{r['fps']:.2f} FPS</strong> &nbsp; {r['p95Ms']:.1f} ms p95 &nbsp; · &nbsp; {r['peakDraws']} peak draws</p>
        <p>{r['peakTriangles']:,} triangles &nbsp; · &nbsp; {r['peakHeapBytes']/1048576:.0f} MiB heap
        &nbsp; · &nbsp; {r['physicsHz']:.1f} Hz</p>
        <p>3D canvas at finish &nbsp; {r['width']} × {r['height']}</p>
        <a href="browser/{ident}.json">Frame data ↗</a></div></article>""")
    markup = f"""<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1"><title>IndoLibre · Cuttack drives</title>
    <style>
    *{{box-sizing:border-box}}body{{margin:0;background:#101d1c;color:#f8f6ea;font:16px/1.55 system-ui}}
    main{{width:min(1250px,92%);margin:4rem auto}}header{{border-top:2px solid #dafe63;padding-top:1.5rem}}
    small,nav{{font:bold 13px/1.7 ui-monospace,monospace;letter-spacing:.06em;color:#cbf673;text-transform:uppercase}}
    nav{{display:flex;justify-content:space-between;gap:18px;flex-wrap:wrap}}
    h1{{font-size:clamp(2.6rem,7vw,6rem);line-height:1;margin:3rem 0 1.2rem;letter-spacing:-.06em}}
    h2{{font-size:1.6rem;margin:.4rem 0}}a{{color:#cbf673}}p{{color:#ccdad4;max-width:70ch}}
    .counts{{display:grid;grid-template-columns:repeat(4,1fr);margin:2.2rem 0 1.3rem;gap:1rem}}
    .counts div{{padding-top:.65rem;border-top:1px solid #506562}}b{{display:block;font-size:2rem}}
    section{{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:22px;margin:2rem 0}}
    article{{background:#192d2b;overflow:hidden;border-radius:12px}}img{{display:block;width:100%;height:auto}}
    .details{{padding:1.4rem}}.details p{{margin:.25rem 0}}strong{{color:white}}.details a{{display:inline-block;margin-top:.6rem}}
    @media(max-width:760px){{.counts{{grid-template-columns:repeat(2,1fr)}}section{{grid-template-columns:1fr}}}}
    </style><main><header><nav><span>IndoLibre &nbsp;/&nbsp; City drives</span><span>{len(runs)} of {len(runs)} routes passed</span></nav>
    <h1>Cuttack, Odisha</h1><p>Each screenshot opens at its recorded size. The driving tests used a 1280 × 720 viewport,
    Medium graphics with automatic adjustment, midday light and traffic. Each run measures five seconds after warm-up.</p>
    <div class="counts">{overview}</div>
    <p>The source comparison covers the December 13, 2026 OpenStreetMap extract within the expanded city rectangle.
    Another {final['otherFootprints']:,} Microsoft and Google footprints bring the total to
    {audit['scenery']['buildings']['checked']:,}. Most heights, vegetation and shop façades are estimated.
    Mapped names come from the extract. Additional storefronts use invented names.</p>
    <a href="parity.json">Parity checks</a> &nbsp; · &nbsp; <a href="browser.json">Browser results</a>
    &nbsp; · &nbsp; <a href="decoded.json">Mesh checks</a> &nbsp; · &nbsp;
    <a href="cuttack-ground-truth.json">Source inventory</a></header><section>{''.join(cards)}</section>
    <p>© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a> (ODbL)
    · Microsoft Global ML Building Footprints · Google Open Buildings v3 · ESA WorldCover 2021</p>
    </main></html>"""
    (root/'Cuttack.html').write_text(markup,encoding='utf8')


if __name__ == '__main__':
    report(Path('manifest'))
