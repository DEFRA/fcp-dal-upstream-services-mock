import json
import os
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch
from hooks import deserialize_as_text, person_update_data_acceptance, search_examples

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


class PersonSearchExamplesTest(unittest.TestCase):
  CRN = "9500001000"
  PERSONAL_ID = "812345678"

  def setUp(self):
    self.ctx = Mock()
    self.case = SimpleNamespace(
      method="POST",
      operation=SimpleNamespace(path="/person/search"),
      meta=SimpleNamespace(
        phase=SimpleNamespace(name="examples"),
        generation=SimpleNamespace(mode=SimpleNamespace(is_positive=True)),
      ),
      body={"searchFieldType": "CUSTOMER_REFERENCE", "primarySearchPhrase": self.CRN},
    )
    self.response = Mock(status_code=200)
    self.respond_with([{"customerReference": self.CRN}])
    self.builtin_check = self.enterContext(
      patch("hooks.checks.positive_data_acceptance", create=True)
    )
    self.enterContext(patch.dict("hooks.os.environ", clear=True))
    os.environ["PERSON_SEARCH_EXPECTED"] = json.dumps({
      "CUSTOMER_REFERENCE": [self.CRN],
      "PERSONAL_IDENTIFIER": [self.PERSONAL_ID],
      "CUSTOMER_NAME": ["Smi"],
      "CUSTOMER_POSTCODE": ["TE1 2ST"],
    })

  def respond_with(self, results, total=None):
    self.response.json.return_value = {
      "_data": results,
      "_page": {"totalElements": len(results) if total is None else total},
    }

  def search(self, search_field_type, phrase):
    self.case.body = {"searchFieldType": search_field_type, "primarySearchPhrase": phrase}

  def check(self, case=None):
    return search_examples(self.ctx, self.response, case or self.case)

  def test_matching_results_pass(self):
    for search_field_type, phrase, results in (
        (" customer_reference ", self.CRN, [{"customerReference": self.CRN}]),
        ("PERSONAL_IDENTIFIER", self.PERSONAL_ID, [{"personalIdentifiers": ["x", self.PERSONAL_ID]}]),
        ("CUSTOMER_NAME", "Smi", [{"fullName": "A Smith"}, {"fullName": "B SMITHSON"}]),
        ("CUSTOMER_POSTCODE", "TE1 2ST", [{"primaryAddress": {"postalCode": "te12st"}}]),
    ):
      with self.subTest(search_field_type=search_field_type):
        # arrange
        self.search(search_field_type, phrase)
        self.respond_with(results)

        # act / assert
        self.assertIsNone(self.check())

  def test_results_must_match_the_value_searched_for(self):
    for search_field_type, phrase, results in (
        ("CUSTOMER_REFERENCE", self.CRN, []),
        ("CUSTOMER_REFERENCE", self.CRN, [{"customerReference": "9500002000"}]),
        ("CUSTOMER_REFERENCE", self.CRN, [{"customerReference": self.CRN}, {"customerReference": self.CRN}]),
        ("PERSONAL_IDENTIFIER", self.PERSONAL_ID, [{"personalIdentifiers": ["x"]}]),
        ("CUSTOMER_NAME", "Smi", []),
        ("CUSTOMER_NAME", "Smi", [{"fullName": "A Smith"}, {"fullName": "B Jones"}]),
        ("CUSTOMER_POSTCODE", "TE1 2ST", []),
        ("CUSTOMER_POSTCODE", "TE1 2ST", [{"primaryAddress": {"postalCode": "TE1 2SU"}}]),
        ("CUSTOMER_POSTCODE", "TE1 2ST", [{"primaryAddress": None}]),
    ):
      with self.subTest(search_field_type=search_field_type, results=results):
        # arrange
        self.search(search_field_type, phrase)
        self.respond_with(results)

        # act / assert
        with self.assertRaisesRegex(AssertionError, "Expected"):
          self.check()

  def test_organisation_search_types_must_find_nobody(self):
    for search_field_type, phrase in (("SBI", "850000001"), ("BUSINESS_NAME", "Farm"), (" business_postcode ", "TE1 2ST")):
      with self.subTest(search_field_type=search_field_type):
        # arrange
        self.search(search_field_type, phrase)
        self.respond_with([])

        # act / assert
        self.assertIsNone(self.check())

        # arrange
        self.respond_with([{"id": 1}])

        # act / assert
        with self.assertRaisesRegex(AssertionError, "Expected nothing"):
          self.check()

  def test_valid_examples_must_get_a_200(self):
    for body in (
        {"searchFieldType": "CUSTOMER_REFERENCE", "primarySearchPhrase": self.CRN},
        {"searchFieldType": "VENDOR_NUMBER", "primarySearchPhrase": "123456"},
        {"searchFieldType": "CUSTOMER_NAME", "primarySearchPhrase": "made up"},
    ):
      for status in (400, 404, 500):
        with self.subTest(body=body, status=status):
          # arrange
          self.case.body = body
          self.response.status_code = status

          # act / assert
          with self.assertRaisesRegex(AssertionError, f"Expected a 200 .* got a {status}"):
            self.check()

  def test_rejected_examples_must_get_their_exact_response(self):
    for body, status, message in (
        ([], 400, "Unable to process JSON"),
        ({"searchFieldType": "BOGUS", "primarySearchPhrase": "1"}, 400, "Unable to process JSON"),
        ({"searchFieldType": " ", "primarySearchPhrase": self.CRN}, 400, "Unable to process JSON"),
        ({"primarySearchPhrase": {"a": 1}}, 400, "Unable to process JSON"),
        ({"searchFieldType": "CUSTOMER_NAME", "primarySearchPhrase": "Smi", "secondarySearchPhrase": []}, 400, "Unable to process JSON"),
        ({"searchFieldType": "CUSTOMER_REFERENCE"}, 500, "There was an error processing your request. It has been logged (ID 1)."),
        ({"primarySearchPhrase": self.CRN}, 500, "There was an error processing your request. It has been logged (ID 1)."),
        ({"searchFieldType": "CUSTOMER_REFERENCE", "primarySearchPhrase": "12345678"}, 400, "HTTP 400 Bad Request"),
        ({"searchFieldType": "CUSTOMER_REFERENCE", "primarySearchPhrase": True}, 400, "HTTP 400 Bad Request"),
        ({"searchFieldType": "SBI", "primarySearchPhrase": "85000000"}, 400, "HTTP 400 Bad Request"),
        ({"searchFieldType": "BUSINESS_NAME", "primarySearchPhrase": "a"}, 400, "HTTP 400 Bad Request"),
        ({"searchFieldType": "BUSINESS_POSTCODE", "primarySearchPhrase": True}, 400, "HTTP 400 Bad Request"),
    ):
      with self.subTest(body=body):
        # arrange
        self.case.body = body
        self.response.status_code = status
        self.response.json.return_value = {"code": status, "message": message}

        # act / assert
        self.assertIsNone(self.check())

        self.response.status_code = 200 if status != 200 else 400
        with self.assertRaisesRegex(AssertionError, f"Expected a {status}"):
          self.check()

        self.response.status_code = status
        self.response.json.return_value = {"code": status, "message": "something else"}
        with self.assertRaisesRegex(AssertionError, "Expected the message"):
          self.check()

  def test_valid_examples_without_given_values_only_need_a_200(self):
    for environ in ({}, {"PERSON_SEARCH_EXPECTED": "{}"}):
      with self.subTest(environ=environ):
        # arrange
        os.environ.clear()
        os.environ.update(environ)
        self.search("CUSTOMER_REFERENCE", self.CRN)
        self.respond_with([])

        # act / assert
        self.assertIsNone(self.check())

  def test_valid_cases_in_other_phases_delegate_to_builtin_check(self):
    # arrange
    self.case.meta.phase.name = "fuzzing"

    # act / assert
    self.assertIs(self.check(), self.builtin_check.return_value)
    self.builtin_check.assert_called_once_with(self.ctx, self.response, self.case)

  def test_rejected_examples_are_checked_in_any_phase(self):
    # arrange
    self.case.meta.phase.name = "coverage"
    self.search("CUSTOMER_REFERENCE", "12345678")
    self.response.status_code = 400
    self.response.json.return_value = {"code": 400, "message": "HTTP 400 Bad Request"}

    # act / assert
    self.assertIsNone(self.check())
    self.response.status_code = 200
    with self.assertRaisesRegex(AssertionError, "Expected a 400"):
      self.check()
    self.builtin_check.assert_not_called()

  def test_other_cases_are_ignored(self):
    self.response.status_code = 500
    for name, change in (
        ("a negative case", {"meta": SimpleNamespace(phase=SimpleNamespace(name="examples"), generation=SimpleNamespace(mode=SimpleNamespace(is_positive=False)))}),
        ("missing metadata", {"meta": None}),
        ("another operation", {"operation": SimpleNamespace(path="/person/{personId}")}),
        ("another method", {"method": "GET"}),
    ):
      with self.subTest(name=name):
        # arrange
        case = SimpleNamespace(**{**vars(self.case), **change})

        # act / assert
        self.assertIs(self.check(case), True)

    self.builtin_check.assert_not_called()


