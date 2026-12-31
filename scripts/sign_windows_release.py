#!/usr/bin/env python3
"""Sign GitHub's Windows build and put the installer on the draft release. On the PC with the signing token:

    git clone --depth 1 --branch vX.Y.Z https://github.com/keepkey/keepkey-vault.git C:\\kk-X.Y.Z
    cd C:\\kk-X.Y.Z
    python -I scripts\\sign_windows_release.py

GitHub built and tested the app from this commit. This downloads that build, signs it, packs the installer,
uploads it and checks what GitHub received.
After an interruption run the same command again: it goes on with what is finished.
Every line gets its UTC time, here and in release-windows\\<commit>\\log.txt.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import time
import zipfile

ROOT = Path(__file__).resolve().parent.parent
REPO = os.environ.get('GITHUB_REPOSITORY', 'keepkey/keepkey-vault')  # GitHub sets it in its own runs
ARTIFACT = 'ci-windows-app'
STAGE = Path('C:/tmp/kk')  # build-windows-production.ps1 -FromStage signs and packs what is here
LOG = None


def say(line, show=True):
    line = f'{datetime.now(timezone.utc):%H:%M:%S}Z {line}'
    LOG.write(line + '\n')
    LOG.flush()
    if show:
        print(line, flush=True)


def check(condition, problem):
    if not condition:
        say('STOP: ' + problem)
        sys.exit(1)


def output(*command):
    return subprocess.run(command, cwd=ROOT, check=True, stdout=subprocess.PIPE, encoding='utf-8').stdout.strip()


def fetch(path, file):
    with open(file, 'wb') as stream:
        subprocess.run(['gh', 'api', path], check=True, stdout=stream)


def run(*command):
    # PowerShell 7 hands down its module paths. With them, Windows PowerShell can't open the certificate store.
    environment = {name: value for name, value in os.environ.items() if name.upper() != 'PSMODULEPATH'}
    with subprocess.Popen(command, cwd=ROOT, env=environment,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors='replace') as process:
        for line in process.stdout:
            # Inno Setup names each of the 15,000 files it packs. The log keeps them: they show where time went.
            say(line.rstrip(), show='Compressing:' not in line)
    check(process.returncode == 0, f'{command[0]} ended with exit code {process.returncode}')


def sha256(file):
    return 'sha256:' + hashlib.sha256(file.read_bytes()).hexdigest()


def api(path):
    return json.loads(output('gh', 'api', f'repos/{REPO}/{path}'))


def check_tag(tag, commit):
    """The owner approves a release by signing its tag."""
    ref = api(f'git/ref/tags/{tag}')['object']
    check(ref['type'] == 'tag', f'{tag} is not a signed tag')
    signed = api(f'git/tags/{ref["sha"]}')
    check(signed['object']['sha'] == commit, f'{tag} on GitHub is not the commit checked out here')
    check(signed['verification']['verified'], f'GitHub cannot verify the signature of {tag}')


def draft(tag, commit):
    """Name and SHA-256 of every file on the draft."""
    releases = [json.loads(line) for line in output(
        'gh', 'api', '--paginate', f'repos/{REPO}/releases', '--jq', f'.[] | select(.tag_name == "{tag}")').splitlines()]
    check(len(releases) == 1, f'GitHub has {len(releases)} releases for {tag}, not one draft')
    check(releases[0]['draft'], f'{tag} is public already. Ask the owner before anything gets uploaded')
    check(releases[0]['target_commitish'] == commit, f'the draft {tag} belongs to another commit')
    return {asset['name']: asset['digest'] for asset in releases[0]['assets']}


def finished_build(commit, version):
    runs = json.loads(output('gh', 'run', 'list', '--repo', REPO, '--workflow', 'build.yml', '--commit', commit,
                             '--branch', f'release/{version}', '--event', 'push', '--status', 'success', '--json', 'databaseId'))
    check(runs, 'GitHub has no green build of this commit')
    check(len(runs) == 1, 'more than one successful build matches this release. Check the run with the owner')
    return runs[0]['databaseId']


def download(build, folder):
    found = [item for item in api(f'actions/runs/{build}/artifacts?name={ARTIFACT}')['artifacts'] if not item['expired']]
    check(found, f'GitHub no longer keeps the app of build {build}. Never rerun that build: it would replace the signed Mac '
                 'files on the draft. Build on this PC instead, see docs/WINDOWS-BUILD-AND-SIGN.md')
    newest, file = max(found, key=lambda item: item['id']), folder / f'{ARTIFACT}.zip'
    if not file.exists() or sha256(file) != newest['digest']:
        say(f"Downloading GitHub's build {build}, {newest['size_in_bytes'] >> 20} MB")
        fetch(f'repos/{REPO}/actions/artifacts/{newest["id"]}/zip', file)
        check(sha256(file) == newest['digest'], 'the download is not the file GitHub recorded. Run this again')
    return file


def unpack(file):
    """Always fresh: a half-signed app can't be signed again."""
    shutil.rmtree(STAGE, ignore_errors=True)
    check(not STAGE.exists(), f'cannot empty {STAGE}: close every program that uses it')
    with zipfile.ZipFile(file) as archive, ThreadPoolExecutor(16) as pool:
        names = archive.namelist()
        say(f'Unpacking {len(names)} files to {STAGE}')
        # Here, because older zipfile versions fail when two threads create one folder.
        for parent in {(STAGE / name).parent for name in names}:
            parent.mkdir(parents=True, exist_ok=True)

        def extract(part):  # every thread opens the file itself: before Python 3.10 they disturb each other
            with zipfile.ZipFile(file) as own:
                for name in part:
                    own.extract(name, STAGE)

        # Defender checks every new file. One after the other, that takes about half an hour.
        list(pool.map(extract, (names[i::16] for i in range(16))))
    count = sum(len(files) for _, _, files in os.walk(STAGE))
    check(count == len(names), f'only {count} of {len(names)} files are in {STAGE}: did Defender remove one?')


