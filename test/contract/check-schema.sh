#!/usr/bin/env bash
set -e
# fail a pipeline when any command in it fails, e.g. yq in the schema mutation's `yq | tee`
set -o pipefail

# setup
baseDir=`cd $(dirname $0) ; pwd`
cd $baseDir
rootDir=`cd ../.. ; pwd`
mkdir -p ./tmp
chmod 777 ./tmp
KITS_EXTERNAL_URL="${KITS_EXTERNAL_URL:-https://ephemeral-protected.api.dev.cdp-int.defra.cloud/fcp-dal-upstream-services-mock/proxy/external/extapi}"

usage() {
  set +x
  echo
  echo "Run schemathesis contract tests against the upstream KITS (internal or external gateway) or Hitachi."
  echo "All tests are run against the 'upgrade' API env."
  echo
  echo "Usage: $0 {a|auth|authenticate|b|bank|iu|internal-user|l|land|n|notifications|o|org|organisation|p|person|pe|person-external|perm|permissions|r|rd|reference-data|pd|payments|s|sa|siti-agri|help}"
  echo
  echo "Where the argument specifies which schema to test:"
  echo "  a  | auth | authenticate - test the Authenticate schema"
  echo "  b  | bank                - test the Bank Change Service schema"
  echo "  iu | internal-user       - test the Internal User Authorisation schema"
  echo "  l  | land                - test the Land schema"
  echo "  n  | notifications       - test the Notifications schema"
  echo "  o  | org | organisation  - test the Organisation schema"
  echo "  p  | person              - test the Person schema (KITS internal gateway endpoints only)"
  echo "  pe | person-external     - test the Person schema endpoints on the KITS EXTERNAL gateway"
  echo "                           (/person/{personId}/{email}/confirm and /verify-email/{digitalContactPartyId})"
  echo "  perm | permissions       - test the Authorisation (Permissions) schema (KITS EXTERNAL gateway)"
  echo "  r  | rd | reference-data - test the Reference Data schema"
  echo "  pd | payments            - test the Payment Details schema"
  echo "  s  | sa | siti-agri      - test the Siti-Agri schema"
  echo "  h  | help                - show this help message"
  echo
  echo "NOTE: the organisation schema's operations that write upstream (authorisation, lock, unlock,"
  echo "      business details, additional business details and create) are only checked when an org and person are explicitly defined in environment variables:"
  echo "  CONTRACT_WRITE_ORG_ID    - orgId to authorise, lock and unlock, and whose business details and additional business details are overwritten"
  echo "  CONTRACT_WRITE_PERSON_ID - personId whose authorisation on that org is overwritten, and who"
  echo "                             each run creates a new organisation for"
  echo
  echo "NOTE: the person schema's operations that write upstream (update, lock and unlock) are only"
  echo "      checked when a person is explicitly defined in an environment variable:"
  echo "  CONTRACT_WRITE_PERSON_ID - personId to update, lock and unlock; the update request"
  echo "                             examples overwrite their details"
  echo "      Two invalid update request examples are always sent to a person that doesn't exist, to"
  echo "      check the 404 and the 400 before it; the run stops if that person exists:"
  echo "  CONTRACT_MISSING_PERSON_ID - a personId that doesn't exist (default 99999999)"
  echo
  echo "NOTE: the authenticate schema's save of security answers writes upstream, so it is only"
  echo "      checked when a person is explicitly defined in an environment variable:"
  echo "  CONTRACT_WRITE_CRN - CRN whose security answers are overwritten with the request example's"
  echo
  echo "NOTE: CONTRACT_READ_ONLY=true sends nothing that could change data upstream: on top of the"
  echo "      operations above (so no CONTRACT_WRITE_* variable may be set), it leaves out the bank"
  echo "      submission and the person update examples sent to CONTRACT_MISSING_PERSON_ID"
  echo
  echo "NOTE: the KITS internal gateway schemas can also be checked without docker (e.g. from the"
  echo "      CDP post-deployment test suite, which can't start containers):"
  echo "  CONTRACT_RUNNER=local - run the schemathesis on the PATH instead of the docker image"
  echo "  CONTRACT_ALLURE_DIR   - also write Allure results to this directory (an absolute path)"
  echo
  echo "NOTE: additionally the following environment variables must be set:"
  echo "  KITS_INTERNAL_URL  - the URL of the KITS API to use (defaults to the deployed mock's"
  echo "                       /proxy/internal/extapi ephemeral route)"
  echo "  CDP_API_KEY    - CDP Platform developer API key; not needed for the KITS internal"
  echo "                   gateway when KITS_INTERNAL_URL is set, e.g. to the mock's own URL"
  echo "  DEFRA_ID_TOKEN - a pre-issued Defra Identity token; if unset one is generated"
  echo "                   with scripts/get-defra-id-token.js, which needs DEFRA_ID_CRN,"
  echo "                   DEFRA_ID_PASSWORD and the DEFRA_ID_* client config (see .env.example)"
  echo "  DEFRA_ID_PERSON_ID / DEFRA_ID_EMAIL - the Defra ID user's personId and email, used as"
  echo "                   examples for person-external; looked up from their person summary if unset"
  echo "  KITS_EXTERNAL_URL - the URL of the KITS EXTERNAL proxy endpoint (defaults to"
  echo "                      the deployed mock's /proxy/external/extapi ephemeral route)"
  echo "or..."
  echo "  HITACHI_CLIENT_SECRET - the client secret for token generation"
  echo
  echo "NOTE: the example identifiers default to synthetic values (the mock's own test data), which"
  echo "      don't exist upstream. To check successful responses, set these to real 'upgrade' IDs,"
  echo "      e.g. in .env (lists are comma-separated):"
  echo "  bank:           CONTRACT_BANK_ORG_ID, CONTRACT_BANK_PERSON_ID, CONTRACT_BANK_SBI,"
  echo "                  CONTRACT_BANK_FRN, CONTRACT_BANK_CRN (one linked record)"
  echo "  authenticate:   CONTRACT_AUTH_CRNS"
  echo "  land:           CONTRACT_LAND_ORG_ID, CONTRACT_LAND_SHEET_ID, CONTRACT_LAND_PARCEL_ID"
  echo "  notifications:  CONTRACT_NOTIFICATIONS_PERSON_ID and CONTRACT_NOTIFICATIONS_ORG_ID (a linked"
  echo "                  person and organisation, with messages)"
  echo "  organisation:   CONTRACT_ORG_IDS, CONTRACT_ORG_SEARCH_SBIS (one search each),"
  echo "                  CONTRACT_ORG_SEARCH_NAME, CONTRACT_ORG_SEARCH_POSTCODE,"
  echo "                  CONTRACT_ORG_SEARCH_VENDOR_NUMBER, CONTRACT_ORG_SEARCH_TRADER_NUMBER; each"
  echo "                  search value you set must find an organisation upstream"
  echo "  person:         CONTRACT_PERSON_IDS, CONTRACT_PERSON_SEARCH_CRNS (one search each),"
  echo "                  CONTRACT_PERSON_SEARCH_PERSONAL_ID, CONTRACT_PERSON_SEARCH_SURNAME,"
  echo "                  CONTRACT_PERSON_SEARCH_POSTCODE; each search value you set must find"
  echo "                  someone upstream; the first of CONTRACT_ORG_SEARCH_SBIS is also searched"
  echo "                  for as a person, and must find nobody"
  echo "  siti-agri:      CONTRACT_SITI_SBIS (applications and CPHs), CONTRACT_SITI_AGREEMENT_SBIS,"
  echo "                  CONTRACT_SITI_LAND_SHEETS, CONTRACT_SITI_LAND_PARCELS, CONTRACT_SITI_LAND_SBI"
  echo "  person-external: CONTRACT_SUMMARY_PERSON_ID (personId in the summary URL used to look up"
  echo "                  the Defra ID user)"
  echo "  permissions:    CONTRACT_PERMISSIONS_ORG_ID (used when the token has no currentRelationshipId)"
  echo "  payments:       CONTRACT_PAYMENTS_SUPPLIER_ACCOUNTS"
}

