# Copyright (c) 2026, BuFf0k and contributors
# For license information, please see license.txt

"""The ir app's custom "Company Contribution" child doctype (Salary
Structure/Salary Slip) predates HRMS's own native employer-contribution
support (Salary Component type="Employer Contribution", Salary Structure/
Slip's own employer_contributions table - plain Salary Detail rows, the
same child doctype earnings/deductions already use). The two have been
running in parallel ever since, unreconciled: on every site audited so far
(this lab and prod), company_contribution has zero rows everywhere, while
employer_contributions already holds the real data (Provident Fund -
Employer, Medical Plan Contribution), because HRMS's own calculate_net_pay()
pipeline populates employer_contributions automatically regardless of
whatever the ir override's own calculate_company_contributions() does with
the (always-empty) custom table - see overrides/salary_slip.py.

This patch is the safety net for any other site where the custom table
*does* carry real historic data that the native one never picked up: for
every Salary Structure and Salary Slip, legacy company_contribution rows
are copied into employer_contributions - but only where employer_
contributions is currently empty for that record. A record where HRMS's
own engine already populated employer_contributions is left completely
alone (bypassed, never merged, never overwritten) - per the explicit
reconciliation rule this patch implements: ir's data only ever fills a
genuine gap, it never contests data hrms already has.

This only backfills historic rows. It does not change what any ongoing
payroll run writes (still both tables, redundantly, until the fuller
consolidation lands) nor what EMP201/EMP501/IRP5 Certificate read (still
company_contribution only) - see the broader migration this patch is one
step of.

Idempotent: a parent already reconciled (its company_contribution rows
already copied over) now has employer_contributions rows of its own, so a
second run finds nothing left to bypass-check against that isn't already
populated, and skips it.
"""

from __future__ import annotations

import frappe

DETAIL_COLUMNS = [
	"name",
	"parent",
	"parenttype",
	"parentfield",
	"idx",
	"docstatus",
	"owner",
	"modified_by",
	"creation",
	"modified",
	"salary_component",
	"abbr",
	"amount",
	"default_amount",
	"condition",
	"amount_based_on_formula",
	"formula",
]


def execute():
	if not frappe.db.table_exists("Company Contribution"):
		return

	now = frappe.utils.now()
	values = []
	summary = {}

	for parenttype in ("Salary Structure", "Salary Slip"):
		legacy_rows = frappe.get_all(
			"Company Contribution",
			filters={"parenttype": parenttype},
			fields=[
				"parent",
				"idx",
				"salary_component",
				"abbr",
				"amount",
				"condition",
				"amount_based_on_formula",
				"formula",
			],
			order_by="parent, idx",
		)
		if not legacy_rows:
			summary[parenttype] = {"reconciled": 0, "skipped": 0}
			continue

		rows_by_parent = {}
		for row in legacy_rows:
			rows_by_parent.setdefault(row.parent, []).append(row)

		parents_with_native_rows = set(
			frappe.get_all(
				"Salary Detail",
				filters={
					"parenttype": parenttype,
					"parentfield": "employer_contributions",
					"parent": ["in", list(rows_by_parent.keys())],
				},
				pluck="parent",
			)
		)

		reconciled = skipped = 0
		for parent, rows in rows_by_parent.items():
			if parent in parents_with_native_rows:
				skipped += 1
				continue

			for idx, row in enumerate(rows, start=1):
				values.append(
					(
						frappe.generate_hash(length=10),
						parent,
						parenttype,
						"employer_contributions",
						idx,
						0,
						"Administrator",
						"Administrator",
						now,
						now,
						row.salary_component,
						row.abbr,
						row.amount,
						row.amount,
						row.condition,
						row.amount_based_on_formula,
						row.formula,
					)
				)
			reconciled += 1
		summary[parenttype] = {"reconciled": reconciled, "skipped": skipped}

	if values:
		frappe.db.bulk_insert("Salary Detail", fields=DETAIL_COLUMNS, values=values)

	frappe.db.commit()
	frappe.logger().info(f"reconcile_company_contribution_into_employer_contributions: {summary}")
