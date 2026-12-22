# Solana 7.17 RC15 mainnet replay

`rc15-mainnet.tsv.gz` contains all 1,085 rows of the December 3, 2026 mainnet
capture `solana-replay-20261203/sample.txt` in capture order. The source file's
SHA-256 is `6b9f1873e4f066ee66b7633ee4c7f5be3a9a1398983ee1ad5d7d6ebe164da36f`. The six
tab-separated fields are source/version, short signature, plain verdict,
host-LUT verdict, signed message hex, and resolved lookup key hex (or `-`).
The verdicts use the firmware enum values `0` for malformed or refused,
`1` for opaque, and `2` for verified. `-1` means that no host LUT was supplied.

Generated with `SolanaReplay.Sample` in a throwaway host build of firmware
`c707c0b457d2219566c94c3dbb3be9db44bb1910` (7.17 RC15). The harness calls
`solana_inspectTx` on every message and `solana_inspectTxWithHostLut` for the
147 rows with captured keys. The oracle applies the generated
`SolanaSignTx.raw_tx` field size (2,048 bytes) and the native or opaque fee
and known-mint checks from the signing policy. It assumes the selected
device key is a required signer and the user accepts the device screens.
An opaque result requires AdvancedMode and one-shot consent in Desktop.
The capture carries no signed schema or certificate, so certified reviews
are outside this comparison. The capture's lookup keys are unsigned host
material even when the trusted-LUT parser could decode them.
