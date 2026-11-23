import continuation from "../../config/lifecycle/continuation.json" with { type: "json" };
import errors from "../../config/lifecycle/errors.json" with { type: "json" };
import fabric from "../../config/lifecycle/fabric.json" with { type: "json" };
import outcomes from "../../config/lifecycle/outcomes.json" with { type: "json" };
import patterns from "../../config/lifecycle/patterns.json" with { type: "json" };
import stopReasons from "../../config/lifecycle/stop-reasons.json" with { type: "json" };
import timing from "../../config/lifecycle/timing.json" with { type: "json" };
import url from "../../config/lifecycle/url.json" with { type: "json" };

export const lifecycleConfig = { continuation, errors, fabric, outcomes, patterns, stopReasons, timing, url };
