# Copyright (c) 2026, BuFf0k and contributors
# For license information, please see license.txt

"""Turns on HRMS's own native Payroll Settings.show_leave_balances_in_
salary_slip, so Salary Slip's existing leave_details child table (Salary
Slip Leave: leave_type, total_allocated_leaves, expired_leaves, used_leaves,
pending_leaves, available_leaves) actually gets populated.

That table already does exactly what was asked for - a per-leave-type
balance snapshot taken in validate() (see add_leave_balances() in hrms's
salary_slip.py), which only ever runs while docstatus == 0, so a submitted
Salary Slip's leave_details is frozen forever, the same way every other
"generated at save time, frozen at submit" field on this document already
works. No new field or schema change needed - it was simply never switched
on.

This only affects Salary Slips calculated from here on (new ones, and any
currently-open Draft that gets saved again) - a slip already submitted
while this setting was off has permanently empty leave_details; there is
no retroactive way to snapshot what its leave balance looked like back
then without fabricating today's numbers onto a historical document.

Idempotent: setting it to 1 when it's already 1 is a no-op.
"""

import frappe


def execute():
	if not frappe.db.exists("DocType", "Payroll Settings"):
		return
	frappe.db.set_single_value("Payroll Settings", "show_leave_balances_in_salary_slip", 1)
