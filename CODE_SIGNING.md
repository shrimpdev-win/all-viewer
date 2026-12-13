# Code Signing Policy

Free code signing is provided by [SignPath.io](https://signpath.io/), with certificates issued by the [SignPath Foundation](https://signpath.org/).

## Scope of Signed Binaries

- Only official Windows release binaries of **All Viewer** (`AllViewer-Setup-*-x64.exe` and `AllViewer.exe`) built directly from this public repository (`shrimpdev-win/all-viewer`) on GitHub-hosted Windows runners via GitHub Actions are submitted for signing.
- Locally built binaries, third-party executables not built from this repository, and unverified builds are never submitted for signing.
- Signed official installers are distributed exclusively via the official download page at https://shrimpdev.win/en/programs/allviewer/ (and localized pages on `shrimpdev.win`).

## Key Management

- Private signing keys are stored and managed exclusively inside SignPath's Hardware Security Modules (HSM).
- Project maintainers never have access to the raw private key.

## Team Roles and Approval Process

| Role | Member(s) | Responsibility |
| --- | --- | --- |
| **Committers & Reviewers** | `shrimpdev-win` maintainer | Authoring and reviewing source code, verifying CI checks, and creating release tags. |
| **Approvers** | `shrimpdev-win` maintainer | Manually reviewing each GitHub Actions build and authorizing signing requests in SignPath. |

- All maintainers with repository write access or SignPath signing approval privileges are protected by Multi-Factor Authentication (MFA/2FA) on both GitHub and SignPath.

## Privacy Policy

All Viewer runs completely locally on the user's PC. It does not require an account, does not collect telemetry, and does not transmit user files or personal data to any external server.

## Security & Vulnerability Reporting

See [SECURITY.md](SECURITY.md) for our security model and how to report vulnerabilities.
