# KeepKey Desktop 1.7.11 retrospective

**Outcome.** [1.7.11](https://github.com/keepkey/keepkey-vault/releases/tag/v1.7.11) became a public prerelease before either Mac installer was uploaded. Latest remained 1.7.10. Mac users who opted into prereleases could see an update notice without an installer. The default 1.7.10 selector stayed on 1.7.10. No automatic installation of the Intel archive was established.

## What happened on 30 December 2026

| UTC | Evidence |
|---|---|
| 00:35 | [Build 52640348610](https://github.com/keepkey/keepkey-vault/actions/runs/52640348610) passed all 11 jobs for `ddf2efc58`. The [draft job](https://github.com/keepkey/keepkey-vault/blob/ddf2efc58e3046ac3b62711b9f7cd55397dc0942/.github/workflows/build.yml#L1148-L1175) staged the unsigned Intel input under the final updater filename alongside Linux files. |
| 04:46 | GitHub recorded creation of the Windows installer asset. Windows CI had used a throwaway certificate. The published installer still needed independent signer and PC evidence. |
| 22:08:00–04 | GitHub recorded four checksum files. Their hashes match the lists reconstructed from the incomplete release inventory. |
| 22:08:09 | The draft became public with 12 files. Both DMGs, the ARM archive and four Mac update manifests were absent. The signed tag still pointed to the intended commit. |

The Intel archive’s published SHA-256 matched the saved [native CI input](https://github.com/keepkey/keepkey-vault/actions/runs/52640348610/job/162922225315) exactly. The corresponding app was unsigned. A successful launch on Intel and a checksum over those bytes could never establish Developer ID signing. The record establishes the sequence without identifying the person or tool that published.

## Why the process allowed it

- The draft doubled as a signing inbox. The unsigned Intel input looked like a finished download.
- The checksum task accepted whichever files were present. Four valid checksum lists gave no assurance that either Mac installer existed.
- Operators had conflicting instructions. The Windows handoff ended with checksums. The Mac guide allowed Windows to arrive later. A separate guide required a complete private draft. No one command enforced that last condition.
- The draft looked publishable, with an ordinary title and generated notes. Publishing could bypass the remaining steps.

## What changed for 1.7.12

| Owner | Prevention | Regression coverage |
|---|---|---|
| CI | Only a matching release branch push creates a HOLD draft. Both raw signing inputs remain in Actions. No reuse of tags or drafts. | [Run the workflow step with a fake GitHub CLI](../../scripts/test_stage_macos_intel.py) |
| Platform operators | Windows returns the signed EXE digest and PC results. Mac preserves both signed bundles and validates local DMGs and updaters. | [Windows resume and upload checks](../../scripts/test_sign_windows_release.py), [Mac manifests](../../scripts/test_regenerate_macos_update_manifests.py) |
| Release owner | One final pass checks the expected 19 files, signed tag, exact CI run, signatures on Mac and signer-provided Windows hash. No public checksum override. | [Replay the incomplete inventory and file changes](../../scripts/test_desktop_release.py) |
| Second operator | Review the files, notes, device results and review ID before the owner publishes. Public verification never rewrites assets. | A stale review, missing approval or same reviewer login stops the command. |

## Remaining limits

Repository tools cannot stop someone with GitHub write permission from clicking Publish or using a different client. The reviewer field records a human sign-off. It does not authenticate that reviewer. For the next release, retain the approval with the private evidence, use the [single release procedure](../RELEASE.md), and review who can publish. Preserve 1.7.11 and keep it out of stable promotion. A full replacement needs a new version because signing would change an already public file.
