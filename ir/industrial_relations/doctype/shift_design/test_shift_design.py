# Copyright (c) 2026, BuFf0k and Contributors
# See license.txt

from __future__ import annotations

import unittest

import frappe
from frappe.utils import getdate

from ir.industrial_relations.doctype.shift_design.shift_design import (
	ShiftDesign,
	_apply_continuation_takeover,
	_assignments_for_date,
	_base_assignment,
	_calendar_rule_matches,
	_date_category,
	_hours_for,
	_matching_calendar_rule,
	_pattern_day_for_date,
	_pay_period_bounds,
	_split_hours_across_midnight,
	count_pay_periods_in_range,
	expand_range_to_pay_periods,
	list_pay_periods_in_range,
	pay_period_month_key,
	simulate_team_hours_by_month,
	team_color,
)
from ir.tests.test_helpers import IRSyntheticDataTestCase, synthetic_name

# On IntegrationTestCase, the doctype test records and all
# link-field test record dependencies are recursively loaded
# Use these module variables to add/remove to/from that list
#
# Every test below is a pure-function test of the calendar-rule precedence
# and pay-period math (the day-by-day roster simulation ports of
# ir_shift_design.js's own JS logic) - all driven by plain arguments/
# frappe._dict rows, so no DB fixtures/Shift Design record is needed at all.
EXTRA_TEST_RECORD_DEPENDENCIES = []
IGNORE_TEST_RECORD_DEPENDENCIES = [
	"Branch",
	"Company",
	"Shift Type",
]


def _row(**kwargs):
	return frappe._dict(**kwargs)


class TestPayPeriodBounds(unittest.TestCase):
	"""_pay_period_bounds() computes the (start, end) of the pay period
	containing a given date - calendar-aligned when start_day=1/end_day>=28,
	otherwise a non-calendar-aligned cycle (e.g. 16th-15th)."""

	def test_calendar_aligned_period_is_whole_month(self):
		start, end = _pay_period_bounds(1, 31, getdate("2026-06-15"))
		self.assertEqual(start, getdate("2026-06-01"))
		self.assertEqual(end, getdate("2026-06-30"))

	def test_mid_month_cycle_after_start_day_spans_into_next_month(self):
		# 16th-15th cycle: 20 June falls in the period 16 June - 15 July.
		start, end = _pay_period_bounds(16, 15, getdate("2026-06-20"))
		self.assertEqual(start, getdate("2026-06-16"))
		self.assertEqual(end, getdate("2026-07-15"))

	def test_mid_month_cycle_before_start_day_spans_from_previous_month(self):
		# 16th-15th cycle: 10 June falls in the period 16 May - 15 June.
		start, end = _pay_period_bounds(16, 15, getdate("2026-06-10"))
		self.assertEqual(start, getdate("2026-05-16"))
		self.assertEqual(end, getdate("2026-06-15"))


class TestListAndCountPayPeriods(unittest.TestCase):
	def test_lists_every_whole_period_touching_the_range(self):
		periods = list_pay_periods_in_range(1, 31, getdate("2026-06-15"), getdate("2026-08-05"))
		self.assertEqual(
			periods,
			[
				(getdate("2026-06-01"), getdate("2026-06-30")),
				(getdate("2026-07-01"), getdate("2026-07-31")),
				(getdate("2026-08-01"), getdate("2026-08-31")),
			],
		)

	def test_count_matches_list_length(self):
		count = count_pay_periods_in_range(1, 31, getdate("2026-06-15"), getdate("2026-08-05"))
		self.assertEqual(count, 3)

	def test_empty_when_range_start_after_range_end(self):
		self.assertEqual(list_pay_periods_in_range(1, 31, getdate("2026-08-01"), getdate("2026-06-01")), [])


