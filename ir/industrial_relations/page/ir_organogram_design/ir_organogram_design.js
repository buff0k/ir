// Copyright (c) 2026, BuFf0k and contributors

const SO_PY = "ir.industrial_relations.doctype.site_organogram.site_organogram";

frappe.pages["ir-organogram-design"].on_page_load = function (wrapper) {
  const page = frappe.ui.make_app_page({
    parent: wrapper,
    title: "Organogram Designer",
    single_column: true,
  });

  const app = new SiteOrganogramDesigner(page, wrapper);
  wrapper.site_organogram_designer = app;
  app.init();
};

class SiteOrganogramDesigner {
  constructor(page, wrapper) {
    this.page = page;
    this.wrapper = wrapper;
    this.$main = $(page.main);
    this.state = this.blank_state();
    this.dirty = false;
    this.controls = {};
    this.pool_mode = "employees";
    this.pool_query = "";
    this.pool_designation = "";
    this.designations = [];
    this.line_mode = false;
    this.line_source = null;
    this.drag_payload = null;
    this.suppress_control_events = false;
    this._control_load_timer = null;
    this._recovery_prompt_key = "";
    this.shift_designs = [];
    // Employee IDs this session knows it added to the pool via an auto
    // Branch-match sync - NOT persisted, and deliberately never inferred
    // for whatever was already in the pool on load. sync_pools() only ever
    // proposes removing IDs in this set, so a manually-added "missing"
    // Employee (see add_missing_employee()) - or anything already in the
    // pool from a previous session - is never silently stripped out by a
    // later Sync click.
    this.auto_synced_employee_ids = new Set();
  }

  blank_state() {
    return {
      name: "",
      modified: "",
      docstatus: 0,
      branch: "",
      location: "",
      site_plan: "",
      effective_from: "",
      effective_until: "",
      asset_categories: [],
      group_headings: [],
      employees: [],
      assets: [],
      shift_mappings: [],
      reporting_lines: [],
    };
  }

  async init() {
    this.build_shell();
    this.build_page_actions();
    await Promise.all([this.load_designations(), this.load_shift_designs()]);
    this.render_all();
  }

  build_shell() {
    this.$main.html(`
      <div class="so-page">
        <div class="so-section">
          <div class="so-section__hd">
            <div><div class="so-section__title">Organogram Configuration</div><div class="so-doc-status"></div></div>
            <div class="so-section__hint">Select or create a Site Organogram, configure its headings, then plan assignments below.</div>
          </div>
          <div class="so-section__bd">
            <div class="so-config-grid">
              <div data-control="organogram"></div>
              <div data-control="branch"></div>
              <div data-control="location"></div>
              <div data-control="site_plan"></div>
              <div data-control="effective_from"></div>
              <div data-control="effective_until"></div>
              <div class="so-config-asset-categories" data-control="asset_categories"></div>
              <div class="so-selected-categories">
                <div class="so-selected-categories__label">Selected Asset Categories</div>
                <div class="so-selected-categories__list"></div>
              </div>
            </div>
            <div class="so-config-actions">
              <button class="btn btn-sm btn-default" data-action="new">New Organogram</button>
              <button class="btn btn-sm btn-default" data-action="sync">Refresh Employees and Assets</button>
              <button class="btn btn-sm btn-primary" data-action="populate-from-plan">Populate from Plan</button>
            </div>
          </div>
        </div>

        <div class="so-section">
          <div class="so-section__hd"><div class="so-section__title">Group Headings</div><div class="so-section__hint">Headings define the major organogram sections and the shift columns available in each section.</div></div>
          <div class="so-section__bd"><div class="so-groups"></div></div>
        </div>

        <div class="so-section">
          <div class="so-section__hd"><div class="so-section__title">Visual Organogram Planner</div><div class="so-section__hint">Drag assets or designations into a group, then assign employees to the resulting shift cells.</div></div>
          <div class="so-section__bd"><div class="so-planner"></div></div>
        </div>

        <div class="so-section">
          <div class="so-section__hd"><div class="so-section__title">Report: Unallocated, Admin Exceptions &amp; Vacancies</div><div class="so-section__hint">A live summary of the same sections in the Excel export - save the organogram to refresh.</div></div>
          <div class="so-section__bd"><div class="so-report-summary"></div></div>
        </div>

        <div class="so-section">
          <div class="so-section__hd"><div class="so-section__title">Reporting Lines</div><div class="so-section__hint">Reporting relationships are kept separate from the staffing matrix so neither view becomes unreadable.</div></div>
          <div class="so-section__bd"><div class="so-reporting"></div></div>
        </div>
      </div>
    `);

    this.make_controls();
    this.bind_shell_events();
  }

  make_controls() {
    this.controls.organogram = frappe.ui.form.make_control({
      parent: this.$main.find('[data-control="organogram"]'),
      df: { fieldtype: "Link", label: "Site Organogram", options: "Site Organogram", fieldname: "organogram" },
      render_input: true,
    });
    this.controls.branch = frappe.ui.form.make_control({
      parent: this.$main.find('[data-control="branch"]'),
      df: { fieldtype: "Link", label: "Site", options: "Branch", fieldname: "branch", reqd: 1 },
      render_input: true,
    });
    this.controls.location = frappe.ui.form.make_control({
      parent: this.$main.find('[data-control="location"]'),
      df: { fieldtype: "Link", label: "Location", options: "Location", fieldname: "location", reqd: 1 },
      render_input: true,
    });
    this.controls.asset_categories = frappe.ui.form.make_control({
      parent: this.$main.find('[data-control="asset_categories"]'),
      df: { fieldtype: "MultiSelectList", label: "Applicable Asset Categories", fieldname: "asset_categories", get_data: txt => frappe.db.get_link_options("Asset Category", txt) },
      render_input: true,
    });
    this.controls.site_plan = frappe.ui.form.make_control({
      parent: this.$main.find('[data-control="site_plan"]'),
      df: { fieldtype: "Link", label: "Site Plan", options: "Site Plan", fieldname: "site_plan" },
      render_input: true,
    });
    this.controls.effective_from = frappe.ui.form.make_control({
      parent: this.$main.find('[data-control="effective_from"]'),
      df: { fieldtype: "Date", label: "Effective From", fieldname: "effective_from", reqd: 1 },
      render_input: true,
    });
    this.controls.effective_until = frappe.ui.form.make_control({
      parent: this.$main.find('[data-control="effective_until"]'),
      df: { fieldtype: "Date", label: "Effective Until (blank = indefinite)", fieldname: "effective_until" },
      render_input: true,
    });

    this.bind_control_change(this.controls.site_plan, async () => {
      if (this.suppress_control_events) return;
      const value = this.controls.site_plan.get_value() || "";
      this.state.site_plan = value;
      this.mark_dirty();
      // Selecting a Site Plan *is* the workflow now (it's the only way to
      // populate an Organogram) - populate immediately instead of making the
      // user find and press the separate button too. The button stays, for
      // re-pulling after the Plan itself is edited later.
      if (value) {
        await this.populate_from_plan();
      }
    });
    this.bind_control_change(this.controls.effective_from, () => {
      if (this.suppress_control_events) return;
      this.state.effective_from = this.controls.effective_from.get_value() || "";
      this.mark_dirty();
    });
    this.bind_control_change(this.controls.effective_until, () => {
      if (this.suppress_control_events) return;
      this.state.effective_until = this.controls.effective_until.get_value() || "";
      this.mark_dirty();
    });

    this.bind_control_change(this.controls.organogram, async () => {
      if (this.suppress_control_events) return;
      const name = this.controls.organogram.get_value() || "";
      if (!name || name === this.state.name) return;
      await this.load_document(name);
    });

    this.bind_control_change(this.controls.branch, async () => {
      if (this.suppress_control_events) return;
      const branch = this.controls.branch.get_value() || "";
      if (branch === this.state.branch) return;
      await this.on_branch_change(branch);
    });

    this.bind_control_change(this.controls.location, () => {
      if (this.suppress_control_events) return;
      const location = this.controls.location.get_value() || "";
      if (location === this.state.location) return;
      this.state.location = location;
      this.mark_dirty();
    });

    this.bind_control_change(this.controls.asset_categories, () => {
      if (this.suppress_control_events) return;
      this.sync_asset_categories_from_control();
      this.render_selected_asset_categories();
      this.mark_dirty();
    });
  }

  bind_control_change(control, handler) {
    if (!control || !control.$input) return;
    const namespace = `.so-designer-${control.df.fieldname}`;
    const run = () => {
      clearTimeout(this._control_load_timer);
      this._control_load_timer = setTimeout(() => Promise.resolve(handler()).catch(err => {
        console.error(err);
        frappe.msgprint({ title: "Organogram Designer", message: err.message || String(err), indicator: "red" });
      }), 0);
    };
    control.$input.off(namespace);
    control.$input.on(`change${namespace} awesomplete-selectcomplete${namespace}`, run);
    if (control.$wrapper) {
      control.$wrapper.off(`awesomplete-selectcomplete${namespace}`);
      control.$wrapper.on(`awesomplete-selectcomplete${namespace}`, run);
    }
  }

  normalize_asset_category_values(value) {
    let values = value;

    if (typeof values === "string") {
      const trimmed = values.trim();
      if (!trimmed) return [];
      try {
        const parsed = JSON.parse(trimmed);
        values = Array.isArray(parsed) ? parsed : [parsed];
      } catch (_) {
        values = trimmed.split(",");
      }
    }

    if (!Array.isArray(values)) values = values ? [values] : [];

    const names = [];
    for (const item of values) {
      let name = "";
      if (typeof item === "string") name = item;
      else if (item && typeof item === "object") {
        name = item.value || item.name || item.label || item.asset_cateogories || "";
      }
      name = String(name || "").trim();
      if (name && !names.includes(name)) names.push(name);
    }
    return names;
  }

  sync_asset_categories_from_control() {
    const control = this.controls.asset_categories;
    const raw = control ? control.get_value() : [];
    const names = this.normalize_asset_category_values(raw);
    this.state.asset_categories = names.map(name => ({ asset_cateogories: name }));
    return names;
  }

  render_selected_asset_categories() {
    const $list = this.$main.find(".so-selected-categories__list");
    if (!$list.length) return;

    const names = (this.state.asset_categories || [])
      .map(row => String(row.asset_cateogories || "").trim())
      .filter(Boolean);

    $list.html(names.length
      ? names.map((name, index) => `
          <span class="so-category-chip">
            ${this.esc(name)}
            <button type="button" data-remove-category="${index}" title="Remove ${this.esc(name)}">×</button>
          </span>
        `).join("")
      : '<span class="so-category-empty">No asset categories selected.</span>');

    $list.find("[data-remove-category]").off("click").on("click", ev => {
      const index = Number(ev.currentTarget.getAttribute("data-remove-category"));
      if (!Number.isInteger(index) || index < 0 || index >= names.length) return;
      names.splice(index, 1);
      this.state.asset_categories = names.map(name => ({ asset_cateogories: name }));
      this.suppress_control_events = true;
      try {
        this.controls.asset_categories.set_value(names);
      } finally {
        setTimeout(() => { this.suppress_control_events = false; }, 0);
      }
      this.render_selected_asset_categories();
      this.mark_dirty();
    });
  }

  build_page_actions() {
    this.page.set_primary_action("Save", () => this.save(), "save");

    this.page.add_inner_button("New Organogram", () => this.start_new_document());
    this.page.add_inner_button("Print", () => this.print_organogram(), "Actions");
    this.page.add_inner_button("Export Excel", () => this.export_excel(), "Actions");
    this.page.add_inner_button("Export Diagram PNG", () => this.export_reporting_png(), "Actions");
    this.page.add_inner_button("Export Diagram PNG (Collapsed)", () => this.export_reporting_png_collapsed(), "Actions");
    this.page.add_inner_button("Import Mappings from Previous Organogram", () => this.import_mappings_from_organogram(), "Actions");

    this.page.add_menu_item("Reload", () => this.reload());
    this.page.add_menu_item("Open DocType Record", () => {
      if (!this.state.name) return frappe.msgprint("Save the organogram first.");
      frappe.set_route("Form", "Site Organogram", this.state.name);
    });
  }

  bind_shell_events() {
    this.$main.on("click", '[data-action="new"]', () => this.start_new_document());
    this.$main.on("click", '[data-action="sync"]', () => this.sync_pools(true));
    this.$main.on("click", '[data-action="populate-from-plan"]', () => this.populate_from_plan());
  }

