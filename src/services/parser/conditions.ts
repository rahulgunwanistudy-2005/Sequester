import type { IdentifierRule, ScopeRestriction } from "../../shared/domain";
import { normalizeIdentifier } from "./identifiers";
import type { Item } from "./values";

const all =
  "all\\s+(?:(?:current|affected)\\s+)?(?:lots?|batch(?:es)?|serial numbers?|units?|products?)(?:\\s+(?:codes?|numbers?))?";
export const conditionalAll =
  /\ball\s+(?:(?:(?:non[- ]?expired|unexpired)\s+(?:lots?|batch(?:es)?|units?|products?))|(?:(?:lots?|batch(?:es)?|units?|products?|lot codes?|lot numbers?)\s+(?:within (?:the )?expir(?:ation|y) dates?|(?:until|used prior to|used before)\b)))/gi;

export function readAllRestriction(text: string): ScopeRestriction | undefined {
  const wording = text.trim().replace(/[.;]+$/, "");
  if (
    /^all\s+(?:(?:non[- ]?expired|unexpired)\s+(?:lots?|batch(?:es)?|units?|products?)|(?:lots?|batch(?:es)?|units?|products?)\s+within (?:the )?expir(?:ation|y) dates?)$/i.test(
      wording,
    )
  ) {
    return { kind: "expiry-status", wording };
  }
  if (
    new RegExp(
      `^${all}\\s+(?:until (?:(?:the )?(?:IFU|instructions for use|label(?:ing)?|package insert) update (?:has been|is|was) (?:implemented|applied|completed))|used (?:prior to|before) the correction date of [\\w ,/-]{6,32}(?: are impacted)?)$`,
      "i",
    ).test(wording)
  ) {
    return { kind: "labeling", wording };
  }
}

const numeric = new RegExp(
  `^(?:${all}\\s+)?(?:with\\s+(?:lot\\s+|batch\\s+)?numbers?\\s+)?(below|less than|prior to|before|through|up to(?: and including)?|on or before|not greater than|above|greater than|after|on or after|at least)\\s*[:=]?\\s*(\\d{2,30})$`,
  "i",
);
export function readNumericBound(text: string): IdentifierRule | undefined {
  const match = numeric.exec(text);
  if (!match) return;
  const word = match[1]!.toLowerCase();
  const operator = /^(below|less than|prior to|before)$/.test(word)
    ? "lt"
    : /^(above|greater than|after)$/.test(word)
      ? "gt"
      : /^(on or after|at least)$/.test(word)
        ? "gte"
        : "lte";
  return { kind: "bound", operator, value: match[2]! };
}

const market =
  /^(?:OUS|outside (?:of )?the (?:U\.?S\.?|United States)|U\.?S\.?|United States|EU|Europe|Canada|Japan|Australia|UK|United Kingdom)(?:[- ]only)$/i;
export function marketLots(text: string): Item<ScopeRestriction>[] {
  return [
    ...text.matchAll(
      /(?:^|[;,\s])([A-Z0-9][\w.+-]{1,50})\s*\(([^()]{2,48})\)/gi,
    ),
  ]
    .filter((entry) => market.test(entry[2]!))
    .map((entry) => ({
      start: entry.index + entry[0].indexOf("("),
      end: entry.index + entry[0].length,
      value: {
        kind: "market",
        wording: entry[2]!,
        lot: normalizeIdentifier(entry[1]!),
      },
    }));
}
