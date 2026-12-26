#!/usr/bin/env python3
"""Vault's pre-install malware gate. Run with python3 -I -S, no project imports."""
import argparse
import base64
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
import gzip
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
VAULT = 'projects/keepkey-vault'
LOCKS = (
    VAULT + '/bun.lock',
    'projects/keepkey-sdk/package-lock.json',
    'modules/device-protocol/package-lock.json',
    'modules/device-protocol/yarn.lock',
    'modules/electrobun/package/package-lock.json',
    'modules/hdwallet/yarn.lock',
    'modules/proto-tx-builder/yarn.lock',
    'scripts/protobufjs-cli/package-lock.json',
)
# CI installs Yarn Classic explicitly. Corepack uses HDWallet's packageManager.
BOOTSTRAP = {
    'yarn@1.22.19': 'sha512-/0V5q0WbslqnwP91tirOvldvYISzaqhClxzyUKXYxs07yUILIs5jx/k6CFe8bvKSkds5w+eiOqta39Wk3WxdcQ==',
    'yarn@1.22.22': 'sha512-prL3kGtyG7o9Z9Sv8IPfBNrWTDmXB4Qbes8A9rEzt6wkJV8mUvoirjU0Mp3GGAU06Y0XQyA3/2/RQFVuK7MTfg==',
}
# A metadata-only positive control. Never download this package.
OSV_CONTROL = 'axios@1.14.1'
OSV_CONTROL_ID = 'MAL-2026-2307'
MODULES = ('modules/device-protocol', 'modules/electrobun', 'modules/hdwallet', 'modules/proto-tx-builder')
OSMOSIS = 'modules/proto-tx-builder/osmosis-frontend'
HOOKS = ('preinstall', 'install', 'postinstall', 'prepublish', 'preprepare', 'prepare', 'postprepare')
NAME = r'(?:@[\w.-]+/)?[\w.-]+'
VERSION = r'\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?'
PACKAGE = re.compile(fr'({NAME})@({VERSION})', re.ASCII)
CONFIG = re.compile(r'\.config\.[cm]?[jt]sx?$', re.I)
CODE = re.compile(r'\.[cm]?[jt]sx?$|^init$', re.I)
MARKERS = {'setup_bun.js', 'bun_environment.js', 'Math_Symbol.js', 'Math_init.js',
           'bw_setup.js', 'router_init.js', 'tanstack_runner.js', 'gh-token-monitor'}
# Search all parsed scripts, including chained commands, relative paths,
# extensionless targets, quotes and JSON escapes.
NODE_INIT = re.compile(r"""(?<![\w-])node(?:\.exe)?["']?\s+(?:-[\w.=/-]+\s+)*["']?(?:\.[/\\])?init(?:\.[cm]?[jt]s)?(?=["'\s;&|)]|$)""", re.I)
DROPPER = re.compile(r'(?:curl|wget)\b[^|;\n]{0,500}\|\s*(?:ba)?sh\b|(?:powershell|pwsh)\b.*?-(?:enc|encodedcommand)\b|eval\s*\(\s*(?:atob|Buffer\.from|await\s+fetch)\b', re.I)
CAMPAIGN = re.compile(rb"""global(?:\[\s*["'][^"']{1,3}["']\s*\]|\.i)\s*=\s*["'][A-Z]?\d{1,3}-[\d*]{1,6}|(?:var|let|const)\s+[\w$]+\s*=\s*["']-\d{4,6}-\d{1,3}["']""")
# Parser tables can contain hundreds of tabs between control bytes.
PADDING = re.compile(rb'(?<![ \t])[ \t]{200,}[^\x00-\x20]')
OBFUSCATED = re.compile(rb"""while\s*\(\s*!!\[\]\s*\)|require\s*\(\s*['"][^'"\n]*\\u00[\da-fA-F]{2}|function\s+_0x[\da-fA-F]+\s*\(\s*\)\s*\{""")
DECODE_EVAL = re.compile(rb'\b(?:eval|Function)\s*\(\s*(?:function|atob|Buffer\.from|await\s+fetch)\b')
# A subdivision flag uses a black flag plus five tag letters and a terminator.
# Remove only those standard emoji sequences, even inside third-party tests.
FLAGS = [('\U0001F3F4' + ''.join(chr(0xE0000 + ord(c)) for c in code) + '\U000E007F').encode()
         for code in ('gbeng', 'gbsct', 'gbwls')]
INVISIBLE = re.compile(rb'(?:\xe2\x80[\x8b-\x8d]|\xf3\xa0[\x80-\x87][\x80-\xbf]|\xef\xb8[\x80-\x8f]|\xe3\x85\xa4|\xef\xbe\xa0){6,}')