  async populate_from_plan() {
    const sitePlan = this.controls.site_plan.get_value() || this.state.site_plan;
    if (!sitePlan) {
      frappe.msgprint("Select a Site Plan first.");
      return;
    }
    this.state.site_plan = sitePlan;

    // this.shift_designs is fetched once, at page load - a Shift Design (or
    // Site Plan) created *after* this Designer tab was first opened simply
    // isn't in it. reconcile_shifts() below treats "not in the cache" the
    // same as "0 shift teams", which silently deletes every just-populated
    // row for any group using that Shift Design - not a display glitch, an
    // actual data-loss bug. Refreshing right before that matters most closes
    // it without needing every caller to remember to do so.
    await this.load_shift_designs();

    const r = await frappe.call({
      method: `${SO_PY}.get_site_plan_template`,
      args: { site_plan_name: sitePlan },
      freeze: true,
      freeze_message: "Populating from Site Plan...",
    });

    const template = r.message || {};

    // Groups: add any not already present (matched by group_key). Existing
    // headings are left alone so a re-populate never disturbs something
    // already customised.
    const existingGroupKeys = new Set(this.state.group_headings.map(g => g.group_key));
    let addedGroups = 0;
    for (const g of (template.group_headings || [])) {
      if (!g.group_key || existingGroupKeys.has(g.group_key)) continue;
      this.state.group_headings.push({ group_key: g.group_key, group: g.group || "", shift_design: g.shift_design || "" });
      existingGroupKeys.add(g.group_key);
      addedGroups++;
    }

    // Slots -> shift_mappings: add any Slot not already represented here,
    // and never touch live assignment data (employee/asset/spare_swing) on a
    // row that's since been assigned.
    //
    // Matching a Slot against an already-populated row can't rely on plain
    // row_key equality alone: a Designation row's row_key never changes
    // after populate, but an Asset row's does - the moment a real Asset is
    // committed, assign_asset() rekeys it from MISSING_ASSET::<token> to
    // ASSET::<id> (normalize_mappings() only recognises that prefix), and a
    // Site Plan Slot is asset-agnostic by design, so the template can only
    // ever regenerate the *old* MISSING_ASSET:: key for that same Slot - a
    // literal-key comparison would then never find that row again and
    // duplicate it every time the plan is re-populated. plan_slot_key (the
    // Slot's own row_key, copied once and never touched by anything else)
    // is the actual stable identity and is checked first; the literal
    // row_key match remains as a fallback for rows that predate this field.
    // A resolved Asset row that predates plan_slot_key has no way to prove
    // which Slot it came from any more, so as a last resort it's matched
    // positionally - the Nth still-unlinked existing Asset row in this
    // group/shift claims the Nth such Slot - and plan_slot_key is backfilled
    // onto it so this is a one-time repair, not a recurring guess.
    const rowKey = (row) => `${row.group_key}::${row.shift}::${row.row_key}`;
    const planKey = (row) => (row.plan_slot_key ? `${row.group_key}::${row.shift}::${row.plan_slot_key}` : null);

    const existingRowsByKey = new Map(this.state.shift_mappings.map(r => [rowKey(r), r]));
    const existingRowsByPlanKey = new Map(
      this.state.shift_mappings.filter(r => r.plan_slot_key).map(r => [planKey(r), r])
    );

    const unlinkedAssetQueues = new Map(); // "group_key::shift" -> [rows...], row_order ascending
    for (const r of this.state.shift_mappings) {
      if (r.row_type !== "Asset" || r.plan_slot_key) continue;
      const qKey = `${r.group_key}::${r.shift}`;
      if (!unlinkedAssetQueues.has(qKey)) unlinkedAssetQueues.set(qKey, []);
      unlinkedAssetQueues.get(qKey).push(r);
    }
    for (const queue of unlinkedAssetQueues.values()) {
      queue.sort((a, b) => Number(a.row_order || 999999) - Number(b.row_order || 999999));
    }

    let addedRows = 0;
    let refreshedDesignations = 0;
    let relinkedRows = 0;
    for (const row of (template.shift_mappings || [])) {
      const key = rowKey(row);
      const pKey = planKey(row);
      let existing = (pKey && existingRowsByPlanKey.get(pKey)) || existingRowsByKey.get(key);

      if (!existing && row.row_type === "Asset") {
        const qKey = `${row.group_key}::${row.shift}`;
        const queue = unlinkedAssetQueues.get(qKey);
        if (queue && queue.length) {
          existing = queue.shift();
          existing.plan_slot_key = row.plan_slot_key;
          if (pKey) existingRowsByPlanKey.set(pKey, existing);
          relinkedRows++;
        }
      }

      if (existing) {
        if (!existing.plan_slot_key && row.plan_slot_key) {
          existing.plan_slot_key = row.plan_slot_key;
          if (pKey) existingRowsByPlanKey.set(pKey, existing);
        }
        if (existing.row_type === "Asset" && !existing.designation && row.designation) {
          existing.designation = row.designation;
          refreshedDesignations++;
        }
        if (!existing.resourcing && row.resourcing) existing.resourcing = row.resourcing;
        continue;
      }

      this.state.shift_mappings.push({ ...row });
      existingRowsByKey.set(key, row);
      if (pKey) existingRowsByPlanKey.set(pKey, row);
      addedRows++;
    }

    const lineKey = (l) => `${l.source_group_key}::${l.source_scope}::${l.source_shift || ""}=>${l.target_group_key}::${l.target_scope}::${l.target_shift || ""}`;
    const existingLineKeys = new Set(this.state.reporting_lines.map(lineKey));
    let addedLines = 0;
    for (const line of (template.reporting_lines || [])) {
      const key = lineKey(line);
      if (existingLineKeys.has(key)) continue;
      this.state.reporting_lines.push({ ...line, line_order: this.state.reporting_lines.length + 1 });
      existingLineKeys.add(key);
      addedLines++;
    }

    // A brand new organogram with no Branch/Location chosen yet can take the
    // Plan's own defaults as a starting point - never overwrites a
    // already-chosen Branch/Location.
    if (!this.state.branch && template.branch) {
      await this.on_branch_change(template.branch);
    }
    if (!this.state.location && template.location) {
      this.state.location = template.location;
    }
    // The Plan's own validity window is a sensible default for a brand new
    // Organogram - never overwrites dates the user has already set (e.g. a
    // shorter tenure than the Plan's own window, or re-populating later).
    if (!this.state.effective_from && template.effective_from) {
      this.state.effective_from = template.effective_from;
    }
    if (!this.state.effective_until && template.effective_until) {
      this.state.effective_until = template.effective_until;
    }

    // Asset Categories is required to save, and the Plan's Asset-type Slots
    // are exactly what determines which categories this Organogram actually
    // needs - merge them into whatever's already selected (never remove an
    // already-chosen category the user added by hand).
    const existingCategories = this.normalize_asset_category_values(this.controls.asset_categories.get_value());
    const mergedCategories = [...new Set([...existingCategories, ...(template.asset_categories || [])])];
    const addedCategories = mergedCategories.length - existingCategories.length;
    this.controls.asset_categories.set_value(mergedCategories);
    this.sync_asset_categories_from_control();
    this.render_selected_asset_categories();

    this.ensure_state_keys();
    this.reconcile_shifts();
    this.push_controls();
    this.mark_dirty();
    this.render_all();

    frappe.show_alert({
      message: `Populated from ${template.plan_name || sitePlan}: ${addedGroups} group(s), ${addedRows} slot row(s), ${addedLines} reporting line(s), ${addedCategories} asset categor${addedCategories === 1 ? "y" : "ies"} added${refreshedDesignations ? `, ${refreshedDesignations} designation(s) refreshed` : ""}${relinkedRows ? `, ${relinkedRows} existing Asset row(s) relinked to their Plan Slot (one-time repair)` : ""}.`,
      indicator: "green",
    });
  }

  async load_designations() {
    try {
      const rows = await frappe.db.get_list("Designation", { fields: ["name"], order_by: "name asc", limit: 0 });
      this.designations = rows.map(r => r.name).filter(Boolean);
    } catch (e) {
      this.designations = [];
    }
  }

  async load_shift_designs() {
    try {
      this.shift_designs = await frappe.db.get_list("Shift Design", {
        fields: ["name", "number_of_teams"],
        order_by: "name asc",
        limit: 0,
      });
    } catch (e) {
      this.shift_designs = [];
    }
  }

  async load_document(name) {
    name = String(name || "").trim();
    if (!name) return;
    if (this.dirty && name !== this.state.name) {
      const ok = await this.confirm("Discard unsaved changes and load another organogram?");
      if (!ok) {
        this.suppress_control_events = true;
        try { this.controls.organogram.set_value(this.state.name || ""); }
        finally { this.suppress_control_events = false; }
        return;
      }
    }

    const [r] = await Promise.all([
      frappe.call({
        method: `${SO_PY}.get_site_organogram_designer_state`,
        args: { name },
        freeze: true,
        freeze_message: "Loading organogram...",
      }),
      // Refreshed alongside the load so a Shift Design created after this
      // tab was first opened is already known before render_all() below
      // works out each group's shift columns from it.
      this.load_shift_designs(),
    ]);

    if (!r.message || !r.message.name) {
      frappe.throw(`No Site Organogram data was returned for ${name}.`);
    }

    this.state = Object.assign(this.blank_state(), r.message);
    this.ensure_state_keys();
    this.dirty = false;
    this.line_mode = false;
    this.line_source = null;
    await this.push_controls();
    this.dirty = false;
    this.render_all();
  }

  async reload() {
    if (this.state.name) return this.load_document(this.state.name);
    await this.new_document();
  }

  async start_new_document() {
    if (this.dirty) {
      const ok = await this.confirm("Discard unsaved changes and start a new Site Organogram?");
      if (!ok) return;
    }

    await this.new_document();
  }

  async new_document() {
    this.state = this.blank_state();
    this.dirty = false;
    this.line_mode = false;
    this.line_source = null;
    this._recovery_prompt_key = "";
    await this.push_controls();
    this.dirty = false;
    this.render_all();
  }

  async push_controls() {
    // Link controls' set_value() does a real server round-trip (validating
    // the value) before it resolves and its own 'change' event fires - a
    // bare setTimeout(0) restores suppress_control_events long before that
    // round-trip completes, so the just-loaded record's own control sync
    // ends up re-marking itself dirty via the normal change handlers. Every
    // set_value() call is awaited here instead, so suppression only lifts
    // once every control has genuinely finished settling.
    this.suppress_control_events = true;
    try {
      await Promise.all([
        this.controls.organogram.set_value(this.state.name || ""),
        this.controls.branch.set_value(this.state.branch || ""),
        this.controls.location.set_value(this.state.location || ""),
        this.controls.site_plan.set_value(this.state.site_plan || ""),
        this.controls.effective_from.set_value(this.state.effective_from || ""),
        this.controls.effective_until.set_value(this.state.effective_until || ""),
        this.controls.asset_categories.set_value((this.state.asset_categories || []).map(r => r.asset_cateogories).filter(Boolean)),
      ]);
      this.render_selected_asset_categories();
    } finally {
      this.suppress_control_events = false;
    }
  }

  async on_branch_change(branch) {
    this.state.branch = branch || "";
    this._recovery_prompt_key = "";

    if (!branch) {
      this.state.location = "";
      this.controls.location.set_value("");
      this.mark_dirty();
      return;
    }

    const r = await frappe.call({
      method: `${SO_PY}.get_matching_location_for_branch`,
      args: { branch },
    });

    const location = r.message || "";
    this.state.location = location;

    this.suppress_control_events = true;
    try {
      this.controls.location.set_value(location);
    } finally {
      setTimeout(() => { this.suppress_control_events = false; }, 0);
    }

    this.mark_dirty();

    const recovered = await this.offer_previous_organogram(branch, location);
    if (!recovered) {
      await this.sync_pools(false);
    }
  }

  async offer_previous_organogram(branch, location) {
    if (this.state.name || !branch || !location) return false;

    const promptKey = `${branch}::${location}`;
    if (this._recovery_prompt_key === promptKey) return false;
    this._recovery_prompt_key = promptKey;

    const result = await frappe.call({
      method: `${SO_PY}.list_site_organograms_for_designer`,
      args: { branch, limit: 50 },
      freeze: true,
      freeze_message: "Checking for previous organograms...",
    });

    const matches = (result.message || [])
      .filter(row => row.name && row.branch === branch && row.location === location)
      .sort((a, b) => String(b.modified || "").localeCompare(String(a.modified || "")))
      .slice(0, 10);

    if (!matches.length) return false;

    const usePrevious = await this.confirm(
      `Previous Site Organograms exist for Site <b>${this.esc(branch)}</b> and Location <b>${this.esc(location)}</b>.<br><br>Use one as the basis for this new organogram?`
    );

    if (!usePrevious) return false;

    const labels = matches.map(row => {
      const modified = row.modified ? frappe.datetime.str_to_user(row.modified) : "";
      return modified ? `${row.name} — ${modified}` : row.name;
    });

    const selected = await new Promise(resolve => {
      let completed = false;
      const dialog = new frappe.ui.Dialog({
        title: "Select Previous Site Organogram",
        fields: [
          {
            fieldtype: "Select",
            fieldname: "source",
            label: "Previous Site Organogram",
            options: labels.join("\n"),
            default: labels[0],
            reqd: 1,
          },
        ],
        primary_action_label: "Use as Basis",
        primary_action(values) {
          completed = true;
          dialog.hide();
          resolve(values.source || "");
        },
      });
      dialog.onhide = () => {
        if (!completed) resolve("");
      };
      dialog.show();
    });

    if (!selected) return false;

    const index = labels.indexOf(selected);
    if (index < 0) return false;

    await this.apply_previous_organogram(matches[index].name, branch, location);
    return true;
  }

