# FCP DAL Upstream Contract Testing

The **Contract Testing** assets contained here - along with the _Open API Schema(ta)_ (**OAS**) describing the mock API routes - can be used to test and assure the accuracy of the `fcp-dal-upstream-services-mock` service.

## General approach

Automated tests are run using `schemathesis`, which runs a bunch of tests to check a target service behaves as a schema describes.
By testing the KITS live services (i.e. `upgrade`), the schemata for the various data domains can be verified.
These same schemata can then be used to check the mock to ensure proper conformance to the upstream.

> NOTE: Some minor schema mutation is necessary to change some fields, e.g. example references for successful data retrieval; but beyond this the mock should mirror exactly the functionality it emulates upstream. See [`test/contract/check-schema.sh`](./check-schema.sh)

## Checking a KITS target

Before running the script, you need to [create a developer API key](https://github.com/DEFRA/cdp-documentation/blob/main/how-to/developer-api-key.md).
This key will be valid for 24 hours.

Run the automated checks using the convenience script, get more by running:

```shell
test/contract/check-schema.sh help
```

...but basically something like the following:

```shell
export CDP_API_KEY=[KEY GENERATED ABOVE]
export KITS_INTERNAL_URL=https://ephemeral-protected.api.dev.cdp-int.defra.cloud/fcp-dal-upstream-services-mock/proxy/internal/extapi
test/contract/check-schema.sh person
```

This will perform a bunch of tests to check the specified schema (in this case the `person` schema) correctly describes the KITS endpoints' functionality.

### Example identifiers

The IDs the script uses as examples (orgs, people, CRNs, SBIs, FRNs, sheets/parcels, search phrases) are read from `CONTRACT_*` environment variables, listed by `check-schema.sh help`.
They default to synthetic values from the mock's own test data, which don't exist upstream, so KITS will mostly return 404s for them.
To check successful responses, set them to real `upgrade` IDs in your `.env` (which is gitignored, and loaded by `npm run test:contract:local`); lists are comma-separated:

```shell
CONTRACT_AUTH_CRNS=[CRN],[CRN]
CONTRACT_ORG_SEARCH_POSTCODE="[POSTCODE]"
```

> NOTE: Don't commit real customer identifiers to this repository; keep them in your environment only.

### Organisation operations that write upstream

The `organisation` schema's authorisation, lock, unlock, business details, additional business details and create operations write to KITS, so they are only checked when you explicitly define an org, and a person linked to it, for them to use:

```shell
export CONTRACT_WRITE_ORG_ID=[DISPOSABLE TEST ORG ID]
export CONTRACT_WRITE_PERSON_ID=[PERSON LINKED TO THAT ORG]
test/contract/check-schema.sh organisation
```

Without these, the rest of the schema is still checked and the write operations are reported as skipped. When set, a
run changes KITS as follows, so check the org's and person's state in RP Gateway before the run and restore it
afterwards:

- it locks and unlocks the org, and overwrites (and may remove) the person's authorisation on it
- the business details update sets the org's name to "Contract Test", clears any field not in the schema's example,
  and sends the example's `businessType`, which may change the org's. It also changes the email, which resets the
  org's `emailValidated` to false, and that can't be set back through the same endpoint
- the additional business details update sets the org's business type to "Not Specified", its legal status to "Sole
  Proprietorship", and its registration numbers and date started farming to the schema's example values
- the create makes a new organisation, named "Contract Test Farm" and linked to the person, which cannot be deleted

The write operations only get schemathesis' examples phase, in a separate run from the rest of the schema: the
coverage, fuzzing and stateful phases would send them other IDs, which could lock a real business or link the person
to it.

### Person operations that write upstream

The `person` schema's update, lock and unlock operations write to KITS, so they are only checked when you explicitly
define a person for them to use:

```shell
export CONTRACT_WRITE_PERSON_ID=[DISPOSABLE TEST PERSON ID]
test/contract/check-schema.sh person
```

As for the organisation schema, without it they are reported as skipped, and when set they only get the examples phase.
The run changes KITS as follows, so check the person's state in RP Gateway before the run and restore it afterwards:

- it locks and unlocks the person
- the update's "every field" request example overwrites their details, including their email address, which resets
  their email validation; the update's other examples are rejected, and change nothing

Two of the update's request examples are also sent to a person that doesn't exist, whether or not
`CONTRACT_WRITE_PERSON_ID` is set: the one without a first name, to check the 404 (KITS looks the person up before
checking the names), and the one that isn't an object, to check the 400 that comes before it. Neither is a valid update.
That person is `CONTRACT_MISSING_PERSON_ID`, `99999999` by default, and the run stops before sending anything if
`GET /person/{personId}/summary` doesn't return a 404 for it.

The create and deactivate operations are never checked against KITS, as every accepted create makes a new person and
deactivate cannot be undone.

### Authenticate operations that write upstream

The `authenticate` schema's save of security answers writes to KITS, so it is only checked when you explicitly define
a person for it to use:

```shell
export CONTRACT_WRITE_CRN=[DISPOSABLE TEST PERSON CRN]
test/contract/check-schema.sh authenticate
```

As for the other schemas, without it the save is reported as skipped, and when set it only gets the examples phase. The
run overwrites that person's security answers with the request example's, so check their state in RP Gateway before
the run and restore it afterwards. The coverage phase also doesn't send `DELETE` to this path (see
`schemathesis.toml`): upstream has an undocumented `DELETE` there, which answered 204 for a person with security
answers.

