#!/usr/bin/env tsx
/**
 * The old workspace connector retrieved tokens remotely, not from users.
 * There is no reliable provenance marker that distinguishes a legitimate
 * stored per-user credential from a hypothetical legacy stored credential.
 * Preserve every existing credential. Runtime auth rejects unusable values.
 * This compatibility command intentionally performs no database writes.
 */
console.log("Per-user GitHub OAuth migration: no credential data changes required.");
