# Windows signing and winget

The release workflow can sign the NSIS `.exe` and WiX `.msi` without putting a
certificate in the repository.

## GitHub Actions setup

Add these repository secrets.

- `WINDOWS_CERTIFICATE` is the base64-encoded `.pfx` certificate.
- `WINDOWS_CERTIFICATE_PASSWORD` is the `.pfx` password.

Add these repository variables.

- `WINDOWS_CERTIFICATE_THUMBPRINT` is the certificate SHA-1 thumbprint.
- `WINDOWS_TIMESTAMP_URL` is the certificate provider's RFC 3161 timestamp URL.

Until `WINDOWS_CERTIFICATE` exists, the release workflow builds Windows
artifacts and marks them unsigned with a warning. Once it exists, the workflow
imports it into the runner certificate store, writes a temporary
`src/tauri/tauri.windows.conf.json`, and fails if either installer is not
Authenticode-valid. The temporary file is never committed.

## winget manifest

`packaging/winget/Dudude-bit.Rubick/5.4.0/` contains the first manifest draft.
The URLs and SHA-256 values come from the published `v5.4.0` release. Submit
the directory to `microsoft/winget-pkgs` only after a signed release exists.
Future releases need the version directory, installer URLs and hashes updated
before opening the next winget pull request.
