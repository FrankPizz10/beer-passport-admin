// Regression guard for the invisible primary buttons (candidate
// page "Select candidate", beer page "Save changes"). Root cause was
// a CSS cascade loss in viewer.css: the legacy per-container rule
// `.decision-actions button` (specificity 0,1,1) sets
// `background: #fff` and beat the lone `.btn-primary` rule (0,1,0),
// while `.btn-primary`'s `color: #fff` still applied - white text on
// a white button, an unlabeled blank box. jsdom cannot evaluate the
// real cascade, so this test pins the stylesheet contract the fix
// relies on (same file-reading pattern as redirects.test.ts): the
// primary style must be declared with the doubled class
// `.btn.btn-primary` (0,2,0) so it outranks the container rules in
// every container, with the accent background and white text kept
// together in that rule.
import * as fs from "fs";
import * as path from "path";

const css = fs.readFileSync(path.join(__dirname, "viewer.css"), "utf8");

const ruleBody = (selector: string): string | null => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  return match ? match[1] : null;
};

describe("viewer.css primary button cascade", () => {
  it("declares the primary style as .btn.btn-primary with accent fill and white text together", () => {
    const body = ruleBody(".btn.btn-primary");
    expect(body).not.toBeNull();
    expect(body).toContain("background: var(--bp-accent)");
    expect(body).toContain("color: #fff");
  });

  it("keeps the legacy container rule that caused the trap (documents why the doubled class is required)", () => {
    const body = ruleBody(".decision-actions button");
    expect(body).not.toBeNull();
    expect(body).toContain("background: #fff");
  });

  it("does not reintroduce a lone .btn-primary rule as the primary declaration", () => {
    // A rule whose selector is exactly `.btn-primary` (not part of a
    // longer selector list) would again lose to the container rules.
    const lone = css.match(/(^|\n)\.btn-primary\s*\{/);
    expect(lone).toBeNull();
  });
});
