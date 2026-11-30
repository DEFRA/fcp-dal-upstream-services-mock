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


@schemathesis.check
def person_update_data_acceptance(ctx, response, case):
  """Account for the dateOfBirth constraint not expressible in OpenAPI, and the request
  examples that schemathesis sends as positive cases although upstream rejects them."""
  if case.method.upper() != "PUT" or case.operation.path != "/person/{personId}":
    return True

  if case.meta is None or not case.meta.generation.mode.is_positive:
    return True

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
