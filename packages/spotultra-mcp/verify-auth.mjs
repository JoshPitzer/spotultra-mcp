import messages from "./config/verify-auth.json" with { type: "json" };

try {
  await import("@azure/msal-node");
  await import("@azure/msal-node-extensions");
  console.log(messages.loaded);
} catch (error) {
  console.error(messages.failed);
  console.error(error.message);
  process.exitCode = 1;
}
