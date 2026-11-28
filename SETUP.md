# Setup

Needs only free tools: Git, Docker Desktop, Node 20. No cloud account or paid API.

## Start
```bash
git clone <your-repo-url>
cd skillpass
cp .env.example .env
docker compose up --build -d
```
The first build takes several minutes. When it finishes, open http://localhost:5173.

On start, the workflow service runs migrations and seeds the demo users and 4 demo courses.

Check it:
```bash
docker compose ps
curl -s localhost:4011/auth/demo-users
```

## Demo (all in the browser)
1. Sign in as **Centre EKM-01 Coordinator**. Download the demo CSV, upload it, press Submit.
2. **District Officer 1 (Ernakulam)**, then **District Officer 2 (Ernakulam)**: Approve.
3. **State Office Admin 1**: Batch approvals, then Approve and issue certificates.
4. **Candidate**: pick a demo candidate, see the certificate and its QR code.
5. **Public verifier**: upload a picture of the QR code and see VALID.
6. State office, **Demo controls**: set WhatsApp to Offline and run another batch to see the SMS fallback.

## Run the failure demos
```bash
docker compose stop workflow     # verification keeps working
docker compose start workflow
```

## Tests
```bash
npm ci
npm test
```

## Stop
`docker compose down` stops everything and **keeps** your data.
`docker compose down -v` **deletes all local demo data**; it is re-seeded on the next start.

## Development without rebuilding
```bash
docker compose stop web
npm run dev -w @skillpass/web
```