AGENT = re.compile(r'(?:^|/)(?:\.(?:claude|cursor|gemini|codex)/|\.mcp\.json$)')
AGENT_RUN = re.compile(rb'SessionStart|"hooks"|"command"|mcpServers|mcp_servers|alwaysApply:\s*true')
WORKFLOW = re.compile(rb'SHA1HULUD|shai-hulud|ci-artifacts\.dev|toJSON\(\s*secrets\s*\)|^\s*discussion:'
                      rb'|(?:curl|wget)\b[^\n]*(?:\$\{\{\s*secrets\.|https?://\d+\.\d+\.\d+\.\d+|\|\s*(?:sudo\s+)?(?:ba|z)?sh\b)', re.I | re.M)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def git(repo, *args):
    return subprocess.check_output(['git', '--no-replace-objects', '-C', str(repo), *args])


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def strict_object(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs), 'duplicate JSON key')
    return result


def package_id(name, version):
    key = f'{name}@{version}'
    require(PACKAGE.fullmatch(key) and name.split('/')[-1] not in ('.', '..'),
            'invalid npm package name or exact version')
    return key


def tar_path(key):
    name, version = key.rsplit('@', 1)
    return f"/{name}/-/{name.split('/')[-1]}-{version}.tgz"


def parse_yarn(text, protocol_sha):
    """Yarn Classic. Use the tarball's actual name, including for npm: aliases."""
    require('# yarn lockfile v1' in text[:150], 'expected Yarn Classic lockfile')
    for block in re.split(r'\n{2,}', text.strip()):
        if all(line.startswith('#') for line in block.splitlines()):
            continue
        header, *body = block.splitlines()
        require(header.endswith(':') and not header.startswith(' '), 'malformed Yarn selector')
        fields = {}
        for line in body:
            if line.startswith('    '):
                continue
            require(line.startswith('  '), 'malformed Yarn entry')
            key, _, value = line.strip().partition(' ')
            require(key not in fields, 'duplicate Yarn field')
            fields[key] = value.strip('"')
        url = fields['resolved']
        if url == f'https://github.com/keepkey/device-protocol.git#{protocol_sha}':
            require(header == f'"@keepkey/device-protocol@{url}":', 'unexpected Git alias')
            continue  # Already checked at the exact Vault gitlink.
        match = re.fullmatch(fr'https://registry\.(?:yarnpkg\.com|npmjs\.org)/({NAME})/-/[^/#]+(?:#[a-f0-9]{{40}})?', url)
        require(match, 'unreviewed Yarn resolution')
        identity = package_id(match[1], fields['version'])
        require(url.split('#')[0].endswith(tar_path(identity)), 'Yarn version/URL mismatch')
        for selector in header[:-1].split(', '):
            require(re.match(fr'"?(?:{NAME}@npm:)?{re.escape(match[1])}(?:@|"?$)', selector),
                    f'{selector} resolves to {identity}')
        yield identity, fields['integrity']


def parse_lock(path, data, manifest, local, protocol_sha):
    text = data.decode('utf-8-sig').replace('\r\n', '\n')
    if path.endswith('yarn.lock'):
        yield from parse_yarn(text, protocol_sha)
        return
    bun = path.endswith('bun.lock')
    if bun:
        # Accept Bun's trailing commas without evaluating JS or rewriting strings.
        text = re.sub(r'"(?:[^"\\]|\\.)*"|,(?=\s*[\]}])',
                      lambda m: '' if m[0] == ',' else m[0], text)
    lock = json.loads(text, object_pairs_hook=strict_object)
    require(lock['lockfileVersion'] == (1 if bun else 3), 'unsupported lockfile version')
    root = (lock['workspaces'] if bun else lock['packages'])['']
    for field in ('name', 'dependencies', 'devDependencies', 'optionalDependencies'):
        require(root.get(field) == manifest.get(field), f'manifest/lock mismatch in {field}')
    if bun:
        require(lock.get('overrides') == manifest.get('overrides'), 'Bun overrides changed')
        require(sorted(lock.get('trustedDependencies', [])) == sorted(manifest.get('trustedDependencies', []))
                == ['protobufjs', 'tiny-secp256k1'], 'review changed Bun trustedDependencies')
    for location, entry in lock['packages'].items():
        if bun:
            name, target = entry[0].rsplit('@', 1)
            if target.startswith('file:'):
                require(local.get(target, '').rsplit('@', 1)[0] == name and len(entry) == 2,
                        'unknown Bun file dependency')
                continue
            require(len(entry) == 4 and entry[1] == '', 'unreviewed Bun resolution')
            require(f'/{location}'.endswith(f'/{name}'), f'{location} resolves to {entry[0]}')
            yield package_id(name, target), entry[3]
        elif location:
            require(location.startswith('node_modules/') and not entry.get('link'), 'unexpected npm link')
            name = location.split('node_modules/')[-1]
            identity = package_id(name, entry['version'])
            require(entry.get('name', name) == name, f"{location} resolves to {entry.get('name')}")
            if 'resolved' in entry:
                require(entry['resolved'] == 'https://registry.npmjs.org' + tar_path(identity),
                        'unreviewed npm resolution')
            yield identity, entry.get('integrity')


def source_bytes(root, path):
    require(path.resolve(strict=True) == path and path.is_relative_to(root),
            f'unexpected path or link: {path.name}')
    return path.read_bytes()


