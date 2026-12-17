"""Font helper for the redesign generator (requires fontTools + brotli).

  python fonttool.py metrics            -> writes lib/metrics.json (advance widths per weight)
  python fonttool.py subset < jobs.json -> prints {key: base64 woff2} for each subset job

Fonts are the OFL-licensed fontsource builds in ./fonts.
"""
import base64, io, json, sys, os
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools import subset

HERE = os.path.dirname(os.path.abspath(__file__))
FONTS = {
    'sans': ('inter.woff2', [400, 500, 600, 700]),
    'serif': ('eb-garamond.woff2', [400, 500, 600, 700]),
    'serifItalic': ('eb-garamond-italic.woff2', [400, 500, 600]),
    'mono': ('jetbrains-mono.woff2', [400, 500, 600]),
}

def metrics():
    out = {}
    for key, (file, weights) in FONTS.items():
        out[key] = {}
        for w in weights:
            font = TTFont(os.path.join(HERE, 'fonts', file))
            inst = instantiateVariableFont(font, {'wght': w})
            upem = inst['head'].unitsPerEm
            cmap = inst.getBestCmap()
            hmtx = inst['hmtx']
            out[key][str(w)] = {chr(cp): round(hmtx[g][0] / upem, 5) for cp, g in cmap.items()}
    with open(os.path.join(HERE, 'lib', 'metrics.json'), 'w') as f:
        json.dump(out, f)

def subset_jobs():
    jobs = json.load(sys.stdin)
    result = {}
    for job in jobs:
        file = FONTS[job['font']][0]
        # recalcTimestamp=False keeps head.modified fixed, so builds are byte-for-byte reproducible.
        font = TTFont(os.path.join(HERE, 'fonts', file), recalcTimestamp=False)
        opts = subset.Options()
        opts.flavor = 'woff2'
        opts.layout_features = ['kern', 'liga', 'calt', 'tnum', 'onum', 'lnum', 'smcp', 'case']
        opts.name_IDs = []
        opts.notdef_outline = True
        sub = subset.Subsetter(opts)
        sub.populate(text=job['text'] + ' ')
        sub.subset(font)
        buf = io.BytesIO()
        font.flavor = 'woff2'
        font.save(buf)
        result[job['key']] = base64.b64encode(buf.getvalue()).decode('ascii')
    json.dump(result, sys.stdout)

if __name__ == '__main__':
    {'metrics': metrics, 'subset': subset_jobs}[sys.argv[1]]()
