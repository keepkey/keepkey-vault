"""Usage: python3 -I -S scripts/test_compare_release.py   (macOS, needs Apple's command line tools)"""
import contextlib, io, os, shutil, struct, subprocess, sys, tempfile, unittest, unittest.mock
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import compare_release as c

SOURCE = 'const char *where = "%s"; int main(void) { return where[0] == %d; }\n'


@unittest.skipUnless(sys.platform == 'darwin', 'Mach-O tools')
class Compare(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir)

    def path(self, name):
        return os.path.join(self.dir, name)

    def build(self, name, *flags, text='abc', number=1):
        with open(self.path('main.c'), 'w') as f:
            f.write(SOURCE % (text, number))
        subprocess.run(['cc', '-g', '-o', self.path(name), self.path('main.c'), *flags], check=True)
        return self.path(name)

    def edit(self, old, name, change):
        with open(old, 'rb') as f:
            data = bytearray(f.read())
        change(data)
        with open(self.path(name), 'wb') as f:
            f.write(data)
        return self.path(name)

    def test_programs(self):
        for flags in ((), ('-arch', 'arm64', '-arch', 'x86_64')):
            old = self.build('old', *flags)
            signed = shutil.copy(old, self.path('signed'))
            subprocess.run(['codesign', '-f', '-s', '-', '-i', 'other.identifier', signed], check=True, capture_output=True)
            self.assertIsNone(c.compare('x', old, signed))
            self.assertEqual(c.compare('x', old, self.build('constant', *flags, number=2)), (True, 'PROGRAM CHANGED'))
            self.assertEqual(c.compare('x', old, self.build('text', *flags, text='abd')), (True, 'PROGRAM CHANGED'))
            os.utime(self.path('main.c'), (1, 1))
            self.assertIn(c.compare('x', old, self.build('again', *flags)), (None, (False, unittest.mock.ANY)))

    def test_an_added_library_is_caught(self):
        old = self.build('old', '-arch', 'arm64', '-Wl,-headerpad,0x400')

        def inject(d):  # what insert_dylib does
            count, size = struct.unpack_from('<2I', d, 16)
            name = b'/tmp/evil.dylib\0'
            struct.pack_into('<6I', d, 32 + size, 0xc, 40, 24, 2, 0x10000, 0x10000)
            d[32 + size + 24:32 + size + 40] = name
            struct.pack_into('<2I', d, 16, count + 1, size + 40)
        evil = self.edit(old, 'evil', inject)
        self.assertIn(b'evil.dylib', subprocess.run(['otool', '-L', evil], capture_output=True).stdout)
        self.assertEqual(c.compare('x', old, evil), (True, 'PROGRAM CHANGED'))

    def test_text_binary_and_links(self):
        for name, data in (('a', b'one\ntwo\n'), ('b', b'one\nevil\n'), ('c', b'\0\1'), ('d', b'\0\2'), ('e', b'two\none\n'),
                           ('f', b'var d = "/Users/a/projects/keepkey-vault/x"'), ('g', b'var d = "/Users/b/c/projects/keepkey-vault/x"')):
            with open(self.path(name), 'wb') as f:
                f.write(data)
        self.assertIsNone(c.compare('x', self.path('a'), self.path('a')))
        self.assertEqual(c.compare('x', self.path('a'), self.path('b')), (False, {'removed lines': ['two'], 'added lines': ['evil']}))
        self.assertTrue(c.compare('x', self.path('c'), self.path('d'))[0])
        self.assertEqual(c.compare('x', self.path('a'), self.path('e')), (True, 'LINES REORDERED'))
        self.assertEqual(c.compare('x', self.path('f'), self.path('g')), (False, 'text, only the build folder differs'))
        self.assertTrue(c.compare('x', self.path('a'), self.path('c'))[0])
        os.symlink('a', self.path('l1')), os.symlink('b', self.path('l2'))
        self.assertTrue(c.compare('x', self.path('l1'), self.path('l2'))[0])
        self.assertTrue(c.compare('x', self.path('a'), self.path('l1'))[0])

    def test_same_code(self):
        def app(name, extra):
            for path, data in {'Contents/Info.plist': 'x', 'Contents/Resources/version.json': name,
                               'Contents/Resources/app/bun/index.js': 'a()\n', **extra}.items():
                os.makedirs(os.path.dirname(self.path(f'{name}/{path}')), exist_ok=True)
                with open(self.path(f'{name}/{path}'), 'w') as f:
                    f.write(data)
            return self.path(name)

        def check(new, *flags):
            with unittest.mock.patch.object(sys, 'argv', ['compare', old, new, *flags]), contextlib.redirect_stdout(io.StringIO()):
                return c.main()
        old = app('old', {})
        os.makedirs(self.path('old/Contents/MacOS'))
        same = app('same', {})
        os.makedirs(self.path('same/Contents/MacOS'))
        shutil.copy(self.build('one', number=1), self.path('old/Contents/MacOS/bun'))
        shutil.copy(self.build('two', number=2), self.path('same/Contents/MacOS/bun'))
        self.assertEqual(check(same, '--same-code'), 0)
        for extra in ({'Contents/Resources/app/bun/index.js': 'a()\nsteal()\n'}, {'Contents/Resources/app/new.js': ''}):
            changed = app('changed', extra)
            shutil.copy(self.path('one'), self.path('changed/Contents/bun'))
            self.assertEqual(check(changed, '--same-code'), 1)
            self.assertEqual(check(changed), 0)
        with self.assertRaises(SystemExit):
            check(self.dir)


if __name__ == '__main__':
    unittest.main()
