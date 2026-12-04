import json
import os
import time

import schemathesis
from schemathesis import checks


def is_future_date_of_birth(body):
  if not isinstance(body, dict):
    return False

  dob = body.get("dateOfBirth")

  if isinstance(dob, str):
    try:
      dob = int(dob)
    except ValueError:
      return False

  if isinstance(dob, bool) or not isinstance(dob, (int, float)):
    return False

  now_ms = time.time_ns() // 1_000_000
  return dob >= now_ms


def is_missing_a_name(body):
  return isinstance(body, dict) and any(
    body.get(name) in (None, "") for name in ("firstName", "lastName")
  )


def known_person_exists(case):
  """Whether upstream has the person the request is for, when the run says so, otherwise None."""
  person_id = str((case.path_parameters or {}).get("personId"))
  for name, exists in (("CONTRACT_WRITE_PERSON_ID", True), ("CONTRACT_MISSING_PERSON_ID", False)):
    if os.environ.get(name) and person_id == os.environ[name]:
      return exists
  return None


def expected_update_status(body, person_exists):
  """The status upstream gives an update request, checking in the order it does."""
  if not isinstance(body, dict):
    return 400
  if not person_exists:
    return 404
  if is_missing_a_name(body) or is_future_date_of_birth(body):
    return 422
  return 204


@schemathesis.check
def person_update_data_acceptance(ctx, response, case):
  """Check the exact status for a person whose existence the run knows, otherwise account for
  the dateOfBirth constraint not expressible in OpenAPI, and the request examples that
  schemathesis sends as positive cases although upstream rejects them."""
  if case.method.upper() != "PUT" or case.operation.path != "/person/{personId}":
    return True

  if case.meta is None or not case.meta.generation.mode.is_positive:
    return True

  # against upstream, the run says whether the person exists, so the exact status is known
  person_exists = known_person_exists(case)
  if person_exists is not None:
    expected = expected_update_status(case.body, person_exists)
    if response.status_code == expected:
      return None

    raise AssertionError(f"Expected a {expected}, got a {response.status_code}")

  # upstream can't map a body that isn't an object, even for an unknown person
  if not isinstance(case.body, dict):
    if response.status_code == 400:
      return None

    raise AssertionError("A body that isn't an object should have been rejected with a 400")

  # upstream looks up the person before checking the names
  if is_missing_a_name(case.body):
    if response.status_code in (404, 422):
      return None

    raise AssertionError("A body without both names should have been rejected with a 422")

  if is_future_date_of_birth(case.body):
    if response.status_code == 422:
      return None

    if 200 <= response.status_code < 300:
      raise AssertionError("Future date of birth should have been rejected")

  return checks.positive_data_acceptance(ctx, response, case)


# the searches, and the environment variable naming the values each run expects upstream to find
SEARCH_EXPECTED_VARIABLES = {
  "/person/search": "PERSON_SEARCH_EXPECTED",
  "/organisation/search": "ORG_SEARCH_EXPECTED",
}


def expected_search_phrases(path, search_field_type):
  """The phrases the run expects upstream to find matches for, by search and searchFieldType."""
  try:
    expected = json.loads(os.environ.get(SEARCH_EXPECTED_VARIABLES[path]) or "{}")
  except ValueError:
    return []
  return expected.get(search_field_type, []) if isinstance(expected, dict) else []


def normalise_postcode(postcode):
  return "".join(str(postcode or "").split()).upper()


def org_search_result_mismatch(search_field_type, phrase, page, results):
  """Why the results of an organisation search for a given value don't match it, or None if they do."""
  total = page["totalElements"]
  if search_field_type == "SBI":
    if total != 1 or phrase not in [str(results[0].get("sbi"))] + [str(sbi) for sbi in results[0].get("additionalSbiIds") or []]:
      return f"Expected the one organisation with that SBI, got {total} results"
  elif search_field_type == "BUSINESS_NAME":
    if total < 1 or any(not str(r.get("name")).lower().startswith(phrase.lower()) for r in results):
      return "Expected organisations whose name starts with that, and nothing else"
  elif search_field_type == "BUSINESS_POSTCODE":
    if total < 1 or any(
        normalise_postcode((r.get("address") or {}).get("postalCode")) != normalise_postcode(phrase)
        for r in results
    ):
      return "Expected organisations with that postcode, and nothing else"
  elif search_field_type in ("VENDOR_NUMBER", "TRADER_NUMBER"):
    # the results don't include the numbers, and upstream also returns an organisation without the
    # vendor number searched for (see schemathesis.toml), so only a match is expected
    if total < 1:
      return "Expected at least one organisation"
  return None


def search_result_mismatch(search_field_type, phrase, page, results):
  """Why the results of a person search for a given value don't match it, or None if they do."""
  total = page["totalElements"]
  if search_field_type == "CUSTOMER_REFERENCE":
    if total != 1 or results[0].get("customerReference") != phrase:
      return f"Expected the one person with that CRN, got {total} results"
  elif search_field_type == "PERSONAL_IDENTIFIER":
    if total != 1 or phrase not in (results[0].get("personalIdentifiers") or []):
      return f"Expected the one person with that personal identifier, got {total} results"
  elif search_field_type == "CUSTOMER_POSTCODE":
    if total < 1 or any(
        normalise_postcode((r.get("primaryAddress") or {}).get("postalCode")) != normalise_postcode(phrase)
        for r in results
    ):
      return "Expected people with that postcode, and nobody else"
  elif search_field_type == "CUSTOMER_NAME":
    if total < 1 or any(phrase.lower() not in str(r.get("fullName")).lower() for r in results):
      return "Expected people with that surname, and nobody else"
  return None