def read_locks(root, report):
    pins, local, locked = {}, {}, defaultdict(set)
    for module in (*MODULES, OSMOSIS):
        directory = root / module
        require(directory.resolve() == directory and (directory / '.git').exists(), f'initialize {module}')
        parent = directory.parent if module == OSMOSIS else root
        pin = git(parent, 'rev-parse', 'HEAD:' + directory.relative_to(parent).as_posix()).decode().strip()
        require(git(directory, 'rev-parse', 'HEAD').decode().strip() == pin, f'{module} gitlink drift')
        report['pins'][module] = pin
    vault = json.loads(source_bytes(root, root / VAULT / 'package.json'), object_pairs_hook=strict_object)
    for spec in vault['dependencies'].values():
        if not spec.startswith('file:'):
            continue
        directory = (root / VAULT / spec[5:]).resolve(strict=True)
        require(directory.relative_to(root).as_posix() in MODULES or
                directory.parent == root / 'modules/hdwallet/packages', 'unreviewed file dependency')
        manifest = json.loads(source_bytes(root, directory / 'package.json'), object_pairs_hook=strict_object)
        local[spec] = package_id(manifest['name'], manifest['version'])
    extra = json.loads(source_bytes(root, root / 'scripts/npm-audit-integrity.json'), object_pairs_hook=strict_object)
    for path in LOCKS:
        lock = root / path
        data = source_bytes(root, lock)
        manifest = json.loads(source_bytes(root, lock.with_name('package.json')), object_pairs_hook=strict_object)
        if path.endswith('yarn.lock') and 'packageManager' in manifest:
            require(manifest['packageManager'] in BOOTSTRAP, f'unreviewed package manager in {path}')
        entries = list(parse_lock(path, data, manifest, local, report['pins']['modules/device-protocol']))
        require(entries, f'empty lockfile {path}')
        for key, integrity in entries:
            locked[path].add(key)
            # Older submodule locks omit SRI or use SHA-1. Every entry
            # still needs a SHA-512 pin, from another lock or the reviewed list.
            if integrity is None and path == 'modules/electrobun/package/package-lock.json':
                integrity = extra.get(key)
            if path.startswith('modules/device-protocol/') and str(integrity).startswith('sha1-'):
                continue
            require(isinstance(integrity, str) and re.fullmatch(r'sha512-[a-zA-Z0-9+/]{86}==', integrity),
                    f'missing SHA-512 pin for {key} in {path}')
            require(pins.setdefault(key, integrity) == integrity, f'conflicting pins for {key}')
        report['locks'][path] = {'sha256': sha256(data), 'entries': len(entries), 'unique': len(locked[path])}
    require(set.union(*locked.values()) == set(pins), 'missing cross-lock SHA-512 integrity')
    return pins, set(local.values()), locked[LOCKS[0]] | set(local.values())


def selected(path):
    name = path.rsplit('/', 1)[-1]
    return (name == 'package.json' or name in MARKERS or CONFIG.search(name) or CODE.search(name)
            or path.endswith('.vscode/tasks.json') or path.startswith(('.github/workflows/', '.github/actions/'))
            or AGENT.search(path))


def inspect_file(path, data, findings, hooks, indicators, *, required=False):
    """Never echo source lines or command bodies to CI logs."""
    name = path.rsplit('/', 1)[-1]
    if name in MARKERS:
        findings.append([path, 'known loader filename'])
    if name == 'package.json':
        try:
            pkg = json.loads(data, object_pairs_hook=strict_object if required else None)
        except (UnicodeError, ValueError):
            # Some packages ship intentionally malformed parser fixtures. Real
            # package roots and repository manifests must always parse.
            require(not required, f'invalid package manifest: {path}')
            if NODE_INIT.search(data.decode('utf-8', 'replace')):
                findings.append([path, 'node init in malformed manifest'])
            return
        require(isinstance(pkg, dict) and isinstance(pkg.get('scripts', {}), dict), f'invalid manifest: {path}')
        for script, command in pkg.get('scripts', {}).items():
            require(isinstance(command, str), f'invalid npm script: {path}')
            if NODE_INIT.search(command) or DROPPER.search(command):
                findings.append([path, 'suspicious npm command', script])
            if script in HOOKS and hooks is not None:
                hooks.append([path, script, sha256(command.encode())])
        for group in ('dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'):
            for dep, spec in pkg.get(group, {}).items():
                if isinstance(spec, str) and spec.startswith('npm:'):
                    alias = spec[4:]
                    dep, _, spec = alias.rpartition('@')
                    if not dep:  # name-only aliases, including scoped names
                        dep, spec = alias, ''
                if dep in indicators or f'{dep}@{spec}' in indicators:
                    findings.append([path, 'agent-security dependency', dep])
        return pkg
    if name == 'tasks.json' and b'folderOpen' in data:
        findings.append([path, 'automatic editor task'])
    if AGENT.search(path) and AGENT_RUN.search(data):
        findings.append([path, 'agent settings that run a command'])
    if re.search(r'/\.github/(?:workflows|actions)/', '/' + path) and WORKFLOW.search(data):
        findings.append([path, 'workflow indicator'])
    if CONFIG.search(name):
        for line, content in enumerate(data.splitlines(), 1):
            if len(content) > 1000:
                findings.append([path, 'config line over 1000 bytes', line])
                break
    # Cheap byte guards keep full installed-tree checks practical on large JS bundles.
    checks = []
    if b' ' * 200 in (data.replace(b'\t', b' ') if b'\t' in data else data):
        checks.append((PADDING, 'padded code'))
    if b'global[' in data or b'global.i' in data or b"'-" in data or b'"-' in data:
        checks.append((CAMPAIGN, 'campaign tag'))
    if b'!![]' in data or b'\\u00' in data or b'_0x' in data:
        checks.append((OBFUSCATED, 'obfuscated JS'))
    if b'eval' in data or b'Function(' in data:
        checks.append((DECODE_EVAL, 'dynamic execution of decoded or downloaded code'))
    if any(start in data for start in (b'\xe2\x80', b'\xf3\xa0', b'\xef\xb8', b'\xe3\x85\xa4', b'\xef\xbe\xa0')):
        for flag in FLAGS:
            data = data.replace(flag, b'')
        checks.append((INVISIBLE, 'invisible characters'))
    for pattern, reason in checks:
        match = pattern.search(data)
        if match:
            findings.append([path, reason, data.count(b'\n', 0, match.start()) + 1])
    if b'_0x' in data and len(set(re.findall(rb'_0x[\da-fA-F]{4,}', data))) >= 5:
        findings.append([path, 'obfuscated identifiers'])


