# Development

## Web app

The React receipt inbox lives in `web/` and is hosted by Firebase Hosting. Setup: copy `web/.env.example` to `web/.env.local` and fill in the Firebase web app configuration (every variable is listed in that file), then run:

```sh
cd web
npm install
npm run dev
```

The browser uses Firebase Phone Authentication and calls authenticated Cloud Functions; Firestore and Cloud Storage remain inaccessible directly from the client. Historical records can be attached to an account with `cd functions && npm run migrate:accounts -- --phone <E.164> --uid <firebase-uid> --apply`.

---

[Back to Home](../README.md)

## Backups

Firestore takes a daily backup, kept for 7 days (set up 2026-11-28). List and restore:

```sh
gcloud firestore backups list --project=slip-c742b --location=<region>
gcloud firestore databases restore --project=slip-c742b --source-backup=<backup name> --destination-database=<new db id>
```

A restore goes into a new database; point the app at it or copy data back. The backups live in the same Google Cloud project, so deleting the project deletes them too.