# the shortest primarySearchPhrase upstream accepts for each searchFieldType
SEARCH_PHRASE_MIN_LENGTHS = {
  "CUSTOMER_REFERENCE": 10,
  "PERSONAL_IDENTIFIER": 9,
  "CUSTOMER_NAME": 1,
  "CUSTOMER_POSTCODE": 5,
  "VENDOR_NUMBER": 6,
  "TRADER_NUMBER": 6,
  # the organisation search's types, which upstream accepts with that search's lengths, but finds
  # nobody by
  "SBI": 9,
  "BUSINESS_NAME": 2,
  "BUSINESS_POSTCODE": 5,
}
# the types each search accepts but finds nothing by
UNMATCHED_SEARCH_FIELD_TYPES = {
  "/person/search": {"SBI", "BUSINESS_NAME", "BUSINESS_POSTCODE"},
  "/organisation/search": {"CUSTOMER_REFERENCE", "PERSONAL_IDENTIFIER", "CUSTOMER_NAME", "CUSTOMER_POSTCODE"},
}

UNABLE_TO_PROCESS_JSON = (400, "Unable to process JSON")
LOGGED_ERROR = (500, "There was an error processing your request. It has been logged")
BAD_REQUEST = (400, "HTTP 400 Bad Request")


def phrase_text(phrase):
  """A phrase as upstream reads it, as text."""
  return str(phrase).lower() if isinstance(phrase, bool) else str(phrase)


def expected_search_response(body):
  """The status and message upstream gives a search request example, in the order it checks."""
  if not isinstance(body, dict):
    return UNABLE_TO_PROCESS_JSON

  search_field_type = body.get("searchFieldType")
  phrase = body.get("primarySearchPhrase")
  if search_field_type is not None and (
      not isinstance(search_field_type, str)
      or search_field_type.strip().upper() not in SEARCH_PHRASE_MIN_LENGTHS
  ):
    return UNABLE_TO_PROCESS_JSON
  if any(isinstance(value, (dict, list)) for value in (phrase, body.get("secondarySearchPhrase"))):
    return UNABLE_TO_PROCESS_JSON

  if search_field_type is None or phrase is None:
    return LOGGED_ERROR

  if len(phrase_text(phrase)) < SEARCH_PHRASE_MIN_LENGTHS[search_field_type.strip().upper()]:
    return BAD_REQUEST

  return (200, None)


@schemathesis.check
def search_examples(ctx, response, case):
  """Expect the exact response upstream gives each person or organisation search request example,
  and, against upstream, results that match each search value the run was given."""
  path = case.operation.path
  if case.method.upper() != "POST" or path not in SEARCH_EXPECTED_VARIABLES:
    return True

  if case.meta is None or not case.meta.generation.mode.is_positive:
    return True

  body = case.body
  search_field_type = str(body.get("searchFieldType", "")).strip().upper() if isinstance(body, dict) else ""
  status, message = expected_search_response(body)

  # generated cases follow the request schema, so only the request examples upstream rejects are
  # expected to be rejected, in whichever phase they're sent. the values of valid examples are only
  # exactly as given in the examples phase
  if status == 200 and case.meta.phase.name != "examples":
    return checks.positive_data_acceptance(ctx, response, case)

  if response.status_code != status:
    raise AssertionError(
      f"Expected a {status} for a {search_field_type} search example, got a {response.status_code}"
    )

  if message is not None:
    actual = str(response.json().get("message"))
    if not actual.startswith(message):
      raise AssertionError(f"Expected the message {message!r}, got {actual!r}")
    return None

  data = response.json()
  if search_field_type in UNMATCHED_SEARCH_FIELD_TYPES[path]:
    if data["_page"]["totalElements"] != 0:
      raise AssertionError(f"Expected nothing for a {search_field_type} search, got {data['_page']['totalElements']}")
    return None

  phrase = phrase_text(body.get("primarySearchPhrase"))
  if phrase not in expected_search_phrases(path, search_field_type):
    return None

  find_mismatch = org_search_result_mismatch if path == "/organisation/search" else search_result_mismatch
  mismatch = find_mismatch(search_field_type, phrase, data["_page"], data["_data"])
  if mismatch:
    raise AssertionError(f"{mismatch} for a {search_field_type} search")

  return None


# upstream's waf and web server answer some errors with an html page, and the person update answers
# a body it can't map with an empty octet-stream; the schemas describe both as strings, so read them
# as text, otherwise schemathesis skips validating those responses
@schemathesis.deserializer("text/html", "application/octet-stream")
def deserialize_as_text(_ctx, response):
  return response.content.decode(response.encoding or "utf-8")
