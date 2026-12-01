import json
import os
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch
from hooks import person_search_finds_expected, person_update_data_acceptance

class PersonUpdateDataAcceptanceTest(unittest.TestCase):
  NOW = 1700000000000
  PAST = NOW - 1
  FUTURE = NOW + 1
  NAMES = {"firstName": "A", "lastName": "B"}
  PERSON_ID = 5005
  WRITE_PERSON_ID = 5006
  MISSING_PERSON_ID = 5007

  def setUp(self):
    self.ctx = Mock()
    self.case = SimpleNamespace(
      method="PUT",
      operation=SimpleNamespace(path="/person/{personId}"),
      path_parameters={"personId": self.PERSON_ID},
      meta=SimpleNamespace(
        generation=SimpleNamespace(
          mode=SimpleNamespace(is_positive=True)
        )
      ),
      body={"firstName": "A", "lastName": "B", "dateOfBirth": self.PAST},
    )
    self.response = SimpleNamespace(status_code=204)

    self.enterContext(
      patch("hooks.time.time_ns", return_value=self.NOW * 1_000_000)
    )

    self.enterContext(patch.dict("hooks.os.environ", clear=True))

    self.builtin_check = self.enterContext(
      patch("hooks.checks.positive_data_acceptance", create=True)
    )

  def set_known_person_ids(self):
    os.environ["CONTRACT_WRITE_PERSON_ID"] = str(self.WRITE_PERSON_ID)
    os.environ["CONTRACT_MISSING_PERSON_ID"] = str(self.MISSING_PERSON_ID)

  def check(self):
    return person_update_data_acceptance(
      self.ctx, self.response, self.case
    )

  def test_rejected_future_dates_are_accepted(self):
    for dob in (self.NOW, self.FUTURE, str(self.FUTURE)):
      with self.subTest(dob=dob):
        self.case.body = {**self.NAMES, "dateOfBirth": dob}
        self.response.status_code = 422

        self.assertIsNone(self.check())
        self.builtin_check.assert_not_called()

  def test_accepted_future_dates_raise_failure(self):
    for status in (200, 204):
      with self.subTest(status=status):
        self.case.body = {**self.NAMES, "dateOfBirth": self.FUTURE}
        self.response.status_code = status

        with self.assertRaisesRegex(
          AssertionError,
          "Future date of birth should have been rejected",
        ):
          self.check()

        self.builtin_check.assert_not_called()

  def test_other_dates_delegate_to_builtin_check(self):
    for body in (
        {"dateOfBirth": self.PAST},
        {"dateOfBirth": str(self.PAST)},
        {"dateOfBirth": None},
        {"dateOfBirth": ""},
        {"dateOfBirth": "invalid"},
        {"dateOfBirth": True},
        {"dateOfBirth": []},
    ):
      with self.subTest(body=body):
        self.builtin_check.reset_mock()
        self.case.body = {**self.NAMES, **body}
        self.assertIs(self.check(), self.builtin_check.return_value)
        self.builtin_check.assert_called_once_with(
          self.ctx, self.response, self.case
        )

  def test_future_date_with_not_found_delegates(self):
    self.case.body = {**self.NAMES, "dateOfBirth": self.FUTURE}
    self.response.status_code = 404

    for result in (None, True):
      with self.subTest(result=result):
        self.builtin_check.reset_mock()
        self.builtin_check.return_value = result

        self.assertIs(self.check(), result)
        self.builtin_check.assert_called_once_with(
          self.ctx, self.response, self.case
        )

  def test_builtin_check_failure_is_propagated(self):
    self.response.status_code = 422
    self.builtin_check.side_effect = AssertionError(
      "Valid data should have been accepted"
    )

    with self.assertRaisesRegex(
      AssertionError, "Valid data should have been accepted"
    ):
      self.check()

  def test_non_object_bodies_must_be_rejected_with_400(self):
    for body in (None, [], "x", 1):
      with self.subTest(body=body):
        self.case.body = body
        self.response.status_code = 400
        self.assertIsNone(self.check())

        for status in (204, 404, 422):
          self.response.status_code = status
          with self.assertRaisesRegex(AssertionError, "rejected with a 400"):
            self.check()

    self.builtin_check.assert_not_called()

  def test_bodies_missing_a_name_must_be_rejected_with_422_or_404(self):
    for body in (
        {},
        {"lastName": "B"},
        {"firstName": "A"},
        {"firstName": "", "lastName": "B"},
        {"firstName": "A", "lastName": None},
    ):
      with self.subTest(body=body):
        self.case.body = body
        for status in (404, 422):
          self.response.status_code = status
          self.assertIsNone(self.check())

        for status in (204, 400):
          self.response.status_code = status
          with self.assertRaisesRegex(AssertionError, "rejected with a 422"):
            self.check()

    self.builtin_check.assert_not_called()

  def test_negative_cases_are_ignored(self):
    self.case.meta.generation.mode.is_positive = False
    self.assertIs(self.check(), True)
    self.builtin_check.assert_not_called()

  def test_unrelated_methods_are_ignored(self):
    self.case.method = "POST"
    self.assertIs(self.check(), True)
    self.builtin_check.assert_not_called()

  def test_unrelated_paths_are_ignored(self):
    self.case.operation.path = "/organisation/{organisationId}"
    self.assertIs(self.check(), True)
    self.builtin_check.assert_not_called()

  def test_missing_metadata_is_ignored(self):
    self.case.meta = None
    self.assertIs(self.check(), True)
    self.builtin_check.assert_not_called()

  def test_known_people_must_get_the_exact_status(self):
    for person_id, body, expected in (
        (self.WRITE_PERSON_ID, {**self.NAMES, "dateOfBirth": self.PAST}, 204),
        (self.WRITE_PERSON_ID, {"lastName": "B"}, 422),
        (self.WRITE_PERSON_ID, {**self.NAMES, "dateOfBirth": self.FUTURE}, 422),
        (self.WRITE_PERSON_ID, [], 400),
        (self.MISSING_PERSON_ID, {**self.NAMES}, 404),
        (self.MISSING_PERSON_ID, {"lastName": "B"}, 404),
        (self.MISSING_PERSON_ID, [], 400),
    ):
      with self.subTest(person_id=person_id, body=body):
        # arrange
        self.set_known_person_ids()
        self.case.path_parameters = {"personId": person_id}
        self.case.body = body

        for status in (204, 400, 404, 422):
          self.response.status_code = status

          # act / assert
          if status == expected:
            self.assertIsNone(self.check())
          else:
            with self.assertRaisesRegex(AssertionError, f"Expected a {expected}"):
              self.check()

    self.builtin_check.assert_not_called()

  def test_other_people_fall_back_when_the_ids_are_known(self):
    # arrange
    self.set_known_person_ids()
    self.response.status_code = 404

    # act / assert
    self.assertIs(self.check(), self.builtin_check.return_value)
    self.builtin_check.assert_called_once_with(self.ctx, self.response, self.case)


