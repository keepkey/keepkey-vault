# Bundled KeepKey emulator

Release builds stage the firmware shared libraries here; the binaries are build
artifacts and are intentionally gitignored.

- `libkkemu.dylib`: universal macOS arm64 + x86_64
- `libkkemu.dll`: Windows x86_64

Both come from the certified archive pinned by Vault in `manifest.json`. They include the production ClearSign root
and expose the complete Vault FFI ABI. `manifest.json` binds both libraries to
one successful certification run and exact firmware alpha commit. Its
`clearSignRoot` is the root the run's receipt qualified (`production`); Desktop
gives the emulator certified descriptions and ERC-7730 only when the loaded
library is one of these certified files and that root is `production`.

Run `make stage-pinned-emulator` to download the pinned libraries. Packaging
checks these files locally and never queries the firmware branch or firmware CI.
Use `make refresh-alpha-emulator` only when explicitly updating the pin after
a separate emulator certification. Review the manifest change before committing.
