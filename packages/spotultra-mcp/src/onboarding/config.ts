import appCheck from "../../config/onboarding/app-check.json" with { type: "json" };
import authDependencies from "../../config/onboarding/auth-dependencies.json" with { type: "json" };
import consent from "../../config/onboarding/consent.json" with { type: "json" };
import onboarding from "../../config/onboarding/onboarding.json" with { type: "json" };
import selftest from "../../config/onboarding/selftest.json" with { type: "json" };

export const onboardingConfig = onboarding;
export const consentConfig = consent;
export const appCheckConfig = appCheck;
export const selftestConfig = selftest;
export const authDependenciesConfig = authDependencies;
