import validationSyntax from "../../config/contracts/validation/syntax.json" with { type: "json" };
import transportSyntax from "../../config/contracts/transport/syntax.json" with { type: "json" };
import descriptorsSyntax from "../../config/contracts/descriptors/syntax.json" with { type: "json" };
import responseSyntax from "../../config/contracts/response/syntax.json" with { type: "json" };
import lifecycleBounds from "../../config/contracts/lifecycle/bounds.json" with { type: "json" };
import controlsBounds from "../../config/contracts/controls/bounds.json" with { type: "json" };
import descriptorsBounds from "../../config/contracts/descriptors/bounds.json" with { type: "json" };
import sharedBounds from "../../config/contracts/bounds.json" with { type: "json" };
import codes from "../../config/contracts/codes.json" with { type: "json" };
import grammar from "../../config/contracts/grammar.json" with { type: "json" };
import keys from "../../config/contracts/keys.json" with { type: "json" };
import patterns from "../../config/contracts/patterns.json" with { type: "json" };
import sharedSyntax from "../../config/contracts/syntax.json" with { type: "json" };

const bounds = { ...sharedBounds, ...controlsBounds, ...lifecycleBounds, ...descriptorsBounds, depth: { ...sharedBounds.depth, ...controlsBounds.depth } };

const syntax = { ...sharedSyntax, ...responseSyntax, ...descriptorsSyntax, ...transportSyntax, ...validationSyntax };

export const contractsConfig = { bounds, codes, grammar, keys, patterns, syntax };