class TestPayPeriodMonthKey(unittest.TestCase):
	def test_keyed_by_the_month_the_period_ends_in(self):
		# A 16th-15th period ending 15 June counts as "June" payroll, same
		# as a calendar-aligned 1-31 June period.
		self.assertEqual(pay_period_month_key(getdate("2026-06-15")), "2026-06")

	def test_zero_padded_month(self):
		self.assertEqual(pay_period_month_key(getdate("2026-01-31")), "2026-01")


class TestExpandRangeToPayPeriods(unittest.TestCase):
	def test_expands_typed_dates_to_full_period_bounds(self):
		# 16th-15th cycle asked for "1-31 Oct" expands to 16 Sep - 15 Nov.
		start, end = expand_range_to_pay_periods(16, 15, getdate("2026-10-01"), getdate("2026-10-31"))
		self.assertEqual(start, getdate("2026-09-16"))
		self.assertEqual(end, getdate("2026-11-15"))

	def test_calendar_aligned_range_is_unchanged_when_already_period_aligned(self):
		start, end = expand_range_to_pay_periods(1, 31, getdate("2026-06-01"), getdate("2026-06-30"))
		self.assertEqual(start, getdate("2026-06-01"))
		self.assertEqual(end, getdate("2026-06-30"))


class TestPatternDayForDate(unittest.TestCase):
	def test_anchor_date_itself_is_day_one(self):
		self.assertEqual(_pattern_day_for_date(getdate("2026-01-01"), 4, getdate("2026-01-01")), 1)

	def test_cycles_around_after_cycle_length(self):
		anchor = getdate("2026-01-01")
		self.assertEqual(_pattern_day_for_date(anchor, 4, getdate("2026-01-05")), 1)
		self.assertEqual(_pattern_day_for_date(anchor, 4, getdate("2026-01-04")), 4)

	def test_date_before_anchor_wraps_backward(self):
		anchor = getdate("2026-01-05")
		# One day before a 4-day cycle's anchor is day 4 of the previous cycle.
		self.assertEqual(_pattern_day_for_date(anchor, 4, getdate("2026-01-04")), 4)

	def test_blank_anchor_defaults_to_day_one(self):
		self.assertEqual(_pattern_day_for_date(None, 4, getdate("2026-01-04")), 1)


class TestBaseAssignment(unittest.TestCase):
	def test_returns_assignment_for_matching_team_and_day(self):
		pattern_rows = [_row(team_key="T1", pattern_day=1, assignment="Day Shift")]
		self.assertEqual(_base_assignment(pattern_rows, "T1", 1), "Day Shift")

	def test_returns_blank_when_no_cell_matches(self):
		pattern_rows = [_row(team_key="T1", pattern_day=1, assignment="Day Shift")]
		self.assertEqual(_base_assignment(pattern_rows, "T1", 2), "")


class TestCalendarRuleMatching(unittest.TestCase):
	def test_public_holiday_rule_matches_by_date(self):
		rule = _row(rule_type="Public Holiday")
		self.assertTrue(_calendar_rule_matches(rule, getdate("2026-01-01"), {"2026-01-01"}))
		self.assertFalse(_calendar_rule_matches(rule, getdate("2026-01-02"), {"2026-01-01"}))

	def test_weekday_rule_matches_by_day_name(self):
		rule = _row(rule_type="Weekday", day_of_week="Sunday")
		# 2026-06-21 is a Sunday.
		self.assertTrue(_calendar_rule_matches(rule, getdate("2026-06-21"), {}))
		self.assertFalse(_calendar_rule_matches(rule, getdate("2026-06-22"), {}))

	def test_public_holiday_takes_precedence_over_weekday(self):
		holiday_rule = _row(rule_type="Public Holiday", priority=10, enabled=1)
		weekday_rule = _row(rule_type="Weekday", day_of_week="Sunday", priority=0, enabled=1)
		holidays = {"2026-06-21"}

		winner = _matching_calendar_rule([weekday_rule, holiday_rule], getdate("2026-06-21"), holidays)

		self.assertIs(winner, holiday_rule)

	def test_lowest_priority_wins_among_same_rule_type(self):
		low_priority = _row(rule_type="Weekday", day_of_week="Sunday", priority=1, enabled=1)
		high_priority = _row(rule_type="Weekday", day_of_week="Sunday", priority=5, enabled=1)

		winner = _matching_calendar_rule([high_priority, low_priority], getdate("2026-06-21"), {})

		self.assertIs(winner, low_priority)

	def test_disabled_rule_is_ignored(self):
		rule = _row(rule_type="Public Holiday", priority=0, enabled=0)
		self.assertIsNone(_matching_calendar_rule([rule], getdate("2026-01-01"), {"2026-01-01"}))

	def test_no_matching_rule_returns_none(self):
		self.assertIsNone(_matching_calendar_rule([], getdate("2026-06-21"), {}))


