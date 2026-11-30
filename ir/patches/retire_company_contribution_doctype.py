# Copyright (c) 2026, BuFf0k and contributors
# For license information, please see license.txt

"""Retires the ir app's custom "Company Contribution" duplication of HRMS's
own native employer-contribution support (Salary Component type=
"Employer Contribution", Salary Structure/Slip's own employer_contributions
table - see today's EMP201/IRP5/report fixes and reconcile_company_
contribution_into_employer_contributions.py, which must run before this
patch so any site with real historic data in the custom table gets it
copied across before the source is removed).

1. Deletes the "Salary Component-type-options" Property Setter (already
   dropped from fixtures) - restores HRMS's native Earning/Deduction/
   Employer Contribution options, which that Property Setter had been
   silently overriding with Earning/Deduction/Company Contribution.
2. Reclassifies every Salary Component still typed "Company Contribution"
   to "Employer Contribution" - the two were never semantically different,
   just two names for the same employer-side classification.
3. Deletes the 5 Custom Fields that built the parallel display/table
   (Salary Structure's company_contribution_section/company_contribution,
   Salary Slip's company_contribution_section/company_contribution/
   total_company_contribution) - already dropped from fixtures, so this is
   only needed for a site that already has them in its database.
4. Deletes the "Company Contribution" DocType itself, now that every real
   consumer (EMP201/EMP501 via IRP5/IRP5 Certificate/retirement_fund_
   deductions/department_cost_analysis/statutory_submissions_summary/
   SA Salary Slip print format/ALLFORMS LaserJet Payslip print format/
   payroll_entry.py's make_company_contribution_entry) reads employer_
   contributions instead.

Idempotent: every step checks existence first, so a second run (or a site
that never had any of this to begin with) is a no-op.
"""

import frappe


def execute():
	_restore_salary_component_type_options()
	_reclassify_salary_components()
	_delete_custom_fields()
	_delete_company_contribution_doctype()


def _restore_salary_component_type_options():
	name = "Salary Component-type-options"
	if frappe.db.exists("Property Setter", name):
		frappe.delete_doc("Property Setter", name, ignore_permissions=True, force=True)


def _reclassify_salary_components():
	if not frappe.db.exists("DocType", "Salary Component"):
		return
	frappe.db.set_value(
		"Salary Component",
		{"type": "Company Contribution"},
		"type",
		"Employer Contribution",
		update_modified=False,
	)


def _delete_custom_fields():
	for name in [
		"Salary Structure-company_contribution_section",
		"Salary Structure-company_contribution",
		"Salary Slip-company_contribution_section",
		"Salary Slip-company_contribution",
		"Salary Slip-total_company_contribution",
	]:
		if frappe.db.exists("Custom Field", name):
			frappe.delete_doc("Custom Field", name, ignore_permissions=True, force=True)


def _delete_company_contribution_doctype():
	if frappe.db.exists("DocType", "Company Contribution"):
		frappe.delete_doc("DocType", "Company Contribution", ignore_permissions=True, force=True)
