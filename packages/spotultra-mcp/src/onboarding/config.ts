import appCheck from "../../config/onboarding/app-check.json" with { type: "json" };
import appValues from "../../config/onboarding/app-values.json" with { type: "json" };
import authDependencies from "../../config/onboarding/auth-dependencies.json" with { type: "json" };
import consent from "../../config/onboarding/consent.json" with { type: "json" };
import pages from "../../config/onboarding/pages.json" with { type: "json" };
import permissionValues from "../../config/onboarding/permission-values.json" with { type: "json" };
import selftest from "../../config/onboarding/selftest.json" with { type: "json" };

export { onboardingConfig } from "../configuration/onboarding.js";
export const consentConfig = consent;
export const appCheckConfig = appCheck;
export const selftestConfig = selftest;
export const authDependenciesConfig = authDependencies;
export const guidanceConfig = { pages, app: appValues, permissions: permissionValues };