class TestContinuationTakeover(unittest.TestCase):
	def test_only_teams_on_target_assignment_yesterday_continue_today(self):
		teams = [_row(team_key="T1"), _row(team_key="T2")]
		pattern_rows = [
			_row(team_key="T1", pattern_day=1, assignment="Night Shift"),
			_row(team_key="T2", pattern_day=1, assignment="Day Shift"),
		]
		anchor = getdate("2026-06-01")  # so 2026-06-01 is pattern_day 1

		result = _apply_continuation_takeover(
			pattern_rows, teams, getdate("2026-06-02"), anchor, 1, "Night Shift"
		)

		self.assertEqual(result["T1"], "Night Shift")
		self.assertEqual(result["T2"], "")


class TestHoursFor(unittest.TestCase):
	def test_blank_assignment_has_zero_hours(self):
		self.assertEqual(_hours_for("", getdate("2026-06-01"), [], {}, {"Day Shift": 12.0}), 0)

	def test_uses_shift_type_hours_when_no_rule_override(self):
		hours = _hours_for("Day Shift", getdate("2026-06-01"), [], {}, {"Day Shift": 12.0})
		self.assertEqual(hours, 12.0)

	def test_matching_rule_hours_override_wins(self):
		rule = _row(rule_type="Public Holiday", priority=0, enabled=1, hours_override=8.0)
		hours = _hours_for(
			"Day Shift", getdate("2026-01-01"), [rule], {"2026-01-01"}, {"Day Shift": 12.0}
		)
		self.assertEqual(hours, 8.0)

	def test_zero_hours_override_falls_back_to_shift_type_hours(self):
		# hours_override=0 is falsy - "no override", not "override to zero".
		rule = _row(rule_type="Public Holiday", priority=0, enabled=1, hours_override=0)
		hours = _hours_for(
			"Day Shift", getdate("2026-01-01"), [rule], {"2026-01-01"}, {"Day Shift": 12.0}
		)
		self.assertEqual(hours, 12.0)


