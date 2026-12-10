import { NhtsaAuditor } from "./lib/nhtsa-auditor.js";

export class AuditNodePage {
  constructor() {
    this.latestAudit = null;
    this.bound = false;
  }

  init() {
    if (this.bound) return;
    this.bound = true;

    const form = this.el("audit-form");
    if (form) {
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        void this.handleSubmit();
      });
    }

    const netEl = this.el("node-network-url");
    if (netEl && typeof window !== "undefined") {
      const base = new URL("./", window.location.href).href.replace(/\/$/, "");
      netEl.textContent = `${base}/carproof_audit_node`;
    }
  }

  el(id) {
    try {
      return document.getElementById(id);
    } catch {
      return null;
    }
  }

  async auditVinLive(params = {}) {
    return NhtsaAuditor.auditVinLive(params);
  }

  async batchAuditVins(params = {}) {
    return NhtsaAuditor.batchAuditVins(params.items || []);
  }

  async handleSubmit() {
    const vinInput = this.el("vin-input");
    const out = this.el("audit-output");
    if (!vinInput || !out) return;
    out.textContent = "Querying NHTSA vPIC, Recalls, Complaints, 5-Star Ratings and EPA FuelEconomy.gov...";
    const result = await this.auditVinLive({ vin: vinInput.value });
    this.latestAudit = result;
    out.textContent = JSON.stringify(result, null, 2);
  }
}

export class App {
  static page = new AuditNodePage();
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  App.page.init();
}

