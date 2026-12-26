import { expect, test, type Page } from "@playwright/test";
import { FORM_POPUPS, setupPopupMocks } from "./helpers/popups";

// Popups whose main button lives elsewhere on purpose: a table of rows with their own actions.
const NO_FOOTER_SUBMIT = new Set(["Saved layouts"]);

async function describePopup(page: Page, theme: "light" | "dark") {
  const modal = page.locator(".modal").first();
  await modal.waitFor();
  return modal.evaluate((el, labelToken) => {
    const visible = (node: Element) => (node as HTMLElement).offsetParent !== null;
    const footer = el.querySelector(":scope > .modal-footer");
    const buttons = footer ? [...footer.querySelectorAll("button")] : [];
    const probe = document.createElement("span");
    probe.style.color = `var(${labelToken})`;
    el.append(probe);
    const labelColour = getComputedStyle(probe).color;
    probe.remove();
    const fields = [...el.querySelectorAll("input:not([type=checkbox]):not([type=radio]):not([type=color]), select")]
      .filter((field) => visible(field) && !field.closest(".nm-search, .nm-pick, .ep-picker"));
    const captions = fields.map((field) => {
      const label = field.closest("label");
      return label?.querySelector(":scope > .nm-field-label") ?? label;
    }).filter((caption): caption is Element => caption !== null);
    return {
      icon: el.querySelector(".modal-header-title-wrap > svg, .modal-header-title-wrap > .nm-confirm-title-icon svg")?.getBoundingClientRect().width ?? 0,
      headerSubmits: el.querySelectorAll(".modal-header .nm-btn--primary, .modal-header [type=submit]").length,
      bodySubmits: [...el.querySelectorAll("button[type=submit], .modal-actions button")].filter((b) => !b.closest(".modal-footer") && visible(b)).length,
      lastTwo: buttons.slice(-2).map((b) => (b.classList.contains("nm-btn--primary") ? "primary" : b.textContent)),
      fields: [...new Set(fields.map((field) => {
        const css = getComputedStyle(field);
        return `${Math.round(field.getBoundingClientRect().height)}px ${css.borderRadius} ${css.fontSize}`;
      }))],
      labels: [...new Set(captions.map((caption) => {
        const css = getComputedStyle(caption);
        return `${css.fontSize} ${css.fontWeight} ${css.textTransform} ${css.color === labelColour ? "label colour" : css.color}`;
      }))],
      inset: fields.length ? Math.round(fields[0].getBoundingClientRect().left - el.getBoundingClientRect().left) : null,
    };
  }, theme === "dark" ? "--nm-table-header-text" : "--nm-modal-label");
}

for (const theme of ["light", "dark"] as const) {
  for (const popup of FORM_POPUPS) {
    test(`${popup.name} popup follows the shared design in ${theme}`, async ({ page }) => {
      await setupPopupMocks(page, theme);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(popup.at);
      await popup.open(page);
      const look = await describePopup(page, theme);
      expect.soft(look.icon, "18px icon beside the title").toBe(18);
      expect.soft(look.headerSubmits, "no main button in the header").toBe(0);
      if (!NO_FOOTER_SUBMIT.has(popup.name)) {
        expect.soft(look.bodySubmits, "no main button in the body").toBe(0);
        expect.soft(look.lastTwo, "footer ends with Cancel, then the main button").toEqual([popup.cancel ?? "Cancel", "primary"]);
      }
      expect.soft(look.fields, "one field size and shape").toEqual(["36px 8px 13px"]);
      expect.soft(look.labels, "one label style").toEqual(["13px 600 none label colour"]);
    });
  }
  test(`the device search in Port monitoring is one field in ${theme}`, async ({ page }) => {
    await setupPopupMocks(page, theme);
    await page.goto("/monitoring");
    await page.getByRole("button", { name: "Ports" }).first().click();
    await page.getByLabel("Scope").selectOption("device");
    const input = page.locator(".modal").getByPlaceholder("Search devices…");
    await expect(input).toHaveCSS("border-top-width", "0px");
    await expect(input).toHaveCSS("padding-left", "32px");
    await expect(input).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  });

  test(`scan results keep the shared fields and one main button in ${theme}`, async ({ page }) => {
    await setupPopupMocks(page, theme);
    const host = { ip_address: "192.168.1.6", hostname: "host-6", mac_address: null, vendor: "Dell", os: null, open_ports: [], import_status: "changed", proposed_updates: ["vendor"], ports_timed_out: false };
    await page.route("**/api/v1/discovery/**", (route) => route.fulfill({ json: { id: 1, target: "192.168.1.0/24", scan_type: "ping", status: "completed", result_count: 1, host_count: 256, results: [host], created_at: "2026-06-14T00:00:00Z", started_at: null, progress: 100, error: null } }));
    await page.route("**/api/v1/discovery/scans", (route) => route.request().method() === "GET" ? route.fulfill({ json: [] }) : route.fallback());
    await page.goto("/inventory");
    await page.getByRole("button", { name: "More ways to add" }).click();
    await page.getByRole("menuitem", { name: "Scan the network" }).click();
    await page.getByLabel("Target").fill("192.168.1.0/24");
    await page.getByRole("button", { name: "Start scan" }).click();
    const footer = page.locator(".modal > .modal-footer");
    await expect(footer.getByRole("button")).toHaveText(["Cancel", "Update 1 existing", "Start scan", "Import selected"]);
    await expect(footer.locator(".nm-btn--primary")).toHaveText("Import selected");
    const look = await describePopup(page, theme);
    expect(look.fields).toEqual(["36px 8px 13px"]);
    expect(look.labels).toEqual(["13px 600 none label colour"]);
    const label = await page.getByText("Target", { exact: true }).evaluate((el) => getComputedStyle(el).color);
    await expect(page.getByText("Hostname", { exact: true }).last()).toHaveCSS("color", label);
  });
}
