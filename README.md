# DoctorConnect AI — Smart Online Doctor Finder

A responsive full-stack student project that helps patients discover doctors by **specialty and city**, send **appointment requests**, and receive **AI-powered specialty suggestions**. Doctors can manage their public directory profile and appointment requests.

> **Important:** This is a demonstration project, **not** a verified medical directory, diagnosis service, or emergency system. Doctor profiles are self-reported; there is no credential verification. Appointment requests are not confirmed bookings until the doctor confirms them. Do not enter sensitive patient information or rely on AI suggestions for treatment or urgent decisions.

## Problem, audience and solution

- **Problem:** Patients may struggle to find suitable doctors in their area and start the appointment process.
- **Audience:** Patients, doctors and small clinics.
- **Solution:** A searchable public doctor directory, secure patient and doctor accounts, appointment requests, and AI guidance about types of specialists.

## Features

- Responsive React/Vite website: home, doctor directory, doctor details, signup/login, dashboard, appointments and AI guide.
- User signup with roles (`patient` or `doctor`), bcrypt password hashing, signed JWT sessions and protected API endpoints.
- **Doctor profile CRUD**: create, list/read, update and delete; owner-only editing; search by specialty/city and filter by availability.
- **Appointment CRUD**: patients create, list, reschedule and delete eligible requests; patients cancel, doctors confirm, decline and mark completed.
- **AI specialty finder**: Cloudflare Workers AI (Meta Llama 3.1 8B Instruct) chooses from an allowlist of specialties; outputs are checked by the backend. It is explicitly **not a diagnosis**. Emergency keywords receive an urgent-care warning instead of model inference. Descriptions are not stored in MongoDB.
- Zod validation, role-based ownership checks, CORS allowlist, secret environment variables and generic error responses.

## Stack

| Layer | Technology |
|---|---|
| Frontend | React 19, TypeScript, Vite, React Router, Axios, Lucide icons |
| Backend | Hono, TypeScript, Cloudflare Workers, Wrangler 4 |
| Data | MongoDB Atlas, native MongoDB Node.js driver |
| Authentication | bcryptjs, jose JWT |
| AI | Cloudflare Workers AI — `@cf/meta/llama-3.1-8b-instruct` |
| Hosting | Vercel (frontend), Cloudflare Workers (API) |

## Architecture

```
Browser / React (Vercel)
  └── HTTPS REST requests → Hono API (Cloudflare Workers)
                              ├── MongoDB Atlas (users, doctors, appointments)
                              └── Cloudflare Workers AI (specialty suggestion)
```

## Database

Database name: `doctorconnect`.

- `users`: `{ _id, name, email, passwordHash, role, createdAt }`
- `doctors`: `{ _id, ownerId, name, specialty, city, hospital, experienceYears, fee, bio, available, createdAt }`
- `appointments`: `{ _id, doctorId, patientId, doctorName, patientName, dateTime, reason, status, createdAt }`

**Create these indexes in MongoDB Atlas:**

```js
db.users.createIndex({email:1},{unique:true});
db.doctors.createIndex({ownerId:1},{unique:true});
db.doctors.createIndex({city:1,specialty:1,available:1});
db.appointments.createIndex({patientId:1,createdAt:-1});
db.appointments.createIndex({doctorId:1,createdAt:-1});
```

The unique indexes enforce safe signup and doctor-profile ownership even during concurrent requests.

## API endpoints

| Method | Endpoint | Purpose / permission |
|---|---|---|
| GET | `/`, `/api/health` | Health checks, public |
| POST | `/api/auth/signup`, `/api/auth/login` | Account authentication |
| GET | `/api/me` | Logged-in user |
| GET | `/api/doctors?city=&specialty=&available=true` | Search public directory |
| GET | `/api/doctors/:id` | View doctor |
| GET, POST, PUT, DELETE | `/api/me/doctor` | Own doctor profile, doctor role |
| GET | `/api/appointments/mine` | Patient's requests |
| GET | `/api/appointments/doctor` | Doctor's received requests |
| POST | `/api/appointments` | Request appointment, patient role |
| PUT | `/api/appointments/:id` | Reschedule pending request, patient |
| PATCH | `/api/appointments/:id/status` | Allowed status changes by owner/doctor |
| DELETE | `/api/appointments/:id` | Delete eligible request, patient |
| POST | `/api/ai/specialty` | AI specialty guidance, logged in |

