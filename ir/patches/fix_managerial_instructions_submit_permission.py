# Copyright (c) 2026, BuFf0k and contributors
# For license information, please see license.txt

"""HR Manager and System Manager could create and save a Managerial
Instructions record but the Submit button never appeared for them, even
with their own DocPerm row correctly set to submit=1 - because three other
roles (Engineering Manager, Production Manager, Engineering Area Manager)
had been given Custom DocPerm overrides on this doctype at some point via
the Role Permission Manager UI.

Frappe's permission resolution (frappe.permissions.get_valid_perms) treats
the mere existence of ANY Custom DocPerm row for a doctype as a signal that
its ENTIRE original DocPerm set is superseded - every role without its own
matching Custom DocPerm row silently loses all its permissions for that
doctype, including ones (like submit here) that were never meant to be
touched. This is a real, confirmed Frappe behavior
(frappe/permissions.py:get_valid_perms/get_doctypes_with_custom_docperms),
not specific to this app - it's the same footgun as customizing one role's
permissions on a doctype from the UI silently erasing every other role's
access that was never explicitly re-confirmed as a Custom DocPerm.

This patch adds Custom DocPerm rows for HR Manager and System Manager that
exactly replicate their existing (now-shadowed) base DocPerm rows, so they
once again actually take effect.

Idempotent: skips any role that already has a Custom DocPerm row for this
doctype.
"""

import frappe

ROLES_TO_RESTORE = ["HR Manager", "System Manager"]


def execute():
	if not frappe.db.exists("DocType", "Managerial Instructions"):
		return

	for role in ROLES_TO_RESTORE:
		if frappe.db.exists("Custom DocPerm", {"parent": "Managerial Instructions", "role": role}):
			continue

		base = frappe.db.get_value(
			"DocPerm",
			{"parent": "Managerial Instructions", "role": role},
			[
				"permlevel",
				"read",
				"write",
				"create",
				"submit",
				"cancel",
				"delete",
				"amend",
				"report",
				"export",
				"import",
				"share",
				"print",
				"email",
				"if_owner",
				"select",
				"mask",
				"impersonate",
			],
			as_dict=True,
		)
		if not base:
			continue

		doc = frappe.get_doc(
			{
				"doctype": "Custom DocPerm",
				"parent": "Managerial Instructions",
				"parenttype": "DocType",
				"parentfield": "permissions",
				"role": role,
				**base,
			}
		)
		doc.insert(ignore_permissions=True)

	frappe.clear_cache()
