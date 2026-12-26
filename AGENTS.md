# FrameAI

Read [project state and release runbook](PROJECT_STATE.md) before changing the application or website. Preserve the upstream MIT notice. Keep private pricing, credentials, browser data, machine-specific paths, deployment access, and real user fixtures out of source and artifacts.

Use CLI builds, local mocks and isolated fixtures for validation. Do not launch the product, sign in, modify a real client or restart user applications for tests without express user approval. Distinguish an account choice from verification in a running desktop client.

For a release, check the Windows artifact, public source archive, website, SHA-256 checksums and GitHub prerelease together. Keep private builds separate.