  async apply_previous_organogram(sourceName, branch, location) {
    const [result] = await Promise.all([
      frappe.call({
        method: `${SO_PY}.get_site_organogram_template`,
        args: { source_name: sourceName },
        freeze: true,
        freeze_message: "Recovering previous organogram...",
      }),
      // Same reconcile_shifts() staleness risk as populate_from_plan() -
      // this also calls it further down, on whatever's in this.shift_designs.
      this.load_shift_designs(),
    ]);

    const template = result.message || {};

    this.state.name = "";
    this.state.modified = "";
    this.state.docstatus = 0;
    this.state.branch = branch;
    this.state.location = location;
    this.state.asset_categories = (template.asset_categories || []).map(row => ({
      asset_cateogories: row.asset_cateogories || "",
    })).filter(row => row.asset_cateogories);
    this.state.group_headings = (template.group_headings || []).map(row => ({
      group_key: row.group_key || this.new_group_key(),
      group: row.group || "",
      shift_design: row.shift_design || "",
    }));
    this.state.employees = (template.employees || []).map(row => ({ ...row }));
    this.state.assets = (template.assets || []).map(row => ({ ...row }));
    this.state.shift_mappings = (template.shift_mappings || []).map(row => ({ ...row }));
    this.state.reporting_lines = (template.reporting_lines || []).map(row => ({ ...row }));

    this.ensure_state_keys();
    this.reconcile_shifts();
    await this.sync_pools(false);
    this.push_controls();
    this.mark_dirty();
    this.render_all();

    frappe.show_alert({
      message: `Recovered ${sourceName} as the basis for a new organogram.`,
      indicator: "green",
    });
  }

  // Pulls Employee assignments from a previously-built Site Organogram onto
  // this one's *current* structure (typically already populated from a new
  // Site Plan via populate_from_plan()) - unlike apply_previous_organogram()
  // above, which replaces the whole structure wholesale, this only overlays
  // mappings row by row and leaves every row this organogram doesn't share
  // with the source untouched. Asset rows match by the actual Asset (a
  // stable identity); Designation rows have no such identity (row_key's own
  // token is random - see _row_key_for_designation() server-side), so
  // duplicate Designation rows within the same Group/Shift/label are paired
  // positionally, in row_order, oldest first - the 1st Dozer Operator row in
  // the old organogram lines up with the 1st Dozer Operator row here, the
  // 2nd with the 2nd, and so on.
  async import_mappings_from_organogram() {
    if (!this.state.branch) return frappe.msgprint(__("Select a Site first."));

    const result = await frappe.call({
      method: `${SO_PY}.list_site_organograms_for_designer`,
      args: { branch: this.state.branch, limit: 50 },
      freeze: true,
      freeze_message: __("Looking for previous organograms..."),
    });

    const matches = (result.message || []).filter(row => row.name && row.name !== this.state.name);
    if (!matches.length) {
      frappe.msgprint(__("No other Site Organograms exist yet for Site {0}.", [this.state.branch]));
      return;
    }

    const labels = matches.map(row => {
      const modified = row.modified ? frappe.datetime.str_to_user(row.modified) : "";
      const loc = row.location ? ` (${row.location})` : "";
      return modified ? `${row.name}${loc} — ${modified}` : `${row.name}${loc}`;
    });

    const values = await new Promise(resolve => {
      let completed = false;
      const dialog = new frappe.ui.Dialog({
        title: __("Import Mappings from Previous Organogram"),
        fields: [
          {
            fieldtype: "Select",
            fieldname: "source",
            label: __("Source Site Organogram"),
            options: labels.join("\n"),
            default: labels[0],
            reqd: 1,
          },
          {
            fieldtype: "Check",
            fieldname: "overwrite",
            label: __("Overwrite slots that already have an Employee assigned here"),
            default: 0,
          },
        ],
        primary_action_label: __("Import"),
        primary_action(vals) {
          completed = true;
          dialog.hide();
          resolve(vals);
        },
      });
      dialog.onhide = () => { if (!completed) resolve(null); };
      dialog.show();
    });

    if (!values || !values.source) return;

    const index = labels.indexOf(values.source);
    if (index < 0) return;
    const sourceName = matches[index].name;

    const templateResult = await frappe.call({
      method: `${SO_PY}.get_site_organogram_template`,
      args: { source_name: sourceName },
      freeze: true,
      freeze_message: __("Loading {0}...", [sourceName]),
    });

    const sourceMappings = (templateResult.message || {}).shift_mappings || [];
    const summary = this.apply_mapping_import(sourceMappings, !!values.overwrite);

    this.mark_dirty();
    this.render_all();

    frappe.msgprint({
      title: __("Mappings Imported"),
      indicator: "green",
      message: __(
        "From {0}: {1} slot(s) filled. {2} already had an Employee assigned and were left as-is. {3} matched a row in the source organogram that was itself vacant. {4} had no equivalent row in the source organogram.",
        [sourceName, summary.filled, summary.skipped, summary.source_vacant, summary.no_match]
      ),
    });
  }

  // Pure matching/merge logic, split out from import_mappings_from_organogram()
  // so it operates purely on this.state.shift_mappings with no network
  // round-trip inside the matching itself.
  apply_mapping_import(sourceMappings, overwrite) {
    const bucketKey = (group, shift, label) => `${group}::${shift}::${label}`;

    const sortedSource = [...sourceMappings].sort(
      (a, b) => Number(a.row_order || 999999) - Number(b.row_order || 999999)
    );

    const assetIndex = new Map();
    const designationBuckets = new Map();

    for (const row of sortedSource) {
      if (row.row_type === "Asset" && row.asset) {
        assetIndex.set(`${row.group}::${row.shift}::${row.asset}`, row);
      } else if (row.row_type === "Designation") {
        const key = bucketKey(row.group, row.shift, row.row_label || "");
        if (!designationBuckets.has(key)) designationBuckets.set(key, []);
        designationBuckets.get(key).push(row);
      }
    }

    const designationCursors = new Map();
    let filled = 0, skipped = 0, source_vacant = 0, no_match = 0;

    const targetRows = [...(this.state.shift_mappings || [])].sort(
      (a, b) => Number(a.row_order || 999999) - Number(b.row_order || 999999)
    );

    for (const target of targetRows) {
      if (target.spare_swing) continue;

      let source = null;
      if (target.row_type === "Asset" && target.asset) {
        source = assetIndex.get(`${target.group}::${target.shift}::${target.asset}`) || null;
      } else if (target.row_type === "Designation") {
        const key = bucketKey(target.group, target.shift, target.row_label || "");
        const bucket = designationBuckets.get(key);
        if (bucket) {
          const cursor = designationCursors.get(key) || 0;
          source = bucket[cursor] || null;
          designationCursors.set(key, cursor + 1);
        }
      }

      if (!source) { no_match += 1; continue; }
      if (!source.employee) { source_vacant += 1; continue; }
      if (target.employee && !overwrite) { skipped += 1; continue; }

      target.employee = source.employee;
      target.missing_employee = source.missing_employee ? 1 : 0;
      target.acting = source.acting ? 1 : 0;
      filled += 1;
    }

    return { filled, skipped, source_vacant, no_match };
  }

  async sync_pools(show_message) {
    if (!this.state.branch) return frappe.msgprint("Select a Site first.");
    const currentEmployeeIds = (this.state.employees || []).map(r => r.employee).filter(Boolean);
    const emp = await frappe.call({
      method: `${SO_PY}.sync_employees`,
      args: {
        branch: this.state.branch,
        current_employees: JSON.stringify(currentEmployeeIds),
        auto_employees: JSON.stringify([...this.auto_synced_employee_ids]),
      },
    });
    const toAdd = (emp.message?.to_add || []).filter(r => r.employee);
    const toRemove = new Set(emp.message?.to_remove || []);

    // Keep everything already in the pool except IDs this session itself
    // auto-added before and that no longer Branch-match (to_remove is only
    // ever drawn from auto_synced_employee_ids - see that set's own
    // comment) - a manually-added "missing" Employee, or anything already
    // in the pool from a previous session, is never in that set, so a Sync
    // can never silently strip them back out.
    this.state.employees = (this.state.employees || []).filter(
      r => r.employee && !toRemove.has(r.employee)
    ).concat(toAdd);

    toRemove.forEach(id => this.auto_synced_employee_ids.delete(id));
    toAdd.forEach(r => this.auto_synced_employee_ids.add(r.employee));

    if (this.state.location) {
      const cats = (this.state.asset_categories || []).map(r => r.asset_cateogories).filter(Boolean);
      const assets = await frappe.call({
        method: `${SO_PY}.sync_assets`,
        args: { location: this.state.location, asset_categories: JSON.stringify(cats), current_assets: JSON.stringify([]), auto_assets: JSON.stringify([]) },
      });
      this.state.assets = (assets.message?.to_add || []).filter(r => r.asset);
    }

    this.reconcile_missing_assignments();
    this.mark_dirty();
    this.render_planner();
    if (show_message) frappe.show_alert({ message: "Employees and assets refreshed.", indicator: "green" });
  }

  add_missing_employee() {
    const existingIds = new Set((this.state.employees || []).map(r => r.employee));

    const dialog = new frappe.ui.Dialog({
      title: __("Add Missing Employee"),
      fields: [
        {
          fieldname: "employee",
          fieldtype: "Link",
          options: "Employee",
          label: __("Employee"),
          reqd: 1,
          description: __(
            "Any Active Employee, even if their own record's Branch is elsewhere - use this for " +
            "someone who genuinely works here too (e.g. a shared Engineering/Maintenance resource)."
          ),
          get_query: () => ({
            filters: { status: "Active", name: ["not in", [...existingIds]] },
          }),
        },
      ],
      primary_action_label: __("Add"),
      primary_action: async (values) => {
        if (existingIds.has(values.employee)) {
          frappe.msgprint(__("That Employee is already in the pool."));
          return;
        }

        const r = await frappe.call({
          method: `${SO_PY}.get_employee_details`,
          args: { employee: values.employee },
        });
        const details = r.message || {};

        this.state.employees.push({
          employee: values.employee,
          employee_name: details.employee_name || values.employee,
          designation: details.designation || "",
          branch: details.branch || "",
        });
        // Deliberately NOT added to auto_synced_employee_ids - a manual
        // add is never a candidate for a later Sync's to_remove.
        this.mark_dirty();
        this.render_planner();
        dialog.hide();

        if (details.branch && details.branch !== this.state.branch) {
          frappe.show_alert({
            message: __("Added - note {0}'s own Employee record shows Branch {1}, not {2}.", [
              details.employee_name || values.employee, details.branch, this.state.branch,
            ]),
            indicator: "orange",
          }, 7);
        } else {
          frappe.show_alert({ message: __("Employee added to the pool."), indicator: "green" });
        }
      },
    });

    dialog.show();
  }

  reconcile_missing_assignments() {
    const emps = new Set(this.state.employees.map(r => r.employee));
    const assets = new Set(this.state.assets.map(r => r.asset));
    for (const row of this.state.shift_mappings) {
      if (row.employee && !emps.has(row.employee)) { row.employee = ""; row.missing_employee = 1; }
      if (row.row_type === "Asset" && row.asset && !assets.has(row.asset)) { row.asset = ""; row.missing_asset = 1; }
    }
  }

  mark_dirty() {
    this.dirty = true;
    this.update_status();
  }

  update_status() {
    const $s = this.$main.find(".so-doc-status");
    const name = this.state.name || "New Site Organogram";
    const status = this.state.docstatus === 1 ? "Submitted" : this.state.docstatus === 2 ? "Cancelled" : "Draft";
    $s.html(`<span>${this.esc(name)} · ${status}</span>${this.dirty ? ' <span class="sdm-dirty">· Unsaved</span>' : ""}`);
  }

  ensure_state_keys() {
    const seen = new Set();
    for (const g of this.state.group_headings || []) {
      if (!g.group_key || seen.has(g.group_key)) g.group_key = this.new_group_key();
      seen.add(g.group_key);
    }
    this.sync_group_references();
  }

  new_group_key() { return `GRP::${frappe.utils.get_random(10)}`; }
  new_designation_key(label) { return `DESIG::${label || "Unlinked Role"}::${frappe.utils.get_random(6)}`; }
  shift_design_team_count(designName) {
    const row = (this.shift_designs || []).find(d => d.name === designName);
    return row ? Math.max(0, Number(row.number_of_teams) || 0) : 0;
  }
  slots_for_count(count) {
    return Array.from({ length: Math.max(0, Math.min(20, count)) }, (_, i) => `Shift ${String.fromCharCode(65 + i)}`);
  }
  shifts_for_group(g) {
    return this.slots_for_count(this.shift_design_team_count(g.shift_design));
  }

  sync_group_references() {
    const byKey = new Map(this.state.group_headings.map(g => [g.group_key, g]));
    const byName = new Map(this.state.group_headings.map(g => [g.group, g]));
    for (const row of this.state.shift_mappings) {
      const g = byKey.get(row.group_key) || byName.get(row.group);
      if (g) { row.group_key = g.group_key; row.group = g.group; }
    }
    for (const line of this.state.reporting_lines) {
      for (const p of ["source","target"]) {
        const g = byKey.get(line[`${p}_group_key`]) || byName.get(line[`${p}_group`]);
        if (g) { line[`${p}_group_key`] = g.group_key; line[`${p}_group`] = g.group; }
      }
    }
  }

  reconcile_shifts() {
    const valid = new Map(this.state.group_headings.map(g => [g.group_key, new Set(this.shifts_for_group(g))]));
    this.state.shift_mappings = this.state.shift_mappings.filter(r => !r.group_key || !valid.has(r.group_key) || valid.get(r.group_key).has(r.shift));
    for (const line of this.state.reporting_lines) {
      if (line.source_scope === "Shift" && valid.has(line.source_group_key) && !valid.get(line.source_group_key).has(line.source_shift)) line.source_shift = "";
      if (line.target_scope === "Shift" && valid.has(line.target_group_key) && !valid.get(line.target_group_key).has(line.target_shift)) line.target_shift = "";
    }
  }

