/**
 * The plan every test world starts from. The tests work in one initiative, with two epics and
 * four stories:
 *
 *   1.1 Pricing contract
 *   1.2 Pricing rules        after 1.1   (the dependency pair)
 *   2.1 Cart totals          edits app/cart.ts
 *   2.2 Cart badge           edits the same line of app/cart.ts (the conflicting landings)
 *
 * The layout is BMAD 7.2.1's repo store: an initiative folder with its own file and a tickets/
 * folder listing the epics, each epic with its own file and a tickets/ folder listing entries.
 */

export const INITIATIVE = "initiative-shop";

export const T = {
  contract: "1.1",
  rules: "1.2",
  totals: "2.1",
  badge: "2.2",
} as const;
export type TicketKey = (typeof T)[keyof typeof T];

/** Each ticket's lane branch, `<epic-slug>/<id>-<slug>` (ADR 0001, "Lanes"). */
export const BRANCH: Record<TicketKey, string> = {
  "1.1": "epic-pricing/1-pricing-contract",
  "1.2": "epic-pricing/2-pricing-rules",
  "2.1": "epic-cart/1-cart-totals",
  "2.2": "epic-cart/2-cart-badge",
};

/** A second initiative: only the hitl tests work in it. */
export const OTHER_INITIATIVE = "initiative-ops";

const root = `_bmad-output/${INITIATIVE}`;
const OTHER = `_bmad-output/${OTHER_INITIATIVE}`;

export const PLAN_FILES: Record<string, string> = {
  [`${root}/${INITIATIVE}.md`]: "---\ntype: initiative\n---\n# Shop\n",
  [`${root}/tickets/tickets.toml`]: [
    "[[epic]]",
    "id = 1",
    'slug = "epic-pricing"',
    'title = "Pricing"',
    "",
    "[[epic]]",
    "id = 2",
    'slug = "epic-cart"',
    'title = "Cart"',
    "",
  ].join("\n"),
  [`${root}/tickets/epic-pricing/epic-pricing.md`]: "---\ntype: epic\n---\n# Pricing\n",
  [`${root}/tickets/epic-pricing/tickets/tickets.toml`]: [
    "[[entry]]",
    "id = 1",
    'type = "story"',
    'title = "Pricing contract"',
    "",
    "[[entry]]",
    "id = 2",
    'type = "story"',
    'title = "Pricing rules"',
    "after = [1]",
    "",
  ].join("\n"),
  [`${root}/tickets/epic-cart/epic-cart.md`]: "---\ntype: epic\n---\n# Cart\n",
  [`${root}/tickets/epic-cart/tickets/tickets.toml`]: [
    "[[entry]]",
    "id = 1",
    'type = "story"',
    'title = "Cart totals"',
    "",
    "[[entry]]",
    "id = 2",
    'type = "story"',
    'title = "Cart badge"',
    "",
  ].join("\n"),
  // A second initiative, as in spike 2: with only one, BMAD falls back to "the sole top-level
  // container" and a missing active initiative would go unnoticed.
  [`${OTHER}/${OTHER_INITIATIVE}.md`]: "---\ntype: initiative\n---\n# Ops\n",
  [`${OTHER}/tickets/tickets.toml`]: '[[epic]]\nid = 1\nslug = "epic-backup"\ntitle = "Backup"\n',
  [`${OTHER}/tickets/epic-backup/epic-backup.md`]: "---\ntype: epic\n---\n# Backup\n",
  // Its two stories carry BMAD's human-in-the-loop flags, for the hitl tests.
  [`${OTHER}/tickets/epic-backup/tickets/tickets.toml`]: [
    "[[entry]]",
    "id = 1",
    'type = "story"',
    'title = "Nightly backup"',
    "hitl = true",
    "",
    "[[entry]]",
    "id = 2",
    'type = "story"',
    'title = "Restore drill"',
    "plan_checkpoint = true",
    "done_checkpoint = true",
    "",
  ].join("\n"),
};

export const APP_FILES: Record<string, string> = {
  "app/cart.ts": 'export const cartLabel = "Cart";\n',
  "app/pricing.ts": 'export const currency = "EUR";\n',
};

/** The personal config BMAD keeps per checkout, gitignored: it names the active initiative. */
export const PERSONAL_CONFIG = "_bmad/custom/config.user.toml";
export const PERSONAL_CONFIG_BODY = `[core]\nactive_initiative = "${INITIATIVE}"\n`;