class OrganisationSearchExamplesTest(unittest.TestCase):
  SBI = "850000011"

  def setUp(self):
    self.ctx = Mock()
    self.case = SimpleNamespace(
      method="POST",
      operation=SimpleNamespace(path="/organisation/search"),
      meta=SimpleNamespace(
        phase=SimpleNamespace(name="examples"),
        generation=SimpleNamespace(mode=SimpleNamespace(is_positive=True)),
      ),
      body={"searchFieldType": "SBI", "primarySearchPhrase": self.SBI},
    )
    self.response = Mock(status_code=200)
    self.builtin_check = self.enterContext(
      patch("hooks.checks.positive_data_acceptance", create=True)
    )
    self.enterContext(patch.dict("hooks.os.environ", clear=True))
    os.environ["ORG_SEARCH_EXPECTED"] = json.dumps({
      "SBI": [self.SBI],
      "BUSINESS_NAME": ["Acm"],
      "BUSINESS_POSTCODE": ["TE1 2ST"],
      "VENDOR_NUMBER": ["123456"],
      "TRADER_NUMBER": ["654321"],
    })
    # the person search's values don't apply to the organisation search
    os.environ["PERSON_SEARCH_EXPECTED"] = json.dumps({"SBI": ["899999999"]})

  def respond_with(self, results):
    self.response.json.return_value = {"_data": results, "_page": {"totalElements": len(results)}}

  def search(self, search_field_type, phrase):
    self.case.body = {"searchFieldType": search_field_type, "primarySearchPhrase": phrase}

  def check(self):
    return search_examples(self.ctx, self.response, self.case)

  def test_matching_results_pass(self):
    for search_field_type, phrase, results in (
        ("SBI", self.SBI, [{"sbi": int(self.SBI), "additionalSbiIds": []}]),
        ("SBI", self.SBI, [{"sbi": 850000099, "additionalSbiIds": [int(self.SBI)]}]),
        ("BUSINESS_NAME", "Acm", [{"name": "Acme Farm"}, {"name": "ACMEFIELD"}]),
        ("BUSINESS_POSTCODE", "TE1 2ST", [{"address": {"postalCode": "te12st"}}]),
        ("VENDOR_NUMBER", "123456", [{"name": "Any"}, {"name": "Other"}]),
        ("TRADER_NUMBER", "654321", [{"name": "Any"}]),
        ("SBI", "899999999", []),
    ):
      with self.subTest(search_field_type=search_field_type, results=results):
        # arrange
        self.search(search_field_type, phrase)
        self.respond_with(results)

        # act / assert
        self.assertIsNone(self.check())

  def test_results_must_match_the_value_searched_for(self):
    for search_field_type, phrase, results in (
        ("SBI", self.SBI, []),
        ("SBI", self.SBI, [{"sbi": 850000099, "additionalSbiIds": []}]),
        ("SBI", self.SBI, [{"sbi": None, "additionalSbiIds": []}]),
        ("BUSINESS_NAME", "Acm", []),
        ("BUSINESS_NAME", "Acm", [{"name": "Acme Farm"}, {"name": "The Acme"}]),
        ("BUSINESS_POSTCODE", "TE1 2ST", [{"address": None}]),
        ("VENDOR_NUMBER", "123456", []),
        ("TRADER_NUMBER", "654321", []),
    ):
      with self.subTest(search_field_type=search_field_type, results=results):
        # arrange
        self.search(search_field_type, phrase)
        self.respond_with(results)

        # act / assert
        with self.assertRaisesRegex(AssertionError, "Expected"):
          self.check()

  def test_person_search_types_must_find_nothing(self):
    for search_field_type, phrase in (
        ("CUSTOMER_REFERENCE", "9111111100"),
        ("PERSONAL_IDENTIFIER", "812345678"),
        (" customer_name ", "Smith"),
        ("CUSTOMER_POSTCODE", "TE1 2ST"),
    ):
      with self.subTest(search_field_type=search_field_type):
        # arrange
        self.search(search_field_type, phrase)
        self.respond_with([])

        # act / assert
        self.assertIsNone(self.check())

        # arrange
        self.respond_with([{"id": 1}])

        # act / assert
        with self.assertRaisesRegex(AssertionError, "Expected nothing"):
          self.check()

  def test_rejected_examples_must_get_their_exact_response(self):
    for body, status, message in (
        ({"searchFieldType": "SBI", "primarySearchPhrase": "80000000"}, 400, "HTTP 400 Bad Request"),
        ({"searchFieldType": "VENDOR_NUMBER", "primarySearchPhrase": "12345"}, 400, "HTTP 400 Bad Request"),
        ({"searchFieldType": "SBI"}, 500, "There was an error processing your request. It has been logged (ID 1)."),
        ({"searchFieldType": "BOGUS", "primarySearchPhrase": self.SBI}, 400, "Unable to process JSON"),
    ):
      with self.subTest(body=body):
        # arrange
        self.case.body = body
        self.response.status_code = status
        self.response.json.return_value = {"code": status, "message": message}

        # act / assert
        self.assertIsNone(self.check())

        # arrange
        self.response.status_code = 200

        # act / assert
        with self.assertRaisesRegex(AssertionError, f"Expected a {status}"):
          self.check()

  def test_valid_cases_in_other_phases_delegate_to_builtin_check(self):
    # arrange
    self.case.meta.phase.name = "fuzzing"
    self.respond_with([])

    # act / assert
    self.assertIs(self.check(), self.builtin_check.return_value)


class DeserializeAsTextTest(unittest.TestCase):
  def test_reads_the_body_as_text_in_its_encoding(self):
    for content, encoding, expected in (
        (b"<html><body><h1>403 Forbidden</h1></body></html>", None, "<html><body><h1>403 Forbidden</h1></body></html>"),
        ("<p>café</p>".encode("latin-1"), "latin-1", "<p>café</p>"),
        (b"", None, ""),
    ):
      with self.subTest(content=content):
        # arrange
        response = SimpleNamespace(content=content, encoding=encoding)

        # act
        text = deserialize_as_text(Mock(), response)

        # assert
        self.assertEqual(text, expected)
