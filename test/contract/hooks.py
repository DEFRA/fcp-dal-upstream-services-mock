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


def expected_search_phrases(search_field_type):
  """The phrases the run expects upstream to find someone for, by searchFieldType."""
  try:
    expected = json.loads(os.environ.get("PERSON_SEARCH_EXPECTED") or "{}")
  except ValueError:
    return []
  return expected.get(search_field_type, []) if isinstance(expected, dict) else []


@schemathesis.check
def person_search_finds_expected(ctx, response, case):
  """Check that upstream finds someone for each search value the run was given."""
  if case.method.upper() != "POST" or case.operation.path != "/person/search":
    return True

  # only the request examples carry the values exactly as given
  if case.meta is None or case.meta.phase.name != "examples":
    return True

  body = case.body
  if not isinstance(body, dict) or not isinstance(body.get("searchFieldType"), str):
    return True

  search_field_type = body["searchFieldType"].strip().upper()
  if str(body.get("primarySearchPhrase")) not in expected_search_phrases(search_field_type):
    return True

  if response.status_code != 200:
    raise AssertionError(
      f"Expected a 200 for a {search_field_type} search, got a {response.status_code}"
    )

  if response.json()["_page"]["totalElements"] < 1:
    raise AssertionError(f"Expected a {search_field_type} search to find someone")

  return None
