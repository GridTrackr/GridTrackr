"""Takes countries off the site and the API, or puts them back on:

    python scripts/off.py PL CZ         off: no map, no API, no daily update, and their stored history is deleted
    python scripts/off.py --on PL       on again (then rebuild its history: python scripts/history.py --full PL, or slow.py, mk.py, gr.py where those make it)

Commit and push afterwards; the live site follows within about a minute.
"""
import json
import pathlib
import re
import shutil
import sys

root = pathlib.Path(__file__).resolve().parent.parent
js = root / 'public/js/off.js'
s = js.read_text(encoding='utf-8')
now = set(re.findall(r"'(\w+)'", re.search(r'OFF = \[(.*?)\]', s).group(1)))
codes = {a.upper() for a in sys.argv[1:] if a != '--on'}
countries = json.loads((root / 'public/data/coverage.json').read_text(encoding='utf-8'))['countries']
if not codes or codes - set(countries):
    sys.exit(f'Give one or more of: {", ".join(countries)}')
now = now - codes if '--on' in sys.argv else now | codes
js.write_text(re.sub(r'OFF = \[.*?\]', 'OFF = [' + ', '.join(f"'{c}'" for c in sorted(now)) + ']', s), encoding='utf-8', newline='\n')
if '--on' not in sys.argv:
    for c in codes:
        for f in {c, *countries[c]['zones']}:
            (root / f'public/data/history/{f}.json').unlink(missing_ok=True)
        shutil.rmtree(root / f'public/data/{c.lower()}', ignore_errors=True)  # the operator's own days, where a script keeps them
        (root / f'scripts/slow/out/{c}.json').unlink(missing_ok=True)
print('Off now:', ', '.join(sorted(now)) or 'none')
