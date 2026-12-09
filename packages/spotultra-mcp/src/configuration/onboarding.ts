import onboarding from "../../config/onboarding/onboarding.json" with { type: "json" };

export type OnboardingStep = "data" | "sign_in" | "account";

export const onboardingConfig = {
  ...onboarding,
  steps: onboarding.steps as Readonly<Record<OnboardingStep, OnboardingStep>>,
};