class PersonSearchFindsExpectedTest(unittest.TestCase):
  CRN = "9500001000"

  def setUp(self):
    self.ctx = Mock()
    self.case = SimpleNamespace(
      method="POST",
      operation=SimpleNamespace(path="/person/search"),
      meta=SimpleNamespace(phase=SimpleNamespace(name="examples")),
      body={"searchFieldType": "CUSTOMER_REFERENCE", "primarySearchPhrase": self.CRN},
    )
    self.response = Mock(status_code=200)
    self.response.json.return_value = {"_page": {"totalElements": 1}}
    self.enterContext(patch.dict("hooks.os.environ", clear=True))
    os.environ["PERSON_SEARCH_EXPECTED"] = json.dumps(
      {"CUSTOMER_REFERENCE": [self.CRN], "CUSTOMER_NAME": []}
    )

  def check(self):
    return person_search_finds_expected(self.ctx, self.response, self.case)

  def test_expected_values_that_find_someone_pass(self):
    for search_field_type in ("CUSTOMER_REFERENCE", " customer_reference "):
      with self.subTest(search_field_type=search_field_type):
        # arrange
        self.case.body = {**self.case.body, "searchFieldType": search_field_type}

        # act / assert
        self.assertIsNone(self.check())

  def test_expected_values_must_find_someone(self):
    # arrange
    self.response.json.return_value = {"_page": {"totalElements": 0}}

    # act / assert
    with self.assertRaisesRegex(AssertionError, "to find someone"):
      self.check()

  def test_expected_values_must_get_a_200(self):
    for status in (400, 404, 500):
      with self.subTest(status=status):
        # arrange
        self.response.status_code = status

        # act / assert
        with self.assertRaisesRegex(AssertionError, f"Expected a 200 .* got a {status}"):
          self.check()

  def test_other_cases_are_ignored(self):
    for name, change in (
        ("another phrase", {"body": {"searchFieldType": "CUSTOMER_REFERENCE", "primarySearchPhrase": "9999999999"}}),
        ("a type without expected values", {"body": {"searchFieldType": "CUSTOMER_NAME", "primarySearchPhrase": self.CRN}}),
        ("a body that isn't an object", {"body": []}),
        ("a fuzzed case", {"meta": SimpleNamespace(phase=SimpleNamespace(name="fuzzing"))}),
        ("missing metadata", {"meta": None}),
        ("another operation", {"operation": SimpleNamespace(path="/organisation/search")}),
    ):
      with self.subTest(name=name):
        # arrange
        case = SimpleNamespace(**{**vars(self.case), **change})
        self.response.json.return_value = {"_page": {"totalElements": 0}}

        # act / assert
        self.assertIs(person_search_finds_expected(self.ctx, self.response, case), True)

  def test_nothing_is_expected_without_the_environment_variable(self):
    # arrange
    del os.environ["PERSON_SEARCH_EXPECTED"]
    self.response.json.return_value = {"_page": {"totalElements": 0}}

    # act / assert
    self.assertIs(self.check(), True)
