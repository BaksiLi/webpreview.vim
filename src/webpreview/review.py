"""Read ordinary TODO/FIXME source comments without changing the document."""
import re


MARKER = re.compile(r'^\s*(TODO|FIXME)(?:\(([^)\n]*)\))?\s*:?[ \t]*(.*?)\s*$')


def tex(files):
    comments = []
    for path in files:
        if path.suffix not in ('.tex', '.ltx'):
            continue
        try:
            lines = path.read_text(encoding='utf-8').splitlines()
        except OSError:
            continue
        for number, line in enumerate(lines, 1):
            for match in re.finditer(r'%', line):
                backslashes = len(line[:match.start()]) - len(line[:match.start()].rstrip('\\'))
                if backslashes % 2:
                    continue
                marker = MARKER.match(line[match.end():])
                if marker and marker[3]:
                    comments.append({'file': str(path), 'line': number,
                        'column': match.start() + 1, 'kind': marker[1],
                        'owner': (marker[2] or '').strip(), 'text': marker[3]})
                break
    return comments