  render_all() {
    this.update_status();
    this.render_selected_asset_categories();
    this.render_groups();
    this.render_planner();
    this.render_report_summary();
    this.render_reporting();
  }

  async render_report_summary() {
    const $w = this.$main.find(".so-report-summary");
    if (!$w.length) return;

    if (!this.state.name) {
      $w.html('<div class="so-empty">Save the organogram to see the unallocated/exception/vacancy report.</div>');
      return;
    }

    let summary;
    try {
      const r = await frappe.call({ method: `${SO_PY}.get_site_organogram_report_summary`, args: { name: this.state.name } });
      summary = r.message || {};
    } catch (_) {
      $w.html('<div class="so-empty">Could not load the report summary.</div>');
      return;
    }

    const chip = (label, count) => `<div class="so-summary-chip"><span>${this.esc(label)}</span><b>${count}</b></div>`;

    const designationRows = Object.entries(summary.vacant_by_designation || {}).sort((a, b) => a[0].localeCompare(b[0]));
    const adminEmployeeRows = summary.admin_exception_employees || [];
    const adminAssetRows = summary.admin_exception_assets || [];

    $w.html(`
      <div class="so-summary-chips">
        ${chip("Unallocated Employees", summary.unallocated_employee_count || 0)}
        ${chip("Unallocated Assets", summary.unallocated_asset_count || 0)}
        ${chip("Total Unfilled Vacancies", summary.total_unfilled_vacancies || 0)}
      </div>
      <div class="so-summary-tables">
        <div class="so-summary-table">
          <div class="so-summary-table__title">Vacant Positions per Designation</div>
          ${designationRows.length ? `<table class="so-table"><tbody>${designationRows.map(([label, count]) => `<tr><td>${this.esc(label)}</td><td>${count}</td></tr>`).join("")}</tbody></table>` : '<div class="so-empty">None.</div>'}
        </div>
        <div class="so-summary-table">
          <div class="so-summary-table__title">Admin Exceptions — Employees</div>
          ${adminEmployeeRows.length ? `<table class="so-table"><tbody>${adminEmployeeRows.map(row => `<tr><td>${this.esc(row[0])}</td><td>${this.esc(row[1])}</td><td>${this.esc(row[2])}</td><td>Branch: ${this.esc(row[3])}</td></tr>`).join("")}</tbody></table>` : '<div class="so-empty">None.</div>'}
        </div>
        <div class="so-summary-table">
          <div class="so-summary-table__title">Admin Exceptions — Assets</div>
          ${adminAssetRows.length ? `<table class="so-table"><tbody>${adminAssetRows.map(row => `<tr><td>${this.esc(row[0])}</td><td>${this.esc(row[1])}</td><td>${this.esc(row[2])}</td><td>Location: ${this.esc(row[3])}</td></tr>`).join("")}</tbody></table>` : '<div class="so-empty">None.</div>'}
        </div>
      </div>
    `);
  }

  render_groups() {
    const $w = this.$main.find(".so-groups");
    const rows = this.state.group_headings || [];
    $w.html(`
      ${rows.length ? `<table class="so-table"><tbody>${rows.map((g,i) => `
        <tr data-group-index="${i}">
          <td><input class="form-control" data-group-field="group" value="${this.esc(g.group || "")}" placeholder="Heading name"></td>
          <td><select class="form-control" data-group-field="shift_design">
            <option value="">${this.esc("Select Shift Design")}</option>
            ${(this.shift_designs || []).map(d => `<option value="${this.esc(d.name)}" ${g.shift_design===d.name?"selected":""}>${this.esc(d.name)} (${d.number_of_teams})</option>`).join("")}
          </select></td>
          <td class="so-group-remove-cell"><button class="so-icon-btn" data-group-action="remove" title="Remove">×</button></td>
        </tr>`).join("")}</tbody></table>` : '<div class="so-empty">No group headings configured.</div>'}
      <button class="btn btn-sm btn-default" data-group-action="add">Add Group Heading</button>
    `);

    $w.find('[data-group-action="add"]').on("click", () => {
      this.state.group_headings.push({ group_key:this.new_group_key(), group:"", shift_design:"" });
      this.mark_dirty(); this.render_groups(); this.render_planner(); this.render_reporting();
    });
    $w.find('[data-group-action="remove"]').on("click", async ev => {
      const i = Number($(ev.currentTarget).closest("tr").data("group-index"));
      const g = this.state.group_headings[i];
      if (!g) return;
      const ok = await this.confirm(`Remove heading “${g.group || "Unnamed"}” and its mappings/reporting lines?`);
      if (!ok) return;
      this.state.group_headings.splice(i,1);
      this.state.shift_mappings = this.state.shift_mappings.filter(r => r.group_key !== g.group_key);
      this.state.reporting_lines = this.state.reporting_lines.filter(r => r.source_group_key !== g.group_key && r.target_group_key !== g.group_key);
      this.mark_dirty(); this.render_all();
    });
    $w.find("[data-group-field]").on("change", ev => {
      const $tr = $(ev.currentTarget).closest("tr");
      const i = Number($tr.data("group-index"));
      const field = ev.currentTarget.getAttribute("data-group-field");
      const g = this.state.group_headings[i];
      if (!g) return;
      const oldName = g.group;
      g[field] = ev.currentTarget.value || "";
      if (field === "group") {
        for (const r of this.state.shift_mappings) if (r.group_key === g.group_key || r.group === oldName) { r.group_key=g.group_key; r.group=g.group; }
        for (const l of this.state.reporting_lines) {
          if (l.source_group_key === g.group_key || l.source_group === oldName) { l.source_group_key=g.group_key; l.source_group=g.group; }
          if (l.target_group_key === g.group_key || l.target_group === oldName) { l.target_group_key=g.group_key; l.target_group=g.group; }
        }
      } else this.reconcile_shifts();
      this.mark_dirty(); this.render_planner(); this.render_reporting();
    });
  }

  mapping_rows_for_group(g) {
    const byKey = new Map();
    this.state.shift_mappings.filter(r => r.group_key === g.group_key || r.group === g.group).sort((a,b)=>(Number(a.row_order)||9999)-(Number(b.row_order)||9999)).forEach(r => { if (r.row_key && !byKey.has(r.row_key)) byKey.set(r.row_key,r); });
    return [...byKey.values()];
  }

  find_mapping(groupKey, shift, rowKey) { return this.state.shift_mappings.find(r => r.group_key===groupKey && r.shift===shift && r.row_key===rowKey); }
  employee_by_id(id) { return this.state.employees.find(e => e.employee===id); }
  asset_by_id(id) { return this.state.assets.find(a => a.asset===id); }