class TestSplitHoursAcrossMidnight(unittest.TestCase):
	"""_split_hours_across_midnight(): a midnight-crossing Shift Type splits
	its hours proportionally by clock time into its start-date and
	next-date portions; a non-crossing shift or an active hours_override
	is left unsplit."""

	def test_midnight_crossing_shift_splits_by_clock_time(self):
		# Saturday Night, 18:00 -> 06:00, 12h total, assigned on a Saturday -
		# splits into 6h Saturday + 6h Sunday.
		shift_type_times = {"Night": ("18:00:00", "06:00:00")}
		pieces = _split_hours_across_midnight(
			"Night", getdate("2026-07-11"), [], set(), shift_type_times, 12.0
		)
		self.assertEqual(
			pieces,
			[(getdate("2026-07-11"), 6.0), (getdate("2026-07-12"), 6.0)],
		)

	def test_non_crossing_shift_is_not_split(self):
		shift_type_times = {"Day": ("07:00:00", "16:00:00")}
		pieces = _split_hours_across_midnight(
			"Day", getdate("2026-07-11"), [], set(), shift_type_times, 9.0
		)
		self.assertEqual(pieces, [(getdate("2026-07-11"), 9.0)])

	def test_hours_override_is_not_split(self):
		# No time-anchor to split against when a Calendar Rule's
		# hours_override is active - deliberate limitation.
		rule = _row(rule_type="Public Holiday", priority=0, enabled=1, hours_override=8.0)
		shift_type_times = {"Night": ("18:00:00", "06:00:00")}
		pieces = _split_hours_across_midnight(
			"Night", getdate("2026-01-01"), [rule], {"2026-01-01"}, shift_type_times, 8.0
		)
		self.assertEqual(pieces, [(getdate("2026-01-01"), 8.0)])

	def test_blank_assignment_is_untouched(self):
		pieces = _split_hours_across_midnight("", getdate("2026-07-11"), [], set(), {}, 0)
		self.assertEqual(pieces, [(getdate("2026-07-11"), 0)])

	def test_missing_shift_type_times_falls_back_to_unsplit(self):
		pieces = _split_hours_across_midnight(
			"Unknown", getdate("2026-07-11"), [], set(), {}, 9.0
		)
		self.assertEqual(pieces, [(getdate("2026-07-11"), 9.0)])


class TestDateCategory(unittest.TestCase):
	def test_public_holiday_beats_sunday(self):
		# 2026-06-21 is itself a Sunday - marking it a holiday should still
		# report "public_holiday", not "sunday".
		self.assertEqual(_date_category(getdate("2026-06-21"), {"2026-06-21"}), "public_holiday")

	def test_sunday(self):
		self.assertEqual(_date_category(getdate("2026-06-21"), set()), "sunday")

	def test_saturday(self):
		self.assertEqual(_date_category(getdate("2026-06-20"), set()), "saturday")

	def test_normal_weekday(self):
		self.assertEqual(_date_category(getdate("2026-06-22"), set()), "normal")


class TestAssignmentsForDate(unittest.TestCase):
	"""Full precedence chain: pattern -> matching calendar rule's action ->
	date-specific override."""

	def _base_context(self):
		teams = [_row(team_key="T1"), _row(team_key="T2")]
		pattern_rows = [
			_row(team_key="T1", pattern_day=1, assignment="Day Shift"),
			_row(team_key="T2", pattern_day=1, assignment="Night Shift"),
		]
		return teams, pattern_rows

	def test_plain_pattern_lookup_with_no_rule_or_override(self):
		teams, pattern_rows = self._base_context()
		anchor = getdate("2026-06-01")

		assignments = _assignments_for_date(teams, pattern_rows, [], [], anchor, 1, getdate("2026-06-01"), {})

		self.assertEqual(assignments["T1"], "Day Shift")
		self.assertEqual(assignments["T2"], "Night Shift")

	def test_no_work_calendar_rule_clears_every_team(self):
		teams, pattern_rows = self._base_context()
		anchor = getdate("2026-06-01")
		rule = _row(rule_type="Public Holiday", priority=0, enabled=1, action="No Work")

		assignments = _assignments_for_date(
			teams, pattern_rows, [rule], [], anchor, 1, getdate("2026-01-01"), {"2026-01-01"}
		)

		self.assertEqual(assignments["T1"], "")
		self.assertEqual(assignments["T2"], "")

	def test_follow_pattern_rule_action_leaves_pattern_lookup_untouched(self):
		teams, pattern_rows = self._base_context()
		anchor = getdate("2026-06-01")
		rule = _row(rule_type="Public Holiday", priority=0, enabled=1, action="Follow Pattern")

		assignments = _assignments_for_date(
			teams, pattern_rows, [rule], [], anchor, 1, getdate("2026-01-01"), {"2026-01-01"}
		)

		self.assertEqual(assignments["T1"], "Day Shift")

	def test_date_override_wins_over_pattern(self):
		teams, pattern_rows = self._base_context()
		anchor = getdate("2026-06-01")
		override = _row(date=getdate("2026-06-01"), team_key="T1", assignment="Night Shift", enabled=1)

		assignments = _assignments_for_date(
			teams, pattern_rows, [], [override], anchor, 1, getdate("2026-06-01"), {}
		)

		self.assertEqual(assignments["T1"], "Night Shift")
		self.assertEqual(assignments["T2"], "Night Shift")

	def test_disabled_date_override_is_ignored(self):
		teams, pattern_rows = self._base_context()
		anchor = getdate("2026-06-01")
		override = _row(date=getdate("2026-06-01"), team_key="T1", assignment="Night Shift", enabled=0)

		assignments = _assignments_for_date(
			teams, pattern_rows, [], [override], anchor, 1, getdate("2026-06-01"), {}
		)

		self.assertEqual(assignments["T1"], "Day Shift")