def scan_sources(root, report, indicators):
    for repo in (root, *(root / p for p in (*MODULES, OSMOSIS))):
        files = git(repo, 'ls-files', '-z', '--cached', '--others', '--exclude-standard')
        count = 0
        digest = hashlib.sha256()
        for relative in sorted(set(files.decode().split('\0'))):
            if not selected(relative):
                continue
            path = repo / relative
            require(not path.is_symlink(), f'symlinked source: {relative}')
            if not path.exists():  # tracked deletion, inspected in HEAD by --branches
                continue
            data = source_bytes(root, path)
            digest.update(relative.encode() + b'\0' + hashlib.sha256(data).digest())
            inspect_file(path.relative_to(root).as_posix(), data,
                         report['findings'], report['hooks'], indicators, required=True)
            count += 1
        require(count, f'no sources for {repo.name}')
        report['sourceFiles'][repo.relative_to(root).as_posix()] = count
        report['sourceSha256'][repo.relative_to(root).as_posix()] = digest.hexdigest()


def verify_heads(trees, report):
    """A shallow or stale checkout must not masquerade as a complete release sweep."""
    report['remoteHeads'] = {}
    for owner in ('keepkey', 'BitHighlander'):
        url = f'https://github.com/{owner}/keepkey-vault.git'
        raw = subprocess.check_output(
            ['git', '-c', 'credential.helper=', 'ls-remote', '--heads', url],
            env={**os.environ, 'GIT_TERMINAL_PROMPT': '0'}, timeout=120)
        heads = {}
        for line in raw.decode().splitlines():
            oid, ref = line.split('\t')
            require(re.fullmatch('[0-9a-f]{40}', oid) and ref.startswith('refs/heads/'),
                    f'invalid remote head for {owner}')
            heads[ref] = oid
        missing = sorted(ref for ref, oid in heads.items() if oid not in trees)
        report['remoteHeads'][owner] = {'count': len(heads), 'sha256': sha256(raw), 'missing': missing}
        require(heads and not missing, f'refresh all {owner} heads per docs/npm-malware-audit.md')


def scan_branches(root, report, indicators, *, live=False, reviewed=()):
    """Read branch tip blobs directly. No checkout, Git filters or commit-date assumptions."""
    refs = git(root, 'for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads', 'refs/remotes')
    trees = defaultdict(list)
    for line in refs.decode().splitlines():
        commit, ref = line.split(' ', 1)
        trees[commit].append(ref)
    require(trees, 'no branch refs fetched')
    trees[report['commit']].append('HEAD')
    if live:
        verify_heads(trees, report)
    # Keep path classification even if a blob also occurs under a different
    # name. Scan an unchanged file once across all branches, retaining its SHA.
    seen = set()
    with subprocess.Popen(['git', '--no-replace-objects', '-C', str(root), 'cat-file', '--batch'],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE) as batch:
        for commit, branches in trees.items():
            for line in git(root, 'ls-tree', '-rz', commit).split(b'\0'):
                if not line:
                    continue
                meta, path = line.split(b'\t', 1)
                mode, kind, blob = meta.split()
                if kind != b'blob' or (blob, path) in seen or blob.decode() in reviewed:
                    continue
                seen.add((blob, path))
                name = path.decode()
                if not selected(name):
                    continue
                require(mode != b'120000', f'symlinked branch source: {name}')
                batch.stdin.write(blob + b'\n')
                batch.stdin.flush()
                oid, kind, size = batch.stdout.readline().split()
                require(oid == blob and kind == b'blob', 'missing Git blob')
                data = batch.stdout.read(int(size))
                require(batch.stdout.read(1) == b'\n', 'short Git blob')
                # Keep a path separator in front of root-level package.json too.
                inspect_file(f'{branches[0]}:/{name}', data, report['findings'], None, indicators, required=True)
                report['branchFiles'] += 1
        batch.stdin.close()
        require(batch.wait() == 0, 'git cat-file failed')
    report['branches'] = {'refs': len(refs.splitlines()), 'tipsIncludingHead': len(trees),
                          'refsSha256': sha256(refs)}