  render_planner() {
    const $w = this.$main.find(".so-planner");

    // The pool search input is rebuilt from scratch below (debounced on
    // every keystroke) - a plain $w.html() replace drops focus from under
    // the user after the very first character. Capture focus/cursor state
    // beforehand and restore it onto the freshly-rendered input afterwards.
    const searchEl = $w.find("[data-pool-search]").get(0);
    const searchHadFocus = !!searchEl && document.activeElement === searchEl;
    const searchSelection = searchHadFocus ? [searchEl.selectionStart, searchEl.selectionEnd] : null;

    const assignedEmployees = new Set(this.state.shift_mappings.map(r=>r.employee).filter(Boolean));
    const assignedAssets = new Set(this.state.shift_mappings.filter(r=>r.row_type==="Asset"&&r.asset).map(r=>r.asset));
    const q = this.pool_query.toLowerCase();
    const empDesignations = [...new Set(this.state.employees.map(e=>e.designation).filter(Boolean))].sort();

    const poolItems = this.pool_mode === "employees"
      ? this.state.employees.filter(e=>!assignedEmployees.has(e.employee)).filter(e=>!this.pool_designation||e.designation===this.pool_designation).filter(e=>!q||`${e.employee} ${e.employee_name} ${e.designation}`.toLowerCase().includes(q)).map(e=>this.employee_card(e,"employee")).join("")
      : this.pool_mode === "assets"
      ? this.state.assets.filter(a=>!assignedAssets.has(a.asset)).filter(a=>!q||`${a.asset} ${a.item_name} ${a.asset_category}`.toLowerCase().includes(q)).map(a=>this.asset_card(a)).join("")
      : this.designations.filter(d=>!q||d.toLowerCase().includes(q)).map(d=>this.designation_card(d)).join("");

    const groupsHtml = this.state.group_headings.filter(g=>g.group).map(g => {
      const shifts = this.shifts_for_group(g);
      const rows = this.mapping_rows_for_group(g);
      return `<div class="so-group">
        <div class="so-group__hd"><div class="so-group__name">${this.esc(g.group)}</div><div class="so-group__mode">${this.esc(g.shift_design)}</div></div>
        <div class="so-gridwrap"><div class="so-grid" data-drop="grid" data-group-key="${this.esc(g.group_key)}">
          <div class="so-grid__hdr"><div class="so-hcell so-h-left">Asset / Designation</div>${shifts.map(s=>`<div class="so-hcell so-h-slot">${this.esc(s)}</div>`).join("")}</div>
          ${rows.length ? rows.map(identity => { const vacantAssetRow = identity.row_type === "Asset" && !identity.asset; return `<div class="so-grid__row so-rowdrag" draggable="true" data-drag-type="row" data-group-key="${this.esc(g.group_key)}" data-row-key="${this.esc(identity.row_key)}">
            <div class="so-leftcell ${vacantAssetRow ? "so-leftcell--droppable" : ""}" ${vacantAssetRow ? `data-drop="row-asset" data-group-key="${this.esc(g.group_key)}" data-row-key="${this.esc(identity.row_key)}" title="${this.esc(__("Drop a specific Asset here to fill this slot"))}"` : ""}>${this.row_label(identity)}</div>
            ${shifts.map(s=>this.slot_html(g,s,identity)).join("")}
          </div>`; }).join("") : '<div class="so-empty so-grid-empty">Drop an Asset or Designation into this group to create rows.</div>'}
        </div></div>
      </div>`;
    }).join("") || '<div class="so-empty">Add at least one Group Heading before planning the organogram.</div>';

    $w.html(`<div class="so-wrap"><div class="so-left">${groupsHtml}</div><div class="so-right so-panel">
      <div class="so-panel__hd"><strong>${this.pool_mode==="employees"?"Unallocated Employees":this.pool_mode==="assets"?"Assets Pool":"Designations Pool"}</strong><div class="so-tabs">
        ${["employees","assets","designations"].map(m=>`<button class="so-tab ${m===this.pool_mode?"is-active":""}" data-pool-mode="${m}">${m[0].toUpperCase()+m.slice(1)}</button>`).join("")}
      </div></div>
      <div class="so-panel__bd"><div class="so-filters"><input class="form-control" data-pool-search placeholder="Search..." value="${this.esc(this.pool_query)}"></div>
        ${this.pool_mode==="employees"?`<div class="so-filters"><select class="form-control" data-pool-designation><option value="">All designations</option>${empDesignations.map(d=>`<option ${d===this.pool_designation?"selected":""}>${this.esc(d)}</option>`).join("")}</select></div>`:""}
        ${this.pool_mode==="employees"?`<div class="so-filters"><button type="button" class="btn btn-xs btn-default" data-action="add-missing-employee" title="${__("Add an Employee who genuinely works here even though their own record's Branch says elsewhere - e.g. a shared Engineering/Maintenance resource.")}">+ ${__("Add Missing Employee")}</button></div>`:""}
        <div class="so-pool-drop" data-drop="pool">Drop here to unassign or remove row</div><div class="so-pool">${poolItems||'<div class="so-empty">No matching unallocated items.</div>'}</div>
      </div></div></div>`);

    this.bind_planner_events($w);
    $w.find('[data-action="add-missing-employee"]').on("click", () => this.add_missing_employee());

    if (searchHadFocus) {
      const newSearchEl = $w.find("[data-pool-search]").get(0);
      if (newSearchEl) {
        newSearchEl.focus();
        newSearchEl.setSelectionRange(searchSelection[0], searchSelection[1]);
      }
    }
  }

  employee_card(e,type,payload) {
    const differentBranch = e.branch && this.state.branch && e.branch !== this.state.branch;
    const branchTag = differentBranch
      ? `<div class="so-card__warning" title="${this.esc(__("This Employee's own record shows Branch {0}, not {1}.", [e.branch, this.state.branch]))}">&#9888; ${__("Home")}: ${this.esc(e.branch)}</div>`
      : "";
    const supplier = e.resourcing==="Supplier";
    const resourcingToggle = type==="employee"
      ? `<button type="button" class="so-resourcing-toggle ${supplier?"is-supplier":""}" data-action="toggle-emp-resourcing" data-employee="${this.esc(e.employee)}" title="${__("Toggle whether this Employee is Company or Supplier resourced")}">${supplier?__("Supplier"):__("Company")}</button>`
      : "";
    return `<div class="so-card ${differentBranch?"so-card--branch-exception":""}" draggable="true" data-drag-type="${type}" data-employee="${this.esc(e.employee)}" ${payload?`data-payload='${this.esc(JSON.stringify(payload))}'`:""}><div class="so-card__title">${this.esc(e.employee_name||e.employee)} (${this.esc(e.employee)})</div><div class="so-card__meta">${this.esc(e.designation||"")}</div>${branchTag}${resourcingToggle}</div>`;
  }
  asset_card(a) { const supplier=a.resourcing==="Supplier"; return `<div class="so-card" draggable="true" data-drag-type="asset" data-asset="${this.esc(a.asset)}"><div class="so-card__title">${this.esc(a.asset)}</div><div class="so-card__meta">${this.esc(a.item_name||a.asset_category||"")}</div><button type="button" class="so-resourcing-toggle ${supplier?"is-supplier":""}" data-action="toggle-asset-resourcing" data-asset="${this.esc(a.asset)}" title="${__("Toggle whether this Asset is Company or Supplier resourced")}">${supplier?__("Supplier"):__("Company")}</button></div>`; }
  designation_card(d) { return `<div class="so-card" draggable="true" data-drag-type="designation" data-designation="${this.esc(d)}"><div class="so-card__title">${this.esc(d)}</div></div>`; }
  row_label(r) { const supplier=r.resourcing==="Supplier"; const resourcingToggle=`<button type="button" class="so-resourcing-toggle ${supplier?"is-supplier":""}" data-action="toggle-mapping-resourcing" data-group-key="${this.esc(r.group_key)}" data-row-key="${this.esc(r.row_key)}" title="${__("Toggle whether this position is Company or Supplier resourced")}">${supplier?__("Supplier"):__("Company")}</button>`; if(r.row_type==="Asset"){ const a=this.asset_by_id(r.asset); const spare=!!r.spare_swing; return `<div class="so-rowlabel ${spare?"is-spare":""}"><div class="so-rowlabel__title">${this.esc(a?.asset||r.row_label||"Missing")}</div><div class="so-rowlabel__meta">${this.esc(a?.item_name||a?.asset_category||"")}</div><button type="button" class="so-spare-toggle ${spare?"is-active":""}" data-action="toggle-spare" data-group-key="${this.esc(r.group_key)}" data-row-key="${this.esc(r.row_key)}" title="${__("Mark this Asset as Spare / Swing — it won't accept Employees")}">${spare?__("Spare / Swing"):__("Mark Spare / Swing")}</button><button type="button" class="so-designation-toggle ${r.designation?"is-active":""}" data-action="set-designation" data-group-key="${this.esc(r.group_key)}" data-row-key="${this.esc(r.row_key)}" title="${__("Set the default Designation for this Asset — used to count vacancies by role")}">${this.esc(r.designation||__("Set Designation"))}</button>${resourcingToggle}</div>`;} return `<div class="so-rowlabel so-rowlabel--desig"><div class="so-rowlabel__title">${this.esc(r.row_label||"Designation")}</div></div>${resourcingToggle}`; }
  slot_html(g,shift,identity) { const r=this.find_mapping(g.group_key,shift,identity.row_key); const spare=!!r?.spare_swing; const e=r?.employee?this.employee_by_id(r.employee):null; const acting=!!(e&&r?.acting); const stateClass=spare?"is-spare":e?"is-filled":"is-empty"; const dropAttr=spare?"":`data-drop="cell"`; const actingToggle=e?`<button type="button" class="so-acting-toggle ${acting?"is-active":""}" data-action="toggle-acting" data-group-key="${this.esc(g.group_key)}" data-shift="${this.esc(shift)}" data-row-key="${this.esc(identity.row_key)}" title="${__("Mark this Employee as Acting in this role")}">${acting?__("Acting"):__("Mark Acting")}</button>`:""; return `<div class="so-slot ${stateClass} ${acting?"is-acting":""}" ${dropAttr} data-group-key="${this.esc(g.group_key)}" data-shift="${this.esc(shift)}" data-row-key="${this.esc(identity.row_key)}">${e?this.employee_card(e,"assigned",{group_key:g.group_key,shift,row_key:identity.row_key}):spare?'<span class="so-vacant so-vacant--spare">Spare</span>':'<span class="so-vacant">Vacant</span>'}${actingToggle}</div>`; }

  bind_planner_events($w) {
    $w.find("[data-pool-mode]").on("click",e=>{this.pool_mode=e.currentTarget.dataset.poolMode;this.render_planner();});
    $w.find("[data-pool-search]").on("input",this.debounce(e=>{this.pool_query=e.target.value||"";this.render_planner();},150));
    $w.find("[data-pool-designation]").on("change",e=>{this.pool_designation=e.target.value||"";this.render_planner();});
    $w.find('[draggable="true"]').on("dragstart",e=>{
      // dragstart bubbles, and a row's own draggable="true" wrapper
      // (so-rowdrag) contains draggable employee cards - without this, the
      // card's dragstart (correctly setting a type:"assigned" payload) would
      // bubble up into the ancestor row's own dragstart handler, which
      // overwrites dataTransfer with a type:"row" payload instead, so
      // dropping an employee on the "unassign" zone deleted the whole row.
      e.stopPropagation();
      const el=e.currentTarget; const type=el.dataset.dragType; let p={type};
      if(type==="employee"||type==="assigned"){p.employee=el.dataset.employee;if(el.dataset.payload)try{p.from=JSON.parse(el.dataset.payload);}catch(_){}}
      if(type==="asset")p.asset=el.dataset.asset;
      if(type==="designation")p.designation=el.dataset.designation;
      if(type==="row"){p.group_key=el.dataset.groupKey;p.row_key=el.dataset.rowKey;}
      e.originalEvent.dataTransfer.setData("application/json",JSON.stringify(p)); e.originalEvent.dataTransfer.effectAllowed="move";
    });
    $w.find("[data-drop]").on("dragover",e=>{e.preventDefault();$(e.currentTarget).addClass("so-over");}).on("dragleave",e=>$(e.currentTarget).removeClass("so-over")).on("drop",async e=>{
      e.preventDefault();$(e.currentTarget).removeClass("so-over");let p;try{p=JSON.parse(e.originalEvent.dataTransfer.getData("application/json"));}catch(_){return;}
      const type=e.currentTarget.dataset.drop;
      if(type==="grid"){if(p.type==="asset")this.add_row(e.currentTarget.dataset.groupKey,"Asset",p.asset);if(p.type==="designation")this.add_row(e.currentTarget.dataset.groupKey,"Designation",p.designation);}
      if(type==="row-asset"&&p.type==="asset")this.assign_asset(e.currentTarget.dataset.groupKey,e.currentTarget.dataset.rowKey,p.asset);
      if(type==="cell"&&p.type==="employee")this.assign_employee(e.currentTarget.dataset.groupKey,e.currentTarget.dataset.shift,e.currentTarget.dataset.rowKey,p.employee,p.from);
      if(type==="pool"){if(p.type==="assigned"&&p.from)this.unassign(p.from);if(p.type==="row")this.remove_row(p.group_key,p.row_key);}
    });
    $w.find('[data-action="toggle-spare"]').on("click",e=>{e.stopPropagation();this.toggle_spare_swing(e.currentTarget.dataset.groupKey,e.currentTarget.dataset.rowKey);});
    $w.find('[data-action="toggle-acting"]').on("click",e=>{e.stopPropagation();this.toggle_acting(e.currentTarget.dataset.groupKey,e.currentTarget.dataset.shift,e.currentTarget.dataset.rowKey);});
    $w.find('[data-action="set-designation"]').on("click",e=>{e.stopPropagation();this.prompt_row_designation(e.currentTarget.dataset.groupKey,e.currentTarget.dataset.rowKey);});
    $w.find('[data-action="toggle-mapping-resourcing"]').on("click",e=>{e.stopPropagation();this.toggle_mapping_resourcing(e.currentTarget.dataset.groupKey,e.currentTarget.dataset.rowKey);});
    $w.find('[data-action="toggle-emp-resourcing"]').on("click",e=>{e.stopPropagation();this.toggle_employee_resourcing(e.currentTarget.dataset.employee);});
    $w.find('[data-action="toggle-asset-resourcing"]').on("click",e=>{e.stopPropagation();this.toggle_asset_resourcing(e.currentTarget.dataset.asset);});
  }

  prompt_row_designation(groupKey,rowKey) {
    const rows=this.state.shift_mappings.filter(r=>r.group_key===groupKey&&r.row_key===rowKey&&r.row_type==="Asset");
    if(!rows.length)return;
    const dialog=frappe.prompt(
      [{ fieldname:"designation", fieldtype:"Link", options:"Designation", label:__("Designation"), default:rows[0].designation||"" }],
      values=>this.set_row_designation(groupKey,rowKey,values.designation||""),
      __("Set Default Designation"),
      __("Set"),
    );
    // This bench's Frappe build always treats a Dialog containing a Link
    // field as if its awesomplete suggestion list is open, so it swallows
    // the *first* Escape press (closing only on a second one) - until then
    // the dialog is still genuinely open, and its modal-backdrop silently
    // blocks every click/drag on the page underneath, including dragging
    // rows in the planner below. Force a real close on the first Escape
    // instead of waiting on Frappe's own handling.
    const forceCloseOnEscape=e=>{
      if((e.key==="Escape"||e.keyCode===27)&&dialog.display)dialog.hide();
    };
    document.addEventListener("keydown",forceCloseOnEscape,true);
    dialog.onhide=()=>document.removeEventListener("keydown",forceCloseOnEscape,true);
  }

  set_row_designation(groupKey,rowKey,value) {
    const rows=this.state.shift_mappings.filter(r=>r.group_key===groupKey&&r.row_key===rowKey&&r.row_type==="Asset");
    if(!rows.length)return;
    for(const r of rows)r.designation=value;
    this.mark_dirty();this.render_planner();
  }

  add_row(groupKey,type,value) {
    const g=this.state.group_headings.find(x=>x.group_key===groupKey); if(!g||!value)return;
    const rowKey=type==="Asset"?`ASSET::${value}`:this.new_designation_key(value);
    if(this.state.shift_mappings.some(r=>r.group_key===groupKey&&r.row_key===rowKey))return;
    const asset=type==="Asset"?this.asset_by_id(value):null;
    const order=this.mapping_rows_for_group(g).length+1;
    for(const shift of this.shifts_for_group(g))this.state.shift_mappings.push({group_key:g.group_key,group:g.group,shift,employee:"",asset:type==="Asset"?value:"",designation:"",row_key:rowKey,row_order:order,row_label:type==="Asset"?[value,asset?.item_name||asset?.asset_category].filter(Boolean).join(" — "):value,row_type:type,spare_swing:0,missing_asset:0,missing_employee:0,resourcing:"Company"});
    this.mark_dirty();this.render_planner();
  }

  assign_asset(groupKey,rowKey,assetId) {
    // Fills an existing vacant Asset row (row_type==="Asset" with no asset
    // yet - the MISSING_ASSET:: placeholder rows Populate-from-Plan creates
    // for a Plan's Asset slots, or any Asset row that lost its Asset e.g.
    // through a deletion) with a specific real Asset, instead of always
    // creating a brand-new row the way dropping onto the group grid does.
    // The row_key must be rekeyed to ASSET::<id> here too, matching add_row -
    // the server's own normalize_mappings() only recognises ASSET::/DESIG::
    // prefixes; leaving the old MISSING_ASSET:: key in place would force
    // missing_asset back to 1 on the very next save despite a real Asset
    // now being linked.
    if(!assetId)return;
    const rows=this.state.shift_mappings.filter(r=>r.group_key===groupKey&&r.row_key===rowKey&&r.row_type==="Asset");
    if(!rows.length||rows[0].asset)return;
    const newRowKey=`ASSET::${assetId}`;
    if(rowKey!==newRowKey&&this.state.shift_mappings.some(r=>r.group_key===groupKey&&r.row_key===newRowKey)){
      frappe.msgprint(__("This Asset is already placed elsewhere in this group."));
      return;
    }
    const asset=this.asset_by_id(assetId);
    const label=[assetId,asset?.item_name||asset?.asset_category].filter(Boolean).join(" — ");
    for(const r of rows){r.asset=assetId;r.row_key=newRowKey;r.row_label=label;r.missing_asset=0;}
    this.mark_dirty();this.render_planner();
  }

  assign_employee(groupKey,shift,rowKey,employee,from) {
    const target=this.find_mapping(groupKey,shift,rowKey); if(!target||target.spare_swing)return;
    if(from)this.unassign(from,false);
    target.employee=employee;target.missing_employee=0;target.acting=0;this.mark_dirty();this.render_planner();
  }
  unassign(from,render=true){const r=this.find_mapping(from.group_key,from.shift,from.row_key);if(r){r.employee="";r.missing_employee=0;r.acting=0;this.mark_dirty();if(render)this.render_planner();}}

  toggle_acting(groupKey,shift,rowKey) {
    const r=this.find_mapping(groupKey,shift,rowKey); if(!r||!r.employee)return;
    r.acting=r.acting?0:1;this.mark_dirty();this.render_planner();
  }
  remove_row(groupKey,rowKey){this.state.shift_mappings=this.state.shift_mappings.filter(r=>!(r.group_key===groupKey&&r.row_key===rowKey));this.mark_dirty();this.render_planner();}

  toggle_spare_swing(groupKey,rowKey) {
    const rows=this.state.shift_mappings.filter(r=>r.group_key===groupKey&&r.row_key===rowKey&&r.row_type==="Asset");
    if(!rows.length)return;
    const turningOn=!rows[0].spare_swing;
    const hadEmployees=turningOn&&rows.some(r=>r.employee);
    for(const r of rows){
      r.spare_swing=turningOn?1:0;
      if(turningOn){r.employee="";r.missing_employee=0;}
    }
    if(hadEmployees)frappe.show_alert({message:__("Employees unassigned — row marked Spare/Swing"),indicator:"orange"});
    this.mark_dirty();this.render_planner();
  }

  toggle_mapping_resourcing(groupKey,rowKey) {
    const rows=this.state.shift_mappings.filter(r=>r.group_key===groupKey&&r.row_key===rowKey);
    if(!rows.length)return;
    const next=rows[0].resourcing==="Supplier"?"Company":"Supplier";
    for(const r of rows)r.resourcing=next;
    this.mark_dirty();this.render_planner();
  }

  toggle_employee_resourcing(employeeId) {
    const row=this.state.employees.find(e=>e.employee===employeeId);
    if(!row)return;
    row.resourcing=row.resourcing==="Supplier"?"Company":"Supplier";
    this.mark_dirty();this.render_planner();
  }

  toggle_asset_resourcing(assetId) {
    const row=this.state.assets.find(a=>a.asset===assetId);
    if(!row)return;
    row.resourcing=row.resourcing==="Supplier"?"Company":"Supplier";
    this.mark_dirty();this.render_planner();
  }

  organogram_blocks() {
    const groups = (this.state.group_headings || []).filter(
      group => group.group && group.group_key
    );
    const blocks = [];
    const byKey = new Map();

    groups.forEach((group, groupOrder) => {
      const shifts = this.shifts_for_group(group);
      shifts.forEach((shift, shiftOrder) => {
        const key = `${group.group_key}::${shift}`;
        const block = {
          key,
          group_key: group.group_key,
          group: group.group,
          shift,
          shift_order: shiftOrder,
          group_order: groupOrder,
          rows: this.organogram_block_rows(group, shift),
        };
        blocks.push(block);
        byKey.set(key, block);
      });
    });

    return { blocks, byKey, groups };
  }

  organogram_block_rows(group, shift) {
    const mappings = (this.state.shift_mappings || [])
      .filter(row =>
        (row.group_key === group.group_key || row.group === group.group) &&
        row.shift === shift
      )
      .sort((a, b) => {
        const ao = Number(a.row_order || 999999);
        const bo = Number(b.row_order || 999999);
        if (ao !== bo) return ao - bo;
        return Number(a.idx || 999999) - Number(b.idx || 999999);
      });

    const seen = new Set();
    const rows = [];

    for (const mapping of mappings) {
      const rowKey = mapping.row_key || `${mapping.row_label || ""}:${mapping.asset || ""}`;
      if (seen.has(rowKey)) continue;
      seen.add(rowKey);

      const employee = mapping.employee
        ? this.employee_by_id(mapping.employee)
        : null;
      const asset = mapping.asset
        ? this.asset_by_id(mapping.asset)
        : null;

      const leftTitle =
        mapping.row_type === "Asset"
          ? asset?.asset || mapping.asset || mapping.row_label || "Asset"
          : mapping.row_label || "Designation";

      const leftMeta =
        mapping.row_type === "Asset"
          ? asset?.item_name || asset?.asset_category || ""
          : "";

      rows.push({
        row_key: rowKey,
        left_title: leftTitle,
        left_meta: leftMeta,
        employee_name:
          employee?.employee_name ||
          employee?.employee ||
          (mapping.missing_employee ? "Missing" : mapping.spare_swing ? "Spare" : "Vacant"),
        employee_id: employee?.employee || "",
        designation:
          employee?.designation ||
          (mapping.missing_employee ? "" : mapping.row_label || ""),
        missing: !!mapping.missing_employee,
        spare: !!mapping.spare_swing,
        vacant: !employee && !mapping.missing_employee && !mapping.spare_swing,
        acting: !!(employee && mapping.acting),
      });
    }

    return rows;
  }

  organogram_endpoint_blocks(endpoint, model) {
    if (!endpoint || !endpoint.group_key) return [];

    if (endpoint.scope === "Shift" && endpoint.shift) {
      const block = model.byKey.get(
        `${endpoint.group_key}::${endpoint.shift}`
      );
      return block ? [block] : [];
    }

    return model.blocks.filter(
      block => block.group_key === endpoint.group_key
    );
  }

  expand_reporting_edges(model) {
    const edges = [];
    const seen = new Set();

    const addEdge = (source, target, lineIndex) => {
      if (!source || !target || source.key === target.key) return;
      const key = `${source.key}=>${target.key}`;
      if (seen.has(key)) return;
      seen.add(key);
      edges.push({ source, target, lineIndex });
    };

    (this.state.reporting_lines || []).forEach((line, lineIndex) => {
      const sourceEndpoint = this.line_ep(line, "source");
      const targetEndpoint = this.line_ep(line, "target");
      const sourceBlocks = this.organogram_endpoint_blocks(
        sourceEndpoint,
        model
      );
      const targetBlocks = this.organogram_endpoint_blocks(
        targetEndpoint,
        model
      );

      if (!sourceBlocks.length || !targetBlocks.length) return;

      if (
        sourceEndpoint.scope === "Heading" &&
        targetEndpoint.scope === "Heading" &&
        sourceBlocks.length > 1 &&
        targetBlocks.length > 1
      ) {
        const targetsByShift = new Map(
          targetBlocks.map(block => [block.shift, block])
        );
        let paired = false;

        for (const source of sourceBlocks) {
          const target = targetsByShift.get(source.shift);
          if (target) {
            addEdge(source, target, lineIndex);
            paired = true;
          }
        }

        if (paired) return;
      }

      for (const source of sourceBlocks) {
        for (const target of targetBlocks) {
          addEdge(source, target, lineIndex);
        }
      }
    });

    return edges;
  }

  build_organogram_tree() {
    const model = this.organogram_blocks();
    const edges = this.expand_reporting_edges(model);
    const children = new Map(
      model.blocks.map(block => [block.key, []])
    );
    const parents = new Map(
      model.blocks.map(block => [block.key, []])
    );

    for (const edge of edges) {
      children.get(edge.source.key).push(edge);
      parents.get(edge.target.key).push(edge);
    }

    for (const list of children.values()) {
      list.sort((a, b) => {
        const groupOrderCompare =
          Number(a.target.group_order || 0) - Number(b.target.group_order || 0);
        if (groupOrderCompare !== 0) return groupOrderCompare;

        const shiftOrderCompare =
          Number(a.target.shift_order || 0) - Number(b.target.shift_order || 0);
        if (shiftOrderCompare !== 0) return shiftOrderCompare;

        const groupCompare = a.target.group.localeCompare(
          b.target.group,
          undefined,
          { numeric: true }
        );
        if (groupCompare !== 0) return groupCompare;

        return a.target.shift.localeCompare(
          b.target.shift,
          undefined,
          { numeric: true }
        );
      });
    }

    const roots = model.blocks.filter(
      block => !parents.get(block.key).length
    );
    const visited = new Set();

    const buildNode = (block, ancestry = new Set()) => {
      const cyclic = ancestry.has(block.key);
      const nextAncestry = new Set(ancestry);
      nextAncestry.add(block.key);
      visited.add(block.key);

      const childNodes = cyclic
        ? []
        : children
            .get(block.key)
            .map(edge => ({
              edge,
              node: buildNode(edge.target, nextAncestry),
            }));

      return {
        block,
        cyclic,
        children: childNodes,
        secondary_parents: parents
          .get(block.key)
          .slice(1)
          .map(edge => edge.source),
      };
    };

    const trees = roots.map(root => buildNode(root));

    for (const block of model.blocks) {
      if (!visited.has(block.key)) {
        trees.push(buildNode(block));
      }
    }

    return { trees, model, edges };
  }

  organogram_block_html(node) {
    const block = node.block;

    const rowsHtml = block.rows.length
      ? block.rows
          .map(row => `
            <div class="so-org-person-row ${
              row.missing
                ? "is-missing"
                : row.spare
                ? "is-spare"
                : row.vacant
                ? "is-vacant"
                : "is-filled"
            } ${row.acting ? "is-acting" : ""}">
              <div class="so-org-person-row__role">
                <div class="so-org-person-row__role-title">
                  ${this.esc(row.left_title)}
                </div>
                ${
                  row.left_meta
                    ? `<div class="so-org-person-row__meta">${this.esc(
                        row.left_meta
                      )}</div>`
                    : ""
                }
              </div>
              <div class="so-org-person-row__employee">
                <div class="so-org-person-row__employee-name">
                  ${this.esc(row.employee_name)}
                  ${
                    row.employee_id
                      ? ` <span>(${this.esc(row.employee_id)})</span>`
                      : ""
                  }
                  ${
                    row.acting
                      ? ` <span class="so-org-acting-badge">${__("(Acting)")}</span>`
                      : ""
                  }
                </div>
                ${
                  row.designation
                    ? `<div class="so-org-person-row__meta">${this.esc(
                        row.designation
                      )}</div>`
                    : ""
                }
              </div>
            </div>
          `)
          .join("")
      : `
        <div class="so-org-block__empty">
          No Asset/Designation rows assigned to this block.
        </div>
      `;

    return this.organogram_block_wrap(node, rowsHtml);
  }

  // Groups a block's own rows by their displayed label (e.g. "Dozer",
  // "Dozer Operator") - Asset-type rows are further split by Spare/Swing,
  // matching the same distinction the Excel export's own asset-category
  // summary makes, since a spare unit is a materially different thing to
  // count than an operational one. Designation rows can never be Spare/
  // Swing (see normalize_mappings), so they only ever land in one bucket.
  organogram_block_rows_collapsed(rows) {
    const counts = new Map();
    (rows || []).forEach(row => {
      const key = `${row.left_title}::${row.spare ? 1 : 0}`;
      if (!counts.has(key)) {
        counts.set(key, { label: row.left_title, spare: !!row.spare, count: 0 });
      }
      counts.get(key).count += 1;
    });
    return [...counts.values()].sort((a, b) =>
      a.label.localeCompare(b.label, undefined, { numeric: true }) || a.spare - b.spare
    );
  }

  organogram_block_html_collapsed(node) {
    const block = node.block;
    const collapsed = this.organogram_block_rows_collapsed(block.rows);

    const rowsHtml = collapsed.length
      ? collapsed
          .map(item => `
            <div class="so-org-collapsed-row${item.spare ? " is-spare" : ""}">
              <div class="so-org-collapsed-row__label">
                ${this.esc(item.label)}${item.spare ? ` ${__("Spare/Swing")}` : ""}
              </div>
              <div class="so-org-collapsed-row__count">${item.count}</div>
            </div>
          `)
          .join("")
      : `
        <div class="so-org-block__empty">
          No Asset/Designation rows assigned to this block.
        </div>
      `;

    return this.organogram_block_wrap(node, rowsHtml);
  }

  organogram_block_wrap(node, bodyHtml) {
    const block = node.block;

    const secondaryHtml = node.secondary_parents.length
      ? `
        <div class="so-org-block__secondary">
          Additional reporting from:
          ${node.secondary_parents
            .map(parent => this.esc(`${parent.group} — ${parent.shift}`))
            .join(", ")}
        </div>
      `
      : "";

    return `
      <div class="so-org-block ${node.cyclic ? "is-cyclic" : ""}"
           data-org-block-key="${this.esc(block.key)}">
        <div class="so-org-block__header">
          <div class="so-org-block__heading">${this.esc(block.group)}</div>
          <div class="so-org-block__shift">${this.esc(block.shift)}</div>
        </div>
        <div class="so-org-block__body">${bodyHtml}</div>
        ${secondaryHtml}
      </div>
    `;
  }

  reporting_sort_nodes(nodes) {
    return [...nodes].sort((a, b) => {
      const groupOrderCompare =
        Number(a.block.group_order || 0) - Number(b.block.group_order || 0);
      if (groupOrderCompare !== 0) return groupOrderCompare;

      const shiftOrderCompare =
        Number(a.block.shift_order || 0) - Number(b.block.shift_order || 0);
      if (shiftOrderCompare !== 0) return shiftOrderCompare;

      const groupCompare = a.block.group.localeCompare(
        b.block.group,
        undefined,
        { numeric: true }
      );
      if (groupCompare !== 0) return groupCompare;

      return a.block.shift.localeCompare(
        b.block.shift,
        undefined,
        { numeric: true }
      );
    });
  }

  build_reporting_graph() {
    const model = this.organogram_blocks();
    const edges = this.expand_reporting_edges(model);
    const nodesByKey = new Map(
      model.blocks.map(block => [
        block.key,
        {
          key: block.key,
          block,
          children: [],
          parents: [],
        },
      ])
    );

    edges.forEach(edge => {
      const source = nodesByKey.get(edge.source.key);
      const target = nodesByKey.get(edge.target.key);
      if (!source || !target) return;
      source.children.push(target);
      target.parents.push(source);
    });

    nodesByKey.forEach(node => {
      node.children = this.reporting_sort_nodes(node.children);
      node.parents = this.reporting_sort_nodes(node.parents);
    });

    const roots = this.reporting_sort_nodes(
      [...nodesByKey.values()].filter(node => !node.parents.length)
    );

    return { model, edges, nodesByKey, roots };
  }

  collect_branch_descendants(node) {
    const results = [];
    const seen = new Set();

    const visit = current => {
      current.children.forEach(child => {
        if (seen.has(child.key)) return;
        seen.add(child.key);
        results.push(child);
        visit(child);
      });
    };

    visit(node);
    return this.reporting_sort_nodes(results);
  }

  build_reporting_layout() {
    const graph = this.build_reporting_graph();
    const matrices = [];
    const standalone = [];

    graph.roots.forEach(root => {
      if (!root.children.length) {
        standalone.push(root);
        return;
      }

      const branches = this.reporting_sort_nodes(root.children);
      const rowDefs = [];
      const rowSeen = new Set();
      const branchRows = new Map();

      branches.forEach(branch => {
        const descendants = this.collect_branch_descendants(branch).filter(
          node => node.key !== branch.key
        );
        const byGroup = new Map();

        descendants.forEach(node => {
          const rowKey = node.block.group_key;
          if (!rowKey || rowKey === branch.block.group_key) return;
          if (!byGroup.has(rowKey)) {
            byGroup.set(rowKey, node);
          }
          if (!rowSeen.has(rowKey)) {
            rowSeen.add(rowKey);
            rowDefs.push({
              group_key: node.block.group_key,
              group: node.block.group,
              group_order: Number(node.block.group_order || 0),
            });
          }
        });

        branchRows.set(branch.key, byGroup);
      });

      rowDefs.sort((a, b) => {
        const orderCompare = Number(a.group_order || 0) - Number(b.group_order || 0);
        if (orderCompare !== 0) return orderCompare;
        return String(a.group || "").localeCompare(String(b.group || ""), undefined, { numeric: true });
      });

      matrices.push({ root, branches, rowDefs, branchRows });
    });

    return { matrices, standalone };
  }

  reporting_present_node(node) {
    return {
      block: node.block,
      cyclic: false,
      secondary_parents: node.parents.slice(1).map(parent => parent.block),
    };
  }

  reporting_matrix_html(layout, matrixIndex, blockRenderer) {
    const renderBlock = blockRenderer || this.organogram_block_html.bind(this);
    const cols = Math.max(layout.branches.length, 1);
    const columnWidth = 360;
    const columnGap = 36;
    const connectorWidth =
      cols * columnWidth + Math.max(0, cols - 1) * columnGap;
    const rootInset = columnWidth / 2;

    // Each branch is laid out as its own independent vertical column - the
    // branch box followed directly by *its own* descendant rows, in
    // group_order, joined by a single straight connector between each
    // consecutive pair. Branches used to share one page-wide row band per
    // descendant level (so every branch's row N sat at the same height),
    // which meant one unusually tall branch forced a huge blank gap under
    // every *other* branch before their own, unrelated descendants could
    // start. Stacking each branch's own content in its own column removes
    // that cross-branch coupling - a short branch's column is simply
    // shorter. Every box in the column (branch and its own rows alike) is
    // centred on the same vertical axis via the column's own
    // align-items:center, so a plain straight connector between two
    // consecutive boxes always lands exactly where it needs to - no offset
    // hooks/elbows needed, and nothing for two independently-curved pieces
    // to fail to line up into.
    const columnsHtml = layout.branches
      .map(branch => {
        const ownRows = layout.rowDefs
          .map(row => layout.branchRows.get(branch.key)?.get(row.group_key))
          .filter(Boolean);

        const stepsHtml = ownRows
          .map(node => `
            <div class="so-org-column-connector"></div>
            ${renderBlock(this.reporting_present_node(node))}
          `)
          .join("");

        return `
          <div class="so-org-branch-column" style="width:${columnWidth}px;">
            ${renderBlock(this.reporting_present_node(branch))}
            ${stepsHtml}
          </div>
        `;
      })
      .join("");

    return `
      <div class="so-org-matrix" data-matrix-index="${matrixIndex}">
        <div class="so-org-root-row">
          ${renderBlock(this.reporting_present_node(layout.root))}
        </div>

        <div class="so-org-root-links"
             style="width:${connectorWidth}px; --root-line-inset:${rootInset}px;">
          <div class="so-org-root-links__trunk"></div>
          <div class="so-org-root-links__line"></div>
          ${layout.branches
            .map((branch, index) => {
              const left = index * (columnWidth + columnGap) + columnWidth / 2;
              return `<span class="so-org-root-links__drop" style="left:${left}px"></span>`;
            })
            .join("")}
        </div>

        <div class="so-org-columns" style="column-gap:${columnGap}px;">
          ${columnsHtml}
        </div>
      </div>
    `;
  }

  // Builds just the tree/forest markup (no toolbar) for a given block
  // renderer - shared by render_reporting() (the live, on-screen, always-
  // detailed view) and the collapsed PNG export, which needs the exact
  // same tree structure but with each block's rows rendered as counts.
  build_forest_html(blockRenderer) {
    const layout = this.build_reporting_layout();

    const matricesHtml = layout.matrices.length
      ? layout.matrices
          .map((matrix, index) => this.reporting_matrix_html(matrix, index, blockRenderer))
          .join("")
      : "";

    const standaloneHtml = layout.standalone.length
      ? `
          <div class="so-org-unlinked">
            <div class="so-org-unlinked__title">Unlinked Blocks</div>
            <div class="so-org-unlinked__list">
              ${layout.standalone
                .map(node => blockRenderer(this.reporting_present_node(node)))
                .join("")}
            </div>
          </div>
        `
      : "";

    return matricesHtml || standaloneHtml
      ? `${matricesHtml}${standaloneHtml}`
      : "";
  }

  render_reporting() {
    const $wrapper = this.$main.find(".so-reporting");
    const lineCount = this.state.reporting_lines.length;
    const status = this.line_mode
      ? (
          this.line_source
            ? `Manager selected: ${this.esc(
                this.endpoint_label(this.line_source)
              )}. Now select the heading or shift that reports to it.`
            : "Select the manager / higher-level heading or shift first (the source)."
        )
      : `${lineCount} reporting line${lineCount === 1 ? "" : "s"}`;

    const layout = this.build_reporting_layout();

    const matricesHtml = layout.matrices.length
      ? layout.matrices
          .map((matrix, index) => this.reporting_matrix_html(matrix, index))
          .join("")
      : "";

    const standaloneHtml = layout.standalone.length
      ? `
          <div class="so-org-unlinked">
            <div class="so-org-unlinked__title">Unlinked Blocks</div>
            <div class="so-org-unlinked__list">
              ${layout.standalone
                .map(node => this.organogram_block_html(this.reporting_present_node(node)))
                .join("")}
            </div>
          </div>
        `
      : "";

    $wrapper.html(`
      <div>
        <div class="so-report-toolbar">
          <button class="btn btn-sm btn-default"
                  data-report-action="manage"
                  ${lineCount ? "" : "disabled"}>
            Manage Reporting Lines
          </button>
          <span class="so-report-status">${status}</span>
        </div>

        <div class="so-org-forest-scroll">
          <div class="so-org-forest">
            ${matricesHtml || '<div class="so-empty">Add headings, mappings and reporting lines to build the organogram.</div>'}
            ${standaloneHtml}
          </div>
        </div>
      </div>
    `);

    $wrapper
      .find('[data-report-action="manage"]')
      .on("click", () => this.manage_lines());
  }

  endpoint_from_el(el) {
    return {
      group_key: el.dataset.groupKey || "",
      group: el.dataset.group || "",
      scope: el.dataset.scope || "Heading",
      shift: el.dataset.shift || "",
    };
  }

  endpoint_label(endpoint) {
    return endpoint.scope === "Shift" && endpoint.shift
      ? `${endpoint.group} — ${endpoint.shift}`
      : endpoint.group;
  }

  endpoint_selector(endpoint) {
    const escapeSelector = value =>
      String(value || "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');

    return `.so-endpoint[data-group-key="${escapeSelector(endpoint.group_key)}"]` +
      `[data-scope="${escapeSelector(endpoint.scope)}"]` +
      `[data-shift="${escapeSelector(endpoint.shift || "")}"]`;
  }

  line_ep(line, prefix) {
    return {
      group_key: line[`${prefix}_group_key`] || "",
      group: line[`${prefix}_group`] || "",
      scope: line[`${prefix}_scope`] || "Heading",
      shift: line[`${prefix}_shift`] || "",
    };
  }

  async create_line(source, target) {
    if (
      source.group_key === target.group_key &&
      source.scope === target.scope &&
      (source.shift || "") === (target.shift || "")
    ) {
      return frappe.msgprint(
        "A reporting line cannot connect an endpoint to itself."
      );
    }

    const duplicate = this.state.reporting_lines.some(line =>
      JSON.stringify(this.line_ep(line, "source")) === JSON.stringify(source) &&
      JSON.stringify(this.line_ep(line, "target")) === JSON.stringify(target)
    );

    if (duplicate) {
      return frappe.msgprint("That reporting line already exists.");
    }

    const result = await this.line_dialog(source, target);
    if (!result) return;

    this.state.reporting_lines.push({
      source_group_key: source.group_key,
      source_group: source.group,
      source_scope: source.scope,
      source_shift: source.scope === "Shift" ? source.shift : "",
      target_group_key: target.group_key,
      target_group: target.group,
      target_scope: target.scope,
      target_shift: target.scope === "Shift" ? target.shift : "",
      line_type: result.line_type || "Solid",
      label: result.label || "",
      source_anchor: result.source_anchor || "Auto",
      target_anchor: result.target_anchor || "Auto",
      line_order: this.state.reporting_lines.length + 1,
    });

    this.mark_dirty();
  }

  line_dialog(source, target, existing) {
    return new Promise(resolve => {
      let completed = false;

      const dialog = new frappe.ui.Dialog({
        title: existing ? "Edit Reporting Line" : "Create Reporting Line",
        fields: [
          {
            fieldtype: "HTML",
            options: `
              <div>
                <b>${this.esc(this.endpoint_label(source))}</b>
                leads to
                <b>${this.esc(this.endpoint_label(target))}</b>
                <div class="text-muted small" style="margin-top: 4px;">
                  i.e. <b>${this.esc(this.endpoint_label(target))}</b> reports to
                  <b>${this.esc(this.endpoint_label(source))}</b>. If that's backwards, cancel and select the manager first.
                </div>
              </div>
            `,
          },
          {
            fieldtype: "Select",
            fieldname: "line_type",
            label: "Line Type",
            options: "Solid\nDotted\nAdvisory\nFunctional",
            default: existing?.line_type || "Solid",
            reqd: 1,
          },
          {
            fieldtype: "Data",
            fieldname: "label",
            label: "Label",
            default: existing?.label || "",
          },
          {
            fieldtype: "Column Break",
          },
          {
            fieldtype: "Select",
            fieldname: "source_anchor",
            label: "Source Anchor",
            options: "Auto\nTop\nRight\nBottom\nLeft",
            default: existing?.source_anchor || "Auto",
          },
          {
            fieldtype: "Select",
            fieldname: "target_anchor",
            label: "Target Anchor",
            options: "Auto\nTop\nRight\nBottom\nLeft",
            default: existing?.target_anchor || "Auto",
          },
        ],
        primary_action_label: existing ? "Update" : "Create",
        primary_action: values => {
          completed = true;
          dialog.hide();
          resolve(values);
        },
      });

      dialog.onhide = () => {
        if (!completed) resolve(null);
      };

      dialog.show();
    });
  }

  async manage_lines() {
    const lines = this.state.reporting_lines;
    if (!lines.length) return;

    const labels = lines.map(
      (line, index) =>
        `${index + 1}. ${this.endpoint_label(this.line_ep(line, "source"))}` +
        ` → ${this.endpoint_label(this.line_ep(line, "target"))}` +
        `${line.label ? ` — ${line.label}` : ""}`
    );

    const dialog = new frappe.ui.Dialog({
      title: "Manage Reporting Lines",
      fields: [
        {
          fieldtype: "Select",
          fieldname: "line",
          label: "Reporting Line",
          options: labels.join("\n"),
          default: labels[0],
          reqd: 1,
        },
      ],
      primary_action_label: "Edit",
      primary_action: async values => {
        const index = labels.indexOf(values.line);
        dialog.hide();

        if (index < 0) return;

        const line = lines[index];
        const updated = await this.line_dialog(
          this.line_ep(line, "source"),
          this.line_ep(line, "target"),
          line
        );

        if (updated) {
          Object.assign(line, updated);
          this.mark_dirty();
          this.render_reporting();
        }
      },
    });

    dialog.show();

    const $delete = $('<button class="btn btn-danger btn-sm">Delete</button>')
      .on("click", async () => {
        const index = labels.indexOf(dialog.get_value("line"));
        if (index < 0) return;

        const confirmed = await this.confirm("Delete this reporting line?");
        if (!confirmed) return;

        lines.splice(index, 1);
        dialog.hide();
        this.mark_dirty();
        this.render_reporting();
      });

    dialog.$wrapper.find(".modal-footer").prepend($delete);
  }

  payload(){
    this.sync_asset_categories_from_control();
    this.ensure_state_keys();
    return JSON.stringify(this.state);
  }
  async save(){
    if(!this.state.site_plan)return frappe.msgprint("Site Plan is required. Populate from a Site Plan before saving.");
    if(!this.state.branch)return frappe.msgprint("Site is required.");
    if(!this.state.location)return frappe.msgprint("Location is required.");
    if(!this.state.effective_from)return frappe.msgprint("Effective From is required.");
    if(this.state.effective_until && moment(this.state.effective_until).isBefore(this.state.effective_from,"day"))return frappe.msgprint("Effective Until cannot be before Effective From.");
    this.sync_asset_categories_from_control();
    this.render_selected_asset_categories();
    if(!this.state.asset_categories.length)return frappe.msgprint("Select at least one Applicable Asset Category.");
    if(!this.state.group_headings.some(g=>g.group))return frappe.msgprint("Add at least one Group Heading.");
    const r=await frappe.call({method:`${SO_PY}.save_site_organogram_designer_state`,args:{payload:this.payload()},freeze:true,freeze_message:"Saving organogram..."});
    this.state=Object.assign(this.blank_state(),r.message||{});this.dirty=false;await this.push_controls();this.dirty=false;this.render_all();frappe.show_alert({message:"Site Organogram saved.",indicator:"green"});
  }
  ensure_saved_for_output(actionLabel) {
    if (!this.state.name) {
      frappe.msgprint(`Save the organogram before ${actionLabel.toLowerCase()}.`);
      return false;
    }

    if (this.dirty) {
      frappe.msgprint(`Save changes before ${actionLabel.toLowerCase()} so the output includes the latest organogram.`);
      return false;
    }

    return true;
  }

  export_excel() {
    if (!this.ensure_saved_for_output("Exporting")) return;

    window.open(
      `/api/method/${SO_PY}.export_site_organogram_excel?name=${encodeURIComponent(this.state.name)}`,
      "_blank"
    );
  }

  print_organogram() {
    if (!this.ensure_saved_for_output("Printing")) return;

    // Open Frappe's Desk Print page, which loads the configured/default Print
    // Format and still allows the user to change format, letterhead and output.
    const printUrl = `/app/print/${encodeURIComponent("Site Organogram")}/${encodeURIComponent(this.state.name)}`;
    window.open(printUrl, "_blank");
  }

  async ensure_html2canvas() {
    if (window.html2canvas) return;
    await frappe.require("/assets/ir/js/vendor/html2canvas.min.js");
    if (!window.html2canvas) {
      throw new Error(__("html2canvas could not be loaded."));
    }
  }

  // A clone rendered off-screen in the *live* document (e.g. left:-20000px)
  // gets laid out by html2canvas relative to that huge negative offset -
  // it tries to rasterise the whole span between there and the origin,
  // which is either extremely slow or effectively hangs. An iframe sidesteps
  // this entirely: its own document has its own 0,0 origin regardless of
  // where the iframe itself sits on the parent page.
  create_capture_frame() {
    const iframe = document.createElement("iframe");
    iframe.setAttribute("aria-hidden", "true");
    Object.assign(iframe.style, {
      position: "fixed",
      left: "-20000px",
      top: "0",
      width: "4000px",
      height: "3000px",
      border: "0",
      opacity: "0",
      pointerEvents: "none",
    });
    document.body.appendChild(iframe);
    const doc = iframe.contentDocument;
    doc.open();
    doc.write("<!doctype html><html><head></head><body></body></html>");
    doc.close();
    doc.body.style.margin = "0";
    doc.body.style.background = "#ffffff";
    return { iframe, doc };
  }

  // Colours computed from ir_ui.css's color-mix() rules don't serialise back
  // from getComputedStyle() as plain rgb()/rgba() the way a normal declared
  // colour would - this Chromium reports them back as CSS Color 4's
  // `color(srgb r g b)` form (components 0-1), which html2canvas 1.4.1's own
  // (much older) CSS parser doesn't understand either, throwing "unsupported
  // color function". A canvas fillStyle round-trip does *not* normalise this
  // form back to rgb() (tried - it just echoes color(srgb ...) unchanged),
  // so it's parsed directly here instead: the three components are already
  // plain 0-1 sRGB, so this is just *255 and round, no colour-engine needed.
  normalize_color(value) {
    if (!value || value === "none" || value === "transparent") return value;
    const m = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)$/.exec(value);
    if (!m) return value;
    const [r, g, b] = [m[1], m[2], m[3]].map(n => Math.round(parseFloat(n) * 255));
    const a = m[4] !== undefined ? parseFloat(m[4]) : 1;
    return a < 1 ? `rgba(${r}, ${g}, ${b}, ${a})` : `rgb(${r}, ${g}, ${b})`;
  }

  // Frappe's theme CSS variables key off `[data-theme]` on <html> - flipping
  // it to "light" for the duration of `fn` (always restored, even on error)
  // makes every getComputedStyle() call inside `fn` resolve exactly as it
  // would in light mode, with no separate hardcoded export palette to keep
  // in sync with the real one.
  with_forced_light_theme(fn) {
    const root = document.documentElement;
    const had = root.hasAttribute("data-theme");
    const original = root.getAttribute("data-theme");
    root.setAttribute("data-theme", "light");
    try {
      return fn();
    } finally {
      if (had) root.setAttribute("data-theme", original);
      else root.removeAttribute("data-theme");
    }
  }

  // getComputedStyle() on the *live* elements has already resolved every
  // class rule (color-mix() included) - baking those resolved values in as
  // inline styles on the clone reproduces exactly what's on screen without
  // html2canvas ever needing to parse ir_ui.css (or any class rule) at all.
  // box-shadow is deliberately dropped rather than baked - a color-mix()
  // shadow colour hits the exact same unsupported-function wall, and a
  // missing drop-shadow is a trivial cosmetic loss compared to that.
  bake_computed_styles(sourceRoot, cloneRoot) {
    const COLOR_PROPS = ["backgroundColor", "color", "borderTopColor", "borderRightColor", "borderBottomColor", "borderLeftColor"];
    const PLAIN_PROPS = [
      "backgroundImage",
      "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
      "borderTopStyle", "borderRightStyle", "borderBottomStyle", "borderLeftStyle",
      "borderTopLeftRadius", "borderTopRightRadius", "borderBottomLeftRadius", "borderBottomRightRadius",
      "fontWeight", "fontSize", "fontFamily", "lineHeight", "letterSpacing", "textTransform",
      "padding", "margin", "display", "position", "top", "left", "right", "bottom",
      "width", "height", "minWidth", "minHeight", "textAlign", "opacity", "whiteSpace", "overflow",
      "flexDirection", "flexWrap", "flex", "alignItems", "justifyContent", "alignSelf", "justifySelf",
      "gap", "rowGap", "columnGap", "zIndex", "boxSizing",
      // The diagram leans heavily on CSS Grid (group headings, person-row's
      // own two-column layout, the reporting matrix) - without these too,
      // every grid child collapses into a single implicit column/row and
      // rows visibly overlap.
      "gridTemplateColumns", "gridTemplateRows", "gridTemplateAreas",
      "gridColumn", "gridRow", "gridArea", "gridAutoFlow", "gridAutoColumns", "gridAutoRows",
      // The "Unlinked Blocks" masonry layout uses CSS multi-column
      // (column-width) - without these too, that declaration is silently
      // dropped in the capture iframe (no stylesheet there to fall back on)
      // and every block collapses back into a single stacked column.
      "columnWidth", "columnCount", "breakInside",
    ];
    const srcEls = [sourceRoot, ...sourceRoot.querySelectorAll("*")];
    const cloneEls = [cloneRoot, ...cloneRoot.querySelectorAll("*")];
    srcEls.forEach((srcEl, i) => {
      const cloneEl = cloneEls[i];
      if (!cloneEl || !cloneEl.style) return;
      const computed = window.getComputedStyle(srcEl);
      let css = "box-shadow:none;";
      for (const prop of COLOR_PROPS) {
        const value = this.normalize_color(computed[prop]);
        if (value) css += `${prop.replace(/[A-Z]/g, m => "-" + m.toLowerCase())}:${value};`;
      }
      for (const prop of PLAIN_PROPS) {
        const value = computed[prop];
        if (value) css += `${prop.replace(/[A-Z]/g, m => "-" + m.toLowerCase())}:${value};`;
      }
      cloneEl.style.cssText = css;
    });
  }

  async export_reporting_png() {
    const $forest = this.$main.find(".so-org-forest");
    if (!$forest.length || !$forest.find(".so-org-block").length) {
      frappe.msgprint(__("Add Group Headings, mappings and Reporting Lines before exporting a diagram."));
      return;
    }

    let iframe;
    try {
      await this.ensure_html2canvas();

      const frame = this.create_capture_frame();
      iframe = frame.iframe;
      const doc = frame.doc;

      const wrapper = doc.createElement("div");
      wrapper.style.cssText = "display:inline-block; padding:24px; background:#fff;";

      const title = doc.createElement("div");
      title.style.cssText = "font:700 20px/1.4 Arial, sans-serif; margin-bottom:14px; color:#1a1a1a;";
      title.textContent = this.png_title();
      wrapper.appendChild(title);

      const forestClone = $forest.get(0).cloneNode(true);
      // The exported file is meant to be shared/printed outside Desk, so it
      // should look the same regardless of whichever theme the exporting
      // user happens to have their own Desk set to - only the live HTML
      // page should ever render dark. bake_computed_styles() just mirrors
      // whatever's on screen at the moment it runs, so forcing light theme
      // for that one synchronous walk (then restoring immediately after -
      // the clone's colours are now hardcoded inline either way) is enough;
      // nothing async needs to sit inside the forced-theme window.
      this.with_forced_light_theme(() => this.bake_computed_styles($forest.get(0), forestClone));
      wrapper.appendChild(forestClone);
      doc.body.appendChild(wrapper);

      const canvas = await window.html2canvas(wrapper, {
        backgroundColor: "#ffffff",
        scale: 2,
        useCORS: true,
        logging: false,
        windowWidth: 4000,
        windowHeight: 3000,
      });
      const blob = await new Promise((resolve, reject) =>
        canvas.toBlob(b => (b ? resolve(b) : reject(new Error(__("PNG creation failed.")))), "image/png")
      );

      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${this.png_filename()}.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      frappe.msgprint({ title: __("Export failed"), message: error.message, indicator: "red" });
    } finally {
      if (iframe) iframe.remove();
    }
  }

  // Same tree/connectors as export_reporting_png(), but each block's own
  // Asset/Designation rows are rendered as counts (e.g. "Dozer: 3") rather
  // than one row per slot - for a quick, high-level read of a large
  // organogram. The live on-screen view stays the full detailed one always;
  // this is an export-only alternative, so unlike export_reporting_png()
  // there's no on-screen .so-org-forest to clone - the collapsed forest is
  // built fresh and briefly attached off-screen on the *live* page (not the
  // capture iframe) purely so bake_computed_styles() has a real, laid-out
  // source to read computed styles from, then removed again.
  async export_reporting_png_collapsed() {
    const layout = this.build_reporting_layout();
    if (!layout.matrices.length && !layout.standalone.length) {
      frappe.msgprint(__("Add Group Headings, mappings and Reporting Lines before exporting a diagram."));
      return;
    }

    let iframe;
    let sourceHolder;
    try {
      await this.ensure_html2canvas();

      const forestHtml = this.build_forest_html(this.organogram_block_html_collapsed.bind(this));

      sourceHolder = document.createElement("div");
      sourceHolder.className = "so-org-forest";
      Object.assign(sourceHolder.style, { position: "fixed", left: "-20000px", top: "0" });
      sourceHolder.innerHTML = forestHtml;
      document.body.appendChild(sourceHolder);

      const frame = this.create_capture_frame();
      iframe = frame.iframe;
      const doc = frame.doc;

      const wrapper = doc.createElement("div");
      wrapper.style.cssText = "display:inline-block; padding:24px; background:#fff;";

      const title = doc.createElement("div");
      title.style.cssText = "font:700 20px/1.4 Arial, sans-serif; margin-bottom:14px; color:#1a1a1a;";
      title.textContent = `${this.png_title()} (${__("Collapsed")})`;
      wrapper.appendChild(title);

      const forestClone = sourceHolder.cloneNode(true);
      this.with_forced_light_theme(() => this.bake_computed_styles(sourceHolder, forestClone));
      // bake_computed_styles() copies position/top/left onto every element,
      // including the root - sourceHolder's own off-screen position:fixed;
      // left:-20000px (needed to give it real layout for baking) would
      // otherwise land on forestClone too, and once that's dropped into the
      // capture iframe's own (much smaller) coordinate space, the whole
      // diagram renders 20000px outside the canvas - a blank export. Only
      // the root needs correcting; nothing else in the tree is positioned.
      Object.assign(forestClone.style, { position: "static", top: "auto", left: "auto", right: "auto", bottom: "auto" });
      wrapper.appendChild(forestClone);
      doc.body.appendChild(wrapper);

      const canvas = await window.html2canvas(wrapper, {
        backgroundColor: "#ffffff",
        scale: 2,
        useCORS: true,
        logging: false,
        windowWidth: 4000,
        windowHeight: 3000,
      });
      const blob = await new Promise((resolve, reject) =>
        canvas.toBlob(b => (b ? resolve(b) : reject(new Error(__("PNG creation failed.")))), "image/png")
      );

      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${this.png_filename()}-Collapsed.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      frappe.msgprint({ title: __("Export failed"), message: error.message, indicator: "red" });
    } finally {
      if (iframe) iframe.remove();
      if (sourceHolder) sourceHolder.remove();
    }
  }

  png_title() {
    const name = this.state.name || this.state.branch || "Site Organogram";
    const eff = this.state.effective_from ? frappe.datetime.str_to_user(this.state.effective_from) : "";
    return eff ? `${name} — Reporting Structure (Effective ${eff})` : `${name} — Reporting Structure`;
  }

  png_filename() {
    return `Site-Organogram-${this.slug(this.state.name || this.state.branch)}-Reporting-Structure`;
  }

  slug(value) {
    return String(value || "organogram").trim().replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  }

  confirm(message){return new Promise(resolve=>frappe.confirm(message,()=>resolve(true),()=>resolve(false)));}
  esc(v){return String(v??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#039;");}
  debounce(fn,wait=200){let t;return(...args)=>{clearTimeout(t);t=setTimeout(()=>fn(...args),wait);};}
}
