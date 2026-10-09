# Windows publisher signing

The `Berry signed Windows candidate` workflow promotes the exact artifact from a
successful complete `Berry desktop` run at the same main commit. Both `verify`
and `windows` jobs must pass. It checks the original archive, manifest and all
payload hashes before signing; it does not rebuild an unqualified source tree.

Set up Microsoft Artifact Signing with an eligible, validated publisher and a
Public Trust certificate profile. This owner identity check cannot be completed
by repository code. Configure a GitHub OIDC identity limited to this repository's
`windows-release` environment and grant only the signing role for that profile.
Protect that environment and its main-branch access. No private certificate or
long-lived Azure client secret belongs in Berry or the native harness profile.

Configure these environment variables in GitHub's `windows-release` environment:

| Variable | Value |
| --- | --- |
| `AZURE_CLIENT_ID` | The federated application's client ID |
| `AZURE_TENANT_ID` | Its Azure tenant ID |
| `AZURE_SUBSCRIPTION_ID` | The signing subscription ID |
| `WINDOWS_SIGNING_ENDPOINT` | The account's regional HTTPS signing endpoint |
| `WINDOWS_SIGNING_ACCOUNT` | Signing account name |
| `WINDOWS_SIGNING_PROFILE` | Validated Public Trust certificate profile |
| `WINDOWS_PUBLISHER_SUBJECT` | Exact certificate subject, independently confirmed from the validated profile |

Dispatch `desktop-sign.yml` with `qualification_run` naming that exact successful
run. Missing configuration, absent qualification, signing failure, an untrusted
or untimestamped signature, the wrong publisher, mismatched manifest or failed
packaged-client trial prevents release artifact publication. The workflow uploads
a candidate archive and detached catalog; it does not publish a public release
or install it on a user's machine.

Berry.exe receives Authenticode signing. After that byte change, the ordinary
deployment manifest is regenerated and covered by a signed SHA-256 file catalog.
The native payload remains byte-exact, including qualified native-library pins
and vendor signatures. The catalog authenticates its manifest; it is not a
claim that every DLL, runtime-generated helper or native agent is separately
Authenticode-signed. Runtime-generated Windows helpers and an end-user installer
remain separate distribution qualification work.

Before running a downloaded candidate, use a trusted copy of the verification
tools and an independently configured publisher:

```powershell
./scripts/desktop-signature.ps1 -Operation verify -Directory C:\Staging\Berry -Catalog C:\Staging\berry-windows-x64.cat -Publisher $publisherSubject
node --input-type=module -e "import {inspectDesktop} from './scripts/desktop-deploy.ts'; inspectDesktop('C:/Staging/Berry')"
```

Both checks are required: signature trust authenticates the manifest, while
`inspectDesktop` verifies every listed payload digest before candidate execution.
Keep the detached catalog alongside the archive. Do not register a self-signed
root, trust a publisher name supplied by the archive, or treat a checksum as
publisher authentication. The unsigned development build remains available for
isolated testing and cannot qualify the signed commercial distribution.

Sources: [Microsoft setup](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart),
[official signing action and OIDC](https://github.com/Azure/artifact-signing-action),
[PowerShell catalog verification](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.security/test-filecatalog),
[Authenticode timestamps](https://learn.microsoft.com/en-us/windows/win32/seccrypto/time-stamping-authenticode-signatures).
