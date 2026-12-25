# P1 entity mapping R1 — offline investigation and remediation

**ENTITY_CONTRACT_DEFECT_CONFIRMED**

Investigated from `3110bf87de758a0b5ece6fdea4299cd81f1ea91a` on separate branch `codex/trace-p1-entity-contract-r1`, in `D:\Users\fleur\The Trace Manifest\.worktrees\trace-p1-entity-contract-r1`. No provider or credential access was performed. The existing paid campaign was not resumed or altered.

## Exact cause

The advertised model-output contract and the actual validator disagree. `MAP_RELEASE_SCHEMA` declares `entities.items` as `{type:'string'}`. The system prompt asks for JSON matching that schema but does not state that entity strings must be selected from `aliases`, define their semantic role, or instruct the model to return an empty list when no permitted alias occurs in the bullet. The user payload contains only `task`, `bullet` and the untyped `aliases` array.

`validateMapping()` separately requires each entity to be both an exact supplied alias and a substring of the complete quoted bullet. For this source bullet, neither `huggingface/transformers` nor `transformers` occurs. Therefore **`entities:[]` was the only valid legacy entity selection**. The model returned two source-grounded task names that satisfy the published string-array schema but violate the stricter runtime alias contract. The validator correctly rejected the output; it must not be weakened.

The exact internal reason the model selected those strings cannot be observed from one response. What is proven is the prompt/schema/validator mismatch, the incompatible semantic roles, and the missing owner context. No claim is made that the model would reliably comply with a repaired prompt without a new evaluation.

| Investigated possibility | Finding |
|---|---|
| Ambiguous/incorrect prompt | Confirmed: hidden alias restriction, no entity-role definition, no explicit empty/unresolved case |
| Incorrect permitted aliases | The strings correctly identify the source repository/project. They were mechanically applied to every release bullet, not resolved as identities of models or tasks. They cannot represent the S2TT object |
| Capability versus software-project mismatch | Confirmed: the model selected task descriptions, while the only permitted mentions were repository/project aliases |
| Missing structured relationships | Confirmed: legacy output has no subject, relation, object, owner-context or uncertainty fields |
| Noncompliant response to an otherwise correct contract | Noncompliant with `validateMapping()`, but the same restriction was not communicated in the advertised schema/prompt. This is not evidence that the model ignored a clearly specified alias-selection instruction |

Adding S2TT to the Transformers project alias list would be a type error. Accepting arbitrary quoted strings would remove identity control. Stripping the rejected entities after the fact would conceal the actual failed contract. None of those changes was made.

## A. Independent offline reproduction

The permanent negative fixture `fixtures/entity-r1/paid-failure.json` contains the exact stored response string and original request string, with hashes and source references. It reuses the unchanged `p1-historical.json` source snapshot rather than duplicating an archive. The fixture contains public source/model-output evidence, not credentials or authentication headers.

| Evidence | Independently reproduced value |
|---|---|
| Original request SHA-256 | `fd87b97c3845518bd6810efd00b409d88616c84f83b4379c3ae6e913cff478b5` |
| Stored response SHA-256 | `ce73e80cdc8ab31a8c282b8eb320ba61b4dd30d606c03531a412317f17db3cc7` |
| Source revision | `f1185a4a73a03d238afce1b40456588d22520dd2` |
| Source normalized hash | `6a9d658ba8c4c7b2f351bd15d55283b01fdeaa4790ed2154eac72ef55a3266fa` |
| Evidence span | `[3344,3377)`, exact `Speech-to-text translation (S2TT)` |
| Source-grounded values | Both returned entity strings occur in the quote |
| Legacy alias validation | Both values rejected; complete mapping remains invalid |

The regenerated original request matches the frozen manifest hash byte-for-byte. The original source snapshot is revalidated against its body/hash/locator identity. The preserved response is not converted into an accepted R1 response.

## B. Entity ownership trace

`pipeline.ts` builds `aliases:[s.repo,s.repo.split('/')[1]]` for every unmatched release bullet. The historical queue in `p1/cli.ts` uses the same construction. `Mapping.entities` is an optional list of quoted, supplied string mentions. It is not a canonical subject id. The legacy pipeline copies those strings into `release_change.value.entities`, with source provenance; it does not resolve model ownership or create a typed relationship.