# Example identifiers. The defaults are synthetic (from the mock's SFD test data), so upstream will
# 404 for them; real 'upgrade' IDs are supplied through the environment, never committed.
: "${CONTRACT_BANK_ORG_ID:=8600001}"
: "${CONTRACT_BANK_PERSON_ID:=9500017}"
: "${CONTRACT_BANK_SBI:=850000001}"
: "${CONTRACT_BANK_FRN:=9100000001}"
: "${CONTRACT_BANK_CRN:=9500017000}"
: "${CONTRACT_AUTH_CRNS:=9500001000,9500002000,9500003000,9500004000,9500005000}"
: "${CONTRACT_LAND_ORG_ID:=111111111}" # sfd-id-check: allow - personal identifier
: "${CONTRACT_LAND_SHEET_ID:=SS7607}"
: "${CONTRACT_LAND_PARCEL_ID:=9466}"
: "${CONTRACT_NOTIFICATIONS_PERSON_ID:=11111141}"
: "${CONTRACT_NOTIFICATIONS_ORG_ID:=333333334}" # sfd-id-check: allow - organisation ID
: "${CONTRACT_ORG_IDS:=8600001,8600002,8600003}"
# the organisation search values the caller set, which upstream must find matching organisations for
# (the defaults below are made up, so they are only checked for a 200)
ORG_SEARCH_EXPECTED=$( jq -cn \
  --arg sbis "${CONTRACT_ORG_SEARCH_SBIS-}" \
  --arg name "${CONTRACT_ORG_SEARCH_NAME-}" \
  --arg postcode "${CONTRACT_ORG_SEARCH_POSTCODE-}" \
  --arg vendor "${CONTRACT_ORG_SEARCH_VENDOR_NUMBER-}" \
  --arg trader "${CONTRACT_ORG_SEARCH_TRADER_NUMBER-}" \
  '{
    SBI: ($sbis | split(",") | map(gsub("^\\s+|\\s+$"; ""))),
    BUSINESS_NAME: [$name],
    BUSINESS_POSTCODE: [$postcode],
    VENDOR_NUMBER: [$vendor],
    TRADER_NUMBER: [$trader]
  } | map_values(map(select(. != "")))' )
export ORG_SEARCH_EXPECTED
: "${CONTRACT_ORG_SEARCH_SBIS:=850000001,850000002,850000003}"
: "${CONTRACT_ORG_SEARCH_NAME:=Farm}"
: "${CONTRACT_ORG_SEARCH_POSTCODE:=TE1 2ST}"
: "${CONTRACT_ORG_SEARCH_VENDOR_NUMBER:=123456}"
: "${CONTRACT_ORG_SEARCH_TRADER_NUMBER:=654321}"
: "${CONTRACT_PERSON_IDS:=9500001,9500002,9500003}"
# a personId that doesn't exist upstream, checked before it is used
: "${CONTRACT_MISSING_PERSON_ID:=99999999}"
# the person search values the caller set, which upstream must find matching people for (the
# defaults below are made up, so they are only checked for a 200)
PERSON_SEARCH_EXPECTED=$( jq -cn \
  --arg crns "${CONTRACT_PERSON_SEARCH_CRNS-}" \
  --arg personal_id "${CONTRACT_PERSON_SEARCH_PERSONAL_ID-}" \
  --arg surname "${CONTRACT_PERSON_SEARCH_SURNAME-}" \
  --arg postcode "${CONTRACT_PERSON_SEARCH_POSTCODE-}" \
  '{
    CUSTOMER_REFERENCE: ($crns | split(",") | map(gsub("^\\s+|\\s+$"; ""))),
    PERSONAL_IDENTIFIER: [$personal_id],
    CUSTOMER_NAME: [$surname],
    CUSTOMER_POSTCODE: [$postcode]
  } | map_values(map(select(. != "")))' )
