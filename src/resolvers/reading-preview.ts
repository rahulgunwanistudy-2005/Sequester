import type { CodeSpec, IdentifierRule, Recall, Span } from "../shared/domain";

function sampleRules(rules: IdentifierRule[]) {
  return rules
    .slice(0, 20)
    .map((rule) =>
      rule.kind === "list"
        ? { ...rule, values: rule.values.slice(0, 20) }
        : rule,
    );
}

export function readingPreview(recall: Recall, spec: CodeSpec) {
  const excerpt = {
    ...recall,
    product: recall.product.slice(0, 6000),
    code: recall.code.slice(0, 24_000),
    moreCode: recall.moreCode.slice(0, 10_000),
    reason: recall.reason.slice(0, 3000),
    distribution: "",
  };
  const limitSpans = (spans: Span[], limit: number) =>
    spans
      .filter((span) => span.start < excerpt[span.source].length)
      .slice(0, limit)
      .map((span) => ({
        ...span,
        end: Math.min(span.end, excerpt[span.source].length),
      }));
  const { scopes, ...rest } = spec;
  const shown: CodeSpec = {
    ...rest,
    spans: limitSpans(spec.spans, 500),
    unparsed: limitSpans(spec.unparsed, 120),
    models: spec.models.slice(0, 40),
    udiDIs: spec.udiDIs.slice(0, 40),
    hibcDIs: spec.hibcDIs?.slice(0, 40),
    lots: sampleRules(spec.lots),
    serials: sampleRules(spec.serials),
    scopes: scopes?.slice(0, 8).map((scope) => ({
      ...scope,
      models: scope.models.slice(0, 10),
      udiDIs: scope.udiDIs.slice(0, 10),
      hibcDIs: scope.hibcDIs?.slice(0, 10),
      lots: sampleRules(scope.lots),
      serials: sampleRules(scope.serials),
      manufactureDates: scope.manufactureDates?.slice(0, 10),
      expiryDates: scope.expiryDates?.slice(0, 10),
      distributionDates: scope.distributionDates?.slice(0, 10),
      software: scope.software?.slice(0, 10),
      restrictions: scope.restrictions?.slice(0, 10).map((condition) => ({
        ...condition,
        wording: condition.wording.slice(0, 400),
      })),
    })),
  };
  const excerpted =
    recall.code !== excerpt.code ||
    recall.moreCode !== excerpt.moreCode ||
    recall.product !== excerpt.product ||
    spec.spans.length > shown.spans.length ||
    spec.unparsed.length > shown.unparsed.length ||
    spec.models.length > 40 ||
    spec.udiDIs.length > 40 ||
    (spec.hibcDIs?.length ?? 0) > 40 ||
    (scopes?.length ?? 0) > 8 ||
    [spec.lots, spec.serials].some(
      (rules) =>
        rules.length > 20 ||
        rules.some((rule) => rule.kind === "list" && rule.values.length > 20),
    );
  return {
    recall: excerpt,
    spec: shown,
    excerpted,
    scopeCount: scopes?.length ?? 0,
  };
}
