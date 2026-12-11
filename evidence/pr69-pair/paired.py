#!/usr/bin/env python3
"""PR69 native iOS evidence, one fresh Seed install and one MP4 per variant.

On the Mac holding slot 1, run once with `base` and once with `head`, each
against its own built bundle and source checkout. --app explicitly reinstalls
only media.hyper.seed (discarding its data); omit it if already freshly installed.
Adapted from 88fc4cdeb95f5f02bc0f9b2e1289b6cfc4ea92bb:evidence/read14-unicode-b52-native/{journey,fixture}.py.
"""

import argparse
import csv
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import shutil
import signal
import struct
import subprocess
import sys
from threading import Thread
import time
import traceback
from urllib.parse import parse_qs, unquote, urlsplit

SLOT1 = '032E400E-A0D2-479F-9D3F-A3ABB3B5991F'
APP = 'media.hyper.seed'
UID = 'z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53'
VERSION = 'bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
TITLE = 'Unicode bookmark fixture'
PASSAGE = 'Same Unicode passage'
URL = {'literal': f'hm://{UID}/café', 'encoded': f'hm://{UID}/caf%C3%A9'}
LENGTH = {'literal': 59, 'encoded': 63}
SOURCE = {'base': '2bcb284c7759f7565eccfd5da37eefa3f89e919d',
          'head': '49bf31667c65fb03194cd8bc2fb7cad2d01dd6da'}
NODE = re.compile(r'^\s*(@e[\w-]+)\s+\[([^\]]+)\](?:\s+"(.*)")?(.*)$')
FIELD = ('text-field', 'search-field', 'search-text-field')


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def nodes(tree):
    for line in tree.splitlines():
        hit = NODE.match(line)
        if hit:
            ref, role, label, state = hit.groups()
            yield ref, role, label or '', state


def actions(tree, *labels, roles=('button', 'cell')):
    rows = list(nodes(tree))
    return [ref for label in labels for preferred in roles for ref, role, text, state in rows
            if role == preferred and text == label and '[disabled]' not in state]


def matching(tree, pattern, roles=('button', 'cell')):
    return [ref for ref, role, label, state in nodes(tree)
            if role in roles and re.fullmatch(pattern, label) and '[disabled]' not in state]


def fixture_rows(tree):
    # AX supplies one actionable button per row, inside an anonymous cell.
    return (matching(tree, re.escape(TITLE) + r'(?:, .*)?', ('button',))
            or matching(tree, re.escape(TITLE) + r'(?:, .*)?', ('cell',))
            or (matching(tree, r'bookmark-row-[0-9]+', ('cell',)) if TITLE in tree else []))


def payload(path, key):
    # Match the prior fixture's same-resource mapping for both spellings.
    if path == '/hm/api/config':
        return {'registeredAccountUid': UID}
    if path == '/api/Resource':
        if unquote(key).split('?', 1)[0] != URL['literal']:
            return {'json': {'type': 'not-found'}}
        return {'json': {'type': 'document', 'document': {
            'account': UID, 'path': '/café', 'version': VERSION,
            'metadata': {'name': TITLE}, 'authors': [],
            'content': [{'block': {'id': 'fixture', 'type': 'Paragraph', 'text': PASSAGE}}],
        }}}
    return {'json': {'results': []}}


class Fixture(BaseHTTPRequestHandler):
    def do_GET(self):
        parsed = urlsplit(self.path)
        key = parse_qs(parsed.query).get('id', [''])[0]
        data = payload(parsed.path, key)
        if parsed.path == '/api/Resource' and data['json']['type'] == 'document':
            self.server.hits.append(key)
        body = json.dumps(data).encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        print(f'{self.log_date_time_string()} {fmt % args}', file=self.server.log, flush=True)