export PERSON_SEARCH_EXPECTED
: "${CONTRACT_PERSON_SEARCH_CRNS:=9500001000,9500002000,9500003000}"
: "${CONTRACT_PERSON_SEARCH_PERSONAL_ID:=910000001}" # sfd-id-check: allow - personal identifier
: "${CONTRACT_PERSON_SEARCH_SURNAME:=Searchington}"
: "${CONTRACT_PERSON_SEARCH_POSTCODE:=TE1 2ST}"
: "${CONTRACT_SITI_SBIS:=850000001,850000002,850000003,850000004,850000005,850000006,850000007}"
: "${CONTRACT_SITI_AGREEMENT_SBIS:=850000001,850000002,850000003,850000004,850000005}"
: "${CONTRACT_SITI_LAND_SHEETS:=SS7607,NY9487}"
: "${CONTRACT_SITI_LAND_PARCELS:=9466,6493}"
: "${CONTRACT_SITI_LAND_SBI:=811111111}"
: "${CONTRACT_SUMMARY_PERSON_ID:=9500001}"
: "${CONTRACT_PERMISSIONS_ORG_ID:=8600001}"
: "${CONTRACT_PAYMENTS_SUPPLIER_ACCOUNTS:=9100000002,9100000003,9100000004}"

# usage: contract_list VALUE [number|string]
# Prints the comma-separated VALUE as a JSON array, for the mutations to read with yq's env().
contract_list() {
  jq -cn --arg value "$1" --arg type "${2:-number}" \
    '$value | split(",") | map(gsub("^\\s+|\\s+$"; "")) | if $type == "number" then map(tonumber) else . end'
}

# usage: require_numeric NAME...
# Exports each named variable for yq's env()/strenv(), failing unless its value is all digits.
require_numeric() {
  local name
  for name in "$@"; do
    if ! [[ "${!name}" =~ ^[0-9]+$ ]]; then
      echo "ERROR: ${name} must be a number, got '${!name}'" 1>&2
      exit 1
    fi
    export "${name}"
  done
}

if [ "${CONTRACT_READ_ONLY}" = true ] && [ -n "${CONTRACT_WRITE_ORG_ID}${CONTRACT_WRITE_PERSON_ID}${CONTRACT_WRITE_CRN}" ]; then
  echo "ERROR: CONTRACT_READ_ONLY=true can't be used with a CONTRACT_WRITE_* variable" 1>&2
  exit 1
fi

