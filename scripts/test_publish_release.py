#!/usr/bin/env python3
"""publish-release.sh against a fake `gh`. Nothing here reaches GitHub."""
import hashlib, json, os, pathlib, shutil, subprocess, tempfile, unittest

SCRIPT = pathlib.Path(__file__).with_name('publish-release.sh')
GH = '''#!/bin/sh
echo "$*" >> "$LOG"
case "$1 $2" in
  "run list") cat "$RUN" ;;
  "api "*) cat "$ASSETS" ;;
esac
'''


@unittest.skipUnless(shutil.which('jq') and os.name == 'posix', 'needs jq')
class Publish(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = root = pathlib.Path(directory.name)
        for folder in 'bin', 'repo/scripts', 'files':
            (root / folder).mkdir(parents=True)
        # The real gh applies --jq itself; the fake one hands the filter to jq.
        (root / 'bin/gh').write_text(GH.replace('cat "$', 'jq -r "$(for a; do [ "$p" = --jq ] && echo "$a"; p=$a; done)" "$'))
        (root / 'bin/gh').chmod(0o755)
        (root / 'repo/scripts/release-sums.sh').write_text('exit ${SUMS:-0}\n')
        (root / 'repo/scripts/release-sums.sh').chmod(0o755)
        self.git('init', '-q')
        self.git('add', '.')
        self.git('commit', '-qm', 'release')
        self.git('tag', 'v1.0.0')
        self.commit = self.git('rev-parse', 'HEAD')
        self.run_time = [{'createdAt': '2026-12-25T18:00:00Z', 'updatedAt': '2026-12-25T19:10:00Z'}]
        self.assets = {}
        for name in ('KeepKey-Vault-1.0.0-arm64.dmg', 'KeepKey-Vault-1.0.0-x86_64.dmg', 'KeepKey-Vault-1.0.0-win-x64-setup.exe',
                     'stable-macos-arm64-keepkey-vault.app.tar.zst', 'KeepKey-Vault-x86_64.AppImage', 'SHA256SUMS.txt'):
            (root / 'files' / name).write_text(name)
            self.assets[name] = {'name': name, 'digest': 'sha256:' + hashlib.sha256(name.encode()).hexdigest(),
                                 'created_at': '2026-12-25T19:08:00Z', 'updated_at': '2026-12-25T19:08:22Z'}

    def git(self, *args):
        return subprocess.check_output(['git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c',
                                        'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'core.hooksPath=/dev/null',
                                        *args], cwd=self.root / 'repo', text=True).strip()

    def publish(self, draft=True, target=None, **env):
        root = self.root
        (root / 'run.json').write_text(json.dumps(self.run_time))
        (root / 'assets.json').write_text(json.dumps([{'tag_name': 'v1.0.0', 'draft': draft, 'target_commitish': target or self.commit,
                                                       'assets': list(self.assets.values())}]))
        (root / 'log').write_text('')
        run = subprocess.run(['bash', str(SCRIPT), '1.0.0', 'o/r', str(root / 'files')], cwd=root / 'repo', text=True, capture_output=True,
                             env={'PATH': f"{root / 'bin'}:{os.environ['PATH']}", 'LOG': str(root / 'log'), 'RUN': str(root / 'run.json'),
                                  'ASSETS': str(root / 'assets.json'), **env})
        published = [line for line in (root / 'log').read_text().splitlines() if line.startswith('release')]
        self.assertEqual(bool(published), run.returncode == 0 and 'DRY_RUN' not in env, run.stdout + run.stderr)
        return run.stdout.strip().splitlines()[-1] if run.stdout else run.stderr, published

    def test_publishes_as_prerelease_only(self):
        message, published = self.publish()
        self.assertIn('6 files checked', message)
        self.assertEqual(published, ['release edit v1.0.0 --repo o/r --draft=false --prerelease'])
        self.assertEqual(self.publish(DRY_RUN='1')[1], [])

    def test_waits_for_windows_unless_told_not_to(self):
        del self.assets['KeepKey-Vault-1.0.0-win-x64-setup.exe']
        self.assertIn('win-x64-setup.exe is missing', self.publish()[0])
        self.assertIn('5 files checked', self.publish(WITHOUT_WINDOWS='1')[0])

    def test_stops(self):
        good = json.dumps(self.assets)
        linux, dmg = 'KeepKey-Vault-x86_64.AppImage', 'KeepKey-Vault-1.0.0-arm64.dmg'

        def stops(reason, **options):
            self.assertIn(reason, self.publish(**options)[0])
            self.assets = json.loads(good)
        self.assets[dmg]['digest'] = 'sha256:' + '0' * 64
        stops('not the file signed on this Mac')
        self.assets[linux]['updated_at'] = '2026-12-25T21:00:00Z'
        stops('uploaded outside the build run')
        self.assets[linux]['created_at'] = '2026-12-24T21:00:00Z'
        stops('uploaded outside the build run')
        del self.assets[dmg]
        stops('arm64.dmg is missing')
        self.assets['extra.zip'] = {**self.assets[linux], 'name': 'extra.zip'}
        stops('unexpected file extra.zip')
        stops('no draft', draft=False)
        stops('no draft', target='0' * 40)
        stops('release-sums', SUMS='1')
        run_time, self.run_time = self.run_time, []
        stops('no successful build')
        self.run_time = run_time
        (self.root / 'repo/new').write_text('')
        stops('local changes')
        self.git('add', '.')
        self.git('commit', '-qm', 'later')
        stops('not the commit checked out')


if __name__ == '__main__':
    unittest.main()
