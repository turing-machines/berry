#!python3
import os, sys

f = os.environ.get('file') or ''
content = os.environ.get('content')
def die(msg):
    sys.stderr.write(msg); sys.exit(1)
if not f: die('Error: "file" is required')
if content is None: die('Error: "content" is required — the complete text of the file')
if '... existing code' in content.lower():
    die('Error: content carries an omission placeholder — provide the COMPLETE file text, or use edit_file for a targeted change')
d = os.path.dirname(f)
if d: os.makedirs(d, exist_ok=True)
existed = os.path.exists(f)
with open(f, 'w', encoding='utf-8') as h: h.write(content)
n = content.count('\n') + (0 if content.endswith('\n') or not content else 1)
print('%s %s: %d lines, %d bytes' % ('Rewrote' if existed else 'Created', f, n, len(content.encode('utf-8'))))
