import frappe

TABLES = [
    "Site Plan Slot",
    "Site Organogram Mappings",
    "Site Organogram Employees",
    "Site Organogram Assets",
]


def execute():
    for table in TABLES:
        if frappe.db.has_column(table, "resourcing"):
            frappe.db.sql(
                f"UPDATE `tab{table}` SET resourcing = 'Company' "
                f"WHERE resourcing IS NULL OR resourcing = ''"
            )
    frappe.db.commit()