class TestValidateShiftTypes(IRSyntheticDataTestCase):
	"""validate_shift_types() rejects a Shift Type it can't compute hours for -
	but start_time/end_time come back from frappe.db.get_value() as
	datetime.timedelta (Time fieldtype), and timedelta(0) - i.e. a shift
	starting or ending exactly at midnight - is falsy in Python. A truthiness
	check would wrongly reject a perfectly valid midnight-anchored Shift Type
	(e.g. a Night Shift running 15:00-00:00) as "not set"."""

	def test_shift_type_ending_at_midnight_is_not_rejected(self):
		shift_type = frappe.get_doc({
			"doctype": "Shift Type",
			"name": synthetic_name("Night"),
			"start_time": "15:00:00",
			"end_time": "00:00:00",
		})
		shift_type.insert(ignore_permissions=True)
		self.track("Shift Type", shift_type.name)

		fake_self = frappe._dict(shift_types=[frappe._dict(shift_type=shift_type.name)])

		# Should not raise.
		ShiftDesign.validate_shift_types(fake_self)

	def test_shift_type_starting_at_midnight_is_not_rejected(self):
		shift_type = frappe.get_doc({
			"doctype": "Shift Type",
			"name": synthetic_name("Night"),
			"start_time": "00:00:00",
			"end_time": "06:00:00",
		})
		shift_type.insert(ignore_permissions=True)
		self.track("Shift Type", shift_type.name)

		fake_self = frappe._dict(shift_types=[frappe._dict(shift_type=shift_type.name)])

		# Should not raise.
		ShiftDesign.validate_shift_types(fake_self)

	def test_shift_type_with_no_times_set_is_still_rejected(self):
		shift_type = frappe.get_doc({
			"doctype": "Shift Type",
			"name": synthetic_name("Blank"),
			"start_time": "08:00:00",
			"end_time": "16:00:00",
		})
		shift_type.insert(ignore_permissions=True)
		self.track("Shift Type", shift_type.name)
		frappe.db.set_value("Shift Type", shift_type.name, {"start_time": None, "end_time": None})

		fake_self = frappe._dict(shift_types=[frappe._dict(shift_type=shift_type.name)])

		with self.assertRaises(frappe.ValidationError):
			ShiftDesign.validate_shift_types(fake_self)


class TestTeamColor(unittest.TestCase):
	def test_same_index_always_gives_same_color(self):
		self.assertEqual(team_color(0), team_color(0))

	def test_different_indexes_can_give_different_colors(self):
		self.assertNotEqual(team_color(0), team_color(1))

	def test_wraps_around_when_index_exceeds_palette_size(self):
		self.assertEqual(team_color(0), team_color(10))