def scan_tree(root, tree, report, indicators, allowed=None):
    """Read nested packages and their JS. Do not descend directory links."""
    identities = set()
    count = 0

    def fail(error):
        raise error

    require(tree.is_dir() and not tree.is_symlink(), f'missing or linked tree: {tree.relative_to(root)}')
    for directory, dirs, files in os.walk(tree, onerror=fail):
        parent = Path(directory)
        for child in dirs.copy():
            link = parent / child
            if child in ('.bin', '.cache', '.vite', '.git'):
                dirs.remove(child)
            elif link.is_symlink():
                # Yarn Classic workspace links point into the audited submodule.
                target = link.resolve(strict=True)
                require(allowed is None and (target.is_relative_to(root / 'modules/hdwallet')
                        or target in (root / 'modules/device-protocol', root / 'modules/proto-tx-builder')),
                        f'unexpected package link: {link.relative_to(root)}')
        package = parent != tree and (parent.parent == tree or parent.parent.name == 'node_modules'
                    or (parent.parent.name.startswith('@') and
                        (parent.parent.parent == tree or parent.parent.parent.name == 'node_modules')))
        if parent.name.startswith('@'):
            package = False
        if package and 'package.json' not in files and (
                allowed is not None or parent.parent == tree or parent.parent.parent == tree):
            raise ValueError(f'missing package manifest: {parent.relative_to(root)}')
        for file in files:
            if not selected(f'{parent.name}/{file}'):
                continue
            path = parent / file
            relative = path.relative_to(root).as_posix()
            if path.is_symlink():
                require(allowed is None and path.resolve(strict=True).is_relative_to(root / 'modules'),
                        f'unexpected file link: {relative}')
            pkg = inspect_file(relative, path.read_bytes(), report['findings'], report['hooks'],
                               indicators, required=package)
            if file != 'package.json' or not package:
                continue
            if not (pkg.get('name') and pkg.get('version')) and '/test/fixtures/' in relative and allowed is None:
                continue
            key = package_id(pkg['name'], pkg['version'])
            if allowed is not None and key not in allowed:
                report['findings'].append([relative, 'outside Vault lock', key])
            identities.add(key)
            count += 1
    require(count, f'no packages in {tree.relative_to(root)}')
    report['trees'][tree.relative_to(root).as_posix()] = {'packages': count, 'unique': len(identities)}
    return identities


def compare_staged(tree, pins, report):
    """Every file that ships must be the file in the pinned archive. Runs before anything gets signed."""
    folders = defaultdict(list)
    for manifest in tree.rglob('package.json'):
        folder = manifest.parent
        parent = folder.parent.parent if folder.parent.name.startswith('@') else folder.parent
        if parent == tree or parent.name == 'node_modules':
            pkg = json.loads(manifest.read_bytes())
            folders[package_id(pkg['name'], pkg['version'])].append(folder)
    for place in [tree, *(folder / 'node_modules' for found in folders.values() for folder in found)]:
        # Node and Bun load node_modules/usb.js before the usb package.
        report['findings'] += [[path.relative_to(tree).as_posix(), 'file outside any package']
                               for path in [*place.glob('*'), *place.glob('@*/*')] if path.is_file()]

    def compare(key):
        data = request('registry.npmjs.org', tar_path(key), 128 << 20)
        require(hashlib.sha512(data).digest() == base64.b64decode(pins[key][7:]), f'archive integrity mismatch: {key}')
        with tarfile.open(fileobj=io.BytesIO(data), mode='r|gz') as archive:
            known = {member.name.split('/', 1)[-1]: sha256(archive.extractfile(member).read()) for member in archive if member.isfile()}
        return [[path.relative_to(tree).as_posix(), 'not the file in the pinned archive', key]
                for folder in folders[key] for path in sorted(folder.rglob('*'))
                if path.is_file() and path.relative_to(folder).parts[0] != 'node_modules'
                and known.get(path.relative_to(folder).as_posix()) != sha256(path.read_bytes())]
    keys = sorted(folders.keys() & pins.keys())
    with ThreadPoolExecutor(max_workers=8) as pool:
        for findings in pool.map(compare, keys):
            report['findings'] += findings
    report['stagedCompared'] = len(keys)