class Journey:
    def __init__(self, args, out, log):
        self.a, self.out, self.log = args, out, log
        self.origin = f'http://127.0.0.1:{args.port}'
        self.session = f'pr69-paired-{os.getpid()}'
        self.dev_opened = False
        self.clipboard_cache = None
        self.paste_events = []
        self.video = None
        self.env = dict(os.environ, AGENT_DEVICE_HEADLESS='1')

    def note(self, text):
        print(text, flush=True)
        print(text, file=self.log, flush=True)

    def command(self, *cmd, check=True, env=None):
        argv = list(map(str, cmd))
        print('+ ' + subprocess.list2cmdline(argv), file=self.log, flush=True)
        r = subprocess.run(argv, capture_output=True, text=True, encoding='utf-8',
                           errors='strict', timeout=90, env=self.env if env is None else env)
        for channel in (r.stdout, r.stderr):
            if channel:
                print(channel.rstrip(), file=self.log, flush=True)
        if check:
            r.check_returncode()
        return r.stdout

    def ctl(self, *cmd, **kw):
        return self.command('xcrun', 'simctl', *cmd, **kw)

    def dev(self, *cmd, **kw):
        return self.command('agent-device', *cmd, '--platform', 'ios', '--udid', SLOT1,
                            '--session', self.session, **kw)

    def press(self, selector):
        self.dev('press', selector, '--settle')

    def launch(self, route):
        self.ctl('terminate', SLOT1, APP, check=False)
        self.ctl('launch', SLOT1, APP, env=dict(self.env, SIMCTL_CHILD_EXACT_LAUNCH_URL=route))
        self.dev_opened = True
        self.dev('open', APP, '--foreground')

    def write(self, name, data):
        (self.out / name).write_text(data, encoding='utf-8')

    def record_json(self, name, data):
        self.write(name, json.dumps(data, ensure_ascii=False, indent=2) + '\n')

    def snap(self, name):
        tree = self.dev('snapshot', '-i')
        self.write(name + '.ax.txt', tree)
        return tree

    def shot(self, name):
        path = self.out / (name + '.png')
        self.ctl('io', SLOT1, 'screenshot', path)
        return path

    def wait(self, name, predicate, seconds=30):
        end = time.monotonic() + seconds
        while True:
            tree = self.snap(name)
            if predicate(tree):
                return tree
            require(time.monotonic() < end, f'{name}: expected AX state not found; see {name}.ax.txt')
            time.sleep(0.35)

    def control(self, name, *labels, roles=('button', 'cell')):
        tree = self.wait(name, lambda t: actions(t, *labels, roles=roles))
        return actions(tree, *labels, roles=roles)[0]

    def git_rev(self, repo, rev='HEAD'):
        return self.command('git', '--no-optional-locks', '-C', repo, 'rev-parse', rev).strip()

    def executable(self, bundle):
        name = self.command('/usr/libexec/PlistBuddy', '-c', 'Print CFBundleExecutable',
                            bundle / 'Info.plist').strip()
        return bundle / name

    def identify(self):
        a = self.a
        expected = self.git_rev(a.source, (a.sha or SOURCE[a.variant]) + '^{commit}')
        source = self.git_rev(a.source)
        require(source == expected, f'Source is {source}, expected {expected}')
        dirty = self.command('git', '--no-optional-locks', '-C', a.source, 'status',
                             '--porcelain', '--untracked-files=no')
        require(not dirty.strip(), 'Source has tracked changes; use the clean build checkout')
        pin = (a.source / 'exact.rev').read_text().strip()
        exact = self.git_rev(a.exact) if a.exact.exists() else None
        require(exact is None or exact == pin, f'Exact checkout is {exact}, expected pin {pin}')
        build_hash = None
        if a.app:
            build_hash = sha256(self.executable(a.app).read_bytes()).hexdigest()
            self.ctl('uninstall', SLOT1, APP, check=False)
            self.ctl('install', SLOT1, a.app)
        bundle = Path(self.ctl('get_app_container', SLOT1, APP, 'app').strip())
        app_hash = sha256(self.executable(bundle).read_bytes()).hexdigest()
        require(build_hash is None or build_hash == app_hash, 'Installed executable differs from --app')
        device_root = next((p for p in bundle.parents if p.name == SLOT1), None)
        if device_root:
            self.clipboard_cache = device_root / 'data/Library/Caches/com.apple.Pasteboard'
        identity = (f'Variant: {a.variant}\nSource commit: {source}\nSource checkout: {a.source}\n'
                    f'Exact checkout commit: {exact or "not inspected"}\nExact pin: {pin}\n'
                    f'Build bundle: {a.app or "not supplied; preinstalled"}\n'
                    f'Build executable SHA-256: {build_hash or "not inspected"}\n'
                    f'Installed bundle: {bundle}\nInstalled executable SHA-256: {app_hash}\n'
                    f'Simulator: {SLOT1}\nFixture: {self.origin}\n'
                    f'Driver SHA-256: {sha256(Path(__file__).read_bytes()).hexdigest()}\n')
        self.write('identity.txt', identity)
        self.note(identity.rstrip())

    def connect(self):
        self.launch('/me/server')
        tree = self.wait('01-server', lambda t: any(r in FIELD for _, r, _, _ in nodes(t)))
        field = next(ref for ref, role, _, _ in nodes(tree) if role in FIELD)
        self.dev('fill', field, self.origin, '--settle')
        self.press(self.control('01-server-connect', 'Connect', 'me-server-connect'))
        self.wait('02-connected', lambda t: any(self.origin in label and
                  ('[selected]' in state or '[checked]' in state)
                  for _, _, label, state in nodes(t)))
        self.shot('02-connected')
        self.launch('/')

    @staticmethod
    def start_button(tree):
        return actions(tree, 'All bookmarks', 'See all', 'bookmarks-all')

    @staticmethod
    def on_shelf(tree):
        return any(label in ('bookmarks-screen', 'bookmarks-list','Saved on this device') or (role=='navigation-bar' and label=='Bookmarks') for _, role, label, _ in nodes(tree))

    def start(self, name):
        # The active trail may restore at a reader after a cold launch. Go Back
        # through the trail, or use Tabs -> New tab when there is no Back.
        for i in range(12):
            tree = self.wait(f'{name}-{i}', lambda t: self.start_button(t) or
                             self.on_shelf(t) or matching(t, r'Tabs, .*') or
                             actions(t, 'Back', 'trail-back'))
            if self.start_button(tree) and not self.on_shelf(tree):
                return tree
            back = actions(tree, 'Back', 'bookmarks-back', 'trail-back')
            if back:
                self.press(back[0])
            else:
                tabs = matching(tree, r'Tabs, .*') or actions(tree, 'trail-tabs')
                require(tabs, f'{name}: no Start, Back, or Tabs in native AX')
                self.press(tabs[0])
                self.press(self.control(name + '-tabs', 'New tab', 'trail-new'))
            time.sleep(0.45)
        raise AssertionError(f'{name}: could not return to Start')

    def shelf(self, name, count):
        tree = self.start(name + '-start')
        self.press(self.start_button(tree)[0])
        def ready(t):
            # The built-in examples distinguish a populated zero-fixture shelf
            # from the empty/loading frame (particularly after a toggle).
            return (self.on_shelf(t) and 'Seed documentation' in t and 'Agent guide' in t
                    and len(fixture_rows(t)) == count)
        tree = self.wait(name, ready)
        self.shot(name)
        self.note(f'{name}: {count} fixture shelf row(s), excluding the bundled examples')
        return tree

    def from_shelf(self, name):
        self.press(self.control(name, 'Back', 'bookmarks-back'))

    def search(self, name):
        choices = ('Search, paste a link, or ask', 'Open site', 'open-site',
                   'Search or enter address', 'trail-address')
        tree = self.wait(name + '-opener', lambda t: actions(t, *choices) or matching(t, r'Address: .*'))
        self.press((actions(tree, *choices) or matching(tree, r'Address: .*'))[0])

    def field(self, name):
        tree = self.wait(name + '-field', lambda t: any(r in FIELD for _, r, _, _ in nodes(t)))
        rows = [ref for ref, role, _, _ in nodes(tree) if role in FIELD]
        require(len(rows) == 1, f'{name}: expected a single search text field, got {rows}')
        return rows[0]

    def field_value(self, name):
        ref = self.field(name)
        raw = self.dev('get', 'text', ref, '--json')
        self.write(name + '.ax.json', raw)
        result = json.loads(raw)
        node = result['data']['node']
        require(result.get('success') and node.get('identifier') == 'site-url',
                f'{name}: unexpected AX search field: {node}')
        value = node.get('value') or ''
        # Some AX backends surface a placeholder as the empty field's value.
        return '' if value == node.get('placeholder') else value

    def read_fixture(self, name):
        def ready(t):
            shown = {label for _, role, label, _ in nodes(t) if role in ('text', 'static-text', 'other', 'heading','scroll-area','collection','cell')}
            return (TITLE in shown and PASSAGE in shown and bool(actions(t, 'Share', 'trail-share'))
                    and not actions(t, 'Retry'))
        self.wait(name, ready)
        self.shot(name)
        self.note(f'{name}: read {TITLE!r} / {PASSAGE!r}')

    def open_address(self, name, kind):
        raw = URL[kind]
        self.search(name)
        self.dev('fill', self.field(name + '-input'), raw, '--settle')
        require(self.field_value(name + '-input') == raw, f'{name}: AX input changed the spelling')
        self.shot(name + '-input')
        self.press(self.control(name + '-go', 'Open ' + raw, 'site-url-open', 'Open'))
        self.read_fixture(name + '-reader')

    def bookmark(self, name):
        self.press(self.control(name + '-star', 'Bookmark', 'bookmark-star', roles=('switch','button','cell')))
        self.snap(name)
        self.shot(name)

    def ocr(self, image, word):
        tsv = self.command('tesseract', image, 'stdout', '--psm', '11', 'tsv')
        image.with_suffix('.tsv').write_text(tsv, encoding='utf-8')
        return [tuple(int(row[k]) for k in ('left', 'top', 'width', 'height'))
                for row in csv.DictReader(tsv.splitlines(), delimiter='\t')
                if (row.get('text') or '').strip().casefold() == word.casefold()]

    def xy_press(self, box, y_offset=0):
        x, y, w, h = box
        self.dev('press', str(int((x + w / 2) / self.a.scale)),
                 str(int((y + h / 2) / self.a.scale + y_offset)), '--settle')

    def shelf_open(self, name, tree, index, expected_count):
        rows = fixture_rows(tree)
        require(len(rows) == expected_count and index < len(rows), f'{name}: unexpected AX shelf rows: {rows}')
        try:
            self.press(rows[index])
        except subprocess.CalledProcessError:
            # XCTest can report the AX row covered by its own subtitle. Only
            # fall back while still on the shelf; retain sorted OCR positions.
            if self.on_shelf(self.snap(name + '-after-ax-tap-error')):
                image = self.shot(name + '-shelf-ocr')
                hits = sorted(self.ocr(image, 'fixture'), key=lambda b: (b[1], b[0]))
                require(len(hits) == expected_count, f'{name}: ambiguous shelf OCR rows: {hits}')
                self.xy_press(hits[index])
        self.read_fixture(name + '-reader')

    def paste(self, name):
        field = self.field(name + '-before')
        self.dev('longpress', field, '--settle')
        tree = self.snap(name + '-edit-menu')
        paste = actions(tree, 'Paste', roles=('menu-item', 'menu item', 'button'))
        if not paste:
            field = self.field(name + '-retry')
            self.press(field)
            self.dev('longpress', self.field(name + '-focused'), '--settle')
            tree = self.snap(name + '-edit-menu-retry')
            paste = actions(tree, 'Paste', roles=('menu-item', 'menu item', 'button'))
        require(paste, f'{name}: native Paste menu item not found')
        self.press(paste[0])
        tree = self.snap(name + '-after-menu')
        allow = actions(tree, 'Allow Paste')
        if allow:
            self.press(allow[0])
        actual = self.field_value(name)
        self.shot(name)
        return actual.encode('utf-8')

    def copy_paste(self, name, kind):
        wanted = URL[kind].encode('utf-8')
        (self.out / (name + '-expected.bin')).write_bytes(wanted)
        self.press(self.control(name + '-share-button', 'Share', 'trail-share'))
        self.wait(name + '-share', lambda t: actions(t, 'Copy', roles=('cell', 'button')))
        time.sleep(1.2)  # native Share sheet can still be animating after AX is ready
        image = self.shot(name + '-share')
        with image.open('rb') as f:
            header = f.read(24)
        require(header.startswith(b'\x89PNG\r\n\x1a\n'), f'{image}: missing PNG header')
        height = struct.unpack('>I', header[20:24])[0]
        hits = [b for b in self.ocr(image, 'Copy') if b[1] > height / 2]
        require(len(hits) == 1, f'{name}: ambiguous native Copy OCR: {hits}')
        started = time.time()
        self.xy_press(hits[0], self.a.copy_y_offset)
        self.wait(name + '-after-copy', lambda t: not actions(t, 'Copy', roles=('cell', 'button'))
                  and bool(actions(t, 'Share', 'trail-share')))
        fresh = []
        if self.clipboard_cache and self.clipboard_cache.is_dir():
            for path in sorted(self.clipboard_cache.rglob('*')):
                try:
                    if path.is_file() and (mtime := path.stat().st_mtime) >= started:
                        fresh.append([str(path.relative_to(self.clipboard_cache)), mtime])
                except FileNotFoundError:
                    pass
        self.record_json(name + '-fresh-manifest.json', {'copy_started': started, 'fresh_files': fresh})
        self.start(name + '-paste-start')
        require(bool(fresh), 'No pasteboard write observed after tapping Copy')
        self.search(name + '-paste')
        blank = self.field_value(name + '-empty')
        require(not blank, f'{name}: paste target was not empty: {blank!r}')
        actual = self.paste(name + '-paste')
        (self.out / (name + '-actual.bin')).write_bytes(actual)
        event = {'stage': name, 'spelling': kind, 'actual_utf8_bytes': len(actual),
                 'actual_sha256': sha256(actual).hexdigest(), 'actual_hex': actual.hex(),
                 'expected_utf8_bytes': LENGTH[kind], 'expected_sha256': sha256(wanted).hexdigest(),
                 'expected_hex': wanted.hex(), 'exact_match': actual == wanted,
                 'fresh_pasteboard_files': len(fresh)}
        self.paste_events.append(event)
        self.record_json('bytes.json', self.paste_events)
        self.note(f'{name}: actual native Paste {len(actual)} bytes; sha256={event["actual_sha256"]}; exact_match={actual == wanted}')
        require(actual == wanted and len(actual) == LENGTH[kind],
                f'{name}: expected {wanted!r}, pasted {actual!r}')
        self.press(self.control(name + '-cancel', 'Cancel', 'open-site-cancel'))

    def journey(self, fixture):
        self.connect()
        self.shelf('03-initial-shelf', 0)
        self.from_shelf('03-shelf-back')
        self.start('04-start')
        self.open_address('05-literal', 'literal')
        self.bookmark('07-literal-save')
        self.shelf('08-after-literal-save', 1)
        self.from_shelf('08-shelf-back')
        self.start('09-start')
        self.open_address('10-encoded', 'encoded')
        if self.a.variant == 'base':
            # The base canonicalizes the literal key to encoded. Its star is
            # a toggle, not an upsert: prove the collision, then save encoded.
            self.note('Base: encoded star toggles off the existing collapsed key; verifying zero before re-saving')
            self.bookmark('11-base-encoded-toggle-off')
            self.shelf('12-base-collision-shelf', 0)
            self.from_shelf('12-shelf-back')
            self.start('13-start')
            self.open_address('14-encoded-again', 'encoded')
        self.bookmark('15-encoded-save')
        count = 1 if self.a.variant == 'base' else 2
        self.shelf('16-before-relaunch-shelf', count)
        hits_before = len(fixture.hits)
        self.launch('/')  # terminate, then launch; no reinstall here
        tree = self.shelf('17-after-relaunch-shelf', count)
        # Store inserts newest first. Same title on both rows; only the copied
        # address proves we opened the correct row, so never pick by URL here.
        self.shelf_open('18-reopen-row-0', tree, 0, count)
        self.copy_paste('19-reopened-encoded', 'encoded')
        require(hits_before > 0 and len(fixture.hits) > hits_before,
                'Expected a fixture document fetch both before and after process relaunch')
        if count == 2:
            tree = self.shelf('20-returned-shelf', count)
            self.shelf_open('21-reopen-row-1', tree, 1, count)
            self.copy_paste('22-reopened-literal', 'literal')
        return {'variant': self.a.variant, 'post_relaunch_fixture_rows': count,
                'fixture_resource_hits': fixture.hits, 'native_paste': self.paste_events}

    def record(self, fixture):
        output = self.out / (self.a.variant + '.mp4')
        require(shutil.disk_usage(self.out).free > 300 * 1024**2, 'Low disk before recording')
        try:
            with (self.out / 'record-video.log').open('wb') as handle:
                self.video = subprocess.Popen(['xcrun', 'simctl', 'io', SLOT1, 'recordVideo',
                                               '--codec=h264', str(output)], stdout=handle, stderr=handle)
            time.sleep(1)
            require(self.video.poll() is None, 'Recorder exited early; see record-video.log')
            result = self.journey(fixture)
            require(self.video.poll() is None, 'Recorder exited early; see record-video.log')
        except BaseException:
            detail = traceback.format_exc()
            print(detail, file=self.log, flush=True)
            if self.dev_opened:
                for capture in (self.snap, self.shot):
                    try:
                        capture('failure')
                    except Exception:
                        print(traceback.format_exc(), file=self.log, flush=True)
            raise
        finally:
            try:
                if self.video is not None and self.video.poll() is None:
                    self.video.send_signal(signal.SIGINT)
                    try:
                        self.video.wait(timeout=25)
                    except subprocess.TimeoutExpired:
                        self.video.kill()
                        self.video.wait()
                        raise
            finally:
                if self.dev_opened:
                    self.dev('close', check=False)
        require(output.is_file() and output.stat().st_size > 0, f'Missing recording: {output}')
        with output.open('rb') as f:
            header = f.read(8)
            require(header[4:] == b'ftyp', f'Invalid MP4 header: {output}')
            digest = sha256(header)
            for block in iter(lambda: f.read(1024**2), b''):
                digest.update(block)
        result['recording'] = {'file': output.name, 'size': output.stat().st_size,
                               'sha256': digest.hexdigest()}
        result['identity_file_sha256'] = sha256((self.out / 'identity.txt').read_bytes()).hexdigest()
        self.record_json('result.json', result)
        self.note(f'PASS {self.a.variant}: {output}')