class TestContractWorkingHours(IRSyntheticDataTestCase):
	"""get_contract_working_hours(): Fixed (one team, 7-day cycle) lists each
	working day through the roster rules; anything else is Rotating."""

	def setUp(self):
		super().setUp()
		self.day = self.shift_type("Day", "07:00:00", "16:00:00")
		self.sat = self.shift_type("Sat", "07:00:00", "12:00:00")
		self.night = self.shift_type("Night", "18:00:00", "06:00:00")

	def shift_type(self, label, start, end):
		doc = frappe.get_doc({"doctype": "Shift Type", "name": synthetic_name(label), "start_time": start, "end_time": end})
		doc.insert(ignore_permissions=True)
		self.track("Shift Type", doc.name)
		return doc.name

	def design(self, teams, cycle_length, pattern, calendar_rules=()):
		# Unsaved: the method only reads the document.
		return frappe.get_doc({
			"doctype": "Shift Design",
			"name": synthetic_name("Design"),
			"cycle_length": cycle_length,
			"anchor_date": "2026-10-12",  # a Monday
			"ordinary_hours_limit": 195,
			"teams": [{"team_key": t, "team_name": t, "enabled": 1, "display_order": i} for i, t in enumerate(teams)],
			"pattern": [{"team_key": t, "pattern_day": d, "assignment": a} for t, d, a in pattern],
			"calendar_rules": list(calendar_rules),
		})

	def test_fixed_week_lists_working_days_and_honours_calendar_rules(self):
		pattern = [("A", d, self.day) for d in range(1, 6)] + [("A", 6, self.sat), ("A", 7, self.day)]
		rules = [{"rule_type": "Weekday", "day_of_week": "Sunday", "action": "No Work", "enabled": 1}]
		hours = self.design(["A"], 7, pattern, rules).get_contract_working_hours()

		self.assertEqual(hours.style, "Fixed")
		self.assertEqual(hours.condition, "shift:fixed")
		self.assertEqual(hours.days[0], {"day": "Monday", "start": "07:00", "end": "16:00"})
		self.assertEqual(hours.days[-1], {"day": "Saturday", "start": "07:00", "end": "12:00"})
		self.assertEqual(len(hours.days), 6)  # Sunday removed by the calendar rule
		self.assertEqual(hours.shifts, [])

	def test_multiple_teams_is_rotating_and_lists_shift_types(self):
		pattern = [("A", 1, self.day), ("A", 2, self.night), ("B", 1, self.night), ("B", 2, self.day)]
		hours = self.design(["A", "B"], 14, pattern).get_contract_working_hours()

		self.assertEqual(hours.style, "Rotating")
		self.assertEqual(hours.condition, "shift:rotating")
		self.assertEqual(hours.number_of_teams, 2)
		self.assertEqual(
			hours.shifts,
			[
				{"name": self.day, "start": "07:00", "end": "16:00"},
				{"name": self.night, "start": "18:00", "end": "06:00"},
			],
		)
		self.assertEqual(hours.days, [])

	def test_one_team_on_a_fortnight_cycle_is_rotating(self):
		hours = self.design(["A"], 14, [("A", 1, self.day)]).get_contract_working_hours()
		self.assertEqual(hours.style, "Rotating")


