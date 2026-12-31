#!/usr/bin/env python3
"""sign_windows_release.py with a made-up GitHub and a made-up signing tool. Nothing here leaves this computer."""
import contextlib, hashlib, importlib.util, io, json, pathlib, sys, tempfile, unittest, zipfile
from unittest.mock import patch

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('signer', pathlib.Path(__file__).with_name('sign_windows_release.py'))
signer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(signer)
COMMIT, NAME = 'c' * 40, 'KeepKey-Vault-1.0.0-win-x64-setup.exe'
APP = {'KeepKeyVault.exe': 'MZ', 'Resources/app/node_modules/a/.hidden': '', 'Resources/app/node_modules/a/b/c.js': 'x()'}


def digest(data):
    return 'sha256:' + hashlib.sha256(data).hexdigest()


class Sign(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = pathlib.Path(directory.name).resolve()
        (self.root / 'projects/keepkey-vault').mkdir(parents=True)
        (self.root / 'projects/keepkey-vault/package.json').write_text('{"version": "1.0.0"}')
        self.stage, self.signed = self.root / 'stage', self.root / 'release-windows' / COMMIT / 'signed'
        archive = io.BytesIO()
        with zipfile.ZipFile(archive, 'w') as file:
            for name, text in APP.items():
                file.writestr(name, text)
        self.archive, self.done = archive.getvalue(), []
        self.changes, self.runs = '', [{'databaseId': 7}]
        self.drafts, self.tag_type = 1, 'tag'
        self.tag = {'object': {'sha': COMMIT}, 'verification': {'verified': True}}
        self.release = {'tag_name': 'v1.0.0', 'draft': True, 'target_commitish': COMMIT, 'assets': []}
        self.artifacts = [{'id': 8, 'expired': False, 'size_in_bytes': 1, 'digest': 'sha256:old'},
                          {'id': 9, 'expired': False, 'size_in_bytes': 1, 'digest': digest(self.archive)}]
        self.exit_code, self.while_signing, self.upload = 0, lambda: None, lambda data: data

    def output(self, *command):
        line = ' '.join(command)
        for start, answer in (('git rev-parse', COMMIT), ('git status', self.changes), ('gh run list', json.dumps(self.runs)),
                              ('gh api --paginate', '\n'.join([json.dumps(self.release)] * self.drafts)),
                              ('gh api repos/keepkey/keepkey-vault/git/ref/tags/v1.0.0', json.dumps({'object': {'type': self.tag_type, 'sha': 't'}})),
                              ('gh api repos/keepkey/keepkey-vault/git/tags/t', json.dumps(self.tag)),
                              ('gh api repos/keepkey/keepkey-vault/actions/runs/7/', json.dumps({'artifacts': self.artifacts}))):
            if line.startswith(start):
                return answer
        raise AssertionError(line)

    def fetch(self, path, file):
        self.done.append('download')
        self.assertEqual(path, 'repos/keepkey/keepkey-vault/actions/artifacts/9/zip')
        file.write_bytes(self.archive)

    def run_command(self, *command):
        if 'scripts/verify-windows-installer.ps1' in command:
            self.assertEqual(command[-1], digest(b'installer')[7:])
            return
        if command[0] == 'gh':
            self.assertEqual(command[:4], ('gh', 'release', 'upload', 'v1.0.0'))
            file = pathlib.Path(command[4])
            self.done.append('upload ' + file.name)
            received = self.upload(file.read_bytes())
            self.release['assets'].append({'name': file.name, 'digest': received and digest(received)})
            return
        self.done.append('sign')
        self.assertIn('-FromStage', command)
        signed = self.root / command[-1]
        self.assertEqual(signed.name, 'signed')
        # A half-signed app from an earlier attempt must be gone.
        self.assertEqual({p.relative_to(self.stage).as_posix(): p.read_text() for p in self.stage.rglob('*') if p.is_file()}, APP)
        (self.stage / 'KeepKeyVault.exe').write_text('MZ signed')
        signer.check(self.exit_code == 0, f'powershell ended with exit code {self.exit_code}')
        signed.mkdir(parents=True, exist_ok=True)
        (signed / NAME).write_text('installer')
        # As PowerShell 5.1 writes it: BOM and CRLF.
        (signed / 'SHA256SUMS-windows.txt').write_bytes(b'\xef\xbb\xbf' + f'{digest(b"installer")[7:]}  {NAME}\r\n'.encode())
        self.while_signing()

    def start(self, *args):
        """Exit code, last line and what was done."""
        self.done.clear()
        out = io.StringIO()
        with patch.multiple(signer, ROOT=self.root, REPO='keepkey/keepkey-vault', STAGE=self.stage,
                            output=self.output, fetch=self.fetch, run=self.run_command), \
                patch.object(sys, 'argv', ['sign_windows_release.py', *args]), contextlib.redirect_stdout(out):
            try:
                signer.main()
                code = 0
            except SystemExit as stop:
                code = stop.code
        log = self.root / 'release-windows' / (COMMIT + '-rehearsal' * bool(args)) / 'log.txt'
        self.assertEqual(log.read_text().count(out.getvalue()), 1)
        return code, out.getvalue().splitlines()[-1], list(self.done)

    def stops(self, reason, done=()):
        code, last, did = self.start()
        self.assertEqual((code, did), (1, list(done)), last)
        self.assertRegex(last, 'STOP: .*' + reason)

    def test_one_command_from_github_build_to_draft(self):
        code, last, done = self.start()
        self.assertEqual((code, done), (0, ['download', 'sign', f'upload {NAME}']))
        self.assertIn('DONE: the installer is on the draft v1.0.0', last)
        self.assertFalse((self.signed.parent / 'ci-windows-app.zip').exists())
        self.assertEqual(self.start()[::2], (0, []))  # nothing left to do

    def test_goes_on_after_an_interruption(self):
        self.exit_code = 1  # the token was pulled out
        self.stops('exit code 1', ['download', 'sign'])
        self.exit_code = 0
        with patch.object(self, 'upload', side_effect=OSError('network is gone')):
            self.stops('network is gone', ['sign', f'upload {NAME}'])
        self.assertEqual(self.start()[::2], (0, [f'upload {NAME}']))

    def test_never_uploads_to_a_public_or_changed_release(self):
        self.while_signing = lambda: self.release.update(draft=False)  # what happened to 1.7.9
        self.stops('public already', ['download', 'sign'])
        self.stops('public already')
        self.release.update(draft=True, target_commitish='d' * 40)
        self.stops('another commit')
        self.release.update(target_commitish=COMMIT, assets=[{'name': NAME, 'digest': 'sha256:other'}])
        self.stops('holds another')

    def test_uploads_only_what_was_signed(self):
        self.while_signing = lambda: (self.signed / NAME).write_text('changed after signing')
        self.stops('does not match its checksum', ['download', 'sign'])

    def test_waits_until_github_has_hashed_the_upload(self):
        self.upload = lambda data: None
        with patch.object(signer.time, 'sleep') as sleep:
            code, last, _ = self.start()
            self.assertEqual((code, sleep.call_count), (1, 12))
            self.assertIn('unfinished', last)
            sleep.side_effect = lambda seconds: self.release['assets'][0].update(digest=digest(b'installer'))
            self.assertEqual(self.start()[::2], (0, []))

    def test_reports_a_damaged_upload(self):
        self.upload = lambda data: data[1:]
        code, last, _ = self.start()
        self.assertEqual(code, 1)
        self.assertIn('compare with the release owner', last)

    def test_resume_requires_valid_signature_before_upload(self):
        with patch.object(self, 'upload', side_effect=OSError('disconnected')):
            self.stops('disconnected', ['download', 'sign', f'upload {NAME}'])
        with patch.object(self, 'run_command', side_effect=OSError('untrusted signer')) as verify:
            self.stops('untrusted signer')
            self.assertIn('scripts/verify-windows-installer.ps1', verify.call_args.args)

    def test_ambiguous_build_stops_before_signing(self):
        self.runs.append({'databaseId': 8})
        self.stops('more than one successful build')

    def test_stops_before_signing(self):
        self.changes = ' M scripts/installer.iss'
        self.stops('local changes')
        self.changes, self.runs = '', []
        self.stops('no green build')
        self.runs = [{'databaseId': 7}]
        for tag, reason in (({'object': {'sha': 'd' * 40}}, 'not the commit'), ({'verification': {'verified': False}}, 'signature')):
            with patch.dict(self.tag, tag):
                self.stops(reason)
        with patch.object(self, 'tag_type', 'commit'):
            self.stops('not a signed tag')
        for drafts in 0, 2:
            with patch.object(self, 'drafts', drafts):
                self.stops(f'{drafts} releases')
        with patch.object(self, 'archive', self.archive + b'x'):
            self.stops('not the file GitHub recorded', ['download'])
        with patch.object(signer.shutil, 'rmtree'):
            self.stage.mkdir()
            self.stops('cannot empty', ['download'])
        with patch.object(signer.os, 'walk', return_value=[('', [], ['one'])]):
            self.stops('only 1 of 3 files')
        for item in self.artifacts:
            item['expired'] = True
        self.stops('Never rerun that build')

    def test_rehearsal_uploads_nothing_and_never_counts_as_signed(self):
        with patch.multiple(self, runs=[], release={}, tag={}):  # on a release branch there is no tag yet
            code, last, done = self.start('--rehearse', '7')
        self.assertEqual((code, done), (0, ['download', 'sign']))
        self.assertIn('nothing was uploaded', last)
        self.assertEqual(self.start()[::2], (0, ['download', 'sign', f'upload {NAME}']))


class Tools(unittest.TestCase):
    def test_hides_the_module_paths_of_powershell_7(self):
        # 1.7.10: with them, Windows PowerShell could not open the certificate store and asked for the token.
        with patch.dict('os.environ', {'PSModulePath': 'PowerShell 7'}), patch.object(signer, 'LOG', io.StringIO()), \
                contextlib.redirect_stdout(io.StringIO()) as shown:
            signer.run(sys.executable, '-c', 'import os; print([k for k in os.environ if k.upper() == "PSMODULEPATH"])')
        self.assertIn(' []', shown.getvalue())

    def test_shows_and_logs_what_a_program_prints(self):
        shown = io.StringIO()
        with patch.object(signer, 'LOG', io.StringIO()) as log, contextlib.redirect_stdout(shown):
            signer.run(sys.executable, '-c', 'print("signed"); print("   Compressing: a.js")')
            with self.assertRaises(SystemExit):
                signer.run(sys.executable, '-c', 'raise SystemExit(3)')
        self.assertRegex(shown.getvalue(), r'^\d\d:\d\d:\d\dZ signed\n\S+ STOP: .* ended with exit code 3\n$')
        self.assertIn('Compressing: a.js', log.getvalue())


if __name__ == '__main__':
    unittest.main()
