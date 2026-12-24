// Archived variant. The runtime workflows and data plane have been retired.
// Fail explicitly rather than publishing a non-functional frontend.
throw new Error(
  "The GitHub-only PROJECT-SWARM variant is retired. See platforms/github/SETUP.md and docs/SETUP-GUIDE.md."
);
