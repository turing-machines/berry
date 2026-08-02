#!python3
import difflib, os, sys

f = os.environ.get('file') or ''
old = os.environ.get('old'); new = os.environ.get('new')
rall = (os.environ.get('all') or '').lower() in ('true', '1', 'yes')
def die(msg):
    sys.stderr.write(msg); sys.exit(1)
if not f: die('Error: "file" is required')
if not old: die('Error: "old" is required — the exact text to replace, copied from read_file WITHOUT the line-number prefix')
if new is None: die('Error: "new" is required (an empty string deletes the matched text)')
if old == new: die('Error: "old" and "new" are identical')
if not os.path.exists(f): die('Error: no file "%s"' % f)
text = open(f, encoding='utf-8', errors='replace').read()
lines = text.split('\n')

hits, start = [], 0
while True:
    i = text.find(old, start)
    if i < 0: break
    hits.append(i); start = i + 1
tier, window = 'exact', None
if not hits and '\n' in old:
    for tier, norm in (('trailing-whitespace-insensitive', lambda s: s.rstrip()),
                       ('whitespace-insensitive', lambda s: s.strip())):
        ol = [norm(l) for l in old.split('\n')]
        w = [i for i in range(len(lines) - len(ol) + 1)
             if all(norm(lines[i + j]) == ol[j] for j in range(len(ol)))]
        if w:
            window = w; break
    else:
        tier = None

if hits: count = len(hits)
elif window: count = len(window)
else:
    first = old.split('\n')[0].strip()
    close = difflib.get_close_matches(first, [l.strip() for l in lines], n=3, cutoff=0.5)
    rows = []
    for c in close:
        for i, l in enumerate(lines):
            if l.strip() == c:
                rows.append('%d\t%s' % (i + 1, l)); break
    hint = ('\nDid you mean to match one of these lines?\n' + '\n'.join(rows)) if rows else ''
    die('Error: no match for "old" in %s.%s\nCopy the exact text from read_file output, stripping the line-number prefix; whitespace must match.' % (f, hint))

if count > 1 and not rall:
    where = [text[:i].count('\n') + 1 for i in hits[:10]] if hits else [i + 1 for i in window[:10]]
    die('Error: found %d matches (at lines %s) — add surrounding context to make "old" unique, or pass all=true to replace every occurrence.' % (count, ', '.join(map(str, where))))

if hits:
    n = count if rall else 1
    updated = text.replace(old, new, n)
    first_line = text[:hits[0]].count('\n') + 1
else:
    nl = new.split('\n'); span = len(old.split('\n'))
    chosen = set(window if rall else window[:1])
    out, i, n = [], 0, 0
    while i < len(lines):
        if i in chosen:
            out.extend(nl); i += span; n += 1
        else:
            out.append(lines[i]); i += 1
    updated = '\n'.join(out)
    first_line = window[0] + 1

if updated == text: die('Error: the edit changes nothing — the file already reads as "new"')

if f.endswith('.py'):
    def broken(src):
        try:
            compile(src, f, 'exec'); return None
        except SyntaxError as e:
            return 'line %s: %s' % (e.lineno, e.msg)
    if broken(text) is None and broken(updated) is not None:
        die('Error: this edit introduces a syntax error (%s). The file was NOT changed. Fix the edit and try again — do not re-run the same one.' % broken(updated))

with open(f, 'w', encoding='utf-8') as h: h.write(updated)
ul = updated.split('\n')
lo = max(0, first_line - 5); hi = min(len(ul), first_line - 1 + 4 + max(1, len(new.split('\n'))))
snip = '\n'.join('%d\t%s' % (i + 1, ul[i]) for i in range(lo, hi))
note = '' if tier == 'exact' else ' (%s match)' % tier
print('Edited %s: replaced %d occurrence(s)%s.\n%s' % (f, n, note, snip))
