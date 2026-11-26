# RCA — Deploy run c30bd1b9-fe3d-4c5f-a192-0ae6e964e93d (app-finder-408)

## Outcome
Deploy FAILED at `build_image`, specifically in the **EAS OTA update lane** (runs in parallel with the backend docker build inside the same Cloud Build). The backend docker build was fine; the EAS lane aborted the whole build step.

## Symptom (from build logs)
```
eas.json is not valid.
- "build.testmemoria-ios.channel" must be a string
    Error: project:init command failed.
```
The `Failed to get Git root path with git rev-parse` line above it is only a warning (EAS falls back to cwd) — NOT the cause.

## Root cause (CONFIRMED in eph sandbox)
In `frontend/eas.json`, the `testmemoria-ios` build profile sets the channel to `null`:
```json
"testmemoria-ios": {
  "distribution": "store",
  "channel": null,          <-- INVALID: EAS schema requires a string
  "autoIncrement": true,
  ...
}
```
The deployer's OTA lane runs `eas project:init --force --non-interactive`, which first validates the entire `eas.json`. The `null` channel fails schema validation, so `project:init` exits non-zero and fails the build. This has failed consistently across every retry (user_deploy + autofix attempts) because the source was never changed.

## Fix (source — frontend/eas.json)
Make `testmemoria-ios.channel` a string, or remove the key entirely.

Option A — remove the key (matches `memoria-device-ios`, which has no channel):
```json
"testmemoria-ios": {
  "distribution": "store",
  "autoIncrement": true,
  ...
}
```
Option B — set a valid string value:
```json
"testmemoria-ios": {
  "distribution": "store",
  "channel": "testmemoria",
  "autoIncrement": true,
  ...
}
```
Either resolves the validation error. The rest of `eas.json` is valid (all other profiles use string channels or none).

## Verification
Reproduced in the eph sandbox: the `testmemoria-ios` profile in the pulled source contains `"channel": null`, matching the exact JSON path named in the validation error (`build.testmemoria-ios.channel`). No manifest/infra change applies — this is purely an app-source config error.

## Next action
E1: apply the `eas.json` fix in the source environment, then re-trigger the deploy.
