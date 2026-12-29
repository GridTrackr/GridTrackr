"""Local preview with auto-reload:  python scripts/dev.py [port]

Serves public/, and src/ under /__src/ so the page can run the Worker's data code
in the browser (home.js does this on localhost). Every HTML page gets a small script
that reloads when a file changes; CSS-only changes are swapped in without a reload.
"""
import functools
import http.server
import json
import os
import sys
import urllib.parse
import urllib.request

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
pub, src = os.path.join(root, 'public'), os.path.join(root, 'src')
port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
# Data sources the preview may fetch on the page's behalf (some, like Energinet, block browser requests).
PROXY_HOSTS = {'demanda.ree.es', 'servicebus.ren.pt', 'iszo.okte.sk', 'occtonet3.occto.or.jp', 'www.iemop.ph', 'api.energidataservice.dk', 'www.smartgriddashboard.com', 'data.fingrid.fi', 'nemweb.com.au', 'api.opendata.esett.com', 'dashboard.elering.ee', 'api.raporty.pse.pl',
               'www.ceps.cz', 'rtdwweb.mavir.hu', 'www.eles.si', 'www.eso.bg', 'driftsdata.statnett.no', 'api.elhub.no', 'www.transelectrica.ro',
               'transparency.ems.rs', 'cges.me', 'e-redes.opendatasoft.com', 'www.litgrid.eu', 'www.nosbih.ba', 'data.wa.aemo.com.au', 'pronos.adme.com.uy', 'opendata-corse.edf.fr', 'opendata-guadeloupe.edf.fr', 'www.hops.hr', 'tsoc.org.cy', 'www.coes.org.pe', 'npp.gov.in', 'admin.gse.com.ge',
               'www.ast.lv', 'apps.grupoice.com', 'www.cndc.bo', 'wl12.amm.org.gt', 'dataservices.acelerex.com', 'sitr.cnd.com.pa', 'www.cndc.gob.ni', 'www.cenace.gob.ec', 'grafik.kraftnat.ax',
               'dashboard.energy.mn', 'gendata.pucsl.gov.lk', 'ytbsbilgi.teias.gov.tr', 'www.amprion.net', 'integra.ons.org.br', 'www.transpower.co.nz', 'mis.nyiso.com', 'netztransparenz.tennet.eu', 'epsis.kpx.or.kr', 'api.statcan.gc.ca', 'kostt.com',
               'www.cenace.gob.mx', 'operationdata.prepa.pr.gov', 'apps.oc.org.do', 'www.sothailand.com', 'niggrid.org', 'www.sev.fo'}

# Remembers cookies, which a page's own code may not set: Nigeria's form needs them.
OPEN = urllib.request.build_opener(urllib.request.HTTPCookieProcessor())

RELOAD = b"""<script>
(() => {
  let last = null;
  async function tick() {
    try {
      const r = await (await fetch('/__mtime', { cache: 'no-store' })).json();
      if (last && r.other !== last.other) { location.reload(); return; }
      if (last && r.css !== last.css) {
        document.querySelectorAll('link[rel=stylesheet]').forEach((l) => {
          const u = new URL(l.href); u.searchParams.set('r', Date.now()); l.href = u.href;
        });
      }
      last = r;
    } catch (e) {}
    setTimeout(tick, 400);
  }
  tick();
})();
</script>
"""


def stamps():
    css = other = 0.0
    for base in (pub, src):
        for d, _, files in os.walk(base):
            for f in files:
                m = os.path.getmtime(os.path.join(d, f))
                if f.endswith('.css'):
                    css = max(css, m)
                else:
                    other = max(other, m)
    return css, other


class Handler(http.server.SimpleHTTPRequestHandler):
    def translate_path(self, path):
        p = path.split('?', 1)[0].split('#', 1)[0]
        if p.startswith('/__src/'):
            return os.path.join(src, os.path.basename(p))
        if p.startswith('/public/'):  # src/ imports ../public/js/off.js
            return super().translate_path(path.replace('/public', '', 1))
        fs = super().translate_path(path)
        return fs + '.html' if os.path.isfile(fs + '.html') else fs  # /map serves map.html, as on the live site

    def do_GET(self):
        if self.path.startswith('/__proxy?'):
            return self._proxy(urllib.parse.parse_qs(self.path.split('?', 1)[1]).get('u', [''])[0])
        if self.path.startswith('/__kv/'):  # a copy of the live site's stored data, if there is one beside the repository: local_kv/<key>.json
            f = os.path.join(os.path.dirname(root), 'local_kv', os.path.basename(self.path.split('?', 1)[0]) + '.json')
            return self._send(open(f, 'rb').read(), 'application/json') if os.path.isfile(f) else self._send(b'null', 'application/json')
        if self.path.split('?', 1)[0] == '/__mtime':
            css, other = stamps()
            return self._send(json.dumps({'css': css, 'other': other}).encode(), 'application/json')
        fs = self.translate_path(self.path)
        if os.path.isdir(fs):
            fs = os.path.join(fs, 'index.html')
        if fs.endswith('.html') and os.path.isfile(fs):
            html = open(fs, 'rb').read()
            html = html.replace(b'</body>', RELOAD + b'</body>') if b'</body>' in html else html + RELOAD
            return self._send(html, 'text/html; charset=utf-8')
        return super().do_GET()

    def do_POST(self):
        if self.path.startswith('/__proxy?'):
            body = self.rfile.read(int(self.headers.get('Content-Length') or 0))
            return self._proxy(urllib.parse.parse_qs(self.path.split('?', 1)[1]).get('u', [''])[0], body)
        return self._send(b'', 'text/plain', 404)

    def _proxy(self, url, body=None):
        u = urllib.parse.urlparse(url)
        if u.scheme != 'https' or u.hostname not in PROXY_HOSTS:
            return self._send(b'{"error":"host not allowed"}', 'application/json', 403)
        # Python's own parser would trip over spaces and other letters in an address.
        more = {k: self.headers[k] for k in ('Content-Type', 'SOAPAction') if body is not None and self.headers.get(k)} | {k: self.headers[k] for k in ('Range', 'Authorization') if self.headers.get(k)}
        more |= {k: self.headers[k] for k in ('sdReqType', 'X-Requested-With') if self.headers.get(k)}
        if u.hostname == 'occtonet3.occto.or.jp':  # a browser does not let a page set this itself
            more['Referer'] = 'https://occtonet3.occto.or.jp/public/dfw/RP11/OCCTO/SD/LOGIN_login'
        req = urllib.request.Request(urllib.parse.quote(url, safe=":/?&=%$+,;@()'!*~"), data=body, headers={'User-Agent': 'GridTrackr-dev/0.1', 'Accept': '*/*', **more})
        try:
            with OPEN.open(req, timeout=40) as r:
                return self._send(r.read(), 'application/json', r.status)
        except urllib.error.HTTPError as e:
            return self._send(e.read(), 'application/json', e.code)

    def _send(self, body, ctype, status=200):
        self.send_response(status)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def guess_type(self, path):
        return 'text/javascript' if path.endswith('.js') else super().guess_type(path)

    def log_message(self, fmt, *args):
        if '/__mtime' not in str(args[0] if args else ''):
            super().log_message(fmt, *args)


print(f'Preview on http://localhost:{port}  (auto-reloads on save)')
http.server.ThreadingHTTPServer(('127.0.0.1', port), functools.partial(Handler, directory=pub)).serve_forever()
