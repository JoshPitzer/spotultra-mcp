try {
  await import("@azure/msal-node");
  await import("@azure/msal-node-extensions");
  console.log("SpotUltra authentication dependencies loaded.");
} catch (error) {
  console.error("SpotUltra authentication dependencies failed to load. Check that the package was installed with its required native dependency scripts enabled.");
  console.error(error.message);
  process.exitCode = 1;
}