cleanup() {
  local status=$?
  if [ ${status} -ne 0 ] && ls "${baseDir}"/tmp/*vcr.yaml > /dev/null 2>&1; then
    echo "NOTE: reports from the failed run left in ${baseDir}/tmp" 1>&2
    return
  fi
  rm -rf "${baseDir}/tmp"
}
trap cleanup EXIT

# Resolve the Defra ID token (generating one if needed) and default DEFRA_ID_CRN and
# DEFRA_ID_RELATIONSHIP_ID (the example orgId) from its claims.
resolve_defra_id_token() {
  if [ -z "${DEFRA_ID_TOKEN}" ]; then
    if [ -z "${DEFRA_ID_CRN}" ]; then
      echo "ERROR: DEFRA_ID_CRN (plus DEFRA_ID_PASSWORD and the DEFRA_ID_* config) must be set to generate a Defra Identity token" 1>&2
      usage
      exit 1
    fi
    echo "Generating a Defra Identity token for the external gateway..."
    DEFRA_ID_TOKEN=$( node "${rootDir}/scripts/get-defra-id-token.js" )
    if [ -z "${DEFRA_ID_TOKEN}" ]; then
      echo "ERROR: DEFRA_ID_TOKEN was not generated correctly" 1>&2
      usage
      exit 1
    fi
  fi
  claim() {
    node -p 'JSON.parse(Buffer.from(process.argv[2].split(".")[1], "base64url").toString())[process.argv[1]] ?? ""' "$1" "${DEFRA_ID_TOKEN}"
  }
  DEFRA_ID_CRN="${DEFRA_ID_CRN:-$( claim contactId )}"
  ORG_ID="${DEFRA_ID_RELATIONSHIP_ID:-$( claim currentRelationshipId )}"
}

# Resolve the Defra ID user's personId and email (PERSON_ID, PERSON_EMAIL) from the KITS
# EXTERNAL gateway's person summary, requested with the personId override (CONTRACT_SUMMARY_PERSON_ID) and
# their crn. Either can be set explicitly with DEFRA_ID_PERSON_ID / DEFRA_ID_EMAIL.
resolve_defra_id_person() {
  PERSON_ID="${DEFRA_ID_PERSON_ID}"
  PERSON_EMAIL="${DEFRA_ID_EMAIL}"
  if [ -n "${PERSON_ID}" ] && [ -n "${PERSON_EMAIL}" ]; then
    return
  fi
  local summary
  summary=$( curl --silent --fail \
    --header "x-api-key: ${CDP_API_KEY}" \
    --header "Authorization: ${DEFRA_ID_TOKEN}" \
    --header "crn: ${DEFRA_ID_CRN}" \
    "${KITS_EXTERNAL_URL}/person/${CONTRACT_SUMMARY_PERSON_ID}/summary" ) || {
    echo "ERROR: could not retrieve the person summary for crn ${DEFRA_ID_CRN}; set DEFRA_ID_PERSON_ID and DEFRA_ID_EMAIL" 1>&2
    exit 1
  }
  PERSON_ID="${PERSON_ID:-$( echo "${summary}" | jq -r '._data.id // empty' )}"
  PERSON_EMAIL="${PERSON_EMAIL:-$( echo "${summary}" | jq -r '._data.email // empty' )}"
  if [ -z "${PERSON_ID}" ] || [ -z "${PERSON_EMAIL}" ]; then
    echo "ERROR: the person summary for crn ${DEFRA_ID_CRN} had no id/email; set DEFRA_ID_PERSON_ID and DEFRA_ID_EMAIL" 1>&2
    exit 1
  fi
}

# check OPTION argument
case "$1" in
  h | help | --help | -h )
    usage
    exit 0
    ;;
  # KITS APIs (internal gateway)
  b | bank )
    schema="kits-v1/bank"
    export CONTRACT_BANK_ORG_ID CONTRACT_BANK_PERSON_ID CONTRACT_BANK_SBI CONTRACT_BANK_FRN CONTRACT_BANK_CRN
    mutations='. |
.components.schemas.SubmissionRequest.examples[0].organisationId = strenv(CONTRACT_BANK_ORG_ID) |
.components.schemas.SubmissionRequest.examples[0].personId = strenv(CONTRACT_BANK_PERSON_ID) |
.components.schemas.SubmissionRequest.examples[0].sbi = strenv(CONTRACT_BANK_SBI) |
.components.schemas.SubmissionRequest.examples[0].frn = strenv(CONTRACT_BANK_FRN) |
.components.schemas.SubmissionRequest.examples[0].crn = strenv(CONTRACT_BANK_CRN) |
.components.schemas.SubmissionRequest.properties.organisationId.enum = [strenv(CONTRACT_BANK_ORG_ID)] |
.components.schemas.SubmissionRequest.properties.personId.enum = [strenv(CONTRACT_BANK_PERSON_ID)] |
.components.schemas.ValidateRequest.examples[0].sbi = strenv(CONTRACT_BANK_SBI) |
.components.schemas.ValidateRequest.examples[0].frn = strenv(CONTRACT_BANK_FRN) |
.components.schemas.ValidateRequest.examples[0].crn = strenv(CONTRACT_BANK_CRN) |
.paths["/bank-change-service/v1/locked-status/{organisationId}/{personId}"].get.parameters[0].schema.examples = [strenv(CONTRACT_BANK_ORG_ID)] |
.paths["/bank-change-service/v1/locked-status/{organisationId}/{personId}"].get.parameters[1].schema.examples = [strenv(CONTRACT_BANK_PERSON_ID)] |
.paths["/bank-change-service/v1/account-status/{organisationId}"].get.parameters[0].schema.examples = [strenv(CONTRACT_BANK_ORG_ID)] |
.paths["/bank-change-service/v1/existing-accounts/{frn}"].get.parameters[0].schema.examples = [strenv(CONTRACT_BANK_FRN)]'
    # upstream accepts some generated submissions (see schemathesis.toml), each a real bank change
    if [ "${CONTRACT_READ_ONLY}" = true ]; then
      mutations="${mutations}"' |
del(.paths["/bank-change-service/v1/submit"])'
    fi
    gateway="kits-internal"
    ;;
  a | auth | authenticate )
    schema="kits-v1/authenticate"
    export AUTH_CRNS=$( contract_list "${CONTRACT_AUTH_CRNS}" string )
    mutations='. |
.paths["/external-auth/security-answers/{crn}"].get.parameters[0].schema.examples = env(AUTH_CRNS)'
    # Saving security answers writes upstream, so it only gets the examples phase, as for the
    # organisation schema. Every phase would otherwise overwrite the answers of any CRN it sends that
    # exists, including the request examples' CRNs and those the fuzzing phase makes up.
    write_operations='^saveSecurityAnswers$'
    # NOTE: the save is only checked when CONTRACT_WRITE_CRN is set. The run overwrites that
    # person's security answers with the request example's, so use a person that is safe to modify
    # (use RP Gateway to verify the state of that person before the run, then manually restore that
    # state).
    if [ -n "${CONTRACT_WRITE_CRN}" ]; then
      require_numeric CONTRACT_WRITE_CRN
      mutations="${mutations}"' |
.paths["/external-auth/security-answers/{crn}"].post.parameters[0].schema.examples = [strenv(CONTRACT_WRITE_CRN)]'
    else
      skip_write_operations=true
    fi
    gateway="kits-internal"
    ;;
  iu | internal-user )
    schema="kits-v1/internal-user"
    mutations='.'
    gateway="kits-internal"
    ;;
  l | land )
    schema="kits-v1/land"
    export LAND_ORG_IDS=$( contract_list "${CONTRACT_LAND_ORG_ID}" )
    export CONTRACT_LAND_SHEET_ID CONTRACT_LAND_PARCEL_ID
    mutations='. |
.components.parameters.organisationId.schema.examples = env(LAND_ORG_IDS) |
.components.parameters.sheetId.schema.examples = [strenv(CONTRACT_LAND_SHEET_ID)] |
.components.parameters.parcelId.schema.examples = [strenv(CONTRACT_LAND_PARCEL_ID)] |
.components.parameters.historicDate.schema.examples = ["19-Jul-24"] |
.paths["/lms/organisation/{organisationId}/parcel/sheet-id/{sheetId}/parcel-id/{parcelId}/historic/{historicDate}/land-covers"].get.parameters[4].schema.examples = [true, false]'
    gateway="kits-internal"
    ;;
  n | notifications )
    schema="kits-v1/notifications"
    # NOTE: upstream can also create (POST) and delete (DELETE) notifications at this path, so
    # schemathesis.toml stops the coverage phase sending those methods
    require_numeric CONTRACT_NOTIFICATIONS_PERSON_ID CONTRACT_NOTIFICATIONS_ORG_ID
    mutations='. |
.paths["/notifications"].get.parameters[0].schema.examples = [env(CONTRACT_NOTIFICATIONS_PERSON_ID)] |
.paths["/notifications"].get.parameters[1].schema.examples = [env(CONTRACT_NOTIFICATIONS_ORG_ID)]'
    gateway="kits-internal"
    ;;
  o | org | organisation )
    schema="kits-v1/organisation"
    # NOTE: deactivate and reactivate are left out, as generated organisationIds may be real businesses
    export ORG_IDS=$( contract_list "${CONTRACT_ORG_IDS}" )
    export ORG_ID_STRINGS=$( contract_list "${CONTRACT_ORG_IDS}" string )
    export ORG_SEARCH_SBIS=$( contract_list "${CONTRACT_ORG_SEARCH_SBIS}" string )
    export CONTRACT_ORG_SEARCH_NAME CONTRACT_ORG_SEARCH_POSTCODE CONTRACT_ORG_SEARCH_VENDOR_NUMBER CONTRACT_ORG_SEARCH_TRADER_NUMBER
    mutations='. |
del(.paths["/organisation/{organisationId}/deactivate"], .paths["/organisation/{organisationId}/reactivate"]) |
.paths["/organisation/{organisationId}"].get.parameters[0].schema.examples = env(ORG_IDS) |
.paths["/authorisation/organisation/{organisationId}"].get.parameters[0].schema.examples = env(ORG_ID_STRINGS) |
.paths["/organisation/search"].post.requestBody.content["application/json"].examples |= (
  .sbi.value.primarySearchPhrase = env(ORG_SEARCH_SBIS)[0] |
  .businessName.value.primarySearchPhrase = strenv(CONTRACT_ORG_SEARCH_NAME) |
  .postcode.value.primarySearchPhrase = strenv(CONTRACT_ORG_SEARCH_POSTCODE) |
  .vendorNumber.value.primarySearchPhrase = strenv(CONTRACT_ORG_SEARCH_VENDOR_NUMBER) |
  .traderNumber.value.primarySearchPhrase = strenv(CONTRACT_ORG_SEARCH_TRADER_NUMBER) |
  . as $examples | . + (
    env(ORG_SEARCH_SBIS)[1:] | to_entries |
      map(.value as $sbi | {"key": "sbi" + ((.key + 2) | tostring), "value": ($examples.sbi | .value.primarySearchPhrase = $sbi)}) |
      from_entries
  )
)'
    # newer schemathesis versions drop request examples that don't match the request schema, so the
    # search examples also get a pass of their own, with the request schema relaxed, letting the
    # examples that upstream rejects be sent as they are. the main pass keeps the request schema,
    # as it also generates searches
    search_examples_operation='searchOrganisation'
    search_examples_mutations='.paths["/organisation/search"].post.requestBody.content["application/json"].schema = {}'
    # These write upstream, so they only get the examples phase: the coverage phase makes up its
    # own boundary IDs, fuzzing sends random ones and stateful sends real orgIds from other
    # responses, none of which is safe against a real KITS env. Running from docker against the
    # mock is unaffected and all phases will run.
    write_operations='^(createAuthorisation|updateAuthorisation|removeAuthorisation|lockOrganisation|unlockOrganisation|updateBusinessDetails|updateAdditionalBusinessDetails|createOrganisation)$'
    # NOTE: the write operations are only checked when CONTRACT_WRITE_ORG_ID and
    # CONTRACT_WRITE_PERSON_ID are set. The run will lock and unlock that org, overwrite its
    # business details (clearing any not in the example, and resetting emailValidated, which can't be
    # set back with this endpoint), overwrite its additional business details (legal status, business
    # type, registration numbers and date started farming), create a new organisation linked to the person
    # (which cannot be deleted), and overwrite (and may remove) that person's authorisations on it, so use an org/person that is safe to modify (use RP
    # Gateway to verify the state of that org/person before the run, then manually restore that
    # state).
    if [ -n "${CONTRACT_WRITE_ORG_ID}" ] && [ -n "${CONTRACT_WRITE_PERSON_ID}" ]; then
      require_numeric CONTRACT_WRITE_ORG_ID CONTRACT_WRITE_PERSON_ID
      authorisation='.paths["/SitiAgriApi/authorisation/organisation/{orgId}/authorisation"].post'
      person_authorisation='.paths["/SitiAgriApi/authorisation/organisation/{orgId}/authorisation/person/{personId}"].put'
      remove_authorisation='.paths["/SitiAgriApi/authorisation/organisation/{orgId}/authorisation"].delete'
      # scheme privileges, to which upstream adds the matching "- SA" ones
      authorisation_body='{
  "personRoles": [{ "role": "Helper", "personId": env(CONTRACT_WRITE_PERSON_ID) }],
  "personPrivileges": [{ "personId": env(CONTRACT_WRITE_PERSON_ID), "privilegeNames": ["View - business","Amend - land","Amend - entitlement","Submit - bps"] }]
}'
      mutations="${mutations}"' |
.paths["/organisation/{organisationId}/lock"].post.parameters[0].schema.examples = [env(CONTRACT_WRITE_ORG_ID)] |
.paths["/organisation/{organisationId}/unlock"].post.parameters[0].schema.examples = [env(CONTRACT_WRITE_ORG_ID)] |
.paths["/organisation/{organisationId}/business-details"].put.parameters[0].schema.examples = [env(CONTRACT_WRITE_ORG_ID)] |
.paths["/organisation/{organisationId}/additional-business-details"].put.parameters[0].schema.examples = [env(CONTRACT_WRITE_ORG_ID)] |
.paths["/organisation/create/{personId}"].post.parameters[0].schema.examples = [env(CONTRACT_WRITE_PERSON_ID)] |
'"${authorisation}"'.parameters[0].schema.examples = [strenv(CONTRACT_WRITE_ORG_ID)] |
'"${authorisation}"'.requestBody.content["application/json"].example = '"${authorisation_body}"' |
'"${person_authorisation}"'.parameters[0].schema.examples = [strenv(CONTRACT_WRITE_ORG_ID)] |
'"${person_authorisation}"'.parameters[1].schema.examples = [env(CONTRACT_WRITE_PERSON_ID)] |
'"${person_authorisation}"'.requestBody.content["application/json"].example = '"${authorisation_body}"' |
'"${remove_authorisation}"'.parameters[0].schema.examples = [strenv(CONTRACT_WRITE_ORG_ID)] |
'"${remove_authorisation}"'.requestBody.content["application/json"].example = '"${authorisation_body}"
    elif [ -n "${CONTRACT_WRITE_ORG_ID}${CONTRACT_WRITE_PERSON_ID}" ]; then
      echo "ERROR: set both CONTRACT_WRITE_ORG_ID and CONTRACT_WRITE_PERSON_ID, or neither" 1>&2
      usage
      exit 1
    else
      skip_write_operations=true
    fi
    gateway="kits-internal"
    ;;
  p | person )
    schema="kits-v1/person"
    # NOTE: the confirm and verify-email endpoints are on the KITS EXTERNAL gateway, see person-external
    # NOTE: deactivate is left out, as it cannot be undone and generated personIds may be real people
    # NOTE: create is left out, as every accepted request creates a real person upstream
    export PERSON_IDS=$( contract_list "${CONTRACT_PERSON_IDS}" )
    export PERSON_SEARCH_CRNS=$( contract_list "${CONTRACT_PERSON_SEARCH_CRNS}" string )
    export CONTRACT_PERSON_SEARCH_PERSONAL_ID CONTRACT_PERSON_SEARCH_SURNAME CONTRACT_PERSON_SEARCH_POSTCODE
    # the sbi example searches people by an organisation's sbi, which upstream accepts but finds
    # nobody by
    export PERSON_SEARCH_SBI=$( contract_list "${CONTRACT_ORG_SEARCH_SBIS}" string )
    mutations='. |
del(.paths["/person/{personId}/{email}/confirm"], .paths["/verify-email/{digitalContactPartyId}"]) |
del(.paths["/person/{personId}/deactivate"], .paths["/person/create"]) |
.paths["/person/{personId}/summary"].get.parameters[0].schema.examples = env(PERSON_IDS) |
.paths["/organisation/person/{personId}/summary"].get.parameters[0].schema.examples = env(PERSON_IDS) |
.paths["/person/search"].post.requestBody.content["application/json"].examples |= (
  .crn.value.primarySearchPhrase = env(PERSON_SEARCH_CRNS)[0] |
  .personalIdentifier.value.primarySearchPhrase = strenv(CONTRACT_PERSON_SEARCH_PERSONAL_ID) |
  .surname.value.primarySearchPhrase = strenv(CONTRACT_PERSON_SEARCH_SURNAME) |
  .postcode.value.primarySearchPhrase = strenv(CONTRACT_PERSON_SEARCH_POSTCODE) |
  .sbi.value.primarySearchPhrase = env(PERSON_SEARCH_SBI)[0] |
  . as $examples | . + (
    env(PERSON_SEARCH_CRNS)[1:] | to_entries |
      map(.value as $crn | {"key": "crn" + ((.key + 2) | tostring), "value": ($examples.crn | .value.primarySearchPhrase = $crn)}) |
      from_entries
  )
)'
    # the vendor and trader number examples are sent as they are: upstream found nobody for any
    # organisation's vendor or trader number tried, so there is no value known to match (see
    # schemathesis.toml)
    # newer schemathesis versions drop request examples that don't match the request schema, so the
    # search examples also get a pass of their own, with the request schema relaxed, letting the
    # examples that upstream rejects be sent as they are. the main pass keeps the request schema,
    # as it also generates searches
    search_examples_operation='searchPerson'
    search_examples_mutations='.paths["/person/search"].post.requestBody.content["application/json"].schema = {}'
    # These write upstream, so they only get the examples phase, as for the organisation schema
    write_operations='^(updatePersonDetails|lockPerson|unlockPerson)$'
    # NOTE: the write operations are only checked when CONTRACT_WRITE_PERSON_ID is set. The run will
    # lock and unlock that person, and overwrite their details with the update request examples, so
    # use a person that is safe to modify (use RP Gateway to verify the state of that person before
    # the run, then manually restore that state).
    # Two of the update request examples are also sent to CONTRACT_MISSING_PERSON_ID, whether or
    # not CONTRACT_WRITE_PERSON_ID is set: missingFirstName for the 404 (upstream looks up the
    # person before checking the names) and notAnObject for the 400 that comes before it. Neither
    # is a valid update, and the run stops if that person turns out to exist. CONTRACT_READ_ONLY=true
    # leaves them out too.
    if [ "${CONTRACT_READ_ONLY}" != true ]; then
      require_numeric CONTRACT_MISSING_PERSON_ID
      missing_person_operation='updatePersonDetails'
      missing_person_mutations='.paths["/person/{personId}"].put.parameters[0].schema.examples = [env(CONTRACT_MISSING_PERSON_ID)] |
.paths["/person/{personId}"].put.requestBody.content["application/json"].examples |= pick(["missingFirstName", "notAnObject"])'
    fi
    # newer schemathesis versions complete or drop request examples that don't match the request
    # schema, so the update's request schema is relaxed here, letting the examples that upstream
    # rejects be sent as they are. Their responses are still checked against the schema, and the
    # update only ever gets the examples phase.
    mutations="${mutations}"' |
.paths["/person/{personId}"].put.requestBody.content["application/json"].schema = {}'
    if [ -n "${CONTRACT_WRITE_PERSON_ID}" ]; then
      require_numeric CONTRACT_WRITE_PERSON_ID
      mutations="${mutations}"' |
.paths["/person/{personId}/lock"].post.parameters[0].schema.examples = [env(CONTRACT_WRITE_PERSON_ID)] |
.paths["/person/{personId}/unlock"].post.parameters[0].schema.examples = [env(CONTRACT_WRITE_PERSON_ID)] |
.paths["/person/{personId}"].put.parameters[0].schema.examples = [env(CONTRACT_WRITE_PERSON_ID)]'
    else
      skip_write_operations=true
    fi
    gateway="kits-internal"
    ;;
  r | rd | reference-data )
    schema="kits-v1/reference-data"
    mutations='.'
    gateway="kits-internal"
    ;;
  s | sa | siti-agri )
    schema="kits-v1/siti-agri"
    export SITI_SBIS=$( contract_list "${CONTRACT_SITI_SBIS}" string )
    export SITI_AGREEMENT_SBIS=$( contract_list "${CONTRACT_SITI_AGREEMENT_SBIS}" string )
    export SITI_LAND_SHEETS=$( contract_list "${CONTRACT_SITI_LAND_SHEETS}" string )
    export SITI_LAND_PARCELS=$( contract_list "${CONTRACT_SITI_LAND_PARCELS}" string )
    export SITI_LAND_SBIS=$( contract_list "${CONTRACT_SITI_LAND_SBI}" string )
    mutations='. |
.paths["/SitiAgriApi/cv/appByBusiness/sbi/{sbi}/list"].get.parameters[0].schema.examples = env(SITI_SBIS) |
.paths["/SitiAgriApi/cv/agreementsByBusiness/sbi/{sbi}/list"].get.parameters[0].schema.examples = env(SITI_AGREEMENT_SBIS) |
.paths["/SitiAgriApi/cv/cphByBusiness/sbi/{sbi}/list"].get.parameters[0].schema.examples = env(SITI_SBIS) |
.paths["/SitiAgriApi/cv/landUseByBusinessParcel/sheet/{sheet}/parcel/{parcel}/sbi/{sbi}/list"].get.parameters[0].schema.examples = env(SITI_LAND_SHEETS) |
.paths["/SitiAgriApi/cv/landUseByBusinessParcel/sheet/{sheet}/parcel/{parcel}/sbi/{sbi}/list"].get.parameters[1].schema.examples = env(SITI_LAND_PARCELS) |
.paths["/SitiAgriApi/cv/landUseByBusinessParcel/sheet/{sheet}/parcel/{parcel}/sbi/{sbi}/list"].get.parameters[2].schema.examples = env(SITI_LAND_SBIS)'
    gateway="kits-internal"
    ;;
  # KITS APIs (EXTERNAL gateway)
  pe | person-external )
    schema="kits-v1/person"
    resolve_defra_id_token
    resolve_defra_id_person
    require_numeric PERSON_ID
    export PERSON_EMAIL
    # only the Person endpoints served by the KITS EXTERNAL gateway, see person
    # NOTE: confirm 404s unless personId is the token user's, so seed it (and their email) as examples
    mutations='. |
.paths |= with_entries(select(.key == "/person/{personId}/{email}/confirm" or .key == "/verify-email/{digitalContactPartyId}")) |
.paths["/person/{personId}/{email}/confirm"].get.parameters[0].schema.examples = [env(PERSON_ID)] |
.paths["/person/{personId}/{email}/confirm"].get.parameters[1].schema.examples = [strenv(PERSON_EMAIL), "contract-test@example.com"]'
    gateway="kits-external"
    ;;
  perm | permissions )
    schema="kits-v1/permissions"
    resolve_defra_id_token
    export PERMISSIONS_ORG_ID="${ORG_ID:-${CONTRACT_PERMISSIONS_ORG_ID}}"
    mutations='. |
.paths["/SitiAgriApi/authorisation/organisation/{orgId}/byFunction"].get.parameters[0].schema.examples = [env(PERMISSIONS_ORG_ID)]'
    gateway="kits-external"
    ;;
  # Hitachi API
  pd | payments )
    schema="hitachi/payments"
    export PAYMENTS_SUPPLIER_ACCOUNTS=$( contract_list "${CONTRACT_PAYMENTS_SUPPLIER_ACCOUNTS}" string )
    mutations='. |
.components.schemas.PaymentsRequest.properties.payment.properties.SupplierAccount.examples = env(PAYMENTS_SUPPLIER_ACCOUNTS)'
    gateway="hitachi"
    ;;
  *)
    echo "ERROR: Invalid argument: $1" 1>&2
    usage
    exit 1
esac

# mutate target schema - NOTE: the use of `tee` is intentional!!
yq eval -o=json -- "${mutations}" ${rootDir}/src/routes/${schema}-schema.oas.yml \
  | tee ./tmp/schema.json > /dev/null
if [ -n "${search_examples_mutations}" ]; then
  yq eval -o=json -- "${search_examples_mutations}" ./tmp/schema.json \
    | tee ./tmp/search-examples-schema.json > /dev/null
fi
if [ -n "${missing_person_mutations}" ]; then
  yq eval -o=json -- "${missing_person_mutations}" ./tmp/schema.json \
    | tee ./tmp/missing-person-schema.json > /dev/null
fi

# use the same schemathesis version as the contract tests against the mock
schemathesis_image=$( yq '.services.contract-tests.image' "${baseDir}/compose.yml" )

# run schemathesis tests
if [ "${gateway}" = "kits-internal" ]; then # KITS internal gateway
  # the developer API key is only needed for the default (ephemeral) URL
  if [ -z "${CDP_API_KEY}" ] && [ -z "${KITS_INTERNAL_URL}" ]; then
    echo "ERROR: CDP_API_KEY environment variable is not set" 1>&2
    usage
    exit 1
  fi
  api_key_header=()
  if [ -n "${CDP_API_KEY}" ]; then
    api_key_header=(--header "x-api-key: ${CDP_API_KEY}")
  fi
  # NOTE: endpoint-specific check exclusions are configured in schemathesis.toml
  kits_internal_url="${KITS_INTERNAL_URL:-https://ephemeral-protected.api.dev.cdp-int.defra.cloud/fcp-dal-upstream-services-mock/proxy/internal/extapi}"
  # where schemathesis finds the run's files: ./tmp is mounted at /tmp in docker
  if [ "${CONTRACT_RUNNER:-docker}" = "local" ]; then
    work_dir="${baseDir}/tmp"
    allure_dir="${CONTRACT_ALLURE_DIR}"
  else
    work_dir=/tmp
    allure_dir="${CONTRACT_ALLURE_DIR:+/allure-results}"
  fi
  allure_options=()
  if [ -n "${allure_dir}" ]; then
    allure_options=(--report allure --report-allure-path "${allure_dir}")
  fi
  # usage: run_kits_internal REPORT_NAME [SCHEMATHESIS_RUN_OPTION...]
  # set SCHEMA_FILE to test a schema other than ${work_dir}/schema.json
  run_kits_internal() {
    local report_name="$1"
    # drop REPORT_NAME, leaving only the schemathesis options in "$@"
    shift
    local run_options=(
      run "${SCHEMA_FILE:-${work_dir}/schema.json}"
        --header "email: ${TEST_USER_EMAIL:-testuser01@defra.gov.uk}"
        "${api_key_header[@]}"
        --exclude-checks=unsupported_method,not_a_server_error
        --report-vcr-path "${work_dir}/${report_name}"
        "${allure_options[@]}"
        --url "${kits_internal_url}"
        "$@"
    )
    if [ "${CONTRACT_RUNNER:-docker}" = "local" ]; then
      # run from ./tmp, which is cleaned up, as schemathesis keeps a .schemathesis cache where it runs
      ( cd "${work_dir}" && PYTHONPATH="${baseDir}${PYTHONPATH:+:${PYTHONPATH}}" SCHEMATHESIS_HOOKS=hooks \
        schemathesis --config-file "${baseDir}/schemathesis.toml" "${run_options[@]}" )
    else
      docker run --rm --network=host --pull always \
        -v ${baseDir}/tmp:/tmp \
        -v ${baseDir}/schemathesis.toml:/tmp/schemathesis.toml:ro \
        -v ${baseDir}/hooks.py:/app/hooks.py:ro \
        ${CONTRACT_ALLURE_DIR:+-v "${CONTRACT_ALLURE_DIR}:/allure-results"} \
        -e SCHEMATHESIS_HOOKS=hooks \
        -e CONTRACT_WRITE_PERSON_ID \
        -e CONTRACT_MISSING_PERSON_ID \
        -e PERSON_SEARCH_EXPECTED \
        -e ORG_SEARCH_EXPECTED \
        "${schemathesis_image}" \
          --config-file /tmp/schemathesis.toml \
          "${run_options[@]}"
    fi
  }

  if [ -n "${missing_person_operation}" ]; then
    # the person must not exist, or the examples would overwrite their details
    missing_person_status=$( curl --silent --output /dev/null --write-out '%{http_code}' \
      --header "email: ${TEST_USER_EMAIL:-testuser01@defra.gov.uk}" \
      "${api_key_header[@]}" \
      "${kits_internal_url}/person/${CONTRACT_MISSING_PERSON_ID}/summary" )
    if [ "${missing_person_status}" != "404" ]; then
      echo "ERROR: GET /person/${CONTRACT_MISSING_PERSON_ID}/summary returned ${missing_person_status}, not 404;" 1>&2
      echo "       set CONTRACT_MISSING_PERSON_ID to a personId that doesn't exist" 1>&2
      exit 1
    fi
  fi

  if [ -n "${write_operations}" ]; then
    # two passes, so the operations that write upstream only get the examples phase
    result=0
    if [ -n "${missing_person_operation}" ]; then
      echo "Checking ${missing_person_operation} for a person that doesn't exist (examples phase only)..."
      SCHEMA_FILE="${work_dir}/missing-person-schema.json" run_kits_internal missing-person-vcr.yaml \
        --include-operation-id "${missing_person_operation}" --phases examples || result=1
    fi
    if [ "${skip_write_operations}" = true ]; then
      echo "SKIPPED: the operations that write upstream, as the CONTRACT_WRITE_* environment" 1>&2
      echo "         variables are not set (see $0 help)" 1>&2
    else
      echo "Checking the operations that write upstream (examples phase only)..."
      run_kits_internal writes-vcr.yaml \
        --include-operation-id-regex "${write_operations}" --phases examples || result=1
    fi
    if [ -n "${search_examples_operation}" ]; then
      echo "Checking ${search_examples_operation}'s request examples as written (examples phase only)..."
      SCHEMA_FILE="${work_dir}/search-examples-schema.json" run_kits_internal search-examples-vcr.yaml \
        --include-operation-id "${search_examples_operation}" --phases examples || result=1
    fi
    echo "Checking the other operations (all phases)..."
    run_kits_internal reads-vcr.yaml --exclude-operation-id-regex "${write_operations}" || result=1
    exit ${result}
  else
    run_kits_internal vcr.yaml
  fi

elif [ "${gateway}" = "kits-external" ]; then # KITS EXTERNAL gateway
  if [ -z "${CDP_API_KEY}" ]; then
    echo "ERROR: CDP_API_KEY environment variable is not set" 1>&2
    usage
    exit 1
  fi
  if [ -z "${DEFRA_ID_CRN}" ]; then
    echo "ERROR: DEFRA_ID_CRN is not set and could not be derived from the Defra ID token" 1>&2
    usage
    exit 1
  fi

  # NOTE: endpoint-specific check exclusions are configured in schemathesis.toml
  # NOTE: the KITS external gateway expects the RAW Defra ID JWT in Authorization without `Bearer` prefix
  docker run --rm --network=host --pull always \
    -v ${baseDir}/tmp:/tmp \
    -v ${baseDir}/schemathesis.toml:/tmp/schemathesis.toml:ro \
    "${schemathesis_image}" \
      --config-file /tmp/schemathesis.toml \
      run /tmp/schema.json \
        --header "x-api-key: ${CDP_API_KEY}" \
        --header "Authorization: ${DEFRA_ID_TOKEN}" \
        --header "crn: ${DEFRA_ID_CRN}" \
        --exclude-checks=unsupported_method,not_a_server_error \
        --report-vcr-path /tmp/vcr.yaml \
        --url "${KITS_EXTERNAL_URL}"

else # hitachi
  if [ -z "${HITACHI_CLIENT_SECRET}" ]; then
    echo "ERROR: HITACHI_CLIENT_SECRET environment variable is not set" 1>&2
    usage
    exit 1
  fi

  HITACHI_TOKEN=$( curl --silent --request POST \
    --url https://login.microsoftonline.com/6f504113-6b64-43f2-ade9-242e05780007/oauth2/token \
    --header 'content-type: application/x-www-form-urlencoded' \
    --data grant_type=client_credentials \
    --data client_id=ef36f4e7-126d-46df-bc9b-c608a4b1e8fe \
    --data "client_secret=${HITACHI_CLIENT_SECRET}" \
    --data resource=https://orgcf202fa2.operations.eu.dynamics.com \
    | jq -r '.access_token' )

  # check the token looks good
  if [ "${HITACHI_TOKEN}" = "null" ]; then
    echo "ERROR: HITACHI_TOKEN was not generated correctly, check the secret is correct" 1>&2
    usage
    exit 1
  fi

  docker run --rm --network=host --pull always \
    -v ${baseDir}/tmp:/tmp \
    "${schemathesis_image}" \
      run /tmp/schema.json \
        --exclude-checks=unsupported_method,not_a_server_error \
        --header "Authorization: Bearer ${HITACHI_TOKEN}" \
        --report-vcr-path /tmp/vcr.yaml \
        --url "${HITACHI_URL:-https://orgcf202fa2.operations.eu.dynamics.com/api}"
fi