### Example AI request

```http
POST /api/ai/specialty
Authorization: Bearer <JWT>
Content-Type: application/json

{"concern":"I have been experiencing an itchy skin rash."}
```

Illustrative output structure: `{ "specialty": "Dermatologist", "explanation": "...", "emergency": false, "disclaimer": "..." }`. Actual model output may vary and is validated.

## Local setup

Requires Node.js 20+ and npm.

1. Create an Atlas free database cluster and database user. Allow the correct IP ranges from Atlas **Network Access**. Keep connection details private.
2. Backend:
   ```bash
   cd server
   npm install
   cp .dev.vars.example .dev.vars
   npm run dev
   ```
   Set `MONGODB_URI` and a long random `JWT_SECRET` in the ignored `server/.dev.vars`. Do **not** commit it. Local API runs at `http://localhost:8787`.
3. Frontend (second terminal):
   ```bash
   cd client
   npm install
   cp .env.example .env
   npm run dev
   ```
   Open `http://localhost:5173`.
4. Check TypeScript and build: `cd server && npm run typecheck`; `cd client && npm run build`.

## Cloudflare Workers deployment

1. Import this GitHub repository in **Workers & Pages**, and set the Worker **Root directory** to `server`.
2. Build command: none (or configured by Cloudflare as needed). Deploy command: `npx wrangler deploy`. Wrangler settings are in `server/wrangler.toml`.
3. Under **Settings → Variables and Secrets**, add these values as **Secret** (not plaintext vars):
   - `MONGODB_URI`: the Atlas driver connection string, with a URL-encoded database password.
   - `JWT_SECRET`: a cryptographically random value of at least 32 characters.
4. Workers AI binding `AI` is declared in `wrangler.toml` and must be available to the Worker. Test AI separately.
5. Visit `https://<your-worker>.workers.dev/api/health`, then `/api/doctors`. An empty directory should return `{"doctors":[]}` if Atlas is connected.
6. Verify real signup, login, doctor profile CRUD, appointment workflow and AI. A successful health check alone does not test MongoDB.

**MongoDB / Workers note:** Cloudflare's current runtime supports native MongoDB using Node compatibility. Connections are created and closed per request; verify actual production TCP/TLS connectivity and Atlas networking. Do not disable TLS to bypass a connection issue.

## Vercel frontend deployment

1. Import the same repo as a new Vercel project.
2. Set **Root Directory:** `client`; framework **Vite**; build **`npm run build`**; output **`dist`**.
3. Set the build-time environment variable `VITE_API_URL=https://<your-worker>.workers.dev` (no `/api` suffix). This value is public; never put MongoDB secrets or JWT signing secrets in Vite variables.
4. Deploy, obtain `https://<your-project>.vercel.app`.
5. Change `FRONTEND_URL` in `server/wrangler.toml` to the **exact** Vercel origin (without a trailing `/`) and deploy the Worker again so browser CORS checks allow your site.
6. Vercel `client/vercel.json` provides SPA routing rewrites for direct links.

## Test checklist

- [ ] Sign up as patient and doctor, then log in and reload to test session.
- [ ] Create, read, edit, search and delete doctor profile.
- [ ] Request appointment, then patient reschedules / cancels / deletes where allowed.
- [ ] Doctor confirms, declines and completes appointment.
- [ ] Check unauthorized actions are denied.
- [ ] AI suggests a specialty; emergency warning and non-diagnostic disclaimer visible.
- [ ] Test mobile layout, deployment and browser CORS.

## Screenshots and live links

- Frontend: **not deployed yet**
- Backend: **not deployed yet**
- Screenshots: add real app screenshots after deployment.
- Repository: https://github.com/Pazeerahmed/doctorconnect-ai

## Limitations and future work

Student-project prototype only: no medical-license verification, no guaranteed appointment availability, no telehealth, no payment integration, no notification system, no encrypted medical record storage, and no production rate limits. For production use, add verified provider onboarding, privacy/legal review, abuse prevention, accessibility testing, database transactions for scheduling, notification mechanisms and proper monitoring.