def request(host, path, limit, body=None, head=False):
    """Fixed public hosts only. No credentials, redirects, or repository npm configuration."""
    for attempt in range(3):
        connection = http.client.HTTPSConnection(host, timeout=45)
        try:
            connection.request('HEAD' if head else 'POST' if body else 'GET', path, body,
                               {'Content-Type': 'application/json', 'User-Agent': 'Vault-npm-audit'})
            response = connection.getresponse()
            if response.status in (408, 429) or response.status >= 500:
                raise OSError(f'{host} HTTP {response.status}')
            require(response.status == 200, f'{host} HTTP {response.status}')
            if head:
                return response.getheader('last-modified')
            data = response.read(limit + 1)
            require(0 < len(data) <= limit, f'{host} empty or oversized response')
            if response.length:
                raise OSError(f'{host} download was cut off')
            return data
        except (OSError, http.client.HTTPException):
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)
        finally:
            connection.close()


def query_osv(identities, report, ecosystem='npm', control=OSV_CONTROL, control_id=OSV_CONTROL_ID):
    """OSV returns results in request order. Ordinary advisories stay separate from MAL IDs."""
    pending = [(key, None) for key in sorted(set(identities) | {control})]
    seen = set()
    while pending:
        batch, pending = pending[:250], pending[250:]
        queries = []
        for key, token in batch:
            name, version = key.rsplit('@', 1)
            query = {'package': {'ecosystem': ecosystem, 'name': name}, 'version': version}
            if token:
                query['page_token'] = token
            queries.append(query)
        raw = request('api.osv.dev', '/v1/querybatch', 16 << 20, json.dumps({'queries': queries}).encode())
        results = json.loads(raw, object_pairs_hook=strict_object)['results']
        require(isinstance(results, list) and len(results) == len(batch), 'incomplete OSV response')
        for (key, _), result in zip(batch, results):
            require(isinstance(result, dict) and set(result) <= {'vulns', 'next_page_token'}
                    and isinstance(result.get('vulns', []), list), 'invalid OSV result')
            for item in result.get('vulns', []):
                identifier = item['id']
                require(isinstance(identifier, str) and identifier, 'invalid OSV identifier')
                if key == control and identifier == control_id:
                    report['osvControl'] = identifier
                if key not in identities:
                    continue
                if identifier.startswith('MAL-'):
                    report['findings'].append([key, 'OSV malware', identifier])
                else:
                    report['otherAdvisories'].setdefault(key, []).append(identifier)
            token = result.get('next_page_token', '')
            require(isinstance(token, str), 'invalid OSV page token')
            if token:
                require((key, token) not in seen, 'OSV pagination error')
                seen.add((key, token))
                pending.append((key, token))
            elif key in identities:
                report['osvChecked'] += 1
    require(report.get('osvControl') == control_id, 'OSV malware positive control missing')
    require(report['osvChecked'] == len(identities), 'incomplete OSV coverage')


def block_embedded_malware(report):
    """xrpl 4.2.1 stole wallet keys and has no MAL ID. Its advisory is marked CWE-506, embedded malicious code."""
    ids = sorted({i for found in report['otherAdvisories'].values() for i in found})
    with ThreadPoolExecutor(max_workers=8) as pool:
        records = pool.map(lambda i: json.loads(request('api.osv.dev', '/v1/vulns/' + i, 16 << 20)), ids)
        malware = {i for i, record in zip(ids, records)
                   if 'CWE-506' in (record.get('database_specific', {}).get('cwe_ids') or [])}
    for key, found in report['otherAdvisories'].items():
        report['findings'].extend([key, 'OSV malware', i] for i in found if i in malware)


def inspect_archive(key, integrity, data, indicators):
    require(hashlib.sha512(data).digest() == base64.b64decode(integrity[7:], validate=True),
            f'archive integrity mismatch: {key}')
    findings, hooks = [], []
    manifest = None
    size = 0
    # Never extract paths, follow links, import code or invoke a package manager.
    raw = gzip.GzipFile(fileobj=io.BytesIO(data)).read((512 << 20) + 1)
    require(len(raw) <= 512 << 20, f'archive too large: {key}')
    names = {}
    with tarfile.open(fileobj=io.BytesIO(raw), mode='r:') as archive:
        for number, member in enumerate(archive):
            size += member.size
            require(size <= 512 << 20 and number < 100000, f'archive too large: {key}')
            parts = [p for p in member.name.split('/') if p != '.']
            require(not any(p in ('', '..') or '\\' in p for p in parts)
                    and (member.isfile() or member.isdir()), f'unsafe archive path or link: {key}')
            if member.isdir():
                continue
            require(len(parts) >= 2, f'archive file without a package prefix: {key}')
            path = '/'.join(parts[1:])
            require(names.setdefault(path.lower(), path) == path, f'names differ only in case: {key}/{path}')
            if not selected(path):
                continue
            require(member.isfile() and member.size <= 64 << 20, f'unsupported archive member: {key}/{path}')
            data = archive.extractfile(member).read()
            pkg = inspect_file(f'{key}/{path}', data, findings, hooks, indicators, required=path == 'package.json')
            if path == 'package.json':
                require(manifest is None and package_id(pkg['name'], pkg['version']) == key,
                        f'archive identity mismatch: {key}')
                manifest = pkg
        require(not archive.pax_headers and not raw[archive.offset:].strip(b'\0'), f'ambiguous archive: {key}')
    require(manifest is not None, f'no package.json in {key}')
    return findings, hooks