def main():
    global LOG
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--rehearse', metavar='RUN', help="GitHub's own test of this script: sign the build of that run, upload nothing")
    build = parser.parse_args().rehearse
    rehearsal = build is not None
    commit = output('git', 'rev-parse', 'HEAD')
    version = json.loads((ROOT / 'projects/keepkey-vault/package.json').read_text(encoding='utf-8'))['version']
    # A rehearsal's installer must never count as signed in a real run.
    tag, folder = f'v{version}', ROOT / 'release-windows' / (commit + '-rehearsal' * rehearsal)
    installer = folder / 'signed' / f'KeepKey-Vault-{version}-win-x64-setup.exe'
    sums = installer.with_name('SHA256SUMS-windows.txt')

    def signed():
        # build-windows-production.ps1 writes the checksums last, after it checked the signature.
        if installer.exists() and sums.exists():
            digest = sha256(installer)
            if sums.read_text(encoding='utf-8-sig').split() == [digest.split(':')[1], installer.name]:
                return digest

    folder.mkdir(parents=True, exist_ok=True)
    with open(folder / 'log.txt', 'a', encoding='utf-8') as LOG:
        try:
            say(f"{datetime.now(timezone.utc):%Y-%m-%d} {tag} {commit}{' REHEARSAL' if rehearsal else ''}")
            changes = output('git', 'status', '--porcelain', '--untracked-files=no', '--ignore-submodules')
            check(not changes, f'this checkout has local changes: {changes}')
            if not rehearsal:
                check_tag(tag, commit)
                check(draft(tag, commit).get(installer.name) in (None, signed()),
                      f'the draft {tag} holds another {installer.name}. Ask the owner before replacing it')
                build = finished_build(commit, version)
            if not signed():
                unpack(download(build, folder))
                say('Checking and signing. Type the PIN when the token asks for it')
                run('powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'scripts/build-windows-production.ps1',
                    '-FromStage', '-OutputDir', os.path.join('release-windows', folder.name, 'signed'))
                check(signed(), 'the installer does not match its checksum file')
            # Check again on resume. A saved EXE and a matching text file alone do not prove who signed it.
            digest = signed().split(':')[1]
            run('powershell', '-NoProfile', '-NonInteractive', '-File', 'scripts/verify-windows-installer.ps1',
                '-Installer', str(installer), '-Sha256', digest)
            say(f'Signed: {installer.name} sha256:{digest}')
            if rehearsal:
                return say('DONE: the rehearsal passed, nothing was uploaded')
            # It may have become public while this PC was packing.
            if installer.name not in draft(tag, commit):
                run('gh', 'release', 'upload', tag, str(installer), '--repo', REPO)
            for _ in range(12):
                received = draft(tag, commit).get(installer.name)
                if received:
                    break
                time.sleep(5)  # GitHub hashes a new file first
            check(received == signed() == 'sha256:' + digest,
                  f'the draft holds another or an unfinished {installer.name}. Stop and compare with the release owner')
            (folder / f'{ARTIFACT}.zip').unlink(missing_ok=True)
            say(f'DONE: the installer is on the draft {tag}. Send the Mac operator WINDOWS_SHA256={digest}')
        except (OSError, subprocess.CalledProcessError, zipfile.BadZipFile) as error:
            check(False, str(error))


if __name__ == '__main__':
    sys.stdout.reconfigure(errors='replace')
    lock = socket.socket()
    try:
        lock.bind(('127.0.0.1', 47190))  # held until this program ends
    except OSError as error:
        sys.exit(f'STOP: this command still runs on this PC, and both would use {STAGE} ({error})')
    main()
