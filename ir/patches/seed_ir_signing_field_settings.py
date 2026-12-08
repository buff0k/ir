# Copyright (c) 2026, BuFf0k and contributors
# For license information, please see license.txt

"""Seeds IR Signing Field Settings with the sign-off columns each of Status
Change Form, Termination Form, Contract of Employment, Leave Application and
Request to Recruit originally hardcoded into their signature grids, before
those grids became data-driven. Only runs if the singleton has no rows at
all, so it never overwrites anything an admin has since added/reordered/
removed through the UI - that is the entire point of making these columns
admin-editable.

The Job Requisition rows below only drive the "Request to Recruit" Print
Format's Approvals grid - Job Requisition also has a second standard Print
Format, "Job Advertisement", which keeps its own separate, un-migrated
layout and reads nothing from this settings table.

Previously seeded via a fixture (ir/fixtures/ir_signing_field_settings.json)
instead - Frappe reimports every file under an app's fixtures/ folder
unconditionally on every `bench migrate`, regardless of hooks.py's own
`fixtures` list (that list only controls `bench export-fixtures`, never
import). That silently reverted any later UI edit to these columns back to
the fixture's content on the next migrate, defeating admin-editability.
Converted to a one-time patch instead: it runs once per site (tracked in
Patch Log) and never touches the table again afterwards.
"""

import frappe

# A blank 4th element means "no auto-fill - blank handwritten line", same as
# today's behaviour. Only set where the mapping is semantically unambiguous:
# the grid's "Name" row is always a person's own handwritten name, so this
# only ever points at a field holding a person's name - never a party's own
# name standing in for whoever will eventually sign on its behalf. That's
# why Contract of Employment's "Company" column has no default here even
# though doc.company is right there: the Name line under it is for the
# (unknowable at print time) human who signs obo the Company, not the
# Company's own name. Same reasoning excludes Status Change Form's "Site
# Manager" - the old pre-patch version of that template filled its first
# column from doc.requested_by_name, but that's "whoever requested the
# change", not reliably the Site Manager, so it's not restored either.
DEFAULT_SIGNING_FIELDS = [
	("Status Change Form", "", "Site Manager", ""),
	("Status Change Form", "", "Area HR", ""),
	("Status Change Form", "", "HR HOD", ""),
	("Status Change Form", "", "Payroll", ""),
	("Status Change Form", "", "Relevant HOD", ""),
	("Termination Form", "Site Control", "Direct Manager", ""),
	("Termination Form", "Site Control", "Responsible Site HR", ""),
	("Termination Form", "Site Control", "Responsible Area HR", ""),
	("Termination Form", "Asset Control", "IT Manager", ""),
	("Termination Form", "Asset Control", "Fleet Manager", ""),
	("Termination Form", "HR Control", "HR Administrator", ""),
	("Termination Form", "HR Control", "HR HOD", ""),
	("Termination Form", "Head Office Control", "HOD", ""),
	("Termination Form", "Head Office Control", "Payroll", ""),
	("Contract of Employment", "", "Employee", "employee_name"),
	("Contract of Employment", "", "Company", ""),
	("Contract of Employment", "", "Witness (If Applicable)", ""),
	("Contract of Employment", "", "Interpreter (If Applicable)", ""),
	("Leave Application", "", "Employee", "employee_name"),
	("Leave Application", "", "Supervisor / Manager", ""),
	("Leave Application", "", "Payroll", ""),
	("Job Requisition", "", "Site/Plant Manager", ""),
	("Job Requisition", "", "Area HR", ""),
	("Job Requisition", "", "HR HOD", ""),
	("Job Requisition", "", "Relevant HOD", ""),
]


def execute():
	# IR Signing Field Settings is a Single - Frappe never creates a
	# tabIR Signing Field Settings table for a Single doctype (its values
	# live in the shared tabSingles table instead), so that table can never
	# be checked for existence here. Its child table is the real readiness
	# signal: once it exists, both doctypes are synced.
	if not frappe.db.table_exists("IR Signing Field"):
		return

	if frappe.db.exists("IR Signing Field", {"parent": "IR Signing Field Settings"}):
		return

	doc = frappe.get_doc("IR Signing Field Settings")
	for source_doctype, group_heading, column_label, source_fieldname in DEFAULT_SIGNING_FIELDS:
		doc.append(
			"signing_fields",
			{
				"source_doctype": source_doctype,
				"group_heading": group_heading,
				"column_label": column_label,
				"source_fieldname": source_fieldname,
			},
		)
	doc.save(ignore_permissions=True)
	frappe.db.commit()