def check_age(pins, report, urgent=()):
    """The malware database learns of a hijacked version only hours or days later. So nobody installs one in its first week."""
    week_ago = datetime.now(timezone.utc) - timedelta(days=7)

    def too_young(key):
        try:
            if parsedate_to_datetime(request('registry.npmjs.org', tar_path(key), 0, head=True)) <= week_ago:
                return None
            # npm also renews the date of old files. The package's own page has the real one.
            name, version = key.rsplit('@', 1)
            published = json.loads(request('registry.npmjs.org', '/' + name.replace('/', '%2F'), 128 << 20))['time'][version]
            if datetime.fromisoformat(published.replace('Z', '+00:00')) > week_ago:
                return [key, 'published less than 7 days ago', published]
        except Exception as error:
            raise ValueError(f'failed to read the age of {key}: {error}') from error

    with ThreadPoolExecutor(max_workers=32) as pool:
        report['findings'] += filter(None, pool.map(too_young, sorted(pins.keys() - set(urgent))))


def scan_archives(pins, report, indicators):
    def scan(key):
        try:
            return inspect_archive(key, pins[key], request('registry.npmjs.org', tar_path(key), 128 << 20), indicators)
        except Exception as error:
            raise ValueError(f'failed to audit {key}: {error}') from error

    with ThreadPoolExecutor(max_workers=8) as pool:
        # The first error cancels the queued downloads.
        for findings, hooks in pool.map(scan, sorted(pins)):
            report['findings'].extend(findings)
            report['hooks'].extend(hooks)
            report['archivesChecked'] += 1
            if report['archivesChecked'] % 250 == 0:
                print(f"Checked {report['archivesChecked']}/{len(pins)} npm archives", flush=True)
    require(report['archivesChecked'] == len(pins), 'incomplete archive coverage')


def read_reviewed(root):
    """First word per line: a name@version somebody looked at, or the Git ID of a file a rule wrongly matched."""
    lines = source_bytes(root, root / 'scripts/npm-reviewed.txt').decode().splitlines()
    return {key: note for key, _, note in (line.partition(' ') for line in lines) if key and not key.startswith('#')}