class TestSimulateTeamHoursByMonthMidnightAndBucketing(IRSyntheticDataTestCase):
	"""End-to-end test of simulate_team_hours_by_month() against a real saved
	Shift Design, covering both fixes together: a midnight-crossing Saturday
	Night shift split proportionally by clock time (each portion judged by
	ITS OWN date's category), and Sunday hours bypassing the shared Ordinary
	Hours Limit pool entirely while Saturday/Normal still compete for it
	exactly as before. Monday 6 - Sunday 12 July 2026 is a SA-public-holiday
	-free week, so no Public Holiday category sneaks into the expected
	numbers."""

	def setUp(self):
		super().setUp()
		self.day = self._shift_type("Day", "07:00:00", "16:00:00")  # 9h
		self.sat_night = self._shift_type("SatNight", "18:00:00", "06:00:00")  # 12h, crosses midnight
		self.sun_day = self._shift_type("SunDay", "07:00:00", "19:00:00")  # 12h

	def _shift_type(self, label, start, end):
		doc = frappe.get_doc({
			"doctype": "Shift Type", "name": synthetic_name(label),
			"start_time": start, "end_time": end,
		})
		doc.insert(ignore_permissions=True)
		self.track("Shift Type", doc.name)
		return doc.name

	def test_sunday_bypasses_cap_and_saturday_night_splits_across_midnight(self):
		team_key = f"TEAM::{frappe.generate_hash(length=6)}"
		doc = frappe.get_doc({
			"doctype": "Shift Design",
			"design_name": synthetic_name("SD"),
			"effective_from": "2026-07-06",
			"anchor_date": "2026-07-06",  # a Monday
			"number_of_teams": 1,
			"cycle_length": 7,
			"ordinary_hours_limit": 40,
			"shift_types": [
				{"shift_type": self.day}, {"shift_type": self.sat_night}, {"shift_type": self.sun_day},
			],
			"teams": [{"team_key": team_key, "team_name": "Team 1", "display_order": 0, "enabled": 1}],
			"pattern": [
				{"team_key": team_key, "pattern_day": 1, "assignment": self.day},
				{"team_key": team_key, "pattern_day": 2, "assignment": self.day},
				{"team_key": team_key, "pattern_day": 3, "assignment": self.day},
				{"team_key": team_key, "pattern_day": 4, "assignment": self.day},
				{"team_key": team_key, "pattern_day": 5, "assignment": self.day},
				{"team_key": team_key, "pattern_day": 6, "assignment": self.sat_night},
				{"team_key": team_key, "pattern_day": 7, "assignment": self.sun_day},
			],
		})
		doc.insert(ignore_permissions=True)
		self.track("Shift Design", doc.name)

		by_month = simulate_team_hours_by_month(doc.name, getdate("2026-07-06"), getdate("2026-07-12"))
		month = by_month[team_key]["2026-07"]

		# Mon-Thu: 9h/day fully ordinary (36h). Friday: cap of 40 is reached
		# 4h into the day -> 4h ordinary + 5h overtime. Pre-existing
		# shared-cap behaviour, unchanged by this fix.
		self.assertEqual(month["ordinary"], 40.0)
		self.assertEqual(month["overtime"]["normal"], 5.0)

		# Saturday Night (18:00->06:00) splits into 6h Saturday + 6h Sunday.
		# The cap is already exhausted (used=45 > 40), so the Saturday 6h is
		# 100% overtime, merged into the SAME bucket Normal's overflow uses
		# (Bug 2's "Saturday keeps competing for the shared cap" requirement).
		self.assertEqual(month["overtime"]["saturday"], 6.0)

		# The Sunday-side split of the Saturday Night shift (6h) PLUS the
		# full Sunday Day shift (12h) both bypass the ordinary cap entirely -
		# 18h, all landing in "sunday", none silently absorbed into
		# "ordinary" just because the team was nowhere near the cap on a
		# fresh Sunday (this is Bug 2 itself).
		self.assertEqual(month["overtime"]["sunday"], 18.0)
		self.assertEqual(month["overtime"]["public_holiday"], 0.0)

		# Sanity: no hours created or lost overall (45h Mon-Fri + 12h Sat +
		# 12h Sun = 69h in; 40 ordinary + 5+6+18 overtime = 69h out).
		total = month["ordinary"] + sum(month["overtime"].values())
		self.assertEqual(total, 69.0)

		# "Overtime 1.5" / "Total Overtime" rollups the UI/Excel derive from
		# this same data (see ir_shift_design.py's _hours_entry()).
		overtime_1_5 = month["overtime"]["normal"] + month["overtime"]["saturday"]
		total_overtime = overtime_1_5 + month["overtime"]["sunday"] + month["overtime"]["public_holiday"]
		self.assertEqual(overtime_1_5, 11.0)
		self.assertEqual(total_overtime, 29.0)
