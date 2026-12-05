"""Loopback test reader: announces ready, logs stdin, answers one build request."""
import json, os, sys

LOG = os.environ['FAKE_READER_LOG']
URL = 'http://127.0.0.1:9/token/'

print(json.dumps({'event': 'ready', 'url': URL, 'protocol': 1}), flush=True)
answered = False
for line in sys.stdin:
    line = line.strip()
    with open(LOG, 'a') as log:
        log.write(line + '\n')
    try:
        event = json.loads(line)
    except ValueError:
        continue
    # Only a published control can be toggled; a bare build event withdraws it.
    if event.get('event') == 'build' and 'continuous' in event and not answered:
        answered = True
        # Pretend a user toggled the checkbox the other way.
        print(json.dumps({'event': 'build', 'continuous': not event['continuous']}), flush=True)
