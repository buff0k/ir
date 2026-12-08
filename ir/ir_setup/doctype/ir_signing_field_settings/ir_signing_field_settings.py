# Copyright (c) 2026, BuFf0k and contributors
# For license information, please see license.txt

import frappe
from frappe.model.document import Document


class IRSigningFieldSettings(Document):
	def validate(self):
		for row in self.signing_fields:
			if not row.source_fieldname:
				continue
			if not frappe.get_meta(row.source_doctype).has_field(row.source_fieldname):
				frappe.throw(
					frappe._(
						"Row #{0}: {1} has no field named {2} - check Auto-fill Name From Field."
					).format(row.idx, row.source_doctype, row.source_fieldname)
				)
