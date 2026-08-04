#!python3
import os, sys

f = os.environ.get('file') or ''
def die(msg):
    sys.stderr.write(msg); sys.exit(1)
def num(name, default):
    try: return max(1, int(os.environ.get(name) or default))
    except ValueError: return default

if not f: die('Error: "file" is required')
if not os.path.exists(f): die('Error: no file "%s" (cwd %s) — relative paths resolve here' % (f, os.getcwd()))
if os.path.isdir(f): die('Error: "%s" is a directory — list it with bash' % f)
offset = num('offset', 1); limit = num('limit', 2000)
text = open(f, encoding='utf-8', errors='replace').read()
if text == '':
    print('(empty file)'); sys.exit(0)
lines = text.split('\n')
if lines and lines[-1] == '': lines.pop()
total = len(lines)
if offset > total: die('Error: offset %d is past the end — the file has %d lines' % (offset, total))
end = min(total, offset - 1 + limit)
out = []
for i in range(offset - 1, end):
    line = lines[i]
    if len(line) > 500: line = line[:500] + ' ... [clipped, %d chars total]' % len(lines[i])
    out.append('%d\t%s' % (i + 1, line))
print('\n'.join(out))
if end < total: print('[lines %d-%d of %d — continue with offset=%d]' % (offset, end, total, end + 1))
elif offset > 1: print('[lines %d-%d of %d]' % (offset, end, total))
