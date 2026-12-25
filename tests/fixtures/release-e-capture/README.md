# Release-E capture code (test fixture)

These are the deployed release-E (`9c3c046f12518d6e714bb2942d1f16fde91e0f58`) versions of the three files EXTRACTOR-01 changes. They are used only by `tests/source-identity-v2.test.ts` to create historical v1/v3 source versions with the code that actually wrote them.

Each file is byte-identical to its release-E blob except for import lines. Imports of modules that EXTRACTOR-01 does not change point to `src/lib/server`.

| File | Release-E blob SHA-256 |
|---|---|
| `source-capture.ts` | `ee39ed851f8669e5ed3fa470a66816522af6483df274e24e0ec8b540a7e8d84e` |
| `source-extraction.ts` | `434a4f3b3de4e88aa2f9ee2ec3a6038814f087ecb131b35e271f7c1b9e47ac78` |
| `source-version-identity.ts` | `69308f572e460c2a7583c9301bf820f6b79c408a24205b482155e18a21ef4efe` |