| Entity class | Proper role and identity boundary |
|---|---|
| Software project/package | `huggingface/transformers` / `transformers`: the source project and release context, not automatically the subject of every model capability |
| Model family | SeamlessM4T: described in the stored section as a collection of models. This is the source-supported conceptual owner for the capability proposal |
| Model release | A particular checkpoint/release remains unresolved here. Transformers v4.35.0 is a software release, not an exact SeamlessM4T checkpoint |
| Inference engine | Distinct runtime entity with versioned compatibility evidence; not interchangeable with a model family |
| Quantisation | A method/precision or format dimension, not an alias of the base model |
| Artefact | A particular downloadable file/checkpoint derivative, distinct from model family/release and quantisation method |
| Capability/task | Speech-to-text translation / S2TT. Do not silently collapse this translation task into ASR/transcription |
| Relationship | Source-reported `model family → supports_capability → task`, with evidence and uncertainty; project integration is a different relationship |

The original model request did **not** include the SeamlessM4T heading or explanatory paragraph. The owner cannot be recovered from the isolated bullet with reliable source attribution. The complete captured source already contains this context, so using it requires no new acquisition. The R1 fixture extracts a bounded, exact source section and supplies a reviewed local model-family binding. Without that binding/context, R1 returns unresolved rather than guessing repository ownership.

This follows ADR 0019's separation of model family, release, variant, artefact, quantisation and runtime. R1 does not invent canonical TRACE ids. Current bindings have `canonical_id:null` and local review references; canonical resolution/admission remains a separate existing governance gate.

## C. Forward-only R1 contract

New contract: **`trace-entity-mapping-r1.1`**. New prompt: **`typed-source-relationship-r1.1`**. The original `model.ts`, legacy validator, prompt version, campaign implementation and financial/time policies remain unchanged.

The separate offline module validates source snapshots, bounded exact context, typed local bindings and explicit allowed relationship proposals before constructing a request. It emits a dynamic JSON schema with role-specific `ref`/`kind` constants and alias enums. The prompt explicitly states the same restrictions enforced by the validator. A source repository is provenance, not an automatic claim subject.

The stored **mock**, not a new model call, demonstrates this response shape:

```json
{
  "schema_version": "trace-entity-mapping-r1.1",
  "status": "candidate",
  "subject": {
    "ref": "local-review:model-family:seamlessm4t",
    "kind": "model_family",
    "alias": "SeamlessM4T"
  },
  "relation": "supports_capability",
  "object": {
    "ref": "local-review:capability:speech-to-text-translation",
    "kind": "capability",
    "alias": "S2TT"
  },
  "evidence": {
    "start": 3344,
    "end": 3377,
    "quote": "Speech-to-text translation (S2TT)"
  },
  "uncertainty": "source_claim_unverified"
}
```

Subject aliases may occur in supplied owner context; object aliases must occur inside the exact evidence span. A simple `mentions_subject` relationship also requires the subject alias inside that evidence. Neither role can borrow another entity's aliases. Relationship type/subject/object combinations and supplied tuples are checked independently. `unresolved` requires null subject/relation/object and `insufficient_context`.

The local resolver roster is an explicit reviewed input, not a model-generated ontology. The fixture's source-section ownership is reviewed and source-bound; a general automatic entity resolver is not claimed. All current canonical ids stay null. Candidate validation proves schema, alias, type, tuple and source-span adherence, not independently verified factual truth or demonstrated model suitability.

## D. Preservation and governance

No legacy validation was disabled. Arbitrary quoted values are still rejected. Canonical identity rules, admission/reviewer/freshness states and original response bytes are unchanged. The failed response stays failed. No correction is written into its ledger or manifest.

R1 uses a separate offline proposal namespace. Candidate identity is stable for a source version/fact slot/contract and excludes response bytes and receipts. New source versions create new local proposals. Supersession is only an explicit, same-fact source-re-extraction proposal; it never edits previous candidates, supersedes a failed response as accepted evidence, or changes canonical state. Legacy and unknown contract versions fail closed.

The output preserves the three layers: deterministic source/binding extraction; stored, revalidated mock response; separate proposal/validation receipts. The real paid negative fixture remains separate from the typed mock. No model response is misrepresented as deterministic extraction.

## E. Regression and reproducibility results

**134/134 offline tests passed**, including the original 117 and 17 R1 tests. The isolated acquisition typecheck passed. New coverage includes:

* Exact preserved paid request/response replay and permanent negative rejection.
* Valid legacy software aliases, typed software mentions and capability ownership.
* Source-grounded wrong-type aliases, cross-binding aliases and hallucinated identities.
* Invalid/paraphrased/truncated spans and wrong alias locators.
* Wrong relationship types and project/model/capability separation.
* Missing-owner uncertainty and refusal to infer repository ownership.
* Version changes, canonical/governance injection and strict schema fields.
* Byte-identical replay, stable ids across equivalent alias choices and tamper detection.
* Explicit source-version supersession proposals and rejection of legacy failed responses as predecessors.
* Model/release/engine/quantisation/artefact distinctions and synthetic typed artefact derivation.
* Offline-only entrypoint and genuinely read-only operational evidence access.