def cli():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('variant', choices=tuple(SOURCE))
    parser.add_argument('--source', type=Path, required=True, help='source checkout used to build this variant')
    parser.add_argument('--sha', help='expected source revision (default: recorded PR69 base/head for the variant)')
    parser.add_argument('--exact', type=Path, default=Path(os.getenv('EXACT2', '~/Code/exact')))
    parser.add_argument('--app', type=Path, help='built Seed.app; explicitly replaces app plus app data on slot 1')
    parser.add_argument('--out', type=Path, required=True, help='new output directory (must not already exist)')
    parser.add_argument('--port', type=int, default=49369, help='local fixture port; default 49314')
    parser.add_argument('--scale', type=float, default=3, help='screenshot pixels per native point; slot 1 default 3')
    parser.add_argument('--copy-y-offset', type=float, default=-20,
                        help='native share Copy OCR y correction in points; prior slot 1 default -20')
    return parser


def main():
    parser = cli()
    a = parser.parse_args()
    if not 1 <= a.port <= 65535 or a.scale <= 0:
        parser.error('port must be in 1..65535 and scale must be positive')
    if os.environ.get('EXACT_SIM', SLOT1) != SLOT1:
        parser.error(f'this journey only uses Ion’s slot 1 ({SLOT1}); unset the conflicting EXACT_SIM')
    a.source = a.source.expanduser().resolve()
    a.exact = a.exact.expanduser().resolve()
    a.app = a.app.expanduser().resolve() if a.app else None
    out = a.out.expanduser().resolve()
    for cmd in ('xcrun', 'agent-device', 'tesseract', 'git'):
        if not shutil.which(cmd):
            parser.error(f'{cmd} must be on PATH on the Mac')
    # Reserve the local port before touching the installed app. Own only this
    # in-process fixture; never stop a different process already using the port.
    with ThreadingHTTPServer(('127.0.0.1', a.port), Fixture) as server:
        out.mkdir(parents=True, exist_ok=False)
        with (out / 'fixture.log').open('w', encoding='utf-8') as flog, \
                (out / 'driver.log').open('w', encoding='utf-8') as dlog:
            server.log, server.hits = flog, []
            worker = Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                journey = Journey(a, out, dlog)
                journey.identify()
                journey.record(server)
            finally:
                server.shutdown()
                worker.join()


if __name__ == '__main__':
    main()