### Read-only runs

`CONTRACT_READ_ONLY=true` makes a run send nothing that could change data upstream. On top of the operations above
(so it can't be combined with a `CONTRACT_WRITE_*` variable), it leaves out:

- the bank submission (`POST /bank-change-service/v1/submit`), as KITS accepts some generated submissions (see
  `schemathesis.toml`)
- the person update examples sent to `CONTRACT_MISSING_PERSON_ID`

### Running without docker

The KITS internal gateway schemas can also be checked with the `schemathesis` on your `PATH` (install it with
`pip install 'schemathesis[allure]'`), e.g. from the CDP post-deployment test suite, which can't start containers:

```shell
export CONTRACT_RUNNER=local
export CONTRACT_ALLURE_DIR=[ABSOLUTE PATH FOR ALLURE RESULTS] # optional
test/contract/check-schema.sh reference-data
```

`CDP_API_KEY` is only needed for the default ephemeral URL. When `KITS_INTERNAL_URL` is set, e.g. to the deployed
mock's own `/proxy/internal/extapi` route from inside CDP, the key is left out.

> NOTE: Only the KITS `upgrade` service is currently considered for testing, but other environments could also be checked by changing the target and providing the according mTLS details.

> NOTE: The script uses [yq](https://github.com/mikefarah/yq) - ensure you have it installed, as it is not a project-level installation

## Checking local mock

There is now a `/schemata` route that serves the OAS definitions of the mock, so checking mock endpoints match, is as simple as calling an NPM script with the target URL:

```shell
npm run test:contract
```

The above creates a local `docker compose` environment, spinning up the mock API and running `schemathesis` against it.

By default, this runs against all schemas. To restrict this to a subset, set the `SCHEMAS` environment variable to a space-separated list before running the script, e.g.:

```shell
SCHEMAS="land bank" npm run test:contract
```

### Custom checks

Custom schemathesis checks are defined in [hooks.py](./hooks.py) for constraints that cannot be expressed in OAS.

The `person_update_data_acceptance` check replaces the standard `positive_data_acceptance` check for
`PUT /person/{personId}`. Against KITS, the run passes `CONTRACT_WRITE_PERSON_ID` and `CONTRACT_MISSING_PERSON_ID` to
the check, so it expects the exact status KITS gives each request example: a 400 for a body that isn't an object, then a
404 for the person that doesn't exist, then a 422 for a body without both names or with a future date of birth, and a
204 otherwise.

For any other person, as in the local mock run, schemathesis still sends every request example as valid data, so the
check expects the examples that upstream rejects to be rejected: a body that isn't an object with a 400, a body without
both names with a 422 (or a 404 for a person that doesn't exist), and a future date of birth with a 422. It delegates to
the standard check in other cases.

This preserves the generated test data and existing test phases.

The `search_examples` check replaces the standard `positive_data_acceptance` check for `POST /person/search` and
`POST /organisation/search`. It expects the exact response upstream gives each request example: a 200 for the valid
ones, a 400 "HTTP 400 Bad Request" for `crnTooShort` and `sbiTooShort`, and a logged 500 for `noSearchPhrase`. Each
search accepts the other's types but finds nothing by most of them, so the person search's `sbi` example and the
organisation search's `crn` example must find nothing. It delegates to the standard check for generated cases.

Against KITS, each `CONTRACT_PERSON_SEARCH_*` value, and each of `CONTRACT_ORG_SEARCH_SBIS`, `CONTRACT_ORG_SEARCH_NAME`,
`CONTRACT_ORG_SEARCH_POSTCODE`, `CONTRACT_ORG_SEARCH_VENDOR_NUMBER` and `CONTRACT_ORG_SEARCH_TRADER_NUMBER` you set, is put
in the example for its `searchFieldType` (each further SBI gets an example of its own), and its results must also match
it:

- a person search finds one person with that CRN or personal identifier, and only people with that postcode, or whose
  full name contains that surname
- an organisation search finds one organisation with that SBI (its own or an additional one), only organisations whose
  name starts with that name, or with that postcode, and at least one organisation for a vendor or trader number (the
  results don't include those numbers)

The default values are made up, so they only need the 200. The person search's vendor and trader number examples are
sent unchanged, as no value is known to find anyone upstream (see [schemathesis.toml](./schemathesis.toml)). As for the
update examples, the KITS run sends each search's examples in a pass of their own with the request schema relaxed, as
newer schemathesis versions drop the examples that upstream rejects; the main pass keeps the request schema, as it also
generates searches.

Unit tests for the custom checks are defined in [test_hooks.py](./test_hooks.py) and run automatically before the local
mock contract tests.

### Generated test data

`schemathesis` generates random test data, so by default each run would exercise different inputs.
To keep PR checks stable, the local mock run uses a fixed seed (see [`compose.yml`](./compose.yml)), so the same data is generated each time.
To reproduce a failure seen elsewhere, or to explore different generated data, override the seed:

```shell
CONTRACT_TEST_SEED=12345 npm run test:contract
```

The requests/responses of each run are recorded in `test/contract/logs/<schema>.logs.yaml` (uploaded as a build artifact when the PR check fails).

Runs against KITS via `check-schema.sh` are deliberately left random, to catch upstream behaviour drifting from the schemata.
