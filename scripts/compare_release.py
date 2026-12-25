#!/usr/bin/env python3
"""Compare two builds of KeepKey Desktop for macOS, file by file.

Usage: python3 -I -S scripts/compare_release.py OLD NEW [--same-code] [--report FILE]
OLD and NEW are .app folders or stable-macos-*.app.tar.zst archives. Signatures never count.

Without --same-code it lists what changed, for example since the last published app. It does
not judge: every line needs a reason from the release's own changes, CHECK lines first.
With --same-code it compares builds of one commit from two machines. Only the programs may
differ (other processor) and the few files in PER_BUILD. Anything else exits 1.
"""
import argparse, collections, hashlib, json, os, re, shutil, struct, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

MACHO = {b'\xcf\xfa\xed\xfe', b'\xce\xfa\xed\xfe', b'\xca\xfe\xba\xbe', b'\xbe\xba\xfe\xca'}
SIGNATURE = re.compile(r'(^|/)_CodeSignature/(CodeResources|CodeDirectory|CodeRequirements(-1)?|CodeSignature)$|(^|/)CodeResources$')
# They hold hashes of this one build, or exist only where the build is signed.
PER_BUILD = {'Contents/Resources/version.json', 'Contents/Resources/app/monero-tools/monero-tools.json',
             'Contents/Resources/app/zcash-cli', 'Contents/Resources/app/zcash-cli.nu7.json',
             'Contents/Resources/app/emulator/nu7-emulator-receipt.json',
             'Contents/Resources/app/monero-device/core-verifier-receipt.json'}
BUILD_DIR = re.compile(r'/(?:Users|home|Volumes|private)/[^\s"\'`:]*?/(?=modules/|projects/keepkey-vault/)')  # where it was built


def run(*args):
    return subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=False).stdout


def files(root):
    found = {}
    for parent, dirs, names in os.walk(root):
        for name in names + [d for d in dirs if os.path.islink(os.path.join(parent, d))]:
            path = os.path.join(parent, name)
            found[os.path.relpath(path, root)] = path
    if 'Contents/Info.plist' not in found:
        sys.exit(f'not a macOS app: {root}')
    return found


def unpack(source, work):
    if not source.endswith('.tar.zst'):
        return source
    with subprocess.Popen(['zstd', '-dcq', source], stdout=subprocess.PIPE) as stream:
        subprocess.run(['tar', 'xf', '-', '-C', work], stdin=stream.stdout, check=True)
    if stream.returncode or len(os.listdir(work)) != 1:
        sys.exit(f'cannot unpack {source}')
    return os.path.join(work, os.listdir(work)[0])


def program(path):
    """({architecture: SHA-256}, the same without debug records) of a Mach-O file. The signature never counts."""
    whole, runnable = {}, {}
    with tempfile.TemporaryDirectory() as work:
        for arch in run('lipo', '-archs', path).decode().split():
            thin = os.path.join(work, arch)
            run('lipo', path, '-thin', arch, '-output', thin)
            if not os.path.exists(thin):
                shutil.copyfile(path, thin)  # already a single architecture
            run('codesign', '--remove-signature', thin)
            data = bytearray(Path(thin).read_bytes())
            symbols = [0, 0]
            if data[:4] == b'\xcf\xfa\xed\xfe':
                commands, at = {}, 32
                for _ in range(struct.unpack_from('<I', data, 16)[0]):
                    kind, size = struct.unpack_from('<2I', data, at)
                    commands[bytes(data[at + 8:at + 24]).rstrip(b'\0') if kind == 0x19 else kind] = at
                    at += size
                link = commands[b'__LINKEDIT']
                data[link + 32:link + 40] = bytes(8)  # memory size, the only trace a signature leaves
                symbols = [commands.get(0x2), commands.get(0x1b)]
            whole[arch] = hashlib.sha256(data).hexdigest()
            if all(symbols):
                table, uuid = symbols
                offset, count, names, length = struct.unpack_from('<4I', data, table + 8)
                data[uuid + 8:uuid + 24] = bytes(16)
                data[table + 20:table + 24] = bytes(4)  # both sizes depend on the length of the names
                data[link + 48:link + 56] = bytes(8)
                for start, size in sorted([(offset, 16 * count), (names, length)], reverse=True):
                    del data[start:start + size]
            runnable[arch] = hashlib.sha256(data).hexdigest()
    return whole, runnable