Two complete offline command runs produced byte-identical outputs, including validation receipt SHA-256 `795e6ed4c4f1db8aaccd663fe8713de29b37b8701dc0ae21d8cd45966242f9a5`. No paid model quality or live R1 schema-adherence rate has been measured.

## F. Separate candidate and approval requirement

| R1 proposal identity | Value |
|---|---|
| Request proposal id | `f55c43a39f3f08067ba18e6d6de005b8bc0fd5c47b64d58046a039179e7e66e3` |
| New request SHA-256 | `a273875c81010c611a12a46d10ce9b5c4ec9507ba34ba0707168c6e184217a29` |
| Local mock candidate id | `95ff9eb7c0b1599dcdff377de113df44204c9a05a4a0749fb15e331f324e2fb7` |
| Deterministic extraction SHA-256 | `198b088e4a45fecc000ac21de7032ffff5b260012c519c47b1a25fdc91a30f4a` |

The proposal explicitly records `existing_approval_applicable:false`, `requires_separate_approval:true`, `dispatch_available:false` and `offline_mock_only_requires_new_approval`. No campaign row is created for it. The two remaining frozen attempts cannot be silently repurposed for this changed context, schema and prompt.

**A fresh, one-request compliance pilot is technically justified only as a controlled measurement of real model adherence after review and separate approval.** It is not needed to recover this already source-resolved fact, and it does not justify resuming the old frozen campaign. Before any such test, review the typed bindings/relationship, freeze a new request manifest, approve its exact budget/scope, and reverify model/pricing/provider controls. No new paid command or dispatch path was added here.

## Runnable offline command and output

```powershell
Set-Location 'D:\Users\fleur\The Trace Manifest\.worktrees\trace-p1-entity-contract-r1\local\acquisition'
$env:TRACE_LOCAL_DATA_ROOT='D:\TRACE\local-acquisition'
$env:npm_config_cache=Join-Path $env:TRACE_LOCAL_DATA_ROOT 'cache\npm'
$env:npm_config_offline='true'
$env:npm_config_update_notifier='false'
npm.cmd run entity:r1 -- --check-ledger
```

The only supported option is `--check-ledger`; live options are rejected before operational access. Default operation needs only the checked-in fixtures. `--check-ledger` opens the existing SQLite database read-only; it never constructs `Store`, changes WAL/settings, recovers a campaign or reads credentials. On another machine with no original database, omit that option and use the same D:-validated data root configuration.

Generated files are under `D:\TRACE\local-acquisition\reports\entity-contract-r1\`: `legacy-negative-replay.json`, `canonical-extraction.json`, `stored-mock-replay.json`, `request-proposal.json`, `unresolved-owner.json`, and `validation.json`. Source code and small permanent regression fixtures stay in the D: worktree. Runtime datasets are not committed.

## Protection evidence and affected files

The protected logical-state fingerprint before and after both runs was **`0a6a3ad887e29bc01fc5dd2da301daacbdf60cc474d1f398d324a39662b61242`**. It covers the original/proposed campaign instruments, response records, queue inputs/states, time amendment, request-window receipt, timing/metrics, frozen manifest and source snapshot. The individual original financial approval, configuration, response and manifest hashes were also checked against their known values.

Original campaign state remains **paused**, with **one paid attempt**, **two pending fixed jobs**, **zero accepted mappings**, and **US$0.000141** conservative ledger expenditure. This investigation made **zero paid calls**, read **zero credentials**, and made **zero source/provider HTTP requests**. It did not modify original approved instruments, historical bytes, canonical identities, Production/Preview, Cloudflare, source permissions, nightly scheduling or the original P1/frozen scheduler checkouts.

Affected files are confined to `local/acquisition/`:

| Files | Purpose |
|---|---|
| `p1/entity-r1.ts` | Versioned typed input/output validation, bounded prompt/schema, offline replay and explicit supersession proposals |
| `p1/entity-r1-fixtures.ts` | Exact legacy replay and reviewed source-bound positive/unresolved cases |
| `p1/entity-r1-protection.ts` | Read-only protected-record fingerprinting |
| `p1/entity-r1-cli.ts` | Offline command, deterministic artifacts and separate approval proposal |
| `fixtures/entity-r1/*.json` | Permanent paid negative, explicitly labelled typed mock and protected-state baseline |
| `tests/entity-r1.test.ts` | Seventeen forward-only regressions |
| `p1/launch.ps1`, `package.json` | Isolated offline command routing and npm alias; existing command behaviour unchanged |
| `P1-ENTITY-CONTRACT-R1.md` | Investigation, limits, reproducible commands and approval boundary |

The remediation is committed locally on the separate R1 branch. No push, merge or campaign resumption was performed.
