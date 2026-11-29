# Technical Roadmap

This sub-roadmap tracks goals and initiatives related to hardening Slip's functions, backend scalability, multi-tenancy, and operational maintenance.

## Active & Planned Initiatives

- **User Blocklist**: Add a mechanism to block abusive or spammy numbers by storing salted SHA-256 hashes of phone numbers in a Firestore `blocklist` collection to protect privacy while rejecting requests.
- **CI/CD**: GitHub Actions pipeline for automated lint checks, deployments, and Firestore index synchronization.
- **Monitoring**: Cloud Monitoring alerts for function errors, latency spikes, and Twilio credit balance.
- **Firestore Backups**: Scheduled daily exports of receipts database collections to Cloud Storage buckets.

## Completed Initiatives
- **Receipt-reading health alerts**: the `healthAlert` schedule (9:00, 15:00, 21:00 Toronto) texts the first `ALLOWED_PHONES` number on a failure spike or streak, Gemini key/quota errors, or Twilio 11200 webhook errors; once a day per problem, state in `system/health_alert`. The owner can turn the texts off in Settings (`healthAlertEnabled`). (Done)
- **Receipt texts read by a worker**: the `sms` webhook saves each receipt text to `sms_inbox/{MessageSid}` and answers Twilio; the `processSms` Firestore trigger reads it, replies and deletes the doc, so no work runs after the webhook's response (CPU throttling). (Done)
- **Rate Limiting**: Added hourly rate limiting (max 15/hour) to protect the SMS endpoint from loops and abuse. (Done)
- **Retry Safety / Idempotency**: Implemented `MessageSid` check to prevent duplicate receipt logging from Twilio webhook retries. (Done)
- **firebase-functions Upgrade**: Upgraded core Firebase SDK dependencies to Node 22 aligned versions; the runtime is Node 22. (Done)
- **Timeout Guard**: Twilio media fetches abort after a hard timeout (`FETCH_MEDIA_TIMEOUT_MS`) via `AbortController`. (Done)
- **Image Validation**: Non-image MIME types are rejected and per-image and total media size limits are enforced before parsing. (Done)
- **User Profiles**: Multi-tenant support is in place, with receipts scoped to the signed-in account (uid) and phone rather than per-user subcollections. (Done)

---
[Back to Roadmap](../../ROADMAP.md)