def compare(name, old, new):
    """None when equal, otherwise (is it a program?, explanation)."""
    if os.path.islink(old) or os.path.islink(new):
        same = os.path.islink(old) and os.path.islink(new) and os.readlink(old) == os.readlink(new)
        return None if same else (True, 'link changed')
    a, b = Path(old).read_bytes(), Path(new).read_bytes()
    if a == b:
        return None
    if a[:4] in MACHO and b[:4] in MACHO:
        x, y = program(old), program(new)
        if x[0] and x[0] == y[0]:
            return None
        if x[1] and x[1] == y[1]:
            return False, 'program, only debug records differ (build time, folder, symbol names)'
        return True, 'PROGRAM CHANGED'
    if b'\0' in a[:8192] or b'\0' in b[:8192]:
        return True, f'BINARY CHANGED ({len(a)} -> {len(b)} bytes)'
    x, y = (BUILD_DIR.sub('<build>/', t.decode('utf-8', 'replace')).splitlines() for t in (a, b))
    if x == y:
        return False, 'text, only the build folder differs'
    gone, added = (sorted((collections.Counter(p) - collections.Counter(q)).elements()) for p, q in ((x, y), (y, x)))
    return not (gone or added), {'removed lines': gone, 'added lines': added} if gone or added else 'LINES REORDERED'


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('old')
    parser.add_argument('new')
    parser.add_argument('--same-code', action='store_true', help='fail unless both hold the same code')
    parser.add_argument('--report', help='write every changed line to this JSON file')
    options = parser.parse_args()
    with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
        return report(files(unpack(options.old, a)), files(unpack(options.new, b)), options)


def report(old, new, options):
    signature = {n for n in set(old) | set(new) if SIGNATURE.search(n)}
    both = sorted((set(old) & set(new)) - signature)
    with ThreadPoolExecutor(4) as pool:
        results = dict(zip(both, pool.map(lambda n: compare(n, old[n], new[n]), both)))
    changed = {n: r for n, r in results.items() if r}
    removed, added = sorted(set(old) - set(new) - signature), sorted(set(new) - set(old) - signature)
    programs = [n for n, (_, what) in changed.items() if options.same_code and what == 'PROGRAM CHANGED']
    for name, (serious, what) in changed.items():
        if isinstance(what, dict):
            what = f"text: {len(what['removed lines'])} lines gone, {len(what['added lines'])} new"
        if name not in programs:
            print(f"{'CHECK  ' if serious else 'changed'} {name}  [{what}]")
    for name in removed:
        print('REMOVED', name)
    for name in added:
        print('ADDED  ', name)
    print(f'{len(both)} files compared | {len(both) - len(changed)} identical | {len(changed)} changed | '
          f'{len(removed)} removed | {len(added)} added | {len(signature)} signature files not compared')
    if options.report:
        with open(options.report, 'w') as stream:
            json.dump({'changed': {n: w for n, (_, w) in changed.items()}, 'removed': removed, 'added': added}, stream, indent=1)
    if options.same_code:
        same = {n for n, (_, what) in changed.items() if what == 'text, only the build folder differs'}
        different = sorted((set(changed) | set(removed) | set(added)) - PER_BUILD - same - set(programs))
        print(f'{len(programs)} programs differ, as they do between processors. Look at them if both apps are for the same one.')
        print('DIFFERENT CODE: ' + ', '.join(different) if different else 'Both builds hold the same code.')
        return 1 if different else 0
    return 0


if __name__ == '__main__':
    sys.exit(main())