def audit(root, options, report):
    report['commit'] = git(root, 'rev-parse', 'HEAD').decode().strip()
    if not options.offline:
        require(os.environ.get('NODE_TLS_REJECT_UNAUTHORIZED') != '0'
                and os.environ.get('npm_config_strict_ssl', '').lower() != 'false'
                and os.environ.get('NPM_CONFIG_STRICT_SSL', '').lower() != 'false',
                'restore TLS verification before installing packages')
    indicator_data = source_bytes(root, root / 'scripts/npm-malware-indicators.txt')
    indicators = {line for line in indicator_data.decode().splitlines()
                  if line and not line.startswith('#')}
    require(len(indicators) >= 100, 'missing agent-security npm indicators')
    report['indicatorCount'] = len(indicators)
    report['indicatorSha256'] = sha256(indicator_data)
    require(OSV_CONTROL in indicators, 'missing static malware positive control')
    pins, local, vault = read_locks(root, report)
    report['locked'] = sorted(pins)
    report['bootstrap'] = sorted(BOOTSTRAP)
    pins.update(BOOTSTRAP)
    reviewed = read_reviewed(root)
    report['findings'] += [[key, 'new package, not in scripts/npm-reviewed.txt'] for key in sorted(pins.keys() - reviewed)]
    report['uncommitted'] = git(root, 'status', '--porcelain').decode().splitlines()
    scan_sources(root, report, indicators)
    if options.branches:
        scan_branches(root, report, indicators, live=not options.offline, reviewed=reviewed)
    observed = set()
    if options.installed:
        for directory in dict.fromkeys((root / lock).parent for lock in LOCKS):
            tree = directory / 'node_modules'
            if tree.exists() or directory == root / VAULT:
                observed.update(scan_tree(root, tree, report, indicators))
        for pattern in ('packages/*/node_modules', 'examples/*/node_modules', 'integration/node_modules'):
            for tree in sorted((root / 'modules/hdwallet').glob(pattern)):
                if any(tree.glob('*/package.json')) or any(tree.glob('@*/*/package.json')):
                    observed.update(scan_tree(root, tree, report, indicators))
    if options.staged:
        tree = root / VAULT / '_build/_ext_modules'
        observed.update(scan_tree(root, tree, report, indicators, vault))
        if not options.offline:
            compare_staged(tree, pins, report)
    if options.bundle:
        tree = Path(options.bundle).absolute()
        require(tree.name == 'node_modules', 'expected a bundled node_modules directory')
        observed.update(scan_tree(tree.parent, tree, report, indicators, vault))
        for path in [tree.parent / 'bun/index.js', *sorted((tree.parent / 'views').rglob('*'))]:
            if selected(path.name) and not path.is_dir():
                inspect_file(path.relative_to(tree.parent).as_posix(), path.read_bytes(), report['findings'], None, indicators)
    report['additionalInstalled'] = sorted(observed - local - pins.keys())
    identities = set(pins) | (observed - local)
    for key in sorted(identities):
        if key in indicators or key.rsplit('@', 1)[0] in indicators:
            report['findings'].append([key, 'agent-security npm indicator'])
    if not options.offline:
        print(f'Checking {len(identities)} exact npm versions with OSV', flush=True)
        query_osv(identities, report)
        block_embedded_malware(report)
        lock = source_bytes(root, root / VAULT / 'zcash-cli/Cargo.lock').decode().replace('\r\n', '\n')
        crates = {f'{name}@{version}' for name, version in
                  re.findall(r'^name = "(.+)"\nversion = "(.+)"\nsource = "registry', lock, re.M)}
        require(len(crates) == lock.count('\nsource = ') and len(crates) > 100, 'unexpected Rust lock entries')
        report['rust'] = {'crates': sorted(crates), 'osvChecked': 0, 'findings': [], 'otherAdvisories': {}}
        query_osv(crates, report['rust'], 'crates.io', 'rustdecimal@1.23.1', 'MAL-2022-1')
        block_embedded_malware(report['rust'])
        report['findings'] += report['rust']['findings']
        if not (options.installed or options.staged or options.bundle):
            check_age(pins, report, {key for key in reviewed if reviewed[key].startswith('urgent:')})
        if options.archives and not report['findings']:
            print(f'Checking {len(pins)} pinned npm archives', flush=True)
            scan_archives(pins, report, indicators)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--branches', action='store_true', help='check all fetched Vault branch tips')
    parser.add_argument('--installed', action='store_true', help='require installed Vault packages and inspect build dependencies')
    parser.add_argument('--staged', action='store_true', help='require and inspect the collected runtime packages')
    parser.add_argument('--bundle', metavar='DIR', help='also inspect a packaged app node_modules directory')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--archives', action='store_true', help='also fetch and inspect all pinned registry tarballs')
    mode.add_argument('--offline', action='store_true', help='diagnostic only, no live OSV check')
    parser.add_argument('--report', default='source', choices=('source', 'branches', 'installed', 'staged', 'release',
                                                              'bundle', 'bundle-arm64', 'bundle-x86_64'))
    options = parser.parse_args()
    result = {'date': datetime.now(timezone.utc).isoformat(), 'options': {**vars(options), 'bundle': bool(options.bundle)},
              'pins': {}, 'locks': {}, 'trees': {}, 'sourceFiles': {}, 'sourceSha256': {}, 'branchFiles': 0,
              'osvChecked': 0, 'archivesChecked': 0, 'hooks': [], 'findings': [], 'otherAdvisories': {}}
    directory = ROOT / 'artifacts/npm-audit'
    output = directory / (options.report + ('-offline' if options.offline else '') + '.json')
    output.unlink(missing_ok=True)
    try:
        # A quick check must never overwrite a full audit with a weaker PASS.
        if options.report == 'release':
            require(options.branches and options.archives, 'release report requires --branches --archives')
        elif options.report.startswith('bundle'):
            require(options.bundle, 'bundle report requires --bundle')
        elif options.report != 'source':
            require(getattr(options, options.report), f'{options.report} report requires --{options.report}')
        audit(ROOT, options, result)
        if options.report == 'release' and not result['findings']:
            count = len(set(result['locked']) | set(result['bootstrap']))
            require(count and result['archivesChecked'] == count and result['osvChecked'] >= count
                    and result.get('osvControl') == OSV_CONTROL_ID, 'incomplete release package coverage')
            require(result['branchFiles'] and set(result['remoteHeads']) == {'keepkey', 'BitHighlander'},
                    'incomplete release branch coverage')
        status = 'BLOCKED' if result['findings'] else 'OFFLINE' if options.offline else 'PASS'
    except Exception as error:
        status = 'INCOMPLETE'
        result['error'] = str(error)
        print(f'npm audit could not complete: {str(error)!r}', file=sys.stderr)
    result['status'] = status
    require(directory.resolve() == directory, 'symlinked audit output')
    directory.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile('w', dir=directory, delete=False) as stream:
        json.dump(result, stream, indent=2, sort_keys=True)
        stream.write('\n')
    os.replace(stream.name, output)
    for finding in result['findings'][:50]:
        print('BLOCK ' + json.dumps(finding), file=sys.stderr)
    print(f"npm malware audit {status} | {len(result.get('locked', []))} locked | "
          f"{result['osvChecked']} OSV | {result['archivesChecked']} archives | "
          f"{len(result['findings'])} findings | {output.relative_to(ROOT)}")
    if options.offline:
        print('Offline diagnostics cannot approve a release.')
    return {'INCOMPLETE': 2, 'BLOCKED': 1}.get(status, 0)


if __name__ == '__main__':
    sys.exit(main())
